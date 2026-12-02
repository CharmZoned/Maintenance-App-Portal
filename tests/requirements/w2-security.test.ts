/**
 * W2: authorization, leak and backstop checks for the Wave 2 workflow RPCs
 * (docs/plans/maintenance-workflow-v2-rpc-contract.md §0, §4, §5; plan §3
 * rules 1-3, 8, 9; §5.1 backstop; §6).
 *
 * The flows themselves are in w2-workflow.test.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import {
  anonClient, clientFor, EmulatorError, pngFile, resetWorld, signInApp, signOutApp, sql, sqlAs, type World,
} from "../support/harness";
import { EMULATOR_URL } from "../support/ports";

type Persona = "admin" | "admin2" | "worker" | "worker2" | "worker3" | "tenant" | "tenant2" | "landlord" | "landlord2";
type RpcError = { code: string; hint: string | null; message: string };
type RpcResult = { data: any; error: RpcError | null };

const ALL: Persona[] = ["admin", "admin2", "worker", "worker2", "tenant", "tenant2", "landlord", "landlord2"];
let world: World;
const clients = {} as Record<Persona, SupabaseClient>;

const NEW_TABLES = [
  "MarkupRules", "MaintenancePriceVersions", "MaintenancePriceLines", "MaintenanceJobOffers",
  "MaintenanceOfferEvents", "LandlordApprovals", "MaintenanceChangeOrders", "MaintenanceVisits",
  "MaintenanceRequestWorkflow", "MaintenanceWorkflowEvents",
] as const;
const MONEY_TEXT = /\$\s?\d|\d\s?\$/;

async function setSwitch(on: boolean): Promise<void> {
  await sql(
    `insert into public."Settings" (key, value) values ('maintenance_workflow_v2_enabled', $1)
     on conflict (key) do update set value = excluded.value`,
    [on ? "true" : "false"],
  );
}

/** Every successful response each persona received (reads and mutation envelopes), for the leak scan. */
const RESPONSES: Array<{ p: Persona; fn: string; data: unknown }> = [];

async function rpc(p: Persona | "anon", fn: string, args: Record<string, unknown> = {}): Promise<RpcResult> {
  const c = p === "anon" ? anonClient() : clients[p];
  const res = (await c.rpc(fn, args)) as RpcResult;
  if (p !== "anon" && !res.error) RESPONSES.push({ p, fn, data: res.data });
  return res;
}

async function rowVersion(id: number): Promise<number> {
  return Number((await sql<{ v: number }>(`select row_version as v from public."MaintenanceRequests" where id = $1`, [id]))[0].v);
}

async function act(p: Persona | "anon", fn: string, requestId: number, args: Record<string, unknown>): Promise<RpcResult> {
  return rpc(p, fn, { ...args, p_expected_version: await rowVersion(requestId), p_idempotency_key: randomUUID() });
}

async function ok(p: Persona, fn: string, requestId: number, args: Record<string, unknown>): Promise<any> {
  const res = await act(p, fn, requestId, args);
  expect(res.error, `${p} ${fn}: ${res.error?.message} (${res.error?.code}/${res.error?.hint})`).toBeNull();
  return res.data;
}

async function newRequest(title: string): Promise<number> {
  const [row] = await sql<{ id: string }>(
    `insert into public."MaintenanceRequests"
       (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
     values ($1, $2, $3, $4, 'Details from the tenant.', 'Plumbing', true) returning id`,
    [world.units.a.id, world.property.id, world.tenants.tenant.id, title],
  );
  return Number(row.id);
}

const LABOR = (cents: number) => [{ kind: "labor", description: "Labor", amount_cents: cents }];

async function offer(id: number, staff: number, cents = 20000): Promise<{ version_id: number; offer_id: number }> {
  return (
    await ok("admin", "mr_create_offer", id, {
      p_request_id: id, p_staff_id: staff, p_lines: LABOR(cents), p_markup_bps: 2000, p_markup_flat_cents: null,
      p_landlord_override_cents: null, p_note: "Margin is fine", p_scope_worker: "Fix it", p_scope_landlord: "Repair", p_expires_at: null,
    })
  ).result;
}

async function latestApproval(id: number): Promise<number> {
  return Number((await sql<{ id: string }>(`select id from public."LandlordApprovals" where request_id = $1 order by id desc limit 1`, [id]))[0].id);
}

async function toAuthorized(id: number): Promise<void> {
  const o = await offer(id, world.staff.worker.id);
  await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "counter", p_counter_cents: 23000, p_reason: "Rusty pipes" });
  await ok("admin", "mr_admin_respond", id, {
    p_offer_id: o.offer_id, p_action: "accept_counter", p_comp_cents: null, p_markup_bps: null,
    p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
  });
  await ok("landlord", "mr_landlord_decide", id, { p_approval_id: await latestApproval(id), p_decision: "approve", p_note: null, p_target_cents: null });
}

async function scheduleAndStart(id: number): Promise<void> {
  const start = new Date(Date.now() + 24 * 3600 * 1000);
  await ok("admin", "mr_schedule_visit", id, {
    p_request_id: id, p_window_start: start.toISOString(), p_window_end: new Date(start.getTime() + 3600 * 1000).toISOString(),
  });
  await ok("worker", "mr_start_work", id, { p_request_id: id });
}

