/**
 * @vitest-environment happy-dom
 */
/**
 * RequestDetailPage with maintenance workflow v2 (FEATURES.maintenanceV2).
 *
 * - Flag off: no workflow call at all (the v1 fingerprint suites cover the markup).
 * - Flag on, v1 request: the page is byte-identical to the flag-off page.
 * - Flag on, v2 request: banner + role card; the legacy controls v2 replaces are gone;
 *   a successful v2 action reloads both the request and the workflow view.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppContext } from "@/context";
import { FEATURES } from "@/lib/feature-flags";
import type { StaffMember } from "@/lib/data";
import { WorkflowError, workflowApi, type RequestWorkflow } from "@/lib/maintenance-workflow";
import type { WorkOrder } from "@/types";
import { envelope, landlordView, tenantView, workerView as baseWorkerView } from "./request/v2/v2-test-utils";

// The page runs on the real clock: keep the offer open whatever today is.
const workerView = () => {
  const view = baseWorkerView();
  return { ...view, my_offer: { ...view.my_offer!, expires_at: "2099-01-01T00:00:00.000Z" } };
};

vi.mock("@/lib/data", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/data")>();
  return { ...actual, listUserAccounts: async () => [] };
});

const { RequestDetailPage } = await import("@/components/maintenance/request-detail-page");

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

type Role = "admin" | "tenant" | "landlord" | "maintenance";

function order(partial: Partial<WorkOrder> = {}): WorkOrder {
  return {
    id: 10,
    title: "Kitchen faucet leaking",
    property_id: 1,
    unit_id: 1,
    tenant_id: 1,
    vendor_id: null,
    description: "Drips constantly.",
    category: "Plumbing",
    priority: "high",
    status: "scheduled",
    permission_to_enter: true,
    assigned_staff_id: 4,
    request_number: "MR-001000",
    scheduled_at: "2026-12-01T13:00:00.000Z",
    scheduled_end_at: "2026-12-01T17:00:00.000Z",
    completed_at: null,
    worker_price: 42,
    landlord_price: 55,
    notes: null,
    created_at: "2026-11-14T14:12:00.000Z",
    property_name: "Maple Court",
    unit_name: "1A",
    tenant_first_name: "Tina",
    tenant_last_name: "Renter",
    ...partial,
  };
}

const staff: StaffMember[] = [
  { id: 4, first_name: "Sam", last_name: "Fixit", email: "sam@example.test", job_title: null, gets_request_alerts: false },
];

let log: string[];
let current: WorkOrder;
let host: HTMLDivElement;
let root: Root;

function fakeApp(role: Role) {
  const rec =
    <T>(name: string, result: () => T) =>
    async () => {
      log.push(`app.${name}`);
      return result();
    };
  return {
    isAdmin: role === "admin",
    isTenant: role === "tenant",
    isLandlord: role === "landlord",
    canEditWorkOrders: role === "admin" || role === "maintenance",
    canAcceptAndSchedule: role === "admin",
    vendors: [],
    setNotice: () => undefined,
    getWorkOrder: rec("getWorkOrder", () => current),
    getAvailableJobLocation: rec("getAvailableJobLocation", () => null),
    listMaintenancePhotos: rec("listMaintenancePhotos", () => []),
    listMaintenanceComments: rec("listMaintenanceComments", () => []),
    listMaintenanceStatusHistory: rec("listMaintenanceStatusHistory", () => []),
    listStaff: rec("listStaff", () => staff),
    updateWorkOrder: rec("updateWorkOrder", () => undefined),
    deleteWorkOrder: rec("deleteWorkOrder", () => undefined),
    uploadMaintenancePhoto: rec("uploadMaintenancePhoto", () => undefined),
    addMaintenanceComment: rec("addMaintenanceComment", () => undefined),
    acceptMaintenanceRequest: rec("acceptMaintenanceRequest", () => undefined),
  };
}

beforeEach(() => {
  log = [];
  current = order();
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  FEATURES.maintenanceV2 = false;
  vi.restoreAllMocks();
});

async function settle() {
  for (let i = 0; i < 6; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function mount(role: Role, viewerStaffId: number | null = null) {
  await act(async () => {
    root.render(
      createElement(
        AppContext.Provider,
        { value: fakeApp(role) as never },
        createElement(RequestDetailPage, { id: 10, navigate: () => undefined, viewerStaffId }),
      ),
    );
  });
  await settle();
}

function normalizeIds(html: string): string {
  const seen = new Map<string, string>();
  return html.replace(/«[^»]+»|_r_[0-9a-z]+_|:r[0-9a-z]+:/g, (token) => {
    let next = seen.get(token);
    if (!next) {
      next = `«id${seen.size}»`;
      seen.set(token, next);
    }
    return next;
  });
}

function buttonTexts(): string[] {
  return [...host.querySelectorAll("button")].map((b) => b.textContent?.trim() ?? "");
}

function spyWorkflow(view: RequestWorkflow | Error) {
  return vi.spyOn(workflowApi, "getRequestWorkflow").mockImplementation(async () => {
    log.push("workflow.getRequestWorkflow");
    if (view instanceof Error) throw view;
    return view;
  });
}

describe("flag off", () => {
  it("makes no workflow call", async () => {
    const spy = spyWorkflow(workerView());
    await mount("admin");
    expect(spy).not.toHaveBeenCalled();
    expect(buttonTexts()).toContain("Change status");
  });
});

describe("flag on, v1 request", () => {
  it.each(["admin", "maintenance", "tenant", "landlord"] as const)(
    "%s: page markup is byte-identical to the flag-off page",
    async (role) => {
      const staffId = role === "maintenance" ? 4 : null;
      await mount(role, staffId);
      const off = normalizeIds(host.innerHTML);
      act(() => root.unmount());
      root = createRoot(host);
      FEATURES.maintenanceV2 = true;
      const spy = spyWorkflow({ request_id: 10, workflow_version: 1 });
      await mount(role, staffId);
      expect(spy).toHaveBeenCalledWith(10);
      expect(normalizeIds(host.innerHTML)).toBe(off);
    },
  );
});

describe("flag on, v2 request", () => {
  beforeEach(() => {
    FEATURES.maintenanceV2 = true;
  });

  it("admin: banner shows; Change status / Assign / Cost are gone; Edit and Delete stay", async () => {
    current = order({ status: "open", assigned_staff_id: null });
    const adminView = {
      ...tenantView({ work_stage: "submitted", waiting_on: null }),
      viewer_role: "admin",
      my_action: "triage",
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
    } as unknown as RequestWorkflow;
    spyWorkflow(adminView);
    await mount("admin");
    const buttons = buttonTexts();
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Triage this request");
    expect(buttons).not.toContain("Change status");
    expect(buttons).not.toContain("Assign and schedule");
    expect(host.textContent).not.toContain("Cost");
    expect(buttons, buttons.join("|")).toEqual(expect.arrayContaining(["Edit details", "Delete"]));
    expect(document.getElementById("request-workflow")).not.toBeNull();
  });

  it("worker: offer card replaces the legacy actions; Accept reloads request and workflow", async () => {
    current = order({ status: "open", assigned_staff_id: null });
    spyWorkflow(workerView());
    const respond = vi.spyOn(workflowApi, "mrWorkerRespond").mockResolvedValue(envelope());
    await mount("maintenance", 4);
    const buttons = buttonTexts();
    expect(buttons).toContain("Accept offer");
    expect(buttons).not.toContain("Start work");
    expect(buttons).not.toContain("Accept job");
    expect(host.querySelector('aside[aria-label="Actions"]')).toBeNull();
    expect(host.querySelector('[role="status"]')?.textContent).toContain("New job offer");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("Respond by");
    log.length = 0;
    const accept = [...host.querySelectorAll("button")].find((b) => b.textContent === "Accept offer")!;
    await act(async () => accept.click());
    await settle();
    expect(respond).toHaveBeenCalledTimes(1);
    expect(log).toEqual(expect.arrayContaining(["app.getWorkOrder", "workflow.getRequestWorkflow"]));
    // Only the worker's own amount (the legacy worker price is hidden on v2 rows).
    const figures = [...(host.textContent ?? "").matchAll(/\$[\d,.]+/g)].map((m) => m[0]);
    expect(new Set(figures)).toEqual(new Set(["$120"]));
  });

  it("worker: the banner CTA focuses the workflow card", async () => {
    current = order({ status: "open", assigned_staff_id: null });
    spyWorkflow(workerView());
    await mount("maintenance", 4);
    const cta = [...host.querySelectorAll('[role="status"] button')].find((b) => b.textContent === "Review offer")!;
    await act(async () => (cta as HTMLButtonElement).click());
    expect(document.activeElement?.id).toBe("request-workflow");
  });

  it("landlord: approval card with only the landlord price", async () => {
    current = order({ status: "open", assigned_staff_id: null, landlord_price: null, worker_price: null });
    spyWorkflow(landlordView());
    await mount("landlord");
    expect(host.textContent).toContain("A repair price needs your approval");
    const figures = [...(host.textContent ?? "").matchAll(/\$[\d,.]+/g)].map((m) => m[0]);
    expect(new Set(figures)).toEqual(new Set(["$240"]));
  });

  it("tenant: progress card; the workflow card and banner are money-free", async () => {
    current = order({ worker_price: null, landlord_price: null });
    spyWorkflow(tenantView({ work_stage: "scheduled", waiting_on: "worker" }));
    await mount("tenant");
    const card = document.getElementById("request-workflow")!;
    const banner = host.querySelector('[role="status"]')!;
    expect(card.textContent).toContain("Sam Fixit, your technician, is on it.");
    for (const el of [card, banner]) expect(el.outerHTML).not.toMatch(/\$|price|cost|landlord|owner|approv/i);
  });

  it("workflow view fails: warning banner with Retry, legacy controls stay hidden until it loads", async () => {
    const spy = spyWorkflow(new WorkflowError({ kind: "network", message: "offline" }));
    await mount("admin");
    expect(host.querySelector('[role="status"]')?.textContent).toContain("We couldn't load the next step");
    expect(buttonTexts()).not.toContain("Change status");
    spy.mockResolvedValue({ request_id: 10, workflow_version: 1 });
    const retry = [...host.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Retry")!;
    await act(async () => retry.click());
    await settle();
    expect(buttonTexts()).toContain("Change status");
  });
});
