/**
 * [HAR] The QA harness itself (WS-7): the extra personas and raw SQL as a role.
 *
 *   admin2   a second admin login, suspended unless asked for, so the standard
 *            world keeps exactly one approved admin;
 *   worker3  an approved worker whose trades differ from worker / worker2;
 *   sqlAs    one SQL statement under `role authenticated` (or anon) with the
 *            persona's JWT claims, so RLS, grants and security_invoker views
 *            apply. It reaches joins and views the REST emulator refuses (EMU001).
 */
import { beforeEach, describe, expect, test } from "vitest";
import {
  approveSecondAdmin,
  clientFor,
  EmulatorError,
  expectOk,
  PERSONAS,
  resetWorld,
  sql,
  sqlAs,
  WORKER_TRADES,
  type World,
} from "../support/harness";

let world: World;

async function request(title: string, category = "Plumbing"): Promise<number> {
  const [row] = await sql<{ id: string }>(
    `insert into public."MaintenanceRequests"
       (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
     values ($1, $2, $3, $4, 'Details.', $5, true) returning id`,
    [world.units.a.id, world.property.id, world.tenants.tenant.id, title, category],
  );
  return Number(row.id);
}

describe("[HAR] personas", () => {
  beforeEach(async () => {
    world = await resetWorld();
  });

  test("[HAR] the standard world has exactly one approved admin; admin2 exists but is suspended", async () => {
    const admins = await sql<{ email: string; account_status: string }>(
      `select u.email, r.account_status from public.user_roles r join auth.users u on u.id = r.user_id
        where r.role = 'admin' order by r.account_status`,
    );
    expect(admins).toEqual([
      { email: PERSONAS.admin.email, account_status: "approved" },
      { email: PERSONAS.admin2.email, account_status: "suspended" },
    ]);
    expect(world.users.admin2.id).toBeTruthy();
  });

  test("[HAR] resetWorld({ secondAdmin: true }) gives two approved admins who both act as admin", async () => {
    world = await resetWorld({ secondAdmin: true });
    for (const persona of ["admin", "admin2"] as const) {
      const rows = await sqlAs<{ is_admin: boolean }>(persona, `select private.is_admin() as is_admin`);
      expect(rows, persona).toEqual([{ is_admin: true }]);
      const client = await clientFor(persona);
      const staff = expectOk(await client.from("Staff").select("id"));
      expect(staff.length, `${persona} reads every Staff row`).toBeGreaterThanOrEqual(4);
    }
  });

  test("[HAR] approveSecondAdmin() turns admin2 on in the current world", async () => {
    expect(await sqlAs("admin2", `select private.is_admin() as is_admin`)).toEqual([{ is_admin: false }]);
    await approveSecondAdmin();
    expect(await sqlAs("admin2", `select private.is_admin() as is_admin`)).toEqual([{ is_admin: true }]);
  });

  test("[HAR] worker3 is an approved maintenance Staff login with its own staff row", async () => {
    const [link] = await sql<{ role: string; account_status: string; staff_id: string }>(
      `select role::text, account_status, staff_id from public.user_roles where user_id = $1`,
      [world.users.worker3.id],
    );
    expect(link).toMatchObject({ role: "maintenance", account_status: "approved" });
    expect(Number(link.staff_id)).toBe(world.staff.worker3.id);
    const mine = expectOk(await (await clientFor("worker3")).from("Staff").select("id, email"));
    expect(mine).toEqual([{ id: world.staff.worker3.id, email: PERSONAS.worker3.email }]);
  });

  test("[HAR] with { trades: true } the three workers' trades are set and pairwise disjoint", async () => {
    const plain = await sql<{ n: number }>(`select count(*)::int as n from public."Staff" where services <> '{}'`);
    expect(plain[0].n, "the standard world leaves every trade list empty").toBe(0);

    world = await resetWorld({ trades: true });
    const services = async (id: number) =>
      (await sql<{ services: string[] }>(`select services from public."Staff" where id = $1`, [id]))[0].services;
    const w1 = await services(world.staff.worker.id);
    const w2 = await services(world.staff.worker2.id);
    const w3 = await services(world.staff.worker3.id);
    expect(w1).toEqual([...WORKER_TRADES.worker]);
    expect(w2).toEqual([...WORKER_TRADES.worker2]);
    expect(w3).toEqual([...WORKER_TRADES.worker3]);
    for (const trade of w3) {
      expect(w1, trade).not.toContain(trade);
      expect(w2, trade).not.toContain(trade);
    }
    for (const trade of w2) expect(w1, trade).not.toContain(trade);
  });

  test("[HAR] worker3 sees a pooled job in its trade; worker and worker2 do not", async () => {
    world = await resetWorld({ trades: true });
    const id = await request("Back door will not lock", "Locks / keys / doors");
    await sqlAs("admin", `select (public.offer_maintenance_request($1, now() + interval '1 day', 80, 120)).id`, [id]);
    const sees = async (persona: "worker" | "worker2" | "worker3") =>
      (await sqlAs<{ id: string }>(persona, `select id from public."MaintenanceRequests" where id = $1`, [id])).length;
    expect(await sees("worker3")).toBe(1);
    expect(await sees("worker")).toBe(0);
    expect(await sees("worker2")).toBe(0);
  });
});

