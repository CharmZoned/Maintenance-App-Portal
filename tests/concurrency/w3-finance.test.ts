/**
 * [CON] W3 finance RPCs under real concurrency (wave 3 contract §1.3, §4;
 * plan §14 "Partial payment / overpayment", "Double tap").
 *
 * Runs only with DATABASE_URL (see existing-rpcs.test.ts). Separate
 * connections, genuinely parallel transactions:
 *   * two payments on one invoice: the invoice lock serialises them, so the
 *     ledger never goes over the total, and two that fit both land;
 *   * a double payout of one job: exactly one payout item survives;
 *   * proven overlaps: the second transaction waits on the first's lock;
 *   * [W3] review M2: a payment racing a payout (or an adjustment / dispute) on
 *     the same request leaves the derived cache equal to a fresh fin_derive
 *     (every finance writer locks the request row first, then the invoice).
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { seedWorld, type World } from "../emulator/seed";
import { createConcurrencyDb, DATABASE_URL, Session, waitUntilBlocked, type ConcurrencyDb } from "./pg-db";

const ROUNDS = 6;

describe.skipIf(!DATABASE_URL)("[CON] real-Postgres concurrency: W3 finance RPCs", () => {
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

  /** The W2 flow to `closed` (20000 comp at 20% → 24000), with a stored work photo planted for the completion rule. */
  async function closedJob(admin: Session, worker: Session, landlord: Session, title: string): Promise<number> {
    const id = await newRequest(title);
    const [o] = await admin.run<{ env: any }>(
      `select public.mr_create_offer($1, $2, '[{"kind":"labor","amount_cents":20000}]'::jsonb, 2000, null, null,
         null, 'Fix it', 'Repair', null, $3, $4::uuid) as env`,
      [id, world.staff.worker.id, await version(id), randomUUID()],
    );
    await worker.run(`select public.mr_worker_respond($1, 'accept', null, null, $2, $3::uuid)`,
      [Number(o.env.result.offer_id), await version(id), randomUUID()]);
    const [approval] = await db.admin<{ id: string }>(`select id from public."LandlordApprovals" where request_id = $1`, [id]);
    await landlord.run(`select public.mr_landlord_decide($1, 'approve', null, null, $2, $3::uuid)`,
      [Number(approval.id), await version(id), randomUUID()]);
    const start = new Date(Date.now() + 86400000);
    await admin.run(`select public.mr_schedule_visit($1, $2, $3, $4, $5::uuid)`,
      [id, start.toISOString(), new Date(start.getTime() + 3600000).toISOString(), await version(id), randomUUID()]);
    await worker.run(`select public.mr_start_work($1, $2, $3::uuid)`, [id, await version(id), randomUUID()]);
    const path = `${id}/${randomUUID()}.png`;
    await db.admin(`insert into storage.buckets (id, name) values ('maintenance-photos', 'maintenance-photos') on conflict do nothing`);
    await db.admin(`insert into storage.objects (bucket_id, name, owner) values ('maintenance-photos', $1, $2)`, [path, world.users.worker.id]);
    await db.admin(
      `insert into public."MaintenanceRequestPhotos" (maintenance_request_id, storage_path, uploaded_by_role, uploaded_by_user_id, created_at)
       values ($1, $2, 'maintenance', $3, now() + interval '1 second')`,
      [id, path, world.users.worker.id],
    );
    await worker.run(`select public.mr_mark_work_complete($1, 'Done and tested.', null, $2, $3::uuid)`, [id, await version(id), randomUUID()]);
    await admin.run(`select public.mr_verify_and_close($1, 'Checked', $2, $3::uuid)`, [id, await version(id), randomUUID()]);
    return id;
  }

  async function invoiced(admin: Session, worker: Session, landlord: Session, title: string): Promise<{ id: number; invoice: number }> {
    const id = await closedJob(admin, worker, landlord, title);
    const [r] = await admin.run<{ env: any }>(`select public.fin_issue_invoice($1, $2, $3::uuid, null) as env`, [id, await version(id), randomUUID()]);
    return { id, invoice: Number(r.env.result.invoice_id) };
  }

  const PAY = `select public.fin_record_landlord_txn($1, 'payment', $2, 'check', now(), $3, $4::uuid) as env`;
  const PAYOUT = `select public.fin_record_payout($1, $2::jsonb, 'ach', now(), $3, $4::uuid) as env`;
  const ADJUST = `select public.fin_record_adjustment($1, $2, $3, 'Race', $4, $5::uuid, $6) as env`;

  /** Requests whose cached row differs from a fresh fin_derive (updated_at aside), or closed v2 jobs with no row. */
  const drift = () =>
    db.admin<{ request_id: number; cached: unknown; derived: unknown }>(
      `select c.request_id::int as request_id, to_jsonb(c) - 'updated_at' as cached, to_jsonb(d) - 'updated_at' as derived
         from public."MaintenanceRequestFinancials" c
         cross join lateral private.fin_derive(c.request_id) d
        where (to_jsonb(c) - 'updated_at') is distinct from (to_jsonb(d) - 'updated_at')
       union all
       select r.id::int, null, null from public."MaintenanceRequests" r
        where r.workflow_version = 2 and r.work_stage in ('closed', 'cancelled')
          and not exists (select 1 from public."MaintenanceRequestFinancials" c where c.request_id = r.id)`,
    );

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

  test("[CON] two simultaneous payments that together overpay: exactly one lands, the other is OVERPAYMENT", async () => {
    const admin = await session(world.users.admin.id);
    const a = await session(world.users.admin.id);
    const b = await session(world.users.admin.id);
    const worker = await session(world.users.worker.id);
    const landlord = await session(world.users.landlord.id);
    for (let round = 0; round < ROUNDS; round++) {
      const { id, invoice } = await invoiced(admin, worker, landlord, `Two payments ${round}`);
      const [r1, r2] = await Promise.allSettled([
        a.run(PAY, [invoice, 15000, `A-${round}`, randomUUID()]),
        b.run(PAY, [invoice, 15000, `B-${round}`, randomUUID()]),
      ]);
      const won = [r1, r2].filter((r) => r.status === "fulfilled");
      const lost = [r1, r2].filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(won, `round ${round}`).toHaveLength(1);
      expect((lost[0].reason as { hint?: string }).hint).toBe("OVERPAYMENT");
      const [row] = await db.admin<{ paid: number; status: string; balance: number }>(
        `select (select sum(amount_cents)::int from public."LandlordTransactions" where invoice_id = $1) as paid,
                f.landlord_billing_status as status, f.landlord_balance_cents::int as balance
           from public."MaintenanceRequestFinancials" f where f.request_id = $2`,
        [invoice, id],
      );
      expect(row).toEqual({ paid: 15000, status: "partially_paid", balance: 9000 });
    }
  });

  test("[CON] two simultaneous payments that fit: both land and the cache sums both", async () => {
    const admin = await session(world.users.admin.id);
    const a = await session(world.users.admin.id);
    const b = await session(world.users.admin.id);
    const worker = await session(world.users.worker.id);
    const landlord = await session(world.users.landlord.id);
    for (let round = 0; round < ROUNDS; round++) {
      const { id, invoice } = await invoiced(admin, worker, landlord, `Two fitting payments ${round}`);
      const results = await Promise.allSettled([
        a.run(PAY, [invoice, 12000, `FA-${round}`, randomUUID()]),
        b.run(PAY, [invoice, 12000, `FB-${round}`, randomUUID()]),
      ]);
      expect(results.map((r) => r.status), `round ${round}`).toEqual(["fulfilled", "fulfilled"]);
      const [row] = await db.admin<{ status: string; paid: number; balance: number; events: number }>(
        `select f.landlord_billing_status as status, f.landlord_paid_cents::int as paid, f.landlord_balance_cents::int as balance,
                (select count(*)::int from public."MaintenanceWorkflowEvents" e where e.request_id = $1 and e.event_type = 'payment_recorded') as events
           from public."MaintenanceRequestFinancials" f where f.request_id = $1`,
        [id],
      );
      expect(row).toEqual({ status: "paid", paid: 24000, balance: 0, events: 2 });
    }

    // Proven overlap: the second payment waits on the invoice lock, then sees the first.
    const { invoice } = await invoiced(admin, worker, landlord, "Payment overlap");
    await a.begin();
    await a.query(PAY, [invoice, 20000, "OV-A", randomUUID()]);
    const bPid = await b.pid();
    await b.begin();
    const second = b.query(PAY, [invoice, 20000, "OV-B", randomUUID()]).then(
      () => "recorded",
      (e: Error & { hint?: string }) => e.hint ?? e.message,
    );
    await waitUntilBlocked(db, bPid);
    await a.commit();
    expect(await second).toBe("OVERPAYMENT");
    await b.rollback();
  });

  test("[CON] a double payout of one job: one payout item, the other call is NOT_DUE (or replays with the same key)", async () => {
    const admin = await session(world.users.admin.id);
    const a = await session(world.users.admin.id);
    const b = await session(world.users.admin.id);
    const worker = await session(world.users.worker.id);
    const landlord = await session(world.users.landlord.id);
    for (let round = 0; round < ROUNDS; round++) {
      const id = await closedJob(admin, worker, landlord, `Double payout ${round}`);
      const items = JSON.stringify([{ request_id: id }]);
      const [r1, r2] = await Promise.allSettled([
        a.run(PAYOUT, [world.staff.worker.id, items, `PA-${round}`, randomUUID()]),
        b.run(PAYOUT, [world.staff.worker.id, items, `PB-${round}`, randomUUID()]),
      ]);
      const won = [r1, r2].filter((r) => r.status === "fulfilled");
      const lost = [r1, r2].filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(won, `round ${round}`).toHaveLength(1);
      expect((lost[0].reason as { hint?: string }).hint).toBe("NOT_DUE");
      const [row] = await db.admin<{ items: number; payouts: number; status: string; events: number }>(
        `select (select count(*)::int from public."WorkerPayoutItems" where request_id = $1 and not voided) as items,
                (select count(distinct payout_id)::int from public."WorkerPayoutItems" where request_id = $1) as payouts,
                (select worker_payout_status from public."MaintenanceRequestFinancials" where request_id = $1) as status,
                (select count(*)::int from public."MaintenanceWorkflowEvents" where request_id = $1 and event_type = 'payout_recorded') as events`,
        [id],
      );
      expect(row).toEqual({ items: 1, payouts: 1, status: "paid", events: 1 });
    }

    // Same key from two tabs: both return the same envelope, one payout. A retry sends the
    // same arguments (the paid date as picked, or null), and the hash holds them as passed.
    const id = await closedJob(admin, worker, landlord, "Double payout same key");
    const items = JSON.stringify([{ request_id: id }]);
    const key = randomUUID();
    const SAME_PAYOUT = `select public.fin_record_payout($1, $2::jsonb, 'ach', null, $3, $4::uuid) as env`;
    const results = await Promise.allSettled([
      a.run<{ env: any }>(SAME_PAYOUT, [world.staff.worker.id, items, "SAME", key]),
      b.run<{ env: any }>(SAME_PAYOUT, [world.staff.worker.id, items, "SAME", key]),
    ]);
    expect(results.map((r) => r.status)).toEqual(["fulfilled", "fulfilled"]);
    const [e1, e2] = results.map((r) => (r as PromiseFulfilledResult<Array<{ env: any }>>).value[0].env);
    expect(e1).toEqual(e2);
    const [{ n }] = await db.admin<{ n: number }>(`select count(*)::int n from public."WorkerPayoutItems" where request_id = $1`, [id]);
    expect(n).toBe(1);

    // Proven overlap: the second payout waits on the job's lock, then finds it paid.
    const third = await closedJob(admin, worker, landlord, "Payout overlap");
    const thirdItems = JSON.stringify([{ request_id: third }]);
    await a.begin();
    await a.query(PAYOUT, [world.staff.worker.id, thirdItems, "OV-1", randomUUID()]);
    const bPid = await b.pid();
    await b.begin();
    const second = b.query(PAYOUT, [world.staff.worker.id, thirdItems, "OV-2", randomUUID()]).then(
      () => "paid twice",
      (e: Error & { hint?: string }) => e.hint ?? e.message,
    );
    await waitUntilBlocked(db, bPid);
    await a.commit();
    expect(await second).toBe("NOT_DUE");
    await b.rollback();
  });
  test("[CON] [W3] M2 two finance writers on one request, overlapping either way: the cache equals fin_derive", async () => {
    const admin = await session(world.users.admin.id);
    const a = await session(world.users.admin.id);
    const b = await session(world.users.admin.id);
    const worker = await session(world.users.worker.id);
    const landlord = await session(world.users.landlord.id);
    const VOID = `select public.fin_void_invoice($1, 'Raced', $2::uuid) as env`;
    const items = (id: number) => JSON.stringify([{ request_id: id }]);
    type Step = (id: number, invoice: number) => [string, unknown[]];
    const pay: Step = (_id, invoice) => [PAY, [invoice, 24000, `P-${randomUUID().slice(0, 6)}`, randomUUID()]];
    const payoutStep: Step = (id) => [PAYOUT, [world.staff.worker.id, items(id), `O-${randomUUID().slice(0, 6)}`, randomUUID()]];
    const voidStep: Step = (_id, invoice) => [VOID, [invoice, randomUUID()]];
    const dispute: Step = (id) => [ADJUST, [id, "landlord", 0, null, randomUUID(), "dispute"]];

    /** `first` runs in an open transaction; `second` must wait for it, then commit on fresh data. */
    async function overlap(title: string, first: Step, second: Step): Promise<number> {
      const { id, invoice } = await invoiced(admin, worker, landlord, title);
      await a.begin();
      const [sql1, p1] = first(id, invoice);
      if (sql1 === ADJUST) (p1 as unknown[])[3] = await version(id);
      await a.query(sql1, p1);
      const bPid = await b.pid();
      await b.begin();
      const [sql2, p2] = second(id, invoice);
      if (sql2 === ADJUST) (p2 as unknown[])[3] = await version(id);
      const done = b.query(sql2, p2).then(() => "ok", (e: Error) => e.message);
      await waitUntilBlocked(db, bPid);
      await a.commit();
      expect(await done, title).toBe("ok");
      await b.commit();
      expect(await drift(), title).toEqual([]);
      return id;
    }

    const statusOf = async (id: number) =>
      (await db.admin<{ l: string; w: string; s: string }>(
        `select landlord_billing_status l, worker_payout_status w, settlement_status s
           from public."MaintenanceRequestFinancials" where request_id = $1`, [id]))[0];

    // A payment and a payout, both ways round: settled.
    expect(await statusOf(await overlap("Payment then payout", pay, payoutStep))).toEqual({ l: "paid", w: "paid", s: "settled" });
    expect(await statusOf(await overlap("Payout then payment", payoutStep, pay))).toEqual({ l: "paid", w: "paid", s: "settled" });
    // A void (it inserts nothing that references the request, so only the request lock orders it)
    // against a payout or a dispute, both ways round.
    expect(await statusOf(await overlap("Void then payout", voidStep, payoutStep))).toEqual({ l: "unbilled", w: "paid", s: "open" });
    expect(await statusOf(await overlap("Payout then void", payoutStep, voidStep))).toEqual({ l: "unbilled", w: "paid", s: "open" });
    expect((await statusOf(await overlap("Dispute then void", dispute, voidStep))).l).toBe("disputed");
    expect((await statusOf(await overlap("Void then dispute", voidStep, dispute))).l).toBe("disputed");
  });

  test("[CON] [W3] M2 racing payments against payouts, adjustments and disputes never leaves drift (scheduled-invariant check)", async () => {
    const admin = await session(world.users.admin.id);
    const a = await session(world.users.admin.id);
    const b = await session(world.users.admin.id);
    const worker = await session(world.users.worker.id);
    const landlord = await session(world.users.landlord.id);
    for (let round = 0; round < ROUNDS; round++) {
      const { id, invoice } = await invoiced(admin, worker, landlord, `Mixed race ${round}`);
      const other = [
        () => b.run(PAYOUT, [world.staff.worker.id, JSON.stringify([{ request_id: id }]), `MR-${round}`, randomUUID()]),
        async () => b.run(ADJUST, [id, "worker", 500, await version(id), randomUUID(), "adjustment"]),
        async () => b.run(ADJUST, [id, "landlord", 0, await version(id), randomUUID(), "dispute"]),
      ][round % 3];
      const results = await Promise.allSettled([a.run(PAY, [invoice, 10000, `MP-${round}`, randomUUID()]), other()]);
      expect(results.map((r) => r.status), `round ${round}`).toEqual(["fulfilled", "fulfilled"]);
      // A void racing a payout on a second invoiced job (the void may lose to nothing: no payments).
      const second = await invoiced(admin, worker, landlord, `Void race ${round}`);
      await Promise.allSettled([
        a.run(`select public.fin_void_invoice($1, 'Raced', $2::uuid)`, [second.invoice, randomUUID()]),
        b.run(PAYOUT, [world.staff.worker.id, JSON.stringify([{ request_id: second.id }]), `VR-${round}`, randomUUID()]),
      ]);
      // Then more traffic on the same request, still racing.
      await Promise.allSettled([
        a.run(PAY, [invoice, 14000, `MP2-${round}`, randomUUID()]),
        b.run(PAYOUT, [world.staff.worker.id, JSON.stringify([{ request_id: id }]), `MR2-${round}`, randomUUID()]),
      ]);
      expect(await drift(), `round ${round}`).toEqual([]);
    }
    // The nightly-style invariant over every request in the database.
    expect(await drift()).toEqual([]);
    const [{ n }] = await admin.run<{ n: number }>(
      `select count(*)::int n from unnest(public.fin_report('exceptions')) e where e ->> 'kind' = 'ledger_drift'`);
    expect(n).toBe(0);
  });
});
