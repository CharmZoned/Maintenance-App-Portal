import { describe, expect, test } from "vitest";
import { computePricePreview, PriceInputError, type PriceLineInput } from "./pricing";

const labor = (amount_cents: number): PriceLineInput => ({ kind: "labor", amount_cents });

describe("computePricePreview (plan §11)", () => {
  test("worked example: $200 at 20% → $240, profit $40, margin 16.67%", () => {
    const p = computePricePreview([labor(20000)], { markupBps: 2000 });
    expect(p).toMatchObject({
      worker_comp: 20000,
      cost: 20000,
      markup_base: 20000,
      markup_cents: 4000,
      landlord_price: 24000,
      gross_profit: 4000,
      margin_bps: 1667,
      effective_markup_bps: 2000,
      is_override: false,
      markup_flag: "in_band",
    });
  });

  test("rounding check: $333.33 at 15% → markup 5000¢ (4999.95 rounds up), price $383.33", () => {
    const p = computePricePreview([labor(33333)], { markupBps: 1500 });
    expect(p.markup_cents).toBe(5000);
    expect(p.landlord_price).toBe(38333);
  });

  test("worker counter $230 at 20% → landlord price $276.00", () => {
    expect(computePricePreview([labor(23000)], { markupBps: 2000 }).landlord_price).toBe(27600);
  });

  test("zero cost: price 0, margin and effective markup are null", () => {
    const p = computePricePreview([], { markupBps: 1500 });
    expect(p).toMatchObject({ cost: 0, landlord_price: 0, margin_bps: null, effective_markup_bps: null, markup_flag: "in_band" });
  });

  test("a landlord price below cost is allowed and flagged below_cost", () => {
    const p = computePricePreview([labor(20000)], { markupBps: 1500 }, 15000);
    expect(p).toMatchObject({
      landlord_price: 15000,
      markup_cents: -5000,
      gross_profit: -5000,
      margin_bps: -3333,
      is_override: true,
      markup_flag: "below_cost",
    });
  });

  test("above 35% is flagged above_35; outside 10–20% is out_of_band; exactly 20% is in band", () => {
    expect(computePricePreview([labor(20000)], { markupBps: 4000 }).markup_flag).toBe("above_35");
    expect(computePricePreview([labor(20000)], { markupBps: 3500 }).markup_flag).toBe("out_of_band");
    expect(computePricePreview([labor(20000)], { markupBps: 500 }).markup_flag).toBe("out_of_band");
    expect(computePricePreview([labor(33333)], { markupBps: 2000 }).markup_flag).toBe("in_band");
    expect(computePricePreview([labor(33333)], { markupBps: 1000 }).markup_flag).toBe("in_band");
  });

  test("a flat markup is stored as cents and flagged by its effective rate", () => {
    const p = computePricePreview([labor(20000)], { markupFlatCents: 3000 });
    expect(p).toMatchObject({ markup_cents: 3000, landlord_price: 23000, effective_markup_bps: 1500, markup_flag: "in_band" });
    expect(computePricePreview([labor(20000)], { markupFlatCents: 9000 }).markup_flag).toBe("above_35");
  });

  test("fee and tax are never marked up; discount is subtracted; pass-through is cost without markup", () => {
    const p = computePricePreview(
      [
        labor(10000),
        { kind: "trip", amount_cents: 5000 },
        { kind: "materials", amount_cents: 2000 },
        { kind: "materials", amount_cents: 1000, markup_applies: false },
        { kind: "pass_through", amount_cents: 3000 },
        { kind: "cancellation_fee", amount_cents: 4000 },
        { kind: "discount", amount_cents: 500 },
        { kind: "tax", amount_cents: 700 },
      ],
      { markupBps: 1000 },
    );
    expect(p).toMatchObject({
      worker_comp: 15000,
      materials: 3000,
      pass_through: 3000,
      fee: 4000,
      discount: 500,
      tax: 700,
      cost: 21000,
      markup_base: 17000,
      markup_cents: 1700,
      // 21000 + 1700 + 4000 − 500 + 700
      landlord_price: 26900,
      // 26900 − 700 − 21000
      gross_profit: 5200,
    });
  });

  test("one effective-markup definition: a discount counts against the markup, a fee does not count as markup", () => {
    const discounted = computePricePreview([labor(10000), { kind: "discount", amount_cents: 1400 }], { markupBps: 1500 });
    expect(discounted).toMatchObject({ markup_cents: 1500, effective_markup_cents: 100, effective_markup_bps: 100, markup_flag: "out_of_band" });
    const withFee = computePricePreview([labor(10000), { kind: "cancellation_fee", amount_cents: 4500 }], null, 15000);
    expect(withFee).toMatchObject({ markup_cents: 500, effective_markup_cents: 500, effective_markup_bps: 500, gross_profit: 5000, markup_flag: "out_of_band" });
    // Zero base: no markup → in band whatever the mode; a positive one → above_35.
    expect(computePricePreview([], { markupBps: 0 }).markup_flag).toBe("in_band");
    expect(computePricePreview([], { markupFlatCents: 0 }).markup_flag).toBe("in_band");
    expect(computePricePreview([{ kind: "pass_through", amount_cents: 5000 }], { markupFlatCents: 1 }).markup_flag).toBe("above_35");
    // A tiny base rounds honestly: 1¢ at 15% is a 0¢ markup, 0%.
    expect(computePricePreview([labor(1)], { markupBps: 1500 })).toMatchObject({ markup_cents: 0, markup_flag: "out_of_band" });
  });

  test("a percentage and a flat markup together are refused", () => {
    expect(() =>
      computePricePreview([labor(1)], { markupBps: 1500, markupFlatCents: 100 } as unknown as { markupBps: number }),
    ).toThrow(PriceInputError);
  });

  test("no markup at all (legacy snapshot) with an override keeps the landlord amount exactly", () => {
    const p = computePricePreview([labor(20000)], null, 24050);
    expect(p).toMatchObject({ landlord_price: 24050, markup_cents: 4050, effective_markup_bps: 2025, is_override: true });
  });

  test.each([
    ["unknown kind", [{ kind: "bribe", amount_cents: 1 }]],
    ["negative amount", [{ kind: "labor", amount_cents: -1 }]],
    ["fractional cents", [{ kind: "labor", amount_cents: 1.5 }]],
    ["amount as text", [{ kind: "labor", amount_cents: "100" }]],
    ["marked-up tax", [{ kind: "tax", amount_cents: 100, markup_applies: true }]],
    ["discount above price", [{ kind: "discount", amount_cents: 100 }]],
  ])("rejects bad lines: %s", (_name, lines) => {
    expect(() => computePricePreview(lines as PriceLineInput[], { markupBps: 1500 })).toThrow(PriceInputError);
  });

  test("rejects out-of-range markup and override", () => {
    expect(() => computePricePreview([labor(1)], { markupBps: 10001 })).toThrow(PriceInputError);
    expect(() => computePricePreview([labor(1)], { markupBps: -1 })).toThrow(PriceInputError);
    expect(() => computePricePreview([labor(1)], { markupFlatCents: -1 })).toThrow(PriceInputError);
    expect(() => computePricePreview([labor(1)], null, -5)).toThrow(PriceInputError);
  });
});
