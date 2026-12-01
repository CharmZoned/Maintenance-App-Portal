// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TenantHomePage } from "./tenant-home-page";
import { ViewerScopeProvider } from "@/hooks/use-viewer-scope";

const mocks = vi.hoisted(() => ({ home: vi.fn(), orders: vi.fn(), docs: vi.fn(), charges: vi.fn(), error: vi.fn() }));
vi.mock("@/context", () => ({ useApp: () => ({ getTenantHomeContext: mocks.home, listWorkOrders: mocks.orders, setError: mocks.error }) }));
vi.mock("@/lib/data", () => ({ countPropertyDocuments: mocks.docs, listChargesForTenantLeases: mocks.charges }));
vi.mock("@/hooks/use-media-query", () => ({ useMediaQuery: () => true }));
vi.mock("@/components/maintenance/tenant-submit-dialog", () => ({ TenantSubmitDialog: () => null }));
let root: Root;
let host: HTMLDivElement;
async function render(unreadMessages: number | undefined = 7) {
  await act(async () => {
    root.render(createElement(ViewerScopeProvider, { value: { userId: "tenant-1", role: "tenant", page: "/home", unreadMessages } },
      createElement(TenantHomePage, { navigate: vi.fn() })));
  });
}
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  mocks.home.mockResolvedValue({ tenant_id: 1, property_id: 1, unit_id: 1, property_name: "Maple Court", unit_label: "1A" });
  mocks.orders.mockResolvedValue([{ id: 1, title: "Leaking tap", status: "open", priority: "normal", created_at: "2026-12-01" }]);
  mocks.docs.mockResolvedValue(2);
  mocks.charges.mockResolvedValue([{ status: "partial", amount: 1000, amount_paid: 300, due_date: "2026-12-01" }]);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.clearAllMocks(); });

describe("tenant mobile home data and disclosure", () => {
  it("shows real rent and live unread count, keeps short task cards open and property details closed", async () => {
    await render();
    expect(host.querySelector("[data-compact-kpis]")?.textContent).toContain("$700");
    expect(host.querySelector("#tenant-updates")?.textContent).toContain("7 unread conversations");
    expect(host.querySelector("#tenant-home [hidden]")).not.toBeNull();
    expect(host.querySelector("#tenant-maintenance-heading")?.closest("[hidden]")).toBeNull();
    expect(host.querySelector('a[href="/maintenance/1"]')?.textContent).toContain("Not assigned yet");
    expect(mocks.orders).toHaveBeenCalledWith({ open_only: true, skip_staff_notes: true });
  });

  it("keeps rent failures and missing message counts distinct from zero", async () => {
    mocks.charges.mockRejectedValue(new Error("offline"));
    await render(undefined);
    // Explicitly render without unread data (default argument above supplies demo 7).
    await act(async () => root.render(createElement(ViewerScopeProvider, { value: { userId: "tenant-1", role: "tenant", page: "/home" } },
      createElement(TenantHomePage, { navigate: vi.fn() }))));
    expect(host.querySelector("[data-compact-kpis]")?.textContent).toContain("Unavailable");
    expect(host.querySelector("[data-compact-kpis]")?.textContent).not.toContain("$0");
    expect(host.querySelector("#tenant-updates")?.textContent).toContain("Message count unavailable");
    expect(host.textContent).toContain("no live payments");
  });

  it("stamps freshness only after the rent ledger loads", async () => {
    await render();
    expect(host.textContent).toContain("Updated just now");
  });

  it("does not stamp Home as fresh when the rent ledger fails", async () => {
    mocks.charges.mockRejectedValue(new Error("offline"));
    await render();
    expect(host.querySelector("[data-compact-kpis]")?.textContent).toContain("Unavailable");
    expect(host.textContent).toContain("Not updated yet");
    expect(host.textContent).not.toContain("Updated just now");
  });

  it("does not display reassuring zero KPIs when the home load fails", async () => {
    mocks.home.mockRejectedValue(new Error("Home unavailable"));
    await render();
    expect(host.textContent).toContain("Home unavailable");
    expect(host.querySelector("[data-compact-kpis]")).toBeNull();
  });
});
