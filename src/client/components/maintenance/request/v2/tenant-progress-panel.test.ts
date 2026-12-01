/**
 * @vitest-environment happy-dom
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TENANT_ACTIONS,
  TENANT_WAITING_ON,
  WORK_STAGES,
  workflowApi,
  type TenantWorkflowView,
} from "@/lib/maintenance-workflow";
import { TenantProgressPanel, tenantWhoLine } from "./tenant-progress-panel";
import { WorkflowNextAction } from "./next-action";
import {
  NOW,
  at,
  cleanup,
  click,
  envelope,
  hasButton,
  markup,
  press,
  render,
  tenantView,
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

const FORBIDDEN = /\$|price|cost|landlord|owner|approv/i;

async function show(view: TenantWorkflowView, workerName: string | null = "Sam Fixit") {
  return render(
    createElement("div", null, [
      createElement(WorkflowNextAction, { key: "banner", view, onCta: () => undefined, now: NOW }),
      createElement(TenantProgressPanel, {
        key: "panel",
        requestId: 10,
        order: workOrder(),
        view,
        onChanged,
        workerName,
        now: NOW,
      }),
    ]),
  );
}

describe("TenantProgressPanel: no money, no owner, no approval, for every stage", () => {
  const cases: TenantWorkflowView[] = [];
  for (const work_stage of WORK_STAGES) {
    for (const waiting_on of [...TENANT_WAITING_ON, null]) {
      for (const my_action of [...TENANT_ACTIONS, null]) {
        for (const hold_kind of work_stage === "on_hold" ? (["parts", "access", "change_order", "other"] as const) : [null]) {
          cases.push(
            tenantView({
              work_stage,
              waiting_on,
              my_action,
              hold_kind,
              is_emergency: work_stage === "authorized",
              visit: { visit_no: 1, window_start: at(1, 8), window_end: at(1, 12), status: "planned" },
            }),
          );
        }
      }
    }
  }

  it.each(cases.map((c) => [`${c.work_stage}/${c.waiting_on}/${c.my_action}/${c.hold_kind}`, c] as const))(
    "%s",
    async (_label, view) => {
      await show(view);
      expect(markup()).not.toMatch(FORBIDDEN);
    },
  );

  it("the withdraw dialog is money-free too", async () => {
    await show(tenantView({ work_stage: "submitted" }));
    await click("Withdraw request");
    expect(markup()).not.toMatch(FORBIDDEN);
  });
});

describe("TenantProgressPanel", () => {
  it("stepper marks done / current steps; reviewing shows the office line and Withdraw", async () => {
    await show(tenantView());
    const items = [...document.querySelectorAll('ol[aria-label="Request progress"] li')];
    expect(items.map((li) => li.textContent?.replace(/^\d/, ""))).toEqual([
      "Reported (done)",
      "Reviewing (current step)",
      "Scheduled",
      "In progress",
      "Completed",
      "Your check",
    ]);
    expect(items[1].getAttribute("aria-current")).toBe("step");
    expect(text()).toContain("Our office is on it.");
    expect(hasButton("Withdraw request")).toBe(true);
  });

  it("the technician's name only once authorized", async () => {
    await show(tenantView({ work_stage: "reviewing", waiting_on: "office" }));
    expect(text()).not.toContain("Sam Fixit");
    cleanup();
    await show(tenantView({ work_stage: "in_progress", waiting_on: "worker" }));
    expect(text()).toContain("Sam Fixit, your technician, is on it.");
    expect(hasButton("Withdraw request")).toBe(false);
    expect(tenantWhoLine(tenantView({ work_stage: "submitted", waiting_on: "worker" }), "Sam Fixit")).toBe(
      "Your technician is on it.",
    );
  });

  it("scheduled shows the visit window", async () => {
    await show(
      tenantView({
        work_stage: "scheduled",
        waiting_on: "worker",
        visit: { visit_no: 1, window_start: at(1, 8), window_end: at(1, 12), status: "planned" },
      }),
    );
    expect(text()).toContain("Tue 1 Dec · 8–12");
  });

  it("on hold reads paused; cancelled greys the stepper", async () => {
    await show(tenantView({ work_stage: "on_hold", hold_kind: "parts", waiting_on: "worker" }));
    expect(text()).toContain("Paused for now");
    cleanup();
    await show(tenantView({ work_stage: "cancelled", waiting_on: null }));
    expect(text()).toContain("This request was cancelled.");
  });

  it("answer_info: answers through mr_provide_info", async () => {
    const spy = vi.spyOn(workflowApi, "mrProvideInfo").mockResolvedValue(envelope());
    await show(tenantView({ my_action: "answer_info" }));
    expect(text()).toContain("Their question is in the updates below.");
    await type("Your answer", "The leak is under the sink");
    await click("Send answer");
    expect(spy.mock.calls[0][0]).toMatchObject({ requestId: 10, answer: "The leak is under the sink", expectedVersion: 7 });
    expect(onChanged).toHaveBeenCalled();
  });

  it("Withdraw calls mr_cancel with tenant_withdrew", async () => {
    const spy = vi.spyOn(workflowApi, "mrCancel").mockResolvedValue(envelope("cancelled"));
    await show(tenantView({ work_stage: "submitted" }));
    await click("Withdraw request");
    await type("Why", "Fixed it myself");
    const confirm = [...document.querySelectorAll('[role="dialog"] button')].find(
      (b) => b.textContent === "Withdraw request",
    ) as HTMLButtonElement;
    await press(confirm);
    expect(spy.mock.calls[0][0]).toMatchObject({
      requestId: 10,
      cancelCode: "tenant_withdrew",
      note: "Fixed it myself",
      expectedVersion: 7,
    });
  });

  it("the banner for confirm_fix has no CTA (the fix check card has the buttons)", async () => {
    await show(tenantView({ work_stage: "work_completed", my_action: "confirm_fix", waiting_on: null }));
    const banner = document.querySelector('[role="status"]')!;
    expect(banner.textContent).toContain("Is it fixed?");
    expect(banner.querySelector("button")).toBeNull();
  });
});
