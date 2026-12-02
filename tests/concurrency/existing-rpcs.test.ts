/**
 * [CON] Concurrency on a real Postgres (plan §18.3; Appendix B follow-up #4).
 *
 * Runs only with DATABASE_URL (CI job "concurrency (postgres 17)"; locally,
 * any Postgres 15+ you can create databases on). Without it the suite is
 * skipped, so `pnpm test` stays green.
 *
 *   DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres pnpm test:concurrency
 *
 * Each case runs genuinely parallel transactions on separate connections. The
 * "overlap" cases also prove the overlap: the second transaction is seen
 * waiting on a row lock (pg_stat_activity) before the first commits.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { seedWorld, type World } from "../emulator/seed";
import { createConcurrencyDb, DATABASE_URL, Session, waitUntilBlocked, type ConcurrencyDb } from "./pg-db";

const ROUNDS = 10;

const SKIP_MESSAGE =
  "[CON] skipped: DATABASE_URL is not set. These tests need a real Postgres " +
  "(e.g. DATABASE_URL=postgres://postgres:postgres@127.0.0.1:5432/postgres pnpm test:concurrency).";

if (!DATABASE_URL) {
  if (process.env.CONCURRENCY_REQUIRED === "1") {
    // The CI job sets this, so a missing DATABASE_URL fails instead of skipping to green.
    describe("[CON] real-Postgres concurrency", () => {
      test("[CON] DATABASE_URL is set", () => {
        expect(DATABASE_URL, "CONCURRENCY_REQUIRED=1 but DATABASE_URL is not set").toBeDefined();
      });
    });
  } else {
    console.info(SKIP_MESSAGE);
    describe("[CON] real-Postgres concurrency", () => {
      test.skip(SKIP_MESSAGE, () => {});
    });
  }
}

describe.skipIf(!DATABASE_URL)("[CON] real-Postgres concurrency: existing RPCs", () => {
  let db: ConcurrencyDb;
  let world: World;
  const sessions: Session[] = [];

  async function session(userId: string): Promise<Session> {
    const s = new Session(await db.connect(), userId);
    sessions.push(s);
    return s;
  }

  /** A pooled Plumbing job both Sam and Riley may accept. */
  async function pooledJob(admin: Session, title: string): Promise<number> {
    const [row] = await db.admin<{ id: string }>(
      `insert into public."MaintenanceRequests"
         (unit_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
       values ($1, $2, $3, 'Race me.', 'Plumbing', true) returning id`,
      [world.units.a.id, world.tenants.tenant.id, title],
    );
    const id = Number(row.id);
    await admin.run(
      `select (public.offer_maintenance_request($1, date_trunc('day', now()) + interval '1 day 9 hours', 100, 150,
               date_trunc('day', now()) + interval '1 day 12 hours')).id`,
      [id],
    );
    return id;
  }

  let leaseId = 0;
  let nextPeriod = 0;

  /** A fresh rent charge (its own billing month) on Tom's lease. */
  async function charge(amount: number): Promise<number> {
    const months = nextPeriod++;
    const [row] = await db.admin<{ id: string }>(
      `insert into public."RentCharges" (lease_id, period, due_date, amount, amount_paid, status)
       values ($1, to_char(date_trunc('month', now()) + make_interval(months => $3::int), 'YYYY-MM'),
               (date_trunc('month', now()) + make_interval(months => $3::int))::date, $2, 0,
               private.rent_charge_status_for_paid($2::numeric, 0::numeric,
                 (date_trunc('month', now()) + make_interval(months => $3::int))::date))
       returning id`,
      [leaseId, amount, months],
    );
    return Number(row.id);
  }

  const PAY = `select (public.record_payment($1, $2, 'ach', $3, null, now(), $4::uuid)).amount_paid::text as paid`;

  beforeAll(async () => {
    db = await createConcurrencyDb(DATABASE_URL!);
    world = await seedWorld(db.seedDb, db.seedAuth, { trades: true });
    const [lease] = await db.admin<{ id: string }>(
      `insert into public."Leases" (unit_id, primary_tenant_id, start_date, end_date, monthly_rent, deposit, rent_due_day, late_fee, status)
       values ($1, $2, current_date - 30, current_date + 1500, 1400, 1400, 1, 50, 'active') returning id`,
      [world.units.b.id, world.tenants.tenant2.id],
    );
    leaseId = Number(lease.id);
    await db.admin(`update public."Staff" set services = '{Plumbing}' where id = any($1::bigint[])`, [
      `{${world.staff.worker.id},${world.staff.worker2.id}}`,
    ]);
  }, 180_000);

  afterAll(async () => {
    await Promise.all(sessions.map((s) => s.end().catch(() => undefined)));
    await db?.drop();
  }, 60_000);

  test("[CON] the runner is a real server with separate backends", async () => {
    const [v] = await db.admin<{ server_version_num: string }>(`show server_version_num`);
    expect(Number(v.server_version_num)).toBeGreaterThanOrEqual(150000);
    const a = await session(world.users.worker.id);
    const b = await session(world.users.worker2.id);
    expect(await a.pid()).not.toBe(await b.pid());
    expect(db.migrations.at(-1)?.source).toBe("repo");
  });

  test("[CON] two workers accept the same pooled job at the same instant: exactly one wins", async () => {
    const admin = await session(world.users.admin.id);
    const sam = await session(world.users.worker.id);
    const riley = await session(world.users.worker2.id);
    const winners: string[] = [];
    for (let round = 0; round < ROUNDS; round++) {
      const id = await pooledJob(admin, `Race ${round}`);
      const accept = `select (public.accept_maintenance_request($1)).assigned_staff_id::int as staff`;
      const [a, b] = await Promise.allSettled([sam.run(accept, [id]), riley.run(accept, [id])]);
      const won = [a, b].filter((r) => r.status === "fulfilled");
      const lost = [a, b].filter((r): r is PromiseRejectedResult => r.status === "rejected");
      expect(won, `round ${round}: exactly one accept succeeds`).toHaveLength(1);
      expect(String(lost[0].reason?.message)).toMatch(/already been taken|not available/i);

      const [row] = await db.admin<{ status: string; staff: number; scheduled: number }>(
        `select status, assigned_staff_id::int as staff,
                (select count(*)::int from public."MaintenanceRequestStatusHistory" h
                  where h.maintenance_request_id = r.id and h.to_status = 'Scheduled') as scheduled
           from public."MaintenanceRequests" r where id = $1`,
        [id],
      );
      const winnerStaff = (won[0] as PromiseFulfilledResult<Array<{ staff: number }>>).value[0].staff;
      expect(row).toEqual({ status: "Scheduled", staff: winnerStaff, scheduled: 1 });
      winners.push(winnerStaff === world.staff.worker.id ? "sam" : "riley");
    }
    expect(winners).toHaveLength(ROUNDS);
  });

  test("[CON] overlap: the second accept waits on the first's row lock, then is refused", async () => {
    const admin = await session(world.users.admin.id);
    const sam = await session(world.users.worker.id);
    const riley = await session(world.users.worker2.id);
    const id = await pooledJob(admin, "Overlap");

    await sam.begin();
    await sam.query(`select (public.accept_maintenance_request($1)).id`, [id]);
    const rileyPid = await riley.pid(); // before the blocking call: one connection runs one query at a time
    await riley.begin();
    const rileyTry = riley.query(`select (public.accept_maintenance_request($1)).id`, [id]).then(
      () => "accepted",
      (e: Error) => e.message,
    );
    await waitUntilBlocked(db, rileyPid);
    await sam.commit();
    expect(await rileyTry).toMatch(/already been taken/i);
    await riley.rollback();

    const [row] = await db.admin<{ staff: number }>(
      `select assigned_staff_id::int as staff from public."MaintenanceRequests" where id = $1`,
      [id],
    );
    expect(row.staff).toBe(world.staff.worker.id);
  });

  test("[CON] two concurrent record_payment calls with the same idempotency key record one payment", async () => {
    const a = await session(world.users.admin.id);
    const b = await session(world.users.admin.id);
    for (let round = 0; round < ROUNDS; round++) {
      const chargeId = await charge(1400);
      const key = randomUUID();
      const results = await Promise.allSettled([
        a.run<{ paid: string }>(PAY, [chargeId, 600, "ACH-same", key]),
        b.run<{ paid: string }>(PAY, [chargeId, 600, "ACH-same", key]),
      ]);
      expect(
        results.map((r) => (r.status === "fulfilled" ? Number(r.value[0].paid) : String(r.reason))),
        `round ${round}: both calls succeed; the second is a replay`,
      ).toEqual([600, 600]);
      const [row] = await db.admin<{ payments: number; paid: number }>(
        `select (select count(*)::int from public."Payments" p where p.charge_id = c.id) as payments,
                c.amount_paid::float8 as paid
           from public."RentCharges" c where c.id = $1`,
        [chargeId],
      );
      expect(row).toEqual({ payments: 1, paid: 600 });
    }
  });

  test("[CON] overlap: a replay that waited on the charge lock sees the first payment and records nothing", async () => {
    const a = await session(world.users.admin.id);
    const b = await session(world.users.admin.id);
    const chargeId = await charge(1400);
    const key = randomUUID();

    await a.begin();
    await a.query(PAY, [chargeId, 250, "ACH-overlap", key]);
    const bPid = await b.pid();
    await b.begin();
    const second = b.query<{ paid: string }>(PAY, [chargeId, 250, "ACH-overlap", key]);
    await waitUntilBlocked(db, bPid);
    await a.commit();
    expect(Number((await second)[0].paid)).toBe(250);
    await b.commit();

    const [row] = await db.admin<{ payments: number }>(
      `select count(*)::int as payments from public."Payments" where charge_id = $1`,
      [chargeId],
    );
    expect(row.payments).toBe(1);
  });

  test("[CON] concurrent record_payment calls with different keys on one charge lose no update", async () => {
    const admins = await Promise.all([1, 2, 3, 4].map(() => session(world.users.admin.id)));
    const chargeId = await charge(5000);
    const amounts = [100, 50, 25.5, 10.25, 200, 75, 33.33, 6.67];
    // Each connection pays its share back to back; the four connections run at once.
    await Promise.all(
      admins.map(async (s, i) => {
        for (const amount of amounts.filter((_, j) => j % admins.length === i)) {
          await s.run(PAY, [chargeId, amount, `ACH-${amount}`, randomUUID()]);
        }
      }),
    );
    const expected = amounts.reduce((sum, a) => sum + Math.round(a * 100), 0) / 100;
    const [row] = await db.admin<{ payments: number; sum: string; paid: string; status: string }>(
      `select (select count(*)::int from public."Payments" p where p.charge_id = c.id) as payments,
              (select sum(p.amount)::text from public."Payments" p where p.charge_id = c.id) as sum,
              c.amount_paid::text as paid, c.status
         from public."RentCharges" c where c.id = $1`,
      [chargeId],
    );
    expect(row.payments).toBe(amounts.length);
    expect(Number(row.sum)).toBe(expected);
    expect(Number(row.paid), "amount_paid equals the sum of payments: no lost update").toBe(expected);
  });

  test("[CON] overlap: a second payment on the same charge waits for the first, then adds to it", async () => {
    const a = await session(world.users.admin.id);
    const b = await session(world.users.admin.id);
    const chargeId = await charge(1400);

    await a.begin();
    await a.query(PAY, [chargeId, 100, "ACH-a", randomUUID()]);
    const bPid = await b.pid();
    await b.begin();
    const second = b.query<{ paid: string }>(PAY, [chargeId, 50, "ACH-b", randomUUID()]);
    await waitUntilBlocked(db, bPid);
    await a.commit();
    expect(Number((await second)[0].paid)).toBe(150);
    await b.commit();
  });
});
