/**
 * W2: independent review, round 2 (PR #122). One test (or a few) per finding,
 * each failing on the code before 20261203120000..120200:
 *
 *   C1  price ratchet: materiality against the owner's last approval; the
 *       make-safe cap on an emergency baseline
 *   M1  office change orders wait for the worker; the worker's earnings follow
 *       every approved change (my_comp_cents)
 *   M2  verify-and-close: a material final needs an approved approval; no close
 *       while an emergency ratification is pending
 *   M3  an expired open offer grants no preview
 *   minors 1-10 (see each test)
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import { clientFor, pngFile, resetWorld, signInApp, signOutApp, sql, sqlAs, type World } from "../support/harness";

type Persona = "admin" | "worker" | "worker2" | "worker3" | "tenant" | "landlord" | "landlord2";
type RpcError = { code: string; hint: string | null; message: string };
type RpcResult = { data: any; error: RpcError | null };

let world: World;
const clients = {} as Record<Persona, SupabaseClient>;

async function setSwitch(on: boolean): Promise<void> {
  await sql(
    `insert into public."Settings" (key, value) values ('maintenance_workflow_v2_enabled', $1)
     on conflict (key) do update set value = excluded.value`,
    [on ? "true" : "false"],
  );
}
const rpc = async (p: Persona, fn: string, args: Record<string, unknown> = {}): Promise<RpcResult> =>
  (await clients[p].rpc(fn, args)) as RpcResult;
const rowVersion = async (id: number) =>
  Number((await sql<{ v: number }>(`select row_version as v from public."MaintenanceRequests" where id = $1`, [id]))[0].v);
async function act(p: Persona, fn: string, id: number, args: Record<string, unknown>): Promise<RpcResult> {
  return rpc(p, fn, { ...args, p_expected_version: await rowVersion(id), p_idempotency_key: randomUUID() });
}
async function ok(p: Persona, fn: string, id: number, args: Record<string, unknown>): Promise<any> {
  const res = await act(p, fn, id, args);
  expect(res.error, `${p} ${fn}: ${res.error?.message} (${res.error?.code}/${res.error?.hint})`).toBeNull();
  return res.data;
}
async function refused(p: Persona, fn: string, id: number, args: Record<string, unknown>): Promise<RpcError> {
  const res = await act(p, fn, id, args);
  expect(res.error, `${p} ${fn} should be refused`).not.toBeNull();
  return res.error as RpcError;
}
async function view(p: Persona, id: number): Promise<any> {
  const res = await rpc(p, "get_request_workflow", { p_request_id: id });
  expect(res.error, `${p} view: ${res.error?.message}`).toBeNull();
  return res.data;
}
async function newRequest(title: string): Promise<number> {
  const [row] = await sql<{ id: string }>(
    `insert into public."MaintenanceRequests"
       (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
     values ($1, $2, $3, $4, 'Details.', 'Plumbing', true) returning id`,
    [world.units.a.id, world.property.id, world.tenants.tenant.id, title],
  );
  return Number(row.id);
}
const LABOR = (cents: number) => [{ kind: "labor", description: "Labor", amount_cents: cents }];
const lastApproval = async (id: number) =>
  Number((await sql<{ id: string }>(`select id from public."LandlordApprovals" where request_id = $1 order by id desc limit 1`, [id]))[0].id);
const approvalRow = async (id: number) =>
  (await sql<any>(`select id::int, status, landlord_id::int, landlord_price_cents::int as price, expires_at
                     from public."LandlordApprovals" where id = $1`, [id]))[0];
/** Offer rows keep expires_at (W1 guard): bypass the triggers to age one. */
const ageOffer = (offerId: number, interval: string) =>
  sql(
    `with r as (select set_config('session_replication_role', 'replica', true))
     update public."MaintenanceJobOffers" set expires_at = now() + $2::interval
     where id = $1 and (select count(*) from r) = 1`,
    [offerId, interval],
  );

async function offer(id: number, staff: number, cents = 20000, bps = 2000): Promise<{ version_id: number; offer_id: number }> {
  return (
    await ok("admin", "mr_create_offer", id, {
      p_request_id: id, p_staff_id: staff, p_lines: LABOR(cents), p_markup_bps: bps, p_markup_flat_cents: null,
      p_landlord_override_cents: null, p_note: null, p_scope_worker: "Fix it", p_scope_landlord: "Repair", p_expires_at: null,
    })
  ).result;
}
const accept = (id: number, offerId: number, p: Persona = "worker") =>
  ok(p, "mr_worker_respond", id, { p_offer_id: offerId, p_action: "accept", p_counter_cents: null, p_reason: null });
