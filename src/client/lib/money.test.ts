/**
 * Integer-cents money helpers (plan §11 "Units", defect D8).
 * Amounts are parsed exactly from text, summed as integers, and formatted by one rule.
 */
import { describe, expect, test } from "vitest";
import {
  applyMarkupBps,
  centsToDollars,
  formatCents,
  parseMoneyToCents,
  sumCents,
  toCents,
} from "./money";

describe("toCents (stored amounts)", () => {
  test.each<[number | string, number]>([
    [0, 0],
    [240, 24000],
    [240.5, 24050],
    ["240.5", 24050],
    ["240.50", 24050],
    [0.01, 1],
    ["0.01", 1],
    [".5", 50],
    ["  12.34  ", 1234],
    ["+3", 300],
    [99.99, 9999],
    [10000, 1000000],
    [0.1 + 0.2, 30], // 0.30000000000000004 → 30¢
    [1.005, 101], // the float 1.005 prints as "1.005": read as decimal, not 1.00499999…
    ["240.499", 24050],
    ["240.494", 24049],
    ["240.495", 24050],
    ["240.4949", 24049],
    ["0.005", 1],
    ["0.004", 0],
    ["9.999", 1000],
    [-5, -500],
    ["-240.505", -24051], // half away from zero, like Postgres round()
    ["-0", 0],
    [1e-7, 0], // prints as "1e-7": far below half a cent
    ["90071992547409.91", 9007199254740991],
  ])("%s → %s¢", (input, cents) => {
    expect(toCents(input)).toBe(cents);
  });

  test("never returns negative zero", () => {
    expect(Object.is(toCents("-0.001"), 0)).toBe(true);
    expect(Object.is(toCents(-0), 0)).toBe(true);
  });

  test.each<[unknown]>([
    [null],
    [undefined],
    [""],
    ["   "],
    [Number.NaN],
    [Number.POSITIVE_INFINITY],
    [Number.NEGATIVE_INFINITY],
    ["NaN"],
    ["Infinity"],
    ["1e3"],
    ["1E3"],
    ["1.5e2"],
    [1e21], // prints as "1e+21"; beyond safe-integer cents
    ["12abc"],
    ["$12"],
    ["1,200"],
    ["."],
    ["-"],
    ["12.3.4"],
    ["90071992547409.92"], // one cent past Number.MAX_SAFE_INTEGER
    ["99999999999999999"],
  ])("rejects %s", (input) => {
    expect(toCents(input as number | string | null | undefined)).toBeNull();
  });
});

describe("parseMoneyToCents (what a person typed)", () => {
  test.each<[string, number]>([
    ["99", 9900],
    [" 99 ", 9900],
    ["140.50", 14050],
    ["140.5", 14050],
    ["$1,234.5", 123450],
    ["$1,234.56", 123456],
    ["1,234,567.89", 123456789],
    ["0", 0],
    ["0.01", 1],
    [".5", 50],
    ["$0.99", 99],
    ["007", 700],
  ])("%j → %s¢", (input, cents) => {
    expect(parseMoneyToCents(input)).toBe(cents);
  });

  test.each([
    "",
    "   ",
    "$",
    "-5",
    "-$5",
    "$-5",
    "1e3",
    "1E3",
    "12.345", // more than two decimals: a typo to fix, not an amount to round
    "0.001",
    "12abc",
    "abc",
    "Infinity",
    "NaN",
    ".",
    "12.",
    "1,20",
    "1,2345",
    ",123",
    "12,",
    "$$5",
    "+5",
    "1 000",
    "--5",
  ])("rejects %j", (input) => {
    expect(parseMoneyToCents(input)).toBeNull();
  });

  test("negatives only when allowed", () => {
    expect(parseMoneyToCents("-5", { allowNegative: true })).toBe(-500);
    expect(parseMoneyToCents("-$1,234.50", { allowNegative: true })).toBe(-123450);
    expect(parseMoneyToCents("$-0.01", { allowNegative: true })).toBe(-1);
    expect(parseMoneyToCents("-12.345", { allowNegative: true })).toBeNull();
  });

  test("rejects amounts beyond safe-integer cents", () => {
    expect(parseMoneyToCents("90071992547409.91")).toBe(Number.MAX_SAFE_INTEGER);
    expect(parseMoneyToCents("90071992547409.92")).toBeNull();
  });
});

