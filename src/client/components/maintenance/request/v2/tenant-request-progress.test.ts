/**
 * @vitest-environment happy-dom
 */
import { createElement, useMemo } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workflowApi } from "@/lib/maintenance-workflow";
import { TenantRequestProgress, sortProgress, useTenantWorkflows } from "./tenant-request-progress";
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
      workOrder({ id: 3, title: "Old", status: "closed" }),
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
  it("reads open requests only, keeps v2 answers, shows stage + chip, money-free", async () => {
    const spy = vi.spyOn(workflowApi, "getRequestWorkflow").mockImplementation(async (id) =>
      id === 1 ? { request_id: 1, workflow_version: 1 } : tenantView({ request_id: 2, my_action: "answer_info" }),
    );
    await render(createElement(Harness, { enabled: true }));
    expect(spy.mock.calls.map((c) => c[0])).toEqual([1, 2]);
    expect(text()).toContain("What's happening");
    expect(text()).toContain("#MR-2 · Reviewing");
    expect(text()).toContain("We need a few more details");
    expect(text()).not.toContain("Leak");
    expect(markup()).not.toMatch(/\$|price|cost|landlord|owner|approv/i);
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