const approve = async (id: number, p: Persona = "landlord") =>
  ok(p, "mr_landlord_decide", id, { p_approval_id: await lastApproval(id), p_decision: "approve", p_note: null, p_target_cents: null });

/** 20000 comp at 20% → owner approves 24000. */
async function toAuthorized(id: number): Promise<void> {
  await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
  await accept(id, (await offer(id, world.staff.worker.id)).offer_id);
  await approve(id);
}
async function scheduleAndStart(id: number): Promise<void> {
  const s = new Date(Date.now() + 86400000);
  await ok("admin", "mr_schedule_visit", id, {
    p_request_id: id, p_window_start: s.toISOString(), p_window_end: new Date(s.getTime() + 3600000).toISOString(),
  });
  await ok("worker", "mr_start_work", id, { p_request_id: id });
}
async function workerCo(id: number, delta = 1000): Promise<number> {
  return (await ok("worker", "mr_propose_change_order", id, {
    p_request_id: id, p_scope_change: "More work", p_worker_delta_cents: delta, p_materials_delta_cents: 0, p_reason: null,
  })).result.change_order_id;
}
async function adminCo(id: number, delta: number): Promise<number> {
  return (await ok("admin", "mr_propose_change_order", id, {
    p_request_id: id, p_scope_change: "Office change", p_worker_delta_cents: delta, p_materials_delta_cents: 0, p_reason: null,
  })).result.change_order_id;
}
/** Accept a change order; when it changes the worker's comp, the worker accepts the new offer too (unless told not to). */
async function decide(
  id: number, co: number, lines: unknown, opts: { workerAccepts?: boolean } = {},
): Promise<{ material: boolean; version_id: number }> {
  const result = (await ok("admin", "mr_decide_change_order", id, {
    p_change_order_id: co, p_action: "accept", p_lines: lines, p_markup_bps: null, p_markup_flat_cents: null,
    p_override_cents: null, p_reason: null,
  })).result;
  if (opts.workerAccepts !== false) {
    const w = await view("worker", id);
    if (w.my_action === "respond_offer") await accept(id, w.my_offer.offer_id);
  }
  return result;
}
async function photo(id: number): Promise<void> {
  await signInApp("worker");
  await data.uploadMaintenancePhoto(id, pngFile("done.png"));
  await signOutApp();
}
const complete = (id: number, finalLines: unknown = null) =>
  act("worker", "mr_mark_work_complete", id, { p_request_id: id, p_notes: "Replaced the trap.", p_final_lines: finalLines });
const close = (id: number) => act("admin", "mr_verify_and_close", id, { p_request_id: id, p_note: null });
async function emergency(id: number, cents = 40000): Promise<void> {
  await ok("admin", "mr_declare_emergency", id, {
    p_request_id: id, p_reason: "Flooding", p_staff_id: world.staff.worker.id, p_lines: LABOR(cents), p_until: null,
  });
}
const ratify = async (id: number) =>
  ok("landlord", "mr_ratify_emergency", id, { p_approval_id: await lastApproval(id), p_decision: "ratify", p_note: null });

beforeAll(async () => {
  world = await resetWorld({ trades: true });
  for (const p of ["admin", "worker", "worker2", "worker3", "tenant", "landlord", "landlord2"] as Persona[]) clients[p] = await clientFor(p);
});
beforeEach(async () => {
  await setSwitch(true);
});
afterAll(async () => {
  await setSwitch(false);
});

