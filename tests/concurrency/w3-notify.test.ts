/**
 * [CON] W3 / WS-6 notifications under real concurrency (contract §2.3, §2.4).
 *
 * Runs only with DATABASE_URL (see existing-rpcs.test.ts):
 *   - two dispatchers claiming at once never get the same delivery (FOR UPDATE SKIP LOCKED),
 *     and the second does not wait for the first;
 *   - two sweeps at once expire an offer once and notify each person once.
 */
import { randomUUID } from "node:crypto";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { seedWorld, type World } from "../emulator/seed";
import { createConcurrencyDb, DATABASE_URL, Session, type ConcurrencyDb } from "./pg-db";

describe.skipIf(!DATABASE_URL)("[CON] real-Postgres concurrency: W3 notifications", () => {
  let db: ConcurrencyDb;
  let world: World;
  const clients: pg.Client[] = [];
  const sessions: Session[] = [];

  async function raw(): Promise<pg.Client> {
    const c = await db.connect();
    clients.push(c);
    return c;
  }

  const version = async (id: number) =>
    Number((await db.admin<{ v: number }>(`select row_version as v from public."MaintenanceRequests" where id = $1`, [id]))[0].v);

  async function offered(title: string): Promise<{ id: number; offer: number }> {
    const [row] = await db.admin<{ id: string }>(
      `insert into public."MaintenanceRequests"
         (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
       values ($1, $2, $3, $4, 'Race me.', 'Plumbing', true) returning id`,
      [world.units.a.id, world.property.id, world.tenants.tenant.id, title],
    );
    const id = Number(row.id);
    const admin = new Session(await db.connect(), world.users.admin.id);
    sessions.push(admin);
    const [r] = await admin.run<{ env: any }>(
      `select public.mr_create_offer($1, $2, '[{"kind":"labor","amount_cents":20000}]'::jsonb, 2000, null, null,
         null, 'Fix it', 'Repair', null, $3, $4::uuid) as env`,
      [id, world.staff.worker.id, await version(id), randomUUID()],
    );
    return { id, offer: Number(r.env.result.offer_id) };
  }

  beforeAll(async () => {
    db = await createConcurrencyDb(DATABASE_URL!);
    world = await seedWorld(db.seedDb, db.seedAuth, { trades: true });
    await db.admin(
      `insert into public."Settings" (key, value) values ('maintenance_workflow_v2_enabled', 'true'),
         ('notifications_email_enabled', 'true')
       on conflict (key) do update set value = excluded.value`,
    );
  }, 180_000);

  afterAll(async () => {
    await Promise.all([...clients.map((c) => c.end().catch(() => undefined)), ...sessions.map((s) => s.end().catch(() => undefined))]);
    await db?.drop();
  }, 60_000);

  test("[CON] two dispatchers claiming at once get disjoint deliveries, and the second does not wait", async () => {
    for (let i = 0; i < 6; i++) await offered(`Claim race ${i}`);
    const [due] = await db.admin<{ n: number }>(
      `select count(*)::int as n from public."NotificationDeliveries" where status = 'pending' and next_attempt_at <= now()`,
    );
    expect(due.n).toBeGreaterThanOrEqual(6);

    const a = await raw();
    const b = await raw();
    const CLAIM = `select delivery_id from public.notification_claim_deliveries($1, 300)`;
    await a.query("begin");
    await a.query(`set local role service_role`);
    const first = (await a.query(CLAIM, [3])).rows.map((r) => Number(r.delivery_id));
    expect(first).toHaveLength(3);

    // While A still holds its rows locked, B claims the rest without blocking.
    await b.query("begin");
    await b.query(`set local role service_role`);
    await b.query(`set local lock_timeout = '2s'`);
    const second = (await b.query(CLAIM, [100])).rows.map((r) => Number(r.delivery_id));
    await b.query("commit");
    await a.query("commit");

    expect(second.filter((id) => first.includes(id))).toEqual([]);
    expect(first.length + second.length).toBe(due.n);
    const [leased] = await db.admin<{ n: number }>(
      `select count(*)::int as n from public."NotificationDeliveries" where status = 'pending' and next_attempt_at <= now()`,
    );
    expect(leased.n).toBe(0);
  });

  test("[CON] two sweeps at once expire an offer once and notify each person once", async () => {
    for (let round = 0; round < 4; round++) {
      const { id, offer } = await offered(`Sweep race ${round}`);
      await db.admin(`update public."MaintenanceJobOffers" set expires_at = now() - interval '1 minute' where id = $1`, [offer]);
      const s1 = await raw();
      const s2 = await raw();
      const SWEEP = `select private.run_workflow_sweeps(now()) as r`;
      const results = await Promise.allSettled([s1.query(SWEEP), s2.query(SWEEP)]);
      expect(results.map((r) => r.status), `round ${round}`).toEqual(["fulfilled", "fulfilled"]);
      const [row] = await db.admin<{ status: string; events: number; expire_events: number; notes: number; dupes: number }>(
        `select (select status from public."MaintenanceJobOffers" where id = $2) as status,
                (select count(*)::int from public."MaintenanceWorkflowEvents" where request_id = $1 and event_type = 'offer_expired') as events,
                (select count(*)::int from public."MaintenanceOfferEvents" where offer_id = $2 and kind = 'expire') as expire_events,
                (select count(*)::int from public."NotificationRecipients" r
                   join public."MaintenanceWorkflowEvents" e on e.id = r.event_id
                  where e.request_id = $1 and e.event_type = 'offer_expired') as notes,
                (select count(*)::int from (
                   select r.user_id from public."NotificationRecipients" r
                     join public."MaintenanceWorkflowEvents" e on e.id = r.event_id
                    where e.request_id = $1 group by r.event_id, r.user_id having count(*) > 1) d) as dupes`,
        [id, offer],
      );
      // admin + the worker, once each.
      expect(row).toEqual({ status: "expired", events: 1, expire_events: 1, notes: 2, dupes: 0 });
      await s1.end();
      await s2.end();
      clients.splice(clients.indexOf(s1), 1);
      clients.splice(clients.indexOf(s2), 1);
    }
  });
});
