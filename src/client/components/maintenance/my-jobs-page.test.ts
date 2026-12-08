import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  groupJobs,
  groupJobsWith,
  nextPendingJob,
  jobContextLine,
  jobNextStep,
  jobPath,
  sortJobs,
} from "@/components/maintenance/my-jobs-page";
import {
  RequestActionsPanel,
  workerCanHold,
  workerPrimaryAction,
  type RequestActionsPanelProps,
} from "@/components/maintenance/request/request-actions-panel";
import { sectionsForRole } from "@/components/maintenance/request/role-visibility";
import { defaultDirFor, nextSort, sortRequests } from "@/components/maintenance/request-list-sort";
import type { WorkOrder } from "@/types";

function job(partial: Partial<WorkOrder> = {}): WorkOrder {
  return {
    id: 10,
    title: "Kitchen faucet leaking",
    property_id: 1,
    unit_id: 1,
    tenant_id: 1,
    vendor_id: null,
    description: null,
    category: "Plumbing",
    priority: "normal",
    status: "scheduled",
    permission_to_enter: true,
    assigned_staff_id: 4,
    request_number: "MR-001000",
    scheduled_at: "2099-11-17",
    completed_at: null,
    worker_price: 42,
    landlord_price: null,
    notes: null,
    created_at: "2026-11-14T14:12:00.000Z",
    property_name: "Maple Court",
    unit_name: "1A",
    tenant_first_name: "Tina",
    tenant_last_name: "Renter",
    ...partial,
  };
}

describe("My Jobs routes to the one request page", () => {
  it("opens /maintenance/:id with the numeric id", () => {
    expect(jobPath(job({ id: 1006, request_number: "MR-001006" }))).toBe("/maintenance/1006");
  });

  it("writes the worker context line", () => {
    expect(jobContextLine(job())).toBe("Maple Court · Unit 1A · Tina Renter · OK to Enter if No One Is Home");
    expect(jobContextLine(job({ unit_name: null, permission_to_enter: false, tenant_first_name: null, tenant_last_name: null }))).toBe(
      "Maple Court · Shared Area",
    );
  });

  it("never repeats the status as the next step", () => {
    expect(jobNextStep(job({ scheduled_at: null }))).toBe("Not scheduled yet");
    expect(jobNextStep(job({ status: "on_hold", hold_reason: "Waiting for part" }))).toContain("Waiting for part");
  });

  it("sorts by scheduled date within sections, unscheduled last", () => {
    const a = job({ id: 1, scheduled_at: "2099-11-20" });
    const b = job({ id: 2, scheduled_at: "2099-11-18" });
    const c = job({ id: 3, scheduled_at: null });
    expect(sortJobs([a, b, c], { key: "scheduled", dir: "asc" }).map((o) => o.id)).toEqual([2, 1, 3]);
    expect(sortJobs([a, b, c], { key: "scheduled", dir: "desc" }).map((o) => o.id)).toEqual([1, 2, 3]);
    const urgent = job({ id: 4, priority: "urgent" });
    expect(sortJobs([a, urgent], { key: "priority", dir: "asc" })[0].id).toBe(4);
  });

  it("first click on a new column uses the shared default direction (Priority: highest first)", () => {
    // My jobs sorts through the shared table header (nextSort), not a forced "asc".
    expect(defaultDirFor("priority")).toBe("desc");
    expect(nextSort(null, "priority")).toEqual({ field: "priority", dir: "desc" });
    expect(nextSort({ field: "scheduled", dir: "asc" }, "priority")).toEqual({ field: "priority", dir: "desc" });
    const normal = job({ id: 1, priority: "normal" });
    const urgent = job({ id: 2, priority: "urgent" });
    const high = job({ id: 3, priority: "high" });
    expect(sortRequests([normal, urgent, high], nextSort(null, "priority")).map((o) => o.id)).toEqual([2, 3, 1]);
  });

  it("groups into sections in display order", () => {
    const now = new Date(2026, 10, 24, 12);
    const groups = groupJobs(
      [
        job({ id: 1, status: "in_progress" }),
        job({ id: 2, status: "scheduled", scheduled_at: "2099-01-01" }),
        job({ id: 3, status: "on_hold" }),
        job({ id: 4, status: "closed", completed_at: "2026-11-23T10:00:00.000Z" }),
      ],
      { key: "scheduled", dir: "asc" },
      now,
    );
    expect(groups.map((g) => g.label)).toEqual(["To Handle", "Upcoming", "On Hold", "Recently Completed"]);
  });

  it("self-claim on: puts an unaccepted pool offer under Available Jobs, not Upcoming", () => {
    const now = new Date(2026, 10, 24, 12);
    const groups = groupJobs(
      [
        job({ id: 1, status: "scheduled", scheduled_at: "2099-01-01" }),
        job({ id: 2, status: "open", assigned_staff_id: null, scheduled_at: "2099-01-02" }),
      ],
      { key: "scheduled", dir: "asc" },
      now,
      { offers: true },
    );
    expect(groups.map((g) => [g.label, g.items.map((o) => o.id)])).toEqual([
      ["Upcoming", [1]],
      ["Available Jobs", [2]],
    ]);
  });

  it("self-claim off (launch default): no Available Jobs section at all", () => {
    const now = new Date(2026, 10, 24, 12);
    const orders = [
      job({ id: 1, status: "scheduled", scheduled_at: "2099-01-01" }),
      job({ id: 2, status: "open", assigned_staff_id: null, scheduled_at: "2099-01-02" }),
    ];
    const groups = groupJobs(orders, { key: "scheduled", dir: "asc" }, now, { offers: false });
    expect(groups.map((g) => [g.label, g.items.map((o) => o.id)])).toEqual([["Upcoming", [1]]]);
    // The flag defaults to off.
    expect(groupJobs(orders, { key: "scheduled", dir: "asc" }, now).map((g) => g.label)).toEqual(["Upcoming"]);
  });

  it("an offer never names the tenant", () => {
    expect(jobContextLine(job({ status: "open", assigned_staff_id: null }))).toBe(
      "Maple Court · Unit 1A · OK to Enter if No One Is Home",
    );
  });
});

