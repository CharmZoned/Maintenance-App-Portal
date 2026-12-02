/**
 * @vitest-environment happy-dom
 */
/**
 * The admin "Needs action (v2)" queue: rows, filters, states, and how the
 * staff maintenance list shows it (only when the server has v2 rows, the
 * flag being off in tests).
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppContext } from "@/context";
import type { AdminQueueRow } from "@/lib/maintenance-workflow";
import type { WorkOrder } from "@/types";
import { fail, fakeServer, okData, settle, type FakeServer } from "../request/v2/admin/admin-panel.test-kit";

const holder = vi.hoisted(() => ({ server: null as null | { api: unknown } }));

vi.mock("@/lib/maintenance-workflow", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/maintenance-workflow")>();
  return {
    ...actual,
    // The page imports `workflowApi`; route it to the test's fake server.
    workflowApi: new Proxy({} as typeof actual.workflowApi, {
      get: (_t, prop) => (holder.server!.api as Record<string | symbol, unknown>)[prop],
    }),
  };
});

const { AdminV2Queue, queueRowAction } = await import("./admin-v2-queue");
const { MaintenancePage } = await import("../maintenance-page");

function row(partial: Partial<AdminQueueRow> = {}): AdminQueueRow {
  return {
    request_id: 12,
    request_number: "MR-001000",
    title: "Kitchen faucet leaking",
    work_stage: "reviewing",
    my_action: "review_worker_response",
    waiting_on: "office",
    priority: "high",
    is_emergency: false,
    current_landlord_price_cents: 24000,
    markup_flag: "above_35",
    updated_at: "2026-12-01T10:00:00Z",
    ...partial,
  };
}

let server: FakeServer;
let host: HTMLDivElement;
let root: Root;

beforeEach(() => {
  server = fakeServer();
  holder.server = server;
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  document.body.innerHTML = "";
  window.history.replaceState(null, "", "/");
});

async function render(el: ReturnType<typeof createElement>) {
  await act(async () => root.render(el));
  await settle();
}

function buttonByText(label: string): HTMLButtonElement {
  const b = [...document.querySelectorAll("button")].find((x) => x.textContent?.trim() === label);
  if (!b) throw new Error(`button ${label} missing`);
  return b;
}

async function press(label: string) {
  await act(async () => buttonByText(label).click());
  await settle();
}

describe("AdminV2Queue", () => {
  it("lists rows with the next-action copy, price, flag chip and a link back to the queue", async () => {
    server.reply("admin_workflow_queue", okData([row(), row({ request_id: 13, title: "No heat", is_emergency: true, my_action: null, waiting_on: "landlord", markup_flag: "in_band" })]));
    const opened: string[] = [];
    await render(createElement(AdminV2Queue, { api: server.api, listPath: "/maintenance?view=v2", onOpen: (h: string) => opened.push(h) }));
    expect(server.calls[0]).toEqual({ fn: "admin_workflow_queue", args: { p_filter: "needs_office" } });
    const links = [...host.querySelectorAll("a")];
    expect(links).toHaveLength(2);
    expect(links[0].getAttribute("href")).toBe("/maintenance/12?from=%2Fmaintenance%3Fview%3Dv2");
    expect(links[0].textContent).toContain("The worker responded to the offer");
    expect(links[0].textContent).toContain("$240.00");
    expect(links[0].querySelector('[data-flag="above_35"]')?.getAttribute("data-tone")).toBe("highlight");
    expect(links[0].textContent).toContain("High");
    expect(links[1].textContent).toContain("Emergency");
    expect(links[1].textContent).toContain("Waiting for the landlord");
    await act(async () => links[0].click());
    expect(opened).toEqual(["/maintenance/12?from=%2Fmaintenance%3Fview%3Dv2"]);
  });

  it("refetches per filter and shows a filtered empty state", async () => {
    server.reply("admin_workflow_queue", okData([row()]), okData([]));
    await render(createElement(AdminV2Queue, { api: server.api, listPath: "/maintenance?view=v2" }));
    await press("Waiting on landlord");
    expect(server.calls.at(-1)?.args).toEqual({ p_filter: "waiting_landlord" });
    expect(host.textContent).toContain("No requests are waiting on a landlord.");
    expect(buttonByText("Waiting on landlord").getAttribute("aria-pressed")).toBe("true");
  });

  it("an error offers Retry", async () => {
    server.reply("admin_workflow_queue", fail({ code: "42501", message: "no" }), okData([row()]));
    await render(createElement(AdminV2Queue, { api: server.api, listPath: "/maintenance" }));
    expect(host.textContent).toContain("We couldn't load the workflow queue");
    await press("Retry");
    expect(host.querySelectorAll("a")).toHaveLength(1);
  });

  it("row copy follows workflow-copy for the admin", () => {
    expect(queueRowAction(row({ my_action: "price_and_offer" }))).toBe("Price the job and offer it to a worker");
    expect(queueRowAction(row({ my_action: null, waiting_on: "worker" }))).toBe("Waiting for the worker");
  });
});

describe("staff maintenance list: Needs action (v2)", () => {
  function app(isAdmin: boolean) {
    return {
      isAdmin,
      isTenant: false,
      isLandlord: false,
      canCreateWorkOrders: false,
      properties: [],
      listWorkOrders: async () => [] as WorkOrder[],
      listStaff: async () => [],
      listFirstMaintenancePhotos: async () => ({}),
    };
  }

  async function mountPage(isAdmin: boolean, search = "") {
    const replace = vi.fn();
    await render(
      createElement(
        AppContext.Provider,
        { value: app(isAdmin) as never },
        // The page's props parameter is optional, which createElement cannot infer from.
        createElement(MaintenancePage as (p: NonNullable<Parameters<typeof MaintenancePage>[0]>) => ReturnType<typeof MaintenancePage>, {
          search,
          replace,
          navigate: vi.fn(),
        }),
      ),
    );
    return replace;
  }

  it("shows the v2 tab once the server returns rows, and opens the queue", async () => {
    server.reply("admin_workflow_queue", okData([row()]));
    const replace = await mountPage(true);
    expect(server.calls[0]?.args).toEqual({ p_filter: "all_open" });
    await press("Needs action (v2)");
    expect(replace).toHaveBeenCalledWith("/maintenance?view=v2");
    expect(host.querySelector('[data-testid="admin-v2-queue"]')).not.toBeNull();
    expect(host.textContent).toContain("Kitchen faucet leaking");
    // Legacy tabs stay, none active while the v2 view shows.
    expect(buttonByText("Active").getAttribute("aria-pressed")).toBe("false");
  });

  it("stays hidden when there are no v2 rows or the probe fails", async () => {
    server.reply("admin_workflow_queue", fail({ code: "PGRST202", message: "function not found" }));
    await mountPage(true);
    expect([...document.querySelectorAll("button")].some((b) => b.textContent === "Needs action (v2)")).toBe(false);
    expect(host.textContent).toContain("Needs action");
  });

  it("never probes for non-admin staff", async () => {
    await mountPage(false);
    expect(server.calls).toEqual([]);
  });
});
