/**
 * W3 / WS-6 notifications (docs/plans/maintenance-workflow-v2-wave3-contract.md §2, §4;
 * plan §6, §12):
 *
 *   20261204200000_w3_notify_tables        NotificationRecipients / Deliveries / Preferences, mark-read RPCs, Realtime
 *   20261204200100_w3_notify_text          private.notification_text (per-audience copy)
 *   20261204200200_w3_notify_fanout        private.fanout_workflow_event (plan §12 matrix)
 *   20261204200300_w3_notify_hooks         v2_finish hook, tenant RPC events, request submitted
 *   20261204200500_w3_notify_dispatch_rpcs the dark dispatcher's claim / finish RPCs
 *
 * The recipient matrix for every event kind, per-audience text with no forbidden money,
 * dedupe, RLS on own rows, mark-read only through the RPCs, and the outbox.
 * Sweeps are in w3-notify-sweeps.test.ts.
 */
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { anonClient, serviceClient, sql, sqlAs } from "../support/harness";
import {
  amountsIn,
  approvalId,
  complete,
  expectRecipients,
  kit,
  LABOR,
  money,
  newRequest,
  notesFor,
  offer,
  ok,
  rpc,
  rowVersion,
  schedule,
  setEmailSwitch,
  setSwitch,
  setupKit,
  submittedNotes,
  TENANT_FORBIDDEN,
  toAuthorized,
  toInProgress,
} from "./w3-notify-kit";

beforeAll(async () => {
  await setupKit();
});

beforeEach(async () => {
  await setSwitch(true);
  // These tests exercise the email outbox, so email is switched on (it is off by default:
  // see "[W3] email outbox while dark" in w3-review-fixes.test.ts).
  await setEmailSwitch(true);
});

afterAll(async () => {
  await setSwitch(false);
  await setEmailSwitch(false);
});

const W = () => kit.world.staff;

// ── Schema ─────────────────────────────────────────────────────────
describe("[R6] notification tables", () => {
  test("RLS is forced, anon has nothing, and only NotificationRecipients is published to Realtime", async () => {
    const rows = await sql<{ relname: string; force: boolean; published: boolean }>(
      `select c.relname, c.relforcerowsecurity as force,
              exists (select 1 from pg_publication_tables p
                       where p.pubname = 'supabase_realtime' and p.schemaname = 'public' and p.tablename = c.relname) as published
         from pg_class c join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = 'public' and c.relname in ('NotificationRecipients', 'NotificationDeliveries', 'NotificationPreferences')
        order by c.relname`,
    );
    expect(rows).toEqual([
      { relname: "NotificationDeliveries", force: true, published: false },
      { relname: "NotificationPreferences", force: true, published: false },
      { relname: "NotificationRecipients", force: true, published: true },
    ]);
    const anon = anonClient();
    for (const t of ["NotificationRecipients", "NotificationDeliveries", "NotificationPreferences"]) {
      const res = await anon.from(t).select("*");
      expect(res.error !== null || (res.data ?? []).length === 0, t).toBe(true);
    }
    const mark = await anon.rpc("notification_mark_all_read", {});
    expect(mark.error).not.toBeNull();
  });
});

