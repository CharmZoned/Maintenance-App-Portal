/**
 * @vitest-environment happy-dom
 */
import { createElement, useMemo } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workflowApi } from "@/lib/maintenance-workflow";
import { TenantRequestProgress, sortProgress, trackedRequestIds, useTenantWorkflows } from "./tenant-request-progress";
import { cleanup, markup, render, tenantView, text, workOrder } from "./v2-test-utils";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const recently = () => new Date(Date.now() - 2 * 24 * 3600 * 1000).toISOString();

function Harness({ enabled, extra = [] }: { enabled: boolean; extra?: ReturnType<typeof workOrder>[] }) {
  const orders = useMemo(
    () => [
      workOrder({ id: 1, title: "Leak", request_number: "MR-1", created_at: "2026-11-20T10:00:00Z" }),
      workOrder({ id: 2, title: "Window", request_number: "MR-2", created_at: "2026-11-21T10:00:00Z" }),
      workOrder({ id: 3, title: "Old", status: "closed" }),
      ...extra,
    ],
    [extra],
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

  it("completed work the tenant has not confirmed is read too, and shown only while work_completed (review r2 minor 9)", async () => {
    const extra = [
      workOrder({ id: 4, title: "Tap fixed", request_number: "MR-4", status: "closed", completed_at: recently() }),
      workOrder({ id: 5, title: "Closed by office", request_number: "MR-5", status: "closed", completed_at: recently() }),
      workOrder({ id: 6, title: "Confirmed", status: "closed", completed_at: recently(), tenant_fix_response: "confirmed" }),
    ];
    const spy = vi.spyOn(workflowApi, "getRequestWorkflow").mockImplementation(async (id) =>
      id === 4
        ? tenantView({ request_id: 4, work_stage: "work_completed", my_action: "confirm_fix", waiting_on: null })
        : id === 5
          ? tenantView({ request_id: 5, work_stage: "closed", my_action: null, waiting_on: null })
          : { request_id: id, workflow_version: 1 },
    );
    await render(createElement(Harness, { enabled: true, extra }));
    expect(spy.mock.calls.map((c) => c[0])).toEqual([1, 2, 4, 5]);
    expect(text()).toContain("Tap fixed");
    expect(text()).not.toContain("Closed by office");
  });

  it("caps the reads: open first, then a few recent completed ones", () => {
    const open = Array.from({ length: 30 }, (_, i) => workOrder({ id: i + 1 }));
    const done = Array.from({ length: 15 }, (_, i) => workOrder({ id: 100 + i, status: "closed", completed_at: recently() }));
    expect(trackedRequestIds(open, Date.now()).ids).toHaveLength(25);
    const few = trackedRequestIds([...open.slice(0, 3), ...done], Date.now());
    expect(few.ids).toHaveLength(13);
    expect(few.completed.size).toBe(10);
    const stale = workOrder({ id: 200, status: "closed", completed_at: "2020-01-01T00:00:00Z" });
    expect(trackedRequestIds([stale], Date.now()).ids).toEqual([]);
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