// ── C1 ─────────────────────────────────────────────────────────────
describe("[W2 r2] C1: materiality is measured against the owner's last approval", () => {
  test("three small change orders: the one that crosses the threshold over the owner's 240.00 is material", async () => {
    const id = await newRequest("Ratchet");
    await toAuthorized(id);
    await scheduleAndStart(id);
    // 24000 → 28800 (+4800) → 33600 (+9600 over the owner) → 38400 (+14400 over the owner)
    expect((await decide(id, await workerCo(id), LABOR(24000))).material).toBe(false);
    expect((await decide(id, await workerCo(id), LABOR(28000))).material).toBe(false);
    expect((await view("landlord", id)).approved_price_cents).toBe(33600);
    const third = await decide(id, await workerCo(id), LABOR(32000));
    expect(third.material).toBe(true);
    const ap = await approvalRow(await lastApproval(id));
    expect([ap.status, ap.price]).toEqual(["pending", 38400]);
    const lv = await view("landlord", id);
    expect(lv.my_action).toBe("approve_price");
    expect(lv.my_approval.previous_approved_cents).toBe(24000);
    await approve(id);
    // The owner approved 38400: the next small step is measured from there.
    expect((await decide(id, await workerCo(id), LABOR(36000))).material).toBe(false);
  });

  test("a verbal approval counts as the owner's approval", async () => {
    const id = await newRequest("Ratchet verbal");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    await accept(id, (await offer(id, world.staff.worker.id)).offer_id);
    await ok("admin", "mr_record_verbal_approval", id, { p_approval_id: await lastApproval(id), p_note: "Phoned 10:05" });
    await scheduleAndStart(id);
    expect((await decide(id, await workerCo(id), LABOR(28000))).material).toBe(false); // +9600
    expect((await decide(id, await workerCo(id), LABOR(29000))).material).toBe(true); // +10800 over 24000
  });

  test("on a ratified emergency anchor any change order is material (round 3 rule), even one under the cap", async () => {
    const id = await newRequest("Emergency cap via CO");
    await emergency(id); // 40000 at the default rule → 46000
    await ratify(id);
    await scheduleAndStart(id);
    const small = await decide(id, await workerCo(id), LABOR(42000)); // 48300 ≤ 50000
    expect(small.material).toBe(true);
    expect((await approvalRow(await lastApproval(id))).status).toBe("pending");
  });

  test("crossing the make-safe cap from an ordinary owner approval is material even inside the threshold", async () => {
    const id = await newRequest("Cap crossing");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    await accept(id, (await offer(id, world.staff.worker.id, 40000)).offer_id); // 48000 ≤ cap
    await approve(id);
    await scheduleAndStart(id);
    const r = await decide(id, await workerCo(id), LABOR(42000)); // 50400: +2400 only, but over 50000
    expect(r.material).toBe(true);
  });

  test("a final cost above the cap after an emergency needs the owner; at close it is refused until approved", async () => {
    const id = await newRequest("Emergency final over cap");
    await emergency(id);
    await ratify(id);
    await scheduleAndStart(id);
    await photo(id);
    expect((await complete(id, LABOR(44000))).error).toBeNull(); // 50600 > cap, +4600 only
    const ap = await approvalRow(await lastApproval(id));
    expect([ap.status, ap.price]).toEqual(["pending", 50600]);
    expect((await close(id)).error?.hint).toBe("NEEDS_APPROVAL");
    await approve(id);
    expect((await close(id)).error).toBeNull();
  });
});

// ── M1 ─────────────────────────────────────────────────────────────
describe("[W2 r2] M1: worker consent on office change orders, and the earnings shown", () => {
  test("an office cut waits for the worker; accepting applies it and You'll earn follows", async () => {
    const id = await newRequest("Office CO accept");
    await toAuthorized(id);
    await scheduleAndStart(id);
    expect((await view("worker", id)).my_comp_cents).toBe(20000);
    const r = await decide(id, await adminCo(id, -5000), LABOR(15000), { workerAccepts: false });
    expect(r.material).toBe(false);
    const w = await view("worker", id);
    expect([w.my_action, w.my_offer.status, w.my_offer.worker_amount_cents, w.my_comp_cents]).toEqual(["respond_offer", "open", 15000, 20000]);
    expect((await view("admin", id)).versions.find((v: any) => v.id === r.version_id).status).toBe("proposed");
    await accept(id, w.my_offer.offer_id);
    const after = await view("worker", id);
    expect([after.work_stage, after.my_comp_cents, after.authorized]).toEqual(["in_progress", 15000, true]);
  });

  test("declining keeps the earlier price and comp", async () => {
    const id = await newRequest("Office CO decline");
    await toAuthorized(id);
    await scheduleAndStart(id);
    const r = await decide(id, await adminCo(id, -5000), LABOR(15000), { workerAccepts: false });
    const w = await view("worker", id);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: w.my_offer.offer_id, p_action: "decline", p_counter_cents: null, p_reason: "No" });
    const av = await view("admin", id);
    expect(av.versions.find((v: any) => v.id === r.version_id).status).toBe("rejected");
    expect(av.versions.find((v: any) => v.id === av.approved_version_id).worker_comp_cents).toBe(20000);
    expect((await view("worker", id)).my_comp_cents).toBe(20000);
  });

  test("a worker-proposed change order that is approved updates the earnings shown", async () => {
    const id = await newRequest("Worker CO comp");
    await toAuthorized(id);
    await scheduleAndStart(id);
    await decide(id, await workerCo(id, 5000), LABOR(25000)); // 30000: +6000, not material
    const w = await view("worker", id);
    expect([w.my_offer.worker_amount_cents, w.my_comp_cents, w.work_stage]).toEqual([25000, 25000, "in_progress"]);
  });

  test("a change that keeps the worker's comp (materials only) is applied without a worker step", async () => {
    const id = await newRequest("Materials-only CO");
    await toAuthorized(id);
    await scheduleAndStart(id);
    const r = await decide(id, await workerCo(id, 0), [...LABOR(20000), { kind: "materials", description: "Valve", amount_cents: 3000 }], { workerAccepts: false });
    const av = await view("admin", id);
    expect([av.approved_version_id, av.work_stage]).toEqual([r.version_id, "in_progress"]);
    expect((await view("worker", id)).my_action).toBe("complete_work");
  });
});

