// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MobileAdminDashboard } from "@/components/dashboard/mobile-admin-dashboard";
import type { AdminDashboardModel } from "@/components/dashboard/admin-dashboard-model";
import { ViewerScopeProvider, type ViewerScope } from "@/hooks/use-viewer-scope";
import { sectionStorageKey } from "@/hooks/use-section-open";
import { FIXTURE_TODAY, fixtureModel } from "../preview/admin-dashboard-fixture";

let host: HTMLDivElement;
let root: Root;
const scope: ViewerScope = { userId: "one", role: "admin", page: "/dashboard" };
const emptyAttention: AdminDashboardModel = {
  ...fixtureModel,
  attention: { ...fixtureModel.attention, items: [], allItems: [], total: 0, emergencyCount: 0 },
};

async function render(model: AdminDashboardModel) {
  await act(async () => root.render(createElement(ViewerScopeProvider, { value: scope },
    createElement(MobileAdminDashboard, { model, onNavigate: () => {} }))));
}
const attentionContent = () => document.querySelector<HTMLElement>("#admin-attention [id^='section-content-']")!;
const selectedDay = () => host.querySelector<HTMLInputElement>("#admin-calendar input[type='date']")!.value;
const withToday = (today: string): AdminDashboardModel => ({ ...fixtureModel, calendar: { ...fixtureModel.calendar, today } });

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

describe("mobile admin attention", () => {
  it("stays open when a refresh fills a queue that first painted empty", async () => {
    await render(emptyAttention);
    expect(attentionContent().hidden).toBe(false);
    await render(fixtureModel);
    expect(document.querySelector("#admin-attention button[aria-expanded]")?.getAttribute("aria-expanded")).toBe("true");
    expect(attentionContent().hidden).toBe(false);
  });

  it("still honours a saved choice to collapse", async () => {
    localStorage.setItem(sectionStorageKey(scope, "admin-attention")!, "false");
    await render(emptyAttention);
    expect(attentionContent().hidden).toBe(false);
    await render(fixtureModel);
    expect(attentionContent().hidden).toBe(true);
  });
});

describe("mobile admin calendar", () => {
  it("moves the selected day to the new today after midnight", async () => {
    await render(withToday(FIXTURE_TODAY));
    expect(selectedDay()).toBe(FIXTURE_TODAY);
    await render(withToday("2026-11-17"));
    expect(selectedDay()).toBe("2026-11-17");
  });

  it("keeps a day the person picked when today rolls over", async () => {
    await render(withToday(FIXTURE_TODAY));
    await act(async () => host.querySelector<HTMLButtonElement>("button[aria-label='Previous day']")!.click());
    expect(selectedDay()).toBe("2026-11-15");
    await render(withToday("2026-11-17"));
    expect(selectedDay()).toBe("2026-11-15");
  });
});