describe("[HAR] sqlAs: raw SQL as a persona", () => {
  beforeEach(async () => {
    world = await resetWorld();
  });

  test("[HAR] a join the REST emulator cannot express runs under the caller's RLS", async () => {
    const mine = await request("Leaky tap");
    await sql(
      `insert into public."MaintenanceRequests" (unit_id, property_id, submitted_by_tenant_id, title, description, category)
       values ($1, $2, $3, 'Tom''s', 'x', 'Plumbing')`,
      [world.units.b.id, world.property.id, world.tenants.tenant2.id],
    );
    const query = `select r.id, u.unit_label from public."MaintenanceRequests" r
                     join public."Units" u on u.id = r.unit_id order by r.id`;
    expect(await sqlAs("tenant", query)).toEqual([{ id: mine, unit_label: "1A" }]);
    expect(await sqlAs("landlord", query)).toHaveLength(2);
    expect(await sqlAs("landlord2", query)).toEqual([]);
    expect(await sqlAs("admin", query)).toHaveLength(2);
  });

  test("[HAR] auth.uid() and the JWT claims are the persona's", async () => {
    const [row] = await sqlAs<{ uid: string; role: string; jwt_email: string }>(
      "worker2",
      `select auth.uid()::text as uid, current_user::text as role, auth.jwt() ->> 'email' as jwt_email`,
    );
    expect(row).toEqual({ uid: world.users.worker2.id, role: "authenticated", jwt_email: PERSONAS.worker2.email });
  });

  test("[HAR] anon runs as the anon role with no user", async () => {
    const [row] = await sqlAs<{ uid: string | null; role: string }>(
      "anon",
      `select auth.uid()::text as uid, current_user::text as role`,
    );
    expect(row).toEqual({ uid: null, role: "anon" });
    expect(await sqlAs("anon", `select id from public."MaintenanceRequests"`).catch((e: EmulatorError) => e.code)).toBe(
      "42501",
    );
  });

  test("[HAR] a refusal carries the SQLSTATE", async () => {
    // RLS-filtered reads return no rows; a revoked function is a hard 42501.
    expect(await sqlAs("tenant", `select amount from public."MaintenanceRequestWorkerPrices"`)).toEqual([]);
    const err = await sqlAs("tenant", `select private.w0_correct_internal_comment_audience(null)`).catch((e) => e);
    expect(err).toBeInstanceOf(EmulatorError);
    expect((err as EmulatorError).code).toBe("42501");
  });

  test("[HAR] views run with the caller's rights (security_invoker)", async () => {
    const tenants = await sqlAs<{ id: string }>("tenant", `select id from public."Tenants"`);
    expect(tenants.map((t) => Number(t.id))).toEqual([world.tenants.tenant.id]);
  });

  test("[HAR] writes commit by default and roll back on request", async () => {
    const id = await request("Rollback probe");
    const comment = `insert into public."MaintenanceRequestComments"
                       (maintenance_request_id, author_user_id, author_role, author_tenant_id, body, visibility)
                     values ($1, auth.uid(), 'tenant', $2, $3, 'tenant_visible') returning id`;
    await sqlAs("tenant", comment, [id, world.tenants.tenant.id, "kept"]);
    await sqlAs("tenant", comment, [id, world.tenants.tenant.id, "undone"], { rollback: true });
    const bodies = await sql<{ body: string }>(
      `select body from public."MaintenanceRequestComments" where maintenance_request_id = $1`,
      [id],
    );
    expect(bodies.map((b) => b.body)).toEqual(["kept"]);
  });

  test("[HAR] an unknown login is a clear error, not a silent anon query", async () => {
    const err = await sqlAs({ email: "nobody@test.local" }, `select 1`).catch((e) => e);
    expect(String(err)).toMatch(/no login with email/i);
  });
});