// ── M2 ─────────────────────────────────────────────────────────────
describe("[W2 r2] M2: verify-and-close", () => {
  test("a material final whose approval expired (or was withdrawn) is not closed", async () => {
    const id = await newRequest("Final approval expired");
    await toAuthorized(id);
    await scheduleAndStart(id);
    await photo(id);
    expect((await complete(id, LABOR(60000))).error).toBeNull();
    const ap = await lastApproval(id);
    await sql(`update public."LandlordApprovals" set expires_at = now() - interval '1 minute' where id = $1`, [ap]);
    expect((await close(id)).error?.hint).toBe("NEEDS_APPROVAL");
    expect((await view("admin", id)).my_action).toBe("review_landlord_response");
    await sql(`update public."LandlordApprovals" set status = 'expired' where id = $1`, [ap]);
    expect((await close(id)).error?.hint).toBe("NEEDS_APPROVAL");
    expect((await view("admin", id)).work_stage).toBe("work_completed");
  });

  test("no close while the emergency ratification is pending", async () => {
    const id = await newRequest("Close before ratify");
    await emergency(id);
    await scheduleAndStart(id);
    await photo(id);
    expect((await complete(id)).error).toBeNull();
    expect((await close(id)).error?.hint).toBe("NEEDS_APPROVAL");
    await ratify(id);
    expect((await close(id)).error).toBeNull();
  });
});

// ── M3 / minor 8 ───────────────────────────────────────────────────
describe("[W2 r2] M3: an expired offer grants no preview; minor 8: office links follow live offers", () => {
  test("expired open offer: no row, no address, no view, no office link", async () => {
    const id = await newRequest("Expired preview");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    const o = await offer(id, world.staff.worker2.id);
    const link = () =>
      clients.worker2.from("OfficeMessages").insert({
        thread_user_id: world.users.worker2.id, author_user_id: world.users.worker2.id, author_role: "maintenance",
        body: "About this job", maintenance_request_id: id,
      });
    expect((await sqlAs<{ n: number }>("worker2", `select count(*)::int n from public."MaintenanceRequests" where id = $1`, [id]))[0].n).toBe(1);
    await ageOffer(o.offer_id, "-1 minute");
    expect((await sqlAs<{ n: number }>("worker2", `select count(*)::int n from public."MaintenanceRequests" where id = $1`, [id]))[0].n).toBe(0);
    expect((await sqlAs<{ n: number }>("worker2",
      `select count(*)::int n from public.list_available_job_locations() where maintenance_request_id = $1`, [id]))[0].n).toBe(0);
    expect((await rpc("worker2", "get_request_workflow", { p_request_id: id })).error?.code).toBe("P0002");
    expect((await link()).error).not.toBeNull();
    // A live offer links; once withdrawn it does not.
    await ageOffer(o.offer_id, "1 hour");
    expect((await link()).error).toBeNull();
    await ok("admin", "mr_withdraw_offer", id, { p_request_id: id, p_reason: null });
    expect((await link()).error).not.toBeNull();
  });
});

// ── Minor 1 ────────────────────────────────────────────────────────
describe("[W2 r2] minor 1: a stale question does not hide the worker's offer", () => {
  test("open offer while the tenant's answer is pending: the worker responds, the tenant can still answer", async () => {
    const id = await newRequest("Stale question");
    await ok("admin", "mr_request_info", id, { p_request_id: id, p_from: "tenant", p_question: "Is the water off?" });
    await offer(id, world.staff.worker.id);
    expect((await view("worker", id)).my_action).toBe("respond_offer");
    expect((await view("tenant", id)).my_action).toBe("answer_info");
    expect((await view("admin", id)).waiting_on).toBe("worker");
    await ok("tenant", "mr_provide_info", id, { p_request_id: id, p_answer: "Yes" });
    expect((await view("tenant", id)).my_action).toBeNull();
  });
});

