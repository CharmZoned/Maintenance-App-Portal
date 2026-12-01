// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AppContext } from "@/context";
import type { AppStateValue } from "@/hooks/use-app-state";
import { ShellChromeProvider } from "@/components/chrome/shell-chrome-context";
import { ViewerScopeProvider } from "@/hooks/use-viewer-scope";
import type { Property } from "@/types";
import { LandlordHomePage } from "./landlord-home-page";

const mocks = vi.hoisted(() => ({ billed: vi.fn(), pending: vi.fn(), inbox: vi.fn() }));
vi.mock("@/lib/supabase", () => ({ supabase: { auth: { getSession: async () => ({ data: { session: null } }) } } }));
vi.mock("@/lib/data", () => ({ listBilledRequests: mocks.billed, listPaymentsAwaitingVerification: mocks.pending }));
vi.mock("@/lib/inbox", async (importActual) => ({ ...(await importActual<typeof import("@/lib/inbox")>()), loadInbox: mocks.inbox }));
vi.mock("@/hooks/use-media-query", () => ({ useMediaQuery: () => true }));

const maple = { id: 1, name: "Maple Court", unit_count: 2, occupied_count: 2 } as Property;
let root: Root;
let host: HTMLDivElement;
let state: Partial<AppStateValue>;

async function render() {
  await act(async () => {
    root.render(createElement(AppContext.Provider, { value: state as AppStateValue },
      createElement(ShellChromeProvider, {
        value: { email: "lena@example.com", role: "landlord", displayName: "Lena", onSignOut: () => undefined },
        children: createElement(ViewerScopeProvider, { value: { userId: "owner-1", role: "landlord", page: "/home", unreadMessages: 0 } },
          createElement(LandlordHomePage, { navigate: vi.fn() })),
      })));
  });
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  mocks.billed.mockResolvedValue([]);
  mocks.pending.mockResolvedValue([]);
  mocks.inbox.mockResolvedValue([]);
  state = {
    loading: false, error: null, properties: [maple], canCreateWorkOrders: true,
    listWorkOrders: vi.fn().mockResolvedValue([]), listCharges: vi.fn().mockResolvedValue([]),
    listLeases: vi.fn().mockResolvedValue([]), listPropertyDocuments: vi.fn().mockResolvedValue([]),
    getPropertyDocumentDownloadUrl: vi.fn(), setError: vi.fn(), refreshLookups: vi.fn(),
  };
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.clearAllMocks(); });

describe("landlord home freshness stamp", () => {
  it("stamps Home as fresh when every read succeeds", async () => {
    await render();
    expect(host.textContent).toContain("Updated just now");
  });

  it("leaves Home unstamped when one read fails and the rest succeed", async () => {
    state.listCharges = vi.fn().mockRejectedValue(new Error("offline"));
    await render();
    expect(host.textContent).toContain("Partial data");
    expect(host.textContent).toContain("Not updated yet");
    expect(host.textContent).not.toContain("Updated just now");
  });

  it("leaves Home unstamped when the inbox read fails", async () => {
    mocks.inbox.mockRejectedValue(new Error("offline"));
    await render();
    expect(host.textContent).toContain("Not updated yet");
  });
});
