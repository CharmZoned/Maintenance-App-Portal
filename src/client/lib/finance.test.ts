/**
 * lib/finance: wrappers on a fake client (argument shapes, client-side input
 * checks, response parsing), error copy, and the small formatters.
 */
import { describe, expect, it } from "vitest";
import {
  bpsPercent,
  canVoidInvoice,
  createFinanceApi,
  dateToInstant,
  defaultDueDate,
  describeFinanceFailure,
  isPossibleDuplicate,
  keepKeyAfter,
  money,
  myInvoiceSchema,
  myPayoutSchema,
  percentTextToBps,
  reversibleTxns,
  type FinanceRpcResponse,
} from "./finance";
import { isWorkflowError, toWorkflowError, WorkflowError } from "./workflow-errors";

const KEY = "0b7c3a1e-2f4d-4a6b-8c9d-0e1f2a3b4c5d";

function fake(reply: (fn: string, args: Record<string, unknown>) => FinanceRpcResponse) {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const client: any = {
    rpc: (fn: string, args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return Promise.resolve(reply(fn, args));
    },
  };
  return { api: createFinanceApi(client), calls };
}

const env = (result: unknown) => ({ data: { request_id: 12, row_version: 3, work_stage: "closed", result }, error: null });

describe("finance wrappers", () => {
  it("records a landlord transaction with snake_case args and a local date at noon", async () => {
    const { api, calls } = fake(() => env({ transaction_id: 1, landlord_billing_status: "paid", balance_cents: 0 }));
    const res = await api.recordLandlordTxn({
      invoiceId: 7, type: "payment", amountCents: 12345, method: "check", receivedAt: "2026-12-01", reference: " CHK-1 ", idempotencyKey: KEY,
    });
    expect(res.result.landlord_billing_status).toBe("paid");
    expect(calls[0].fn).toBe("fin_record_landlord_txn");
    expect(calls[0].args).toMatchObject({
      p_invoice_id: 7, p_type: "payment", p_amount_cents: 12345, p_method: "check", p_reference: "CHK-1",
      p_reverses_id: null, p_force_duplicate: false, p_idempotency_key: KEY,
    });
    expect(calls[0].args.p_received_at).toBe(dateToInstant("2026-12-01"));
  });

  it("checks input before calling: whole positive cents, a method for cash, a UUID key", async () => {
    const { api, calls } = fake(() => env({}));
    const base = { invoiceId: 7, type: "payment" as const, method: "ach" as const, idempotencyKey: KEY };
    await expect(api.recordLandlordTxn({ ...base, amountCents: 12.5 })).rejects.toMatchObject({ kind: "invalid_input", field: "amountCents" });
    await expect(api.recordLandlordTxn({ ...base, amountCents: 0 })).rejects.toMatchObject({ field: "amountCents" });
    await expect(api.recordLandlordTxn({ ...base, amountCents: 100, method: null })).rejects.toMatchObject({ field: "method" });
    await expect(api.recordLandlordTxn({ ...base, amountCents: 100, idempotencyKey: "nope" })).rejects.toMatchObject({ field: "idempotencyKey" });
    await expect(api.recordAdjustment({ requestId: 1, side: "worker", amountCents: 0, reason: "x", expectedVersion: 1, idempotencyKey: KEY })).rejects.toMatchObject({ field: "amountCents" });
    await expect(api.recordPayout({ staffId: 4, items: [], method: "ach", idempotencyKey: KEY })).rejects.toMatchObject({ field: "items" });
    await expect(api.upsertMarkupRule({ scope: "default", markupBps: 1500, minBps: 2500, maxBps: 2000, idempotencyKey: KEY })).rejects.toMatchObject({ field: "minBps" });
    await expect(api.myBilled(1999)).rejects.toMatchObject({ field: "year" });
    expect(calls).toHaveLength(0);
  });

  it("sends payout items with optional amounts and parses report rows", async () => {
    const { api, calls } = fake((fn) =>
      fn === "fin_record_payout"
        ? env({ payout_id: 2, total_cents: 30000, request_ids: [1, 2] })
        : { data: [{ landlord_id: 1, landlord_name: "Pat", invoice_count: 1, bucket_0_cents: 5, bucket_30_cents: 0, bucket_60_cents: 0, bucket_90_cents: 0, balance_cents: 5, oldest_due_date: null }], error: null },
    );
    await api.recordPayout({ staffId: 4, items: [{ requestId: 1 }, { requestId: 2, amountCents: 10000 }], method: "zelle", note: "Short job", idempotencyKey: KEY });
    expect(calls[0].args).toMatchObject({ p_staff_id: 4, p_items: [{ request_id: 1 }, { request_id: 2, amount_cents: 10000 }], p_method: "zelle", p_note: "Short job", p_paid_at: null });
    const rows = await api.report("ar_aging", null, "2026-12-31");
    expect(rows[0].balance_cents).toBe(5);
    expect(calls[1].args).toEqual({ p_kind: "ar_aging", p_from: null, p_to: "2026-12-31" });
  });

  it("sends what the office saw per payout item (expected kind and default) and checks it first", async () => {
    const { api, calls } = fake(() => env({ payout_id: 3, total_cents: -3000, request_ids: [1] }));
    await api.recordPayout({
      staffId: 4, items: [{ requestId: 1, expectedKind: "clawback", expectedDefaultCents: 3000 }], method: "zelle", idempotencyKey: KEY,
    });
    expect(calls[0].args).toMatchObject({ p_items: [{ request_id: 1, expected_kind: "clawback", expected_default_cents: 3000 }] });
    await expect(api.recordPayout({
      staffId: 4, items: [{ requestId: 1, expectedKind: "refund" as never }], method: "ach", idempotencyKey: KEY,
    })).rejects.toMatchObject({ field: "items[0].expectedKind" });
    expect(calls).toHaveLength(1);
  });

  it("reads a SQL NULL list as [] and refuses a response off contract", async () => {
    const { api } = fake((fn) => (fn === "fin_my_invoices" ? { data: null, error: null } : { data: [{ amount_cents: "lots" }], error: null }));
    expect(await api.myInvoices()).toEqual([]);
    await expect(api.myPayouts()).rejects.toMatchObject({ kind: "unknown", code: "CLIENT_SCHEMA" });
  });

  it("retries a serialization failure once with the same arguments", async () => {
    let n = 0;
    const { api, calls } = fake(() => {
      n += 1;
      return n === 1 ? { data: null, error: { code: "40001", message: "could not serialize" } } : env({ invoice_id: 1, invoice_number: "LGM-2026-0001", total_cents: 100 });
    });
    await api.issueInvoice({ requestId: 1, expectedVersion: 2, idempotencyKey: KEY });
    expect(calls).toHaveLength(2);
    expect(calls[1].args).toEqual(calls[0].args);
  });
});

