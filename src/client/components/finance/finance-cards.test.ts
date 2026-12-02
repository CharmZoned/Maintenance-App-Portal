/**
 * @vitest-environment happy-dom
 */
/**
 * Landlord invoice card and Invoices list; worker payout card and "Your
 * payments" (wave 3 contract §1.5): own amounts only, read-only.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { click, fakeFinance, mount, ok, text, type FakeFinance, type Mounted } from "./finance-test-kit";
import { LandlordInvoiceCard } from "./landlord-invoice-card";
import { LandlordInvoicesSection } from "./landlord-invoices";
import { WorkerPayoutCard } from "./worker-payout-card";
import { WorkerPayoutsSection } from "./worker-payouts";

let fake: FakeFinance;
let m: Mounted | null = null;
beforeEach(() => {
  fake = fakeFinance();
});
afterEach(() => {
  m?.unmount();
  m = null;
});

describe("landlord", () => {
  it("the invoice card shows number, total, paid, balance and due date", async () => {
    m = await mount(
      fake,
      createElement(LandlordInvoiceCard, {
        invoice: { invoice_number: "LGM-2026-0003", total_cents: 24050, paid_cents: 10000, balance_cents: 14050, status: "partially_paid", due_date: "2026-12-16" },
      }),
    );
    expect(text()).toContain("LGM-2026-0003");
    expect(text()).toContain("$240.50");
    expect(text()).toContain("Partly paid");
    expect(document.querySelector('[data-figure="balance"]')!.textContent).toBe("$140.50");
    expect(text()).toContain("Due");
  });

  it("a void invoice says nothing is owed; a credit shows as credit", async () => {
    m = await mount(
      fake,
      createElement(LandlordInvoiceCard, {
        invoice: { invoice_number: "LGM-2026-0004", total_cents: 1000, paid_cents: 0, balance_cents: 1000, status: "void", due_date: null },
      }),
    );
    expect(text()).toContain("Nothing is owed");
    m.unmount();
    m = await mount(
      fake,
      createElement(LandlordInvoiceCard, {
        invoice: { invoice_number: "LGM-2026-0005", total_cents: 1000, paid_cents: 1000, balance_cents: -250, status: "credit_balance", due_date: "2026-12-16" },
      }),
    );
    expect(text()).toContain("Credit$2.50");
  });

  it("the Invoices list sums what is owed and opens the request; hidden when empty", async () => {
    fake.on("fin_my_invoices", () =>
      ok([
        { invoice_id: 1, invoice_number: "LGM-2026-0001", request_id: 12, request_number: "MR-12", title: "Leak", property_name: "Maple", unit_name: "1A", total_cents: 24000, paid_cents: 0, balance_cents: 24000, status: "invoiced", issued_at: "2026-12-01T00:00:00Z", due_date: "2026-12-16" },
        { invoice_id: 2, invoice_number: "LGM-2026-0002", request_id: 13, request_number: "MR-13", title: "Fan", property_name: "Maple", unit_name: null, total_cents: 5050, paid_cents: 5050, balance_cents: 0, status: "paid", issued_at: "2026-11-01T00:00:00Z", due_date: "2026-11-16" },
      ]),
    );
    const onOpen = vi.fn();
    m = await mount(fake, createElement(LandlordInvoicesSection, { onOpen }));
    expect(text()).toContain("$240 owed on 1 invoice");
    await click(/LGM-2026-0002/);
    expect(onOpen).toHaveBeenCalledWith(13);
    m.unmount();
    fake.on("fin_my_invoices", () => ok([]));
    m = await mount(fake, createElement(LandlordInvoicesSection, {}));
    expect(document.querySelector('[data-testid="landlord-invoices"]')).toBeNull();
  });
});

describe("worker", () => {
  it("the payout card shows the own amount and status, read-only", async () => {
    m = await mount(fake, createElement(WorkerPayoutCard, { payout: { amount_cents: 20000, status: "due", paid_at: null } }));
    expect(text()).toContain("Payment due");
    expect(text()).toContain("$200");
    expect(document.querySelectorAll("button")).toHaveLength(0);
    m.unmount();
    m = await mount(fake, createElement(WorkerPayoutCard, { payout: { amount_cents: 18050, status: "paid", paid_at: "2026-12-01T12:00:00Z" } }));
    expect(text()).toContain("Paid");
    expect(text()).toContain("$180.50");
    expect(text()).toContain("Paid on");
  });

  it("Your payments lists own payouts, skipping void ones", async () => {
    fake.on("fin_my_payouts", () =>
      ok([
        { payout_id: 1, item_id: 1, request_id: 12, request_number: "MR-12", title: "Leak", amount_cents: 20000, status: "paid", method: "ach", reference: "ACH-1", paid_at: "2026-12-01T12:00:00Z" },
        { payout_id: 2, item_id: 2, request_id: 13, request_number: "MR-13", title: "Fan", amount_cents: 9000, status: "void", method: "check", reference: null, paid_at: "2026-11-01T12:00:00Z" },
      ]),
    );
    m = await mount(fake, createElement(WorkerPayoutsSection, {}));
    expect(text()).toContain("Your payments");
    expect(text()).toContain("Leak");
    expect(text()).not.toContain("Fan");
  });
});
