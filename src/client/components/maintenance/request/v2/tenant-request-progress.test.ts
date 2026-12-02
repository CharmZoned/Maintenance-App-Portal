/**
 * @vitest-environment happy-dom
 */
import { createElement, useMemo } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workflowApi } from "@/lib/maintenance-workflow";
import { MAX_TRACKED, TenantRequestProgress, sortProgress, trackedOrderIds, useTenantWorkflows } from "./tenant-request-progress";
import { cleanup, markup, render, tenantView, text, workOrder } from "./v2-test-utils";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

function Harness({ enabled }: { enabled: boolean }) {
  const orders = useMemo(
    () => [
      workOrder({ id: 1, title: "Leak", request_number: "MR-1", created_at: "2026-11-20T10:00:00Z" }),
      workOrder({ id: 2, title: "Window", request_number: "MR-2", created_at: "2026-11-21T10:00:00Z" }),
      workOrder({ id: 3, title: "Old confirmed", status: "closed", tenant_fix_response: "confirmed" }),
      workOrder({ id: 4, title: "Finished heater", request_number: "MR-4", status: "closed", created_at: "2026-11-22T10:00:00Z" }),
      workOrder({ id: 5, title: "Already closed", request_number: "MR-5", status: "closed", created_at: "2026-11-19T10:00:00Z" }),
    ],
    [],
  );
  const views = useTenantWorkflows(orders, enabled);
  const items = orders.flatMap((order) => {
    const view = views.get(order.id);
    return view ? [{ order, view }] : [];
  });
  return createElement(TenantRequestProgress, { items, onOpen: () => undefined, hrefFor: (o) => `/maintenance/${o.id}` });
}

describe("tenant request progress", () => {
  it("reads open and unconfirmed completed requests, keeps non-terminal v2 views, shows confirm_fix chip, money-free", async () => {
    const spy = vi.spyOn(workflowApi, "getRequestWorkflow").mockImplementation(async (id) => {
      if (id === 1) return { request_id: 1, workflow_version: 1 };
      if (id === 2) return tenantView({ request_id: 2, my_action: "answer_info" });
      if (id === 4) return tenantView({ request_id: 4, work_stage: "work_completed", my_action: "confirm_fix" });
      return tenantView({ request_id: 5, work_stage: "closed", my_action: null, waiting_on: null });
    });
    await render(createElement(Harness, { enabled: true }));
    expect(spy.mock.calls.map((c) => c[0])).toEqual([1, 2, 4, 5]);
    expect(text()).toContain("What's happening");
    expect(text()).toContain("#MR-2 · Reviewing");
    expect(text()).toContain("We need a few more details");
    expect(text()).toContain("#MR-4 · Completed");
    expect(text()).toContain("Is it fixed?");
    expect(text()).not.toContain("Leak");
    expect(text()).not.toContain("Old confirmed");
    expect(text()).not.toContain("Already closed");
    expect(markup()).not.toMatch(/\$|price|cost|landlord|owner|approv/i);
  });

  it("caps tracked requests at MAX_TRACKED and skips confirmed closed rows", () => {
    const many = Array.from({ length: MAX_TRACKED + 10 }, (_, idx) =>
      workOrder({
        id: idx + 1,
        status: idx % 3 === 0 ? "closed" : "open",
        tenant_fix_response: idx === 0 ? "confirmed" : null,
      }),
    );
    const ids = trackedOrderIds(many);
    expect(ids).toHaveLength(MAX_TRACKED);
    expect(ids).not.toContain(1);
    expect(ids).toContain(4);
  });

  it("flag off: no calls, nothing rendered", async () => {
    const spy = vi.spyOn(workflowApi, "getRequestWorkflow");
    await render(createElement(Harness, { enabled: false }));
    expect(spy).not.toHaveBeenCalled();
    expect(text()).toBe("");
  });

  it("requests needing the tenant come first", () => {
    const a = { order: workOrder({ id: 1, created_at: "2026-11-25T00:00:00Z" }), view: tenantView() };
    const b = { order: workOrder({ id: 2, created_at: "2026-11-20T00:00:00Z" }), view: tenantView({ my_action: "confirm_fix", work_stage: "work_completed" }) };
    expect(sortProgress([a, b]).map((i) => i.order.id)).toEqual([2, 1]);
  });
});
