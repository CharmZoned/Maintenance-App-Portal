/**
 * W1 — Wave 1 schema and pricing core (docs/plans/maintenance-workflow-v2.md
 * §3, §5.1, §8.1, §8.2, §8.4, §9, §11; Appendix B follow-up #1).
 *
 *   20261202100000_w1_request_workflow_columns   v2 columns, stage→status, insert/version/validate triggers
 *   20261202100100_w1_pricing_fn                 private.compute_maintenance_price (parity: w1-pricing-parity)
 *   20261202100200_w1_pricing_tables             pricing/negotiation tables, RLS, guards, resolve_markup_*
 *   20261202100300_w1_approval_backstop          scheduled/in_progress ⇒ approved or emergency
 *   20261202100400_w1_events_idempotency         MaintenanceWorkflowEvents, private.rpc_idempotency
 *   20261202100500_w1_legacy_guards              protect trigger v2 check, legacy price guard, column grants
 *   20261202100600_w1_backfill_legacy_prices     legacy price versions
 *   20261202100700_w1_staff_notes_admin_write    staff notes written by the office only
 *
 * The Wave 2 RPCs do not exist yet, so v2 rows are moved with superuser SQL
 * under lg.mr_flow 'v2_test' (what a v2 RPC sets), and fixtures are written
 * with superuser SQL.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import {
  anonClient,
  clientFor,
  expectDenied,
  expectOk,
  pngFile,
  resetWorld,
  signInApp,
  sql,
  type PersonaKey,
  type World,
} from "../support/harness";
import { EMULATOR_URL } from "../support/ports";

let world: World;
const clients = {} as Record<PersonaKey, SupabaseClient>;
let admin: SupabaseClient;
let sam: SupabaseClient;

type SqlResult<T> = { rows: T[]; error: { code: string | null; message: string } | null };

/** Superuser SQL that reports the SQLSTATE instead of throwing. */
async function sqlTry<T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<SqlResult<T>> {
  const res = await fetch(`${EMULATOR_URL}/__emulator/sql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, params }),
  });
  const body = (await res.json()) as { rows?: T[]; code?: string | null; message?: string };
  return res.ok
    ? { rows: body.rows ?? [], error: null }
    : { rows: [], error: { code: body.code ?? null, message: body.message ?? "" } };
}

async function setV2(value: "true" | "false" | null): Promise<void> {
  if (value === null) {
    await sql(`delete from public."Settings" where key = 'maintenance_workflow_v2_enabled'`);
    return;
  }
  await sql(
    `insert into public."Settings" (key, value) values ('maintenance_workflow_v2_enabled', $1)
     on conflict (key) do update set value = excluded.value`,
    [value],
  );
}

/** A tenant-reported request on Unit 1A (Lena's Maple Court), version chosen by the setting. */
async function newRequest(title: string): Promise<number> {
  const [row] = await sql<{ id: string }>(
    `insert into public."MaintenanceRequests"
       (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
     values ($1, $2, $3, $4, 'Details from the tenant.', 'Plumbing', true) returning id`,
    [world.units.a.id, world.property.id, world.tenants.tenant.id, title],
  );
  return Number(row.id);
}

async function newV2Request(title: string): Promise<number> {
  await setV2("true");
  try {
    return await newRequest(title);
  } finally {
    await setV2("false");
  }
}

/** UPDATE a request as a v2 workflow RPC would: lg.mr_flow = 'v2_test' for this statement's transaction. */
function v2Update(id: number, set: string, params: unknown[] = []) {
  return sqlTry<Record<string, unknown>>(
    `with f as (select set_config('lg.mr_flow', 'v2_test', true) as flow)
     update public."MaintenanceRequests" set ${set}
      where id = $1 and (select count(*) from f) = 1
     returning *`,
    [id, ...params],
  );
}

async function makeVersion(
  requestId: number,
  opts: { lines?: unknown[]; bps?: number; status?: "draft" | "proposed"; kind?: string } = {},
): Promise<number> {
  const [r] = await sql<{ id: string }>(
    `select private.create_price_version($1, $2, $3, $4::jsonb, $5, null, null, 'override') as id`,
    [
      requestId,
      opts.kind ?? "initial",
      opts.status ?? "proposed",
      JSON.stringify(opts.lines ?? [{ kind: "labor", amount_cents: 20000 }]),
      opts.bps ?? 2000,
    ],
  );
  return Number(r.id);
}

async function approveVersion(versionId: number): Promise<void> {
  await sql(`update public."MaintenancePriceVersions" set status = 'approved', approved_at = now() where id = $1`, [
    versionId,
  ]);
}

async function mr<T = Record<string, unknown>>(id: number): Promise<T> {
  const [r] = await sql<T>(`select * from public."MaintenanceRequests" where id = $1`, [id]);
  return r;
}

const count = async (table: string, where = "true", params: unknown[] = []) =>
  Number((await sql<{ n: string }>(`select count(*)::int as n from public."${table}" where ${where}`, params))[0].n);

const NEW_TABLES = [
  "MarkupRules",
  "MaintenancePriceVersions",
  "MaintenancePriceLines",
  "MaintenanceJobOffers",
  "MaintenanceOfferEvents",
  "LandlordApprovals",
  "MaintenanceChangeOrders",
  "MaintenanceVisits",
  "MaintenanceRequestWorkflow",
  "MaintenanceWorkflowEvents",
] as const;

const V2_COLUMNS = [
  "workflow_version",
  "work_stage",
  "hold_kind",
  "cancel_code",
  "admin_closed_at",
  "admin_closed_by",
  "cancelled_at",
  "row_version",
];

beforeAll(async () => {
  world = await resetWorld();
  const personas: PersonaKey[] = ["admin", "worker", "worker2", "tenant", "tenant2", "landlord", "landlord2", "pending"];
  const made = await Promise.all(personas.map((p) => clientFor(p)));
  personas.forEach((p, i) => (clients[p] = made[i]));
  admin = clients.admin;
  sam = clients.worker;
});

// ── Per-role visibility of every new table ───────────────────────────
describe("[W1] new tables: each role sees only its own slice", () => {
  let req: number;
  let other: number;
  let version: number;
  let offer: number;

  beforeAll(async () => {
    await sql(`insert into public."MarkupRules" (scope, markup_bps) values ('default', 1500)`);
    req = await newV2Request("Visibility fixture");
    other = await newV2Request("Draft approval fixture");
    // Authorized and assigned to Sam (stage authorized keeps status Open).
    const moved = await v2Update(req, `work_stage = 'authorized', assigned_staff_id = $2`, [world.staff.worker.id]);
    expect(moved.error).toBeNull();

    version = await makeVersion(req);
    const otherVersion = await makeVersion(other);
    [{ id: offer }] = (
      await sql<{ id: string }>(
        `insert into public."MaintenanceJobOffers" (request_id, price_version_id, staff_id, worker_amount_cents)
         values ($1, $2, $3, 20000) returning id`,
        [req, version, world.staff.worker.id],
      )
    ).map((r) => ({ id: Number(r.id) }));
    await sql(
      `insert into public."MaintenanceOfferEvents" (offer_id, seq, kind, actor_role, worker_amount_cents)
       values ($1, 1, 'offer', 'admin', 20000)`,
      [offer],
    );
    await sql(
      `insert into public."LandlordApprovals" (request_id, price_version_id, landlord_id, landlord_price_cents, status, requested_at)
       values ($1, $2, $3, 24000, 'pending', now())`,
      [req, version, world.landlord.id],
    );
    await sql(
      `insert into public."LandlordApprovals" (request_id, price_version_id, landlord_id, landlord_price_cents)
       values ($1, $2, $3, 24000)`,
      [other, otherVersion, world.landlord.id],
    );
    await sql(
      `insert into public."MaintenanceChangeOrders"
         (request_id, seq, staff_id, requested_by_role, scope_change, worker_delta_cents)
       values ($1, 1, $2, 'maintenance', 'Replace the shut-off valve too', 5000)`,
      [req, world.staff.worker.id],
    );
    await sql(
      `insert into public."MaintenanceVisits" (request_id, visit_no, staff_id, window_start)
       values ($1, 1, $2, now() + interval '1 day')`,
      [req, world.staff.worker.id],
    );
    await sql(`insert into public."MaintenanceRequestWorkflow" (request_id, current_price_version_id) values ($1, $2)`, [
      req,
      version,
    ]);
    await sql(
      `insert into public."MaintenanceWorkflowEvents" (request_id, event_type, axis, to_state)
       values ($1, 'offer_sent', 'approval', 'reviewing')`,
      [req],
    );
  });

  const ALL: PersonaKey[] = ["tenant", "tenant2", "worker", "worker2", "landlord", "landlord2", "pending", "admin"];
  const READERS: Record<(typeof NEW_TABLES)[number], PersonaKey[]> = {
    MarkupRules: ["admin"],
    MaintenancePriceVersions: ["admin"],
    MaintenancePriceLines: ["admin"],
    MaintenanceRequestWorkflow: ["admin"],
    MaintenanceWorkflowEvents: ["admin"],
    MaintenanceJobOffers: ["admin", "worker"],
    MaintenanceOfferEvents: ["admin", "worker"],
    MaintenanceChangeOrders: ["admin", "worker"],
    LandlordApprovals: ["admin", "landlord"],
    // No money: anyone who can select the request (tenant, assigned worker, landlord).
    MaintenanceVisits: ["admin", "tenant", "worker", "landlord"],
  };

  for (const table of NEW_TABLES) {
    test(`[W1] ${table}: readable by ${READERS[table].join(", ")} only, empty (no error) for everyone else`, async () => {
      for (const persona of ALL) {
        const { data: rows, error } = await clients[persona].from(table).select("*");
        expect(error, `${persona} reading ${table}`).toBeNull();
        if (READERS[table].includes(persona)) {
          expect(rows?.length ?? 0, `${persona} should see ${table}`).toBeGreaterThan(0);
        } else {
          expect(rows, `${persona} must see no ${table} rows`).toEqual([]);
        }
      }
      const anon = await anonClient().from(table).select("*");
      expect(anon.error !== null || (anon.data ?? []).length === 0, `anon reading ${table}`).toBe(true);
    });
  }

  test("[W1] the worker sees only their own offer amount; the landlord only sent approvals of their own", async () => {
    const offers = expectOk(await sam.from("MaintenanceJobOffers").select("*"));
    expect(offers).toEqual([expect.objectContaining({ id: offer, worker_amount_cents: 20000, staff_id: world.staff.worker.id })]);
    for (const row of offers as Record<string, unknown>[]) {
      expect(Object.keys(row).some((k) => /landlord|markup|profit|margin/.test(k))).toBe(false);
    }
    const approvals = expectOk(await clients.landlord.from("LandlordApprovals").select("*")) as Array<{
      status: string;
      request_id: number;
    }>;
    expect(approvals.map((a) => [a.request_id, a.status])).toEqual([[req, "pending"]]);
    const visits = expectOk(await clients.worker2.from("MaintenanceVisits").select("*"));
    expect(visits).toEqual([]);
  });

  test("[W1] after a reassignment the old worker still sees only their own offer and change order", async () => {
    await v2Update(req, `assigned_staff_id = $2`, [world.staff.worker2.id]);
    try {
      expect(expectOk(await clients.worker2.from("MaintenanceJobOffers").select("*"))).toEqual([]);
      expect(expectOk(await clients.worker2.from("MaintenanceChangeOrders").select("*"))).toEqual([]);
      expect(expectOk(await sam.from("MaintenanceChangeOrders").select("id"))).toHaveLength(1);
    } finally {
      await v2Update(req, `assigned_staff_id = $2`, [world.staff.worker.id]);
    }
  });

  test("[W1] no INSERT, UPDATE or DELETE from authenticated on any new table, admins included", async () => {
    const before = await Promise.all(NEW_TABLES.map((t) => count(t)));
    for (const persona of ["admin", "worker", "landlord", "tenant"] as const) {
      for (const table of NEW_TABLES) {
        const c = clients[persona];
        const ins = await c.from(table).insert({ request_id: req } as never).select();
        expect(ins.error, `${persona} INSERT ${table}`).not.toBeNull();
        const upd = await c.from(table).update({ created_at: new Date().toISOString() } as never).gte("created_at", "2000-01-01").select();
        expectDenied(upd, `${persona} UPDATE ${table}`);
        const del = await c.from(table).delete().gte("created_at", "2000-01-01").select();
        expectDenied(del, `${persona} DELETE ${table}`);
      }
    }
    expect(await Promise.all(NEW_TABLES.map((t) => count(t)))).toEqual(before);
  });

  test("[W1] grants: authenticated has SELECT only, anon nothing; no new table is published to Realtime", async () => {
    const grants = await sql<{ table_name: string; grantee: string; privilege_type: string }>(
      `select table_name, grantee, privilege_type from information_schema.role_table_grants
        where table_schema = 'public' and grantee in ('anon', 'authenticated') and table_name = any($1)`,
      [NEW_TABLES],
    );
    expect(grants.filter((g) => g.grantee === "anon")).toEqual([]);
    expect(new Set(grants.map((g) => g.privilege_type))).toEqual(new Set(["SELECT"]));
    expect(grants).toHaveLength(NEW_TABLES.length);
    const published = await sql<{ tablename: string }>(
      `select tablename from pg_publication_tables where pubname = 'supabase_realtime' and tablename = any($1)`,
      [NEW_TABLES],
    );
    expect(published).toEqual([]);
    const rls = await sql<{ relname: string; relrowsecurity: boolean; relforcerowsecurity: boolean }>(
      `select relname, relrowsecurity, relforcerowsecurity from pg_class
        where relnamespace = 'public'::regnamespace and relname = any($1)`,
      [NEW_TABLES],
    );
    expect(rls).toHaveLength(NEW_TABLES.length);
    expect(rls.every((r) => r.relrowsecurity && r.relforcerowsecurity)).toBe(true);
  });

  test("[W1] money stays off the request row: no money-like column on MaintenanceRequests", async () => {
    const cols = await sql<{ column_name: string }>(
      `select column_name from information_schema.columns
        where table_schema = 'public' and table_name = 'MaintenanceRequests'`,
    );
    expect(cols.map((c) => c.column_name).filter((c) => /price|cents|markup|profit|payout|amount|approv/.test(c))).toEqual([]);
  });
});

// ── workflow_version at insert ──────────────────────────────────────
describe("[W1] new requests get their workflow version from the server setting", () => {
  test("[W1] setting off: a tenant's request is v1 with no stage, exactly as before", async () => {
    await setV2("false");
    await signInApp("tenant");
    const wo = await data.submitTenantMaintenanceRequest({
      title: "Drip under sink",
      description: "Slow drip.",
      category: "Plumbing",
      permission_to_enter: true,
    });
    expect(await mr(wo.id)).toMatchObject({ workflow_version: 1, work_stage: null, row_version: 0, status: "Open" });
  });

  test("[W1] setting missing counts as off", async () => {
    await setV2(null);
    try {
      expect(await mr(await newRequest("No setting row"))).toMatchObject({ workflow_version: 1, work_stage: null });
    } finally {
      await setV2("false");
    }
  });

  test("[W1] a tenant cannot choose the version, stage or other v2 fields", async () => {
    const tenant = clients.tenant;
    const base = {
      title: "Sneaky",
      description: "Trying to pick the workflow.",
      category: "Plumbing",
      priority: "Normal",
      status: "Open",
      property_id: world.property.id,
      unit_id: world.units.a.id,
      submitted_by_tenant_id: world.tenants.tenant.id,
      permission_to_enter: true,
    };
    const extras = { workflow_version: 2, work_stage: "closed", row_version: 50, hold_kind: "parts", cancel_code: "other" };
    const v1 = expectOk(await tenant.from("MaintenanceRequests").insert({ ...base, ...extras }).select("*").single()) as {
      id: number;
    };
    expect(await mr(v1.id)).toMatchObject({ workflow_version: 1, work_stage: null, row_version: 0, hold_kind: null, cancel_code: null });

    await setV2("true");
    try {
      const v2 = expectOk(
        await tenant.from("MaintenanceRequests").insert({ ...base, ...extras, workflow_version: 1, work_stage: "in_progress" }).select("*").single(),
      ) as { id: number };
      expect(await mr(v2.id)).toMatchObject({ workflow_version: 2, work_stage: "submitted", status: "Open", row_version: 0, hold_kind: null });
    } finally {
      await setV2("false");
    }
  });

  test("[W1] setting on: tenant and admin creation paths make v2 'submitted' requests", async () => {
    await setV2("true");
    try {
      await signInApp("tenant");
      const t = await data.submitTenantMaintenanceRequest({
        title: "Heater out",
        description: "No heat.",
        category: "Heating / AC",
        permission_to_enter: false,
      });
      expect(await mr(t.id)).toMatchObject({ workflow_version: 2, work_stage: "submitted", status: "Open" });

      await signInApp("admin");
      const a = await data.createWorkOrder({ title: "Hallway light", unit_id: world.units.a.id, property_id: world.property.id });
      expect(await mr(a.id)).toMatchObject({ workflow_version: 2, work_stage: "submitted", status: "Open" });

      // A v2 request starts unassigned; assignment comes with authorization.
      const assigned = await admin
        .from("MaintenanceRequests")
        .insert({
          title: "Pre-assigned",
          description: "x",
          category: "Other",
          status: "Scheduled",
          property_id: world.property.id,
          assigned_staff_id: world.staff.worker.id,
          scheduled_for: new Date(Date.now() + 86400000).toISOString(),
        })
        .select();
      expect(assigned.error?.code).toBe("22023");
    } finally {
      await setV2("false");
    }
  });

  test("[W1] row_version is bumped by every update, v1 rows included", async () => {
    const id = await newRequest("Counter");
    await signInApp("admin");
    await data.updateWorkOrder(id, { title: "Counter 1" });
    await data.updateWorkOrder(id, { priority: "high" });
    expect((await mr<{ row_version: number }>(id)).row_version).toBe(2);
    const forged = await admin.from("MaintenanceRequests").update({ row_version: 99 } as never).eq("id", id).select();
    expect(forged.error).not.toBeNull();
    expect((await mr<{ row_version: number }>(id)).row_version).toBe(2);
  });
});

// ── stage → status ──────────────────────────────────────────────────
describe("[W1] legacy status follows the v2 stage", () => {
  test("[W1] private.legacy_status_for_stage maps every stage (§5.1)", async () => {
    const rows = await sql<{ stage: string; status: string | null }>(
      `select s as stage, private.legacy_status_for_stage(s) as status
         from unnest(array['submitted','reviewing','authorized','scheduled','in_progress','on_hold',
                           'work_completed','closed','cancelled','bogus']) as s`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.stage, r.status]))).toEqual({
      submitted: "Open",
      reviewing: "Open",
      authorized: "Open",
      scheduled: "Scheduled",
      in_progress: "In Progress",
      on_hold: "On Hold",
      work_completed: "Closed",
      closed: "Closed",
      cancelled: "Closed",
      bogus: null,
    });
    const [vol] = await sql<{ provolatile: string }>(
      `select provolatile from pg_proc where oid = 'private.legacy_status_for_stage(text)'::regprocedure`,
    );
    expect(vol.provolatile).toBe("i");
  });

  test("[W1] a v2 row whose status does not match its stage is refused, even inside a v2 flow", async () => {
    const id = await newV2Request("Mismatch");
    const bad = await v2Update(id, `work_stage = 'on_hold', hold_kind = 'parts'`);
    expect(bad.error?.code).toBe("23514");
    expect(bad.error?.message).toMatch(/does not match workflow stage/);
    expect(await mr(id)).toMatchObject({ work_stage: "submitted", status: "Open" });
    expect((await v2Update(id, `work_stage = 'reviewing'`)).error).toBeNull();
    expect(await mr(id)).toMatchObject({ work_stage: "reviewing", status: "Open", row_version: 1 });
  });

  test("[W1] CHECKs: v2 rows need a stage; v1 rows carry no v2 fields; v2 rows never use the legacy pool", async () => {
    const v1 = await newRequest("v1 checks");
    const stage = await sqlTry(
      `with f as (select set_config('lg.mr_flow', 'v2_test', true) as flow)
       update public."MaintenanceRequests" set work_stage = 'submitted' where id = $1 and (select count(*) from f) = 1`,
      [v1],
    );
    expect(stage.error?.code).toBe("23514");
    const v2 = await newV2Request("v2 checks");
    expect((await v2Update(v2, `work_stage = null`)).error?.code).toBe("23514");
    const pooled = await v2Update(v2, `offered_at = now(), scheduled_for = now() + interval '1 day'`);
    expect(pooled.error?.code).toBe("23514");
    expect(pooled.error?.message).toMatch(/mr_v2_no_pool/);
  });
});

// ── Approval backstop ───────────────────────────────────────────────
describe("[W1] approval backstop: no scheduling or work without an approved price or an active emergency", () => {
  const schedule = (id: number) =>
    v2Update(
      id,
      `work_stage = 'scheduled', status = 'Scheduled', assigned_staff_id = $2, scheduled_for = now() + interval '1 day'`,
      [world.staff.worker.id],
    );

  test("[W1] scheduled and in_progress are refused without approval, even for the superuser inside a v2 flow", async () => {
    const id = await newV2Request("Unapproved");
    const res = await schedule(id);
    expect(res.error?.code).toBe("P0001");
    expect(res.error?.message).toMatch(/no approved price/);
    const started = await v2Update(
      id,
      `work_stage = 'in_progress', status = 'In Progress', assigned_staff_id = $2, started_at = now()`,
      [world.staff.worker.id],
    );
    expect(started.error?.code).toBe("P0001");
    // A workflow row with only a current (unapproved) version is not enough.
    const v = await makeVersion(id);
    await sql(`insert into public."MaintenanceRequestWorkflow" (request_id, current_price_version_id) values ($1, $2)`, [id, v]);
    expect((await schedule(id)).error?.code).toBe("P0001");
    expect(await mr(id)).toMatchObject({ work_stage: "submitted", status: "Open", assigned_staff_id: null });
  });

  test("[W1] an admin cannot bypass it through the API either", async () => {
    const id = await newV2Request("Admin bypass");
    const direct = await admin
      .from("MaintenanceRequests")
      .update({ work_stage: "scheduled", status: "Scheduled" } as never)
      .eq("id", id)
      .select();
    expect(direct.error).not.toBeNull();
    await signInApp("admin");
    await expect(
      data.updateWorkOrder(id, {
        status: "scheduled",
        assigned_staff_id: world.staff.worker.id,
        scheduled_at: new Date(Date.now() + 86400000).toISOString(),
      }),
    ).rejects.toThrow();
    expect(await mr(id)).toMatchObject({ work_stage: "submitted", status: "Open", assigned_staff_id: null });
  });

  test("[W1] with an approved version the job can be scheduled; clearing the approval afterwards is refused", async () => {
    const id = await newV2Request("Approved");
    const v = await makeVersion(id);
    await approveVersion(v);
    await sql(`insert into public."MaintenanceRequestWorkflow" (request_id, approved_price_version_id) values ($1, $2)`, [id, v]);
    expect((await schedule(id)).error).toBeNull();
    expect(await mr(id)).toMatchObject({ work_stage: "scheduled", status: "Scheduled" });

    const cleared = await sqlTry(
      `update public."MaintenanceRequestWorkflow" set approved_price_version_id = null where request_id = $1`,
      [id],
    );
    expect(cleared.error?.code).toBe("P0001");
    const removed = await sqlTry(`delete from public."MaintenanceRequestWorkflow" where request_id = $1`, [id]);
    expect(removed.error?.code).toBe("42501");
  });

  test("[W1] an emergency authorizes only while its window is open", async () => {
    const id = await newV2Request("Burst pipe");
    const ev = await makeVersion(id, { kind: "emergency" });
    await sql(
      `insert into public."MaintenanceRequestWorkflow" (request_id, emergency_version_id, emergency_until, emergency_reason)
       values ($1, $2, now() - interval '1 minute', 'Water everywhere')`,
      [id, ev],
    );
    expect((await schedule(id)).error?.code).toBe("P0001");
    await sql(`update public."MaintenanceRequestWorkflow" set emergency_until = now() + interval '2 hours' where request_id = $1`, [id]);
    expect((await schedule(id)).error).toBeNull();
    const ended = await sqlTry(
      `update public."MaintenanceRequestWorkflow" set emergency_until = now() - interval '1 second' where request_id = $1`,
      [id],
    );
    expect(ended.error?.code).toBe("P0001");
  });

  test("[W1] workflow pointers cannot name another request's version, and only v2 requests get a workflow row", async () => {
    const a = await newV2Request("Pointer A");
    const b = await newV2Request("Pointer B");
    const vb = await makeVersion(b);
    const cross = await sqlTry(
      `insert into public."MaintenanceRequestWorkflow" (request_id, approved_price_version_id) values ($1, $2)`,
      [a, vb],
    );
    expect(cross.error?.code).toBe("23503");
    const v1 = await newRequest("Legacy job");
    const legacy = await sqlTry(`insert into public."MaintenanceRequestWorkflow" (request_id) values ($1)`, [v1]);
    expect(legacy.error?.code).toBe("22023");
  });
});

// ── Legacy writes cannot touch v2 rows ──────────────────────────────
describe("[W1] v2 guards: legacy direct writes are refused on v2 requests", () => {
  test("[W1] an admin cannot UPDATE work_stage (or any v2 column) directly", async () => {
    const id = await newV2Request("Direct stage");
    for (const column of V2_COLUMNS) {
      const res = await admin
        .from("MaintenanceRequests")
        .update({ [column]: column === "work_stage" ? "reviewing" : null } as never)
        .eq("id", id)
        .select();
      expect(res.error, column).not.toBeNull();
    }
    const raw = await sqlTry(`update public."MaintenanceRequests" set work_stage = 'reviewing' where id = $1`, [id]);
    expect(raw.error?.code).toBe("42501");
    expect(raw.error?.message).toMatch(/workflow actions/);
    expect(await mr(id)).toMatchObject({ work_stage: "submitted", row_version: 0 });
  });

  test("[W1] an admin's legacy status, assignment and schedule edits are refused on a v2 row; detail edits still work", async () => {
    const id = await newV2Request("Legacy edit");
    for (const patch of [
      { status: "On Hold", hold_reason: "x", next_follow_up_date: "2030-01-01" },
      { assigned_staff_id: world.staff.worker.id },
      { resolution_notes: "free text $500" },
    ]) {
      const res = await admin.from("MaintenanceRequests").update(patch).eq("id", id).select();
      expect(res.error?.code, JSON.stringify(patch)).toBe("42501");
    }
    const raw = await sqlTry(`update public."MaintenanceRequests" set status = 'Closed' where id = $1`, [id]);
    expect(raw.error?.code).toBe("42501");
    await signInApp("admin");
    await data.updateWorkOrder(id, { title: "Legacy edit (renamed)", priority: "urgent" });
    expect(await mr(id)).toMatchObject({ title: "Legacy edit (renamed)", priority: "Urgent", work_stage: "submitted", status: "Open" });
  });

  test("[W1] a v1 row cannot be switched to v2 by a direct update", async () => {
    const id = await newRequest("Adopt me");
    const raw = await sqlTry(`update public."MaintenanceRequests" set workflow_version = 2, work_stage = 'submitted' where id = $1`, [id]);
    expect(raw.error?.code).toBe("42501");
    expect((await mr(id)).workflow_version).toBe(1);
  });

  test("[W1] the legacy price tables refuse any write for a v2 request, for every role", async () => {
    const id = await newV2Request("No legacy price");
    for (const table of ["MaintenanceRequestWorkerPrices", "MaintenanceRequestLandlordPrices"]) {
      const res = await admin.from(table).upsert({ maintenance_request_id: id, amount: 100 }).select();
      expect(res.error?.code, table).toBe("42501");
      const raw = await sqlTry(`insert into public."${table}" (maintenance_request_id, amount) values ($1, 1)`, [id]);
      expect(raw.error?.code, table).toBe("42501");
    }
    await signInApp("admin");
    await expect(data.updateWorkOrder(id, { worker_price: 150 })).rejects.toThrow();
    expect(await count("MaintenanceRequestWorkerPrices", "maintenance_request_id = $1", [id])).toBe(0);
    expect(await count("MaintenanceRequestLandlordPrices", "maintenance_request_id = $1", [id])).toBe(0);
  });

  test("[W1] a v2 request cannot be deleted, by anyone", async () => {
    const id = await newV2Request("Keep me");
    const res = await admin.from("MaintenanceRequests").delete().eq("id", id).select();
    expect(res.error?.code).toBe("42501");
    expect((await sqlTry(`delete from public."MaintenanceRequests" where id = $1`, [id])).error?.code).toBe("42501");
    expect(await count("MaintenanceRequests", "id = $1", [id])).toBe(1);
  });
});

// ── Column grants keep every legacy flow working ────────────────────
describe("[W1] UPDATE is granted per column; every legacy client path still works", () => {
  test("[W1] authenticated has no table-level UPDATE, and no UPDATE on any v2 column", async () => {
    const [t] = await sql<{ can: boolean }>(
      `select has_table_privilege('authenticated', 'public."MaintenanceRequests"', 'UPDATE') as can`,
    );
    expect(t.can).toBe(false);
    const cols = await sql<{ column_name: string }>(
      `select column_name from information_schema.column_privileges
        where table_schema = 'public' and table_name = 'MaintenanceRequests'
          and grantee = 'authenticated' and privilege_type = 'UPDATE' order by column_name`,
    );
    expect(cols.map((c) => c.column_name)).toEqual(
      [
        "assigned_staff_id",
        "category",
        "closed_at",
        "description",
        "hold_reason",
        "next_follow_up_date",
        "permission_to_enter",
        "priority",
        "property_id",
        "resolution_notes",
        "scheduled_end_at",
        "scheduled_for",
        "started_at",
        "status",
        "submitted_by_tenant_id",
        "title",
        "unit_id",
        "vendor_id",
      ].sort(),
    );
  });

  test("[W1] regression: the admin creates, prices, edits, assigns and closes a v1 request", async () => {
    await signInApp("admin");
    const wo = await data.createWorkOrder({
      title: "Admin-made",
      description: "Office raised it.",
      unit_id: world.units.a.id,
      property_id: world.property.id,
      worker_price: 200,
      landlord_price: 240.5,
      notes: "Gate code 1234",
    });
    expect(wo).toMatchObject({ worker_price: 200, landlord_price: 240.5, notes: "Gate code 1234" });
    await data.updateWorkOrder(wo.id, {
      title: "Admin-made (edited)",
      category: "Electrical",
      priority: "high",
      description: "Edited.",
      permission_to_enter: true,
    });
    await data.updateWorkOrder(wo.id, { vendor_id: world.vendor.id });
    await data.updateWorkOrder(wo.id, { worker_price: 210, landlord_price: 252 });
    const when = new Date(Date.now() + 2 * 86400000);
    await data.updateWorkOrder(
      wo.id,
      {
        status: "scheduled",
        assigned_staff_id: world.staff.worker.id,
        scheduled_at: when.toISOString(),
        scheduled_end_at: new Date(when.getTime() + 2 * 3600000).toISOString(),
      },
      { previousStatus: "open" },
    );
    await data.updateWorkOrder(wo.id, { status: "in_progress" }, { previousStatus: "scheduled" });
    const closed = await data.updateWorkOrder(wo.id, { status: "closed", resolution_notes: "Done by office." }, { previousStatus: "in_progress" });
    expect(closed).toMatchObject({ status: "closed", worker_price: 210, landlord_price: 252, title: "Admin-made (edited)" });
    // Five row updates (the price-only save touches no request column).
    expect(await mr(wo.id)).toMatchObject({ workflow_version: 1, work_stage: null, row_version: 5 });
  });

  test("[W1] regression: the assigned worker starts, holds, resumes and completes a v1 job", async () => {
    const id = await newRequest("Worker flow");
    await sql(
      `update public."MaintenanceRequests" set status = 'Scheduled', assigned_staff_id = $2, scheduled_for = now() + interval '1 day' where id = $1`,
      [id, world.staff.worker.id],
    );
    await signInApp("worker");
    await data.updateWorkOrder(id, { status: "in_progress" }, { previousStatus: "scheduled" });
    await data.updateWorkOrder(
      id,
      { status: "on_hold", hold_reason: "Waiting for a part", next_follow_up_date: "2030-01-15" },
      { previousStatus: "in_progress" },
    );
    await data.updateWorkOrder(id, { status: "in_progress" }, { previousStatus: "on_hold" });
    await data.uploadMaintenancePhoto(id, pngFile("done.png"));
    const done = await data.updateWorkOrder(id, { status: "closed", resolution_notes: "Replaced the trap." }, { previousStatus: "in_progress" });
    expect(done.status).toBe("closed");
    expect(await mr(id)).toMatchObject({ status: "Closed", workflow_version: 1, resolution_notes: "Replaced the trap." });
  });
});

// ── Immutability ────────────────────────────────────────────────────
describe("[W1] price versions, lines, offers, approvals and events are immutable except their state", () => {
  let req: number;
  let version: number;

  beforeAll(async () => {
    req = await newV2Request("Immutability");
    version = await makeVersion(req);
  });

  test("[W1] a price version's numbers never change; only status/approved_at, along legal moves", async () => {
    for (const set of ["landlord_price_cents = 1", "markup_bps = 1000", "worker_comp_cents = 1", "scope_text_landlord = 'x'"]) {
      const res = await sqlTry(`update public."MaintenancePriceVersions" set ${set} where id = $1`, [version]);
      expect(res.error?.code, set).toBe("42501");
    }
    const early = await sqlTry(`update public."MaintenancePriceVersions" set approved_at = now() where id = $1`, [version]);
    expect(early.error?.code).toBe("42501");
    await approveVersion(version);
    const back = await sqlTry(`update public."MaintenancePriceVersions" set status = 'proposed' where id = $1`, [version]);
    expect(back.error?.code).toBe("P0001");
    expect((await sqlTry(`update public."MaintenancePriceVersions" set status = 'superseded' where id = $1`, [version])).error).toBeNull();
    const revive = await sqlTry(`update public."MaintenancePriceVersions" set status = 'approved' where id = $1`, [version]);
    expect(revive.error?.code).toBe("P0001");
    expect((await sqlTry(`delete from public."MaintenancePriceVersions" where id = $1`, [version])).error?.code).toBe("42501");
  });

  test("[W1] a version starts as draft/proposed/legacy, and its totals must match its lines", async () => {
    const id = await newV2Request("Totals");
    const approved = await sqlTry(
      `insert into public."MaintenancePriceVersions"
         (request_id, version_no, kind, status, approved_at, worker_comp_cents, markup_base_cents, markup_bps,
          markup_source, markup_cents, landlord_price_cents, markup_flag)
       values ($1, 1, 'initial', 'approved', now(), 0, 0, 1500, 'override', 0, 0, 'in_band')`,
      [id],
    );
    expect(approved.error?.code).toBe("22023");
    // Totals with no lines behind them: refused at commit.
    const forged = await sqlTry(
      `insert into public."MaintenancePriceVersions"
         (request_id, version_no, kind, status, worker_comp_cents, markup_base_cents, markup_bps,
          markup_source, markup_cents, landlord_price_cents, markup_flag)
       values ($1, 1, 'initial', 'proposed', 20000, 20000, 2000, 'override', 4000, 24000, 'in_band')`,
      [id],
    );
    expect(forged.error?.code).toBe("23514");
    expect(forged.error?.message).toMatch(/does not match its lines/);
    const v = await makeVersion(id);
    const extra = await sqlTry(
      `insert into public."MaintenancePriceLines" (version_id, line_no, kind, amount_cents, markup_applies)
       values ($1, 9, 'materials', 500, true)`,
      [v],
    );
    expect(extra.error?.code).toBe("23514");
    expect(await count("MaintenancePriceLines", "version_id = $1", [v])).toBe(1);
  });

  test("[W1] price lines cannot be edited or deleted", async () => {
    const [line] = await sql<{ id: string }>(`select id from public."MaintenancePriceLines" where version_id = $1`, [version]);
    expect((await sqlTry(`update public."MaintenancePriceLines" set amount_cents = 1 where id = $1`, [line.id])).error?.code).toBe(
      "42501",
    );
    expect((await sqlTry(`delete from public."MaintenancePriceLines" where id = $1`, [line.id])).error?.code).toBe("42501");
  });

  test("[W1] offers keep their amount; status moves are checked; events are append-only", async () => {
    const v = await makeVersion(await newV2Request("Offer moves"));
    const [{ request_id }] = await sql<{ request_id: string }>(
      `select request_id from public."MaintenancePriceVersions" where id = $1`,
      [v],
    );
    const [o] = await sql<{ id: string }>(
      `insert into public."MaintenanceJobOffers" (request_id, price_version_id, staff_id, worker_amount_cents)
       values ($1, $2, $3, 20000) returning id`,
      [request_id, v, world.staff.worker.id],
    );
    expect((await sqlTry(`update public."MaintenanceJobOffers" set worker_amount_cents = 1 where id = $1`, [o.id])).error?.code).toBe(
      "42501",
    );
    expect((await sqlTry(`update public."MaintenanceJobOffers" set staff_id = $2 where id = $1`, [o.id, world.staff.worker2.id])).error?.code).toBe(
      "42501",
    );
    expect(
      (await sqlTry(`update public."MaintenanceJobOffers" set status = 'accepted', responded_at = now() where id = $1`, [o.id])).error,
    ).toBeNull();
    expect((await sqlTry(`update public."MaintenanceJobOffers" set status = 'open' where id = $1`, [o.id])).error?.code).toBe("P0001");
    expect((await sqlTry(`delete from public."MaintenanceJobOffers" where id = $1`, [o.id])).error?.code).toBe("42501");

    const [e] = await sql<{ id: string }>(
      `insert into public."MaintenanceOfferEvents" (offer_id, seq, kind, actor_role) values ($1, 1, 'accept', 'maintenance') returning id`,
      [o.id],
    );
    expect((await sqlTry(`update public."MaintenanceOfferEvents" set reason = 'x' where id = $1`, [e.id])).error?.code).toBe("42501");
    expect((await sqlTry(`delete from public."MaintenanceOfferEvents" where id = $1`, [e.id])).error?.code).toBe("42501");
  });

  test("[W1] landlord approvals keep their price snapshot; status moves are checked", async () => {
    const id = await newV2Request("Approval moves");
    const v = await makeVersion(id);
    const [a] = await sql<{ id: string }>(
      `insert into public."LandlordApprovals" (request_id, price_version_id, landlord_id, landlord_price_cents, status)
       values ($1, $2, $3, 24000, 'pending') returning id`,
      [id, v, world.landlord.id],
    );
    expect((await sqlTry(`update public."LandlordApprovals" set landlord_price_cents = 1 where id = $1`, [a.id])).error?.code).toBe("42501");
    expect((await sqlTry(`update public."LandlordApprovals" set landlord_id = $2 where id = $1`, [a.id, world.otherLandlord.id])).error?.code).toBe(
      "42501",
    );
    expect(
      (await sqlTry(`update public."LandlordApprovals" set status = 'approved', responded_at = now() where id = $1`, [a.id])).error,
    ).toBeNull();
    expect((await sqlTry(`update public."LandlordApprovals" set status = 'pending' where id = $1`, [a.id])).error?.code).toBe("P0001");
  });

  test("[W1] change orders and visits: checked moves; decided ones are frozen", async () => {
    const id = await newV2Request("CO and visit");
    const [co] = await sql<{ id: string }>(
      `insert into public."MaintenanceChangeOrders" (request_id, seq, staff_id, requested_by_role, scope_change)
       values ($1, 1, $2, 'maintenance', 'More pipe') returning id`,
      [id, world.staff.worker.id],
    );
    expect((await sqlTry(`update public."MaintenanceChangeOrders" set worker_delta_cents = 9 where id = $1`, [co.id])).error?.code).toBe("42501");
    expect((await sqlTry(`update public."MaintenanceChangeOrders" set status = 'rejected' where id = $1`, [co.id])).error).toBeNull();
    expect((await sqlTry(`update public."MaintenanceChangeOrders" set status = 'applied' where id = $1`, [co.id])).error?.code).toBe("P0001");

    const [visit] = await sql<{ id: string }>(
      `insert into public."MaintenanceVisits" (request_id, visit_no, window_start) values ($1, 1, now() + interval '1 day') returning id`,
      [id],
    );
    expect(
      (await sqlTry(`update public."MaintenanceVisits" set window_start = now() + interval '2 days' where id = $1`, [visit.id])).error,
    ).toBeNull();
    expect((await sqlTry(`update public."MaintenanceVisits" set status = 'done' where id = $1`, [visit.id])).error).toBeNull();
    expect((await sqlTry(`update public."MaintenanceVisits" set window_start = now() where id = $1`, [visit.id])).error?.code).toBe("P0001");
  });

  test("[W1] MaintenanceWorkflowEvents is append-only for every role", async () => {
    const [e] = await sql<{ id: string }>(
      `insert into public."MaintenanceWorkflowEvents" (request_id, event_type, axis) values (null, 'sweep', 'approval') returning id`,
    );
    expect((await sqlTry(`update public."MaintenanceWorkflowEvents" set reason = 'x' where id = $1`, [e.id])).error?.code).toBe("42501");
    expect((await sqlTry(`delete from public."MaintenanceWorkflowEvents" where id = $1`, [e.id])).error?.code).toBe("42501");
    const [txid] = await sql<{ ok: boolean }>(`select txid > 0 as ok from public."MaintenanceWorkflowEvents" where id = $1`, [e.id]);
    expect(txid.ok).toBe(true);
  });
});

// ── Partial unique indexes ──────────────────────────────────────────
describe("[W1] one-at-a-time rules (partial unique indexes)", () => {
  test("[W1] one draft-or-proposed and one approved version per request", async () => {
    const id = await newV2Request("Uniques: versions");
    const v1 = await makeVersion(id);
    const second = await sqlTry(
      `select private.create_price_version($1, 'admin_counter', 'draft', '[{"kind":"labor","amount_cents":1}]'::jsonb, 1500, null, null, 'override')`,
      [id],
    );
    expect(second.error?.code).toBe("23505");
    await approveVersion(v1);
    const v2 = await makeVersion(id, { kind: "change_order" });
    const twoApproved = await sqlTry(
      `update public."MaintenancePriceVersions" set status = 'approved', approved_at = now() where id = $1`,
      [v2],
    );
    expect(twoApproved.error?.code).toBe("23505");
    const [{ version_no }] = await sql<{ version_no: number }>(
      `select version_no from public."MaintenancePriceVersions" where id = $1`,
      [v2],
    );
    expect(version_no).toBe(2);
  });

  test("[W1] one active offer, one open approval and one planned visit per request", async () => {
    const id = await newV2Request("Uniques: offers");
    const v = await makeVersion(id);
    const offer = (staff: number) =>
      sqlTry(
        `insert into public."MaintenanceJobOffers" (request_id, price_version_id, staff_id, worker_amount_cents, status)
         values ($1, $2, $3, 20000, 'open')`,
        [id, v, staff],
      );
    expect((await offer(world.staff.worker.id)).error).toBeNull();
    expect((await offer(world.staff.worker2.id)).error?.code).toBe("23505");

    const approval = () =>
      sqlTry(
        `insert into public."LandlordApprovals" (request_id, price_version_id, landlord_id, landlord_price_cents, status)
         values ($1, $2, $3, 24000, 'pending')`,
        [id, v, world.landlord.id],
      );
    expect((await approval()).error).toBeNull();
    expect((await approval()).error?.code).toBe("23505");

    const visit = (n: number) =>
      sqlTry(`insert into public."MaintenanceVisits" (request_id, visit_no, window_start) values ($1, $2, now())`, [id, n]);
    expect((await visit(1)).error).toBeNull();
    expect((await visit(2)).error?.code).toBe("23505");
  });

  test("[W1] one active markup rule per scope key", async () => {
    await sql(`delete from public."MarkupRules"`);
    expect((await sqlTry(`insert into public."MarkupRules" (scope, markup_bps) values ('default', 1500)`)).error).toBeNull();
    expect((await sqlTry(`insert into public."MarkupRules" (scope, markup_bps) values ('default', 1600)`)).error?.code).toBe("23505");
    expect(
      (await sqlTry(`insert into public."MarkupRules" (scope, markup_bps, active) values ('default', 1600, false)`)).error,
    ).toBeNull();
    expect((await sqlTry(`insert into public."MarkupRules" (scope, category, markup_bps) values ('category', 'Plumbing', 1800)`)).error).toBeNull();
    expect(
      (await sqlTry(`insert into public."MarkupRules" (scope, category, markup_bps) values ('category', 'Plumbing', 1900)`)).error?.code,
    ).toBe("23505");
    expect((await sqlTry(`insert into public."MarkupRules" (scope, markup_bps) values ('landlord', 1500)`)).error?.code).toBe("23514");
  });
});

// ── Markup resolution and preview ───────────────────────────────────
describe("[W1] markup rules resolve most-specific-first; only admins preview prices", () => {
  test("[W1] property > landlord > category > default, falling back to 15%", async () => {
    await sql(`delete from public."MarkupRules"`);
    const id = await newRequest("Markup resolution");
    const resolve = async () =>
      (await sql<{ markup_bps: number; markup_source: string }>(`select * from private.resolve_markup_rule($1)`, [id]))[0];
    expect(await resolve()).toMatchObject({ markup_bps: 1500, markup_source: "system_default" });
    await sql(`insert into public."MarkupRules" (scope, markup_bps) values ('default', 1400)`);
    expect((await resolve()).markup_bps).toBe(1400);
    await sql(`insert into public."MarkupRules" (scope, category, markup_bps) values ('category', 'Plumbing', 1800)`);
    expect((await resolve()).markup_bps).toBe(1800);
    await sql(`insert into public."MarkupRules" (scope, landlord_id, markup_bps) values ('landlord', $1, 1200)`, [world.landlord.id]);
    expect((await resolve()).markup_bps).toBe(1200);
    await sql(`insert into public."MarkupRules" (scope, property_id, markup_bps) values ('property', $1, 1000)`, [world.property.id]);
    const [{ bps }] = await sql<{ bps: number }>(`select private.resolve_markup_bps($1) as bps`, [id]);
    expect(bps).toBe(1000);
    expect((await resolve()).markup_source).toMatch(/^rule:\d+$/);
    // Another landlord's rule never applies here.
    await sql(`update public."MarkupRules" set active = false where scope in ('property', 'landlord')`);
    await sql(`insert into public."MarkupRules" (scope, landlord_id, markup_bps) values ('landlord', $1, 3000)`, [world.otherLandlord.id]);
    expect((await resolve()).markup_bps).toBe(1800);
    expect((await sqlTry(`select private.resolve_markup_bps(-1)`)).error?.code).toBe("P0002");
  });

  test("[W1] preview_maintenance_price: admin gets the numbers; workers, landlords and tenants get 42501", async () => {
    const args = { p_lines: [{ kind: "labor", amount_cents: 20000 }], p_markup_bps: 2000 };
    const preview = expectOk(await admin.rpc("preview_maintenance_price", args)) as Record<string, unknown>;
    expect(preview).toMatchObject({ landlord_price: 24000, gross_profit: 4000, margin_bps: 1667, markup_flag: "in_band" });
    for (const persona of ["worker", "landlord", "tenant"] as const) {
      const res = await clients[persona].rpc("preview_maintenance_price", args);
      expect(res.error?.code, persona).toBe("42501");
      expect(res.data, persona).toBeNull();
    }
    expect((await anonClient().rpc("preview_maintenance_price", args)).error).not.toBeNull();
    const bad = await admin.rpc("preview_maintenance_price", { p_lines: [{ kind: "labor", amount_cents: -5 }] });
    expect(bad.error?.code).toBe("22023");
    const [{ granted }] = await sql<{ granted: boolean }>(
      `select has_function_privilege('authenticated',
         'private.compute_maintenance_price(jsonb, integer, bigint, bigint, integer, integer)', 'EXECUTE') as granted`,
    );
    expect(granted).toBe(false);
  });
});

// ── Idempotency ─────────────────────────────────────────────────────
describe("[W1] RPC idempotency helpers", () => {
  test("[W1] lookup → null; store; same key + same request → stored response; different request → 22023", async () => {
    const key = randomUUID();
    const hash = (await sql<{ h: string }>(`select private.idem_request_hash('{"b":2,"a":1}'::jsonb) as h`))[0].h;
    const sameHash = (await sql<{ h: string }>(`select private.idem_request_hash('{"a":1,"b":2}'::jsonb) as h`))[0].h;
    expect(sameHash).toBe(hash);

    expect((await sql<{ r: unknown }>(`select private.idem_lookup('mr_test', $1, $2) as r`, [key, hash]))[0].r).toBeNull();
    await sql(`select private.idem_store('mr_test', $1, $2, '{"ok":true,"row_version":3}'::jsonb)`, [key, hash]);
    expect((await sql<{ r: unknown }>(`select private.idem_lookup('mr_test', $1, $2) as r`, [key, hash]))[0].r).toEqual({
      ok: true,
      row_version: 3,
    });
    const mismatch = await sqlTry(`select private.idem_lookup('mr_test', $1, 'other-hash')`, [key]);
    expect(mismatch.error?.code).toBe("22023");
    expect(mismatch.error?.message).toMatch(/already used/);
    expect((await sqlTry(`select private.idem_store('mr_test', $1, $2, '{}'::jsonb)`, [key, hash])).error?.code).toBe("23505");
    expect((await sqlTry(`select private.idem_lookup('mr_test', null, $1)`, [hash])).error?.code).toBe("22023");
  });

  test("[W1] keys are per actor and per RPC", async () => {
    const key = randomUUID();
    const asUser = (uid: string, call: string) =>
      sql<{ r: unknown }>(
        `with c as (select set_config('request.jwt.claims', json_build_object('sub', $1::text)::text, true) as x)
         select ${call} as r from c`,
        [uid, key],
      );
    await asUser(world.users.admin.id, `private.idem_store('mr_a', $2, 'h', '{"by":"admin"}'::jsonb)`);
    expect((await asUser(world.users.admin.id, `private.idem_lookup('mr_a', $2, 'h')`))[0].r).toEqual({ by: "admin" });
    expect((await asUser(world.users.worker.id, `private.idem_lookup('mr_a', $2, 'h')`))[0].r).toBeNull();
    expect((await asUser(world.users.admin.id, `private.idem_lookup('mr_b', $2, 'h')`))[0].r).toBeNull();
    const [stored] = await sql<{ actor_user_id: string }>(`select actor_user_id from private.rpc_idempotency where key = $1`, [key]);
    expect(stored.actor_user_id).toBe(world.users.admin.id);
  });
});

// ── Legacy backfill ─────────────────────────────────────────────────
describe("[W1] legacy prices are backfilled as legacy price versions", () => {
  type V = Record<string, unknown> & { id: string };
  const legacyVersion = async (requestId: number) =>
    (
      await sql<V>(
        `select v.*, coalesce((select json_agg(json_build_object('kind', l.kind, 'amount_cents', l.amount_cents) order by l.line_no)
                               from public."MaintenancePriceLines" l where l.version_id = v.id), '[]'::json) as lines
           from public."MaintenancePriceVersions" v where v.request_id = $1 and v.kind = 'legacy'`,
        [requestId],
      )
    )[0];

  test("[W1] idempotent; cents exact; landlord amount kept as an override; nothing else created", async () => {
    const both = await newRequest("Legacy both");
    const landlordOnly = await newRequest("Legacy landlord only");
    const workerOnly = await newRequest("Legacy worker only");
    const belowCost = await newRequest("Legacy below cost");
    const prices: Array<[number, number | null, number | null]> = [
      [both, 200.0, 240.5],
      [landlordOnly, null, 99.99],
      [workerOnly, 0.07, null],
      [belowCost, 333.33, 100.0],
    ];
    for (const [id, worker, landlord] of prices) {
      if (worker != null) await sql(`insert into public."MaintenanceRequestWorkerPrices" values ($1, $2)`, [id, worker]);
      if (landlord != null) await sql(`insert into public."MaintenanceRequestLandlordPrices" values ($1, $2)`, [id, landlord]);
    }
    const priced = await count(
      "MaintenanceRequests",
      `workflow_version = 1 and (exists (select 1 from public."MaintenanceRequestWorkerPrices" w where w.maintenance_request_id = "MaintenanceRequests".id)
        or exists (select 1 from public."MaintenanceRequestLandlordPrices" l where l.maintenance_request_id = "MaintenanceRequests".id))`,
    );
    const already = await count("MaintenancePriceVersions", "kind = 'legacy'");
    const offersBefore = await count("MaintenanceJobOffers");
    const approvalsBefore = await count("LandlordApprovals");
    const [first] = await sql<{ n: number }>(`select private.w1_backfill_legacy_prices() as n`);
    expect(first.n).toBe(priced - already);
    const [second] = await sql<{ n: number }>(`select private.w1_backfill_legacy_prices() as n`);
    expect(second.n).toBe(0);
    expect(await count("MaintenancePriceVersions", "kind = 'legacy'")).toBe(priced);

    expect(await legacyVersion(both)).toMatchObject({
      kind: "legacy",
      status: "legacy",
      version_no: 1,
      markup_bps: null,
      markup_source: "legacy",
      worker_comp_cents: 20000,
      landlord_price_cents: 24050,
      markup_cents: 4050,
      gross_profit_cents: 4050,
      is_override: true,
      markup_flag: "out_of_band",
      landlord_id_snapshot: world.landlord.id,
      lines: [{ kind: "labor", amount_cents: 20000 }],
    });
    expect(await legacyVersion(landlordOnly)).toMatchObject({
      worker_comp_cents: 0,
      landlord_price_cents: 9999,
      is_override: true,
      lines: [],
    });
    expect(await legacyVersion(workerOnly)).toMatchObject({
      worker_comp_cents: 7,
      landlord_price_cents: null,
      markup_cents: null,
      markup_flag: null,
      gross_profit_cents: null,
      is_override: false,
      lines: [{ kind: "labor", amount_cents: 7 }],
    });
    expect(await legacyVersion(belowCost)).toMatchObject({
      worker_comp_cents: 33333,
      landlord_price_cents: 10000,
      markup_cents: -23333,
      markup_flag: "below_cost",
    });

    for (const [id] of prices) expect(await mr(id)).toMatchObject({ workflow_version: 1, work_stage: null, row_version: 0 });
    expect(await count("MaintenanceJobOffers")).toBe(offersBefore);
    expect(await count("LandlordApprovals")).toBe(approvalsBefore);
    expect(await count("MaintenanceRequestWorkflow", "request_id = any($1)", [prices.map((p) => p[0])])).toBe(0);
  });

  test("[W1] a legacy version cannot be approved, and is not visible to the landlord or worker", async () => {
    const id = await newRequest("Legacy locked");
    await sql(`insert into public."MaintenanceRequestLandlordPrices" values ($1, 50)`, [id]);
    await sql(`select private.w1_backfill_legacy_prices()`);
    const v = await legacyVersion(id);
    expect((await sqlTry(`update public."MaintenancePriceVersions" set status = 'approved', approved_at = now() where id = $1`, [v.id])).error?.code).toBe(
      "P0001",
    );
    expect(expectOk(await clients.landlord.from("MaintenancePriceVersions").select("id"))).toEqual([]);
  });

  test("[W1] regression: an admin can still delete a v1 request whose prices were backfilled", async () => {
    const id = await newRequest("Legacy delete");
    await sql(`insert into public."MaintenanceRequestWorkerPrices" values ($1, 10)`, [id]);
    await sql(`select private.w1_backfill_legacy_prices()`);
    expect(await count("MaintenancePriceVersions", "request_id = $1", [id])).toBe(1);
    await signInApp("admin");
    await data.deleteWorkOrder(id);
    expect(await count("MaintenanceRequests", "id = $1", [id])).toBe(0);
    expect(await count("MaintenancePriceVersions", "request_id = $1", [id])).toBe(0);
  });
});

// ── Staff notes ─────────────────────────────────────────────────────
describe("[W1] internal staff notes are written by the office only (Wave 0 follow-up #1)", () => {
  test("[W1] the assigned worker can no longer write notes through the API; the admin still can", async () => {
    const id = await newRequest("Notes");
    await sql(
      `update public."MaintenanceRequests" set status = 'Scheduled', assigned_staff_id = $2, scheduled_for = now() + interval '1 day' where id = $1`,
      [id, world.staff.worker.id],
    );
    expectDenied(await sam.from("MaintenanceRequestStaffNotes").upsert({ maintenance_request_id: id, notes: "worker wrote this" }).select());
    expect(await count("MaintenanceRequestStaffNotes", "maintenance_request_id = $1", [id])).toBe(0);

    await signInApp("admin");
    await data.updateWorkOrder(id, { notes: "Side gate code 4321" });
    expectDenied(
      await sam.from("MaintenanceRequestStaffNotes").update({ notes: "overwritten" }).eq("maintenance_request_id", id).select(),
    );
    const [row] = await sql<{ notes: string }>(`select notes from public."MaintenanceRequestStaffNotes" where maintenance_request_id = $1`, [id]);
    expect(row.notes).toBe("Side gate code 4321");
    // Reading is unchanged: the assigned worker still sees the office's note.
    expect(expectOk(await sam.from("MaintenanceRequestStaffNotes").select("notes").eq("maintenance_request_id", id))).toEqual([
      { notes: "Side gate code 4321" },
    ]);
  });
});
