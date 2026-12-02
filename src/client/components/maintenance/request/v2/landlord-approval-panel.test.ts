/**
 * @vitest-environment happy-dom
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workflowApi, type LandlordWorkflowView } from "@/lib/maintenance-workflow";
import { LandlordApprovalPanel, approvalState } from "./landlord-approval-panel";
import {
  NOW,
  UUID,
  at,
  cleanup,
  click,
  dollarFigures,
  envelope,
  hasButton,
  landlordView,
  press,
  render,
  text,
  type,
  workOrder,
} from "./v2-test-utils";

let onChanged: ReturnType<typeof vi.fn>;
beforeEach(() => {
  onChanged = vi.fn(async () => undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function show(view: LandlordWorkflowView) {
  return render(createElement(LandlordApprovalPanel, { requestId: 10, order: workOrder(), view, onChanged, now: NOW }));
}

function approval(partial: Partial<NonNullable<LandlordWorkflowView["my_approval"]>> = {}) {
  return { ...landlordView().my_approval!, ...partial };
}

function inDialog(name: string): HTMLButtonElement {
  const b = [...document.querySelectorAll('[role="dialog"] button')].find((el) => el.textContent === name);
  if (!b) throw new Error(`dialog button ${name} missing`);
  return b as HTMLButtonElement;
}

describe("LandlordApprovalPanel", () => {
  it("awaiting you: price, scope, deadline and the four actions; only the landlord price renders", async () => {
    await show(landlordView({ visit: { visit_no: 1, window_start: at(2, 12), window_end: at(2, 17), status: "planned" } }));
    expect(text()).toContain("Awaiting you");
    expect(text()).toContain("Price$240");
    expect(text()).toContain("Replace the kitchen faucet cartridge.");
    expect(text()).toContain("Respond bytomorrow 4 pm");
    expect(text()).toContain("Wed 2 Dec · 12–5");
    for (const name of ["Approve $240", "Ask to reconsider", "Ask a question", "Reject"]) expect(hasButton(name)).toBe(true);
    expect(new Set(dollarFigures())).toEqual(new Set(["$240"]));
  });

  it("Approve sends the decision with the row version and a UUID key, then refetches", async () => {
    const spy = vi.spyOn(workflowApi, "mrLandlordDecide").mockResolvedValue(envelope("authorized"));
    await show(landlordView());
    await click("Approve $240");
    expect(spy.mock.calls[0][0]).toMatchObject({ approvalId: 77, decision: "approve", expectedVersion: 7 });
    expect(spy.mock.calls[0][0].idempotencyKey).toMatch(UUID);
    expect(onChanged).toHaveBeenCalledTimes(1);
  });

  it("Reject: reason optional", async () => {
    const spy = vi.spyOn(workflowApi, "mrLandlordDecide").mockResolvedValue(envelope());
    await show(landlordView());
    await click("Reject");
    await type("Reason", "Too expensive for now");
    await press(inDialog("Reject price"));
    expect(spy.mock.calls[0][0]).toMatchObject({ decision: "reject", note: "Too expensive for now", targetCents: null });
  });

  it("Ask to reconsider needs a target and a reason; sends cents", async () => {
    const spy = vi.spyOn(workflowApi, "mrLandlordDecide").mockResolvedValue(envelope());
    await show(landlordView());
    await click("Ask to reconsider");
    expect(text()).toContain("The price asked is $240.");
    expect(inDialog("Send request").disabled).toBe(true);
    await type("Price that would work", "200");
    expect(inDialog("Send request").disabled).toBe(true);
    await type("Why", "Got a lower quote");
    await click("Send request");
    expect(spy.mock.calls[0][0]).toMatchObject({ decision: "reconsider", targetCents: 20000, note: "Got a lower quote" });
  });

  it("Ask a question needs the question", async () => {
    const spy = vi.spyOn(workflowApi, "mrLandlordDecide").mockResolvedValue(envelope());
    await show(landlordView());
    await click("Ask a question");
    expect(inDialog("Send question").disabled).toBe(true);
    await type("Your question", "Which brand?");
    await click("Send question");
    expect(spy.mock.calls[0][0]).toMatchObject({ decision: "ask", note: "Which brand?" });
  });

  it("re-approval: diff from the previous approved price; only those two figures render", async () => {
    await show(landlordView({ my_approval: approval({ kind: "change_order", previous_approved_cents: 20000 }), work_stage: "on_hold" }));
    expect(text()).toContain("Re-approval needed");
    expect(document.querySelector('[data-testid="landlord-price-diff"]')?.textContent).toBe("Price changed from $200 to $240");
    expect(new Set(dollarFigures())).toEqual(new Set(["$240", "$200"]));
  });

  it("emergency ratification: Ratify and Dispute call mr_ratify_emergency", async () => {
    const spy = vi.spyOn(workflowApi, "mrRatifyEmergency").mockResolvedValue(envelope("authorized"));
    const view = landlordView({
      is_emergency: true,
      my_action: "ratify_emergency",
      my_approval: approval({ kind: "emergency_ratification", status: "emergency_pending_ratification", landlord_price_cents: 45000 }),
    });
    await show(view);
    expect(text()).toContain("Emergency work");
    expect(text()).toContain("we made the property safe right away");
    await click("Ratify");
    expect(spy.mock.calls[0][0]).toMatchObject({ approvalId: 77, decision: "ratify" });
    await click("Dispute");
    await type("What's wrong", "Was not an emergency");
    await press(inDialog("Dispute"));
    expect(spy.mock.calls[1][0]).toMatchObject({ decision: "dispute", note: "Was not an emergency" });
  });

  it.each([
    ["approved", "You approved this price"],
    ["rejected", "You rejected this price"],
    ["info_requested", "Question sent"],
    ["reconsideration_requested", "You asked for a different price"],
    ["expired", "This approval request expired"],
    ["withdrawn", "The office withdrew this request"],
    ["superseded", "This price was replaced by a newer one"],
    ["disputed", "You disputed the emergency work"],
  ] as const)("%s: state line, no decision buttons", async (status, line) => {
    await show(landlordView({ my_action: null, my_approval: approval({ status }) }));
    expect(text()).toContain(line);
    expect(hasButton("Approve $240")).toBe(false);
    expect(hasButton("Ratify")).toBe(false);
  });

  it("a pending approval past its expiry reads as expired", async () => {
    await show(landlordView({ my_approval: approval({ expires_at: at(0, 9) }) }));
    expect(text()).toContain("This approval request expired");
    expect(hasButton("Approve $240")).toBe(false);
  });

  it("no approval yet: the office is preparing a price; after approval the approved price shows", async () => {
    await show(landlordView({ my_action: null, my_approval: null }));
    expect(text()).toContain("The office is preparing a price.");
    cleanup();
    await show(landlordView({ my_action: null, my_approval: null, approved_price_cents: 24000, work_stage: "authorized" }));
    expect(text()).toContain("Approved price$240");
  });

  it("approvalState maps every status", () => {
    expect(approvalState(null, NOW)).toBe("none");
    expect(approvalState(approval({ status: "auto_approved_nte" }), NOW)).toBe("approved");
    expect(approvalState(approval({ status: "not_requested" }), NOW)).toBe("none");
    expect(approvalState(approval({ status: "ratified" }), NOW)).toBe("ratified");
  });
});