// ── Minor 2 ────────────────────────────────────────────────────────
describe("[W2 r2] minor 2: the property is sold while an approval is pending", () => {
  const sell = (to: number) => sql(`update public."Properties" set landlord_id = $1 where id = $2`, [to, world.property.id]);

  test("the former owner loses it (P0002); the new owner does not inherit it; the office re-requests it", async () => {
    const id = await newRequest("Sold mid-approval");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    await accept(id, (await offer(id, world.staff.worker.id)).offer_id);
    const ap = await lastApproval(id);
    await sell(world.otherLandlord.id);
    try {
      const old = (await rpc("landlord", "list_my_pending_approvals")).data as any[];
      expect(old.some((x) => x.approval_id === ap)).toBe(false);
      expect((await rpc("landlord", "get_request_workflow", { p_request_id: id })).error?.code).toBe("P0002");
      expect((await act("landlord", "mr_landlord_decide", id, { p_approval_id: ap, p_decision: "approve", p_note: null, p_target_cents: null })).error?.code).toBe("P0002");
      const nv = await view("landlord2", id);
      expect([nv.my_approval, nv.my_action, nv.waiting_on]).toEqual([null, null, "office"]);
      expect((await rpc("landlord2", "list_my_pending_approvals")).data).toEqual([]);
      const av = await view("admin", id);
      expect(av.my_action).toBe("review_landlord_response");
      // Re-request from the new owner at the same price.
      const env = await ok("admin", "mr_admin_reprice", id, {
        p_request_id: id, p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: "New owner",
      });
      const fresh = await approvalRow(env.result.approval_id);
      expect([fresh.landlord_id, fresh.price, fresh.status]).toEqual([world.otherLandlord.id, 24000, "pending"]);
      expect((await approvalRow(ap)).status).toBe("superseded");
      expect((await view("landlord2", id)).my_action).toBe("approve_price");
      await approve(id, "landlord2");
      expect((await view("admin", id)).work_stage).toBe("authorized");
    } finally {
      await sell(world.landlord.id);
    }
  });

  test("a former owner cannot ratify an emergency (P0002)", async () => {
    const id = await newRequest("Sold mid-emergency");
    await emergency(id);
    const ap = await lastApproval(id);
    await sell(world.otherLandlord.id);
    try {
      expect((await act("landlord", "mr_ratify_emergency", id, { p_approval_id: ap, p_decision: "ratify", p_note: null })).error?.code).toBe("P0002");
      expect((await view("landlord2", id)).my_action).toBeNull();
    } finally {
      await sell(world.landlord.id);
    }
  });
});

// ── Minor 3 ────────────────────────────────────────────────────────
describe("[W2 r2] minor 3: the emergency version waits for its ratification", () => {
  test("a final cost written before ratification: ratify approves the emergency and sends a material final to the owner", async () => {
    const id = await newRequest("Final before ratify");
    await emergency(id); // 46000
    await scheduleAndStart(id);
    await photo(id);
    expect((await complete(id, LABOR(48000))).error).toBeNull(); // 55200 > cap
    const before = await view("admin", id);
    expect(before.versions.find((v: any) => v.id === before.emergency.version_id).status).toBe("proposed");
    expect(before.approvals.filter((a: any) => a.status === "pending")).toEqual([]);
    await ratify(id);
    const after = await view("admin", id);
    const final = after.versions.find((v: any) => v.kind === "final");
    expect(after.versions.find((v: any) => v.id === after.emergency.version_id).status).toBe("approved");
    expect(after.approved_version_id).toBe(after.emergency.version_id);
    expect(after.current_version_id).toBe(final.id);
    expect(after.approvals[0]).toMatchObject({ status: "pending", price_version_id: final.id, landlord_price_cents: 55200 });
    await approve(id);
    expect((await close(id)).error).toBeNull();
    const closed = await view("admin", id);
    expect(closed.versions.find((v: any) => v.id === closed.approved_version_id).kind).toBe("final");
  });

  test("a small final before ratification also goes to the owner after ratifying (emergency anchor), then closes", async () => {
    const id = await newRequest("Small final before ratify");
    await emergency(id);
    await scheduleAndStart(id);
    await photo(id);
    expect((await complete(id, LABOR(41000))).error).toBeNull(); // 47150 ≤ cap
    expect((await close(id)).error?.hint).toBe("NEEDS_APPROVAL"); // ratification pending
    await ratify(id);
    expect((await view("admin", id)).approvals[0]).toMatchObject({ status: "pending", landlord_price_cents: 47150 });
    expect((await close(id)).error?.hint).toBe("NEEDS_APPROVAL");
    await approve(id);
    expect((await close(id)).error).toBeNull();
  });
});