function panel(props: Partial<RequestActionsPanelProps> & Pick<RequestActionsPanelProps, "role">): string {
  return renderToStaticMarkup(
    createElement(RequestActionsPanel, {
      visibility: sectionsForRole(props.role),
      status: "Assigned",
      dbStatus: "scheduled",
      onChangeStatus: () => undefined,
      ...props,
    }),
  );
}

describe("actions panel", () => {
  it("worker: one advancing button per status, hold only while working", () => {
    expect(workerPrimaryAction("New")).toBeNull();
    expect(workerCanHold("Assigned")).toBe(true);
    expect(workerCanHold("On Hold")).toBe(false);

    const assigned = panel({ role: "maintenance", costLabel: "$42.00" });
    expect(assigned).toContain("Start work");
    expect(assigned).toContain("Put on hold");
    expect(assigned).toContain("$42.00");
    expect(assigned).not.toContain("Edit details");
    expect(assigned).not.toContain("Change status");

    const working = panel({ role: "maintenance", status: "In Progress", dbStatus: "in_progress" });
    expect(working).toContain("Mark Completed");
    expect(working).toContain("Not recorded");

    const held = panel({ role: "maintenance", status: "On Hold", dbStatus: "on_hold" });
    expect(held).toContain("Resume work");
    expect(held).not.toContain("Put on hold");

    const pooled = panel({ role: "maintenance", status: "New", dbStatus: "open" });
    expect(pooled).not.toContain("Start work");
    expect(pooled).toContain("isn’t assigned to you yet");

    const done = panel({ role: "maintenance", status: "Completed", dbStatus: "closed" });
    expect(done).not.toContain("Start work");
    expect(done).not.toContain("Mark Completed");
    expect(done).not.toContain("Put on hold");
  });

  it("admin New: Assign Technician and Schedule Visit first, Change status under it, tappable values, edit and delete", () => {
    const html = panel({
      role: "admin",
      status: "New",
      dbStatus: "open",
      onAssign: () => undefined,
      onEditVendor: () => undefined,
      onEditCost: () => undefined,
      onEdit: () => undefined,
      onDelete: () => undefined,
    });
    expect(html.indexOf("Assign Technician and Schedule Visit")).toBeGreaterThan(-1);
    expect(html.indexOf("Change status")).toBeGreaterThan(html.indexOf("Assign Technician and Schedule Visit"));
    expect(html).toContain("None");
    expect(html).toContain("Select Vendor");
    expect(html).toContain("Not recorded");
    expect(html).toContain("Add Amounts");
    expect(html).toContain("Edit details");
    expect(html).toContain("Delete");
    // Only one "Change status" control: no select, no extra status buttons.
    expect(html).not.toContain("<select");
    expect(html).not.toContain("Start work");
  });

  it("admin with values: Select Vendor and Edit links", () => {
    const html = panel({
      role: "admin",
      status: "In Progress",
      dbStatus: "in_progress",
      vendorLabel: "Acme Plumbing",
      costLabel: "Technician Pay $42.00 · Landlord Price $55.00",
      onEditVendor: () => undefined,
      onEditCost: () => undefined,
    });
    expect(html).not.toContain("Assign Technician and Schedule Visit");
    expect(html).toContain("Change status");
    expect(html).toContain("Acme Plumbing");
    expect(html).toContain(">Select Vendor<");
    expect(html).toContain("Technician Pay $42.00 · Landlord Price $55.00");
    expect(html).toContain(">Edit<");
  });

  it("tenant and landlord: no panel", () => {
    expect(panel({ role: "tenant" })).toBe("");
    expect(panel({ role: "landlord" })).toBe("");
  });
});


