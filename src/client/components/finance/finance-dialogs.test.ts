/**
 * @vitest-environment happy-dom
 */
/**
 * The finance dialogs (wave 3 contract §1.5), cloned from the rent
 * PaymentDialog: cents typed as text (inputMode decimal) and parsed with
 * parseMoneyToCents; one idempotency key per open dialog and entity; a retry
 * after a lost response replays the key, a server rejection mints a new one;
 * the POSSIBLE_DUPLICATE warning with "Record anyway".
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AdjustmentDialog } from "./adjustment-dialog";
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
  UUID_RE,
  type FakeFinance,
  type Mounted,
} from "./finance-test-kit";
import { IssueInvoiceDialog } from "./issue-invoice-dialog";
import { defaultTxnCents, LandlordTxnDialog } from "./landlord-txn-dialog";
import { PayoutDialog } from "./payout-dialog";
import { ReasonDialog } from "./reason-dialog";

let fake: FakeFinance;
let m: Mounted | null = null;

beforeEach(() => {
  fake = fakeFinance();
});
afterEach(() => {
  m?.unmount();
  m = null;
});

const INVOICE = { id: 77, invoice_number: "LGM-2026-0001", total_cents: 24000, paid_cents: 10000, balance_cents: 14000 };
const txnOk = () =>
  ok(envelope({ transaction_id: 5, landlord_billing_status: "paid", balance_cents: 0 }));

function txnDialog(props: Partial<Parameters<typeof LandlordTxnDialog>[0]> = {}) {
  return createElement(LandlordTxnDialog, {
    open: true,
    onOpenChange: vi.fn(),
    invoice: INVOICE,
    ...props,
  });
}

describe("LandlordTxnDialog", () => {
  it("starts a payment at the balance, sends integer cents and the typed fields", async () => {
    const onSaved = vi.fn();
    const onOpenChange = vi.fn();
    fake.on("fin_record_landlord_txn", txnOk);
    m = await mount(fake, txnDialog({ onSaved, onOpenChange }));
    const amount = document.querySelector<HTMLInputElement>("#fin-txn-amount")!;
    expect(amount.value).toBe("140");
    expect(amount.getAttribute("inputmode")).toBe("decimal");
    expect(amount.type).toBe("text");
    expect(text()).toContain("LGM-2026-0001");

    await type("#fin-txn-amount", "$1,234.56");
    await choose("#fin-txn-method", "check");
    await type("#fin-txn-reference", "CHK-42");
    await click("Record payment", document.querySelector('[data-testid="landlord-txn-dialog"]')!);
    const call = lastCall(fake, "fin_record_landlord_txn");
    expect(call.args).toMatchObject({
      p_invoice_id: 77,
      p_type: "payment",
      p_amount_cents: 123456,
      p_method: "check",
      p_reference: "CHK-42",
      p_force_duplicate: false,
    });
    expect(String(call.args.p_idempotency_key)).toMatch(UUID_RE);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("refuses amounts that are not whole cents (no float parsing)", async () => {
    m = await mount(fake, txnDialog());
    for (const bad of ["12.345", "1e3", "abc", "-5", "0"]) {
      await type("#fin-txn-amount", bad);
      const submit = [...document.querySelectorAll<HTMLButtonElement>('button[type="submit"]')][0];
      expect(submit.disabled, bad).toBe(true);
    }
    expect(fake.calls).toHaveLength(0);
  });

  it("shows the duplicate warning; 'Record anyway' resends with the force flag", async () => {
    let n = 0;
    fake.on("fin_record_landlord_txn", (args) => {
      n += 1;
      if (!args.p_force_duplicate) {
        return fail({ code: "22023", hint: "POSSIBLE_DUPLICATE", message: "A matching transaction was recorded in the last 7 days" });
      }
      return txnOk();
    });
    const onSaved = vi.fn();
    m = await mount(fake, txnDialog({ onSaved }));
    await type("#fin-txn-reference", "CHK-1");
    await click("Record payment", document.querySelector('[data-testid="landlord-txn-dialog"]')!);
    expect(document.querySelector('[data-testid="duplicate-warning"]')).not.toBeNull();
    expect(text()).toMatch(/Possible duplicate.*Nothing was recorded/);
    expect(onSaved).not.toHaveBeenCalled();
    await click("Record anyway");
    expect(n).toBe(2);
    expect(lastCall(fake, "fin_record_landlord_txn").args.p_force_duplicate).toBe(true);
    expect(onSaved).toHaveBeenCalledTimes(1);
  });

  it("a lost response keeps the key (replay); a server rejection mints a new one", async () => {
    let mode: "network" | "reject" | "ok" = "network";
    fake.on("fin_record_landlord_txn", () => {
      if (mode === "network") throw new TypeError("Failed to fetch");
      if (mode === "reject") return fail({ code: "P0001", hint: "OVERPAYMENT", message: "This is more than the balance due" });
      return txnOk();
    });
    m = await mount(fake, txnDialog());
    const dialog = () => document.querySelector('[data-testid="landlord-txn-dialog"]')!;
    await click("Record payment", dialog());
    const k1 = lastCall(fake, "fin_record_landlord_txn").args.p_idempotency_key;
    expect(text()).toContain("couldn't reach the server");
    await click("Record payment", dialog());
    const k2 = lastCall(fake, "fin_record_landlord_txn").args.p_idempotency_key;
    expect(k2).toBe(k1);
    mode = "reject";
    await click("Record payment", dialog());
    expect(text()).toContain("more than the balance due");
    mode = "ok";
    await click("Record payment", dialog());
    const k4 = lastCall(fake, "fin_record_landlord_txn").args.p_idempotency_key;
    expect(k4).not.toBe(k1);
  });

  it("refund, credit and write-off: method only for cash moves; defaults follow the ledger", async () => {
    expect(defaultTxnCents("refund", INVOICE)).toBe(10000);
    expect(defaultTxnCents("write_off", INVOICE)).toBe(14000);
    expect(defaultTxnCents("credit", INVOICE)).toBe(0);
    fake.on("fin_record_landlord_txn", txnOk);
    m = await mount(fake, txnDialog({ initialType: "credit" }));
    expect(document.querySelector("#fin-txn-method")).toBeNull();
    await type("#fin-txn-amount", "25");
    await click("Record credit", document.querySelector('[data-testid="landlord-txn-dialog"]')!);
    expect(lastCall(fake, "fin_record_landlord_txn").args).toMatchObject({ p_type: "credit", p_amount_cents: 2500, p_method: null, p_reverses_id: null });
  });

  describe("reversing a credit or write-off", () => {
    const LEDGER = [
      { id: 40, invoice_id: 77, type: "credit" as const, amount_cents: 800, reverses_id: null, received_at: "2026-12-01T12:00:00Z", reference: "goodwill" },
      { id: 41, invoice_id: 77, type: "credit" as const, amount_cents: -300, reverses_id: 40, received_at: "2026-12-01T13:00:00Z", reference: null },
      { id: 42, invoice_id: 77, type: "write_off" as const, amount_cents: 1400, reverses_id: null, received_at: "2026-12-01T14:00:00Z", reference: null },
      { id: 43, invoice_id: 76, type: "credit" as const, amount_cents: 999, reverses_id: null, received_at: "2026-11-01T12:00:00Z", reference: null },
    ];
    const dialog = () => document.querySelector('[data-testid="landlord-txn-dialog"]')!;
    const entryOptions = () => [...document.querySelectorAll<HTMLOptionElement>("#fin-txn-reverses option")].map((o) => o.value);

    it("a credit lists this invoice's credits with a remainder; picking one reverses it (positive amount, reversesId set)", async () => {
      const onSaved = vi.fn();
      fake.on("fin_record_landlord_txn", txnOk);
      m = await mount(fake, txnDialog({ initialType: "credit", transactions: LEDGER, onSaved }));
      expect(entryOptions()).toEqual(["", "40"]);
      expect(text()).toContain("New credit");
      expect(text()).toContain("$5 left");
      await choose("#fin-txn-reverses", "40");
      expect(document.querySelector<HTMLInputElement>("#fin-txn-amount")!.value).toBe("5");
      expect(text()).toContain("Up to $5.");
      await click("Reverse credit", dialog());
      expect(lastCall(fake, "fin_record_landlord_txn").args).toMatchObject({
        p_invoice_id: 77, p_type: "credit", p_amount_cents: 500, p_method: null, p_reverses_id: 40,
      });
      expect(onSaved).toHaveBeenCalledWith({ type: "credit", reversesId: 40 });
    });

    it("a partial reversal is allowed; more than the remainder is refused before sending", async () => {
      fake.on("fin_record_landlord_txn", txnOk);
      m = await mount(fake, txnDialog({ initialType: "credit", transactions: LEDGER, initialReversesId: 40 }));
      expect((document.querySelector<HTMLSelectElement>("#fin-txn-reverses"))!.value).toBe("40");
      await type("#fin-txn-amount", "5.01");
      expect(text()).toContain("At most $5 is left to reverse.");
      const submit = () => [...document.querySelectorAll<HTMLButtonElement>('button[type="submit"]')][0];
      expect(submit().disabled).toBe(true);
      await type("#fin-txn-amount", "2.50");
      expect(submit().disabled).toBe(false);
      await click("Reverse credit", dialog());
      expect(lastCall(fake, "fin_record_landlord_txn").args).toMatchObject({ p_amount_cents: 250, p_reverses_id: 40 });
    });

    it("opens straight on a write-off reversal; changing the type goes back to a new entry", async () => {
      fake.on("fin_record_landlord_txn", txnOk);
      m = await mount(fake, txnDialog({ initialType: "write_off", transactions: LEDGER, initialReversesId: 42 }));
      expect(document.querySelector<HTMLInputElement>("#fin-txn-amount")!.value).toBe("14");
      expect(entryOptions()).toEqual(["", "42"]);
      await choose("#fin-txn-type", "payment");
      expect(document.querySelector("#fin-txn-reverses")).toBeNull();
      await choose("#fin-txn-type", "credit");
      expect((document.querySelector<HTMLSelectElement>("#fin-txn-reverses"))!.value).toBe("");
      await type("#fin-txn-amount", "3");
      await click("Record credit", dialog());
      expect(lastCall(fake, "fin_record_landlord_txn").args).toMatchObject({ p_type: "credit", p_amount_cents: 300, p_reverses_id: null });
    });

    it("no Entry choice without anything left to reverse", async () => {
      const done = [...LEDGER.slice(0, 2), { ...LEDGER[1], id: 44, amount_cents: -500 }];
      m = await mount(fake, txnDialog({ initialType: "credit", transactions: done, initialReversesId: 40 }));
      expect(document.querySelector("#fin-txn-reverses")).toBeNull();
      expect(hasButton("Record credit")).toBe(true);
    });
  });

  it("a new open is a new intent (new key)", async () => {
    fake.on("fin_record_landlord_txn", () => fail({ code: "P0001", hint: "OVERPAYMENT", message: "x" }));
    m = await mount(fake, txnDialog({ open: true }));
    await click("Record payment", document.querySelector('[data-testid="landlord-txn-dialog"]')!);
    const first = lastCall(fake, "fin_record_landlord_txn").args.p_idempotency_key;
    await m.rerender(txnDialog({ open: false }));
    await m.rerender(txnDialog({ open: true }));
    await click("Record payment", document.querySelector('[data-testid="landlord-txn-dialog"]')!);
    expect(lastCall(fake, "fin_record_landlord_txn").args.p_idempotency_key).not.toBe(first);
  });
});

describe("PayoutDialog", () => {
  const jobs = [
    { requestId: 12, label: "#MR-1 Leak", defaultCents: 20000 },
    { requestId: 13, label: "#MR-2 Fan", defaultCents: 15000 },
  ];

  it("defaults each job to the agreed pay and sends no amount for those", async () => {
    fake.on("fin_record_payout", () => ok(envelope({ payout_id: 3, total_cents: 35000, request_ids: [12, 13] })));
    const onSaved = vi.fn();
    m = await mount(fake, createElement(PayoutDialog, { open: true, onOpenChange: vi.fn(), staffId: 4, workerName: "Sam Fixit", jobs, onSaved }));
    expect(document.querySelector<HTMLInputElement>("#fin-payout-amount-12")!.value).toBe("200");
    expect(text()).toContain("$350");
    await type("#fin-payout-reference", "ACH-9");
    await click("Record payout", document.querySelector('[data-testid="payout-dialog"]')!);
    expect(lastCall(fake, "fin_record_payout").args).toMatchObject({
      p_staff_id: 4,
      p_items: [{ request_id: 12 }, { request_id: 13 }],
      p_method: "ach",
      p_reference: "ACH-9",
      p_note: null,
    });
    expect(onSaved).toHaveBeenCalled();
  });

  it("a different amount needs a note, then sends the amount in cents", async () => {
    fake.on("fin_record_payout", () => ok(envelope({ payout_id: 3, total_cents: 33000, request_ids: [12, 13] })));
    m = await mount(fake, createElement(PayoutDialog, { open: true, onOpenChange: vi.fn(), staffId: 4, workerName: "Sam", jobs }));
    await type("#fin-payout-amount-12", "180.50");
    const submit = () => [...document.querySelectorAll<HTMLButtonElement>('button[type="submit"]')][0];
    expect(submit().disabled).toBe(true);
    await type("#fin-payout-note", "Shorter job than quoted");
    expect(submit().disabled).toBe(false);
    await click("Record payout", document.querySelector('[data-testid="payout-dialog"]')!);
    expect(lastCall(fake, "fin_record_payout").args).toMatchObject({
      p_items: [{ request_id: 12, amount_cents: 18050 }, { request_id: 13 }],
      p_note: "Shorter job than quoted",
    });
  });

  it("shows NOT_DUE in words", async () => {
    fake.on("fin_record_payout", () => fail({ code: "P0001", hint: "NOT_DUE", message: "A job in this payout is already paid or scheduled" }));
    m = await mount(fake, createElement(PayoutDialog, { open: true, onOpenChange: vi.fn(), staffId: 4, workerName: "Sam", jobs: [jobs[0]] }));
    await click("Record payout", document.querySelector('[data-testid="payout-dialog"]')!);
    expect(text()).toContain("not due for a payout");
  });
});

describe("AdjustmentDialog", () => {
  it("accepts a negative amount and the row_version guard", async () => {
    fake.on("fin_record_adjustment", () =>
      ok(envelope({ adjustment_id: 1, landlord_billing_status: "paid", worker_payout_status: "paid" })),
    );
    m = await mount(fake, createElement(AdjustmentDialog, { open: true, onOpenChange: vi.fn(), requestId: 12, rowVersion: 9, disputeOpen: false }));
    await choose("#fin-adjust-side", "worker");
    await type("#fin-adjust-amount", "-25.50");
    await type("#fin-adjust-reason", "Overpaid materials");
    await click("Save", document.querySelector('[data-testid="adjustment-dialog"]')!);
    expect(lastCall(fake, "fin_record_adjustment").args).toMatchObject({
      p_request_id: 12,
      p_side: "worker",
      p_amount_cents: -2550,
      p_reason: "Overpaid materials",
      p_kind: "adjustment",
      p_expected_version: 9,
    });
  });

  it("opens a dispute without an amount; offers 'resolve' while one is open", async () => {
    fake.on("fin_record_adjustment", () =>
      ok(envelope({ adjustment_id: 1, landlord_billing_status: "disputed", worker_payout_status: "due" })),
    );
    m = await mount(fake, createElement(AdjustmentDialog, { open: true, onOpenChange: vi.fn(), requestId: 12, rowVersion: 9, disputeOpen: false }));
    await choose("#fin-adjust-kind", "dispute");
    expect(document.querySelector("#fin-adjust-side")).toBeNull();
    await type("#fin-adjust-reason", "Owner says the leak is back");
    await click("Save", document.querySelector('[data-testid="adjustment-dialog"]')!);
    expect(lastCall(fake, "fin_record_adjustment").args).toMatchObject({ p_kind: "dispute", p_side: "landlord", p_amount_cents: 0 });
    m.unmount();
    m = await mount(fake, createElement(AdjustmentDialog, { open: true, onOpenChange: vi.fn(), requestId: 12, rowVersion: 9, disputeOpen: true }));
    const kinds = [...document.querySelectorAll<HTMLOptionElement>("#fin-adjust-kind option")].map((o) => o.value);
    expect(kinds).toEqual(["adjustment", "dispute_resolved"]);
  });
});

describe("IssueInvoiceDialog and ReasonDialog", () => {
  it("issues with the net-15 due date and the request's row_version", async () => {
    fake.on("fin_issue_invoice", () => ok(envelope({ invoice_id: 9, invoice_number: "LGM-2026-0009", total_cents: 24000 })));
    const onSaved = vi.fn();
    m = await mount(fake, createElement(IssueInvoiceDialog, { open: true, onOpenChange: vi.fn(), requestId: 12, rowVersion: 9, totalCents: 24000, onSaved }));
    expect(text()).toContain("$240");
    const due = document.querySelector<HTMLInputElement>("#fin-issue-due")!.value;
    const expected = new Date();
    expected.setDate(expected.getDate() + 15);
    expect(due).toBe(
      `${expected.getFullYear()}-${String(expected.getMonth() + 1).padStart(2, "0")}-${String(expected.getDate()).padStart(2, "0")}`,
    );
    await click("Issue invoice", document.querySelector('[data-testid="issue-invoice-dialog"]')!);
    expect(lastCall(fake, "fin_issue_invoice").args).toMatchObject({ p_request_id: 12, p_due_date: due, p_expected_version: 9 });
    expect(onSaved).toHaveBeenCalledWith("LGM-2026-0009");
  });

  it("void needs a reason and maps HAS_PAYMENTS", async () => {
    const onSubmit = vi.fn(async () => {
      throw Object.assign(new Error("x"), {});
    });
    fake.on("fin_void_invoice", () => fail({ code: "P0001", hint: "HAS_PAYMENTS", message: "Money is recorded" }));
    m = await mount(
      fake,
      createElement(ReasonDialog, {
        open: true,
        onOpenChange: vi.fn(),
        title: "Void invoice",
        submitLabel: "Void invoice",
        scope: "void:77",
        onSubmit: (reason: string, key: string) => fake.api.voidInvoice({ invoiceId: 77, reason, idempotencyKey: key }),
      }),
    );
    void onSubmit;
    const submit = () => [...document.querySelectorAll<HTMLButtonElement>('button[type="submit"]')][0];
    expect(submit().disabled).toBe(true);
    await type("#fin-reason", "Wrong price");
    await click("Void invoice", document.querySelector('[role="dialog"]')!);
    expect(lastCall(fake, "fin_void_invoice").args).toMatchObject({ p_invoice_id: 77, p_reason: "Wrong price" });
    expect(text()).toContain("Refund payments and reverse credits or write-offs before voiding");
    expect(hasButton("Void invoice")).toBe(true);
  });
});