describe("finance errors", () => {
  it("recognises the soft duplicate guard and maps business hints to copy", () => {
    const dup = toWorkflowError({ code: "22023", hint: "POSSIBLE_DUPLICATE", message: "A matching transaction was recorded" });
    expect(isPossibleDuplicate(dup)).toBe(true);
    expect(describeFinanceFailure(dup)).toMatchObject({ duplicate: true });
    expect(describeFinanceFailure(toWorkflowError({ code: "P0001", hint: "OVERPAYMENT", message: "x" })).message).toMatch(/credit instead/);
    expect(describeFinanceFailure(toWorkflowError({ code: "P0001", hint: "SUPERSEDED", message: "x" })).stale).toBe(true);
    expect(describeFinanceFailure(toWorkflowError({ code: "22023", hint: "p_reason", message: "Say why" }))).toMatchObject({ field: "reason", message: "Say why" });
    expect(describeFinanceFailure(new Error("boom")).message).toMatch(/connection/);
  });

  it("keeps the key only after a lost response", () => {
    expect(keepKeyAfter(new WorkflowError({ kind: "network", message: "x" }))).toBe(true);
    expect(keepKeyAfter(toWorkflowError({ code: "P0001", hint: "OVERPAYMENT", message: "x" }))).toBe(false);
    expect(isWorkflowError(toWorkflowError({ code: "42501", message: "x" }), "forbidden")).toBe(true);
  });
});