describe("mobile jobs summaries", () => {
  const now = new Date(2026, 10, 24, 12);

  it("counts all completed jobs before the mobile preview while preserving the desktop cap", () => {
    const orders = Array.from({ length: 9 }, (_, i) => job({ id: i + 1, status: "closed", completed_at: `2026-11-${String(10 + i).padStart(2, "0")}T10:00:00Z` }));
    const full = groupJobsWith(orders, items => [...items], now, { completedLimit: Infinity });
    expect(full[0].label).toBe("Recently Completed");
    expect(full[0].items).toHaveLength(9);
    expect(full[0].items.slice(0, 3).map(order => order.id)).toEqual([9, 8, 7]);
    expect(groupJobs(orders, { key: "scheduled", dir: "asc" }, now)[0].items).toHaveLength(5);
  });

  it("keeps offers out of actionable counts and keeps overdue/unscheduled work in To Handle", () => {
    const groups = groupJobsWith([
      job({ id: 1, scheduled_at: "2026-11-23" }),
      job({ id: 2, scheduled_at: null }),
      job({ id: 3, scheduled_at: "2026-11-25", status: "in_progress" }),
      job({ id: 4, scheduled_at: "2026-11-25" }),
      job({ id: 5, status: "on_hold" }),
      job({ id: 6, status: "open", assigned_staff_id: null }),
    ], items => [...items], now, { offers: false, completedLimit: Infinity });
    expect(groups.map(group => [group.label, group.items.length])).toEqual([
      ["To Handle", 3], ["Upcoming", 1], ["On Hold", 1],
    ]);
  });

  it("selects today's pending visit before tomorrow and excludes missed, held, completed and offered work", () => {
    const at = (day: number, hour: number) => new Date(2026, 10, day, hour).toISOString();
    const today = job({ id: 1, scheduled_at: at(24, 14), scheduled_end_at: at(24, 17) });
    const tomorrow = job({ id: 2, scheduled_at: at(25, 8) });
    const excluded = [
      job({ id: 3, scheduled_at: at(24, 8), scheduled_end_at: at(24, 11) }),
      job({ id: 4, scheduled_at: at(24, 13), status: "on_hold" }),
      job({ id: 5, scheduled_at: at(24, 13), status: "closed" }),
      job({ id: 6, scheduled_at: at(24, 13), status: "open", assigned_staff_id: null }),
      job({ id: 7, scheduled_at: null }),
    ];
    expect(nextPendingJob([tomorrow, ...excluded, today], now)?.id).toBe(1);
    expect(nextPendingJob(excluded, now)).toBeUndefined();
  });

  it("counts the visit already in progress as the next visit", () => {
    const at = (day: number, hour: number) => new Date(2026, 10, day, hour).toISOString();
    const onSite = job({ id: 8, scheduled_at: at(24, 9), scheduled_end_at: at(24, 11), status: "in_progress" });
    const later = job({ id: 1, scheduled_at: at(24, 14), scheduled_end_at: at(24, 17) });
    const tomorrow = job({ id: 2, scheduled_at: at(25, 8) });
    expect(nextPendingJob([tomorrow, later, onSite], now)?.id).toBe(8);
  });
});
