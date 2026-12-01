// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ViewerScopeProvider, type ViewerScope } from "./use-viewer-scope";
import { sectionStorageKey } from "./use-section-open";
import { CollapsibleSection } from "@/components/patterns/collapsible-section";
import { UpdatedAgo, updatedAgoText } from "@/components/patterns/updated-ago";

let host: HTMLDivElement;
let root: Root;
const base: ViewerScope = { userId: "one", role: "admin", page: "/dashboard" };
async function render(scope = base, urgent = true) {
  await act(async () => root.render(createElement(ViewerScopeProvider, { value: scope },
    createElement(CollapsibleSection, { sectionId: "attention", title: "Attention", defaultOpen: urgent,
      status: urgent ? "1 emergency" : undefined,
      children: createElement("a", { href: "/request" }, "Open request") }))));
}
const toggle = () => host.querySelector("button")!;
const content = () => document.getElementById(toggle().getAttribute("aria-controls")!)!;

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  localStorage.clear();
  host = document.createElement("div"); document.body.append(host); root = createRoot(host);
});
afterEach(() => { act(() => root.unmount()); host.remove(); vi.restoreAllMocks(); vi.useRealTimers(); });

describe("section preferences", () => {
  it("reads the default once, then preserves a person's choice through new urgency and remounts", async () => {
    await render(base, false);
    expect(content().hidden).toBe(true);
    await render(base, true);
    expect(content().hidden).toBe(true);
    expect(toggle().textContent).toContain("1 emergency");
    await act(async () => toggle().click());
    expect(content().hidden).toBe(false);
    await act(async () => toggle().click());
    expect(localStorage.getItem(sectionStorageKey(base, "attention")!)).toBe("false");
    await act(async () => root.render(null));
    await render(base, true);
    expect(toggle().getAttribute("aria-expanded")).toBe("false");
    expect(content().hidden).toBe(true);
  });

  it("stays open when a section that could not collapse gains a toggle, with nothing saved", async () => {
    const show = (collapsible: boolean, open: boolean) => act(async () => root.render(createElement(ViewerScopeProvider, { value: base },
      createElement(CollapsibleSection, { sectionId: "attention", title: "Attention", collapsible, defaultOpen: open,
        children: createElement("a", { href: "/request" }, "Open request") }))));
    await show(false, false);
    expect(host.textContent).toContain("Open request");
    await show(true, true);
    expect(toggle().getAttribute("aria-expanded")).toBe("true");
    expect(content().hidden).toBe(false);
    expect(localStorage.length).toBe(0);
  });

  it("isolates choices by account, role, page, and section", async () => {
    await render();
    await act(async () => toggle().click());
    for (const other of [{ ...base, userId: "two" }, { ...base, role: "landlord" }, { ...base, page: "/other" }]) {
      await render(other);
      expect(content().hidden).toBe(false);
    }
    await render(base);
    expect(content().hidden).toBe(true);
    expect(sectionStorageKey(base, "calendar")).not.toBe(sectionStorageKey(base, "attention"));
  });

  it("does not write defaults or anonymous preferences, and survives unavailable storage", async () => {
    await render({ ...base, userId: null });
    await act(async () => toggle().click());
    expect(localStorage.length).toBe(0);
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => { throw new Error("blocked"); });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("blocked"); });
    await render(base);
    expect(content().hidden).toBe(false);
    await act(async () => toggle().click());
    expect(content().hidden).toBe(true);
  });
});

it("ages the supplied successful-load timestamp rather than creating a new timestamp on render", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-01T15:00:00Z"));
  await act(async () => root.render(createElement(UpdatedAgo, { updatedAt: "2026-12-01T14:58:00Z" })));
  expect(host.textContent).toBe("Updated 2 min ago");
  await act(async () => vi.advanceTimersByTime(60_000));
  expect(host.textContent).toBe("Updated 3 min ago");
  expect(host.querySelector("time")?.dateTime).toBe("2026-12-01T14:58:00.000Z");
});

it("formats freshness across seconds, minutes, hours, yesterday, and older dates", () => {
  const now = new Date("2026-12-01T12:00:00Z");
  expect(updatedAgoText(new Date("2026-12-01T11:59:30Z"), now)).toBe("Updated just now");
  expect(updatedAgoText(new Date("2026-12-01T11:57:00Z"), now)).toBe("Updated 3 min ago");
  expect(updatedAgoText(new Date("2026-12-01T09:00:00Z"), now)).toBe("Updated 3 h ago");
  expect(updatedAgoText(new Date("2026-11-30T10:00:00Z"), now)).toBe("Updated yesterday");
  const older = new Date("2026-11-16T12:00:00Z");
  expect(updatedAgoText(older, now)).toBe(
    `Updated ${older.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`,
  );
});
