/**
 * W1 — Wave 1 schema and pricing core (docs/plans/maintenance-workflow-v2.md
 * §3, §5.1, §8.1, §8.2, §8.4, §9, §11; Appendix B follow-up #1).
 *
 *   20261202130000_w1_request_workflow_columns   v2 columns, stage→status, insert/version/validate triggers
 *   20261202130100_w1_pricing_fn                 private.compute_maintenance_price (parity: w1-pricing-parity)
 *   20261202130200_w1_pricing_tables             pricing/negotiation tables, RLS, guards, resolve_markup_*
 *   20261202130300_w1_approval_backstop          scheduled/in_progress ⇒ approved or emergency
 *   20261202130400_w1_events_idempotency         MaintenanceWorkflowEvents, private.rpc_idempotency
 *   20261202130500_w1_legacy_guards              protect trigger v2 check, legacy price guard, column grants
 *   20261202130600_w1_backfill_legacy_prices     legacy price versions
 *   20261202130700_w1_staff_notes_admin_write    staff notes written by the office only
 *
 * The Wave 2 RPCs do not exist yet, so v2 rows are moved with superuser SQL
 * under an allowlisted lg.mr_flow via private.set_mr_v2_flow() (what a v2 RPC
 * sets), and fixtures are written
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
  sqlAs,
  type PersonaKey,
  type World,
} from "../support/harness";
import { MONEY_COLUMN } from "../catalogue/catalogue";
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

/** UPDATE a request as a v2 workflow RPC would: allowlisted lg.mr_flow for this statement's transaction. */
function v2Update(id: number, set: string, params: unknown[] = [], flow = "v2_reassign") {
  return sqlTry<Record<string, unknown>>(
    `with f as (select private.set_mr_v2_flow('${flow}') as flow)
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
    // The catalogue's money pattern (tests/catalogue/catalogue.ts), plus approval state (plan §3 rule 1).
    expect(cols.map((c) => c.column_name).filter((c) => MONEY_COLUMN.test(c) || /approv/.test(c))).toEqual([]);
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

// ── #111 (LP-B1): landlord-created requests ────────────────────────
// 20261130140000_landlord_create_maintenance_request (staging PR #111) lets an
// approved landlord INSERT an Open, unassigned request on their own property.
// INSERT stays table-level (only UPDATE became per-column in 20261202130500),
// so the landlord needs no column grant, and the zy_mr_workflow_defaults
// BEFORE INSERT trigger treats the landlord's row exactly like a tenant's.
// Staging #127 (20261202100000) adds submitted_by_landlord_id, which the
// landlord INSERT policy now requires; the defaults trigger leaves it alone.
describe("[W1] a landlord's report-an-issue request (#111, LP-B1) gets the same server defaults", () => {
  const landlordDraft = (title: string, unitId: number | null) => ({
    title,
    description: "Reported by the owner.",
    category: "General repair",
    property_id: world.property.id,
    unit_id: unitId,
    permission_to_enter: true,
  });

  test("[W1] setting off: the landlord's request is v1 with no stage; setting on: v2 'submitted'", async () => {
    await setV2("false");
    await signInApp("landlord");
    const v1 = await data.submitLandlordMaintenanceRequest(landlordDraft("Owner: loose rail", world.units.a.id));
    expect(await mr(v1.id)).toMatchObject({
      workflow_version: 1, work_stage: null, row_version: 0, status: "Open", submitted_by_tenant_id: null,
      submitted_by_landlord_id: world.landlord.id,
    });

    await setV2("true");
    try {
      const v2 = await data.submitLandlordMaintenanceRequest(landlordDraft("Owner: hallway light", null));
      expect(await mr(v2.id)).toMatchObject({
        workflow_version: 2, work_stage: "submitted", row_version: 0, status: "Open", submitted_by_tenant_id: null,
        submitted_by_landlord_id: world.landlord.id, unit_id: null, property_id: world.property.id,
      });
      // Photos on the draft still work on a v2 row (status is Open while submitted).
      const photo = await data.uploadMaintenancePhoto(v2.id, pngFile("owner.png"));
      expect(photo.maintenance_request_id).toBe(v2.id);
    } finally {
      await setV2("false");
    }
  });

  test("[W1] a landlord cannot choose the version, stage or other v2 fields either", async () => {
    const base = {
      title: "Owner sneaky",
      description: "Trying to pick the workflow.",
      category: "Other",
      status: "Open",
      property_id: world.property.id,
      unit_id: world.units.a.id,
      submitted_by_tenant_id: null,
      submitted_by_landlord_id: world.landlord.id,
      is_test_data: false,
    };
    const extras = { workflow_version: 2, work_stage: "closed", row_version: 50, hold_kind: "parts", cancel_code: "other" };
    const v1 = expectOk(await clients.landlord.from("MaintenanceRequests").insert({ ...base, ...extras }).select("*").single()) as {
      id: number;
    };
    expect(await mr(v1.id)).toMatchObject({ workflow_version: 1, work_stage: null, row_version: 0, hold_kind: null, cancel_code: null });

    await setV2("true");
    try {
      const v2 = expectOk(
        await clients.landlord
          .from("MaintenanceRequests")
          .insert({ ...base, ...extras, workflow_version: 1, work_stage: "in_progress" })
          .select("*")
          .single(),
      ) as { id: number };
      expect(await mr(v2.id)).toMatchObject({
        workflow_version: 2, work_stage: "submitted", status: "Open", row_version: 0, hold_kind: null,
        submitted_by_landlord_id: world.landlord.id,
      });

      // #111's own refusals still hold under v2: no pre-assigned or pre-scheduled row.
      const assigned = await clients.landlord
        .from("MaintenanceRequests")
        .insert({ ...base, assigned_staff_id: world.staff.worker.id })
        .select();
      expect(assigned.error).not.toBeNull();
    } finally {
      await setV2("false");
    }
  });

  test("[W1] the landlord stays read-only on the row they created: no UPDATE on any column", async () => {
    await signInApp("landlord");
    const wo = await data.submitLandlordMaintenanceRequest(landlordDraft("Owner: read-only", null));
    for (const patch of [{ title: "Renamed" }, { priority: "Urgent" }, { status: "Closed" }, { work_stage: "closed" }]) {
      const res = await clients.landlord.from("MaintenanceRequests").update(patch as never).eq("id", wo.id).select();
      expect(res.error !== null || (res.data ?? []).length === 0, JSON.stringify(patch)).toBe(true);
    }
    expect(await mr(wo.id)).toMatchObject({ title: "Owner: read-only", status: "Open", row_version: 0 });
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
      `with f as (select private.set_mr_v2_flow('v2_adopt') as flow)
       update public."MaintenanceRequests" set work_stage = 'submitted' where id = $1 and (select count(*) from f) = 1`,
      [v1],
    );
    expect(stage.error?.code).toBe("23514");
    const v2 = await newV2Request("v2 checks");
    expect((await v2Update(v2, `work_stage = null`)).error?.code).toBe("23514");
    const pooled = await v2Update(v2, `offered_at = now(), scheduled_for = now() + interval '1 day'`, [], "v2_adopt");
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

  test("[W1] an admin's direct API writes of stage or status are refused before they reach the backstop (column grant, v2 guard)", async () => {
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
    // In the same transaction a non-matching line fails the totals check at commit.
    const sameTx = await sqlTry(
      `with v as (
         select private.create_price_version($1, 'admin_counter', 'draft', '[{"kind":"labor","amount_cents":100}]'::jsonb,
                                             1500, null, null, 'override') as id)
       insert into public."MaintenancePriceLines" (version_id, line_no, kind, amount_cents, markup_applies)
       select v.id, 9, 'materials', 500, true from v`,
      [await newV2Request("Totals, same transaction")],
    );
    expect(sameTx.error?.code).toBe("23514");
    // In a later transaction any line is refused, even 0¢ (review minor 2).
    for (const amount of [500, 0]) {
      const extra = await sqlTry(
        `insert into public."MaintenancePriceLines" (version_id, line_no, kind, amount_cents, markup_applies)
         values ($1, 9, 'labor', $2, true)`,
        [v, amount],
      );
      expect(extra.error?.code, `${amount}¢`).toBe("42501");
      expect(extra.error?.message).toMatch(/same transaction/);
    }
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
    const zeroWorker = await newRequest("Legacy explicit $0 worker");
    const prices: Array<[number, number | null, number | null]> = [
      [both, 200.0, 240.5],
      [zeroWorker, 0, 80],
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
      cost_known: true,
      landlord_id_snapshot: world.landlord.id,
      lines: [{ kind: "labor", amount_cents: 20000 }],
    });
    // No worker price row: the cost was never recorded, so no flag and cost_known = false
    // (reports exclude these from profit figures).
    expect(await legacyVersion(landlordOnly)).toMatchObject({
      worker_comp_cents: 0,
      landlord_price_cents: 9999,
      is_override: true,
      cost_known: false,
      markup_flag: null,
      lines: [],
    });
    // An explicit $0 worker price is a known cost.
    expect(await legacyVersion(zeroWorker)).toMatchObject({
      worker_comp_cents: 0,
      landlord_price_cents: 8000,
      cost_known: true,
      markup_flag: "above_35",
      lines: [{ kind: "labor", amount_cents: 0 }],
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

// ── Review fixes (Wave 1 independent review) ─────────────────────────
describe("[W1] review fixes: approvals must be valid, v2 jobs keep their trade, place and tenant", () => {
  const schedule = (id: number) =>
    v2Update(
      id,
      `work_stage = 'scheduled', status = 'Scheduled', assigned_staff_id = $2, scheduled_for = now() + interval '1 day'`,
      [world.staff.worker.id],
    );

  async function approvedJob(title: string): Promise<{ id: number; version: number }> {
    const id = await newV2Request(title);
    const version = await makeVersion(id);
    await approveVersion(version);
    await sql(`insert into public."MaintenanceRequestWorkflow" (request_id, approved_price_version_id) values ($1, $2)`, [id, version]);
    expect((await schedule(id)).error).toBeNull();
    return { id, version };
  }

  test("[W1] M1: the backstop is reached through the superuser sql() route and reports HINT NEEDS_APPROVAL", async () => {
    const id = await newV2Request("Backstop via sql()");
    const staff = Number(world.staff.worker.id);
    // Plain superuser SQL under a v2 flow: refused at commit by the backstop.
    await expect(
      sql(
        `with f as (select private.set_mr_v2_flow('v2_reassign') as flow)
         update public."MaintenanceRequests"
            set work_stage = 'scheduled', status = 'Scheduled', assigned_staff_id = $2, scheduled_for = now() + interval '1 day'
          where id = $1 and (select count(*) from f) = 1`,
        [id, staff],
      ),
    ).rejects.toThrow(/no approved price/);
    // The same write with the constraint made immediate, to read the HINT.
    await expect(
      sql(`do $$
        declare h text;
        begin
          perform private.set_mr_v2_flow('v2_reassign');
          set constraints all immediate;
          update public."MaintenanceRequests"
             set work_stage = 'scheduled', status = 'Scheduled', assigned_staff_id = ${staff},
                 scheduled_for = now() + interval '1 day'
           where id = ${id};
        exception when others then
          get stacked diagnostics h = pg_exception_hint;
          raise exception 'refused: % (sqlstate=%, hint=%)', sqlerrm, sqlstate, h;
        end $$`),
    ).rejects.toThrow(/sqlstate=P0001, hint=NEEDS_APPROVAL/);
    expect(await mr(id)).toMatchObject({ work_stage: "submitted" });
  });

  test("[W1] M1: an approved pointer to a proposed, rejected or superseded version does not authorize", async () => {
    for (const status of ["proposed", "rejected", "superseded"] as const) {
      const id = await newV2Request(`Pointer to ${status}`);
      const v = await makeVersion(id);
      if (status !== "proposed") await sql(`update public."MaintenancePriceVersions" set status = $2 where id = $1`, [v, status]);
      await sql(`insert into public."MaintenanceRequestWorkflow" (request_id, approved_price_version_id) values ($1, $2)`, [id, v]);
      const res = await schedule(id);
      expect(res.error?.code, status).toBe("P0001");
      expect(await mr(id), status).toMatchObject({ work_stage: "submitted" });
    }
  });

  test("[W1] M1: superseding the approved version of a scheduled job is re-checked, unless the same transaction re-approves", async () => {
    const { id, version } = await approvedJob("Supersede after scheduling");
    const alone = await sqlTry(`update public."MaintenancePriceVersions" set status = 'superseded' where id = $1`, [version]);
    expect(alone.error?.code).toBe("P0001");
    expect((await sql<{ status: string }>(`select status from public."MaintenancePriceVersions" where id = $1`, [version]))[0].status).toBe(
      "approved",
    );
    // A change order done properly: supersede, approve the new version and re-point, in one transaction.
    const next = await makeVersion(id, { kind: "change_order" });
    await sql(`do $$
      begin
        update public."MaintenancePriceVersions" set status = 'superseded' where id = ${version};
        update public."MaintenancePriceVersions" set status = 'approved', approved_at = now() where id = ${next};
        update public."MaintenanceRequestWorkflow" set approved_price_version_id = ${next} where request_id = ${id};
      end $$`);
    expect(await mr(id)).toMatchObject({ work_stage: "scheduled" });
    // Starting work later still needs the (now re-pointed) approval: fine.
    expect((await v2Update(id, `work_stage = 'in_progress', status = 'In Progress', started_at = now()`)).error).toBeNull();
  });

  test("[W1] M1: an emergency needs a kind = 'emergency' version that is not rejected or superseded", async () => {
    const rejected = await newV2Request("Emergency on a rejected version");
    const rv = await makeVersion(rejected, { kind: "emergency" });
    await sql(`update public."MaintenancePriceVersions" set status = 'rejected' where id = $1`, [rv]);
    await sql(
      `insert into public."MaintenanceRequestWorkflow" (request_id, emergency_version_id, emergency_until) values ($1, $2, now() + interval '1 hour')`,
      [rejected, rv],
    );
    expect((await schedule(rejected)).error?.code).toBe("P0001");

    const ordinary = await newV2Request("Emergency on an ordinary version");
    const ov = await makeVersion(ordinary);
    await sql(
      `insert into public."MaintenanceRequestWorkflow" (request_id, emergency_version_id, emergency_until) values ($1, $2, now() + interval '1 hour')`,
      [ordinary, ov],
    );
    expect((await schedule(ordinary)).error?.code).toBe("P0001");

    const real = await newV2Request("Real emergency");
    const ev = await makeVersion(real, { kind: "emergency" });
    await sql(
      `insert into public."MaintenanceRequestWorkflow" (request_id, emergency_version_id, emergency_until) values ($1, $2, now() + interval '1 hour')`,
      [real, ev],
    );
    expect((await schedule(real)).error).toBeNull();
    // Superseding the emergency version of a scheduled job is re-checked too.
    expect((await sqlTry(`update public."MaintenancePriceVersions" set status = 'superseded' where id = $1`, [ev])).error?.code).toBe("P0001");
  });

  test("[W1] M1: an emergency window is capped at 72 hours from its server-set declaration", async () => {
    const id = await newV2Request("Emergency cap");
    const ev = await makeVersion(id, { kind: "emergency" });
    const tenYears = await sqlTry(
      `insert into public."MaintenanceRequestWorkflow" (request_id, emergency_version_id, emergency_until) values ($1, $2, now() + interval '10 years')`,
      [id, ev],
    );
    expect(tenYears.error?.code).toBe("23514");
    // Forward-dating the declaration does not widen the window: it is set to now().
    const forward = await sqlTry(
      `insert into public."MaintenanceRequestWorkflow" (request_id, emergency_version_id, emergency_declared_at, emergency_until)
       values ($1, $2, now() + interval '10 days', now() + interval '10 days 1 hour')`,
      [id, ev],
    );
    expect(forward.error?.code).toBe("23514");
    await sql(
      `insert into public."MaintenanceRequestWorkflow" (request_id, emergency_version_id, emergency_declared_at, emergency_until)
       values ($1, $2, now() - interval '5 days', now() + interval '72 hours')`,
      [id, ev],
    );
    const [w] = await sql<{ fresh: boolean }>(
      `select emergency_declared_at > now() - interval '1 minute' as fresh from public."MaintenanceRequestWorkflow" where request_id = $1`,
      [id],
    );
    expect(w.fresh).toBe(true);
    const extend = await sqlTry(
      `update public."MaintenanceRequestWorkflow" set emergency_until = now() + interval '73 hours' where request_id = $1`,
      [id],
    );
    expect(extend.error?.code).toBe("23514");
  });

  test("[W1] M2: an admin cannot move a scheduled v2 job to another trade, unit, property or tenant; priority and vendor stay editable", async () => {
    const { id } = await approvedJob("Keep trade and place");
    // (Moving the property alone is also refused earlier, by the unit/property match trigger.)
    const changes: Array<[string, unknown[]]> = [
      [`category = 'Electrical'`, []],
      [`unit_id = $2, property_id = $3`, [world.units.other.id, world.otherProperty.id]],
      [`unit_id = null, property_id = $2`, [world.otherProperty.id]],
      [`submitted_by_tenant_id = $2`, [world.tenants.tenant2.id]],
    ];
    for (const [set, params] of changes) {
      await expect(
        sqlAs("admin", `update public."MaintenanceRequests" set ${set} where id = $1 returning id`, [id, ...params]),
        set,
      ).rejects.toThrow(/trade, place, tenant/);
      expect((await sqlTry(`update public."MaintenanceRequests" set ${set} where id = $1`, [id, ...params])).error?.code, set).toBe(
        "42501",
      );
    }
    expect(await mr(id)).toMatchObject({
      category: "Plumbing",
      unit_id: world.units.a.id,
      property_id: world.property.id,
      submitted_by_tenant_id: world.tenants.tenant.id,
    });
    await sqlAs("admin", `update public."MaintenanceRequests" set priority = 'Urgent', vendor_id = $2 where id = $1`, [
      id,
      world.vendor.id,
    ]);
    expect(await mr(id)).toMatchObject({ priority: "Urgent", vendor_id: world.vendor.id });
    // A v2 flow may still re-place a job (Wave 2 RPCs re-price and re-approve it).
    expect((await v2Update(id, `category = 'Electrical'`, [], "v2_offer")).error).toBeNull();
  });

  test("[W1] staging #127: the landlord reporter is a locked submission field (no UPDATE grant; v2 flow only on v2 rows)", async () => {
    const [grant] = await sql<{ can: boolean }>(
      `select has_column_privilege('authenticated', 'public."MaintenanceRequests"', 'submitted_by_landlord_id', 'UPDATE') as can`,
    );
    expect(grant.can).toBe(false);

    const fileAsLandlord = async (title: string) =>
      Number(
        (
          await sql<{ id: string }>(
            `insert into public."MaintenanceRequests" (unit_id, property_id, submitted_by_landlord_id, title, description, category)
             values (null, $1, $2, $3, 'Common area.', 'Electrical') returning id`,
            [world.property.id, world.landlord.id, title],
          )
        )[0].id,
      );
    await setV2("true");
    let v2: number;
    try {
      v2 = await fileAsLandlord("Owner-filed v2");
    } finally {
      await setV2("false");
    }
    expect(await mr(v2)).toMatchObject({ workflow_version: 2, submitted_by_landlord_id: world.landlord.id });

    // API roles: refused by the column grant (admin included); the landlord too.
    for (const client of [admin, clients.landlord]) {
      const res = await client
        .from("MaintenanceRequests")
        .update({ submitted_by_landlord_id: world.otherLandlord.id } as never)
        .eq("id", v2)
        .select("id");
      expect(res.error !== null || (res.data ?? []).length === 0).toBe(true);
    }
    // v2 lock: outside a v2 flow even the SQL editor cannot re-attribute it; a v2 flow can.
    const direct = await sqlTry(`update public."MaintenanceRequests" set submitted_by_landlord_id = $2 where id = $1`, [
      v2,
      world.otherLandlord.id,
    ]);
    expect(direct.error?.code).toBe("42501");
    expect(await mr(v2)).toMatchObject({ submitted_by_landlord_id: world.landlord.id });
    // W2 narrows every v2 flow to its own columns (private.v2_flow_columns); none lists the
    // landlord reporter, so no workflow step re-attributes it either.
    expect((await v2Update(v2, `submitted_by_landlord_id = $2`, [world.otherLandlord.id])).error?.code).toBe("42501");

    // A v1 row stays repairable from the SQL editor (the office's fix path).
    const v1 = await fileAsLandlord("Owner-filed v1");
    expect(
      (await sqlTry(`update public."MaintenanceRequests" set submitted_by_landlord_id = null where id = $1`, [v1])).error,
    ).toBeNull();
  });

  test("[W1] minor 1: a v2 request is never demoted; only the adoption flow promotes v1 to v2", async () => {
    const v2 = await newV2Request("No demotion");
    for (const flow of ["v2_offer", "v2_adopt"]) {
      const res = await sqlTry(
        `with f as (select private.set_mr_v2_flow($2) as flow)
         update public."MaintenanceRequests" set workflow_version = 1, work_stage = null
          where id = $1 and (select count(*) from f) = 1`,
        [v2, flow],
      );
      expect(res.error?.code, flow).toBe("42501");
      expect(res.error?.message).toMatch(/workflow version/);
    }
    const v1 = await newRequest("Adopt me properly");
    expect((await v2Update(v1, `workflow_version = 2, work_stage = 'submitted'`)).error?.code).toBe("42501");
    const adopted = await sqlTry(
      `with f as (select private.set_mr_v2_flow('v2_adopt') as flow)
       update public."MaintenanceRequests" set workflow_version = 2, work_stage = 'submitted'
        where id = $1 and (select count(*) from f) = 1`,
      [v1],
    );
    expect(adopted.error).toBeNull();
    expect(await mr(v1)).toMatchObject({ workflow_version: 2, work_stage: "submitted" });
  });

  test("[W1] minor 3: the v2 tables cannot be truncated by the API roles, even if TRUNCATE were granted back", async () => {
    const tables = [...NEW_TABLES];
    const privs = await sql<{ t: string; role: string; can: boolean }>(
      `select t, role, has_table_privilege(role, format('public.%I', t), 'TRUNCATE') as can
         from unnest($1::text[]) as t, unnest(array['anon', 'authenticated', 'service_role']) as role`,
      [tables],
    );
    expect(privs.filter((p) => p.can)).toEqual([]);
    const triggers = await sql<{ relname: string }>(
      `select c.relname from pg_trigger g join pg_class c on c.oid = g.tgrelid
        where g.tgname = 'w1_deny_truncate' and c.relname = any($1)`,
      [tables],
    );
    expect(triggers).toHaveLength(tables.length);
    const before = await count("MaintenanceWorkflowEvents");
    await expect(
      sql(`do $$
        begin
          grant truncate on public."MaintenanceWorkflowEvents" to authenticated;
          perform set_config('role', 'authenticated', true);
          truncate public."MaintenanceWorkflowEvents";
        end $$`),
    ).rejects.toThrow(/cannot be truncated/);
    expect(await count("MaintenanceWorkflowEvents")).toBe(before);
    const [after] = await sql<{ can: boolean }>(
      `select has_table_privilege('authenticated', 'public."MaintenanceWorkflowEvents"', 'TRUNCATE') as can`,
    );
    expect(after.can).toBe(false);
  });

  test("[W1] minor 10: v2 history keeps its worker, landlord and receipt rows (FK NO ACTION refuses the delete)", async () => {
    const [staff] = await sql<{ id: string }>(
      `insert into public."Staff" (first_name, last_name, email, job_title) values ('Old', 'Hand', 'old.hand@test.local', 'Plumber') returning id`,
    );
    const [landlord] = await sql<{ id: string }>(
      `insert into public."Landlords" (first_name, last_name, email) values ('Gone', 'Owner', 'gone.owner@test.local') returning id`,
    );
    const id = await newV2Request("History keeps its people");
    const [photo] = await sql<{ id: string }>(
      `insert into public."MaintenanceRequestPhotos" (maintenance_request_id, storage_path, uploaded_by_user_id, uploaded_by_role)
       values ($1, $2, $3, 'maintenance') returning id`,
      [id, `${id}/${randomUUID()}.png`, world.users.worker.id],
    );
    const v = await makeVersion(id, {
      lines: [
        { kind: "labor", amount_cents: 20000 },
        { kind: "materials", amount_cents: 1500, receipt_photo_id: Number(photo.id) },
      ],
    });
    await sql(
      `insert into public."MaintenanceJobOffers" (request_id, price_version_id, staff_id, worker_amount_cents) values ($1, $2, $3, 20000)`,
      [id, v, staff.id],
    );
    await sql(
      `insert into public."LandlordApprovals" (request_id, price_version_id, landlord_id, landlord_price_cents, status)
       values ($1, $2, $3, 25800, 'pending')`,
      [id, v, landlord.id],
    );
    expect((await sqlTry(`delete from public."Staff" where id = $1`, [staff.id])).error?.code).toBe("23503");
    expect((await sqlTry(`delete from public."Landlords" where id = $1`, [landlord.id])).error?.code).toBe("23503");
    expect((await sqlTry(`delete from public."MaintenanceRequestPhotos" where id = $1`, [photo.id])).error?.code).toBe("23503");
    expect(await count("MaintenanceJobOffers", "staff_id = $1", [staff.id])).toBe(1);
  });

  test("[W1] review: lg.mr_flow only permits exact allowlisted v2 flow names", async () => {
    const id = await newV2Request("Allowlist flow check");
    // Arbitrary v2_* prefixes must not open the v2 lock gate.
    for (const badFlow of ["v2_test", "v2_anything", "v2_"]) {
      const direct = await sqlTry(
        `with f as (select set_config('lg.mr_flow', $2, true) as flow)
         update public."MaintenanceRequests" set work_stage = 'reviewing'
          where id = $1 and (select count(*) from f) = 1`,
        [id, badFlow],
      );
      expect(direct.error?.code, badFlow).toBe("42501");

      const setter = await sqlTry(`select private.set_mr_v2_flow($1)`, [badFlow]);
      expect(setter.error?.code, badFlow).toBe("22023");
    }
    const [priv] = await sql<{ auth: boolean; anon: boolean }>(
      `select
         has_function_privilege('authenticated', 'private.set_mr_v2_flow(text)', 'EXECUTE') as auth,
         has_function_privilege('anon', 'private.set_mr_v2_flow(text)', 'EXECUTE') as anon`,
    );
    expect(priv).toEqual({ auth: false, anon: false });
  });

  test("[W1] review: mr_* CHECK constraints on MaintenanceRequests are all validated", async () => {
    const rows = await sql<{ conname: string; convalidated: boolean }>(
      `select conname, convalidated
         from pg_constraint
        where conrelid = 'public."MaintenanceRequests"'::regclass
          and contype = 'c'
          and conname like 'mr_%'
        order by conname`,
    );
    expect(rows.length).toBe(10);
    expect(rows.filter((r) => !r.convalidated)).toEqual([]);
  });

  test("[W1] review: dirty-set deduplication cleans up after commit and still catches post-IMMEDIATE edits", async () => {
    const id = await newV2Request("Multi-line totals dedup");
    const v = await makeVersion(id, {
      status: "draft",
      lines: [
        { kind: "labor", amount_cents: 10000 },
        { kind: "trip", amount_cents: 2500 },
        { kind: "materials", amount_cents: 4000 },
        { kind: "pass_through", amount_cents: 1500 },
      ],
    });
    expect(v).toBeGreaterThan(0);
    // Transaction committed: dirty scratch table must be empty.
    const dirty = await sql<{ n: number }>(`select count(*)::int as n from private.w1_dirty_price_versions`);
    expect(dirty[0].n).toBe(0);

    // Even after SET CONSTRAINTS ALL IMMEDIATE in the same transaction, adding
    // an extra line that breaks the stored totals must still be caught (the
    // immediate mark trigger re-marks the version after the first check clears it).
    const id2 = await newV2Request("Multi-line totals immediate re-mark");
    await expect(
      sql(`do $$
        declare v_id bigint;
        begin
          v_id := private.create_price_version(
            ${id2}, 'initial', 'draft',
            '[{"kind":"labor","amount_cents":5000},{"kind":"trip","amount_cents":1000}]'::jsonb,
            1500, NULL, NULL, 'override'
          );
          set constraints all immediate;
          insert into public."MaintenancePriceLines" (version_id, line_no, kind, amount_cents, markup_applies)
          values (v_id, 99, 'labor', 100, true);
        end $$`),
    ).rejects.toThrow(/does not match its lines/);
  });

  test("[W1] review: w1_backfill_legacy_prices supports bounded batches and skips already-backfilled rows", async () => {
    const ids = [await newRequest("Batch 1"), await newRequest("Batch 2"), await newRequest("Batch 3")];
    for (const id of ids) {
      await sql(`insert into public."MaintenanceRequestWorkerPrices" (maintenance_request_id, amount) values ($1, 75)`, [id]);
    }
    const [b1] = await sql<{ n: number }>(`select private.w1_backfill_legacy_prices(2) as n`);
    expect(b1.n).toBe(2);
    const [b2] = await sql<{ n: number }>(`select private.w1_backfill_legacy_prices(2) as n`);
    expect(b2.n).toBe(1);
    const [b3] = await sql<{ n: number }>(`select private.w1_backfill_legacy_prices(2) as n`);
    expect(b3.n).toBe(0);
    expect((await sqlTry(`select private.w1_backfill_legacy_prices(0)`)).error?.code).toBe("22023");
  });

  test("[W1] review: pg_tables sweep — every public table has RLS enabled and every Wave 1+ table is in NEW_TABLES", async () => {
    const PRE_W1_PUBLIC_TABLES = new Set([
      "Applications",
      "Categories",
      "Landlords",
      "LeaseTenants",
      "Leases",
      "MaintenanceRequestComments",
      "MaintenanceRequestLandlordPrices",
      "MaintenanceRequestPhotos",
      "MaintenanceRequestStaffNotes",
      "MaintenanceRequestStatusHistory",
      "MaintenanceRequestWorkerPrices",
      "MaintenanceRequests",
      "MaintenanceThreadReads",
      "NotificationReads",
      "OfficeMessages",
      "OfficeThreadReads",
      "PaymentIntents",
      "PaymentProcessorEvents",
      "PaymentReceipts",
      "Payments",
      "Properties",
      "PropertyDocuments",
      "PropertyZelleInstructions",
      "RentCharges",
      "Settings",
      "Staff",
      "Tenants",
      "UnitListingPhotos",
      "Units",
      "Vendors",
      "inquiries",
      "inquiry_email_budget",
      "inquiry_email_outbox",
      "user_roles",
    ]);
    const tables = await sql<{ tablename: string; rowsecurity: boolean }>(
      `select tablename, rowsecurity from pg_tables where schemaname = 'public' order by tablename`,
    );
    expect(tables.filter((t) => !t.rowsecurity).map((t) => t.tablename)).toEqual([]);
    // Wave 3 tables are covered by their own suites:
    //   notifications (2026120420xxxx) -> tests/requirements/w3-notify*.test.ts
    //   finance (20261204100000_w3_fin_tables) -> tests/requirements/w3-finance*.test.ts
    const W3_NOTIFY_TABLES = new Set(["NotificationRecipients", "NotificationDeliveries", "NotificationPreferences"]);
    const W3_FINANCE_TABLES = new Set([
      "FinancialAdjustments", "LandlordTransactions", "MaintenanceInvoices", "MaintenanceRequestFinancials",
      "ProcessorFees", "StaffPayoutAccounts", "WorkerPayoutItems", "WorkerPayouts",
    ]);
    const postW1 = tables
      .map((t) => t.tablename)
      .filter((name) => !PRE_W1_PUBLIC_TABLES.has(name) && !W3_NOTIFY_TABLES.has(name) && !W3_FINANCE_TABLES.has(name));
    expect(postW1.sort()).toEqual([...NEW_TABLES].sort());
  });
});