// ── The matrix ─────────────────────────────────────────────────────
describe("[R6] recipient matrix (plan §12)", () => {
  test("request submitted: admins (gets_request_alerts) always; the owner only for High / Urgent", async () => {
    const normal = await newRequest("Dripping bath tap");
    expect((await submittedNotes(normal)).map((r) => [r.persona, r.kind])).toEqual([["admin", "request_submitted"]]);

    const urgent = await newRequest("Burst pipe in the hall", { priority: "Urgent" });
    const rows = await submittedNotes(urgent);
    expect(rows.map((r) => [r.persona, r.audience, r.kind])).toEqual([
      ["admin", "admin", "request_submitted"],
      ["landlord", "landlord", "request_submitted"],
    ]);
    expect(rows[0].title).toBe("New emergency request");
    expect(rows[0].href).toBe(`/maintenance/${urgent}`);

    // An admin who turned request alerts off is not told about new requests.
    await sql(`update public."Staff" set gets_request_alerts = false where lower(email) = 'admin@test.local'`);
    try {
      const quiet = await newRequest("Loose cabinet hinge");
      expect(await submittedNotes(quiet)).toEqual([]);
    } finally {
      await sql(`update public."Staff" set gets_request_alerts = true where lower(email) = 'admin@test.local'`);
    }

    // A v1 request (switch off) gets nothing from the new feed.
    await setSwitch(false);
    const legacy = await newRequest("Legacy request");
    expect(await submittedNotes(legacy)).toEqual([]);
  });

  test("happy path: offer, counter, accept counter, approve, schedule, start, complete, close", async () => {
    const id = await newRequest("Kitchen sink leak");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    await expectRecipients(id, "triaged", {});

    const o = await offer(id, W().worker.id, 20000, 2000);
    let rows = await expectRecipients(id, "offer_created", { worker: "offer_new" });
    expect(rows[0].body).toContain(money(20000));
    expect(rows[0].audience).toBe("worker");

    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "counter", p_counter_cents: 25000, p_reason: "Parts cost more" });
    rows = await expectRecipients(id, "offer_counter", { admin: "offer_response" });
    expect(rows[0].body).toContain(money(25000));

    await ok("admin", "mr_admin_respond", id, {
      p_offer_id: o.offer_id, p_action: "accept_counter", p_comp_cents: null, p_markup_bps: null,
      p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    rows = await expectRecipients(id, "offer_admin_accept_counter", { worker: "counter_accepted", landlord: "approval_requested" });
    const landlordPrice = 30000; // 25000 + 20%
    expect(rows.find((r) => r.persona === "worker")!.body).toContain(money(25000));
    expect(rows.find((r) => r.persona === "landlord")!.body).toContain(money(landlordPrice));

    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: await approvalId(id), p_decision: "approve", p_note: null, p_target_cents: null });
    rows = await expectRecipients(id, "landlord_approve", { admin: "landlord_response", worker: "job_authorized", tenant: "request_moving" });
    expect(rows.find((r) => r.persona === "worker")!.body).toContain(money(25000));
    expect(rows.find((r) => r.persona === "admin")!.body).toContain(money(landlordPrice));

    await schedule(id);
    await expectRecipients(id, "visit_scheduled", { tenant: "visit_scheduled", worker: "visit_scheduled" });

    await ok("worker", "mr_start_work", id, { p_request_id: id });
    await expectRecipients(id, "work_started", { tenant: "work_started", admin: "work_started" });

    await complete(id);
    await expectRecipients(id, "work_completed", { admin: "work_completed", tenant: "work_completed", landlord: "work_completed" });

    await ok("admin", "mr_verify_and_close", id, { p_request_id: id, p_note: null });
    await expectRecipients(id, "closed", { tenant: "request_closed", landlord: "request_closed", worker: "request_closed" });

    // Tenant's fix check reaches the office.
    const { error } = await kit.clients.tenant.rpc("confirm_maintenance_request_fixed", { p_request_id: id, p_fixed: true, p_note: null });
    expect(error).toBeNull();
    await expectRecipients(id, "tenant_confirmed_fixed", { admin: "tenant_fix_response" });
  });

  test("questions: the party asked hears it; the office hears the answer", async () => {
    const id = await newRequest("Shower drain slow");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    await ok("admin", "mr_request_info", id, { p_request_id: id, p_from: "tenant", p_question: "Can you send a photo?" });
    await expectRecipients(id, "info_requested", { tenant: "info_requested" });
    await ok("tenant", "mr_provide_info", id, { p_request_id: id, p_answer: "Sent one" });
    await expectRecipients(id, "info_provided", { admin: "info_provided" });

    await ok("admin", "mr_request_info", id, { p_request_id: id, p_from: "landlord", p_question: "Where is the shutoff?" });
    await expectRecipients(id, "info_requested", { landlord: "info_requested" });
    await ok("landlord", "mr_provide_info", id, { p_request_id: id, p_answer: "Basement" });
    await expectRecipients(id, "info_provided", { admin: "info_provided" });

    const o = await offer(id, W().worker.id, 18000);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "ask", p_counter_cents: null, p_reason: "Is there parking?" });
    await expectRecipients(id, "offer_ask", { admin: "offer_response" });
    // The office answering is the office acting: no admin row; the worker reads the answer in their office thread.
    await ok("admin", "mr_provide_info", id, { p_request_id: id, p_answer: "Yes, in the back" });
    await expectRecipients(id, "info_provided", {});
  });

  test("decline, withdraw and a new worker; reject counter", async () => {
    const id = await newRequest("Bedroom outlet dead");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    let o = await offer(id, W().worker.id, 15500);
    await ok("admin", "mr_withdraw_offer", id, { p_request_id: id, p_reason: "Wrong trade" });
    await expectRecipients(id, "offer_withdrawn", { worker: "offer_withdrawn" });

    o = await offer(id, W().worker2.id, 16000);
    await expectRecipients(id, "offer_created", { worker2: "offer_new" });
    await ok("worker2", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "decline", p_counter_cents: null, p_reason: null });
    await expectRecipients(id, "offer_decline", { admin: "offer_response" });

    o = await offer(id, W().worker.id, 15500);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "counter", p_counter_cents: 40000, p_reason: "Too low" });
    await ok("admin", "mr_admin_respond", id, {
      p_offer_id: o.offer_id, p_action: "counter", p_comp_cents: 17000, p_markup_bps: null,
      p_markup_flat_cents: null, p_override_cents: null, p_reason: "Meet in the middle",
    });
    let rows = await expectRecipients(id, "offer_admin_counter", { worker: "offer_new" });
    expect(rows[0].body).toContain(money(17000));
    const live = await sql<{ id: string }>(
      `select id from public."MaintenanceJobOffers" where request_id = $1 and status = 'open'`, [id]);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: Number(live[0].id), p_action: "counter", p_counter_cents: 31000, p_reason: "Still low" });
    await ok("admin", "mr_admin_respond", id, {
      p_offer_id: Number(live[0].id), p_action: "reject_counter", p_comp_cents: null, p_markup_bps: null,
      p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    rows = await expectRecipients(id, "offer_admin_reject_counter", { worker: "counter_declined" });
  });

  test("owner reject / ask / reconsider reach the office; a verbal approval is confirmed to the owner; re-price asks again", async () => {
    const id = await newRequest("Front door sticks");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    const o = await offer(id, W().worker.id, 10000);
    await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    let rows = await expectRecipients(id, "offer_accept", { admin: "offer_response", landlord: "approval_requested" });
    expect(rows.find((r) => r.persona === "landlord")!.body).toContain(money(12000));

    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: await approvalId(id), p_decision: "reconsider", p_note: "Too much", p_target_cents: 11000 });
    rows = await expectRecipients(id, "landlord_reconsider", { admin: "landlord_response" });
    expect(rows[0].title).toMatch(/^Priority:/);
    expect(rows[0].body).toContain(money(11000));

    await ok("admin", "mr_admin_reprice", id, {
      p_request_id: id, p_markup_bps: 1000, p_markup_flat_cents: null, p_override_cents: null, p_reason: "Lower markup",
    });
    rows = await expectRecipients(id, "landlord_repriced", { landlord: "approval_requested" });
    expect(rows[0].body).toContain(money(11000));

    await ok("landlord", "mr_landlord_decide", id, { p_approval_id: await approvalId(id), p_decision: "ask", p_note: "Which parts?", p_target_cents: null });
    await expectRecipients(id, "landlord_ask", { admin: "landlord_response" });
    await ok("admin", "mr_provide_info", id, { p_request_id: id, p_answer: "Hinges and a strike plate" });

    await ok("admin", "mr_record_verbal_approval", id, { p_approval_id: await approvalId(id), p_note: "Approved by phone" });
    rows = await expectRecipients(id, "landlord_approve", { landlord: "approval_recorded", worker: "job_authorized", tenant: "request_moving" });
    expect(rows.find((r) => r.persona === "landlord")!.body).toContain(money(11000));

    const other = await newRequest("Window latch broken");
    await ok("admin", "mr_triage", other, { p_request_id: other, p_priority: "Normal", p_category: null });
    const o2 = await offer(other, W().worker.id, 9000);
    await ok("worker", "mr_worker_respond", other, { p_offer_id: o2.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    await ok("landlord", "mr_landlord_decide", other, { p_approval_id: await approvalId(other), p_decision: "reject", p_note: "No", p_target_cents: null });
    await expectRecipients(other, "landlord_reject", { admin: "landlord_response" });
  });

  test("reassign: the old worker loses the job and the tenant hears of a new technician", async () => {
    const id = await newRequest("Heater rattles");
    await toAuthorized(id, 21000);
    await ok("admin", "mr_reassign", id, { p_request_id: id, p_reason: "Worker is sick" });
    await expectRecipients(id, "reassigned", { worker: "job_withdrawn", tenant: "technician_changed" });
  });

  test("hold and resume: the office hears the worker; the worker hears the office", async () => {
    const id = await newRequest("Toilet runs");
    await toInProgress(id, 13000);
    await ok("worker", "mr_hold", id, { p_request_id: id, p_hold_kind: "parts", p_note: "Waiting on a flapper", p_follow_up: null });
    await expectRecipients(id, "work_held", { admin: "work_on_hold" });
    await ok("admin", "mr_resume", id, { p_request_id: id });
    await expectRecipients(id, "work_resumed", { worker: "work_resumed" });
  });

  test("emergency: owner (cap price), worker (own comp) and tenant; ratify and dispute reach the office", async () => {
    const id = await newRequest("Gas smell");
    await ok("admin", "mr_declare_emergency", id, {
      p_request_id: id, p_reason: "Make safe", p_staff_id: W().worker.id, p_lines: LABOR(29000), p_until: null,
    });
    const rows = await expectRecipients(id, "emergency_declared", { landlord: "emergency_declared", worker: "emergency_job", tenant: "request_moving" });
    expect(rows.find((r) => r.persona === "landlord")!.body).toContain(money(33350));
    expect(rows.find((r) => r.persona === "worker")!.body).toContain(money(29000));
    await ok("landlord", "mr_ratify_emergency", id, { p_approval_id: await approvalId(id), p_decision: "ratify", p_note: null });
    await expectRecipients(id, "emergency_ratify", { admin: "emergency_response" });

    const d = await newRequest("Water heater leaking");
    await ok("admin", "mr_declare_emergency", d, {
      p_request_id: d, p_reason: "Make safe", p_staff_id: W().worker.id, p_lines: LABOR(20000), p_until: null,
    });
    await ok("landlord", "mr_ratify_emergency", d, { p_approval_id: await approvalId(d), p_decision: "dispute", p_note: "Not urgent" });
    const disputed = await expectRecipients(d, "emergency_dispute", { admin: "emergency_response" });
    expect(disputed[0].title).toMatch(/^Priority:/);
  });

  test("change orders: proposal to the office; non-material approval to worker and owner; material to the owner; reject to the worker", async () => {
    const propose = (id: number) =>
      ok("worker", "mr_propose_change_order", id, {
        p_request_id: id, p_scope_change: "The drain line is cracked too", p_worker_delta_cents: 0,
        p_materials_delta_cents: 500, p_reason: "Found during work",
      });

    const small = await newRequest("Kitchen drain small change");
    await toInProgress(small, 20000);
    let co = (await propose(small)).result.change_order_id;
    await expectRecipients(small, "change_order_proposed", { admin: "change_order_proposed" });
    await ok("admin", "mr_decide_change_order", small, {
      p_change_order_id: co, p_action: "accept",
      p_lines: [...LABOR(20000), { kind: "materials", description: "Gasket", amount_cents: 500 }],
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    let rows = await expectRecipients(small, "change_order_accept", { worker: "job_authorized", landlord: "change_order_decided" });
    expect(rows.find((r) => r.persona === "worker")!.body).toContain(money(20000));
    expect(rows.find((r) => r.persona === "landlord")!.body).toContain(money(24600)); // (20000 + 500) * 1.2

    const big = await newRequest("Kitchen drain big change");
    await toInProgress(big, 20000);
    co = (await propose(big)).result.change_order_id;
    await ok("admin", "mr_decide_change_order", big, {
      p_change_order_id: co, p_action: "accept",
      p_lines: [...LABOR(20000), { kind: "materials", description: "New stack", amount_cents: 30000 }],
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    rows = await expectRecipients(big, "change_order_accept", { landlord: "approval_requested", worker: "change_order_decided" });
    expect(rows.find((r) => r.persona === "landlord")!.body).toContain(money(60000));
    await ok("landlord", "mr_landlord_decide", big, { p_approval_id: await approvalId(big), p_decision: "approve", p_note: null, p_target_cents: null });
    await expectRecipients(big, "landlord_approve", { admin: "landlord_response", worker: "job_authorized" });

    const paid = await newRequest("Kitchen drain pay change");
    await toInProgress(paid, 20000);
    co = (await ok("admin", "mr_propose_change_order", paid, {
      p_request_id: paid, p_scope_change: "Extra trim", p_worker_delta_cents: 500, p_materials_delta_cents: 0, p_reason: "More work",
    })).result.change_order_id;
    await expectRecipients(paid, "change_order_proposed", { worker: "change_order_proposed" });
    await ok("admin", "mr_decide_change_order", paid, {
      p_change_order_id: co, p_action: "accept", p_lines: LABOR(20500),
      p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: null,
    });
    rows = await expectRecipients(paid, "change_order_accept", { worker: "offer_new" });
    expect(rows[0].body).toContain(money(20500));
    expect(rows[0].title).toBe("Change to your job");

    const no = await newRequest("Kitchen drain rejected change");
    await toInProgress(no, 20000);
    co = (await propose(no)).result.change_order_id;
    await ok("admin", "mr_decide_change_order", no, {
      p_change_order_id: co, p_action: "reject", p_lines: null, p_markup_bps: null, p_markup_flat_cents: null, p_override_cents: null, p_reason: "No",
    });
    await expectRecipients(no, "change_order_reject", { worker: "change_order_decided" });
  });

  test("cancel, reopen and the tenant's \"not fixed\"", async () => {
    const a = await newRequest("Cancelled by the office");
    await toAuthorized(a, 12500);
    await ok("admin", "mr_cancel", a, { p_request_id: a, p_cancel_code: "duplicate", p_note: null, p_fee_cents: null });
    await expectRecipients(a, "cancelled", { tenant: "request_cancelled", landlord: "request_cancelled", worker: "request_cancelled" });

    const b = await newRequest("Withdrawn by the tenant");
    await ok("tenant", "mr_cancel", b, { p_request_id: b, p_cancel_code: "tenant_withdrew", p_note: "Fixed it myself", p_fee_cents: null });
    const rows = await expectRecipients(b, "cancelled", { landlord: "request_cancelled", admin: "request_cancelled" });
    expect(rows.find((r) => r.persona === "admin")!.body).toMatch(/withdrew/);

    const c = await newRequest("Reopened by the tenant");
    await toInProgress(c, 14000);
    await complete(c);
    const { error } = await kit.clients.tenant.rpc("reopen_maintenance_request_not_fixed", { p_request_id: c, p_note: "Dripping again" });
    expect(error).toBeNull();
    const reopened = await expectRecipients(c, "reopened", { admin: "request_reopened", landlord: "request_reopened", worker: "request_reopened" });
    expect(reopened.find((r) => r.persona === "admin")!.body).toMatch(/not fixed/);

    const d = await newRequest("Reopened by the office");
    await toInProgress(d, 14500);
    await complete(d);
    await ok("admin", "mr_verify_and_close", d, { p_request_id: d, p_note: null });
    await ok("admin", "mr_reopen", d, { p_request_id: d, p_reason: "Warranty call" });
    await expectRecipients(d, "reopened", { tenant: "request_reopened", landlord: "request_reopened", worker: "request_reopened" });
  });

  test("finance events (WS-5 hook) reach only the owner / the worker, with their own amounts", async () => {
    const id = await newRequest("Invoice hook");
    const ins = async (type: string, payload: Record<string, unknown>) => {
      const [e] = await sql<{ id: string }>(
        `insert into public."MaintenanceWorkflowEvents" (request_id, event_type, axis, actor_role, payload)
         values ($1, $2, 'financial', 'admin', $3::jsonb) returning id`,
        [id, type, JSON.stringify(payload)],
      );
      await sql(`select private.fanout_workflow_event($1)`, [Number(e.id)]);
    };
    await ins("invoice_issued", { landlord_id: kit.world.landlord.id, invoice_number: "LGM-2026-0001", total_cents: 24000 });
    let rows = await expectRecipients(id, "invoice_issued", { landlord: "invoice_issued" });
    expect(rows[0].body).toContain(money(24000));
    await ins("payout_recorded", { staff_id: W().worker.id, amount_cents: 20000 });
    rows = await expectRecipients(id, "payout_recorded", { worker: "payout_recorded" });
    expect(rows[0].body).toContain(money(20000));
    // Unknown event types notify nobody.
    await ins("something_new", {});
    await expectRecipients(id, "something_new", {});
  });
});

// ── Money in text (§6) ─────────────────────────────────────────────
describe("[R6] per-audience text has no forbidden money", () => {
  test("tenant text: no $ / price / owner / approval; workers: own comp only; owners: landlord price only", async () => {
    const all = await sql<{ audience: string; title: string; body: string; user_id: string }>(
      `select audience, title, body, user_id from public."NotificationRecipients"`,
    );
    expect(all.length).toBeGreaterThan(50);
    const tenantRows = all.filter((r) => r.audience === "tenant");
    expect(tenantRows.length).toBeGreaterThan(10);
    for (const r of tenantRows) {
      expect(`${r.title} ${r.body}`, "tenant text").not.toMatch(TENANT_FORBIDDEN);
      expect(`${r.title} ${r.body}`, "tenant text").not.toMatch(/cents|\d{3,}/);
    }

    const comps = new Set(
      (await sql<{ c: string }>(
        `select worker_amount_cents::bigint as c from public."MaintenanceJobOffers"
         union select worker_comp_cents from public."MaintenancePriceVersions"
         union select 20000`,
      )).map((r) => Number(r.c)),
    );
    const prices = new Set(
      (await sql<{ c: string }>(
        `select landlord_price_cents::bigint as c from public."LandlordApprovals"
         union select landlord_price_cents from public."MaintenancePriceVersions" where landlord_price_cents is not null
         union select reconsider_target_cents from public."LandlordApprovals" where reconsider_target_cents is not null
         union select 24000`,
      )).map((r) => Number(r.c)),
    );
    // The scenarios use amounts where no landlord price equals any worker comp, so a leak shows.
    const overlap = [...comps].filter((c) => prices.has(c) && c !== 0);
    expect(overlap, "test amounts must keep the two sides apart").toEqual([]);

    const workerRows = all.filter((r) => r.audience === "worker");
    const landlordRows = all.filter((r) => r.audience === "landlord");
    expect(workerRows.some((r) => amountsIn(r.body).length > 0)).toBe(true);
    expect(landlordRows.some((r) => amountsIn(r.body).length > 0)).toBe(true);
    for (const r of workerRows) {
      for (const a of amountsIn(`${r.title} ${r.body}`)) {
        expect(prices.has(a), `worker sees a landlord amount: ${r.body}`).toBe(false);
        expect(comps.has(a), `worker amount is a comp: ${r.body}`).toBe(true);
      }
    }
    for (const r of landlordRows) {
      for (const a of amountsIn(`${r.title} ${r.body}`)) {
        expect(comps.has(a), `owner sees a worker amount: ${r.body}`).toBe(false);
        expect(prices.has(a), `owner amount is a landlord price: ${r.body}`).toBe(true);
      }
    }
  });

  test("notification_text never puts an amount in tenant copy, whatever the payload", async () => {
    const kinds = (await sql<{ kind: string }>(`select distinct kind from public."NotificationRecipients"`)).map((r) => r.kind);
    for (const kind of [...kinds, "approval_requested", "invoice_overdue", "payment_recorded", "unknown_kind"]) {
      const [row] = await sql<{ t: { title: string; body: string } }>(
        `select private.notification_text($1, 'tenant', '{"title":"Tap","amount":123456,"action":"approve","approval_kind":"final"}'::jsonb) as t`,
        [kind],
      );
      expect(`${row.t.title} ${row.t.body}`, kind).not.toMatch(TENANT_FORBIDDEN);
      expect(row.t.body, kind).not.toMatch(/1,234|123456/);
    }
  });
});

// ── Dedupe, replay, never the actor ────────────────────────────────
describe("[R6] dedupe", () => {
  test("fanning out an event twice, or replaying the RPC, writes no second row", async () => {
    const id = await newRequest("Dedupe tap");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    const key = randomUUID();
    const version = await rowVersion(id);
    const args = {
      p_request_id: id, p_staff_id: W().worker.id, p_lines: LABOR(19000), p_markup_bps: 2000, p_markup_flat_cents: null,
      p_landlord_override_cents: null, p_note: null, p_scope_worker: "x", p_scope_landlord: "y", p_expires_at: null,
      p_expected_version: version, p_idempotency_key: key,
    };
    expect((await rpc("admin", "mr_create_offer", args)).error).toBeNull();
    expect((await rpc("admin", "mr_create_offer", args)).error).toBeNull(); // replay
    const [event] = await sql<{ id: string; n: number }>(
      `select max(id)::bigint as id, count(*)::int as n from public."MaintenanceWorkflowEvents" where request_id = $1 and event_type = 'offer_created'`, [id]);
    expect(event.n).toBe(1);
    const count = async () =>
      Number((await sql<{ n: number }>(`select count(*)::int as n from public."NotificationRecipients" where event_id = $1`, [Number(event.id)]))[0].n);
    expect(await count()).toBe(1);
    const [again] = await sql<{ n: number }>(`select private.fanout_workflow_event($1) as n`, [Number(event.id)]);
    expect(Number(again.n)).toBe(0);
    expect(await count()).toBe(1);
    const deliveries = await sql<{ n: number }>(
      `select count(*)::int as n from public."NotificationDeliveries" d join public."NotificationRecipients" r on r.id = d.recipient_id where r.event_id = $1`,
      [Number(event.id)]);
    expect(deliveries[0].n).toBe(1);
  });

  test("the actor is never notified, and a suspended admin is not either", async () => {
    const rows = await sql<{ n: number }>(
      `select count(*)::int as n from public."NotificationRecipients" r
         join public."MaintenanceWorkflowEvents" e on e.id = r.event_id
        where r.user_id = e.actor_user_id`);
    expect(rows[0].n).toBe(0);
    const admin2 = await sql<{ n: number }>(
      `select count(*)::int as n from public."NotificationRecipients" where user_id = $1`, [kit.world.users.admin2.id]);
    expect(admin2[0].n).toBe(0);
  });
});

// ── RLS and mark-read ──────────────────────────────────────────────
describe("[R6] own rows only; read_at is the only thing a user changes", () => {
  test("each user reads only their own rows (REST and SQL)", async () => {
    for (const p of ["tenant", "worker", "landlord", "admin", "tenant2", "worker2"] as const) {
      const { data, error } = await kit.clients[p].from("NotificationRecipients").select("user_id");
      expect(error).toBeNull();
      expect((data ?? []).every((r: { user_id: string }) => r.user_id === kit.world.users[p].id), p).toBe(true);
    }
    const leaked = await sqlAs("tenant", `select count(*)::int as n from public."NotificationRecipients" where user_id <> auth.uid()`);
    expect(leaked[0].n).toBe(0);
    const deliveries = await kit.clients.tenant.from("NotificationDeliveries").select("id");
    expect((deliveries.data ?? []).length).toBe(0);
    const adminDeliveries = await kit.clients.admin.from("NotificationDeliveries").select("id");
    expect((adminDeliveries.data ?? []).length).toBeGreaterThan(0);
  });

  test("a user cannot mark another user's rows, insert, or rewrite text; the RPCs mark own rows", async () => {
    const [mine] = await sql<{ id: string }>(
      `select id from public."NotificationRecipients" where user_id = $1 and read_at is null order by id limit 1`, [kit.world.users.tenant.id]);
    const [theirs] = await sql<{ id: string }>(
      `select id from public."NotificationRecipients" where user_id = $1 and read_at is null order by id limit 1`, [kit.world.users.worker.id]);
    const theirsId = Number(theirs.id);

    const cross = await rpc("tenant", "notification_mark_read", { p_ids: [theirsId] });
    expect(cross.error).toBeNull();
    expect(cross.data).toBe(0);
    expect((await sql<{ read_at: string | null }>(`select read_at from public."NotificationRecipients" where id = $1`, [theirsId]))[0].read_at).toBeNull();

    const direct = await kit.clients.tenant.from("NotificationRecipients").update({ read_at: new Date().toISOString() }).eq("id", Number(mine.id)).select();
    expect(direct.error !== null || (direct.data ?? []).length === 0).toBe(true);
    const insert = await kit.clients.tenant.from("NotificationRecipients").insert({
      user_id: kit.world.users.tenant.id, audience: "tenant", kind: "fake", title: "x", body: "y", dedupe_key: "fake",
    });
    expect(insert.error).not.toBeNull();
    const del = await kit.clients.tenant.from("NotificationRecipients").delete().eq("id", Number(mine.id)).select();
    expect(del.error !== null || (del.data ?? []).length === 0).toBe(true);

    const res = await rpc("tenant", "notification_mark_read", { p_ids: [Number(mine.id), theirsId] });
    expect(res.data).toBe(1);
    // Even the superuser can only move read_at forward.
    await expect(sql(`update public."NotificationRecipients" set body = 'changed' where id = $1`, [Number(mine.id)])).rejects.toThrow();
    await expect(sql(`update public."NotificationRecipients" set read_at = null where id = $1`, [Number(mine.id)])).rejects.toThrow();

    const all = await rpc("tenant", "notification_mark_all_read", {});
    expect(all.error).toBeNull();
    const unread = await sql<{ n: number }>(
      `select count(*)::int as n from public."NotificationRecipients" where user_id = $1 and read_at is null`, [kit.world.users.tenant.id]);
    expect(unread[0].n).toBe(0);
    const workerUnread = await sql<{ n: number }>(
      `select count(*)::int as n from public."NotificationRecipients" where user_id = $1 and read_at is null`, [kit.world.users.worker.id]);
    expect(workerUnread[0].n).toBeGreaterThan(0);
  });

  test("preferences: own rows only; email off means no delivery row (the bell still gets it)", async () => {
    const other = await kit.clients.tenant.from("NotificationPreferences").insert({ user_id: kit.world.users.worker.id, kind: "offer_new", email: false });
    expect(other.error).not.toBeNull();
    const mine = await kit.clients.worker.from("NotificationPreferences").insert({ user_id: kit.world.users.worker.id, kind: "offer_new", email: false });
    expect(mine.error).toBeNull();
    const seen = await kit.clients.tenant.from("NotificationPreferences").select("*");
    expect(seen.data ?? []).toEqual([]);

    const id = await newRequest("Preference tap");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    await offer(id, W().worker.id, 19500);
    const rows = await notesFor(id, "offer_created");
    expect(rows.map((r) => r.persona)).toEqual(["worker"]);
    const d = await sql<{ n: number }>(`select count(*)::int as n from public."NotificationDeliveries" where recipient_id = $1`, [rows[0].id]);
    expect(d[0].n).toBe(0);
  });
});

// ── Dispatcher (SQL side) ──────────────────────────────────────────
describe("[R6] email outbox: claim and finish (dark dispatcher)", () => {
  test("only service_role may claim; a claim leases rows; finish records the outcome once", async () => {
    expect((await rpc("admin", "notification_claim_deliveries", { p_limit: 5 })).error).not.toBeNull();
    expect((await anonClient().rpc("notification_claim_deliveries", { p_limit: 5 })).error).not.toBeNull();

    const svc = serviceClient();
    const first = await svc.rpc("notification_claim_deliveries", { p_limit: 3, p_lease_seconds: 300 });
    expect(first.error).toBeNull();
    const claimed = first.data as Array<{ delivery_id: number; to_email: string; title: string; body: string; attempts: number; idempotency_key: string }>;
    expect(claimed).toHaveLength(3);
    expect(claimed.every((c) => c.to_email.endsWith("@test.local") && c.attempts === 1 && c.idempotency_key.startsWith("email:"))).toBe(true);

    // Leased: a second claim does not see them.
    const second = await svc.rpc("notification_claim_deliveries", { p_limit: 100, p_lease_seconds: 300 });
    const again = (second.data as Array<{ delivery_id: number }>).map((c) => c.delivery_id);
    for (const c of claimed) expect(again).not.toContain(c.delivery_id);

    // No RESEND_API_KEY: the dispatcher marks them skipped.
    for (const c of claimed) {
      const fin = await svc.rpc("notification_finish_delivery", { p_id: c.delivery_id, p_outcome: "skipped", p_provider_message_id: null, p_error: "email_disabled" });
      expect(fin.data).toBe("skipped");
    }
    const late = await svc.rpc("notification_finish_delivery", { p_id: claimed[0].delivery_id, p_outcome: "sent", p_provider_message_id: "x", p_error: null });
    expect(late.data).toBe("skipped");

    const retry = (second.data as Array<{ delivery_id: number }>)[0];
    const r1 = await svc.rpc("notification_finish_delivery", { p_id: retry.delivery_id, p_outcome: "retry", p_provider_message_id: null, p_error: "503" });
    expect(r1.data).toBe("pending");
    const [row] = await sql<{ status: string; ahead: boolean; last_error: string }>(
      `select status, next_attempt_at > now() + interval '1 minute' as ahead, last_error from public."NotificationDeliveries" where id = $1`, [retry.delivery_id]);
    expect(row).toEqual({ status: "pending", ahead: true, last_error: "503" });
    const bad = await svc.rpc("notification_finish_delivery", { p_id: retry.delivery_id, p_outcome: "bounced" });
    expect(bad.error?.code).toBe("22023");
  });
});

// ── Request-linked office threads (OfficeMessages.request_id) ──────
describe("[R6] request-linked office threads: who can read them", () => {
  test("office ↔ worker: admin and that worker; office ↔ landlord: admin and the owner; nobody else", async () => {
    const id = await newRequest("Office thread visibility");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    await offer(id, W().worker.id, 15800);
    await ok("admin", "mr_request_info", id, { p_request_id: id, p_from: "worker", p_question: "Can you bring a ladder?" });
    await ok("admin", "mr_request_info", id, { p_request_id: id, p_from: "landlord", p_question: "Is the attic unlocked?" });
    const read = async (p: Parameters<typeof rpc>[0]) => {
      const { data, error } = await kit.clients[p].from("OfficeMessages").select("thread_user_id, body").eq("request_id", id);
      expect(error).toBeNull();
      return (data ?? []).map((m: { body: string }) => m.body).sort();
    };
    expect(await read("admin")).toEqual(["Can you bring a ladder?", "Is the attic unlocked?"]);
    expect(await read("worker")).toEqual(["Can you bring a ladder?"]);
    expect(await read("landlord")).toEqual(["Is the attic unlocked?"]);
    expect(await read("tenant")).toEqual([]);
    expect(await read("worker2")).toEqual([]);
    expect(await read("landlord2")).toEqual([]);
    // Each party is told through the feed, too (the message itself stays inbox-backed).
    const rows = await notesFor(id, "info_requested");
    expect(rows.map((r) => r.persona)).toEqual(["landlord"]);
  });
});
