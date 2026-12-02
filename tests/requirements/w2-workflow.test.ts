/**
 * W2: Wave 2 workflow RPCs (docs/plans/maintenance-workflow-v2-rpc-contract.md,
 * amendment 1; plan §3, §5, §10, §14).
 *
 *   20261203100000_w2_flow_plumbing      v2_* flows in the request guards, settings, offer preview, office links
 *   20261203100100_w2_internals          begin/finish/stage/next-action/materiality helpers
 *   20261203100200_w2_read_rpcs          get_request_workflow, list_my_offers, list_my_pending_approvals, admin_workflow_queue
 *   20261203100300_w2_mutation_rpcs      mr_* mutations; tenant reopen/confirm v2 branches
 *   20261203100400_w2_grants             EXECUTE to authenticated only
 *
 * This file walks the flows end to end. Authorization, leaks and the backstop
 * are in w2-security.test.ts.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import { clientFor, pngFile, resetWorld, signInApp, signOutApp, sql, type World } from "../support/harness";

type Persona = "admin" | "admin2" | "worker" | "worker2" | "worker3" | "tenant" | "tenant2" | "landlord" | "landlord2";
type RpcError = { code: string; hint: string | null; message: string };
type RpcResult = { data: any; error: RpcError | null };
type Envelope = { request_id: number; row_version: number; work_stage: string; result: Record<string, any> };

let world: World;
const clients = {} as Record<Persona, SupabaseClient>;

const COMMON = [
  "request_id", "workflow_version", "work_stage", "row_version", "viewer_role",
  "my_action", "waiting_on", "hold_kind", "is_emergency", "visit",
];
const KEYS = {
  admin: [...COMMON, "current_version_id", "approved_version_id", "info_requested_from", "emergency",
    "versions", "offers", "approvals", "change_orders", "events", "markup_rule",
    // W3 (wave 3 contract §1.3): role-shaped finance keys.
    "finance"].sort(),
  worker: [...COMMON, "my_offer", "my_change_orders", "authorized", "my_comp_cents", "my_payout"].sort(),
  landlord: [...COMMON, "my_approval", "approved_price_cents", "my_invoice"].sort(),
  tenant: [...COMMON].sort(),
};

async function setSwitch(on: boolean): Promise<void> {
  await sql(
    `insert into public."Settings" (key, value) values ('maintenance_workflow_v2_enabled', $1)
     on conflict (key) do update set value = excluded.value`,
    [on ? "true" : "false"],
  );
}

async function rpc(p: Persona, fn: string, args: Record<string, unknown> = {}): Promise<RpcResult> {
  return (await clients[p].rpc(fn, args)) as RpcResult;
}

async function rowVersion(id: number): Promise<number> {
  return Number((await sql<{ v: number }>(`select row_version as v from public."MaintenanceRequests" where id = $1`, [id]))[0].v);
}

/** Call a mutation with the current row_version and a fresh key (or the given ones). */
async function act(
  p: Persona,
  fn: string,
  requestId: number,
  args: Record<string, unknown>,
  opts: { key?: string; version?: number } = {},
): Promise<RpcResult> {
  return rpc(p, fn, {
    ...args,
    p_expected_version: opts.version ?? (await rowVersion(requestId)),
    p_idempotency_key: opts.key ?? randomUUID(),
  });
}

async function ok(p: Persona, fn: string, requestId: number, args: Record<string, unknown>, opts = {}): Promise<Envelope> {
  const res = await act(p, fn, requestId, args, opts);
  expect(res.error, `${p} ${fn}: ${res.error?.message} (${res.error?.code}/${res.error?.hint})`).toBeNull();
  return res.data as Envelope;
}

async function refused(p: Persona, fn: string, requestId: number, args: Record<string, unknown>, opts = {}): Promise<RpcError> {
  const res = await act(p, fn, requestId, args, opts);
  expect(res.error, `${p} ${fn} should be refused`).not.toBeNull();
  return res.error as RpcError;
}

async function view(p: Persona, id: number): Promise<any> {
  const res = await rpc(p, "get_request_workflow", { p_request_id: id });
  expect(res.error, `${p} view: ${res.error?.message}`).toBeNull();
  return res.data;
}

async function newRequest(title: string, unit: "a" | "b" = "a"): Promise<number> {
  const [row] = await sql<{ id: string }>(
    `insert into public."MaintenanceRequests"
       (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
     values ($1, $2, $3, $4, 'Details from the tenant.', 'Plumbing', true) returning id`,
    [unit === "a" ? world.units.a.id : world.units.b.id, world.property.id,
      unit === "a" ? world.tenants.tenant.id : world.tenants.tenant2.id, title],
  );
  return Number(row.id);
}

const LABOR = (cents: number) => [{ kind: "labor", description: "Fix the leak", amount_cents: cents }];
const tomorrow9 = () => {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  d.setUTCHours(13, 0, 0, 0);
  return d;
};

async function offer(id: number, staff: number, cents = 20000, bps = 2000): Promise<{ version_id: number; offer_id: number }> {
  const env = await ok("admin", "mr_create_offer", id, {
    p_request_id: id, p_staff_id: staff, p_lines: LABOR(cents), p_markup_bps: bps, p_markup_flat_cents: null,
    p_landlord_override_cents: null, p_note: null, p_scope_worker: "Fix the kitchen leak",
    p_scope_landlord: "Kitchen leak repair", p_expires_at: null,
  });
  return env.result as { version_id: number; offer_id: number };
}

async function approvalId(id: number): Promise<number> {
  const [row] = await sql<{ id: string }>(
    `select id from public."LandlordApprovals" where request_id = $1 order by id desc limit 1`, [id]);
  return Number(row.id);
}

async function toAuthorized(id: number): Promise<{ version_id: number; offer_id: number }> {
  await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
  const o = await offer(id, world.staff.worker.id);
  await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
  await ok("landlord", "mr_landlord_decide", id, { p_approval_id: await approvalId(id), p_decision: "approve", p_note: null, p_target_cents: null });
  return o;
}

async function schedule(id: number): Promise<Envelope> {
  const start = tomorrow9();
  return ok("admin", "mr_schedule_visit", id, {
    p_request_id: id, p_window_start: start.toISOString(), p_window_end: new Date(start.getTime() + 4 * 3600 * 1000).toISOString(),
  });
}

async function toInProgress(id: number): Promise<void> {
  await toAuthorized(id);
  await schedule(id);
  await ok("worker", "mr_start_work", id, { p_request_id: id });
}

async function workPhoto(id: number, persona: Persona = "worker"): Promise<void> {
  await signInApp(persona);
  await data.uploadMaintenancePhoto(id, pngFile("done.png"));
  await signOutApp();
}

async function complete(id: number, finalLines: unknown = null): Promise<Envelope> {
  await workPhoto(id);
  return ok("worker", "mr_mark_work_complete", id, { p_request_id: id, p_notes: "Replaced the trap and tested.", p_final_lines: finalLines });
}

async function stage(id: number): Promise<{ work_stage: string; status: string; assigned_staff_id: number | null }> {
  const [r] = await sql<{ work_stage: string; status: string; assigned_staff_id: number | null }>(
    `select work_stage, status, assigned_staff_id::int as assigned_staff_id from public."MaintenanceRequests" where id = $1`, [id]);
  return r;
}

/** Every role's view: exact key sets, and (my_action, waiting_on) per role. */
async function expectViews(
  id: number,
  want: Partial<Record<"admin" | "worker" | "landlord" | "tenant", [string | null, string | null] | "hidden">>,
): Promise<Record<string, any>> {
  const out: Record<string, any> = {};
  for (const role of ["admin", "worker", "landlord", "tenant"] as const) {
    const w = want[role];
    if (w === undefined) continue;
    const res = await rpc(role, "get_request_workflow", { p_request_id: id });
    if (w === "hidden") {
      expect(res.error?.code, `${role} cannot see it`).toBe("P0002");
      continue;
    }
    expect(res.error, `${role}: ${res.error?.message}`).toBeNull();
    const v = res.data;
    expect(Object.keys(v).sort(), `${role} keys`).toEqual(KEYS[role]);
    expect([v.my_action, v.waiting_on], `${role} (my_action, waiting_on) at ${v.work_stage}`).toEqual(w);
    expect(v.viewer_role).toBe(role);
    if (role === "tenant") expect(["office", "worker", null]).toContain(v.waiting_on);
    if (role === "worker") expect(["office", null]).toContain(v.waiting_on);
    out[role] = v;
  }
  return out;
}

const eventsFor = async (id: number) =>
  sql<{ event_type: string; payload: any }>(`select event_type, payload from public."MaintenanceWorkflowEvents" where request_id = $1 order by id`, [id]);

beforeAll(async () => {
  world = await resetWorld({ trades: true });
  for (const p of ["admin", "admin2", "worker", "worker2", "worker3", "tenant", "tenant2", "landlord", "landlord2"] as Persona[]) {
    clients[p] = await clientFor(p);
  }
});

beforeEach(async () => {
  await setSwitch(true);
});

afterAll(async () => {
  await setSwitch(false);
});

