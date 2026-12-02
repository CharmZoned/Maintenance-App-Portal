/**
 * @vitest-environment happy-dom
 */
/**
 * W3 review minor 1: Settings → "Maintenance pricing" is a maintenance v2 setting.
 * With FEATURES.maintenanceV2 off the tab is not there and no markup-rule RPC is made.
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AppContext } from "@/context";
import { FEATURES } from "@/lib/feature-flags";
import { supabase } from "@/lib/supabase";
import { SettingsPage } from "./settings-page";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;
let host: HTMLDivElement | null = null;

const app = {
  vendors: [],
  settings: { default_rent_due_day: 1, late_fee_amount: 50, late_fee_grace_days: 5, currency: "USD" },
  canMutatePortfolio: true,
  createVendor: vi.fn(),
  updateVendor: vi.fn(),
  deleteVendor: vi.fn(),
  updateSettings: vi.fn(),
  setError: vi.fn(),
};

async function mount(): Promise<string> {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => {
    root!.render(createElement(AppContext.Provider, { value: app as never }, createElement(SettingsPage)));
  });
  return host.textContent ?? "";
}

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  FEATURES.maintenanceV2 = false;
  vi.restoreAllMocks();
});

describe("SettingsPage and the maintenance v2 flag", () => {
  it("[W3] flag off: no Maintenance pricing tab and no markup-rule call", async () => {
    const spy = vi.spyOn(supabase, "rpc");
    FEATURES.maintenanceV2 = false;
    const text = await mount();
    expect(text).toContain("Vendors");
    expect(text).toContain("Rent policy");
    expect(text).not.toContain("Maintenance pricing");
    expect(spy.mock.calls.map((c) => String(c[0]))).toEqual([]);
  });

  it("[W3] flag on: the tab is offered", async () => {
    FEATURES.maintenanceV2 = true;
    const text = await mount();
    expect(text).toContain("Maintenance pricing");
  });
});
