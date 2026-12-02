/** Rent ledger totals (D8): summed in integer cents, never as floats. */
import { describe, expect, it } from "vitest";
import { rentLedgerTotals } from "./rent-page";

type Row = Parameters<typeof rentLedgerTotals>[0][number];

function row(patch: Partial<Row>): Row {
  return { amount: 0, amount_paid: 0, status: "open", due_date: "2026-11-01", ...patch };
}

describe("rentLedgerTotals", () => {
  const today = "2026-11-16";

  it("adds 0.10 + 0.20 to exactly 0.30", () => {
    const totals = rentLedgerTotals(
      [row({ amount: 0.1, amount_paid: 0.1, status: "paid" }), row({ amount: 0.2, amount_paid: 0.2, status: "paid" })],
      today,
    );
    expect(totals).toEqual({ charged: 0.3, collected: 0.3, outstanding: 0, overdue: 0 });
  });

  it("many one-cent charges do not drift", () => {
    const rows = Array.from({ length: 10_000 }, () => row({ amount: 0.01, amount_paid: 0, due_date: "2026-11-01" }));
    expect(rentLedgerTotals(rows, today)).toEqual({ charged: 100, collected: 0, outstanding: 100, overdue: 100 });
  });

  it("large totals stay exact, and only late unpaid balances count as overdue", () => {
    const totals = rentLedgerTotals(
      [
        row({ amount: 9_999_999.99, amount_paid: 9_999_999.99, status: "paid" }),
        row({ amount: 1450.5, amount_paid: 725.25, status: "partial", due_date: "2026-11-01" }),
        row({ amount: 800, amount_paid: 0, status: "open", due_date: "2026-11-30" }),
        row({ amount: 300, amount_paid: 0, status: "waived", due_date: "2026-11-01" }),
        row({ amount: 99.99, amount_paid: 0, status: "overdue", due_date: "2026-12-01" }),
      ],
      today,
    );
    expect(totals).toEqual({
      charged: 10_002_650.48,
      collected: 10_000_725.24,
      outstanding: 1925.24,
      overdue: 825.24,
    });
  });

  it("never reports a negative outstanding or lets an overpayment reduce other balances", () => {
    expect(rentLedgerTotals([row({ amount: 100, amount_paid: 150, status: "paid" })], today).outstanding).toBe(0);
    expect(
      rentLedgerTotals(
        [
          row({ amount: 100, amount_paid: 150, status: "overdue", due_date: "2026-11-01" }),
          row({ amount: 200, amount_paid: 0, status: "open", due_date: "2026-11-01" }),
        ],
        today,
      ),
    ).toEqual({
      charged: 300,
      collected: 150,
      outstanding: 200,
      overdue: 200,
    });
  });
});
