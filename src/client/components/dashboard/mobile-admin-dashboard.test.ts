// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it } from "vitest";
import { MobileAdminDashboard } from "./mobile-admin-dashboard";
import { ViewerScopeProvider } from "@/hooks/use-viewer-scope";
import { addDays, formatWeekdayDayMonth } from "@/lib/admin-dates";
import { FIXTURE_TODAY, fixtureModel } from "../../../../tests/preview/admin-dashboard-fixture";

let host: HTMLDivElement;
let root: Root;
async function render(today: string) {
  const model = { ...fixtureModel, calendar: { ...fixtureModel.calendar, today } };
  await act(async () => root.render(createElement(ViewerScopeProvider, { value: { userId: "admin-1", role: "admin", page: "/dashboard" } },
    createElement(MobileAdminDashboard, { model, onNavigate: () => {} }))));
}
const calendar = () => host.querySelector("#admin-calendar")!;
const dayHeading = () => calendar().querySelector("h3")!.textContent;
const dateInput = () => calendar().querySelector<HTMLInputElement>('input[type="date"]')!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); });

it("moves the phone calendar to the new day at midnight when it was showing today", async () => {
  const tomorrow = addDays(FIXTURE_TODAY, 1);
  await render(FIXTURE_TODAY);
  expect(dayHeading()).toBe(formatWeekdayDayMonth(FIXTURE_TODAY));
  await render(tomorrow);
  expect(dayHeading()).toBe(formatWeekdayDayMonth(tomorrow));
  expect(dateInput().value).toBe(tomorrow);
});

it("keeps a day the person picked when the dashboard rolls over", async () => {
  await render(FIXTURE_TODAY);
  const previous = calendar().querySelector<HTMLButtonElement>('button[aria-label="Previous day"]')!;
  await act(async () => previous.click());
  const picked = addDays(FIXTURE_TODAY, -1);
  expect(dateInput().value).toBe(picked);
  await render(addDays(FIXTURE_TODAY, 1));
  expect(dateInput().value).toBe(picked);
  expect(dayHeading()).toBe(formatWeekdayDayMonth(picked));
});