async function completeAndClose(id: number): Promise<void> {
  await signInApp("worker");
  await data.uploadMaintenancePhoto(id, pngFile("done.png"));
  await signOutApp();
  await ok("worker", "mr_mark_work_complete", id, { p_request_id: id, p_notes: "Replaced the trap.", p_final_lines: null });
  await ok("admin", "mr_verify_and_close", id, { p_request_id: id, p_note: "Looks good" });
}

/** Superuser SQL that reports the SQLSTATE and HINT instead of throwing. */
async function sqlTry(query: string, params: unknown[] = []): Promise<{ code: string | null; message: string } | null> {
  const res = await fetch(`${EMULATOR_URL}/__emulator/sql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, params }),
  });
  if (res.ok) return null;
  const body = (await res.json()) as { code?: string | null; message?: string };
  return { code: body.code ?? null, message: body.message ?? "" };
}

beforeAll(async () => {
  world = await resetWorld({ trades: true });
  for (const p of [...ALL, "worker3"] as Persona[]) clients[p] = await clientFor(p);
});

beforeEach(async () => {
  await setSwitch(true);
});

afterAll(async () => {
  await setSwitch(false);
});

// ── Authorization matrix ───────────────────────────────────────────
describe("[W2] authorization: every other role is refused (42501 / P0002) and nothing changes", () => {
  const fx = {} as Record<string, number>;

  beforeAll(async () => {
    await setSwitch(true);
    fx.sub = await newRequest("AuthZ submitted");
    fx.off = await newRequest("AuthZ offer");
    fx.offer = (await offer(fx.off, world.staff.worker.id)).offer_id;
    fx.appr = await newRequest("AuthZ approval");
    const o = await offer(fx.appr, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", fx.appr, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    fx.approval = await latestApproval(fx.appr);
    fx.prog = await newRequest("AuthZ in progress");
    await toAuthorized(fx.prog);
    await scheduleAndStart(fx.prog);
    fx.co = (await ok("admin", "mr_propose_change_order", fx.prog, {
      p_request_id: fx.prog, p_scope_change: "More pipe", p_worker_delta_cents: 1000, p_materials_delta_cents: 0, p_reason: null,
    })).result.change_order_id;
    fx.emerg = await newRequest("AuthZ emergency");
    await ok("admin", "mr_declare_emergency", fx.emerg, {
      p_request_id: fx.emerg, p_reason: "Flooding", p_staff_id: world.staff.worker.id, p_lines: LABOR(20000), p_until: null,
    });
    fx.ratification = await latestApproval(fx.emerg);
    fx.done = await newRequest("AuthZ done");
    await toAuthorized(fx.done);
    await scheduleAndStart(fx.done);
    await signInApp("worker");
    await data.uploadMaintenancePhoto(fx.done, pngFile("p.png"));
    await signOutApp();
    await ok("worker", "mr_mark_work_complete", fx.done, { p_request_id: fx.done, p_notes: "Done.", p_final_lines: null });
  });

  const others = (allowed: Persona[]) => ALL.filter((p) => !allowed.includes(p));
  // Only request ids: fx also holds offer, approval and change-order ids.
  const requestIds = () => [fx.sub, fx.off, fx.appr, fx.prog, fx.emerg, fx.done];

  type Case = { fn: string; req: () => number; args: () => Record<string, unknown>; denied: Persona[] };
  const cases: Case[] = [
    { fn: "mr_triage", req: () => fx.sub, args: () => ({ p_request_id: fx.sub, p_priority: "High", p_category: null }), denied: others(["admin"]) },
    { fn: "mr_request_info", req: () => fx.sub, args: () => ({ p_request_id: fx.sub, p_from: "tenant", p_question: "?" }), denied: others(["admin"]) },
    { fn: "mr_provide_info", req: () => fx.appr, args: () => ({ p_request_id: fx.appr, p_answer: "x" }), denied: ["admin2", "worker2", "tenant2", "landlord2"] },
    {
      fn: "mr_create_offer", req: () => fx.sub,
      args: () => ({ p_request_id: fx.sub, p_staff_id: world.staff.worker.id, p_lines: LABOR(1000), p_markup_bps: null, p_markup_flat_cents: null,
        p_landlord_override_cents: null, p_note: null, p_scope_worker: null, p_scope_landlord: null, p_expires_at: null }),
      denied: others(["admin"]),
    },
    { fn: "mr_worker_respond", req: () => fx.off, args: () => ({ p_offer_id: fx.offer, p_action: "accept", p_counter_cents: null, p_reason: null }), denied: others(["worker"]) },
    {
      fn: "mr_admin_respond", req: () => fx.off,
      args: () => ({ p_offer_id: fx.offer, p_action: "reject_counter", p_comp_cents: null, p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null }),
      denied: others(["admin"]),
    },
    { fn: "mr_withdraw_offer", req: () => fx.off, args: () => ({ p_request_id: fx.off, p_reason: "x" }), denied: others(["admin"]) },
    {
      fn: "mr_admin_reprice", req: () => fx.appr,
      args: () => ({ p_request_id: fx.appr, p_markup_bps: 1000, p_markup_flat_cents: null, p_override_cents: null, p_reason: null }),
      denied: others(["admin"]),
    },
    { fn: "mr_landlord_decide", req: () => fx.appr, args: () => ({ p_approval_id: fx.approval, p_decision: "approve", p_note: null, p_target_cents: null }), denied: others(["landlord"]) },
    { fn: "mr_record_verbal_approval", req: () => fx.appr, args: () => ({ p_approval_id: fx.approval, p_note: "phone" }), denied: others(["admin"]) },
    { fn: "mr_reassign", req: () => fx.prog, args: () => ({ p_request_id: fx.prog, p_reason: "x" }), denied: others(["admin"]) },
    {
      fn: "mr_declare_emergency", req: () => fx.sub,
      args: () => ({ p_request_id: fx.sub, p_reason: "x", p_staff_id: world.staff.worker.id, p_lines: LABOR(1000), p_until: null }),
      denied: others(["admin"]),
    },
    { fn: "mr_ratify_emergency", req: () => fx.emerg, args: () => ({ p_approval_id: fx.ratification, p_decision: "ratify", p_note: null }), denied: others(["landlord"]) },
    {
      fn: "mr_schedule_visit", req: () => fx.prog,
      args: () => ({ p_request_id: fx.prog, p_window_start: new Date(Date.now() + 86400000).toISOString(), p_window_end: null }),
      denied: others(["admin"]),
    },
    { fn: "mr_start_work", req: () => fx.prog, args: () => ({ p_request_id: fx.prog }), denied: others(["admin", "worker"]) },
    { fn: "mr_hold", req: () => fx.prog, args: () => ({ p_request_id: fx.prog, p_hold_kind: "parts", p_note: null, p_follow_up: null }), denied: others(["admin", "worker"]) },
    { fn: "mr_resume", req: () => fx.prog, args: () => ({ p_request_id: fx.prog }), denied: others(["admin", "worker"]) },
    {
      fn: "mr_propose_change_order", req: () => fx.prog,
      args: () => ({ p_request_id: fx.prog, p_scope_change: "x", p_worker_delta_cents: 0, p_materials_delta_cents: 0, p_reason: null }),
      denied: others(["admin", "worker"]),
    },
    {
      fn: "mr_decide_change_order", req: () => fx.prog,
      args: () => ({ p_change_order_id: fx.co, p_action: "reject", p_lines: null, p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null }),
      denied: others(["admin"]),
    },
    { fn: "mr_mark_work_complete", req: () => fx.prog, args: () => ({ p_request_id: fx.prog, p_notes: "x", p_final_lines: null }), denied: others(["worker"]) },
    { fn: "mr_verify_and_close", req: () => fx.done, args: () => ({ p_request_id: fx.done, p_note: null }), denied: others(["admin"]) },
    { fn: "mr_reopen", req: () => fx.done, args: () => ({ p_request_id: fx.done, p_reason: "x" }), denied: others(["admin"]) },
    { fn: "mr_cancel", req: () => fx.sub, args: () => ({ p_request_id: fx.sub, p_cancel_code: "tenant_withdrew", p_note: null, p_fee_cents: null }), denied: others(["admin", "tenant"]) },
  ];

  const snapshot = async () =>
    sql(
      `select
         (select jsonb_agg(to_jsonb(r) order by r.id) from public."MaintenanceRequests" r where r.id = any($1::bigint[])) as requests,
         (select count(*)::int from public."MaintenanceRequestStatusHistory" where maintenance_request_id = any($1::bigint[])) as history,
         (select count(*)::int from public."MaintenanceWorkflowEvents" where request_id = any($1::bigint[])) as events,
         (select jsonb_agg(to_jsonb(o) order by o.id) from public."MaintenanceJobOffers" o where o.request_id = any($1::bigint[])) as offers,
         (select jsonb_agg(to_jsonb(a) order by a.id) from public."LandlordApprovals" a where a.request_id = any($1::bigint[])) as approvals,
         (select jsonb_agg(to_jsonb(c) order by c.id) from public."MaintenanceChangeOrders" c where c.request_id = any($1::bigint[])) as change_orders,
         (select count(*)::int from public."MaintenancePriceVersions" where request_id = any($1::bigint[])) as versions,
         (select count(*)::int from public."OfficeMessages" where request_id = any($1::bigint[])) as messages,
         (select count(*)::int from public."MaintenanceRequestComments" where maintenance_request_id = any($1::bigint[])) as comments`,
      [`{${requestIds().join(",")}}`],
    );

  test("[W2] each mutation refuses every role that may not call it, and anon", async () => {
    const before = await snapshot();
    const seen: string[] = [];
    for (const c of cases) {
      for (const p of [...c.denied, "anon" as const]) {
        const res = await act(p, c.fn, c.req(), c.args());
        expect(res.error, `${p} ${c.fn} must be refused`).not.toBeNull();
        expect(["42501", "P0002"], `${p} ${c.fn}: ${res.error?.code} ${res.error?.message}`).toContain(res.error?.code);
        seen.push(`${c.fn}:${p}`);
      }
    }
    expect(await snapshot(), "no row, history, event, offer, approval, change order, version, message or comment changed").toEqual(before);
    expect(seen.length).toBeGreaterThan(150);
  });

  test("[W2] the specific cross-party cases: another worker's offer, another owner's approval, a tenant on admin RPCs, a suspended admin", async () => {
    expect((await act("worker2", "mr_worker_respond", fx.off, { p_offer_id: fx.offer, p_action: "accept", p_counter_cents: null, p_reason: null })).error?.code).toBe("P0002");
    expect((await act("landlord2", "mr_landlord_decide", fx.appr, { p_approval_id: fx.approval, p_decision: "approve", p_note: null, p_target_cents: null })).error?.code).toBe("P0002");
    expect((await act("tenant", "mr_triage", fx.sub, { p_request_id: fx.sub, p_priority: null, p_category: null })).error?.code).toBe("42501");
    expect((await act("admin2", "mr_triage", fx.sub, { p_request_id: fx.sub, p_priority: null, p_category: null })).error?.code).toBe("42501");
    expect((await rpc("admin2", "get_request_workflow", { p_request_id: fx.sub })).error?.code).toBe("42501");
    expect((await rpc("admin2", "admin_workflow_queue")).error?.code).toBe("42501");
  });

  test("[W2] read RPCs are role-scoped; anon gets nothing", async () => {
    for (const p of ["admin", "worker", "landlord", "tenant", "tenant2", "landlord2", "worker2"] as Persona[]) {
      if (p !== "worker" && p !== "worker2") expect((await rpc(p, "list_my_offers")).error?.code, `${p} list_my_offers`).toBe("42501");
      if (p !== "landlord" && p !== "landlord2") expect((await rpc(p, "list_my_pending_approvals")).error?.code, `${p} approvals`).toBe("42501");
      if (p !== "admin") expect((await rpc(p, "admin_workflow_queue")).error?.code, `${p} queue`).toBe("42501");
    }
    for (const fn of ["get_request_workflow", "list_my_offers", "list_my_pending_approvals", "admin_workflow_queue"]) {
      const res = await rpc("anon", fn, fn === "get_request_workflow" ? { p_request_id: fx.sub } : {});
      expect(res.error, `anon ${fn}`).not.toBeNull();
    }
    expect((await rpc("tenant2", "get_request_workflow", { p_request_id: fx.sub })).error?.code).toBe("P0002");
    expect((await rpc("landlord2", "get_request_workflow", { p_request_id: fx.sub })).error?.code).toBe("P0002");
    expect((await rpc("worker2", "get_request_workflow", { p_request_id: fx.off })).error?.code).toBe("P0002");
    expect((await rpc("admin", "get_request_workflow", { p_request_id: 999999999 })).error?.code).toBe("P0002");
  });

  test("[W2] EXECUTE is granted to authenticated only", async () => {
    const rows = await sql<{ name: string; anon: boolean; auth: boolean; pub: boolean; definer: boolean; path: string[] | null }>(
      `select p.proname as name,
              has_function_privilege('anon', p.oid, 'execute') as anon,
              has_function_privilege('authenticated', p.oid, 'execute') as auth,
              exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0 and a.privilege_type = 'EXECUTE') as pub,
              p.prosecdef as definer, p.proconfig as path
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and (p.proname like 'mr\\_%' or p.proname in
              ('get_request_workflow', 'list_my_offers', 'list_my_pending_approvals', 'admin_workflow_queue'))`,
    );
    expect(rows.length).toBe(27);
    for (const r of rows) {
      expect(r, r.name).toMatchObject({ anon: false, auth: true, pub: false, definer: true });
      expect(r.path, r.name).toContain('search_path=""');
    }
  });
});

// ── Leaks (contract §5) ────────────────────────────────────────────
describe("[W2] leaks: tenants, workers and owners see only their slice", () => {
  let full = 0;
  let reassigned = 0;
  let newOffer = 0;

  beforeAll(async () => {
    await setSwitch(true);
    // The full scenario: counter, approval, a change order, completion, close, a reopen.
    full = await newRequest("Leak scenario");
    await ok("admin", "mr_triage", full, { p_request_id: full, p_priority: "High", p_category: null });
    await ok("admin", "mr_request_info", full, { p_request_id: full, p_from: "tenant", p_question: "Is the water off?" });
    await ok("tenant", "mr_provide_info", full, { p_request_id: full, p_answer: "Yes" });
    await toAuthorized(full);
    await scheduleAndStart(full);
    const co = (await ok("worker", "mr_propose_change_order", full, {
      p_request_id: full, p_scope_change: "Second leak", p_worker_delta_cents: 5000, p_materials_delta_cents: 0, p_reason: "Found it",
    })).result.change_order_id;
    await ok("admin", "mr_decide_change_order", full, {
      p_change_order_id: co, p_action: "accept", p_lines: LABOR(40000), p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    const coOffer = (await rpc("worker", "get_request_workflow", { p_request_id: full })).data.my_offer.offer_id;
    await ok("worker", "mr_worker_respond", full, { p_offer_id: coOffer, p_action: "accept", p_counter_cents: null, p_reason: null });
    await ok("landlord", "mr_landlord_decide", full, { p_approval_id: await latestApproval(full), p_decision: "approve", p_note: null, p_target_cents: null });
    await completeAndClose(full);
    await clients.tenant.rpc("reopen_maintenance_request_not_fixed", { p_request_id: full, p_note: "Dripping" });

    // Reassigned mid-job: Sam out, Riley offered at a new price.
    reassigned = await newRequest("Leak reassigned");
    await toAuthorized(reassigned);
    await scheduleAndStart(reassigned);
    await ok("admin", "mr_reassign", reassigned, { p_request_id: reassigned, p_reason: "Sick" });
    newOffer = (await offer(reassigned, world.staff.worker2.id, 31000)).offer_id;
  });

  test("[W2] the tenant's view and lists carry no money and never name the owner", async () => {
    for (const id of [full, reassigned]) {
      const v = (await rpc("tenant", "get_request_workflow", { p_request_id: id })).data;
      expect(JSON.stringify(v)).not.toMatch(/cents|bps|price|markup|margin|profit|landlord|approval/);
      expect(["office", "worker", null]).toContain(v.waiting_on);
      const [viaSql] = await sqlAs<{ v: any }>("tenant", `select public.get_request_workflow($1) as v`, [id]);
      expect(viaSql.v).toEqual(v);
    }
  });

  test("[W2] the tenant, anon, an unrelated worker and the other owner read none of the new tables (REST and SQL)", async () => {
    for (const t of NEW_TABLES) {
      for (const p of ["tenant", "tenant2", "worker3", "landlord2"] as Persona[]) {
        // Visits carry no money and follow the request: the reporting tenant reads their own.
        if (t === "MaintenanceVisits" && p === "tenant") continue;
        const { data: rows } = await clients[p].from(t).select("*");
        expect((rows ?? []).length, `${p} REST ${t}`).toBe(0);
        const [c] = await sqlAs<{ n: number }>(p, `select count(*)::int as n from public."${t}"`);
        expect(c.n, `${p} SQL ${t}`).toBe(0);
      }
      const anon = await anonClient().from(t).select("*");
      expect(anon.error !== null || (anon.data ?? []).length === 0, `anon REST ${t}`).toBe(true);
      await expect(sqlAs("anon", `select count(*) from public."${t}"`), `anon SQL ${t}`).rejects.toBeInstanceOf(EmulatorError);
    }
    // The reporting tenant reads their own request's visits, which hold no money.
    const { data: visits } = await clients.tenant.from("MaintenanceVisits").select("*").eq("request_id", full);
    expect((visits ?? []).length).toBeGreaterThan(0);
    expect(Object.keys((visits ?? [])[0]).filter((k) => /cents|price|amount/.test(k))).toEqual([]);
  });

  test("[W2] workers see only their own offers' amounts; after a reassignment the old worker sees nothing of the new offer", async () => {
    for (const t of ["MaintenancePriceVersions", "MaintenancePriceLines", "MaintenanceRequestWorkflow", "MaintenanceWorkflowEvents", "LandlordApprovals", "MarkupRules"]) {
      for (const p of ["worker", "worker2"] as Persona[]) {
        const [c] = await sqlAs<{ n: number }>(p, `select count(*)::int as n from public."${t}"`);
        expect(c.n, `${p} ${t}`).toBe(0);
      }
    }
    const samOffers = await sqlAs<{ staff_id: number; id: number }>("worker", `select staff_id::int, id::int from public."MaintenanceJobOffers"`);
    expect(samOffers.every((o) => o.staff_id === world.staff.worker.id)).toBe(true);
    expect(samOffers.some((o) => o.id === newOffer)).toBe(false);
    const samEvents = await sqlAs<{ n: number }>("worker",
      `select count(*)::int as n from public."MaintenanceOfferEvents" where offer_id = $1`, [newOffer]);
    expect(samEvents[0].n).toBe(0);
    expect((await rpc("worker", "get_request_workflow", { p_request_id: reassigned })).error?.code).toBe("P0002");
    const list = (await rpc("worker", "list_my_offers")).data as Array<any>;
    expect(JSON.stringify(list)).not.toMatch(/31000/);
    // Riley sees the new offer and nothing about Sam's.
    const riley = (await rpc("worker2", "get_request_workflow", { p_request_id: reassigned })).data;
    expect(riley.my_offer.worker_amount_cents).toBe(31000);
    expect(JSON.stringify(riley)).not.toMatch(/\b23000\b|\b27600\b|\b37200\b/);
    expect(Object.keys(riley)).not.toContain("versions");
    // The offer preview has no comments and no tenant contact.
    const [comments] = await sqlAs<{ n: number }>("worker2", `select count(*)::int as n from public."MaintenanceRequestComments" where maintenance_request_id = $1`, [reassigned]);
    expect(comments.n).toBe(0);
    const [tenants] = await sqlAs<{ n: number }>("worker2", `select count(*)::int as n from public."Tenants"`);
    expect(tenants.n).toBe(0);
    const [rows] = await sqlAs<{ n: number }>("worker2", `select count(*)::int as n from public."MaintenanceRequests" where id = $1`, [reassigned]);
    expect(rows.n).toBe(1);
  });

  test("[W2] owners see only their landlord price, never cost, markup or profit, and only sent approvals", async () => {
    for (const t of ["MaintenancePriceVersions", "MaintenancePriceLines", "MaintenanceJobOffers", "MaintenanceOfferEvents", "MaintenanceRequestWorkflow", "MaintenanceWorkflowEvents", "MarkupRules", "MaintenanceChangeOrders"]) {
      const [c] = await sqlAs<{ n: number }>("landlord", `select count(*)::int as n from public."${t}"`);
      expect(c.n, `landlord ${t}`).toBe(0);
    }
    const approvals = await sqlAs<{ landlord_id: number; status: string }>("landlord", `select landlord_id::int, status from public."LandlordApprovals"`);
    expect(approvals.length).toBeGreaterThan(0);
    expect(approvals.every((a) => a.landlord_id === world.landlord.id && a.status !== "not_requested")).toBe(true);
    const v = (await rpc("landlord", "get_request_workflow", { p_request_id: full })).data;
    expect(JSON.stringify(v)).not.toMatch(/worker_comp|markup|margin|profit|cost|\b23000\b|\b40000\b/);
    // The full scenario was reopened: the $0 warranty version does not replace the owner-approved price (plan; review r2).
    expect(v.approved_price_cents).toBe(48000);
    expect((await rpc("landlord", "get_request_workflow", { p_request_id: reassigned })).data.approved_price_cents).toBeGreaterThan(0);
    expect((await rpc("landlord2", "list_my_pending_approvals")).data).toEqual([]);
  });

  test("[W2] history notes and tenant-visible comments carry no amounts", async () => {
    const notes = await sql<{ note: string | null }>(
      `select h.note from public."MaintenanceRequestStatusHistory" h
         join public."MaintenanceRequests" r on r.id = h.maintenance_request_id where r.workflow_version = 2`);
    expect(notes.length).toBeGreaterThan(20);
    expect(notes.filter((n) => n.note && MONEY_TEXT.test(n.note))).toEqual([]);
    const comments = await sql<{ body: string }>(
      `select c.body from public."MaintenanceRequestComments" c
         join public."MaintenanceRequests" r on r.id = c.maintenance_request_id
        where r.workflow_version = 2 and c.visibility = 'tenant_visible'`);
    expect(comments.filter((c) => MONEY_TEXT.test(c.body))).toEqual([]);
    const resolution = await sql<{ resolution_notes: string | null; hold_reason: string | null }>(
      `select resolution_notes, hold_reason from public."MaintenanceRequests" where workflow_version = 2`);
    expect(resolution.filter((r) => MONEY_TEXT.test(r.resolution_notes ?? "") || MONEY_TEXT.test(r.hold_reason ?? ""))).toEqual([]);
    // Completion notes the tenant reads refuse amounts outright.
    const id = await newRequest("Notes with money");
    await toAuthorized(id);
    await scheduleAndStart(id);
    await signInApp("worker");
    await data.uploadMaintenancePhoto(id, pngFile("n.png"));
    await signOutApp();
    const res = await act("worker", "mr_mark_work_complete", id, { p_request_id: id, p_notes: "Parts were $45", p_final_lines: null });
    expect([res.error?.code, res.error?.hint]).toEqual(["22023", "p_notes"]);
  });

  test("[W2] office-thread links: only a party to the request may link it", async () => {
    const link = (p: Persona, req: number) =>
      clients[p].from("OfficeMessages").insert({
        thread_user_id: world.users[p].id, author_user_id: world.users[p].id,
        author_role: p.startsWith("worker") ? "maintenance" : p.startsWith("landlord") ? "landlord" : "tenant",
        body: "About this job", request_id: req,
      });
    expect((await link("worker2", reassigned)).error).toBeNull(); // holds the open offer
    expect((await link("worker", full)).error).toBeNull(); // assigned
    expect((await link("worker3", full)).error).not.toBeNull();
    expect((await link("landlord", full)).error).toBeNull();
    expect((await link("landlord2", full)).error).not.toBeNull();
    // Staging #127 (union policy): the tenant who reported the request may link it; another tenant may not.
    expect((await link("tenant", full)).error).toBeNull();
    expect((await link("tenant2", full)).error).not.toBeNull();
  });
});

// ── Backstop ───────────────────────────────────────────────────────
describe("[W2] the approval backstop holds on every path", () => {
  test("[W2] no request is scheduled or in progress without an approved version or a live emergency", async () => {
    const rows = await sql<{ id: number }>(
      `select id::int from public."MaintenanceRequests" where workflow_version = 2 and work_stage in ('scheduled', 'in_progress')`);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(await sqlTry(`select private.assert_mr_v2_authorized($1)`, [r.id]), `request ${r.id}`).toBeNull();
    }
  });

  test("[W2] scheduling without approval is refused, whatever the path", async () => {
    // Rejected by the owner: still reviewing, nothing to schedule.
    const id = await newRequest("Backstop rejected");
    const o = await offer(id, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: await latestApproval(id), p_decision: "reject", p_note: null, p_target_cents: null });
    const res = await act("admin", "mr_schedule_visit", id, { p_request_id: id, p_window_start: new Date(Date.now() + 86400000).toISOString(), p_window_end: null });
    expect(res.error?.hint).toBe("INVALID_TRANSITION");
    // The flows cannot be borrowed to skip it: a v2 flow changes only its own columns, even for the SQL editor.
    const borrowed = await sqlTry(
      `with f as (select set_config('lg.mr_flow', 'v2_start', true) as flow)
       update public."MaintenanceRequests" set category = 'Electrical' where id = $1 and (select count(*) from f) = 1`, [id]);
    expect(borrowed?.code).toBe("42501");
    const forced = await sqlTry(
      `with f as (select set_config('lg.mr_flow', 'v2_schedule', true) as flow)
       update public."MaintenanceRequests" set work_stage = 'scheduled', status = 'Scheduled',
              scheduled_for = now() + interval '1 day' where id = $1 and (select count(*) from f) = 1`, [id]);
    expect(forced?.message ?? "").toMatch(/no approved price|scheduled_details|violates/);
    expect((await sql(`select work_stage from public."MaintenanceRequests" where id = $1`, [id]))[0].work_stage).toBe("reviewing");
  });

  test("[W2] a v2 flow never applies to a v1 request, and the legacy direct edit stays blocked on v2", async () => {
    await setSwitch(false);
    const v1 = await newRequest("v1 under v2 flow");
    await setSwitch(true);
    const res = await sqlTry(
      `with f as (select set_config('lg.mr_flow', 'v2_offer', true) as flow)
       update public."MaintenanceRequests" set priority = 'High' where id = $1 and (select count(*) from f) = 1`, [v1]);
    expect(res?.code).toBe("42501");
    const v2 = await newRequest("v2 direct edit");
    const { error } = await clients.admin.from("MaintenanceRequests").update({ status: "Scheduled" }).eq("id", v2);
    expect(error?.code).toBe("42501");
  });

  test("[W2] protect_maintenance_request refuses non-allowlisted v2_* flows and workers with only declined/withdrawn offers", async () => {
    const id = await newRequest("Trigger allowlist and declined offer");
    // Unregistered v2_* flow must be rejected by the allowlist.
    const fakeFlow = await sqlTry(
      `with f as (select set_config('lg.mr_flow', 'v2_unlisted', true) as flow)
       update public."MaintenanceRequests" set status = 'Scheduled' where id = $1 and (select count(*) from f) = 1`, [id]);
    expect(fakeFlow?.code).toBe("42501");

    // Worker declines an offer -> declines cleanly, then can no longer pass the worker party check under v2_offer.
    const o = await offer(id, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "decline", p_counter_cents: null, p_reason: "Busy" });

    // Under a worker JWT session, attempting an update under v2_offer with only a declined offer is refused by protect_maintenance_request.
    const asWorkerDirect = await sqlTry(
      `with ctx as (
         select set_config('request.jwt.claims', json_build_object('sub', $2::text, 'role', 'authenticated')::text, true),
                set_config('lg.mr_flow', 'v2_offer', true)
       )
       update public."MaintenanceRequests" set id = id where id = $1 and (select count(*) from ctx) = 1`,
      [id, world.users.worker.id],
    );
    expect(asWorkerDirect?.code).toBe("42501");
    expect(asWorkerDirect?.message ?? "").toMatch(/not offered to you/);
  });

  test("[W2] expired offers revoke worker preview access (request, photos, locations) and OfficeMessages linking", async () => {
    const id = await newRequest("Expired offer RLS preview");
    const photoPath = `${id}/tenant-exp-preview.png`;
    await sql(
      `insert into storage.objects (bucket_id, name) values ('maintenance-photos', $1) on conflict do nothing`,
      [photoPath],
    );
    await sql(
      `insert into public."MaintenanceRequestPhotos" (maintenance_request_id, storage_path, uploaded_by_user_id, uploaded_by_role)
       values ($1, $2, $3, 'tenant')`,
      [id, photoPath, world.users.tenant.id],
    );

    const o = await offer(id, world.staff.worker.id);
    // Live unexpired offer: worker previews request, photos, location, and can link an office message.
    expect(((await clients.worker.from("MaintenanceRequests").select("id").eq("id", id)).data ?? []).length).toBe(1);
    expect(((await clients.worker.from("MaintenanceRequestPhotos").select("id").eq("maintenance_request_id", id)).data ?? []).length).toBe(1);
    const liveLocs = (await rpc("worker", "list_available_job_locations")).data as Array<{ maintenance_request_id: number }>;
    expect(liveLocs.some((l) => Number(l.maintenance_request_id) === id)).toBe(true);
    const liveMsg = await clients.worker.from("OfficeMessages").insert({
      thread_user_id: world.users.worker.id,
      author_user_id: world.users.worker.id,
      author_role: "maintenance",
      body: "Question while offer is live",
      request_id: id,
    });
    expect(liveMsg.error).toBeNull();

    // Once expires_at is in the past, preview and office-message linking are revoked immediately.
    await sql(`update public."MaintenanceJobOffers" set expires_at = now() - interval '1 minute' where id = $1`, [o.offer_id]);
    expect(((await clients.worker.from("MaintenanceRequests").select("id").eq("id", id)).data ?? []).length).toBe(0);
    expect(((await clients.worker.from("MaintenanceRequestPhotos").select("id").eq("maintenance_request_id", id)).data ?? []).length).toBe(0);
    const expiredLocs = (await rpc("worker", "list_available_job_locations")).data as Array<{ maintenance_request_id: number }>;
    expect(expiredLocs.some((l) => Number(l.maintenance_request_id) === id)).toBe(false);
    const expiredMsg = await clients.worker.from("OfficeMessages").insert({
      thread_user_id: world.users.worker.id,
      author_user_id: world.users.worker.id,
      author_role: "maintenance",
      body: "Should be blocked after expiry",
      request_id: id,
    });
    expect(expiredMsg.error).not.toBeNull();

    // Declined offer also cannot link an office message.
    const id2 = await newRequest("Declined offer OfficeMessages");
    const o2 = await offer(id2, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", id2, { p_offer_id: o2.offer_id, p_action: "decline", p_counter_cents: null, p_reason: "Booked" });
    const declinedMsg = await clients.worker.from("OfficeMessages").insert({
      thread_user_id: world.users.worker.id,
      author_user_id: world.users.worker.id,
      author_role: "maintenance",
      body: "Should be blocked after decline",
      request_id: id2,
    });
    expect(declinedMsg.error).not.toBeNull();
  });
});

// ── Leak scan over every response (review r2) ──────────────────────
describe("[W2] leaks: every read and every mutation envelope, as each role", () => {
  type Pair = { key: string; value: unknown };
  function pairs(value: unknown, out: Pair[] = []): Pair[] {
    if (Array.isArray(value)) for (const v of value) pairs(v, out);
    else if (value && typeof value === "object") {
      for (const [key, v] of Object.entries(value)) {
        out.push({ key, value: v });
        pairs(v, out);
      }
    }
    return out;
  }
  const nums = async (query: string, params: unknown[]) =>
    new Set((await sql<{ n: string | number | null }>(query, params)).map((r) => Number(r.n)));

  test("[W2] tenants get no amounts at all; workers only their own; owners only the landlord price", async () => {
    // An emergency the owner ratifies, so the ratify envelope is scanned too.
    const em = await newRequest("Leak emergency");
    await ok("admin", "mr_declare_emergency", em, {
      p_request_id: em, p_reason: "Flooding", p_staff_id: world.staff.worker2.id, p_lines: LABOR(30000), p_until: null,
    });
    await ok("landlord", "mr_ratify_emergency", em, { p_approval_id: await latestApproval(em), p_decision: "ratify", p_note: null });
    // Read everything once more, as every party, so every read RPC is covered.
    const ids = (await sql<{ id: number }>(`select id::int from public."MaintenanceRequests" where workflow_version = 2 order by id`)).map((r) => r.id);
    expect(ids.length).toBeGreaterThan(10);
    const parties: Persona[] = ["worker", "worker2", "worker3", "tenant", "tenant2", "landlord", "landlord2"];
    for (const p of parties) {
      for (const id of ids) await rpc(p, "get_request_workflow", { p_request_id: id });
      if (p.startsWith("worker")) await rpc(p, "list_my_offers");
      if (p.startsWith("landlord")) await rpc(p, "list_my_pending_approvals");
    }
    const seen = new Set(RESPONSES.map((r) => `${r.p}:${r.fn}`));
    for (const fn of ["mr_worker_respond", "mr_propose_change_order", "mr_start_work", "mr_mark_work_complete"]) expect(seen.has(`worker:${fn}`), fn).toBe(true);
    for (const fn of ["mr_landlord_decide", "mr_ratify_emergency"]) expect(seen.has(`landlord:${fn}`), fn).toBe(true);
    expect(seen.has("tenant:mr_provide_info")).toBe(true);

    const staffOf: Record<string, number> = { worker: world.staff.worker.id, worker2: world.staff.worker2.id, worker3: world.staff.worker3.id };
    const landlordOf: Record<string, number> = { landlord: world.landlord.id, landlord2: world.otherLandlord.id };
    const workerAllowed: Record<string, Set<number>> = {};
    for (const [p, staff] of Object.entries(staffOf)) {
      const own = await nums(
        `select worker_amount_cents n from public."MaintenanceJobOffers" where staff_id = $1
         union select e.worker_amount_cents from public."MaintenanceOfferEvents" e
           join public."MaintenanceJobOffers" o on o.id = e.offer_id where o.staff_id = $1
         union select worker_delta_cents from public."MaintenanceChangeOrders" where staff_id = $1
         union select materials_delta_cents from public."MaintenanceChangeOrders" where staff_id = $1
         union select v.worker_comp_cents from public."MaintenancePriceVersions" v
           where v.approved_at is not null and v.request_id in (
             select request_id from public."MaintenanceJobOffers" where staff_id = $1
             union select request_id from public."MaintenanceChangeOrders" where staff_id = $1)`,
        [staff],
      );
      workerAllowed[p] = own;
    }
    const landlordAllowed: Record<string, Set<number>> = {};
    for (const [p, landlord] of Object.entries(landlordOf)) {
      landlordAllowed[p] = await nums(
        `select landlord_price_cents n from public."LandlordApprovals" where landlord_id = $1
         union select v.landlord_price_cents from public."MaintenancePriceVersions" v
           join public."MaintenanceRequests" r on r.id = v.request_id
           left join public."Units" u on u.id = r.unit_id
           join public."Properties" pr on pr.id = coalesce(r.property_id, u.property_id)
          where v.approved_at is not null and pr.landlord_id = $1`,
        [landlord],
      );
    }

    const problems: string[] = [];
    for (const { p, fn, data } of RESPONSES) {
      for (const { key, value } of pairs(data)) {
        const where = `${p} ${fn} ${key}=${JSON.stringify(value)}`;
        if (p.startsWith("tenant")) {
          if (/cents|price|amount|markup|margin|profit|bps|cost|comp|landlord|approval/i.test(key)) problems.push(where);
        } else if (p.startsWith("worker")) {
          if (/markup|margin|profit|landlord|price|bps|cost/i.test(key)) problems.push(where);
          if (/cents/.test(key)) {
            if (!["worker_amount_cents", "worker_delta_cents", "materials_delta_cents", "my_comp_cents"].includes(key)) problems.push(where);
            else if (value !== null && !workerAllowed[p].has(Number(value))) problems.push(`${where} (not their own)`);
          }
        } else if (p.startsWith("landlord")) {
          if (/worker|markup|margin|profit|cost|comp|bps/i.test(key)) problems.push(where);
          if (/cents/.test(key)) {
            if (!["landlord_price_cents", "previous_approved_cents", "approved_price_cents"].includes(key)) problems.push(where);
            else if (value !== null && !landlordAllowed[p].has(Number(value))) problems.push(`${where} (not their price)`);
          }
        }
      }
    }
    expect(problems).toEqual([]);
    expect(RESPONSES.filter((r) => r.p.startsWith("worker")).length).toBeGreaterThan(30);
  });
});