// ── Minor 4 ────────────────────────────────────────────────────────
describe("[W2 r2] minor 4: an answered question re-opens with a fresh expiry", () => {
  test("offer: the worker's question is answered and the offer re-opens with a fresh TTL", async () => {
    const id = await newRequest("Offer question TTL");
    const o = await offer(id, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "ask", p_counter_cents: null, p_reason: "Which tap?" });
    await ageOffer(o.offer_id, "-1 minute");
    await ok("admin", "mr_provide_info", id, { p_request_id: id, p_answer: "The kitchen one" });
    const w = await view("worker", id);
    expect(w.my_offer.offer_id).toBe(o.offer_id);
    expect([w.my_offer.status, w.my_action]).toEqual(["open", "respond_offer"]);
    expect(Date.parse(w.my_offer.expires_at) - Date.now()).toBeGreaterThan(20 * 3600 * 1000);
    expect(w.my_offer.events.map((e: any) => e.kind)).toEqual(["offer", "info_request", "info_reply"]);
    await accept(id, w.my_offer.offer_id);
  });

  test("approval: the owner's question is answered and the approval gets a fresh TTL", async () => {
    const id = await newRequest("Approval question TTL");
    await accept(id, (await offer(id, world.staff.worker.id)).offer_id);
    const ap = await lastApproval(id);
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: ap, p_decision: "ask", p_note: "Which floor?", p_target_cents: null });
    await sql(`update public."LandlordApprovals" set expires_at = now() - interval '1 minute' where id = $1`, [ap]);
    await ok("admin", "mr_provide_info", id, { p_request_id: id, p_answer: "Ground floor" });
    const row = await approvalRow(ap);
    expect(row.status).toBe("pending");
    expect(Date.parse(row.expires_at) - Date.now()).toBeGreaterThan(40 * 3600 * 1000);
    await approve(id);
  });
});

// ── Minor 5 ────────────────────────────────────────────────────────
describe("[W2 r2] minor 5: mr_admin_reprice absorbs on the landlord side", () => {
  test("after a reconsideration: same worker comp, new landlord price, no new offer; the owner approves", async () => {
    const id = await newRequest("Absorb");
    const o = await offer(id, world.staff.worker.id);
    await accept(id, o.offer_id);
    const ap = await lastApproval(id);
    // Not yet: the owner has not answered.
    expect((await refused("admin", "mr_admin_reprice", id, {
      p_request_id: id, p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: 22000, p_reason: null,
    })).hint).toBe("INVALID_TRANSITION");
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: ap, p_decision: "reconsider", p_note: "Too high", p_target_cents: 22000 });
    for (const p of ["worker", "landlord", "tenant"] as Persona[]) {
      expect((await act(p, "mr_admin_reprice", id, {
        p_request_id: id, p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: 22000, p_reason: null,
      })).error?.code, p).toBe("42501");
    }
    const env = await ok("admin", "mr_admin_reprice", id, {
      p_request_id: id, p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: 22000, p_reason: "Absorb",
    });
    const av = await view("admin", id);
    const v = av.versions.find((x: any) => x.id === env.result.version_id);
    expect([v.kind, v.worker_comp_cents, v.landlord_price_cents]).toEqual(["reconsideration", 20000, 22000]);
    expect(av.offers.filter((x: any) => ["open", "countered", "info_requested"].includes(x.status))).toEqual([]);
    expect(av.offers[0]).toMatchObject({ status: "accepted", price_version_id: v.id, worker_amount_cents: 20000, staff_id: world.staff.worker.id });
    expect((await approvalRow(ap)).status).toBe("superseded");
    expect((await view("worker", id)).my_action).toBeNull();
    const lv = await view("landlord", id);
    expect([lv.my_action, lv.my_approval.landlord_price_cents]).toEqual(["approve_price", 22000]);
    await approve(id);
    const done = await view("admin", id);
    expect([done.work_stage, done.approved_version_id]).toEqual(["authorized", v.id]);
  });

  test("after a rejection, with a new markup; refused while the worker's counter is open", async () => {
    const id = await newRequest("Absorb after reject");
    const o = await offer(id, world.staff.worker.id);
    await accept(id, o.offer_id);
    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: await lastApproval(id), p_decision: "reject", p_note: "No", p_target_cents: null });
    expect((await view("admin", id)).my_action).toBe("review_landlord_response");
    const env = await ok("admin", "mr_admin_reprice", id, {
      p_request_id: id, p_markup_bps: 1000, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    expect((await approvalRow(env.result.approval_id)).price).toBe(22000);
    expect((await refused("admin", "mr_admin_reprice", id, {
      p_request_id: id, p_markup_bps: 1000, p_markup_flat_cents: 500, p_override_cents: null, p_reason: null,
    })).code).toBe("22023");

    const other = await newRequest("Absorb with a counter");
    const o2 = await offer(other, world.staff.worker.id);
    await ok("worker", "mr_worker_respond", other, { p_offer_id: o2.offer_id, p_action: "counter", p_counter_cents: 23000, p_reason: "Rust" });
    expect((await refused("admin", "mr_admin_reprice", other, {
      p_request_id: other, p_markup_bps: 1000, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    })).hint).toBe("INVALID_TRANSITION");
  });
});

