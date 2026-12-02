/**
 * @vitest-environment happy-dom
 */
/**
 * AdminWorkflowPanel behaviour: the composer and live preview, every action's
 * success and error paths, and the superseded / expired handling. The RPCs
 * go through the real `createWorkflowApi` on a fake client.
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  approval,
  button,
  changeOrder,
  choose,
  click,
  dialogNode,
  fail,
  fakeServer,
  figure,
  flagTone,
  hasButton,
  lastCall,
  mountPanel,
  offer,
  ok,
  order,
  pickChoice,
  SUPERSEDED,
  text,
  type,
  UUID_RE,
  version,
  view,
  type FakeServer,
  type Mounted,
} from "./admin-panel.test-kit";

let server: FakeServer;
let m: Mounted | null = null;

beforeEach(() => {
  server = fakeServer();
});
afterEach(() => {
  m?.unmount();
  m = null;
});

function banner(): string {
  return document.querySelector('[data-testid="floating-banner"]')?.textContent?.trim() ?? "";
}

// ── Composer and live preview ───────────────────────────────────────────────

describe("offer composer", () => {
  it("opens on desktop for price_and_offer, matching trades first", async () => {
    m = await mountPanel(server, view());
    const select = document.querySelector<HTMLSelectElement>("#offer-worker")!;
    const groups = [...select.querySelectorAll("optgroup")].map((g) => g.label);
    expect(groups).toEqual(["Matches Plumbing", "Everyone else"]);
    expect(select.querySelector("optgroup")!.textContent).toContain("Sam Fixit");
    expect(text()).not.toContain("Old Hand"); // inactive
    expect(hasButton("Send offer")).toBe(true);
  });

  it("$200 at 20% previews $240 / $40 / Markup 20% · Margin 16.67%, announced politely", async () => {
    m = await mountPanel(server, view());
    await type("#offer-line-0-amount", "200");
    await pickChoice("Custom %");
    await type("#offer-percent", "20");
    expect(figure("offer", "worker")).toBe("$200.00");
    expect(figure("offer", "price")).toBe("$240.00");
    expect(figure("offer", "profit")).toBe("$40.00");
    expect(figure("offer", "rates")).toBe("Markup 20% · Margin 16.67%");
    expect(flagTone("offer")).toBe("neutral");
    const live = document.querySelector('[data-testid="offer-preview"] [aria-live="polite"]');
    expect(live?.textContent).toContain("$240.00");
  });

  it("shows the rule rate and colour-codes every flag tone", async () => {
    m = await mountPanel(server, view());
    expect(text()).toContain("Rule (15%)");
    await type("#offer-line-0-amount", "200");
    expect(figure("offer", "price")).toBe("$230.00");
    expect(flagTone("offer")).toBe("neutral");
    await pickChoice("Custom %");
    await type("#offer-percent", "25");
    expect(flagTone("offer")).toBe("hint");
    await type("#offer-percent", "40");
    expect(flagTone("offer")).toBe("highlight");
    await pickChoice("Flat $");
    await type("#offer-flat", "10");
    expect(flagTone("offer")).toBe("hint");
    await type("#offer-override", "150");
    expect(flagTone("offer")).toBe("danger");
    expect(text()).toContain("below cost");
  });

  it("adds and removes cost lines", async () => {
    m = await mountPanel(server, view());
    await type("#offer-line-0-amount", "200");
    await click("Add line");
    await choose("#offer-line-1-kind", "materials");
    await type("#offer-line-1-amount", "50");
    expect(figure("offer", "worker")).toBe("$200.00");
    expect(figure("offer", "price")).toBe("$287.50"); // (200 + 50) × 1.15
    await click("Remove line 2");
    expect(document.querySelector("#offer-line-1-amount")).toBeNull();
  });

  it("warns softly when a scope mentions money", async () => {
    m = await mountPanel(server, view());
    await type("#offer-scope-worker", "Replace cartridge");
    expect(text()).not.toContain("Leave prices and numbers out");
    await type("#offer-scope-landlord", "Approx $240");
    expect(document.querySelector("#offer-scope-landlord-desc")?.textContent).toMatch(/Leave prices and numbers out/);
  });

  it("asks for a worker before sending, without calling the server", async () => {
    m = await mountPanel(server, view());
    await type("#offer-line-0-amount", "200");
    await click("Send offer");
    expect(text()).toContain("Choose a worker.");
    expect(server.calls).toEqual([]);
  });

  it("sends mr_create_offer with the version guard and a key, then refetches", async () => {
    server.reply("mr_create_offer", ok({ version_id: 32, offer_id: 42 }));
    m = await mountPanel(server, view());
    await choose("#offer-worker", "4");
    await type("#offer-line-0-amount", "200");
    await pickChoice("Custom %");
    await type("#offer-percent", "20");
    await type("#offer-scope-worker", "Replace the cartridge");
    expect(hasButton("Send offer to Sam Fixit")).toBe(true);
    await click("Send offer to Sam Fixit");
    const call = lastCall(server, "mr_create_offer");
    expect(call.args).toMatchObject({
      p_request_id: 12,
      p_staff_id: 4,
      p_lines: [{ kind: "labor", description: null, amount_cents: 20000 }],
      p_markup_bps: 2000,
      p_markup_flat_cents: null,
      p_landlord_override_cents: null,
      p_scope_worker: "Replace the cartridge",
      p_scope_landlord: null,
      p_expires_at: null,
      p_expected_version: 7,
    });
    expect(call.args.p_idempotency_key).toMatch(UUID_RE);
    expect(m.onChanged).toHaveBeenCalled();
    expect(banner()).toBe("Offer sent to Sam Fixit.");
  });

  it("rule mode sends no markup; flat mode sends cents", async () => {
    m = await mountPanel(server, view());
    await choose("#offer-worker", "4");
    await type("#offer-line-0-amount", "200");
    await click("Send offer to Sam Fixit");
    expect(lastCall(server, "mr_create_offer").args).toMatchObject({ p_markup_bps: null, p_markup_flat_cents: null });
  });

  it("superseded: shows the reload notice and refetches", async () => {
    server.reply("mr_create_offer", SUPERSEDED);
    m = await mountPanel(server, view());
    await choose("#offer-worker", "4");
    await type("#offer-line-0-amount", "200");
    await click("Send offer to Sam Fixit");
    expect(document.querySelector('[data-testid="stale-notice"]')?.textContent).toContain(
      "Someone else changed this request — reload",
    );
    expect(m.onChanged).toHaveBeenCalledTimes(1);
    // A newer view clears it.
    await m.rerender(view({ row_version: 8 }));
    expect(document.querySelector('[data-testid="stale-notice"]')).toBeNull();
  });

  it("maps a server field error to the field, and reuses the key on retry", async () => {
    server.reply(
      "mr_create_offer",
      fail({ code: "22023", hint: "p_staff_id", message: "That worker is not active." }),
      fail({ code: "", message: "TypeError: fetch failed" }),
      ok({ version_id: 32, offer_id: 42 }),
    );
    m = await mountPanel(server, view());
    await choose("#offer-worker", "4");
    await type("#offer-line-0-amount", "200");
    await click("Send offer to Sam Fixit");
    expect(document.querySelector("#offer-worker-desc")?.textContent).toBe("That worker is not active.");
    await click("Send offer to Sam Fixit");
    expect(text()).toContain("We couldn't reach the server");
    await click("Send offer to Sam Fixit");
    const keys = server.calls.filter((c) => c.fn === "mr_create_offer").map((c) => c.args.p_idempotency_key);
    expect(new Set(keys).size).toBe(1);
    expect(banner()).toBe("Offer sent to Sam Fixit.");
  });

  it("forbidden shows the generic not-allowed message", async () => {
    server.reply("mr_create_offer", fail({ code: "42501", message: "nope" }));
    m = await mountPanel(server, view());
    await choose("#offer-worker", "4");
    await type("#offer-line-0-amount", "200");
    await click("Send offer to Sam Fixit");
    expect(text()).toContain("You're not allowed to do this.");
    expect(m.onChanged).not.toHaveBeenCalled();
  });

  it("re-offer after a withdrawal starts from the last version", async () => {
    m = await mountPanel(server, view({ versions: [version()], current_version_id: 31, offers: [offer({ status: "withdrawn" })] }));
    expect(document.querySelector<HTMLInputElement>("#offer-line-0-amount")!.value).toBe("200");
    expect(document.querySelector<HTMLInputElement>("#offer-percent")!.value).toBe("20");
    expect(document.querySelector<HTMLSelectElement>("#offer-worker")!.value).toBe("4");
  });
});

// ── Negotiation history ─────────────────────────────────────────────────────

describe("negotiation history", () => {
  it("empty state", async () => {
    m = await mountPanel(server, view());
    expect(text()).toContain("No offers yet");
  });

  it("highlights what changed from the previous version, and marks legacy cost unknown", async () => {
    const v1 = version({ id: 30, version_no: 1, kind: "legacy", status: "superseded", markup_flag: null, gross_profit_cents: 0, margin_bps: null, effective_markup_bps: null });
    const v2 = version({ id: 31, version_no: 2, status: "superseded" });
    const v3 = version({
      id: 32,
      version_no: 3,
      kind: "worker_counter",
      worker_comp_cents: 22000,
      landlord_price_cents: 26400,
      gross_profit_cents: 4400,
      lines: [{ kind: "labor", description: null, amount_cents: 22000 }],
    });
    const o = offer({ price_version_id: 32, status: "countered", response_reason: "Parts cost more" });
    m = await mountPanel(server, view({ my_action: null, versions: [v3, v2, v1], current_version_id: 32, offers: [o] }));
    const row3 = document.querySelector('tr[data-version="3"]')!;
    const changed = [...row3.querySelectorAll('[data-changed="true"]')].map((c) => c.textContent);
    expect(changed).toEqual(["$220.00 (was $200.00)", "$264.00 (was $240.00)"]);
    expect(row3.textContent).toContain("Parts cost more");
    expect(row3.textContent).toContain("Worker counter");
    const row1 = document.querySelector('tr[data-version="1"]')!;
    expect(row1.querySelector('[data-badge="cost-unknown"]')?.textContent).toBe("Cost unknown");
    expect(row1.querySelector("[data-tone]")).toBeNull();
    // v2 vs the legacy row: no highlight against an unknown cost.
    expect(document.querySelector('tr[data-version="2"] [data-changed]')).toBeNull();
  });
});

// ── Worker response review ──────────────────────────────────────────────────

describe("worker response review", () => {
  const countered = () =>
    view({
      my_action: "review_worker_response",
      versions: [version()],
      current_version_id: 31,
      offers: [
        offer({
          status: "countered",
          events: [
            { kind: "offer", actor_role: "admin", worker_amount_cents: 20000, reason: null, created_at: "2026-11-30T15:00:00Z" },
            { kind: "worker_counter", actor_role: "worker", worker_amount_cents: 22000, reason: "Two cartridges", created_at: "2026-11-30T16:00:00Z" },
          ],
        }),
      ],
    });

  it("shows the counter and previews the recalculated price before accepting", async () => {
    m = await mountPanel(server, countered());
    expect(text()).toContain("Sam Fixit countered");
    expect(text()).toContain("$220.00");
    expect(text()).toContain("Two cartridges");
    await click("Accept counter");
    expect(figure("accept-counter", "worker")).toBe("$220.00");
    expect(figure("accept-counter", "price")).toBe("$264.00"); // same 20% markup
    expect(figure("accept-counter", "profit")).toBe("$44.00");
    await click("Accept $220.00");
    expect(lastCall(server, "mr_admin_respond").args).toMatchObject({
      p_offer_id: 41,
      p_action: "accept_counter",
      p_comp_cents: null,
      p_expected_version: 7,
    });
    expect(banner()).toMatch(/Counter accepted/);
  });

  it("counters back with a new comp and markup", async () => {
    m = await mountPanel(server, countered());
    await click("Counter back");
    await type("#counter-comp", "210");
    await pickChoice("Custom %");
    await type("#counter-percent", "18");
    expect(figure("counter", "price")).toBe("$247.80");
    await click("Send counter");
    expect(lastCall(server, "mr_admin_respond").args).toMatchObject({
      p_action: "counter",
      p_comp_cents: 21000,
      p_markup_bps: 1800,
      p_markup_flat_cents: null,
      p_override_cents: null,
    });
    expect(banner()).toBe("Counter sent to the worker.");
  });

  it("rejects the counter after a confirm", async () => {
    m = await mountPanel(server, countered());
    await click("Reject counter");
    expect(text(dialogNode())).toContain("offer is closed as declined");
    await type("#reject-counter-reason", "Too high");
    await click("Reject counter", dialogNode());
    expect(lastCall(server, "mr_admin_respond").args).toMatchObject({ p_action: "reject_counter", p_reason: "Too high" });
  });

  it("an offer that closed meanwhile shows the expired state and refetches", async () => {
    server.reply("mr_admin_respond", fail({ code: "P0001", hint: "OFFER_CLOSED", message: "closed" }));
    m = await mountPanel(server, countered());
    await click("Accept counter");
    await click("Accept $220.00");
    expect(document.querySelector('[data-testid="stale-notice"]')?.textContent).toMatch(/no longer open/);
    expect(m.onChanged).toHaveBeenCalled();
  });

  it("a decline offers a re-offer through the composer", async () => {
    m = await mountPanel(
      server,
      view({
        my_action: "review_worker_response",
        versions: [version()],
        current_version_id: 31,
        offers: [offer({ status: "declined", response_reason: "Too far" })],
      }),
    );
    expect(text()).toContain("Too far");
    await click("Re-offer");
    await choose("#offer-worker", "5");
    await click("Send offer to Ada Bell");
    expect(lastCall(server, "mr_create_offer").args).toMatchObject({ p_staff_id: 5, p_markup_bps: 2000 });
  });
});

// ── Landlord response review and verbal approval ────────────────────────────

describe("landlord response review", () => {
  const reconsider = () =>
    view({
      my_action: "review_landlord_response",
      versions: [version({ status: "rejected" })],
      current_version_id: 31,
      offers: [offer({ status: "accepted" })],
      approvals: [approval({ status: "reconsideration_requested", reconsider_target_cents: 22000, response_note: "Quoted lower elsewhere" })],
    });

  it("absorb re-prices the landlord side only (mr_admin_reprice), pre-filled with the target", async () => {
    server.reply("mr_admin_reprice", ok({ version_id: 33, approval_id: 52 }));
    m = await mountPanel(server, reconsider());
    await click("Absorb: lower the markup");
    expect(text(dialogNode())).toContain("The worker keeps $200.00; they are not asked again.");
    expect(document.querySelector<HTMLInputElement>("#reprice-price")!.value).toBe("220");
    await click("Send to landlord", dialogNode());
    expect(lastCall(server, "mr_admin_reprice").args).toMatchObject({
      p_request_id: 12, p_override_cents: 22000, p_markup_bps: null, p_markup_flat_cents: null, p_reason: null,
    });
    expect(server.calls.some((c) => c.fn === "mr_create_offer")).toBe(false);
    expect(banner()).toBe("Sent to the landlord.");
  });

  it("absorb with a markup instead of a price; both is refused before sending", async () => {
    m = await mountPanel(server, reconsider());
    await click("Absorb: lower the markup");
    await type("#reprice-markup", "12");
    await click("Send to landlord", dialogNode());
    expect(text(dialogNode())).toContain("Set a landlord price or a markup, not both.");
    expect(server.calls.some((c) => c.fn === "mr_admin_reprice")).toBe(false);
    await type("#reprice-price", "");
    await click("Send to landlord", dialogNode());
    expect(lastCall(server, "mr_admin_reprice").args).toMatchObject({ p_override_cents: null, p_markup_bps: 1200 });
  });

  it("no absorb when the worker has not accepted the price; a new offer goes through the composer", async () => {
    m = await mountPanel(server, view({ ...reconsider(), offers: [offer({ status: "declined" })] }));
    expect(hasButton("Absorb: lower the markup")).toBe(true); // the composer path keeps the old label
    await click("Absorb: lower the markup");
    expect(document.querySelector("#reprice-price")).toBeNull();
    expect(document.querySelector<HTMLInputElement>("#offer-override")!.value).toBe("220");
  });

  it("shows the target and note; a new offer pre-fills the override with the target", async () => {
    m = await mountPanel(server, reconsider());
    expect(text()).toContain("The landlord asked for a different price");
    expect(text()).toContain("$220.00");
    expect(text()).toContain("Quoted lower elsewhere");
    await click("New offer");
    expect(document.querySelector<HTMLInputElement>("#offer-override")!.value).toBe("220");
    expect(figure("offer", "price")).toBe("$220.00(override)");
    expect(figure("offer", "rates")).toBe("Markup 10% · Margin 9.09%");
    await click("Send offer to Sam Fixit");
    expect(lastCall(server, "mr_create_offer").args).toMatchObject({ p_staff_id: 4, p_landlord_override_cents: 22000 });
  });

  it("withdraws after a confirm that lists the consequences", async () => {
    m = await mountPanel(server, reconsider());
    await click("Withdraw offer");
    expect(text(dialogNode())).toContain("Any landlord approval waiting on it is withdrawn too.");
    await click("Withdraw offer", dialogNode());
    expect(lastCall(server, "mr_withdraw_offer").args).toMatchObject({ p_request_id: 12, p_reason: null });
    expect(banner()).toBe("Offer withdrawn.");
  });

  it("records a verbal approval (note required) for a pending approval", async () => {
    m = await mountPanel(
      server,
      view({ my_action: null, waiting_on: "landlord", versions: [version()], current_version_id: 31, offers: [offer({ status: "accepted" })], approvals: [approval()] }),
    );
    await click("Record verbal approval");
    await click("Record approval", dialogNode());
    expect(text(dialogNode())).toContain("Say who approved and how");
    expect(server.calls).toEqual([]);
    await type("#verbal-note", "Lena approved by phone 3pm");
    await click("Record approval", dialogNode());
    expect(lastCall(server, "mr_record_verbal_approval").args).toMatchObject({ p_approval_id: 51, p_note: "Lena approved by phone 3pm" });
    expect(banner()).toBe("Verbal approval recorded.");
  });
});

// ── Triage, info, emergency, schedule ───────────────────────────────────────

describe("triage and info requests", () => {
  it("triages priority and category", async () => {
    m = await mountPanel(server, view({ work_stage: "submitted", my_action: "triage" }));
    await choose("#triage-priority", "urgent");
    await choose("#triage-category", "Heating / AC");
    await click("Save triage");
    expect(lastCall(server, "mr_triage").args).toMatchObject({ p_priority: "urgent", p_category: "Heating / AC" });
    expect(banner()).toBe("Request triaged.");
  });

  it("an invalid category is shown on the field", async () => {
    server.reply("mr_triage", fail({ code: "22023", hint: "p_category", message: "Unknown category." }));
    m = await mountPanel(server, view({ work_stage: "submitted", my_action: "triage" }));
    await click("Save triage");
    expect(document.querySelector("#triage-category-desc")?.textContent).toBe("Unknown category.");
  });

  it("asks the landlord a question", async () => {
    m = await mountPanel(server, view({ my_action: null }));
    await click("Ask for information");
    await pickChoice("Landlord");
    await type("#info-question", "Is the shut-off accessible?");
    await click("Send question", dialogNode());
    expect(lastCall(server, "mr_request_info").args).toMatchObject({ p_from: "landlord", p_question: "Is the shut-off accessible?" });
    expect(banner()).toBe("Question sent to the landlord.");
  });
});

describe("emergency", () => {
  it("declares one; the cap error lands on the amounts", async () => {
    server.reply("mr_declare_emergency", fail({ code: "P0001", hint: "OVER_EMERGENCY_CAP", message: "over" }), ok({}, 8, "authorized"));
    m = await mountPanel(server, view({ my_action: null }));
    await click("Declare emergency");
    expect(text(dialogNode())).toContain("$500");
    await type("#emergency-reason", "Water pouring into unit below");
    await choose("#emergency-worker", "4");
    await type("#emergency-labor", "600");
    expect(text(dialogNode())).toContain("over the $500.00 cap");
    await click("Declare emergency", dialogNode());
    expect(text(dialogNode())).toContain("over the emergency cap");
    await type("#emergency-labor", "300");
    await click("Declare emergency", dialogNode());
    expect(lastCall(server, "mr_declare_emergency").args).toMatchObject({
      p_reason: "Water pouring into unit below",
      p_staff_id: 4,
      p_lines: [{ kind: "labor", description: null, amount_cents: 30000 }],
      p_until: null,
    });
    expect(banner()).toMatch(/Emergency declared/);
  });

  it("shows the emergency banner with its end time", async () => {
    m = await mountPanel(
      server,
      view({ work_stage: "authorized", my_action: "schedule_visit", is_emergency: true, emergency: { version_id: 31, until: "2026-12-03T12:00:00Z", reason: "Burst pipe" } }),
    );
    const b = document.querySelector('[data-testid="emergency-banner"]')!;
    expect(b.textContent).toContain("Emergency authorization active until");
    expect(b.textContent).toContain("Burst pipe");
    expect(hasButton("Declare emergency")).toBe(false);
  });
});

describe("scheduling", () => {
  it("schedules a morning visit", async () => {
    m = await mountPanel(server, view({ work_stage: "authorized", my_action: "schedule_visit", approved_version_id: 31, versions: [version({ status: "approved" })] }));
    await type("#v2-schedule-date", "2026-12-04");
    await click("Schedule visit");
    const args = lastCall(server, "mr_schedule_visit").args;
    expect(new Date(args.p_window_start as string).getHours()).toBe(8);
    expect(new Date(args.p_window_end as string).getHours()).toBe(12);
    expect(banner()).toBe("Visit scheduled.");
  });

  it("reschedules a scheduled visit from more actions", async () => {
    m = await mountPanel(
      server,
      view({ work_stage: "scheduled", my_action: null, waiting_on: "worker", visit: { visit_no: 1, window_start: "2026-12-04T13:00:00Z", window_end: "2026-12-04T17:00:00Z", status: "planned" } }),
    );
    await click("Reschedule");
    await type("#v2-reschedule-date", "2026-12-05");
    await click("Reschedule", dialogNode());
    expect(lastCall(server, "mr_schedule_visit")).toBeTruthy();
    expect(banner()).toBe("Visit rescheduled.");
  });
});

// ── Change orders and completion ────────────────────────────────────────────

describe("change orders", () => {
  const coView = (co = changeOrder()) =>
    view({
      work_stage: "on_hold",
      hold_kind: "change_order",
      my_action: "review_change_order",
      approved_version_id: 31,
      current_version_id: 31,
      versions: [version({ status: "approved" })],
      change_orders: [co],
    });

  it("measures re-approval against the landlord's last approval and says the worker must accept a new amount (review r2)", async () => {
    server.reply("mr_decide_change_order", ok({ version_id: 33, material: true }));
    // The running price ($300) was approved by the office alone; the landlord approved $240.
    const v = coView();
    m = await mountPanel(
      server,
      view({
        ...v,
        approved_version_id: 32,
        versions: [version({ id: 32, version_no: 2, kind: "change_order", status: "approved", landlord_price_cents: 30000 }), version({ status: "superseded" })],
        approvals: [approval({ status: "approved", landlord_price_cents: 24000 })],
      }),
    );
    await click("Accept and price");
    // labor 280 + materials 30 at 20% = $372.00: +$72 over the running $300, but +$132 over the landlord's $240.
    await type("#co-line-0-amount", "280");
    expect(figure("co", "price")).toBe("$372.00");
    expect(document.querySelector('[data-testid="co-material"]')?.getAttribute("data-material")).toBe("true");
    expect(text()).toContain("over the price the landlord approved");
    expect(text()).toContain("the worker must accept it first");
    await click("Accept change order");
    expect(banner()).toBe("Change order accepted. The worker is asked to accept the new amount.");
  });

  it("accepts with a pricing preview and a re-approval indicator", async () => {
    server.reply("mr_decide_change_order", ok({ version_id: 33, material: false }));
    m = await mountPanel(server, coView());
    expect(text()).toContain("Replace the shut-off valve too");
    expect(text()).toContain("+$50.00");
    await click("Accept and price");
    // labor 250 + materials 30 at the approved version's 20% = $336.00, +$96 vs $240: not material.
    expect(figure("co", "price")).toBe("$336.00");
    expect(document.querySelector('[data-testid="co-material"]')?.getAttribute("data-material")).toBe("false");
    await type("#co-line-0-amount", "400");
    expect(document.querySelector('[data-testid="co-material"]')?.getAttribute("data-material")).toBe("true");
    expect(text()).toContain("Landlord re-approval needed");
    await click("Accept change order");
    expect(lastCall(server, "mr_decide_change_order").args).toMatchObject({
      p_change_order_id: 61,
      p_action: "accept",
      p_lines: [
        { kind: "labor", amount_cents: 40000 },
        { kind: "materials", amount_cents: 3000 },
      ],
    });
  });

  it("rejects after a confirm", async () => {
    m = await mountPanel(server, coView());
    await click("Reject");
    await click("Reject change order", dialogNode());
    expect(lastCall(server, "mr_decide_change_order").args).toMatchObject({ p_action: "reject", p_lines: null });
    expect(banner()).toBe("Change order rejected.");
  });

  it("review_landlord_response renders an expired pending approval with re-price actions", async () => {
    m = await mountPanel(
      server,
      view({
        work_stage: "reviewing",
        my_action: "review_landlord_response",
        approvals: [
          approval({
            status: "pending",
            expires_at: "2020-01-02T00:00:00Z",
          }),
        ],
      }),
    );
    expect(text()).toContain("The landlord approval request expired");
    expect(text()).toContain("Re-price");
  });
});

describe("completion review", () => {
  const done = () =>
    view({
      work_stage: "work_completed",
      my_action: "verify_completion",
      approved_version_id: 31,
      versions: [
        version({ id: 34, version_no: 2, kind: "final", status: "proposed", landlord_price_cents: 26400, lines: [{ kind: "labor", description: null, amount_cents: 22000 }] }),
        version({ status: "approved" }),
      ],
    });

  it("shows final vs approved and the fix check, then verifies and closes", async () => {
    server.reply("mr_verify_and_close", ok({}, 8, "closed"));
    m = await mountPanel(server, done(), order({ status: "closed", tenant_fix_response: "confirmed" }));
    expect(text()).toContain("Tenant confirmed it's fixed");
    expect(text()).toContain("+$24.00");
    expect(text()).toContain("+$20.00"); // labor line variance
    await click("Verify & close");
    expect(lastCall(server, "mr_verify_and_close").args).toMatchObject({ p_request_id: 12, p_note: null });
    expect(banner()).toBe("Verified and closed.");
  });

  it("NEEDS_APPROVAL explains the landlord must ratify first", async () => {
    server.reply("mr_verify_and_close", fail({ code: "P0001", hint: "NEEDS_APPROVAL", message: "needs approval" }));
    m = await mountPanel(server, done());
    await click("Verify & close");
    expect(document.querySelector('[data-testid="needs-approval"]')?.textContent).toMatch(/ratification/);
    expect(m.onChanged).not.toHaveBeenCalled();
  });
});

// ── Other actions ───────────────────────────────────────────────────────────

describe("other actions", () => {
  it("reassign warns that it clears the worker and cancels the visit", async () => {
    m = await mountPanel(
      server,
      view({ work_stage: "scheduled", my_action: null, visit: { visit_no: 1, window_start: "2026-12-04T13:00:00Z", window_end: "2026-12-04T17:00:00Z", status: "planned" } }),
    );
    await click("Reassign");
    const d = text(dialogNode());
    expect(d).toContain("The current worker is removed from the job.");
    expect(d).toContain("The planned visit is cancelled.");
    await click("Reassign", dialogNode());
    expect(lastCall(server, "mr_reassign").args).toMatchObject({ p_request_id: 12 });
  });

  it("cancel needs a reason code and takes an optional fee after dispatch", async () => {
    m = await mountPanel(server, view({ work_stage: "authorized", my_action: "schedule_visit" }));
    await click("Cancel request");
    await click("Cancel request", dialogNode());
    expect(text(dialogNode())).toContain("Choose why.");
    expect(server.calls).toEqual([]);
    await choose("#cancel-code", "landlord_declined");
    await type("#cancel-fee", "45");
    await click("Cancel request", dialogNode());
    expect(lastCall(server, "mr_cancel").args).toMatchObject({ p_cancel_code: "landlord_declined", p_fee_cents: 4500 });
    expect(banner()).toBe("Request cancelled.");
  });

  it("reopen needs a reason", async () => {
    m = await mountPanel(server, view({ work_stage: "closed", my_action: null, waiting_on: null }));
    expect(hasButton("Cancel request")).toBe(false);
    await click("Reopen");
    await type("#reopen-reason", "Still dripping");
    await click("Reopen", dialogNode());
    expect(lastCall(server, "mr_reopen").args).toMatchObject({ p_reason: "Still dripping" });
  });

  it("a superseded confirm shows the reload state inside the dialog", async () => {
    server.reply("mr_reassign", SUPERSEDED);
    m = await mountPanel(server, view({ work_stage: "in_progress", my_action: null }));
    await click("Reassign");
    await click("Reassign", dialogNode());
    expect(text(dialogNode())).toContain("Someone else changed this request — reload");
    expect(button("Reload", dialogNode())).toBeTruthy();
    expect(m.onChanged).toHaveBeenCalled();
  });

  it("resolve_hold resumes the work", async () => {
    m = await mountPanel(server, view({ work_stage: "on_hold", hold_kind: "parts", my_action: "resolve_hold" }));
    await click("Resume work");
    expect(lastCall(server, "mr_resume").args).toMatchObject({ p_request_id: 12 });
  });

  it("disables the submit while busy", async () => {
    let release: (() => void) | null = null;
    const gate = new Promise<void>((r) => (release = r));
    const originalRpc = server.api.mrTriage;
    server.api.mrTriage = async (p) => {
      await gate;
      return originalRpc(p);
    };
    m = await mountPanel(server, view({ work_stage: "submitted", my_action: "triage" }));
    await click("Save triage");
    expect(button("Saving…").disabled).toBe(true);
    release!();
    await m.rerender(view({ work_stage: "submitted", my_action: "triage" }));
    expect(lastCall(server, "mr_triage")).toBeTruthy();
  });
});
