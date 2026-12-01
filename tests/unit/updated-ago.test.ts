// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatAgo, UpdatedAgo } from "@/components/patterns/updated-ago";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe("formatAgo", () => {
  it.each([
    [0, "just now"],
    [59 * SECOND, "just now"],
    [1 * MINUTE, "1 min ago"],
    [59 * MINUTE + 59 * SECOND, "59 min ago"],
    [60 * MINUTE, "1 hr ago"],
    [23 * HOUR, "23 hr ago"],
    [24 * HOUR - 1, "23 hr ago"],
    [24 * HOUR, "1 day ago"],
    [2 * DAY, "2 days ago"],
    [10 * DAY + 5 * HOUR, "10 days ago"],
  ])("formats %i ms as %s", (elapsed, expected) => {
    expect(formatAgo(elapsed)).toBe(expected);
  });

  it("treats a timestamp slightly in the future as just now", () => {
    expect(formatAgo(-5 * MINUTE)).toBe("just now");
  });
});

describe("UpdatedAgo", () => {
  let host: HTMLDivElement;
  let root: Root;
  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T15:00:00Z"));
    host = document.createElement("div"); document.body.append(host); root = createRoot(host);
  });
  afterEach(() => { act(() => root.unmount()); host.remove(); vi.useRealTimers(); });

  it("rolls over from minutes to hours on the timer and keeps the absolute timestamp", async () => {
    await act(async () => root.render(createElement(UpdatedAgo, { updatedAt: "2026-12-01T14:01:00Z" })));
    expect(host.textContent).toBe("Updated 59 min ago");
    await act(async () => vi.advanceTimersByTime(60_000));
    expect(host.textContent).toBe("Updated 1 hr ago");
    const time = host.querySelector("time")!;
    expect(time.dateTime).toBe("2026-12-01T14:01:00.000Z");
    expect(time.title).toBe(new Date("2026-12-01T14:01:00Z").toLocaleString());
  });

  it("shows days for old data and a placeholder when never loaded", async () => {
    await act(async () => root.render(createElement(UpdatedAgo, { updatedAt: "2026-11-28T09:00:00Z" })));
    expect(host.textContent).toBe("Updated 3 days ago");
    await act(async () => root.render(createElement(UpdatedAgo, { updatedAt: null })));
    expect(host.textContent).toBe("Not updated yet");
    expect(host.querySelector("time")).toBeNull();
  });
});
