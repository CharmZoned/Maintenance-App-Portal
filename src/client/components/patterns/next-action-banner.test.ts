/**
 * @vitest-environment happy-dom
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextActionBanner, NextActionChip, formatDeadline, timeLeft } from "./next-action-banner";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const NOW = new Date(2026, 10, 30, 10, 0); // Mon 30 Nov 2026 10:00
let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
});

function show(el: ReturnType<typeof createElement>) {
  act(() => root.render(el));
}

describe("formatDeadline / timeLeft", () => {
  it("words the deadline by distance", () => {
    expect(formatDeadline(new Date(2026, 10, 30, 16).toISOString(), NOW)).toBe("today 4 pm");
    expect(formatDeadline(new Date(2026, 11, 1, 9, 30).toISOString(), NOW)).toBe("tomorrow 9:30 am");
    expect(formatDeadline(new Date(2026, 11, 3, 16).toISOString(), NOW)).toBe("Thu 4 pm");
    expect(formatDeadline(new Date(2026, 11, 14, 12).toISOString(), NOW)).toBe("Mon 14 Dec 12 pm");
    expect(formatDeadline(new Date(2027, 0, 4, 8).toISOString(), NOW)).toBe("Mon 4 Jan 2027 8 am");
    expect(formatDeadline("nope", NOW)).toBe("");
    expect(formatDeadline(null, NOW)).toBe("");
  });

  it("counts down coarsely and stops at zero", () => {
    expect(timeLeft(new Date(2026, 10, 30, 15, 20).toISOString(), NOW)).toBe("5 h 20 min");
    expect(timeLeft(new Date(2026, 10, 30, 10, 12).toISOString(), NOW)).toBe("12 min");
    expect(timeLeft(new Date(2026, 11, 3, 10).toISOString(), NOW)).toBe("3 days");
    expect(timeLeft(new Date(2026, 10, 30, 9).toISOString(), NOW)).toBeNull();
  });
});

describe("NextActionBanner", () => {
  it("is a status region with actor chip, title, detail, deadline and ONE real button", () => {
    const onClick = vi.fn();
    show(
      createElement(NextActionBanner, {
        tone: "act",
        title: "A repair price needs your approval",
        detail: "Approve, reject, ask a question or request a different price.",
        deadline: new Date(2026, 11, 1, 16).toISOString(),
        cta: { label: "Review price", onClick },
        now: NOW,
      }),
    );
    const region = host.querySelector('[role="status"]')!;
    expect(region.getAttribute("data-tone")).toBe("act");
    expect(region.textContent).toContain("Your turn");
    expect(region.textContent).toContain("Respond by tomorrow 4 pm");
    const buttons = region.querySelectorAll("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0].className).toContain("h-11");
    act(() => buttons[0].click());
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(region.getAttribute("aria-labelledby")).toBe(region.querySelector("p")!.id);
  });

  it("wait tone: custom actor, no CTA, no deadline line", () => {
    show(createElement(NextActionBanner, { tone: "wait", title: "Waiting for the office", actor: "Office" }));
    const region = host.querySelector('[role="status"]')!;
    expect(region.textContent).toBe("OfficeWaiting for the office");
    expect(region.querySelector("button")).toBeNull();
  });

  it("chip shows tone and label", () => {
    show(createElement(NextActionChip, { tone: "warn", label: "Offer expired", title: "This offer expired" }));
    const chip = host.querySelector("[data-tone]")!;
    expect(chip.getAttribute("data-tone")).toBe("warn");
    expect(chip.textContent).toBe("Offer expired");
  });
});
