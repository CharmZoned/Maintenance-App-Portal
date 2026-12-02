import { describe, expect, it } from "vitest";
import { formatMoney } from "@/lib/utils";
import { BILLED_LABEL, billedAmount, billedSpend, billedSpendText, billedYearStart } from "./billed-spend";
import type { WorkOrder } from "@/types";

const now = new Date(2026, 10, 16, 9, 30);

function order(partial: Partial<Pick<WorkOrder, "status" | "landlord_price" | "completed_at" | "created_at">>) {
  return {
    status: "closed" as WorkOrder["status"],
    landlord_price: null as number | null,
    completed_at: null as string | null,
    created_at: new Date(2026, 10, 1).toISOString(),
    ...partial,
  };
}

describe("billedSpend", () => {
  it("sums the billed price of requests completed this month and this year", () => {
    const spend = billedSpend(
      [
        order({ landlord_price: 120, completed_at: new Date(2026, 10, 10).toISOString() }),
        order({ landlord_price: 80, completed_at: new Date(2026, 2, 4).toISOString() }),
      ],
      now,
    );
    expect(spend).toEqual({ month: 120, year: 200 });
  });

  it("does not count a price on an open request (a quote, not a bill)", () => {
    const spend = billedSpend(
      [
        order({ status: "open", landlord_price: 400 }),
        order({ status: "on_hold", landlord_price: 90 }),
        order({ status: "in_progress", landlord_price: 60 }),
      ],
      now,
    );
    expect(spend).toEqual({ month: 0, year: 0 });
  });

  it("skips unpriced requests and last year's completions", () => {
    const spend = billedSpend(
      [
        order({ landlord_price: null, completed_at: new Date(2026, 10, 3).toISOString() }),
        order({ landlord_price: 500, completed_at: new Date(2025, 11, 30).toISOString() }),
        order({ landlord_price: Number.NaN, completed_at: new Date(2026, 10, 3).toISOString() }),
      ],
      now,
    );
    expect(spend).toEqual({ month: 0, year: 0 });
  });

  it("does not count a completed request when completed_at is missing or in the future", () => {
    expect(billedSpend([order({ landlord_price: 45, completed_at: null })], now)).toEqual({ month: 0, year: 0 });
    expect(billedSpend([order({ landlord_price: 45, completed_at: new Date(2026, 10, 20).toISOString() })], now)).toEqual({
      month: 0,
      year: 0,
    });
  });

  it("sums in cents, so float error never shows up in a total (D8)", () => {
    const thisMonth = new Date(2026, 10, 10).toISOString();
    expect(
      billedSpend(
        [order({ landlord_price: 0.1, completed_at: thisMonth }), order({ landlord_price: 0.2, completed_at: thisMonth })],
        now,
      ),
    ).toEqual({ month: 0.3, year: 0.3 });

    const pennies = Array.from({ length: 1000 }, () => order({ landlord_price: 0.01, completed_at: thisMonth }));
    expect(billedSpend(pennies, now)).toEqual({ month: 10, year: 10 });

    const large = [
      order({ landlord_price: 9_999_999.99, completed_at: thisMonth }),
      order({ landlord_price: 0.01, completed_at: thisMonth }),
      order({ landlord_price: 240.5, completed_at: new Date(2026, 0, 2).toISOString() }),
    ];
    expect(billedSpend(large, now)).toEqual({ month: 10_000_000, year: 10_000_240.5 });
    expect(billedSpendText(billedSpend(large, now)).year).toBe("$10,000,240.50 this year");
  });

  it("reads a numeric price that arrives as a string exactly", () => {
    const fromApi = order({ landlord_price: "240.50" as unknown as number, completed_at: new Date(2026, 10, 2).toISOString() });
    expect(billedAmount(fromApi)).toBe(240.5);
    expect(billedSpend([fromApi, fromApi], now)).toEqual({ month: 481, year: 481 });
  });

  it("reads the amount only from completed requests", () => {
    expect(billedAmount(order({ landlord_price: 120 }))).toBe(120);
    expect(billedAmount(order({ status: "scheduled", landlord_price: 120 }))).toBeNull();
    expect(billedAmount(order({ landlord_price: null }))).toBeNull();
  });
});

