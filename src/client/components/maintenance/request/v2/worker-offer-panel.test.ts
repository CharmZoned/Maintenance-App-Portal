/**
 * @vitest-environment happy-dom
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkflowError, workflowApi, type WorkerWorkflowView } from "@/lib/maintenance-workflow";
import { WorkerOfferPanel, finalLinesFrom, lastCounterCents, looksLikeMoney, offerState, type WorkerCompletionKit } from "./worker-offer-panel";
import {
  NOW,
  UUID,
  at,
  buttons,
  cleanup,
  click,
  dollarFigures,
  envelope,
  hasButton,
  markup,
  render,
  settle,
  text,
  type,
  workOrder,
  workerView,
} from "./v2-test-utils";

let onChanged: ReturnType<typeof vi.fn>;

beforeEach(() => {
  onChanged = vi.fn(async () => undefined);
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function show(view: WorkerWorkflowView, completion?: WorkerCompletionKit) {
  return render(
    createElement(WorkerOfferPanel, {
      requestId: 10,
      order: workOrder({ status: view.authorized ? "scheduled" : "open", assigned_staff_id: view.authorized ? 4 : null }),
      view,
      onChanged,
      completion,
      now: NOW,
    }),
  );
}

const NO_LANDLORD = /landlord|owner/i;

describe("WorkerOfferPanel: offer states", () => {
  it("pending: earn amount, scope, expiry countdown, history and the four actions", async () => {
    await show(workerView());
    expect(text()).toContain("You'd earn$120");
    expect(text()).toContain("Replace the faucet cartridge.");
    expect(text()).toContain("In 5 h");
    expect(text()).toContain("today 3 pm");
    expect(text()).toContain("Offer from the office · $120");
    expect(buttons()).toEqual(expect.arrayContaining(["Accept offer", "Counter", "Ask a question", "Decline"]));
    expect(text()).not.toMatch(NO_LANDLORD);
  });

  it("countered: waiting for the office, with the worker's own counter", async () => {
    await show(
      workerView({
        my_action: null,
        waiting_on: "office",
        my_offer: {
          ...workerView().my_offer!,
          status: "countered",
          events: [
            { kind: "offer", worker_amount_cents: 12000, reason: null, actor_role: "admin", created_at: at(0, 9) },
            { kind: "worker_counter", worker_amount_cents: 15000, reason: "Needs a new valve", actor_role: "maintenance", created_at: at(0, 9, 30) },
          ],
        },
      }),
    );
    expect(text()).toContain("Waiting for the office");
    expect(text()).toContain("You asked for $150.");
    expect(text()).toContain("You countered · $150");
    expect(text()).toContain("“Needs a new valve”");
    expect(hasButton("Accept offer")).toBe(false);
  });

  it.each([
    ["expired", "This offer expired"],
    ["superseded", "The office updated this offer"],
    ["withdrawn", "This offer was withdrawn"],
    ["declined", "You declined this offer"],
    ["info_requested", "You asked a question"],
  ] as const)("%s: shows the state and no actions", async (status, line) => {
    await show(workerView({ my_action: null, my_offer: { ...workerView().my_offer!, status } }));
    expect(text()).toContain(line);
    expect(hasButton("Accept offer")).toBe(false);
    expect(hasButton("Counter")).toBe(false);
    expect(text()).not.toMatch(NO_LANDLORD);
  });

  it("an open offer past its expiry reads as expired before the sweep runs", async () => {
    await show(workerView({ my_offer: { ...workerView().my_offer!, expires_at: at(0, 9) } }));
    expect(text()).toContain("This offer expired");
    expect(hasButton("Accept offer")).toBe(false);
  });

  it("accepted, not yet authorized: waiting for go-ahead, never naming the landlord", async () => {
    await show(workerView({ my_action: null, waiting_on: "office", my_offer: { ...workerView().my_offer!, status: "accepted" } }));
    expect(text()).toContain("Accepted — waiting for go-ahead");
    expect(text()).toContain("You'll earn$120");
    expect(text()).not.toMatch(NO_LANDLORD);
    expect(hasButton("Start work")).toBe(false);
  });

  it("no offer: says so", async () => {
    await show(workerView({ my_offer: null, my_action: null }));
    expect(text()).toContain("This job isn't offered to you right now.");
  });

  it("only the worker's own amounts render", async () => {
    await show(
      workerView({
        my_offer: {
          ...workerView().my_offer!,
          events: [
            { kind: "offer", worker_amount_cents: 12000, reason: null, actor_role: "admin", created_at: at(0, 9) },
            { kind: "admin_counter", worker_amount_cents: 13500, reason: null, actor_role: "admin", created_at: at(0, 9, 30) },
          ],
        },
      }),
    );
    expect(new Set(dollarFigures())).toEqual(new Set(["$120", "$135"]));
  });
});

describe("WorkerOfferPanel: responding", () => {
  it("Accept sends accept with the row version and a UUID key, then refetches", async () => {
    const spy = vi.spyOn(workflowApi, "mrWorkerRespond").mockResolvedValue(envelope());
    await show(workerView());
    await click("Accept offer");
    expect(spy).toHaveBeenCalledTimes(1);
    const arg = spy.mock.calls[0][0];
    expect(arg).toMatchObject({ offerId: 55, action: "accept", expectedVersion: 7 });
    expect(arg.idempotencyKey).toMatch(UUID);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("a double click while the first accept is in flight sends once", async () => {
    let release: () => void = () => undefined;
    const spy = vi.spyOn(workflowApi, "mrWorkerRespond").mockImplementation(
      () => new Promise((resolve) => (release = () => resolve(envelope()))),
    );
    await show(workerView());
    const button = [...document.querySelectorAll("button")].find((b) => b.textContent === "Accept offer")!;
    button.click();
    button.click();
    await settle();
    release();
    await settle();
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("a network failure keeps the key for the retry; a superseded one refetches and starts a new intent", async () => {
    const spy = vi
      .spyOn(workflowApi, "mrWorkerRespond")
      .mockRejectedValueOnce(new WorkflowError({ kind: "network", message: "offline" }))
      .mockRejectedValueOnce(new WorkflowError({ kind: "superseded", message: "stale", code: "P0001", hint: "SUPERSEDED" }))
      .mockResolvedValueOnce(envelope());
    await show(workerView());
    await click("Accept offer");
    expect(text()).toContain("We couldn't reach the server.");
    expect(onChanged).not.toHaveBeenCalled();
    await click("Accept offer");
    expect(spy.mock.calls[1][0].idempotencyKey).toBe(spy.mock.calls[0][0].idempotencyKey);
    expect(text()).toContain("The office updated this job.");
    expect(onChanged).toHaveBeenCalledTimes(1);
    await click("Accept offer");
    expect(spy.mock.calls[2][0].idempotencyKey).not.toBe(spy.mock.calls[1][0].idempotencyKey);
  });

  it("Counter needs an amount and a reason, and sends cents", async () => {
    const spy = vi.spyOn(workflowApi, "mrWorkerRespond").mockResolvedValue(envelope());
    await show(workerView());
    await click("Counter");
    expect(text()).toContain("The offer is $120.");
    expect(findDisabled("Send counter")).toBe(true);
    await type("Your price", "150.50");
    expect(findDisabled("Send counter")).toBe(true);
    await type("Why", "Needs a new valve");
    expect(findDisabled("Send counter")).toBe(false);
    await click("Send counter");
    expect(spy.mock.calls[0][0]).toMatchObject({
      offerId: 55,
      action: "counter",
      counterCents: 15050,
      reason: "Needs a new valve",
      expectedVersion: 7,
    });
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  });

  it("an unreadable amount shows a field error", async () => {
    await show(workerView());
    await click("Counter");
    await type("Your price", "12.345");
    expect(text()).toContain("Enter an amount like 120 or 120.50.");
    expect(findDisabled("Send counter")).toBe(true);
  });

  it("Decline works without a reason; Ask needs the question", async () => {
    const spy = vi.spyOn(workflowApi, "mrWorkerRespond").mockResolvedValue(envelope());
    await show(workerView());
    await click("Decline");
    await click("Decline offer");
    expect(spy.mock.calls[0][0]).toMatchObject({ action: "decline", reason: null, counterCents: null });
    await click("Ask a question");
    expect(findDisabled("Send question")).toBe(true);
    await type("Your question", "Is there parking?");
    await click("Send question");
    expect(spy.mock.calls[1][0]).toMatchObject({ action: "ask", reason: "Is there parking?" });
  });

  it("answer_info shows the answer box and calls mr_provide_info", async () => {
    const spy = vi.spyOn(workflowApi, "mrProvideInfo").mockResolvedValue(envelope());
    await show(workerView({ my_action: "answer_info", my_offer: { ...workerView().my_offer!, status: "info_requested" } }));
    expect(text()).toContain("The office asked you a question");
    await type("Your answer", "Tuesday works");
    await click("Send answer");
    expect(spy.mock.calls[0][0]).toMatchObject({ requestId: 10, answer: "Tuesday works", expectedVersion: 7 });
  });
});

function findDisabled(name: string): boolean {
  const b = [...document.querySelectorAll("button")].find((el) => el.textContent?.trim() === name);
  if (!b) throw new Error(`no ${name}`);
  return b.disabled;
}

// ── Job ────────────────────────────────────────────────────────────

function jobView(partial: Partial<WorkerWorkflowView> = {}): WorkerWorkflowView {
  return workerView({
    authorized: true,
    work_stage: "scheduled",
    my_action: "start_work",
    my_offer: { ...workerView().my_offer!, status: "accepted" },
    visit: { visit_no: 1, window_start: at(1, 8), window_end: at(1, 12), status: "planned" },
    ...partial,
  });
}

const kit = (partial: Partial<WorkerCompletionKit> = {}): WorkerCompletionKit => ({
  proofPhotos: [],
  need: "none",
  pending: [],
  slotsLeft: 3,
  uploading: false,
  onAddPhotos: vi.fn(),
  onRetryPending: vi.fn(),
  onDiscardPending: vi.fn(),
  ...partial,
});

describe("WorkerOfferPanel: the job once authorized", () => {
  it("You'll earn follows the comp on the approved price (my_comp_cents), not the first offer (review r2 M1)", async () => {
    // A worker-proposed change order was approved: no new offer row, comp now $150.
    await show(jobView({ work_stage: "in_progress", my_action: "complete_work", my_comp_cents: 15000 }));
    expect(text()).toContain("You'll earn$150");
    expect(text()).not.toContain("$120");
  });

  it("an office change-order offer on an authorized job shows accept / decline, without Counter (review r2 M1)", async () => {
    await show(
      jobView({
        work_stage: "on_hold",
        hold_kind: "change_order",
        my_action: "respond_offer",
        my_comp_cents: 12000,
        my_offer: { ...workerView().my_offer!, offer_id: 77, status: "open", worker_amount_cents: 9000 },
      }),
    );
    expect(text()).toContain("You'd earn$90");
    expect(hasButton("Decline")).toBe(true);
    expect(hasButton("Counter")).toBe(false);
  });

  it("scheduled: Start work and Put on hold; Start calls mr_start_work", async () => {
    const spy = vi.spyOn(workflowApi, "mrStartWork").mockResolvedValue(envelope("in_progress"));
    await show(jobView());
    expect(text()).toContain("You'll earn$120");
    expect(text()).toContain("Tue 1 Dec · 8–12");
    expect(hasButton("Request a change")).toBe(false);
    await click("Start work");
    expect(spy.mock.calls[0][0]).toMatchObject({ requestId: 10, expectedVersion: 7 });
    expect(onChanged).toHaveBeenCalled();
  });

  it("Put on hold sends the kind, note and follow-up date", async () => {
    const spy = vi.spyOn(workflowApi, "mrHold").mockResolvedValue(envelope("on_hold"));
    await show(jobView());
    await click("Put on hold");
    const confirm = () =>
      [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === "Put on hold") as HTMLButtonElement;
    expect(confirm().disabled).toBe(true);
    const parts = [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((r) => r.value === "parts")!;
    parts.click();
    await settle();
    await type("Note for the office", "Cartridge on order");
    await type("Follow-up date", "2026-12-03");
    confirm().click();
    await settle();
    expect(spy.mock.calls[0][0]).toMatchObject({ holdKind: "parts", note: "Cartridge on order", followUp: "2026-12-03" });
  });

  it("on hold (parts): Resume calls mr_resume", async () => {
    const spy = vi.spyOn(workflowApi, "mrResume").mockResolvedValue(envelope("in_progress"));
    await show(jobView({ work_stage: "on_hold", hold_kind: "parts", my_action: "resume_work" }));
    await click("Resume work");
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("a pending change order pauses work: banner, no Resume, no second request", async () => {
    await show(
      jobView({
        work_stage: "on_hold",
        hold_kind: "change_order",
        my_action: null,
        waiting_on: "office",
        my_change_orders: [
          { id: 3, status: "proposed", scope_change: "Replace the shut-off valve", worker_delta_cents: 4000, materials_delta_cents: 2500, reason: "Valve seized" },
          { id: 2, status: "rejected", scope_change: "Repaint", worker_delta_cents: 1000, materials_delta_cents: 0, reason: null },
        ],
      }),
    );
    expect(text()).toContain("Work paused — waiting for the office");
    expect(hasButton("Resume work")).toBe(false);
    expect(hasButton("Request a change")).toBe(false);
    expect(text()).toContain("Labor +$40 · Materials +$25");
    expect(text()).toContain("Not accepted");
    expect(text()).not.toMatch(NO_LANDLORD);
  });

  it("Request a change sends the deltas in cents", async () => {
    const spy = vi.spyOn(workflowApi, "mrProposeChangeOrder").mockResolvedValue(envelope("on_hold"));
    await show(jobView({ work_stage: "in_progress", my_action: "complete_work" }));
    await click("Request a change");
    await type("What changed", "Valve seized");
    await type("Extra labor", "40");
    await type("Extra materials", "25.50");
    await type("Why", "Cannot shut off water");
    await click("Send request");
    expect(spy.mock.calls[0][0]).toMatchObject({
      scopeChange: "Valve seized",
      workerDeltaCents: 4000,
      materialsDeltaCents: 2550,
      reason: "Cannot shut off water",
    });
  });

  it("Mark complete: notes only; no final lines", async () => {
    const spy = vi.spyOn(workflowApi, "mrMarkWorkComplete").mockResolvedValue(envelope("work_completed"));
    await show(jobView({ work_stage: "in_progress", my_action: "complete_work" }), kit());
    await click("Mark complete");
    await type("What fixed it?", "Replaced the cartridge");
    expect(text()).toContain("Agreed $120");
    const submit = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === "Mark complete") as HTMLButtonElement;
    submit.click();
    await settle();
    expect(spy.mock.calls[0][0]).toMatchObject({ requestId: 10, notes: "Replaced the cartridge", finalLines: null });
  });

  it("Mark complete with a different final cost shows Agreed / Final and sends the lines", async () => {
    const spy = vi.spyOn(workflowApi, "mrMarkWorkComplete").mockResolvedValue(envelope("work_completed"));
    await show(jobView({ work_stage: "in_progress", my_action: "complete_work" }), kit());
    await click("Mark complete");
    await type("What fixed it?", "Replaced the cartridge and valve");
    const box = document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
    box.click();
    await settle();
    await type(document.querySelector<HTMLInputElement>('[aria-label="Line 1 amount"]')!, "150");
    await type(document.querySelector<HTMLInputElement>('[aria-label="Line 1 description"]')!, "Extra valve");
    expect(document.querySelector('[data-testid="final-variance"]')?.textContent).toBe("Agreed $120 · Final $150 ($30 over)");
    const submit = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === "Mark complete") as HTMLButtonElement;
    submit.click();
    await settle();
    expect(spy.mock.calls[0][0].finalLines).toEqual([{ kind: "labor", description: "Extra valve", amount_cents: 15000 }]);
  });

  it("Mark complete is blocked until the completion photo rule is met, and warns on prices in notes", async () => {
    await show(jobView({ work_stage: "in_progress", my_action: "complete_work" }), kit({ need: "first" }));
    await click("Mark complete");
    await type("What fixed it?", "Fixed for $40");
    expect(text()).toContain("These notes look like they include a price.");
    const submit = [...document.querySelectorAll('[role="dialog"] button')].find((b) => b.textContent === "Mark complete") as HTMLButtonElement;
    expect(submit.disabled).toBe(true);
    expect(markup()).not.toMatch(NO_LANDLORD);
  });

  it("work completed: submitted, nothing to press", async () => {
    await show(jobView({ work_stage: "work_completed", my_action: null }));
    expect(text()).toContain("Submitted. The office will verify the work.");
    expect(hasButton("Mark complete")).toBe(false);
  });

  it("change-order offer on an authorized job shows Accept / Decline / Ask without Counter", async () => {
    await show(
      jobView({
        work_stage: "on_hold",
        hold_kind: "change_order",
        my_action: "respond_offer",
        my_offer: {
          ...workerView().my_offer!,
          offer_id: 99,
          status: "open",
          worker_amount_cents: 20500,
        },
      }),
    );
    expect(text()).toContain("Job offer");
    expect(text()).toContain("$205");
    expect(hasButton("Accept offer")).toBe(true);
    expect(hasButton("Decline")).toBe(true);
    expect(hasButton("Ask a question")).toBe(true);
    expect(hasButton("Counter")).toBe(false);
  });
});

describe("worker helpers", () => {
  it("offerState, lastCounterCents, finalLinesFrom, looksLikeMoney", () => {
    expect(offerState(null, NOW)).toBe("none");
    expect(offerState(workerView().my_offer, NOW)).toBe("pending");
    expect(lastCounterCents(workerView().my_offer!)).toBeNull();
    expect(finalLinesFrom([{ key: 1, kind: "labor", description: "", amount: "12.345" }])).toBeNull();
    expect(finalLinesFrom([{ key: 1, kind: "trip", description: " ", amount: "" }])).toEqual([]);
    expect(looksLikeMoney("about 40 dollars")).toBe(true);
    expect(looksLikeMoney("Replaced 2 washers")).toBe(false);
  });
});
