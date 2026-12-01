/**
 * @vitest-environment happy-dom
 */
import { createElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AdminWorkflowView } from "@/lib/maintenance-workflow";
import { actorLabel, deadlineFor } from "./next-action";
import { WORKFLOW_SLOT_ID, WorkflowSlot } from "./workflow-slot";
import { NOW, cleanup, landlordView, render, tenantView, text, workOrder, workerView } from "./v2-test-utils";

afterEach(() => cleanup());

const adminView = {
  ...tenantView(),
  viewer_role: "admin",
  current_version_id: null,
  approved_version_id: null,
  info_requested_from: null,
  emergency: null,
  versions: [],
  offers: [],
  approvals: [],
  change_orders: [],
  events: [],
  markup_rule: null,
} as unknown as AdminWorkflowView;

describe("WorkflowSlot", () => {
  it.each([
    ["worker", workerView(), "Job offer"],
    ["landlord", landlordView(), "Approval"],
    ["tenant", tenantView(), "Progress"],
  ] as const)("%s view → its panel", async (_role, view, heading) => {
    await render(createElement(WorkflowSlot, { requestId: 10, order: workOrder(), view, onChanged: vi.fn(), now: NOW }));
    expect(document.getElementById(WORKFLOW_SLOT_ID)?.querySelector("h2")?.textContent).toBe(heading);
  });

  it("admin view → the admin panel (owned by WS-4b-admin)", async () => {
    await render(createElement(WorkflowSlot, { requestId: 10, order: workOrder(), view: adminView, onChanged: vi.fn() }));
    expect(document.getElementById(WORKFLOW_SLOT_ID)).not.toBeNull();
    expect(text()).not.toContain("Job offer");
  });
});

describe("next-action helpers", () => {
  it("actor chip words stay role-safe", () => {
    expect(actorLabel(tenantView({ waiting_on: "worker" }), "wait")).toBe("Technician");
    expect(actorLabel(workerView({ waiting_on: "office" }), "wait")).toBe("Office");
    expect(actorLabel({ viewer_role: "admin", waiting_on: "landlord" }, "wait")).toBe("Landlord");
    expect(actorLabel({ viewer_role: "tenant", waiting_on: "landlord" as never }, "wait")).toBe("Office");
    expect(actorLabel(tenantView(), "act")).toBe("Your turn");
  });

  it("deadline comes from the viewer's own offer or approval", () => {
    expect(deadlineFor(workerView())).toBe(workerView().my_offer!.expires_at);
    expect(deadlineFor(workerView({ my_action: null }))).toBeNull();
    expect(deadlineFor(landlordView())).toBe(landlordView().my_approval!.expires_at);
    expect(deadlineFor(tenantView())).toBeNull();
  });
});