describe("sumCents", () => {
  test("adds integers exactly", () => {
    expect(sumCents([])).toBe(0);
    expect(sumCents([10, 20])).toBe(30);
    expect(sumCents([toCents(0.1)!, toCents(0.2)!])).toBe(30);
  });

  test("many one-cent amounts do not drift", () => {
    const pennies = Array.from({ length: 10_000 }, () => toCents(0.01)!);
    expect(sumCents(pennies)).toBe(10_000);
    // The float sum it replaces does drift.
    expect(Array.from({ length: 10_000 }, () => 0.01).reduce((a, b) => a + b, 0)).not.toBe(100);
  });

  test("large totals stay exact", () => {
    expect(sumCents([toCents("45035996273704.95")!, toCents("45035996273704.96")!])).toBe(Number.MAX_SAFE_INTEGER);
  });

  test("throws on a non-integer or an unsafe total", () => {
    expect(() => sumCents([1.5])).toThrow(RangeError);
    expect(() => sumCents([Number.NaN])).toThrow(RangeError);
    expect(() => sumCents([Number.MAX_SAFE_INTEGER, 1])).toThrow(RangeError);
  });
});

describe("formatCents", () => {
  test.each<[number, string]>([
    [0, "$0"],
    [24000, "$240"],
    [24050, "$240.50"],
    [1, "$0.01"],
    [99, "$0.99"],
    [123456789, "$1,234,567.89"],
    [100000000, "$1,000,000"],
    [-500, "-$5"],
    [-24050, "-$240.50"],
    [Number.MAX_SAFE_INTEGER, "$90,071,992,547,409.91"],
  ])("%s¢ → %s", (cents, text) => {
    expect(formatCents(cents)).toBe(text);
  });

  test("ledger tables may opt in to always showing cents", () => {
    expect(formatCents(120000, "USD", { alwaysShowCents: true })).toBe("$1,200.00");
    expect(formatCents(0, "USD", { alwaysShowCents: true })).toBe("$0.00");
  });

  test("uses the given currency", () => {
    expect(formatCents(24050, "EUR")).toBe("€240.50");
  });

  test("throws on non-integer cents", () => {
    expect(() => formatCents(1.5)).toThrow(RangeError);
  });

  test("round-trips with the parsers", () => {
    for (const text of ["$0", "$0.01", "$0.99", "$99.99", "$240", "$240.50", "$10,000", "$1,234,567.89"]) {
      const cents = parseMoneyToCents(text)!;
      expect(formatCents(cents)).toBe(text);
      expect(toCents(centsToDollars(cents))).toBe(cents);
    }
  });
});

describe("applyMarkupBps (plan §11: one half-up rounding step)", () => {
  test.each<[number, number, number]>([
    [20000, 2000, 4000], // worked example: $200 at 20% → $40
    [33333, 1500, 5000], // 4999.95¢ rounds up to $50.00
    [0, 1500, 0],
    [1, 0, 0],
    [1, 1500, 0], // 0.15¢
    [1, 5000, 1], // exactly half a cent rounds up
    [3, 1500, 0], // 0.45¢
    [4, 1250, 1], // 0.5¢ at 12.5%
    [99, 1000, 10], // 9.9¢
    [9999, 1500, 1500], // 1499.85¢
    [1000000, 1500, 150000],
    [12345, 10000, 12345], // 100%
  ])("%s¢ at %s bps → %s¢", (base, bps, markup) => {
    expect(applyMarkupBps(base, bps)).toBe(markup);
  });

  test("stays exact near the safe-integer limit", () => {
    // 900719925473¢ × 10000 bps + 5000 = 9007199254735000, still a safe integer.
    expect(applyMarkupBps(900719925473, 10000)).toBe(900719925473);
    expect(applyMarkupBps(900719925473, 9999)).toBe(900629853480);
    expect(() => applyMarkupBps(900719925474, 10000)).toThrow(RangeError);
  });

  test("rejects negative, fractional or unsafe inputs", () => {
    expect(() => applyMarkupBps(-1, 1500)).toThrow(RangeError);
    expect(() => applyMarkupBps(100, -1)).toThrow(RangeError);
    expect(() => applyMarkupBps(100.5, 1500)).toThrow(RangeError);
    expect(() => applyMarkupBps(100, 12.5)).toThrow(RangeError);
    expect(() => applyMarkupBps(Number.MAX_SAFE_INTEGER, 2)).toThrow(RangeError);
  });
});