// ── Happy path ─────────────────────────────────────────────────────
describe("[W2] happy path: triage, offer, accept, approve, schedule, work, close", () => {
  test("[W2] every step moves the stage and shows each role the right action and keys", async () => {
    const id = await newRequest("Happy path leak");
    expect(await stage(id)).toMatchObject({ work_stage: "submitted", status: "Open" });
    await expectViews(id, { admin: ["triage", null], tenant: [null, "office"], landlord: [null, "office"], worker: "hidden" });

    let env = await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "High", p_category: null });
    expect(env).toMatchObject({ request_id: id, work_stage: "reviewing", result: {} });
    expect(env.row_version).toBe(await rowVersion(id));
    await expectViews(id, { admin: ["price_and_offer", null], tenant: [null, "office"], landlord: [null, "office"], worker: "hidden" });

    const o = await offer(id, world.staff.worker.id, 20000, 2000);
    let v = await expectViews(id, {
      admin: [null, "worker"], worker: ["respond_offer", null],
      tenant: [null, "office"], landlord: [null, "office"],
    });
    const version = v.admin.versions[0];
    expect(version).toMatchObject({
      id: o.version_id, kind: "initial", status: "proposed", worker_comp_cents: 20000, landlord_price_cents: 24000,
      gross_profit_cents: 4000, markup_bps: 2000, margin_bps: 1667, effective_markup_bps: 2000,
    });
    expect(version.lines).toHaveLength(1);
    expect(v.admin.offers[0]).toMatchObject({ id: o.offer_id, status: "open", worker_amount_cents: 20000 });
    expect(v.admin.offers[0].events[0]).toMatchObject({ kind: "offer" });
    expect(v.admin.markup_rule).toMatchObject({ bps: 1500, min_bps: 1000, max_bps: 2000 });
    expect(v.worker.my_offer).toMatchObject({ offer_id: o.offer_id, status: "open", worker_amount_cents: 20000, scope_text: "Fix the kitchen leak" });
    expect(JSON.stringify(v.worker)).not.toMatch(/\b24000\b|\b4000\b|1667/);
    expect(JSON.stringify(v.tenant)).not.toMatch(/20000|24000|cents|bps/);

    // The worker sees the job (limited preview) and its address while holding the offer.
    const locations = (await rpc("worker", "list_available_job_locations")).data as Array<{ maintenance_request_id: number }>;
    expect(locations.map((l) => Number(l.maintenance_request_id))).toContain(id);
    const offers = (await rpc("worker", "list_my_offers")).data as Array<Record<string, unknown>>;
    const mine = offers.find((x) => x.offer_id === o.offer_id)!;
    expect(Object.keys(mine).sort()).toEqual(
      ["offer_id", "request_id", "request_number", "title", "category", "area_label", "worker_amount_cents", "status", "expires_at", "priority"].sort());
    expect(mine).toMatchObject({ worker_amount_cents: 20000, status: "open", area_label: "Maple Court, Baltimore", priority: "High" });

    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    expect(await stage(id)).toMatchObject({ work_stage: "reviewing", assigned_staff_id: null });
    v = await expectViews(id, { admin: [null, "landlord"], worker: [null, "office"], tenant: [null, "office"], landlord: ["approve_price", null] });
    expect(v.landlord.my_approval).toMatchObject({ status: "pending", kind: "initial", landlord_price_cents: 24000, previous_approved_cents: null, scope_text: "Kitchen leak repair" });
    expect(Object.keys(v.landlord.my_approval).sort()).toEqual(
      ["approval_id", "status", "kind", "landlord_price_cents", "previous_approved_cents", "scope_text", "expires_at"].sort());
    expect(JSON.stringify(v.landlord)).not.toMatch(/\b20000\b|\b4000\b|markup|margin/);
    const pending = (await rpc("landlord", "list_my_pending_approvals")).data as Array<Record<string, unknown>>;
    expect(pending.map((p) => p.request_id)).toContain(id);
    expect(Object.keys(pending[0]).sort()).toEqual(
      ["approval_id", "request_id", "request_number", "title", "property_name", "unit_name", "landlord_price_cents", "kind", "expires_at", "previous_approved_cents"].sort());

    env = await ok("landlord", "mr_landlord_decide", id, { p_approval_id: v.landlord.my_approval.approval_id, p_decision: "approve", p_note: "Go ahead", p_target_cents: null });
    expect(env.result).toMatchObject({ status: "approved" });
    expect(await stage(id)).toMatchObject({ work_stage: "authorized", status: "Open", assigned_staff_id: world.staff.worker.id });
    v = await expectViews(id, { admin: ["schedule_visit", null], worker: [null, "office"], tenant: [null, "office"], landlord: [null, "office"] });
    expect(v.worker.authorized).toBe(true);
    expect(v.landlord.approved_price_cents).toBe(24000);
    expect(v.admin.approved_version_id).toBe(o.version_id);
    // The owner's step is recorded without the owner.
    const [authorizedRow] = await sql<{ changed_by_role: string | null; changed_by_user_id: string | null; note: string }>(
      `select changed_by_role, changed_by_user_id, note from public."MaintenanceRequestStatusHistory"
        where maintenance_request_id = $1 order by id desc limit 1`, [id]);
    expect(authorizedRow).toEqual({ changed_by_role: null, changed_by_user_id: null, note: "Ready to schedule" });

    env = await schedule(id);
    expect(env.result).toEqual({ visit_no: 1 });
    expect(await stage(id)).toMatchObject({ work_stage: "scheduled", status: "Scheduled" });
    v = await expectViews(id, { admin: [null, "worker"], worker: ["start_work", null], tenant: [null, "worker"], landlord: [null, "worker"] });
    expect(v.tenant.visit).toMatchObject({ visit_no: 1, status: "planned" });

    await ok("worker", "mr_start_work", id, { p_request_id: id });
    expect(await stage(id)).toMatchObject({ work_stage: "in_progress", status: "In Progress" });
    await expectViews(id, { admin: [null, "worker"], worker: ["complete_work", null], tenant: [null, "worker"] });

    // No stored work photo yet: refused.
    const noPhoto = await refused("worker", "mr_mark_work_complete", id, { p_request_id: id, p_notes: "Done", p_final_lines: null });
    expect(noPhoto.message).toMatch(/photo/);
    await complete(id);
    expect(await stage(id)).toMatchObject({ work_stage: "work_completed", status: "Closed" });
    await expectViews(id, { admin: ["verify_completion", null], worker: [null, "office"], tenant: ["confirm_fix", null], landlord: [null, "office"] });

    env = await ok("admin", "mr_verify_and_close", id, { p_request_id: id, p_note: "Checked photos" });
    expect(env.work_stage).toBe("closed");
    await expectViews(id, { admin: [null, null], worker: [null, null], tenant: [null, null], landlord: [null, null] });

    const history = await sql<{ from_status: string; to_status: string; note: string }>(
      `select from_status, to_status, note from public."MaintenanceRequestStatusHistory" where maintenance_request_id = $1 order by id`, [id]);
    expect(history.at(-1)).toEqual({ from_status: "Closed", to_status: "Closed", note: "Verified and closed" });
    expect(history.map((h) => h.note)).toEqual(expect.arrayContaining(["Under review", "Ready to schedule", "Visit scheduled", "Work started", "Work completed"]));
    expect((await eventsFor(id)).map((e) => e.event_type)).toEqual([
      "triaged", "offer_created", "offer_accept", "landlord_approve", "visit_scheduled", "work_started", "work_completed", "closed",
    ]);
  });
});

// ── Negotiation ────────────────────────────────────────────────────
describe("[W2] negotiation", () => {
  test("[W2] worker counters $230; the office accepts; the owner sees 27600 and approves the counter version", async () => {
    const id = await newRequest("Counter accepted");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: null, p_category: null });
    const o = await offer(id, world.staff.worker.id);
    const noReason = await refused("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "counter", p_counter_cents: 23000, p_reason: "" });
    expect([noReason.code, noReason.hint]).toEqual(["22023", "p_reason"]);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "counter", p_counter_cents: 23000, p_reason: "Old pipes" });
    let v = await expectViews(id, { admin: ["review_worker_response", null], worker: [null, "office"], tenant: [null, "office"] });
    expect(v.admin.versions[0]).toMatchObject({ kind: "worker_counter", status: "proposed", worker_comp_cents: 23000, landlord_price_cents: 27600, markup_bps: 2000 });
    expect(v.worker.my_offer).toMatchObject({ status: "countered" });
    expect(v.worker.my_offer.events.map((e: any) => [e.kind, e.worker_amount_cents])).toEqual([["offer", 20000], ["worker_counter", 23000]]);

    const env = await ok("admin", "mr_admin_respond", id, {
      p_offer_id: o.offer_id, p_action: "accept_counter", p_comp_cents: null, p_markup_bps: null,
      p_markup_flat_cents: null, p_override_cents: null, p_reason: "OK",
    });
    expect(Object.keys(env.result)).toEqual(["version_id"]);
    v = await expectViews(id, { landlord: ["approve_price", null], worker: [null, "office"] });
    expect(v.landlord.my_approval.landlord_price_cents).toBe(27600);
    expect(v.worker.my_offer).toMatchObject({ status: "accepted", worker_amount_cents: 23000 });
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: v.landlord.my_approval.approval_id, p_decision: "approve", p_note: null, p_target_cents: null });
    const admin = await view("admin", id);
    expect(admin.approved_version_id).toBe(env.result.version_id);
    expect(admin.versions.find((x: any) => x.id === env.result.version_id)).toMatchObject({ kind: "worker_counter", status: "approved" });
    expect(await stage(id)).toMatchObject({ work_stage: "authorized", assigned_staff_id: world.staff.worker.id });
  });

  test("[W2] the office counters; the worker accepts the new offer", async () => {
    const id = await newRequest("Admin counter");
    const o = await offer(id, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "counter", p_counter_cents: 26000, p_reason: "Two leaks" });
    const env = await ok("admin", "mr_admin_respond", id, {
      p_offer_id: o.offer_id, p_action: "counter", p_comp_cents: 22000, p_markup_bps: null,
      p_markup_flat_cents: null, p_override_cents: null, p_reason: "Meet in the middle",
    });
    const v = await view("worker", id);
    expect(v.my_offer).toMatchObject({ status: "open", worker_amount_cents: 22000 });
    expect(v.my_action).toBe("respond_offer");
    const admin = await view("admin", id);
    expect(admin.versions[0]).toMatchObject({ id: env.result.version_id, kind: "admin_counter", worker_comp_cents: 22000, landlord_price_cents: 26400 });
    await ok("worker", "mr_worker_respond", id, { p_offer_id: v.my_offer.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    expect((await view("landlord", id)).my_approval).toMatchObject({ landlord_price_cents: 26400, status: "pending" });
  });

  test("[W2] a decline, then a new offer to worker2", async () => {
    const id = await newRequest("Decline then worker2");
    const o = await offer(id, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "decline", p_counter_cents: null, p_reason: "Too far" });
    await expectViews(id, { admin: ["review_worker_response", null], tenant: [null, "office"] });
    const o2 = await offer(id, world.staff.worker2.id);
    const v = await view("admin", id);
    expect(v.versions[0]).toMatchObject({ id: o2.version_id, kind: "admin_counter" });
    expect((await rpc("worker", "get_request_workflow", { p_request_id: id })).error?.code).toBe("P0002");
    await ok("worker2", "mr_worker_respond", id, { p_offer_id: o2.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    await expectViews(id, { landlord: ["approve_price", null], admin: [null, "landlord"] });
  });

  test("[W2] a worker question goes to their request-linked office thread; the office answers and the offer re-opens", async () => {
    const id = await newRequest("Worker asks");
    const o = await offer(id, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "ask", p_counter_cents: null, p_reason: "Is there parking?" });
    const thread = await sql<{ body: string; author_role: string }>(
      `select body, author_role from public."OfficeMessages" where request_id = $1 and thread_user_id = $2 order by id`,
      [id, world.users.worker.id]);
    expect(thread).toEqual([{ body: "Is there parking?", author_role: "maintenance" }]);
    await expectViews(id, { admin: ["review_worker_response", null] });
    await ok("admin", "mr_provide_info", id, { p_request_id: id, p_answer: "Yes, in the back" });
    expect((await view("worker", id)).my_offer.status).toBe("open");
  });
});