// ── Minor 6 ────────────────────────────────────────────────────────
describe("[W2 r2] minor 6: only active staff with an approved login are offered work", () => {
  test("an inactive staff member is refused (22023 p_staff_id)", async () => {
    const id = await newRequest("Inactive worker");
    await sql(`update public."Staff" set active = false where id = $1`, [world.staff.worker3.id]);
    try {
      const err = await refused("admin", "mr_create_offer", id, {
        p_request_id: id, p_staff_id: world.staff.worker3.id, p_lines: LABOR(10000), p_markup_bps: null, p_markup_flat_cents: null,
        p_landlord_override_cents: null, p_note: null, p_scope_worker: null, p_scope_landlord: null, p_expires_at: null,
      });
      expect([err.code, err.hint]).toEqual(["22023", "p_staff_id"]);
    } finally {
      await sql(`update public."Staff" set active = true where id = $1`, [world.staff.worker3.id]);
    }
    await offer(id, world.staff.worker3.id);
  });
});

// ── Minor 7 ────────────────────────────────────────────────────────
describe("[W2 r2] minor 7: change-order offers do not stay open", () => {
  test("an expired office change-order offer is closed when the office resolves the hold", async () => {
    const id = await newRequest("Expired CO offer");
    await toAuthorized(id);
    await scheduleAndStart(id);
    await decide(id, await adminCo(id, 3000), LABOR(23000), { workerAccepts: false });
    const offerId = (await view("worker", id)).my_offer.offer_id;
    await ageOffer(offerId, "-1 minute");
    await ok("admin", "mr_resume", id, { p_request_id: id });
    const mine = ((await rpc("worker", "list_my_offers")).data as any[]).find((x) => x.offer_id === offerId);
    expect(mine.status).toBe("expired");
    expect((await sql<{ status: string }>(`select status from public."MaintenanceJobOffers" where id = $1`, [offerId]))[0].status).toBe("expired");
  });

  test("no closed or cancelled v2 request keeps a live offer, and no live offer sits on a replaced change-order price", async () => {
    const live = await sql<{ id: number }>(
      `select o.id::int from public."MaintenanceJobOffers" o
         join public."MaintenanceRequests" r on r.id = o.request_id
         join public."MaintenancePriceVersions" v on v.id = o.price_version_id
        where o.status in ('open', 'countered', 'info_requested')
          and (r.work_stage in ('closed', 'cancelled') or (v.kind = 'change_order' and v.status <> 'proposed'))`,
    );
    expect(live).toEqual([]);
  });
});

// ── Minor 10 ───────────────────────────────────────────────────────
describe("[W2 r2] minor 10: money in tenant-visible text", () => {
  test("currency words, codes and two decimals are caught; ordinary numbers are not", async () => {
    const money = ["USD 45", "45 USD", "45 dollars", "1 dollar", "45 bucks", "45.00", "Parts 1,200.50", "$45", "45$", "€45", "£ 12"];
    const innocent = ["unit 4B", "2 visits", "Apt 12, floor 3", "Back at 10.30 am", "Fixed 3 taps", "version 2", "Call 555-0100"];
    const check = async (t: string) =>
      (await sql<{ m: boolean }>(`select private.v2_has_money_text($1) as m`, [t]))[0].m;
    for (const t of money) expect(await check(t), t).toBe(true);
    for (const t of innocent) expect(await check(t), t).toBe(false);
    const id = await newRequest("Money in a question");
    const err = await refused("admin", "mr_request_info", id, { p_request_id: id, p_from: "tenant", p_question: "Is USD 45 ok?" });
    expect([err.code, err.hint]).toEqual(["22023", "p_question"]);
  });
});