describe("formatters and schemas", () => {
  it("formats cents and basis points exactly", () => {
    expect(money(24050)).toBe("$240.50");
    expect(money(-1000)).toBe("-$10");
    expect(money(null)).toBe("—");
    expect(bpsPercent(1667)).toBe("16.67%");
    expect(bpsPercent(2000)).toBe("20%");
    expect(bpsPercent(1250)).toBe("12.5%");
    expect(bpsPercent(-150)).toBe("-1.5%");
    expect(bpsPercent(null)).toBe("—");
  });

  it("parses percent text to basis points", () => {
    expect(percentTextToBps("15")).toBe(1500);
    expect(percentTextToBps("12.5%")).toBe(1250);
    expect(percentTextToBps("0.05")).toBe(5);
    expect(percentTextToBps("100")).toBe(10000);
    expect(percentTextToBps("100.01")).toBeNull();
    expect(percentTextToBps("1.234")).toBeNull();
    expect(percentTextToBps("-1")).toBeNull();
  });

  it("net 15 from a local date", () => {
    expect(defaultDueDate(new Date(2026, 11, 20))).toBe("2027-01-04");
  });

  it("role views keep only their own keys", () => {
    const inv = myInvoiceSchema.parse({ invoice_number: "LGM-2026-0001", total_cents: 1, paid_cents: 0, balance_cents: 1, status: "invoiced", due_date: null, worker_comp_cents: 5 });
    expect(inv).not.toHaveProperty("worker_comp_cents");
    const pay = myPayoutSchema.parse({ amount_cents: 1, status: "paid", paid_at: null, landlord_price_cents: 9 });
    expect(pay).not.toHaveProperty("landlord_price_cents");
  });
});

describe("get_request_workflow finance keys (zod)", async () => {
  const { requestWorkflowSchema } = await import("./workflow-schemas");
  const common = { request_id: 1, workflow_version: 2, work_stage: "closed", row_version: 3, my_action: null, waiting_on: null, hold_kind: null, is_emergency: false, visit: null };

  it("landlord keeps my_invoice; worker keeps my_payout; tenant keeps neither", () => {
    const landlord = requestWorkflowSchema.parse({
      ...common, viewer_role: "landlord", my_approval: null, approved_price_cents: 24000,
      my_invoice: { invoice_number: "LGM-2026-0001", total_cents: 24000, paid_cents: 0, balance_cents: 24000, status: "invoiced", due_date: "2026-12-16" },
    });
    expect(landlord).toMatchObject({ my_invoice: { total_cents: 24000 } });
    const worker = requestWorkflowSchema.parse({
      ...common, viewer_role: "worker", my_offer: null, my_change_orders: [], authorized: true, my_comp_cents: 20000,
      my_payout: { amount_cents: 20000, status: "due", paid_at: null },
    });
    expect(worker).toMatchObject({ my_payout: { status: "due" } });
    const tenant = requestWorkflowSchema.parse({ ...common, viewer_role: "tenant", my_invoice: { total_cents: 1 }, my_payout: { amount_cents: 1 }, finance: {} });
    for (const k of ["my_invoice", "my_payout", "finance"]) expect(tenant).not.toHaveProperty(k);
  });
});

describe("credit / write-off reversals and the void check", () => {
  const row = (id: number, type: string, amount: number, reverses: number | null = null, invoice = 77) => ({
    id, invoice_id: invoice, type: type as "credit", amount_cents: amount, reverses_id: reverses,
  });

  it("lists credits and write-offs of the invoice with what is left to reverse, newest first", () => {
    const txns = [
      row(1, "payment", 10000),
      row(2, "credit", 800),
      row(3, "credit", -300, 2),
      row(4, "write_off", 5000),
      row(5, "write_off", -5000, 4),
      row(6, "credit", 200),
      row(7, "credit", 900, null, 78),
      row(8, "refund", -10000, 1),
    ];
    expect(reversibleTxns(txns, 77).map((r) => [r.txn.id, r.remainingCents])).toEqual([
      [6, 200],
      [2, 500],
    ]);
    expect(reversibleTxns(txns, 78).map((r) => r.txn.id)).toEqual([7]);
    expect(reversibleTxns([], 77)).toEqual([]);
  });

  it("canVoidInvoice mirrors fin_void_invoice: issued, and paid, credited, written off all net to zero", () => {
    const base = { status: "issued" as const, paid_cents: 0, credited_cents: 0, written_off_cents: 0 };
    expect(canVoidInvoice(base)).toBe(true);
    expect(canVoidInvoice({ ...base, paid_cents: 1 })).toBe(false);
    expect(canVoidInvoice({ ...base, credited_cents: 500 })).toBe(false);
    expect(canVoidInvoice({ ...base, written_off_cents: 500 })).toBe(false);
    expect(canVoidInvoice({ ...base, status: "void" })).toBe(false);
    expect(canVoidInvoice(null)).toBe(false);
  });
});
