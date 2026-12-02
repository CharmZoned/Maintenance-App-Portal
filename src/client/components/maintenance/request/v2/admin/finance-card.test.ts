/**
 * @vitest-environment happy-dom
 */
/**
 * The admin finance card (wave 3 contract §1.5): statuses from the server,
 * which actions show in which state, and that each action opens its dialog
 * and calls the right fin_* RPC, then refetches.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  choose,
  click,
  envelope,
  fakeFinance,
  hasButton,
  lastCall,
  mount,
  ok,
  text,
  type,
  type FakeFinance,
  type Mounted,
} from "@/components/finance/finance-test-kit";
import type { AdminFinance } from "@/lib/finance";
import { workflowApi } from "@/lib/maintenance-workflow";
import type { AdminPanelContext } from "./admin-action";
import { order, staff, view } from "./admin-panel.test-kit";
import { FinanceCard, financeActions } from "./finance-card";

let fake: FakeFinance;
let m: Mounted | null = null;

beforeEach(() => {
  fake = fakeFinance();
});
afterEach(() => {
  m?.unmount();
  m = null;
});

function finance(partial: Partial<AdminFinance> = {}): AdminFinance {
  return {
    request_id: 12,
    landlord_billing_status: "unbilled",
    worker_payout_status: "due",
    settlement_status: "open",
    original_landlord_price_cents: 24000,
    final_landlord_price_cents: 24000,
    original_worker_comp_cents: 20000,
    final_worker_comp_cents: 20000,
    cost_known: true,
    invoice_id: null,
    invoiced_cents: null,
    landlord_paid_cents: 0,
    landlord_credited_cents: 0,
    landlord_written_off_cents: 0,
    landlord_balance_cents: null,
    worker_paid_cents: 0,
    landlord_adjustments_cents: 0,
    worker_adjustments_cents: 0,
    dispute_open: false,
    settled_at: null,
    invoice: null,
    invoices: [],
    transactions: [],
    payout_items: [],
    adjustments: [],
    ...partial,
  };
}

const LIVE = {
  id: 77, request_id: 12, price_version_id: 31, landlord_id: 1, invoice_number: "LGM-2026-0001", total_cents: 24000,
  status: "issued" as const, issued_at: "2026-12-01T12:00:00Z", due_date: "2026-12-16", voided_at: null,
  paid_cents: 10000, credited_cents: 0, written_off_cents: 0, balance_cents: 14000, ledger_status: "partially_paid" as const,
};

function ctx(f: AdminFinance, stage = "closed"): AdminPanelContext & { onChanged: ReturnType<typeof vi.fn>; notifySuccess: ReturnType<typeof vi.fn> } {
  return {
    requestId: 12,
    order: order({ assigned_staff_id: 4, status: "closed" }),
    view: view({ work_stage: stage as never, my_action: null, row_version: 9, finance: f }),
    staff,
    staffLoading: false,
    api: workflowApi,
    notifySuccess: vi.fn(),
    notifyStale: vi.fn(),
    onChanged: vi.fn(async () => undefined),
  };
}

describe("FinanceCard", () => {
  it("renders nothing without a finance view", async () => {
    const c = ctx(finance());
    c.view = { ...c.view, finance: undefined };
    m = await mount(fake, createElement(FinanceCard, { ctx: c }));
    expect(document.querySelector('[data-testid="finance-card"]')).toBeNull();
  });

  it("closed and unbilled: issue invoice and record payout; never 'Paid'", async () => {
    m = await mount(fake, createElement(FinanceCard, { ctx: ctx(finance()) }));
    expect(text()).toContain("Not invoiced");
    expect(text()).toContain("Payout due");
    expect(text()).not.toMatch(/\bPaid\b/);
    expect(hasButton("Issue invoice")).toBe(true);
    expect(hasButton("Record payout")).toBe(true);
    expect(hasButton("Record payment")).toBe(false);
    expect(hasButton("Void invoice")).toBe(false);
  });

  it("issues the invoice with the row_version, then refetches", async () => {
    fake.on("fin_issue_invoice", () => ok(envelope({ invoice_id: 77, invoice_number: "LGM-2026-0001", total_cents: 24000 })));
    const c = ctx(finance());
    m = await mount(fake, createElement(FinanceCard, { ctx: c }));
    await click("Issue invoice");
    await click("Issue invoice", document.querySelector('[data-testid="issue-invoice-dialog"]')!);
    expect(lastCall(fake, "fin_issue_invoice").args).toMatchObject({ p_request_id: 12, p_expected_version: 9 });
    expect(c.notifySuccess).toHaveBeenCalledWith("Invoice LGM-2026-0001 issued");
    expect(c.onChanged).toHaveBeenCalled();
  });

  it("a live, partly paid invoice offers payment, refund, credit and write-off but not void", async () => {
    const f = finance({ landlord_billing_status: "partially_paid", invoice: LIVE, invoices: [LIVE], invoice_id: 77 });
    expect(financeActions(f, "closed")).toMatchObject({ issue: false, voidInvoice: false, payment: true, refund: true, credit: true, writeOff: true });
    fake.on("fin_record_landlord_txn", () => ok(envelope({ transaction_id: 5, landlord_billing_status: "paid", balance_cents: 0 })));
    const c = ctx(f);
    m = await mount(fake, createElement(FinanceCard, { ctx: c }));
    expect(document.querySelector('[data-testid="finance-invoice"] [data-figure="balance"]')!.textContent).toBe("$140");
    await click("Record payment");
    expect(document.querySelector<HTMLInputElement>("#fin-txn-amount")!.value).toBe("140");
    await type("#fin-txn-reference", "CHK-9");
    await click("Record payment", document.querySelector('[data-testid="landlord-txn-dialog"]')!);
    expect(lastCall(fake, "fin_record_landlord_txn").args).toMatchObject({ p_invoice_id: 77, p_amount_cents: 14000, p_type: "payment" });
    expect(c.onChanged).toHaveBeenCalled();
  });

  it("an unpaid invoice can be voided with a reason", async () => {
    const live = { ...LIVE, paid_cents: 0, balance_cents: 24000, ledger_status: "invoiced" as const };
    fake.on("fin_void_invoice", () => ok(envelope({ invoice_id: 77, landlord_billing_status: "unbilled" })));
    m = await mount(fake, createElement(FinanceCard, { ctx: ctx(finance({ landlord_billing_status: "invoiced", invoice: live, invoices: [live] })) }));
    expect(hasButton("Refund")).toBe(false);
    await click("Void invoice");
    await type("#fin-reason", "Wrong price");
    await click("Void invoice", document.querySelector('[role="dialog"]')!);
    expect(lastCall(fake, "fin_void_invoice").args).toMatchObject({ p_invoice_id: 77, p_reason: "Wrong price" });
  });

  it("a credit on the live invoice hides Void until reversed; its ledger row offers Reverse", async () => {
    const credit = { id: 40, invoice_id: 77, type: "credit" as const, amount_cents: 500, method: "other" as const, received_at: "2026-12-01T12:00:00Z", reference: null, reverses_id: null, created_at: "2026-12-01T12:00:00Z" };
    const live = { ...LIVE, paid_cents: 0, credited_cents: 500, balance_cents: 23500, ledger_status: "invoiced" as const };
    const f = finance({ landlord_billing_status: "invoiced", invoice: live, invoices: [live], invoice_id: 77, transactions: [credit] });
    expect(financeActions(f, "closed").voidInvoice).toBe(false);
    fake.on("fin_record_landlord_txn", () => ok(envelope({ transaction_id: 41, landlord_billing_status: "invoiced", balance_cents: 24000 })));
    const c = ctx(f);
    m = await mount(fake, createElement(FinanceCard, { ctx: c }));
    expect(hasButton("Void invoice")).toBe(false);
    expect(document.querySelector('[data-testid="finance-void-hint"]')).not.toBeNull();
    await click("Reverse credit of $5");
    expect(document.querySelector<HTMLSelectElement>("#fin-txn-reverses")!.value).toBe("40");
    expect(document.querySelector<HTMLInputElement>("#fin-txn-amount")!.value).toBe("5");
    await click("Reverse credit", document.querySelector('[data-testid="landlord-txn-dialog"]')!);
    expect(lastCall(fake, "fin_record_landlord_txn").args).toMatchObject({ p_invoice_id: 77, p_type: "credit", p_amount_cents: 500, p_reverses_id: 40 });
    expect(c.notifySuccess).toHaveBeenCalledWith("Credit reversed");
    expect(c.onChanged).toHaveBeenCalled();

    // After the refetch: the credit nets to zero, the row reads as a reversal, Void is back.
    m.unmount();
    const reversal = { ...credit, id: 41, amount_cents: -500, reverses_id: 40 };
    const netted = { ...live, credited_cents: 0, balance_cents: 24000 };
    const after = finance({ landlord_billing_status: "invoiced", invoice: netted, invoices: [netted], invoice_id: 77, transactions: [reversal, credit] });
    expect(financeActions(after, "closed").voidInvoice).toBe(true);
    m = await mount(fake, createElement(FinanceCard, { ctx: ctx(after) }));
    expect(text()).toContain("Credit reversal");
    expect(hasButton("Reverse")).toBe(false);
    expect(hasButton("Void invoice")).toBe(true);
    expect(document.querySelector('[data-testid="finance-void-hint"]')).toBeNull();
  });

  it("a full write-off (balance 0) can still be reversed; the Credit button records a plain credit", async () => {
    const wo = { id: 50, invoice_id: 77, type: "write_off" as const, amount_cents: 24000, method: "other" as const, received_at: "2026-12-01T12:00:00Z", reference: null, reverses_id: null, created_at: "2026-12-01T12:00:00Z" };
    const live = { ...LIVE, paid_cents: 0, written_off_cents: 24000, balance_cents: 0, ledger_status: "written_off" as const };
    const f = finance({ landlord_billing_status: "written_off", invoice: live, invoices: [live], invoice_id: 77, transactions: [wo] });
    expect(financeActions(f, "closed")).toMatchObject({ voidInvoice: false, writeOff: false });
    fake.on("fin_record_landlord_txn", () => ok(envelope({ transaction_id: 51, landlord_billing_status: "invoiced", balance_cents: 0 })));
    const c = ctx(f);
    m = await mount(fake, createElement(FinanceCard, { ctx: c }));
    expect(hasButton("Write off")).toBe(false);
    expect(hasButton("Reverse")).toBe(true);

    await click("Reverse write-off of $240");
    expect(document.querySelector<HTMLSelectElement>("#fin-txn-reverses")!.value).toBe("50");
    await choose("#fin-txn-reverses", "");
    expect(document.querySelector<HTMLInputElement>("#fin-txn-amount")!.value).toBe("");
    await choose("#fin-txn-reverses", "50");
    await type("#fin-txn-amount", "40");
    await click("Reverse write-off", document.querySelector('[data-testid="landlord-txn-dialog"]')!);
    expect(lastCall(fake, "fin_record_landlord_txn").args).toMatchObject({ p_type: "write_off", p_amount_cents: 4000, p_reverses_id: 50 });
    expect(c.notifySuccess).toHaveBeenCalledWith("Write-off reversed");

    m.unmount();
    m = await mount(fake, createElement(FinanceCard, { ctx: c }));
    await click("Credit");
    expect(document.querySelector("#fin-txn-reverses")).toBeNull();
    await type("#fin-txn-amount", "10");
    await click("Record credit", document.querySelector('[data-testid="landlord-txn-dialog"]')!);
    expect(lastCall(fake, "fin_record_landlord_txn").args).toMatchObject({ p_type: "credit", p_amount_cents: 1000, p_reverses_id: null });
    expect(c.notifySuccess).toHaveBeenCalledWith("Credit recorded");
  });

  it("a paid-out job offers 'Void payout' and lists the payout; the worker due job pays the assigned worker", async () => {
    const item = {
      id: 1, payout_id: 3, request_id: 12, amount_cents: 20000, kind: "payout" as const, voided: false, payout_status: "paid" as const,
      staff_id: 4, method: "ach" as const, reference: "ACH-1", paid_at: "2026-12-01T12:00:00Z", payout_total_cents: 20000, created_at: "2026-12-01T12:00:00Z",
    };
    fake.on("fin_void_payout", () => ok(envelope({ payout_id: 3, request_ids: [12] })));
    m = await mount(fake, createElement(FinanceCard, { ctx: ctx(finance({ worker_payout_status: "paid", payout_items: [item], worker_paid_cents: 20000 })) }));
    expect(text()).toContain("Paid out");
    expect(hasButton("Record payout")).toBe(false);
    await click("Void payout");
    await type("#fin-reason", "Bounced");
    await click("Void payout", document.querySelector('[role="dialog"]')!);
    expect(lastCall(fake, "fin_void_payout").args).toMatchObject({ p_payout_id: 3, p_reason: "Bounced" });

    m.unmount();
    fake.on("fin_record_payout", () => ok(envelope({ payout_id: 4, total_cents: 20000, request_ids: [12] })));
    m = await mount(fake, createElement(FinanceCard, { ctx: ctx(finance()) }));
    await click("Record payout");
    expect(text()).toContain("Sam Fixit");
    await click("Record payout", document.querySelector('[data-testid="payout-dialog"]')!);
    expect(lastCall(fake, "fin_record_payout").args).toMatchObject({ p_staff_id: 4, p_items: [{ request_id: 12 }] });
  });

  it("not closed: no issue and no payout, but adjustments are possible", async () => {
    m = await mount(fake, createElement(FinanceCard, { ctx: ctx(finance({ landlord_billing_status: "not_billable", worker_payout_status: "not_due" }), "in_progress") }));
    expect(text()).toContain("Not billable yet");
    expect(hasButton("Issue invoice")).toBe(false);
    expect(hasButton("Record payout")).toBe(false);
    expect(hasButton("Adjustment")).toBe(true);
  });
});