describe("billedSpendText", () => {
  it("labels the figure Billed, the same way on every page", () => {
    const text = billedSpendText({ month: 120, year: 1240 });
    expect(BILLED_LABEL).toBe("Billed");
    expect(text.month).toBe(`${formatMoney(120)} this month`);
    expect(text.year).toBe(`${formatMoney(1240)} this year`);
    expect(text.line).toBe(`Billed: ${formatMoney(120)} this month · ${formatMoney(1240)} this year`);
  });

  it("states zero instead of hiding the figure", () => {
    expect(billedSpendText({ month: 0, year: 0 }).both).toBe(`${formatMoney(0)} this month · ${formatMoney(0)} this year`);
  });

  it("starts the year at local midnight on 1 January", () => {
    expect(new Date(billedYearStart(now)).getTime()).toBe(new Date(2026, 0, 1).getTime());
  });
});

describe("billedSpend with v2 invoices (decision #24: billed = invoiced)", () => {
  const invoice = (request_id: number, total_cents: number, issued_at: string, property_id: number | null = 1) => ({
    request_id,
    property_id,
    total_cents,
    issued_at,
  });

  it("adds issued invoices, dated by their issue date, in integer cents", () => {
    const spend = billedSpend(
      [order({ landlord_price: 120, completed_at: new Date(2026, 10, 10).toISOString() })],
      now,
      [invoice(10, 24050, new Date(2026, 10, 12).toISOString()), invoice(11, 10, new Date(2026, 1, 3).toISOString())],
    );
    expect(spend).toEqual({ month: 360.5, year: 360.6 });
  });

  it("counts an invoiced request once, by its invoice, not by a legacy price", () => {
    const spend = billedSpend(
      [{ ...order({ landlord_price: 999, completed_at: new Date(2026, 10, 10).toISOString() }), id: 10 }],
      now,
      [invoice(10, 12000, new Date(2026, 10, 11).toISOString())],
    );
    expect(spend).toEqual({ month: 120, year: 120 });
  });

  it("leaves out invoices issued after today or in another year", () => {
    const spend = billedSpend([], now, [
      invoice(1, 5000, new Date(2026, 10, 20).toISOString()),
      invoice(2, 7000, new Date(2025, 11, 31, 23).toISOString()),
    ]);
    expect(spend).toEqual({ month: 0, year: 0 });
  });

  it("scopes invoices by property and maps them by request", async () => {
    const { invoicesForProperty, invoicedCentsByRequest } = await import("./billed-spend");
    const all = [invoice(1, 100, "2026-11-01T12:00:00Z", 1), invoice(2, 200, "2026-11-01T12:00:00Z", 2)];
    expect(invoicesForProperty(all, 2).map((i) => i.request_id)).toEqual([2]);
    expect(invoicesForProperty(all, "all")).toHaveLength(2);
    expect(invoicedCentsByRequest(all).get(2)).toBe(200);
    expect(invoicedCentsByRequest(null).size).toBe(0);
  });
});

describe("admin dashboard requestCost (decision #24)", () => {
  it("uses the invoice total for an invoiced v2 request, the legacy price otherwise", async () => {
    const { requestCost } = await import("./admin-dashboard");
    const invoiced = new Map([[10, 24050]]);
    expect(requestCost({ id: 10, landlord_price: null }, invoiced)).toBe(240.5);
    expect(requestCost({ id: 11, landlord_price: 99 }, invoiced)).toBe(99);
    expect(requestCost({ landlord_price: 12 })).toBe(12);
    expect(requestCost({ id: 12, landlord_price: null }, invoiced)).toBeNull();
  });
});