// ── PR #122 review threads (comments 4762944569, 4762944737) ────────
describe("[W2 r2] PR #122 must-fix threads on change orders", () => {
  test("4762944569: an admin-proposed change order holds the job, reaches the office queue, and blocks completion", async () => {
    const id = await newRequest("Thread 4762944569");
    await toAuthorized(id);
    await scheduleAndStart(id);
    await photo(id);
    await adminCo(id, 0);
    const av = await view("admin", id);
    expect([av.work_stage, av.hold_kind, av.my_action]).toEqual(["on_hold", "change_order", "review_change_order"]);
    const queue = (await rpc("admin", "admin_workflow_queue", { p_filter: "needs_office" })).data as any[];
    expect(queue.find((q) => q.request_id === id)).toMatchObject({ my_action: "review_change_order" });
    expect((await complete(id)).error?.hint).toBe("INVALID_TRANSITION");
    expect((await act("worker", "mr_resume", id, { p_request_id: id })).error?.hint).toBe("INVALID_TRANSITION");
  });

  test("4762944737: an admin change order that changes worker pay is not approved until the worker accepts", async () => {
    const id = await newRequest("Thread 4762944737");
    await toAuthorized(id);
    await scheduleAndStart(id);
    const r = await decide(id, await adminCo(id, 4000), LABOR(24000), { workerAccepts: false }); // +4800, non-material
    const av = await view("admin", id);
    expect(av.versions.find((v: any) => v.id === r.version_id).status).toBe("proposed");
    expect(av.versions.find((v: any) => v.id === av.approved_version_id).worker_comp_cents).toBe(20000);
    expect(av.approvals.filter((a: any) => a.price_version_id === r.version_id)).toEqual([]);
    expect([av.work_stage, av.waiting_on]).toEqual(["on_hold", "worker"]);
    const w = await view("worker", id);
    expect([w.my_action, w.my_offer.status, w.my_offer.worker_amount_cents]).toEqual(["respond_offer", "open", 24000]);
    expect((await act("worker", "mr_resume", id, { p_request_id: id })).error?.hint).toBe("INVALID_TRANSITION");
    await accept(id, w.my_offer.offer_id);
    const after = await view("admin", id);
    expect([after.approved_version_id, after.work_stage]).toEqual([r.version_id, "in_progress"]);
  });
});

describe("[W2 r2] PR #122 thread 4763293177: a worker-proposed change order cannot change the pay without the worker", () => {
  test("the office types a different comp than the worker asked for: an offer, no approval until the worker accepts; decline keeps the old price", async () => {
    const id = await newRequest("Thread 4763293177");
    await toAuthorized(id);
    await scheduleAndStart(id);
    const r = await decide(id, await workerCo(id, 5000), LABOR(22000), { workerAccepts: false }); // asked +5000, office gives +2000
    const av = await view("admin", id);
    expect(av.versions.find((v: any) => v.id === r.version_id).status).toBe("proposed");
    expect(av.versions.find((v: any) => v.id === av.approved_version_id).worker_comp_cents).toBe(20000);
    expect([av.work_stage, av.waiting_on]).toEqual(["on_hold", "worker"]);
    const w = await view("worker", id);
    expect([w.my_action, w.my_offer.status, w.my_offer.worker_amount_cents, w.my_comp_cents]).toEqual(["respond_offer", "open", 22000, 20000]);
    expect((await complete(id)).error?.hint).toBe("INVALID_TRANSITION");
    await ok("worker", "mr_worker_respond", id, { p_offer_id: w.my_offer.offer_id, p_action: "decline", p_counter_cents: null, p_reason: "Not enough" });
    const after = await view("admin", id);
    expect(after.versions.find((v: any) => v.id === r.version_id).status).toBe("rejected");
    expect(after.change_orders[0].status).toBe("withdrawn");
    expect((await view("worker", id)).my_comp_cents).toBe(20000);
  });
});

describe("[W2 r2] PR #122 thread 4763294248: a warranty reopen ends a pending emergency ratification", () => {
  test("reopen while the ratification is pending: it is withdrawn, the emergency cleared, and the job can be scheduled", async () => {
    const id = await newRequest("Reopen during ratification");
    await emergency(id);
    const ratification = await lastApproval(id);
    await scheduleAndStart(id);
    await photo(id);
    expect((await complete(id)).error).toBeNull();
    await ok("admin", "mr_reopen", id, { p_request_id: id, p_reason: "Still leaking" });
    expect((await approvalRow(ratification)).status).toBe("withdrawn");
    const av = await view("admin", id);
    expect([av.work_stage, av.emergency, av.is_emergency]).toEqual(["authorized", null, false]);
    const approved = av.versions.find((v: any) => v.id === av.approved_version_id);
    expect([approved.kind, approved.landlord_price_cents]).toEqual(["warranty", 0]);
    expect((await view("landlord", id)).my_action).toBeNull();
    await scheduleAndStart(id);
    expect((await view("admin", id)).work_stage).toBe("in_progress");
  });

  test("reopen after a normal close keeps the approved price; the warranty version stays proposed", async () => {
    const id = await newRequest("Reopen after close");
    await toAuthorized(id);
    await scheduleAndStart(id);
    await photo(id);
    expect((await complete(id)).error).toBeNull();
    expect((await close(id)).error).toBeNull();
    const before = (await view("admin", id)).approved_version_id;
    await ok("admin", "mr_reopen", id, { p_request_id: id, p_reason: "Dripping again" });
    const av = await view("admin", id);
    expect(av.approved_version_id).toBe(before);
    expect(av.versions.find((v: any) => v.kind === "warranty").status).toBe("proposed");
  });
});