// ── Landlord paths ─────────────────────────────────────────────────
describe("[W2] landlord paths", () => {
  async function pendingApproval(title: string): Promise<{ id: number; approval: number }> {
    const id = await newRequest(title);
    const o = await offer(id, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    return { id, approval: await approvalId(id) };
  }

  test("[W2] reject, then the office re-prices and the owner approves the new price", async () => {
    const { id, approval } = await pendingApproval("Rejected then repriced");
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: approval, p_decision: "reject", p_note: "Too much", p_target_cents: null });
    await expectViews(id, { admin: ["review_landlord_response", null], landlord: [null, "office"], tenant: [null, "office"], worker: [null, "office"] });
    expect(await stage(id)).toMatchObject({ work_stage: "reviewing" });
    const o2 = await offer(id, world.staff.worker.id, 20000, 1000);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o2.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    const v = await view("landlord", id);
    expect(v.my_approval).toMatchObject({ landlord_price_cents: 22000, status: "pending" });
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: v.my_approval.approval_id, p_decision: "approve", p_note: null, p_target_cents: null });
    expect((await stage(id)).work_stage).toBe("authorized");
  });

  test("[W2] reconsider with a target needs the target and a note", async () => {
    const { id, approval } = await pendingApproval("Reconsider");
    const noTarget = await refused("landlord", "mr_landlord_decide", id, { p_approval_id: approval, p_decision: "reconsider", p_note: "Lower please", p_target_cents: null });
    expect([noTarget.code, noTarget.hint]).toEqual(["22023", "p_target_cents"]);
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: approval, p_decision: "reconsider", p_note: "Can you do 200?", p_target_cents: 20000 });
    const [row] = await sql(`select status, reconsider_target_cents::int as t from public."LandlordApprovals" where id = $1`, [approval]);
    expect(row).toEqual({ status: "reconsideration_requested", t: 20000 });
    await expectViews(id, { admin: ["review_landlord_response", null], landlord: [null, "office"] });
  });

  test("[W2] ask posts to the owner's request-linked office thread; the office answers and it is pending again", async () => {
    const { id, approval } = await pendingApproval("Owner asks");
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: approval, p_decision: "ask", p_note: "Which parts?", p_target_cents: null });
    const msgs = await sql<{ body: string; author_role: string }>(
      `select body, author_role from public."OfficeMessages" where request_id = $1 and thread_user_id = $2`, [id, world.users.landlord.id]);
    expect(msgs).toEqual([{ body: "Which parts?", author_role: "landlord" }]);
    await expectViews(id, { admin: ["review_landlord_response", null], landlord: [null, "office"] });
    await ok("admin", "mr_provide_info", id, { p_request_id: id, p_answer: "A new trap and seals" });
    await expectViews(id, { landlord: ["approve_price", null] });
    const owner = await view("landlord", id);
    expect(owner.my_approval.status).toBe("pending");
  });

  test("[W2] a verbal approval recorded by the office authorizes, with a note and verbal = true in the event", async () => {
    const { id, approval } = await pendingApproval("Verbal");
    const noNote = await refused("admin", "mr_record_verbal_approval", id, { p_approval_id: approval, p_note: " " });
    expect([noNote.code, noNote.hint]).toEqual(["22023", "p_note"]);
    await ok("admin", "mr_record_verbal_approval", id, { p_approval_id: approval, p_note: "Lena approved by phone at 3pm" });
    expect((await stage(id)).work_stage).toBe("authorized");
    const events = await eventsFor(id);
    expect(events.at(-1)?.payload).toMatchObject({ verbal: true, recorded_by: world.users.admin.id });
  });

  test("[W2] the office asks the owner a question; the owner answers through mr_provide_info", async () => {
    const id = await newRequest("Office asks owner");
    await ok("admin", "mr_request_info", id, { p_request_id: id, p_from: "landlord", p_question: "Is the shutoff valve in the basement?" });
    await expectViews(id, { admin: [null, "landlord"], landlord: ["answer_info", null], tenant: [null, "office"] });
    await ok("landlord", "mr_provide_info", id, { p_request_id: id, p_answer: "Yes, behind the boiler" });
    await expectViews(id, { admin: ["price_and_offer", null], landlord: [null, "office"] });
    const msgs = await sql(`select author_role from public."OfficeMessages" where request_id = $1 order by id`, [id]);
    expect(msgs.map((m) => m.author_role)).toEqual(["admin", "landlord"]);
  });

  test("[W2] the office asks the tenant; the question and answer are tenant-visible comments", async () => {
    const id = await newRequest("Office asks tenant");
    const money = await refused("admin", "mr_request_info", id, { p_request_id: id, p_from: "tenant", p_question: "It will cost $200, ok?" });
    expect([money.code, money.hint]).toEqual(["22023", "p_question"]);
    await ok("admin", "mr_request_info", id, { p_request_id: id, p_from: "tenant", p_question: "Can you send a photo of the leak?" });
    await expectViews(id, { tenant: ["answer_info", null], admin: [null, "tenant"] });
    expect((await refused("landlord", "mr_provide_info", id, { p_request_id: id, p_answer: "x" })).hint).toBe("INVALID_TRANSITION");
    await ok("tenant", "mr_provide_info", id, { p_request_id: id, p_answer: "Sent one just now" });
    const comments = await sql(`select author_role, visibility from public."MaintenanceRequestComments" where maintenance_request_id = $1 order by id`, [id]);
    expect(comments).toEqual([{ author_role: "admin", visibility: "tenant_visible" }, { author_role: "tenant", visibility: "tenant_visible" }]);
  });
});

// ── Emergency ──────────────────────────────────────────────────────
describe("[W2] emergency", () => {
  const declare = (id: number, cents: number, until: string | null = null) =>
    act("admin", "mr_declare_emergency", id, {
      p_request_id: id, p_reason: "Burst pipe, water everywhere", p_staff_id: world.staff.worker.id,
      p_lines: LABOR(cents), p_until: until,
    });

  test("[W2] over the make-safe cap is refused", async () => {
    const id = await newRequest("Emergency over cap");
    const res = await declare(id, 50000); // 15% → 57500 > 50000
    expect([res.error?.code, res.error?.hint]).toEqual(["P0001", "OVER_EMERGENCY_CAP"]);
    expect(res.error?.message).not.toMatch(/\d{3}/);
    expect((await stage(id)).work_stage).toBe("submitted");
  });

  test("[W2] within the cap the worker is assigned and works before approval; the owner ratifies", async () => {
    const id = await newRequest("Emergency ratified");
    const res = await declare(id, 30000);
    expect(res.error).toBeNull();
    expect(await stage(id)).toMatchObject({ work_stage: "authorized", assigned_staff_id: world.staff.worker.id });
    let v = await expectViews(id, { landlord: ["ratify_emergency", null], admin: ["schedule_visit", null], tenant: [null, "office"], worker: [null, "office"] });
    expect(v.tenant.is_emergency).toBe(true);
    expect(v.landlord.my_approval).toMatchObject({ kind: "emergency_ratification", status: "emergency_pending_ratification", landlord_price_cents: 34500 });
    expect(v.worker.authorized).toBe(true);
    await schedule(id);
    await ok("worker", "mr_start_work", id, { p_request_id: id });
    expect((await stage(id)).work_stage).toBe("in_progress");
    const pending = (await rpc("landlord", "list_my_pending_approvals")).data as Array<any>;
    expect(pending.find((p) => p.request_id === id)).toMatchObject({ kind: "emergency_ratification" });
    await ok("landlord", "mr_ratify_emergency", id, { p_approval_id: v.landlord.my_approval.approval_id, p_decision: "ratify", p_note: null });
    v = await expectViews(id, { landlord: [null, "worker"] });
    expect(v.landlord.approved_price_cents).toBe(34500);
    expect((await view("admin", id)).versions[0]).toMatchObject({ kind: "emergency", status: "approved" });
  });

  test("[W2] the owner may dispute instead; no money effect", async () => {
    const id = await newRequest("Emergency disputed");
    expect((await declare(id, 20000)).error).toBeNull();
    const approval = await approvalId(id);
    const bad = await refused("landlord", "mr_ratify_emergency", id, { p_approval_id: approval, p_decision: "approve", p_note: null });
    expect([bad.code, bad.hint]).toEqual(["22023", "p_decision"]);
    await ok("landlord", "mr_ratify_emergency", id, { p_approval_id: approval, p_decision: "dispute", p_note: "Not an emergency" });
    const [row] = await sql(`select status from public."LandlordApprovals" where id = $1`, [approval]);
    expect(row.status).toBe("disputed");
    expect((await view("admin", id)).versions[0]).toMatchObject({ kind: "emergency", status: "proposed" });
  });

  test("[W2] once emergency_until has passed, starting work is refused (NEEDS_APPROVAL)", async () => {
    const id = await newRequest("Emergency expired");
    expect((await declare(id, 20000, new Date(Date.now() + 2500).toISOString())).error).toBeNull();
    await schedule(id);
    await new Promise((r) => setTimeout(r, 3000));
    const res = await refused("worker", "mr_start_work", id, { p_request_id: id });
    expect([res.code, res.hint]).toEqual(["P0001", "NEEDS_APPROVAL"]);
    expect((await stage(id)).work_stage).toBe("scheduled");
    expect((await view("tenant", id)).is_emergency).toBe(false);
  });
});

