// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TenantHomePage } from "./tenant-home-page";
import { ViewerScopeProvider } from "@/hooks/use-viewer-scope";
import { SUPPORT_CONTACT } from "@/lib/support-contact";

const mocks = vi.hoisted(() => ({ home: vi.fn(), orders: vi.fn(), docs: vi.fn(), charges: vi.fn(), error: vi.fn() }));
vi.mock("@/context", () => ({ useApp: () => ({ getTenantHomeContext: mocks.home, listWorkOrders: mocks.orders, setError: mocks.error }) }));
vi.mock("@/lib/data", () => ({ countPropertyDocuments: mocks.docs, listChargesForTenantLeases: mocks.charges }));
vi.mock("@/hooks/use-media-query", () => ({ useMediaQuery: () => true }));
vi.mock("@/components/maintenance/tenant-submit-dialog", () => ({ TenantSubmitDialog: () => null }));
let root: Root;
let host: HTMLDivElement;
async function render(unreadMessages: number | undefined = 7, navigate = vi.fn()) {
  await act(async () => {
    root.render(createElement(ViewerScopeProvider, { value: { userId: "tenant-1", role: "tenant", page: "/home", unreadMessages } },
      createElement(TenantHomePage, { navigate })));
  });
  return navigate;
}
beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  window.history.replaceState({}, "", "/home");
  mocks.home.mockResolvedValue({ tenant_id: 1, property_id: 1, unit_id: 1, property_name: "Maple Court", unit_label: "1A" });
  mocks.orders.mockResolvedValue([{ id: 1, title: "Leaking tap", status: "open", priority: "normal", created_at: "2026-12-01" }]);
  mocks.docs.mockResolvedValue(2);
  mocks.charges.mockResolvedValue([{ status: "partial", amount: 1000, amount_paid: 300, due_date: "2026-12-01" }]);
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.clearAllMocks(); });

describe("tenant mobile home data and disclosure", () => {
  it("shows real rent and live unread count, keeps home details first and open, and separates messages from documents", async () => {
    const navigate = await render();
    expect(host.querySelector("[data-compact-kpis]")?.textContent).toContain("$700");
    expect(host.querySelector("#tenant-messages")?.textContent).toContain("7 unread conversations");
    const home = [...host.querySelectorAll("section")].find(section => section.textContent?.includes("Contact details are not available in the portal yet."))!;
    expect(home.closest("[hidden]")).toBeNull();
    expect(home.querySelector("button[aria-expanded]")).toBeNull();
    expect(home.compareDocumentPosition(host.querySelector("[data-compact-kpis]")!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(host.querySelector("#tenant-documents")?.textContent).not.toContain("Messages");
    expect(host.querySelector("#tenant-documents")?.textContent).toContain("2 shared documents");
    expect(host.querySelector("#tenant-maintenance-heading")?.closest("[hidden]")).toBeNull();
    const requestLink = host.querySelector('a[href="/maintenance/1?from=%2Fhome"]');
    expect(requestLink?.textContent).toContain("Not assigned yet");
    await act(async () => requestLink?.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })));
    expect(navigate).toHaveBeenCalledWith("/maintenance/1?from=%2Fhome");
    expect(host.querySelector("#tenant-support")?.textContent).toContain("Urgent Maintenance Help: call the Landlord Gopher Team");
    expect(mocks.orders).toHaveBeenCalledWith({ open_only: true, skip_staff_notes: true });
  });

  it("shows a direct Call the Landlord Gopher Team link in the collapsed Support header when an office phone is configured", async () => {
    const original = SUPPORT_CONTACT.officePhone;
    SUPPORT_CONTACT.officePhone = { label: "Office phone", value: "(555) 010-2000", href: "tel:5550102000", configured: true };
    try {
      await render();
      const callLink = host.querySelector('#tenant-support a[href="tel:5550102000"]');
      expect(callLink?.textContent).toBe("Call the Landlord Gopher Team");
      expect(callLink?.closest("[hidden]")).toBeNull();
    } finally {
      SUPPORT_CONTACT.officePhone = original;
    }
  });

  it("keeps rent failures and missing message counts distinct from zero", async () => {
    mocks.charges.mockRejectedValue(new Error("offline"));
    await render(undefined);
    // Explicitly render without unread data (default argument above supplies demo 7).
    await act(async () => root.render(createElement(ViewerScopeProvider, { value: { userId: "tenant-1", role: "tenant", page: "/home" } },
      createElement(TenantHomePage, { navigate: vi.fn() }))));
    expect(host.querySelector("[data-compact-kpis]")?.textContent).toContain("Unavailable");
    expect(host.querySelector("[data-compact-kpis]")?.textContent).not.toContain("$0");
    expect(host.querySelector("#tenant-messages")?.textContent).toContain("Message count unavailable");
    expect(host.textContent).toContain("No money is sent from the portal");
  });

  it("does not stamp Home as updated when the rent ledger fails", async () => {
    mocks.charges.mockRejectedValue(new Error("offline"));
    await render();
    expect(host.querySelector("[data-compact-kpis]")?.textContent).toContain("Unavailable");
    expect(host.textContent).toContain("Not updated yet");
    expect(host.textContent).not.toMatch(/Updated (just now|\d+ min ago)/);
  });

  it("stamps Home as updated once rent has loaded", async () => {
    await render();
    expect(host.querySelector("[data-compact-kpis]")?.textContent).toContain("$700");
    expect(host.textContent).toContain("Updated just now");
  });

  it("does not display reassuring zero KPIs when the home load fails", async () => {
    mocks.home.mockRejectedValue(new Error("Home unavailable"));
    await render();
    expect(host.textContent).toContain("Home unavailable");
    expect(host.querySelector("[data-compact-kpis]")).toBeNull();
  });
});
