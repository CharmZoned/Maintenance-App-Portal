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
  fail,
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
import { FinanceCard, financeActions, payableWorkers, voidPayoutText } from "./finance-card";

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
  // One worker, the assigned Sam (id 4), whose own status is the job's unless a test passes worker_balances.
  const status = partial.worker_payout_status ?? "due";
  const sam = { staff_id: 4, staff_name: "Sam Fixit", status, outstanding_cents: status === "paid" ? 0 : null, is_assigned: true };
  return {
    worker_balances: [sam],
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

describe("FinanceCard worker payouts after an adjustment, and former workers", () => {
  const PAID_ITEM = {
    id: 1, payout_id: 3, request_id: 12, amount_cents: 20000, kind: "payout" as const, voided: false, payout_status: "paid" as const,
    staff_id: 4, method: "ach" as const, reference: "ACH-1", paid_at: "2026-12-01T12:00:00Z", payout_total_cents: 20000, created_at: "2026-12-01T12:00:00Z",
  };

  it("payableWorkers: adjusted / clawback_pending stay payable with the outstanding (positive) as the default; only on a closed job", () => {
    const adjusted = finance({
      worker_payout_status: "adjusted",
      worker_balances: [{ staff_id: 4, staff_name: "Sam Fixit", status: "adjusted", outstanding_cents: 1500, is_assigned: true }],
    });
    expect(payableWorkers(adjusted, "closed")).toEqual([
      { staffId: 4, staffName: "Sam Fixit", isAssigned: true, status: "adjusted", kind: "adjustment", defaultCents: 1500 },
    ]);
    expect(financeActions(adjusted, "closed").payout).toBe(true);
    expect(payableWorkers(adjusted, "in_progress")).toEqual([]);

    const clawback = finance({
      worker_payout_status: "clawback_pending",
      worker_balances: [{ staff_id: 4, staff_name: "Sam Fixit", status: "clawback_pending", outstanding_cents: -3000, is_assigned: true }],
    });
    expect(payableWorkers(clawback, "closed")).toMatchObject([{ kind: "clawback", defaultCents: 3000 }]);

    // Due: the agreed pay, never the outstanding.
    expect(payableWorkers(finance(), "closed")).toMatchObject([{ staffId: 4, kind: "payout", defaultCents: 20000 }]);
    expect(financeActions(finance({ worker_payout_status: "paid" }), "closed").payout).toBe(false);
  });

  it("adjusted: shows what is still owed and pays it as the default (no amount sent = the outstanding)", async () => {
    fake.on("fin_record_payout", () => ok(envelope({ payout_id: 5, total_cents: 1500, request_ids: [12] })));
    const c = ctx(finance({
      worker_payout_status: "adjusted",
      payout_items: [PAID_ITEM],
      worker_balances: [{ staff_id: 4, staff_name: "Sam Fixit", status: "adjusted", outstanding_cents: 1500, is_assigned: true }],
    }));
    m = await mount(fake, createElement(FinanceCard, { ctx: c }));
    expect(text(document.querySelector('[data-testid="finance-worker-balances"]')!)).toContain("Sam Fixit · still owed to the worker$15");
    expect(hasButton("Record payout")).toBe(false);
    await click("Pay $15 still owed");
    const dialog = document.querySelector('[data-testid="payout-dialog"]')!;
    expect(text(dialog)).toContain("Still owed to the worker $15");
    expect(text(dialog)).not.toContain("Agreed pay");
    expect(document.querySelector<HTMLInputElement>("#fin-payout-amount-12")!.value).toBe("15");
    await click("Record payout", dialog);
    const sent = lastCall(fake, "fin_record_payout").args as { p_staff_id: number; p_items: Array<Record<string, unknown>> };
    expect(sent.p_staff_id).toBe(4);
    // No amount (the default), plus what the card showed: a top-up of $15.
    expect(sent.p_items).toEqual([{ request_id: 12, expected_kind: "adjustment", expected_default_cents: 1500 }]);
    expect(c.notifySuccess).toHaveBeenCalledWith("Payout recorded");
  });

  it("a stale view: the server says the balance changed, and the dialog says so and stays open", async () => {
    fake.on("fin_record_payout", () =>
      fail({ code: "P0001", hint: "BALANCE_CHANGED", message: "What is owed on a job in this payout changed: reload and check" }));
    const c = ctx(finance({
      worker_payout_status: "clawback_pending",
      payout_items: [PAID_ITEM],
      worker_balances: [{ staff_id: 4, staff_name: "Sam Fixit", status: "clawback_pending", outstanding_cents: -3000, is_assigned: true }],
    }));
    m = await mount(fake, createElement(FinanceCard, { ctx: c }));
    await click("Collect $30 clawback");
    const dialog = document.querySelector('[data-testid="payout-dialog"]')!;
    await click("Record clawback", dialog);
    expect(lastCall(fake, "fin_record_payout").args).toMatchObject({
      p_items: [{ request_id: 12, expected_kind: "clawback", expected_default_cents: 3000 }],
    });
    expect(text(dialog)).toContain("The balance changed since this was opened. Reload and check");
    expect(document.querySelector('[data-testid="payout-dialog"]')).not.toBeNull();
    expect(c.notifySuccess).not.toHaveBeenCalled();
  });

  it("Void names what it voids: a former worker's clawback, with what happens after", async () => {
    const clawbackItem = { ...PAID_ITEM, id: 9, payout_id: 8, kind: "clawback" as const, amount_cents: -2000, payout_total_cents: -2000 };
    const bItem = { ...PAID_ITEM, id: 2, payout_id: 4, staff_id: 5, amount_cents: 15000, payout_total_cents: 15000 };
    fake.on("fin_void_payout", () => ok(envelope({ payout_id: 8, request_ids: [12] })));
    const c = ctx(finance({
      worker_payout_status: "paid",
      payout_items: [clawbackItem, bItem, PAID_ITEM],
      worker_balances: [
        { staff_id: 5, staff_name: "Ada Bell", status: "paid", outstanding_cents: 0, is_assigned: true },
        { staff_id: 4, staff_name: "Sam Fixit", status: "paid", outstanding_cents: 0, is_assigned: false },
      ],
    }));
    m = await mount(fake, createElement(FinanceCard, { ctx: c }));
    expect(hasButton("Void payout")).toBe(false);
    await click("Void clawback · Sam Fixit");
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(text(dialog)).toContain("The $20 clawback from Sam Fixit is undone: they owe it again.");
    expect(text(dialog)).not.toContain("becomes due again");
    await type("#fin-reason", "Check bounced");
    await click("Void clawback", dialog);
    expect(lastCall(fake, "fin_void_payout").args).toMatchObject({ p_payout_id: 8, p_reason: "Check bounced" });
    expect(c.notifySuccess).toHaveBeenCalledWith("Clawback voided");
  });

  it("voidPayoutText: the assigned worker's pay is due again; a former worker's can't be paid again; a top-up is owed again", () => {
    expect(voidPayoutText(PAID_ITEM, "Sam Fixit", true, false)).toEqual({
      label: "Void payout", title: "Void payout", description: "Sam Fixit's pay for this job becomes due again.", done: "Payout voided",
    });
    expect(voidPayoutText(PAID_ITEM, "Sam Fixit", false, true)).toMatchObject({
      label: "Void payout · Sam Fixit",
      description: "Sam Fixit is no longer this job's worker: after the void they can't be paid for it again.",
    });
    expect(voidPayoutText({ ...PAID_ITEM, kind: "adjustment", amount_cents: 1500, payout_total_cents: 4500 }, "Sam Fixit", true, false)).toMatchObject({
      label: "Void top-up",
      description: "The $15 top-up to Sam Fixit is undone: it is owed to them again. The other jobs in the same payout are voided too.",
    });
  });

  it("a former worker's clawback is offered next to the assigned worker; a different amount needs a note and is sent", async () => {
    fake.on("fin_record_payout", () => ok(envelope({ payout_id: 6, total_cents: -1500, request_ids: [12] })));
    const c = ctx(finance({
      worker_payout_status: "clawback_pending",
      payout_items: [PAID_ITEM, { ...PAID_ITEM, id: 2, payout_id: 4, staff_id: 5, amount_cents: 15000, payout_total_cents: 15000 }],
      worker_balances: [
        { staff_id: 5, staff_name: "Ada Bell", status: "paid", outstanding_cents: 0, is_assigned: true },
        { staff_id: 4, staff_name: "Sam Fixit", status: "clawback_pending", outstanding_cents: -2000, is_assigned: false },
      ],
    }));
    m = await mount(fake, createElement(FinanceCard, { ctx: c }));
    expect(text(document.querySelector('[data-testid="finance-worker-balances"]')!)).toContain("Sam Fixit (former worker) · owed back by the worker$20");
    expect(text(document.querySelector('[data-testid="finance-payouts"]')!)).toContain("Ada Bell");
    await click("Collect $20 clawback · Sam Fixit");
    const dialog = document.querySelector('[data-testid="payout-dialog"]')!;
    expect(text(dialog)).toContain("Record clawback");
    expect(text(dialog)).toContain("Sam Fixit · 1 job · $20 back from the worker");
    expect(text(dialog)).toContain("Owed back by the worker $20");
    await type("#fin-payout-amount-12", "15");
    expect(document.querySelector("#fin-payout-note")).not.toBeNull();
    await type("#fin-payout-note", "Paid back in part");
    await click("Record clawback", dialog);
    expect(lastCall(fake, "fin_record_payout").args).toMatchObject({
      p_staff_id: 4, p_items: [{ request_id: 12, amount_cents: 1500 }], p_note: "Paid back in part",
    });
    expect(c.notifySuccess).toHaveBeenCalledWith("Clawback recorded");
  });

  it("the assigned worker due and a former worker owed a top-up: one button each, named", async () => {
    m = await mount(fake, createElement(FinanceCard, { ctx: ctx(finance({
      worker_balances: [
        { staff_id: 4, staff_name: "Sam Fixit", status: "due", outstanding_cents: null, is_assigned: true },
        { staff_id: 5, staff_name: "Ada Bell", status: "adjusted", outstanding_cents: 2500, is_assigned: false },
      ],
    })) }));
    expect(hasButton("Record payout · Sam Fixit")).toBe(true);
    expect(hasButton("Pay $25 still owed · Ada Bell")).toBe(true);
  });
});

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