// ── Change orders ──────────────────────────────────────────────────
describe("[W2] change orders", () => {
  const propose = (id: number) =>
    ok("worker", "mr_propose_change_order", id, {
      p_request_id: id, p_scope_change: "The drain line is cracked too", p_worker_delta_cents: 15000,
      p_materials_delta_cents: 5000, p_reason: "Found during work",
    });

  test("[W2] a material change holds the job, needs re-approval, and resume is refused while it is pending", async () => {
    const id = await newRequest("Material CO");
    await toInProgress(id);
    const co = (await propose(id)).result.change_order_id;
    expect(await stage(id)).toMatchObject({ work_stage: "on_hold", status: "On Hold" });
    await expectViews(id, { admin: ["review_change_order", null], worker: [null, "office"], tenant: [null, "office"] });
    expect((await view("worker", id)).my_change_orders[0]).toMatchObject({ id: co, status: "proposed", worker_delta_cents: 15000 });
    expect((await refused("worker", "mr_resume", id, { p_request_id: id })).hint).toBe("INVALID_TRANSITION");

    const env = await ok("admin", "mr_decide_change_order", id, {
      p_change_order_id: co, p_action: "accept",
      p_lines: [...LABOR(35000), { kind: "materials", description: "Pipe", amount_cents: 5000 }],
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    expect(env.result).toMatchObject({ change_order_id: co, material: true });
    expect(Object.keys(env.result).sort()).toEqual(["change_order_id", "material", "version_id"]);
    expect(await stage(id)).toMatchObject({ work_stage: "on_hold" });
    // Worker comp changed (20000 -> 35000), so the worker accepts the new offer first, then the owner approves.
    const vw = await expectViews(id, { worker: ["respond_offer", null], admin: [null, "worker"], tenant: [null, "office"] });
    expect(vw.worker.my_offer).toMatchObject({ status: "open", worker_amount_cents: 35000 });
    await ok("worker", "mr_worker_respond", id, { p_offer_id: vw.worker.my_offer.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    const v = await expectViews(id, { landlord: ["approve_price", null], admin: [null, "landlord"], tenant: [null, "office"], worker: [null, "office"] });
    expect(v.landlord.my_approval).toMatchObject({ kind: "change_order", landlord_price_cents: 48000, previous_approved_cents: 24000 });
    expect((await refused("admin", "mr_resume", id, { p_request_id: id })).hint).toBe("INVALID_TRANSITION");
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: v.landlord.my_approval.approval_id, p_decision: "approve", p_note: null, p_target_cents: null });
    expect(await stage(id)).toMatchObject({ work_stage: "in_progress", status: "In Progress" });
    expect((await view("landlord", id)).approved_price_cents).toBe(48000);
  });

  test("[W2] a non-material change with unchanged worker pay is approved at once and the job resumes", async () => {
    const id = await newRequest("Small CO");
    await toInProgress(id);
    const co = (await propose(id)).result.change_order_id;
    const env = await ok("admin", "mr_decide_change_order", id, {
      p_change_order_id: co, p_action: "accept",
      p_lines: [...LABOR(20000), { kind: "materials", description: "Gasket", amount_cents: 500 }],
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    expect(env.result).toMatchObject({ material: false });
    expect(await stage(id)).toMatchObject({ work_stage: "in_progress" });
    const admin = await view("admin", id);
    expect(admin.approved_version_id).toBe(env.result.version_id);
    expect(admin.change_orders[0]).toMatchObject({ id: co, status: "applied", is_material: false });
  });

  test("[W2] a rejected change order returns the job to work; decide returns only change_order_id", async () => {
    const id = await newRequest("Rejected CO");
    await toInProgress(id);
    const co = (await propose(id)).result.change_order_id;
    const env = await ok("admin", "mr_decide_change_order", id, {
      p_change_order_id: co, p_action: "reject", p_lines: null, p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: "No",
    });
    expect(env.result).toEqual({ change_order_id: co });
    expect((await stage(id)).work_stage).toBe("in_progress");
  });

  test("[W2] admin-proposed change order holds the job and blocks complete, resume, and schedule", async () => {
    const id = await newRequest("Admin CO hold");
    await toInProgress(id);
    const co = (await ok("admin", "mr_propose_change_order", id, {
      p_request_id: id, p_scope_change: "Add shutoff valve", p_worker_delta_cents: 0,
      p_materials_delta_cents: 500, p_reason: "Office added scope",
    })).result.change_order_id;

    expect(await stage(id)).toMatchObject({ work_stage: "on_hold", status: "On Hold" });
    expect((await view("admin", id)).hold_kind).toBe("change_order");
    await expectViews(id, { admin: ["review_change_order", null], worker: [null, "office"], tenant: [null, "office"] });
    const queue = (await rpc("admin", "admin_workflow_queue", { p_filter: "needs_office" })).data as Array<any>;
    expect(queue.find((q) => q.request_id === id)).toMatchObject({ my_action: "review_change_order" });

    expect((await refused("admin", "mr_resume", id, { p_request_id: id })).hint).toBe("INVALID_TRANSITION");
    expect((await refused("worker", "mr_resume", id, { p_request_id: id })).hint).toBe("INVALID_TRANSITION");
    const win = new Date(Date.now() + 86400_000).toISOString();
    expect((await refused("admin", "mr_schedule_visit", id, {
      p_request_id: id, p_window_start: win, p_window_end: null,
    })).hint).toBe("INVALID_TRANSITION");
    expect((await refused("worker", "mr_mark_work_complete", id, {
      p_request_id: id, p_notes: "Finished.", p_final_lines: null,
    })).hint).toBe("INVALID_TRANSITION");

    // Admin accepts with unchanged worker comp and non-material increase -> applies and resumes.
    const env = await ok("admin", "mr_decide_change_order", id, {
      p_change_order_id: co, p_action: "accept",
      p_lines: [...LABOR(20000), { kind: "materials", description: "Valve", amount_cents: 500 }],
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    expect(env.result).toMatchObject({ change_order_id: co, material: false });
    expect(await stage(id)).toMatchObject({ work_stage: "in_progress" });
    expect((await view("admin", id)).hold_kind).toBeNull();
  });

  test("[W2] admin-proposed change order with changed worker pay waits for worker accept or decline", async () => {
    // 1. Non-material: stays proposed and on hold until worker accepts.
    const nonMat = await newRequest("Admin CO worker pay non-material");
    await toInProgress(nonMat);
    const prevApproved = (await view("admin", nonMat)).approved_version_id;
    const co1 = (await ok("admin", "mr_propose_change_order", nonMat, {
      p_request_id: nonMat, p_scope_change: "Extra trim", p_worker_delta_cents: 500,
      p_materials_delta_cents: 0, p_reason: "Adjusted pay",
    })).result.change_order_id;

    const dec1 = await ok("admin", "mr_decide_change_order", nonMat, {
      p_change_order_id: co1, p_action: "accept", p_lines: LABOR(20500),
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    expect(dec1.result).toMatchObject({ change_order_id: co1, material: false });
    expect(await stage(nonMat)).toMatchObject({ work_stage: "on_hold" });
    let admin1 = await view("admin", nonMat);
    expect(admin1.hold_kind).toBe("change_order");
    expect(admin1.approved_version_id).toBe(prevApproved);
    expect(admin1.change_orders[0]).toMatchObject({ id: co1, status: "admin_accepted" });
    expect(admin1.versions[0]).toMatchObject({ id: dec1.result.version_id, status: "proposed" });
    const v1 = await expectViews(nonMat, { worker: ["respond_offer", null], admin: [null, "worker"], tenant: [null, "office"] });
    expect(v1.worker.my_offer).toMatchObject({ status: "open", worker_amount_cents: 20500 });
    expect((await refused("admin", "mr_resume", nonMat, { p_request_id: nonMat })).hint).toBe("INVALID_TRANSITION");

    await ok("worker", "mr_worker_respond", nonMat, {
      p_offer_id: v1.worker.my_offer.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null,
    });
    expect(await stage(nonMat)).toMatchObject({ work_stage: "in_progress" });
    admin1 = await view("admin", nonMat);
    expect(admin1.hold_kind).toBeNull();
    expect(admin1.approved_version_id).toBe(dec1.result.version_id);
    expect(admin1.change_orders[0]).toMatchObject({ id: co1, status: "applied" });

    // 2. Material: landlord is asked only AFTER worker accepts the change-order offer.
    const mat = await newRequest("Admin CO worker pay material");
    await toInProgress(mat);
    const co2 = (await ok("admin", "mr_propose_change_order", mat, {
      p_request_id: mat, p_scope_change: "Replace main riser", p_worker_delta_cents: 15000,
      p_materials_delta_cents: 0, p_reason: "Bigger job",
    })).result.change_order_id;
    await ok("admin", "mr_decide_change_order", mat, {
      p_change_order_id: co2, p_action: "accept", p_lines: LABOR(35000),
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    const v2 = await expectViews(mat, { worker: ["respond_offer", null], admin: [null, "worker"], landlord: [null, "worker"] });
    const [pendingApprovals] = await sql<{ n: number }>(
      `select count(*)::int as n from public."LandlordApprovals" where request_id = $1 and status = 'pending'`, [mat]);
    expect(pendingApprovals.n).toBe(0);

    await ok("worker", "mr_worker_respond", mat, {
      p_offer_id: v2.worker.my_offer.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null,
    });
    const v2After = await expectViews(mat, { landlord: ["approve_price", null], admin: [null, "landlord"], worker: [null, "office"] });
    expect(v2After.landlord.my_approval).toMatchObject({ kind: "change_order", landlord_price_cents: 42000, previous_approved_cents: 24000 });
    await ok("landlord", "mr_landlord_decide", mat, {
      p_approval_id: v2After.landlord.my_approval.approval_id, p_decision: "approve", p_note: null, p_target_cents: null,
    });
    expect(await stage(mat)).toMatchObject({ work_stage: "in_progress" });
    expect((await view("landlord", mat)).approved_price_cents).toBe(42000);

    // 3. Decline: withdraws the change order, keeps previous approved price, office can resume.
    const dec = await newRequest("Admin CO worker pay declined");
    await toInProgress(dec);
    const prevDecApproved = (await view("admin", dec)).approved_version_id;
    const co3 = (await ok("admin", "mr_propose_change_order", dec, {
      p_request_id: dec, p_scope_change: "Reduced scope", p_worker_delta_cents: -5000,
      p_materials_delta_cents: 0, p_reason: "Less work",
    })).result.change_order_id;
    const d3 = await ok("admin", "mr_decide_change_order", dec, {
      p_change_order_id: co3, p_action: "accept", p_lines: LABOR(15000),
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    const v3 = await expectViews(dec, { worker: ["respond_offer", null], admin: [null, "worker"] });
    await ok("worker", "mr_worker_respond", dec, {
      p_offer_id: v3.worker.my_offer.offer_id, p_action: "decline", p_counter_cents: null, p_reason: "Pay too low",
    });
    const admin3 = await view("admin", dec);
    expect(admin3.approved_version_id).toBe(prevDecApproved);
    expect(admin3.change_orders[0]).toMatchObject({ id: co3, status: "withdrawn" });
    expect(admin3.versions.find((x: any) => x.id === d3.result.version_id)).toMatchObject({ status: "rejected" });
    await expectViews(dec, { admin: ["resolve_hold", null], worker: [null, "office"] });
    await ok("admin", "mr_resume", dec, { p_request_id: dec });
    expect(await stage(dec)).toMatchObject({ work_stage: "in_progress" });
    expect((await view("landlord", dec)).approved_price_cents).toBe(24000);
  });

  test("[W2] expired offers and landlord approvals surface in needs_office and stop prompting worker or landlord", async () => {
    const expireOffer = (offerId: number) =>
      sql(
        `update public."MaintenanceJobOffers" set expires_at = now() - interval '1 minute' where id = $1`,
        [offerId],
      );

    // 1. Expired open offer in reviewing
    const expOfferReq = await newRequest("Expired offer");
    const o = await offer(expOfferReq, world.staff.worker.id);
    await expireOffer(o.offer_id);
    await expectViews(expOfferReq, { admin: ["price_and_offer", null], worker: "hidden" });
    const officeQ1 = (await rpc("admin", "admin_workflow_queue", { p_filter: "needs_office" })).data as Array<any>;
    const workerQ1 = (await rpc("admin", "admin_workflow_queue", { p_filter: "waiting_worker" })).data as Array<any>;
    expect(officeQ1.find((q) => q.request_id === expOfferReq)).toMatchObject({ my_action: "price_and_offer" });
    expect(workerQ1.some((q) => q.request_id === expOfferReq)).toBe(false);
    const myOffers = (await rpc("worker", "list_my_offers")).data as Array<any>;
    expect(myOffers.find((x) => x.offer_id === o.offer_id)).toMatchObject({ status: "expired" });
    expect((await refused("worker", "mr_worker_respond", expOfferReq, {
      p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null,
    })).hint).toBe("OFFER_CLOSED");

    // 2. Expired pending landlord approval in reviewing
    const expApprReq = await newRequest("Expired approval");
    const o2 = await offer(expApprReq, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", expApprReq, {
      p_offer_id: o2.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null,
    });
    const aId = await approvalId(expApprReq);
    await sql(`update public."LandlordApprovals" set expires_at = now() - interval '1 minute' where id = $1`, [aId]);
    await expectViews(expApprReq, { admin: ["review_landlord_response", null], landlord: [null, "office"] });
    const officeQ2 = (await rpc("admin", "admin_workflow_queue", { p_filter: "needs_office" })).data as Array<any>;
    const landlordQ2 = (await rpc("admin", "admin_workflow_queue", { p_filter: "waiting_landlord" })).data as Array<any>;
    expect(officeQ2.find((q) => q.request_id === expApprReq)).toMatchObject({ my_action: "review_landlord_response" });
    expect(landlordQ2.some((q) => q.request_id === expApprReq)).toBe(false);
    const pendingList = (await rpc("landlord", "list_my_pending_approvals")).data as Array<any>;
    expect(pendingList.some((x) => x.approval_id === aId)).toBe(false);
    expect((await refused("landlord", "mr_landlord_decide", expApprReq, {
      p_approval_id: aId, p_decision: "approve", p_note: null, p_target_cents: null,
    })).hint).toBe("SUPERSEDED");

    // 3. Expired change-order offer -> admin can resolve hold and resume cleanly
    const expCoReq = await newRequest("Expired CO offer");
    await toInProgress(expCoReq);
    const co = (await ok("admin", "mr_propose_change_order", expCoReq, {
      p_request_id: expCoReq, p_scope_change: "Extra work", p_worker_delta_cents: 500,
      p_materials_delta_cents: 0, p_reason: null,
    })).result.change_order_id;
    await ok("admin", "mr_decide_change_order", expCoReq, {
      p_change_order_id: co, p_action: "accept", p_lines: LABOR(20500),
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    const coOfferId = (await view("worker", expCoReq)).my_offer.offer_id;
    await expireOffer(coOfferId);
    await expectViews(expCoReq, { admin: ["resolve_hold", null], worker: [null, "office"] });
    expect((await refused("worker", "mr_resume", expCoReq, { p_request_id: expCoReq })).hint).toBe("INVALID_TRANSITION");
    await ok("admin", "mr_resume", expCoReq, { p_request_id: expCoReq });
    expect(await stage(expCoReq)).toMatchObject({ work_stage: "in_progress" });
    const [coRow] = await sql<{ status: string }>(`select status from public."MaintenanceChangeOrders" where id = $1`, [co]);
    const [offerRow] = await sql<{ status: string }>(`select status from public."MaintenanceJobOffers" where id = $1`, [coOfferId]);
    expect(coRow.status).toBe("withdrawn");
    expect(offerRow.status).toBe("expired");
  });

  test("[W2] hold and resume with a templated reason; the note stays admin-only", async () => {
    const id = await newRequest("Hold parts");
    await toInProgress(id);
    await ok("worker", "mr_hold", id, { p_request_id: id, p_hold_kind: "parts", p_note: "Waiting on a $40 trap", p_follow_up: null });
    const [r] = await sql(`select hold_kind, hold_reason from public."MaintenanceRequests" where id = $1`, [id]);
    expect(r).toEqual({ hold_kind: "parts", hold_reason: "Waiting for parts" });
    await expectViews(id, { admin: ["resolve_hold", null], worker: ["resume_work", null], tenant: [null, "worker"] });
    const bad = await refused("worker", "mr_hold", id, { p_request_id: id, p_hold_kind: "change_order", p_note: null, p_follow_up: null });
    expect(bad.hint).toBe("INVALID_TRANSITION"); // already on hold
    await ok("worker", "mr_resume", id, { p_request_id: id });
    expect((await stage(id)).work_stage).toBe("in_progress");
    const kind = await refused("worker", "mr_hold", id, { p_request_id: id, p_hold_kind: "change_order", p_note: null, p_follow_up: null });
    expect([kind.code, kind.hint]).toEqual(["22023", "p_hold_kind"]);
  });
});

// ── Lifecycle ──────────────────────────────────────────────────────
describe("[W2] lifecycle: reassign, cancel, reopen, final cost", () => {
  test("[W2] reassign mid-job: the old worker loses the request and never sees the new offer's amounts", async () => {
    const id = await newRequest("Reassign mid-job");
    await toInProgress(id);
    await ok("admin", "mr_reassign", id, { p_request_id: id, p_reason: "Worker is sick" });
    expect(await stage(id)).toMatchObject({ work_stage: "reviewing", status: "Open", assigned_staff_id: null });
    expect((await rpc("worker", "get_request_workflow", { p_request_id: id })).error?.code).toBe("P0002");
    const [visit] = await sql(`select status from public."MaintenanceVisits" where request_id = $1`, [id]);
    expect(visit.status).toBe("cancelled");

    const o2 = await offer(id, world.staff.worker2.id, 25000, 2000);
    const samOffers = (await rpc("worker", "list_my_offers")).data as Array<any>;
    expect(samOffers.some((x) => x.offer_id === o2.offer_id)).toBe(false);
    expect(JSON.stringify(samOffers.filter((x) => x.request_id === id))).not.toMatch(/25000|30000/);
    const { data: rows } = await clients.worker.from("MaintenanceJobOffers").select("id, worker_amount_cents").eq("request_id", id);
    expect((rows ?? []).every((r: any) => r.id !== o2.offer_id)).toBe(true);
    // A higher landlord price than the approved one needs the owner again.
    await ok("worker2", "mr_worker_respond", id, { p_offer_id: o2.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    const owner = await view("landlord", id);
    expect(owner.my_approval).toMatchObject({ status: "pending", landlord_price_cents: 30000, previous_approved_cents: 24000 });
  });

  test("[W2] re-offering at the same landlord price after a reassignment needs no new approval", async () => {
    const id = await newRequest("Reassign same price");
    await toAuthorized(id);
    await ok("admin", "mr_reassign", id, { p_request_id: id, p_reason: "Swap" });
    const o2 = await offer(id, world.staff.worker2.id, 20000, 2000);
    await ok("worker2", "mr_worker_respond", id, { p_offer_id: o2.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    expect(await stage(id)).toMatchObject({ work_stage: "authorized", assigned_staff_id: world.staff.worker2.id });
    expect((await view("worker2", id)).authorized).toBe(true);
  });

  test("[W2] cancel from each allowed stage; the tenant withdraws only early", async () => {
    // Tenant: submitted and reviewing.
    const a = await newRequest("Cancel submitted");
    const wrong = await refused("tenant", "mr_cancel", a, { p_request_id: a, p_cancel_code: "duplicate", p_note: null, p_fee_cents: null });
    expect([wrong.code, wrong.hint]).toEqual(["22023", "p_cancel_code"]);
    await ok("tenant", "mr_cancel", a, { p_request_id: a, p_cancel_code: "tenant_withdrew", p_note: "Fixed it myself", p_fee_cents: null });
    const [ra] = await sql(`select work_stage, status, cancel_code, resolution_notes from public."MaintenanceRequests" where id = $1`, [a]);
    expect(ra).toEqual({ work_stage: "cancelled", status: "Closed", cancel_code: "tenant_withdrew", resolution_notes: "Cancelled: withdrawn by the tenant" });

    const b = await newRequest("Cancel reviewing");
    const o = await offer(b, world.staff.worker.id);
    await ok("tenant", "mr_cancel", b, { p_request_id: b, p_cancel_code: "tenant_withdrew", p_note: null, p_fee_cents: null });
    const [ob] = await sql(`select status from public."MaintenanceJobOffers" where id = $1`, [o.offer_id]);
    expect(ob.status).toBe("withdrawn");

    // Tenant later: refused. Admin: authorized, scheduled, in_progress, on_hold.
    const c = await newRequest("Cancel authorized");
    await toAuthorized(c);
    expect((await refused("tenant", "mr_cancel", c, { p_request_id: c, p_cancel_code: "tenant_withdrew", p_note: null, p_fee_cents: null })).hint).toBe("INVALID_TRANSITION");
    await ok("admin", "mr_cancel", c, { p_request_id: c, p_cancel_code: "landlord_declined", p_note: "Owner will do it", p_fee_cents: null });
    const [rc] = await sql(`select resolution_notes from public."MaintenanceRequests" where id = $1`, [c]);
    expect(rc.resolution_notes).toBe("Cancelled"); // never names the owner to the tenant

    const d = await newRequest("Cancel scheduled with fee");
    await toAuthorized(d);
    await schedule(d);
    const env = await ok("admin", "mr_cancel", d, { p_request_id: d, p_cancel_code: "other", p_note: "Trip charge", p_fee_cents: 7500 });
    const admin = await view("admin", d);
    expect(admin.versions[0]).toMatchObject({ id: env.result.version_id, kind: "cancellation", status: "approved", landlord_price_cents: 7500 });
    const [vd] = await sql(`select status from public."MaintenanceVisits" where request_id = $1`, [d]);
    expect(vd.status).toBe("cancelled");

    const e = await newRequest("Cancel in progress");
    await toInProgress(e);
    await ok("admin", "mr_cancel", e, { p_request_id: e, p_cancel_code: "other", p_note: null, p_fee_cents: null });
    const f = await newRequest("Cancel on hold");
    await toInProgress(f);
    await ok("worker", "mr_hold", f, { p_request_id: f, p_hold_kind: "access", p_note: null, p_follow_up: null });
    await ok("admin", "mr_cancel", f, { p_request_id: f, p_cancel_code: "duplicate", p_note: null, p_fee_cents: null });
    for (const id of [e, f]) expect((await stage(id)).work_stage).toBe("cancelled");
    // Terminal: nothing more.
    expect((await refused("admin", "mr_cancel", f, { p_request_id: f, p_cancel_code: "other", p_note: null, p_fee_cents: null })).hint).toBe("INVALID_TRANSITION");
  });

  test("[W2] reopen: the tenant within 30 days of close (warranty version at $0, stage authorized), never on cancelled or after 30 days", async () => {
    const id = await newRequest("Reopen warranty");
    await toInProgress(id);
    await complete(id);
    await ok("admin", "mr_verify_and_close", id, { p_request_id: id, p_note: null });
    const { data: row, error } = await clients.tenant.rpc("reopen_maintenance_request_not_fixed", { p_request_id: id, p_note: "Dripping again" });
    expect(error).toBeNull();
    expect((row as any).work_stage).toBe("authorized");
    expect(await stage(id)).toMatchObject({ work_stage: "authorized", status: "Open", assigned_staff_id: world.staff.worker.id });
    const admin = await view("admin", id);
    expect(admin.versions[0]).toMatchObject({ kind: "warranty", landlord_price_cents: 0, worker_comp_cents: 0 });
    expect(admin.my_action).toBe("schedule_visit");
    // A new visit number on the next schedule.
    expect((await schedule(id)).result).toEqual({ visit_no: 2 });

    // Cancelled: never.
    const c = await newRequest("Reopen cancelled");
    await ok("tenant", "mr_cancel", c, { p_request_id: c, p_cancel_code: "tenant_withdrew", p_note: null, p_fee_cents: null });
    const cancelled = await clients.tenant.rpc("reopen_maintenance_request_not_fixed", { p_request_id: c, p_note: "x" });
    expect(cancelled.error?.hint).toBe("INVALID_TRANSITION");
    expect((await refused("admin", "mr_reopen", c, { p_request_id: c, p_reason: "x" })).hint).toBe("INVALID_TRANSITION");

    // Closed more than 30 days ago: tenant refused, admin may.
    const old = await newRequest("Reopen too late");
    await toInProgress(old);
    await complete(old);
    await ok("admin", "mr_verify_and_close", old, { p_request_id: old, p_note: null });
    await sql(
      `with f as (select private.set_mr_v2_flow('v2_close') as flow)
       update public."MaintenanceRequests" set admin_closed_at = now() - interval '31 days'
        where id = $1 and (select count(*) from f) = 1`, [old]);
    const late = await clients.tenant.rpc("reopen_maintenance_request_not_fixed", { p_request_id: old, p_note: "Again" });
    expect(late.error?.hint).toBe("INVALID_TRANSITION");
    const env = await ok("admin", "mr_reopen", old, { p_request_id: old, p_reason: "Warranty call" });
    expect(env.work_stage).toBe("authorized");
  });

  test("[W2] the tenant's fix check works on v2 only from work_completed / closed", async () => {
    const id = await newRequest("Confirm fix");
    await toInProgress(id);
    await complete(id);
    expect((await view("tenant", id)).my_action).toBe("confirm_fix");
    const res = await clients.tenant.rpc("confirm_maintenance_request_fixed", { p_request_id: id, p_fixed: true, p_note: null });
    expect(res.error).toBeNull();
    expect((await view("tenant", id)).my_action).toBeNull();
    const c = await newRequest("Confirm cancelled");
    await ok("tenant", "mr_cancel", c, { p_request_id: c, p_cancel_code: "tenant_withdrew", p_note: null, p_fee_cents: null });
    const bad = await clients.tenant.rpc("confirm_maintenance_request_fixed", { p_request_id: c, p_fixed: true, p_note: null });
    expect(bad.error?.hint).toBe("INVALID_TRANSITION");
  });

  test("[W2] final-cost variance: a small one is accepted at close; a material one needs the owner first", async () => {
    const small = await newRequest("Final small");
    await toInProgress(small);
    await complete(small, [...LABOR(20000), { kind: "materials", description: "Trap", amount_cents: 5000 }]);
    let admin = await view("admin", small);
    expect(admin.versions[0]).toMatchObject({ kind: "final", status: "proposed", landlord_price_cents: 30000 });
    await ok("admin", "mr_verify_and_close", small, { p_request_id: small, p_note: null });
    admin = await view("admin", small);
    expect(admin.versions[0]).toMatchObject({ kind: "final", status: "approved" });
    expect(admin.approved_version_id).toBe(admin.versions[0].id);

    const big = await newRequest("Final material");
    await toInProgress(big);
    await complete(big, [...LABOR(20000), { kind: "materials", description: "New pipe run", amount_cents: 15000 }]);
    const owner = await expectViews(big, { landlord: ["approve_price", null], admin: [null, "landlord"], tenant: ["confirm_fix", null] });
    expect(owner.landlord.my_approval).toMatchObject({ landlord_price_cents: 42000, previous_approved_cents: 24000 });
    const closeEarly = await refused("admin", "mr_verify_and_close", big, { p_request_id: big, p_note: null });
    expect([closeEarly.code, closeEarly.hint]).toEqual(["P0001", "NEEDS_APPROVAL"]);
    await ok("landlord", "mr_landlord_decide", big, { p_approval_id: owner.landlord.my_approval.approval_id, p_decision: "approve", p_note: null, p_target_cents: null });
    expect((await stage(big)).work_stage).toBe("work_completed");
    await ok("admin", "mr_verify_and_close", big, { p_request_id: big, p_note: null });
    expect((await view("landlord", big)).approved_price_cents).toBe(42000);
  });

  test("[W2] triage may change the trade only before any offer exists", async () => {
    const id = await newRequest("Triage category");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Urgent", p_category: "Electrical" });
    expect((await sql(`select category, priority from public."MaintenanceRequests" where id = $1`, [id]))[0]).toEqual({ category: "Electrical", priority: "Urgent" });
    await offer(id, world.staff.worker.id);
    expect((await refused("admin", "mr_triage", id, { p_request_id: id, p_priority: null, p_category: "Plumbing" })).hint).toBe("INVALID_TRANSITION");
    const bad = await refused("admin", "mr_triage", id, { p_request_id: id, p_priority: "Soon", p_category: null });
    expect([bad.code, bad.hint]).toEqual(["22023", "p_priority"]);
    // Urgent: the offer TTL is the urgent one (4h).
    const [o] = await sql<{ hours: number }>(
      `select round(extract(epoch from expires_at - created_at) / 3600)::int as hours from public."MaintenanceJobOffers" where request_id = $1`, [id]);
    expect(o.hours).toBe(4);
  });
});

// ── Concurrency and idempotency ────────────────────────────────────
describe("[W2] concurrency and idempotency (emulator, serial)", () => {
  test("[W2] a stale p_expected_version is SUPERSEDED", async () => {
    const id = await newRequest("Stale version");
    const v0 = await rowVersion(id);
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: null, p_category: null }, { version: v0 });
    const res = await refused("admin", "mr_triage", id, { p_request_id: id, p_priority: "High", p_category: null }, { version: v0 });
    expect([res.code, res.hint]).toEqual(["P0001", "SUPERSEDED"]);
  });

  test("[W2] acting on a superseded offer or approval is SUPERSEDED; on a withdrawn offer OFFER_CLOSED", async () => {
    const id = await newRequest("Superseded offer");
    const o1 = await offer(id, world.staff.worker.id);
    const o2 = await offer(id, world.staff.worker.id, 21000);
    const old = await refused("worker", "mr_worker_respond", id, { p_offer_id: o1.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    expect(old.hint).toBe("SUPERSEDED");
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o2.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    const a1 = await approvalId(id);
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: a1, p_decision: "reject", p_note: null, p_target_cents: null });
    const o3 = await offer(id, world.staff.worker.id, 19000);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o3.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    const stale = await refused("landlord", "mr_landlord_decide", id, { p_approval_id: a1, p_decision: "approve", p_note: null, p_target_cents: null });
    expect(stale.hint).toBe("INVALID_TRANSITION"); // already answered (rejected)

    const id2 = await newRequest("Withdrawn offer");
    const o = await offer(id2, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", id2, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    const pending = await approvalId(id2);
    await offer(id2, world.staff.worker.id, 18000); // re-price supersedes the pending approval
    const superseded = await refused("landlord", "mr_landlord_decide", id2, { p_approval_id: pending, p_decision: "approve", p_note: null, p_target_cents: null });
    expect(superseded.hint).toBe("SUPERSEDED");

    const id3 = await newRequest("Withdrawn");
    const ow = await offer(id3, world.staff.worker.id);
    await ok("admin", "mr_withdraw_offer", id3, { p_request_id: id3, p_reason: "Changed plan" });
    const closed = await refused("worker", "mr_worker_respond", id3, { p_offer_id: ow.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    expect(closed.hint).toBe("OFFER_CLOSED");
  });

  test("[W2] a replay with the same key returns the same envelope and writes one event; a different payload is 22023", async () => {
    const id = await newRequest("Replay");
    const key = randomUUID();
    const v0 = await rowVersion(id);
    const args = { p_request_id: id, p_priority: "High", p_category: null };
    const first = await ok("admin", "mr_triage", id, args, { key, version: v0 });
    const again = await ok("admin", "mr_triage", id, args, { key, version: v0 });
    expect(again).toEqual(first);
    expect((await eventsFor(id)).filter((e) => e.event_type === "triaged")).toHaveLength(1);
    const reused = await refused("admin", "mr_triage", id, { ...args, p_priority: "Low" }, { key, version: v0 });
    expect(reused.code).toBe("22023");
    // The same key is per actor and per RPC: another RPC is a different call.
    expect((await act("admin", "mr_request_info", id, { p_request_id: id, p_from: "tenant", p_question: "Photo?" }, { key })).error).toBeNull();
  });

  test("[W2] switch off: FEATURE_OFF for mutations, reads still work; a v1 request is NOT_V2", async () => {
    const id = await newRequest("Switch off");
    await setSwitch(false);
    const off = await refused("admin", "mr_triage", id, { p_request_id: id, p_priority: null, p_category: null });
    expect([off.code, off.hint]).toEqual(["P0001", "FEATURE_OFF"]);
    expect((await view("tenant", id)).work_stage).toBe("submitted");
    const v1 = await newRequest("Legacy request");
    await setSwitch(true);
    const legacy = await refused("admin", "mr_triage", v1, { p_request_id: v1, p_priority: null, p_category: null });
    expect([legacy.code, legacy.hint]).toEqual(["P0001", "NOT_V2"]);
    expect(await view("tenant", v1)).toEqual({ request_id: v1, workflow_version: 1 });
  });

  test("[W2] lists return [] when empty and the queue filters by who acts next", async () => {
    expect((await rpc("worker3", "list_my_offers")).data).toEqual([]);
    expect((await rpc("landlord2", "list_my_pending_approvals")).data).toEqual([]);
    const id = await newRequest("Queue");
    const needs = (await rpc("admin", "admin_workflow_queue", { p_filter: "needs_office" })).data as Array<any>;
    const row = needs.find((r) => r.request_id === id);
    expect(Object.keys(row).sort()).toEqual(
      ["request_id", "request_number", "title", "work_stage", "my_action", "waiting_on", "priority", "is_emergency", "current_landlord_price_cents", "markup_flag", "updated_at"].sort());
    expect(row).toMatchObject({ my_action: "triage", waiting_on: null, current_landlord_price_cents: null });
    await offer(id, world.staff.worker.id);
    const waiting = (await rpc("admin", "admin_workflow_queue", { p_filter: "waiting_worker" })).data as Array<any>;
    expect(waiting.find((r) => r.request_id === id)).toMatchObject({ waiting_on: "worker", current_landlord_price_cents: 24000, markup_flag: "in_band" });
    const bad = await rpc("admin", "admin_workflow_queue", { p_filter: "everything" });
    expect([bad.error?.code, bad.error?.hint]).toEqual(["22023", "p_filter"]);
  });
});

// ── Landlord-created requests (staging #111, LP-B1) ────────────────
// A landlord's report-an-issue row has submitted_by_tenant_id NULL and the
// landlord as the reporter. It must walk both workflows; tenants never see it
// (not even the tenant of the unit), so nothing in the v2 tenant views or
// tenant RPCs applies to it.
describe("[W2] a landlord-created request (#111, LP-B1) works on v1 and v2", () => {
  const landlordDraft = (title: string, unitId: number | null) => ({
    title,
    description: "Reported by the owner.",
    category: "Plumbing",
    property_id: world.property.id,
    unit_id: unitId,
    permission_to_enter: true,
  });

  test("[W2] v2: the owner reports it, adds photos until it is authorized, approves, and it closes; tenants are never involved", async () => {
    await signInApp("landlord");
    const created = await data.submitLandlordMaintenanceRequest(landlordDraft("Owner: common-area leak", null));
    const id = created.id;
    const ownerPhoto = await data.uploadMaintenancePhoto(id, pngFile("owner.png"));
    await signOutApp();
    const [row] = await sql<{ workflow_version: number; work_stage: string; submitted_by_tenant_id: string | null; unit_id: string | null }>(
      `select workflow_version, work_stage, submitted_by_tenant_id, unit_id from public."MaintenanceRequests" where id = $1`, [id]);
    expect(row).toEqual({ workflow_version: 2, work_stage: "submitted", submitted_by_tenant_id: null, unit_id: null });
    await expectViews(id, { admin: ["triage", null], landlord: [null, "office"], tenant: "hidden", worker: "hidden" });

    // No tenant to ask; the tenant cannot withdraw it; the owner cannot cancel it either (office only).
    const noTenant = await refused("admin", "mr_request_info", id, { p_request_id: id, p_from: "tenant", p_question: "When are you home?" });
    expect(noTenant.hint).toBe("INVALID_TRANSITION");
    expect((await act("tenant", "mr_cancel", id, { p_request_id: id, p_cancel_code: "tenant_withdrew", p_note: null, p_fee_cents: null })).error).not.toBeNull();
    expect((await act("landlord", "mr_cancel", id, { p_request_id: id, p_cancel_code: "other", p_note: null, p_fee_cents: null })).error).not.toBeNull();

    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    const o = await offer(id, world.staff.worker.id);
    // The offered worker previews the request, the owner's photo and the address.
    expect(((await clients.worker.from("MaintenanceRequests").select("id").eq("id", id)).data ?? []).length).toBe(1);
    expect(((await clients.worker.from("MaintenanceRequestPhotos").select("id").eq("maintenance_request_id", id)).data ?? []).length).toBe(1);
    expect((await clients.worker.storage.from("maintenance-photos").createSignedUrl(ownerPhoto.storage_path, 60)).error).toBeNull();
    const locations = (await rpc("worker", "list_available_job_locations")).data as Array<{ maintenance_request_id: number; unit_label: string | null; property_name: string }>;
    expect(locations.find((l) => Number(l.maintenance_request_id) === id)).toMatchObject({ unit_label: null, property_name: "Maple Court" });

    // Still reviewing (status Open, unassigned): the owner may add another photo.
    await signInApp("landlord");
    await data.uploadMaintenancePhoto(id, pngFile("owner-2.png"));
    await signOutApp();

    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    const pending = (await rpc("landlord", "list_my_pending_approvals")).data as Array<{ request_id: number; unit_name: string | null }>;
    expect(pending.find((p) => p.request_id === id)).toBeTruthy();
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: await approvalId(id), p_decision: "approve", p_note: null, p_target_cents: null });
    expect(await stage(id)).toMatchObject({ work_stage: "authorized", assigned_staff_id: world.staff.worker.id });

    // Authorized means assigned: the owner's create-time photo grant has ended.
    await signInApp("landlord");
    await expect(data.uploadMaintenancePhoto(id, pngFile("late.png"))).rejects.toThrow();
    await signOutApp();
    expect((await clients.landlord.storage.from("maintenance-photos").remove([ownerPhoto.storage_path])).data ?? []).toEqual([]);

    await schedule(id);
    await ok("worker", "mr_start_work", id, { p_request_id: id });
    await complete(id);
    // No tenant: the owner and the office see it complete; nobody is asked to confirm the fix.
    await expectViews(id, { admin: ["verify_completion", null], landlord: [null, "office"], tenant: "hidden" });
    await ok("admin", "mr_verify_and_close", id, { p_request_id: id, p_note: null });
    await expectViews(id, { admin: [null, null], landlord: [null, null], tenant: "hidden" });

    // The tenant of the property never sees the row, its photos or its thread.
    expect((await clients.tenant.from("MaintenanceRequests").select("id").eq("id", id)).data).toEqual([]);
    expect((await clients.tenant.from("MaintenanceRequestPhotos").select("id").eq("maintenance_request_id", id)).data).toEqual([]);
  });

  test("[W2] v1 (switch off): the owner's unit request is worked and closed the legacy way; the unit's tenant cannot confirm or reopen it", async () => {
    await setSwitch(false);
    await signInApp("landlord");
    const created = await data.submitLandlordMaintenanceRequest(landlordDraft("Owner: unit 1A radiator", world.units.a.id));
    const id = created.id;
    await data.uploadMaintenancePhoto(id, pngFile("radiator.png"));
    await signOutApp();
    expect(await stage(id)).toMatchObject({ work_stage: null, status: "Open" });
    expect(await view("landlord", id)).toEqual({ request_id: id, workflow_version: 1 });
    expect((await rpc("tenant", "get_request_workflow", { p_request_id: id })).error?.code).toBe("P0002");

    await sql(
      `update public."MaintenanceRequests"
          set status = 'Scheduled', assigned_staff_id = $2, scheduled_for = now() + interval '1 day'
        where id = $1`,
      [id, world.staff.worker.id],
    );
    await signInApp("worker");
    await data.updateWorkOrder(id, { status: "in_progress" }, { previousStatus: "scheduled" });
    await data.uploadMaintenancePhoto(id, pngFile("fixed.png"));
    await data.updateWorkOrder(id, { status: "closed", resolution_notes: "Bled the radiator." }, { previousStatus: "in_progress" });
    expect(await stage(id)).toMatchObject({ status: "Closed" });

    await signInApp("landlord");
    expect((await data.listWorkOrders({ status: "closed" })).map((w) => w.id)).toContain(id);
    await signInApp("tenant");
    await expect(data.confirmMaintenanceRequestFixed(id)).rejects.toThrow();
    await expect(data.reopenMaintenanceRequestNotFixed(id, "Still cold")).rejects.toThrow();
    await signOutApp();
    expect(await stage(id)).toMatchObject({ status: "Closed" });
  });
});

// ── Review round 3 regressions ─────────────────────────────────────
describe("[W2] review round 3 regressions", () => {
  beforeAll(async () => {
    await setSwitch(true);
  });

  test("[W2] worker-proposed change order where admin changes worker comp requires worker offer acceptance or decline", async () => {
    const id = await newRequest("Worker CO edited pay");
    await toInProgress(id);
    const prevApproved = (await view("admin", id)).approved_version_id;
    const co = (await ok("worker", "mr_propose_change_order", id, {
      p_request_id: id, p_scope_change: "Extra fitting", p_worker_delta_cents: 5000,
      p_materials_delta_cents: 0, p_reason: "Needed extra labor",
    })).result.change_order_id;

    // Office accepts with a different worker amount (+2500 instead of +5000): must send an open offer and hold.
    const dec = await ok("admin", "mr_decide_change_order", id, {
      p_change_order_id: co, p_action: "accept", p_lines: LABOR(22500),
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: "Approved half hour",
    });
    expect(dec.result).toMatchObject({ change_order_id: co, material: false });
    expect(await stage(id)).toMatchObject({ work_stage: "on_hold" });
    expect((await view("admin", id)).approved_version_id).toBe(prevApproved);
    const vw = await expectViews(id, { worker: ["respond_offer", null], admin: [null, "worker"] });
    expect(vw.worker.my_offer).toMatchObject({ status: "open", worker_amount_cents: 22500 });

    // Declining withdraws the change order and keeps previous approved price.
    await ok("worker", "mr_worker_respond", id, {
      p_offer_id: vw.worker.my_offer.offer_id, p_action: "decline", p_counter_cents: null, p_reason: "Too low",
    });
    expect((await view("admin", id)).approved_version_id).toBe(prevApproved);
    await ok("admin", "mr_resume", id, { p_request_id: id });
    expect(await stage(id)).toMatchObject({ work_stage: "in_progress" });
  });

  test("[W2] chained in-band change orders cannot walk past the landlord-approved price anchor", async () => {
    const id = await newRequest("Chained CO anchor");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    // $1,000 landlord price (80000 * 1.25 = 100000) -> 10% / $100 materiality threshold is $100 (10000 cents).
    const o = await offer(id, world.staff.worker.id, 80000, 2500);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: await approvalId(id), p_decision: "approve", p_note: null, p_target_cents: null });
    await schedule(id);
    await ok("worker", "mr_start_work", id, { p_request_id: id });

    // Step 1: +$80 materials (100000 -> 110000, +10000 = exactly 10% / $100) -> non-material, auto-approves.
    const co1 = (await ok("admin", "mr_propose_change_order", id, {
      p_request_id: id, p_scope_change: "Step 1 parts", p_worker_delta_cents: 0,
      p_materials_delta_cents: 8000, p_reason: "Part 1",
    })).result.change_order_id;
    const dec1 = await ok("admin", "mr_decide_change_order", id, {
      p_change_order_id: co1, p_action: "accept",
      p_lines: [...LABOR(80000), { kind: "materials", description: "Part 1", amount_cents: 8000 }],
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    expect(dec1.result).toMatchObject({ material: false });
    expect(await stage(id)).toMatchObject({ work_stage: "in_progress" });

    // Step 2: another +$80 materials (110000 -> 120000): cumulative +20000 over $1,000 landlord anchor -> MATERIAL!
    const co2 = (await ok("admin", "mr_propose_change_order", id, {
      p_request_id: id, p_scope_change: "Step 2 parts", p_worker_delta_cents: 0,
      p_materials_delta_cents: 8000, p_reason: "Part 2",
    })).result.change_order_id;
    const dec2 = await ok("admin", "mr_decide_change_order", id, {
      p_change_order_id: co2, p_action: "accept",
      p_lines: [...LABOR(80000), { kind: "materials", description: "Part 1+2", amount_cents: 16000 }],
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    expect(dec2.result).toMatchObject({ material: true });
    expect(await stage(id)).toMatchObject({ work_stage: "on_hold" });
    const v = await expectViews(id, { landlord: ["approve_price", null], admin: [null, "landlord"] });
    expect(v.landlord.my_approval).toMatchObject({ landlord_price_cents: 120000, previous_approved_cents: 100000 });
  });

  test("[W2] materiality treats crossing the emergency cap ($500) and changing an emergency baseline as material", async () => {
    // 1. Non-emergency job approved at $450 (<= $500 cap): +$70 -> $520 crosses $500 cap, so material despite < $100 delta.
    const capId = await newRequest("Crossing emergency cap");
    await ok("admin", "mr_triage", capId, { p_request_id: capId, p_priority: "Normal", p_category: null });
    const o = await offer(capId, world.staff.worker.id, 37500, 2000); // 37500 * 1.2 = 45000 ($450)
    await ok("worker", "mr_worker_respond", capId, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    await ok("landlord", "mr_landlord_decide", capId, { p_approval_id: await approvalId(capId), p_decision: "approve", p_note: null, p_target_cents: null });
    await schedule(capId);
    await ok("worker", "mr_start_work", capId, { p_request_id: capId });
    const coCap = (await ok("admin", "mr_propose_change_order", capId, {
      p_request_id: capId, p_scope_change: "Extra fitting", p_worker_delta_cents: 0,
      p_materials_delta_cents: 5833, p_reason: "Crosses $500",
    })).result.change_order_id;
    const decCap = await ok("admin", "mr_decide_change_order", capId, {
      p_change_order_id: coCap, p_action: "accept",
      p_lines: [...LABOR(37500), { kind: "materials", description: "Valve", amount_cents: 5834 }], // 43334 * 1.2 = 52001 > 50000
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    expect(decCap.result).toMatchObject({ material: true });
    expect(await stage(capId)).toMatchObject({ work_stage: "on_hold" });

    // 2. Ratified emergency baseline ($345): even a small +$15 change order (staying under $500) is material.
    const emId = await newRequest("Emergency baseline CO");
    await ok("admin", "mr_declare_emergency", emId, {
      p_request_id: emId, p_reason: "Leak", p_staff_id: world.staff.worker.id, p_lines: LABOR(30000), p_until: null,
    });
    await ok("landlord", "mr_ratify_emergency", emId, { p_approval_id: await approvalId(emId), p_decision: "ratify", p_note: null });
    await schedule(emId);
    await ok("worker", "mr_start_work", emId, { p_request_id: emId });
    const coEm = (await ok("admin", "mr_propose_change_order", emId, {
      p_request_id: emId, p_scope_change: "Small clamp", p_worker_delta_cents: 0,
      p_materials_delta_cents: 1000, p_reason: "Clamp",
    })).result.change_order_id;
    const decEm = await ok("admin", "mr_decide_change_order", emId, {
      p_change_order_id: coEm, p_action: "accept",
      p_lines: [...LABOR(30000), { kind: "materials", description: "Clamp", amount_cents: 1000 }],
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    expect(decEm.result).toMatchObject({ material: true });
    await expectViews(emId, { landlord: ["approve_price", null], admin: [null, "landlord"] });
  });

  test("[W2] mr_verify_and_close blocks while emergency ratification is open or a final approval was rejected", async () => {
    // 1. Open emergency_pending_ratification blocks close with NEEDS_APPROVAL.
    const emId = await newRequest("Close blocked by emergency ratification");
    await ok("admin", "mr_declare_emergency", emId, {
      p_request_id: emId, p_reason: "Burst pipe", p_staff_id: world.staff.worker.id, p_lines: LABOR(30000), p_until: null,
    });
    await schedule(emId);
    await ok("worker", "mr_start_work", emId, { p_request_id: emId });
    await complete(emId);
    expect((await refused("admin", "mr_verify_and_close", emId, { p_request_id: emId, p_note: null })).hint).toBe("NEEDS_APPROVAL");
    // Once ratified, close succeeds.
    await ok("landlord", "mr_ratify_emergency", emId, { p_approval_id: await approvalId(emId), p_decision: "ratify", p_note: null });
    await ok("admin", "mr_verify_and_close", emId, { p_request_id: emId, p_note: null });
    expect(await stage(emId)).toMatchObject({ work_stage: "closed" });

    // 2. Expired final cost approval leaves the final version proposed and blocks close with NEEDS_APPROVAL.
    const finId = await newRequest("Close blocked by expired final");
    await toInProgress(finId);
    await complete(finId, [...LABOR(20000), { kind: "materials", description: "Major part", amount_cents: 20000 }]);
    const finAppr = await approvalId(finId);
    await sql(`update public."LandlordApprovals" set status = 'expired' where id = $1`, [finAppr]);
    expect((await refused("admin", "mr_verify_and_close", finId, { p_request_id: finId, p_note: null })).hint).toBe("NEEDS_APPROVAL");
  });

  test("[W2] warranty reopen clears unratified emergency ratification and fields, and approves the $0 warranty version", async () => {
    const id = await newRequest("Reopen clears emergency");
    await ok("admin", "mr_declare_emergency", id, {
      p_request_id: id, p_reason: "Pipe burst", p_staff_id: world.staff.worker.id, p_lines: LABOR(30000), p_until: null,
    });
    const emAppr = await approvalId(id);
    await schedule(id);
    await ok("worker", "mr_start_work", id, { p_request_id: id });
    await complete(id);

    // Reopen while emergency ratification is still open.
    await ok("admin", "mr_reopen", id, { p_request_id: id, p_reason: "Still leaking" });
    expect(await stage(id)).toMatchObject({ work_stage: "authorized" });
    const [appr] = await sql<{ status: string }>(`select status from public."LandlordApprovals" where id = $1`, [emAppr]);
    expect(appr.status).toBe("withdrawn");
    const [wf] = await sql<{
      emergency_version_id: number | null;
      emergency_until: string | null;
      emergency_reason: string | null;
      emergency_declared_by: string | null;
      approved_price_version_id: number | null;
      landlord_approved_version_id: number | null;
    }>(
      `select emergency_version_id, emergency_until, emergency_reason, emergency_declared_by,
              approved_price_version_id, landlord_approved_version_id
         from public."MaintenanceRequestWorkflow" where request_id = $1`,
      [id],
    );
    expect(wf.emergency_version_id).toBeNull();
    expect(wf.emergency_until).toBeNull();
    expect(wf.emergency_reason).toBeNull();
    expect(wf.emergency_declared_by).toBeNull();
    expect(wf.approved_price_version_id).not.toBeNull();
    expect(wf.landlord_approved_version_id).toBe(wf.approved_price_version_id);

    const admin = await view("admin", id);
    expect(admin.versions[0]).toMatchObject({ kind: "warranty", status: "approved", landlord_price_cents: 0 });
    expect(admin.is_emergency).toBe(false);

    // Return visit can complete and close cleanly with no leftover emergency blocker.
    await schedule(id);
    await ok("worker", "mr_start_work", id, { p_request_id: id });
    await complete(id);
    await ok("admin", "mr_verify_and_close", id, { p_request_id: id, p_note: null });
    expect(await stage(id)).toMatchObject({ work_stage: "closed" });
  });

  test("[W2] mr_provide_info refreshes offer and approval expires_at TTL when office answers a question", async () => {
    const id = await newRequest("Info reply refreshes TTL");
    const o = await offer(id, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "ask", p_counter_cents: null, p_reason: "Is parking available?" });
    // Push expires_at into the past while waiting for office reply.
    await sql(`update public."MaintenanceJobOffers" set expires_at = now() - interval '1 hour' where id = $1`, [o.offer_id]);
    await ok("admin", "mr_provide_info", id, { p_request_id: id, p_answer: "Yes, use the rear lot." });
    const [offerRow] = await sql<{ status: string; future: boolean }>(
      `select status, (expires_at > now() + interval '1 hour') as future from public."MaintenanceJobOffers" where id = $1`,
      [o.offer_id],
    );
    expect(offerRow).toEqual({ status: "open", future: true });

    // Worker accepts; landlord asks a question; expires_at passes; office replies -> approval expires_at refreshed.
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    const aId = await approvalId(id);
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: aId, p_decision: "ask", p_note: "Which pipe?", p_target_cents: null });
    await sql(`update public."LandlordApprovals" set expires_at = now() - interval '1 hour' where id = $1`, [aId]);
    await ok("admin", "mr_provide_info", id, { p_request_id: id, p_answer: "Kitchen sink trap." });
    const [apprRow] = await sql<{ status: string; future: boolean }>(
      `select status, (expires_at > now() + interval '1 hour') as future from public."LandlordApprovals" where id = $1`,
      [aId],
    );
    expect(apprRow).toEqual({ status: "pending", future: true });
    // Landlord can now approve without hitting expiry.
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: aId, p_decision: "approve", p_note: null, p_target_cents: null });
    expect(await stage(id)).toMatchObject({ work_stage: "authorized" });
  });

  test("[W2] property ownership transfer supersedes pending approvals and emergency ratifications", async () => {
    const id = await newRequest("Property transfer approval");
    const o = await offer(id, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    const aId = await approvalId(id);

    const emId = await newRequest("Property transfer emergency");
    await ok("admin", "mr_declare_emergency", emId, {
      p_request_id: emId, p_reason: "Gas shutoff", p_staff_id: world.staff.worker.id, p_lines: LABOR(20000), p_until: null,
    });
    const emAppr = await approvalId(emId);

    try {
      await sql(`update public."Properties" set landlord_id = $2 where id = $1`, [world.property.id, world.otherLandlord.id]);

      // Old landlord no longer sees the pending approvals in their list.
      const oldPending = (await rpc("landlord", "list_my_pending_approvals")).data as Array<any>;
      expect(oldPending.some((x) => x.approval_id === aId || x.approval_id === emAppr)).toBe(false);

      // Admin queue surfaces review_landlord_response for the stale approval.
      expect((await view("admin", id)).my_action).toBe("review_landlord_response");

      // New owner and verbal approval fail with SUPERSEDED on the pre-transfer rows; the old owner gets P0002.
      // Review r2 minor 2: the former owner can no longer see the request, so P0002 (not SUPERSEDED).
      expect((await act("landlord", "mr_landlord_decide", id, { p_approval_id: aId, p_decision: "approve", p_note: null, p_target_cents: null })).error?.code).toBe("P0002");
      expect((await refused("landlord2", "mr_landlord_decide", id, { p_approval_id: aId, p_decision: "approve", p_note: null, p_target_cents: null })).hint).toBe("SUPERSEDED");
      expect((await refused("admin", "mr_record_verbal_approval", id, { p_approval_id: aId, p_note: "Phone OK" })).hint).toBe("SUPERSEDED");
      expect((await act("landlord", "mr_ratify_emergency", emId, { p_approval_id: emAppr, p_decision: "ratify", p_note: null })).error?.code).toBe("P0002");
      expect((await refused("landlord2", "mr_ratify_emergency", emId, { p_approval_id: emAppr, p_decision: "ratify", p_note: null })).hint).toBe("SUPERSEDED");
    } finally {
      await sql(`update public."Properties" set landlord_id = $2 where id = $1`, [world.property.id, world.landlord.id]);
    }
  });

  test("[W2] admin_workflow_queue paginates cleanly and flips expired rows live without requiring a write", async () => {
    const r1 = await newRequest("Queue pagination 1");
    const r2 = await newRequest("Queue pagination 2");
    const page1 = (await rpc("admin", "admin_workflow_queue", { p_filter: "needs_office", p_limit: 1, p_offset: 0 })).data as Array<any>;
    const page2 = (await rpc("admin", "admin_workflow_queue", { p_filter: "needs_office", p_limit: 1, p_offset: 1 })).data as Array<any>;
    expect(page1).toHaveLength(1);
    expect(page2).toHaveLength(1);
    expect(page1[0].request_id).not.toBe(page2[0].request_id);
    expect([r1, r2]).toContain(page1[0].request_id);
    expect((await rpc("admin", "admin_workflow_queue", { p_filter: "needs_office", p_limit: 0, p_offset: 0 })).error?.code).toBe("22023");
    expect((await rpc("admin", "admin_workflow_queue", { p_filter: "needs_office", p_limit: 10, p_offset: -1 })).error?.code).toBe("22023");

    // Simulate time passing past expires_at without running any RPC or trigger after the initial offer:
    // set offer expires_at & admin_action_expires_at in replica mode while leaving admin_my_action NULL / waiting_on 'worker'.
    const liveExp = await newRequest("Queue live expiry fallback");
    const o = await offer(liveExp, world.staff.worker.id);
    await sql(
      `with r as (select set_config('session_replication_role', 'replica', true))
       update public."MaintenanceJobOffers" set expires_at = now() - interval '1 minute'
       where id = $1 and (select count(*) from r) = 1`,
      [o.offer_id],
    );
    await sql(
      `update public."MaintenanceRequestWorkflow" set admin_action_expires_at = now() - interval '1 minute' where request_id = $1`,
      [liveExp],
    );
    const needsOffice = (await rpc("admin", "admin_workflow_queue", { p_filter: "needs_office", p_limit: 500, p_offset: 0 })).data as Array<any>;
    const waitingWorker = (await rpc("admin", "admin_workflow_queue", { p_filter: "waiting_worker", p_limit: 500, p_offset: 0 })).data as Array<any>;
    expect(needsOffice.find((q) => q.request_id === liveExp)).toMatchObject({ my_action: "price_and_offer" });
    expect(waitingWorker.some((q) => q.request_id === liveExp)).toBe(false);
  });

  test("[W2] v2_has_money_text blocks dollars, usd, and amounts with cents on tenant-visible strings while allowing benign text", async () => {
    const id = await newRequest("Money text variants");
    for (const bad of ["Cost is 500 dollars", "About one dollar", "USD 40 for parts", "40 usd", "Needs 50 cents washer", "cents 25"]) {
      const err = await refused("admin", "mr_request_info", id, { p_request_id: id, p_from: "tenant", p_question: bad });
      expect([err.code, err.hint], bad).toEqual(["22023", "p_question"]);
    }
    // Benign text with "percent", "centered", "recent" is allowed.
    await ok("admin", "mr_request_info", id, {
      p_request_id: id, p_from: "tenant", p_question: "Is the recent patch holding 100 percent and centered over the valve?",
    });
    await ok("tenant", "mr_provide_info", id, { p_request_id: id, p_answer: "Yes, holding fine." });

    // Also applies to mr_mark_work_complete notes (tenant-visible).
    await toInProgress(id);
    const badNote = await refused("worker", "mr_mark_work_complete", id, {
      p_request_id: id, p_notes: "Replaced valve for 50 dollars.", p_final_lines: null,
    });
    expect([badNote.code, badNote.hint]).toEqual(["22023", "p_notes"]);
  });
});
