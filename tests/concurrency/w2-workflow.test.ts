/**
 * [CON] W2 workflow RPCs under real concurrency (plan §3 rules 4-5, §14
 * "Concurrent admins" / "Double tap"; contract §0).
 *
 * Runs only with DATABASE_URL (see existing-rpcs.test.ts). Each case runs
 * genuinely parallel transactions on separate connections; the "overlap"
 * cases prove the second transaction waited on the first's row lock.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { seedWorld, type World } from "../emulator/seed";
import { createConcurrencyDb, DATABASE_URL, Session, waitUntilBlocked, type ConcurrencyDb } from "./pg-db";

const ROUNDS = 8;

describe.skipIf(!DATABASE_URL)("[CON] real-Postgres concurrency: W2 workflow RPCs", () => {
  let db: ConcurrencyDb;
  let world: World;
  const sessions: Session[] = [];

  async function session(userId: string): Promise<Session> {
    const s = new Session(await db.connect(), userId);
    sessions.push(s);
    return s;
  }

  const version = async (id: number) =>
    Number((await db.admin<{ v: number }>(`select row_version as v from public."MaintenanceRequests" where id = $1`, [id]))[0].v);

  async function newRequest(title: string): Promise<number> {
    const [row] = await db.admin<{ id: string }>(
      `insert into public."MaintenanceRequests"
         (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
       values ($1, $2, $3, $4, 'Race me.', 'Plumbing', true) returning id`,
      [world.units.a.id, world.property.id, world.tenants.tenant.id, title],
    );
    return Number(row.id);
  }

  const OFFER = `select public.mr_create_offer($1, $2, '[{"kind":"labor","amount_cents":20000}]'::jsonb, $3, null, null,
                   null, 'Fix it', 'Repair', null, $4, $5::uuid) as env`;
  const RESPOND = `select public.mr_worker_respond($1, 'accept', null, null, $2, $3::uuid) as env`;
  const DECIDE = `select public.mr_landlord_decide($1, 'approve', null, null, $2, $3::uuid) as env`;

  async function offered(admin: Session, title: string, staff = world.staff.worker.id): Promise<{ id: number; offer: number }> {
    const id = await newRequest(title);
    const [r] = await admin.run<{ env: any }>(OFFER, [id, staff, 2000, await version(id), randomUUID()]);
    return { id, offer: Number(r.env.result.offer_id) };
  }

  beforeAll(async () => {
    db = await createConcurrencyDb(DATABASE_URL!);
    world = await seedWorld(db.seedDb, db.seedAuth, { trades: true });
    await db.admin(
      `insert into public."Settings" (key, value) values ('maintenance_workflow_v2_enabled', 'true')
       on conflict (key) do update set value = excluded.value`,
    );
  }, 180_000);

  afterAll(async () => {
    await Promise.all(sessions.map((s) => s.end().catch(() => undefined)));
    await db?.drop();
  }, 60_000);

  test("[CON] two simultaneous accepts of the same offer: one wins, one approval, the other is told the offer is closed", async () => {
    const admin = await session(world.users.admin.id);
    const a = await session(world.users.worker.id);
    const b = await session(world.users.worker.id);
    for (let round = 0; round < ROUNDS; round++) {
      const { id, offer } = await offered(admin, `Double accept ${round}`);
      const v = await version(id);
      const [r1, r2] = await Promise.allSettled([
        a.run(RESPOND, [offer, v, randomUUID()]),
        b.run(RESPOND, [offer, v, randomUUID()]),
      ]);
      const won = [r1, r2].filter((r) => r.status === "fulfilled");
      const lost = [r1, r2].filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(won, `round ${round}`).toHaveLength(1);
      // The loser waited on the row lock, then saw a new row_version.
      expect(String(lost[0].reason?.message)).toMatch(/changed since you loaded it|no longer open/);
      const [counts] = await db.admin<{ approvals: number; accepted: number; events: number }>(
        `select (select count(*)::int from public."LandlordApprovals" where request_id = $1) as approvals,
                (select count(*)::int from public."MaintenanceJobOffers" where request_id = $1 and status = 'accepted') as accepted,
                (select count(*)::int from public."MaintenanceWorkflowEvents" where request_id = $1 and event_type = 'offer_accept') as events`,
        [id],
      );
      expect(counts).toEqual({ approvals: 1, accepted: 1, events: 1 });
    }
  });

  test("[CON] overlap: the owner approves while the office re-prices; exactly one wins and the state is consistent", async () => {
    const admin = await session(world.users.admin.id);
    const worker = await session(world.users.worker.id);
    const landlord = await session(world.users.landlord.id);
    const outcomes: string[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      const { id, offer } = await offered(admin, `Approve vs reprice ${round}`);
      await worker.run(RESPOND, [offer, await version(id), randomUUID()]);
      const [approval] = await db.admin<{ id: string }>(`select id from public."LandlordApprovals" where request_id = $1`, [id]);
      const v = await version(id);
      const [approve, reprice] = await Promise.allSettled([
        landlord.run(DECIDE, [Number(approval.id), v, randomUUID()]),
        admin.run(OFFER, [id, world.staff.worker.id, 1000, v, randomUUID()]),
      ]);
      const ok = [approve, reprice].filter((r) => r.status === "fulfilled");
      expect(ok, `round ${round}`).toHaveLength(1);
      const loser = [approve, reprice].find((r): r is PromiseRejectedResult => r.status === "rejected")!;
      expect(String(loser.reason?.message)).toMatch(/changed since you loaded it|replaced|being offered|reviewed/);
      const [row] = await db.admin<{ stage: string; approved: number; open_approvals: number; open_offers: number }>(
        `select r.work_stage as stage,
                (select count(*)::int from public."MaintenancePriceVersions" v where v.request_id = r.id and v.status = 'approved') as approved,
                (select count(*)::int from public."LandlordApprovals" a where a.request_id = r.id and a.status = 'pending') as open_approvals,
                (select count(*)::int from public."MaintenanceJobOffers" o where o.request_id = r.id and o.status = 'open') as open_offers
           from public."MaintenanceRequests" r where r.id = $1`,
        [id],
      );
      if (approve.status === "fulfilled") {
        expect(row).toEqual({ stage: "authorized", approved: 1, open_approvals: 0, open_offers: 0 });
        outcomes.push("approved");
      } else {
        expect(row).toEqual({ stage: "reviewing", approved: 0, open_approvals: 0, open_offers: 1 });
        outcomes.push("repriced");
      }
    }
    expect(outcomes).toHaveLength(ROUNDS);

    // And a proven overlap: the approval holds the row lock; the re-price waits, then is SUPERSEDED.
    const { id, offer } = await offered(admin, "Approve vs reprice overlap");
    await worker.run(RESPOND, [offer, await version(id), randomUUID()]);
    const [approval] = await db.admin<{ id: string }>(`select id from public."LandlordApprovals" where request_id = $1`, [id]);
    const v = await version(id);
    await landlord.begin();
    await landlord.query(DECIDE, [Number(approval.id), v, randomUUID()]);
    const adminPid = await admin.pid();
    await admin.begin();
    const second = admin.query(OFFER, [id, world.staff.worker.id, 1000, v, randomUUID()]).then(
      () => "repriced",
      (e: Error & { hint?: string }) => e.hint ?? e.message,
    );
    await waitUntilBlocked(db, adminPid);
    await landlord.commit();
    expect(await second).toBe("SUPERSEDED");
    await admin.rollback();
  });

  test("[CON] a double submit with the same key: both calls return the same envelope and one event is written", async () => {
    const a = await session(world.users.admin.id);
    const b = await session(world.users.admin.id);
    const TRIAGE = `select public.mr_triage($1, 'High', null, $2, $3::uuid) as env`;
    for (let round = 0; round < ROUNDS; round++) {
      const id = await newRequest(`Double submit ${round}`);
      const v = await version(id);
      const key = randomUUID();
      const results = await Promise.allSettled([a.run<{ env: any }>(TRIAGE, [id, v, key]), b.run<{ env: any }>(TRIAGE, [id, v, key])]);
      expect(results.map((r) => r.status), `round ${round}`).toEqual(["fulfilled", "fulfilled"]);
      const [e1, e2] = results.map((r) => (r as PromiseFulfilledResult<Array<{ env: any }>>).value[0].env);
      expect(e1).toEqual(e2);
      const [c] = await db.admin<{ n: number }>(
        `select count(*)::int as n from public."MaintenanceWorkflowEvents" where request_id = $1`, [id]);
      expect(c.n).toBe(1);
    }

    // Proven overlap: the replay waits for the first call's lock and returns its stored envelope.
    const id = await newRequest("Double submit overlap");
    const v = await version(id);
    const key = randomUUID();
    await a.begin();
    const [first] = await a.query<{ env: any }>(TRIAGE, [id, v, key]);
    const bPid = await b.pid();
    await b.begin();
    const replay = b.query<{ env: any }>(TRIAGE, [id, v, key]);
    await waitUntilBlocked(db, bPid);
    await a.commit();
    expect((await replay)[0].env).toEqual(first.env);
    await b.commit();
  });
});
