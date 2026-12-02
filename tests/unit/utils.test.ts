import { describe, expect, test } from "vitest";
import { addMonths, daysBetween, formatMoney, toIsoDate } from "@/lib/utils";

describe("date and money helpers", () => {
  test("addMonths rolls over year boundaries in both directions", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2026-01", -1)).toBe("2025-12");
    expect(addMonths("2026-06", 0)).toBe("2026-06");
  });

  test("daysBetween counts whole days, negative when reversed", () => {
    expect(daysBetween("2026-11-01", "2026-11-30")).toBe(29);
    expect(daysBetween("2026-11-30", "2026-11-01")).toBe(-29);
  });

  test("toIsoDate pads month and day", () => {
    expect(toIsoDate(new Date(2026, 0, 5))).toBe("2026-01-05");
  });

  test("formatMoney shows a dash for missing amounts", () => {
    expect(formatMoney(null)).toBe("—");
    expect(formatMoney(undefined)).toBe("—");
    expect(formatMoney(Number.NaN)).toBe("—");
    expect(formatMoney(Number.POSITIVE_INFINITY)).toBe("—");
    expect(formatMoney(1450)).toContain("1,450");
  });

  // D8: one display rule — whole dollars without cents, otherwise two decimals,
  // and cents are never rounded away (the old formatter showed $240.50 as "$241").
  test.each<[number, string]>([
    [240, "$240"],
    [240.5, "$240.50"],
    [240.499, "$240.50"],
    [240.494, "$240.49"],
    [240.05, "$240.05"],
    [0, "$0"],
    [0.01, "$0.01"],
    [0.1 + 0.2, "$0.30"],
    [1234567.89, "$1,234,567.89"],
    [10575, "$10,575"],
    [-55.5, "-$55.50"],
  ])("formatMoney(%s) is %s", (amount, text) => {
    expect(formatMoney(amount)).toBe(text);
  });

  test("formatMoney keeps the currency argument", () => {
    expect(formatMoney(240.5, "EUR")).toBe("€240.50");
    expect(formatMoney(240, "EUR")).toBe("€240");
  });
});
