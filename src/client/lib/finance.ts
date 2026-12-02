/**
 * Maintenance finance (Wave 3, WS-5): client data layer.
 *
 * Implements docs/plans/maintenance-workflow-v2-wave3-contract.md §1 and §3:
 * the fin_* RPCs, the markup-rule RPCs, the role-shaped finance keys of
 * `get_request_workflow`, and the vocabulary the screens show.
 *
 * Money in and out is integer cents (`number`, checked with
 * `Number.isSafeInteger`); rates are integer basis points. Errors use the
 * workflow error type (`WorkflowError`, rpc contract §0.2); the finance
 * business-rule hints (OVERPAYMENT, HAS_PAYMENTS, …) and the soft
 * POSSIBLE_DUPLICATE guard get their own copy here.
 */
import { z } from "zod";
import type { Database, Json } from "../types.supabase";
import { formatCents } from "./money";
import { supabase } from "./supabase";
import {
  CLIENT_SCHEMA_CODE,
  inputError,
  isWorkflowError,
  toWorkflowError,
  WorkflowError,
  type PostgrestErrorLike,
} from "./workflow-errors";

// ─────────────────────────────────────────────────────────────────────────────
// Vocabulary
// ─────────────────────────────────────────────────────────────────────────────

export const LANDLORD_BILLING_STATUSES = [
  "not_billable",
  "unbilled",
  "invoiced",
  "partially_paid",
  "paid",
  "credit_balance",
  "disputed",
  "written_off",
  "legacy_unknown",
] as const;
export type LandlordBillingStatus = (typeof LANDLORD_BILLING_STATUSES)[number];

export const WORKER_PAYOUT_STATUSES = ["not_due", "due", "scheduled", "paid", "adjusted", "clawback_pending"] as const;
export type WorkerPayoutStatus = (typeof WORKER_PAYOUT_STATUSES)[number];

/** The payout item fin_record_payout writes: the job's pay, a top-up still owed, or money the worker paid back. */
export const PAYOUT_ITEM_KINDS = ["payout", "adjustment", "clawback"] as const;
export type PayoutItemKind = (typeof PAYOUT_ITEM_KINDS)[number];

/**
 * Which item fin_record_payout writes for a worker in this status (their own
 * status on the job), or null when there is nothing to record: due → the job's
 * pay, adjusted → a top-up of what is still owed, clawback_pending → money the
 * worker pays back.
 */
export function payoutKindFor(status: WorkerPayoutStatus): PayoutItemKind | null {
  switch (status) {
    case "due":
      return "payout";
    case "adjusted":
      return "adjustment";
    case "clawback_pending":
      return "clawback";
    default:
      return null;
  }
}

/** What a landlord's invoice can read as (its own ledger; no dispute, no stage). */
export const INVOICE_STATUSES = ["draft", "invoiced", "partially_paid", "paid", "credit_balance", "written_off", "void"] as const;
export type InvoiceStatus = (typeof INVOICE_STATUSES)[number];

/** What a worker's payout can read as. */
export const MY_PAYOUT_STATUSES = ["due", "scheduled", "paid", "failed", "void"] as const;
export type MyPayoutStatus = (typeof MY_PAYOUT_STATUSES)[number];

export const TXN_TYPES = ["payment", "refund", "credit", "write_off"] as const;
export type TxnType = (typeof TXN_TYPES)[number];

export const FINANCE_METHODS = ["ach", "check", "zelle", "card", "cash", "other"] as const;
export type FinanceMethod = (typeof FINANCE_METHODS)[number];

export const REPORT_KINDS = ["ar_aging", "payouts_due", "job_profitability", "cash_in", "exceptions"] as const;
export type ReportKind = (typeof REPORT_KINDS)[number];

export const ADJUSTMENT_SIDES = ["landlord", "worker"] as const;
export type AdjustmentSide = (typeof ADJUSTMENT_SIDES)[number];
export const ADJUSTMENT_KINDS = ["adjustment", "dispute", "dispute_resolved"] as const;
export type AdjustmentKind = (typeof ADJUSTMENT_KINDS)[number];

export const MARKUP_SCOPES = ["default", "category", "landlord", "property"] as const;
export type MarkupScope = (typeof MARKUP_SCOPES)[number];

export const EXCEPTION_KINDS = ["closed_uninvoiced", "payout_pending", "negative_margin", "ledger_drift"] as const;
export type ExceptionKind = (typeof EXCEPTION_KINDS)[number];

export const BILLING_STATUS_LABEL: Record<LandlordBillingStatus, string> = {
  not_billable: "Not billable yet",
  unbilled: "Not invoiced",
  invoiced: "Invoiced",
  partially_paid: "Partly paid",
  paid: "Paid",
  credit_balance: "Credit balance",
  disputed: "Disputed",
  written_off: "Written off",
  legacy_unknown: "Earlier workflow",
};

export const PAYOUT_STATUS_LABEL: Record<WorkerPayoutStatus, string> = {
  not_due: "Not due yet",
  due: "Payout due",
  scheduled: "Payout scheduled",
  paid: "Paid out",
  adjusted: "Adjusted after payout",
  clawback_pending: "Clawback pending",
};

export const INVOICE_STATUS_LABEL: Record<InvoiceStatus, string> = {
  draft: "Draft",
  invoiced: "Unpaid",
  partially_paid: "Partly paid",
  paid: "Paid",
  credit_balance: "Credit balance",
  written_off: "Written off",
  void: "Void",
};

export const MY_PAYOUT_STATUS_LABEL: Record<MyPayoutStatus, string> = {
  due: "Payment due",
  scheduled: "Payment scheduled",
  paid: "Paid",
  failed: "Payment failed",
  void: "Payment cancelled",
};

export const TXN_TYPE_LABEL: Record<TxnType, string> = {
  payment: "Payment",
  refund: "Refund",
  credit: "Credit",
  write_off: "Write-off",
};

export const METHOD_LABEL: Record<FinanceMethod, string> = {
  ach: "ACH / bank transfer",
  check: "Check",
  zelle: "Zelle",
  card: "Card",
  cash: "Cash",
  other: "Other",
};

export const REPORT_LABEL: Record<ReportKind, string> = {
  ar_aging: "A/R aging",
  payouts_due: "Payouts due",
  job_profitability: "Job profitability",
  cash_in: "Cash-in",
  exceptions: "Exceptions",
};

export const EXCEPTION_LABEL: Record<ExceptionKind, string> = {
  closed_uninvoiced: "Closed, not invoiced",
  payout_pending: "Landlord paid, payout pending",
  negative_margin: "Negative margin",
  ledger_drift: "Ledger drift",
};

/** Tone for a status chip (maps onto Badge variants in the components). */
export type FinanceTone = "neutral" | "info" | "success" | "warning" | "danger";

export function billingTone(status: LandlordBillingStatus | InvoiceStatus): FinanceTone {
  switch (status) {
    case "paid":
      return "success";
    case "partially_paid":
    case "invoiced":
      return "info";
    case "unbilled":
    case "credit_balance":
      return "warning";
    case "disputed":
    case "written_off":
      return "danger";
    default:
      return "neutral";
  }
}

export function payoutTone(status: WorkerPayoutStatus | MyPayoutStatus): FinanceTone {
  switch (status) {
    case "paid":
      return "success";
    case "scheduled":
      return "info";
    case "due":
    case "adjusted":
      return "warning";
    case "clawback_pending":
    case "failed":
      return "danger";
    default:
      return "neutral";
  }
}

/** "$1,240" / "$12.50"; "—" for null. Negative amounts keep their sign ("-$10"). */
export function money(cents: number | null | undefined): string {
  return cents == null ? "—" : formatCents(cents);
}

/** Basis points as a percentage: 1667 → "16.67%", 2000 → "20%"; "—" for null. */
export function bpsPercent(bps: number | null | undefined): string {
  if (bps == null) return "—";
  const negative = bps < 0;
  const abs = Math.abs(bps);
  const whole = Math.trunc(abs / 100);
  const rem = abs % 100;
  const text = rem === 0 ? String(whole) : `${whole}.${String(rem).padStart(2, "0").replace(/0$/, "")}`;
  return `${negative ? "-" : ""}${text}%`;
}

/** "12.5" / "12" percent text → basis points, or null when not a percentage with at most two decimals in 0..100. */
export function percentTextToBps(text: string): number | null {
  const t = text.trim().replace(/%$/, "").trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(t)) return null;
  const [whole, frac = ""] = t.split(".");
  const bps = Number(whole) * 100 + Number((frac + "00").slice(0, 2));
  return bps <= 10000 ? bps : null;
}

/** The net-15 default due date (decision #20) for a date, as YYYY-MM-DD in local time. */
export function defaultDueDate(from: Date = new Date()): string {
  const d = new Date(from.getFullYear(), from.getMonth(), from.getDate() + 15);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// ─────────────────────────────────────────────────────────────────────────────
// zod schemas
// ─────────────────────────────────────────────────────────────────────────────

const cents = z.number().refine((n) => Number.isSafeInteger(n), { message: "Expected integer cents" });
const id = z.number().int().refine((n) => Number.isSafeInteger(n), { message: "Expected a safe integer id" });
const ts = z.string();

/** A jsonb[] function returns SQL NULL for no rows; read that as []. */
function listOf<T extends z.ZodTypeAny>(item: T) {
  return z
    .array(item)
    .nullish()
    .transform((rows) => rows ?? []);
}

/** Landlord `get_request_workflow` key (contract §1.3). */
export const myInvoiceSchema = z.object({
  invoice_number: z.string(),
  total_cents: cents,
  paid_cents: cents,
  balance_cents: cents,
  status: z.enum(INVOICE_STATUSES),
  due_date: z.string().nullable(),
});
export type MyInvoice = z.infer<typeof myInvoiceSchema>;

/** Worker `get_request_workflow` key (contract §1.3). */
export const myPayoutSchema = z.object({
  amount_cents: cents,
  status: z.enum(MY_PAYOUT_STATUSES),
  paid_at: ts.nullable(),
});
export type MyPayout = z.infer<typeof myPayoutSchema>;

export const adminInvoiceSchema = z.object({
  id,
  request_id: id,
  price_version_id: id,
  landlord_id: id,
  invoice_number: z.string(),
  total_cents: cents,
  status: z.enum(["draft", "issued", "void"]),
  issued_at: ts.nullable(),
  due_date: z.string().nullable(),
  voided_at: ts.nullable().optional(),
  paid_cents: cents,
  credited_cents: cents,
  written_off_cents: cents,
  balance_cents: cents,
  ledger_status: z.enum(INVOICE_STATUSES),
});
export type AdminInvoice = z.infer<typeof adminInvoiceSchema>;

export const adminTransactionSchema = z.object({
  id,
  invoice_id: id,
  invoice_number: z.string().optional(),
  type: z.enum(["payment", "refund", "credit", "chargeback", "chargeback_reversal", "write_off"]),
  amount_cents: cents,
  method: z.enum(FINANCE_METHODS).nullable(),
  received_at: ts,
  reference: z.string().nullable(),
  reverses_id: id.nullable(),
  created_at: ts,
});
export type AdminTransaction = z.infer<typeof adminTransactionSchema>;

export const adminPayoutItemSchema = z.object({
  id,
  payout_id: id,
  request_id: id,
  amount_cents: cents,
  kind: z.enum(["payout", "adjustment", "clawback"]),
  voided: z.boolean(),
  payout_status: z.enum(["pending", "scheduled", "paid", "failed", "void"]),
  staff_id: id,
  method: z.enum(FINANCE_METHODS),
  reference: z.string().nullable(),
  paid_at: ts.nullable(),
  payout_total_cents: cents,
  created_at: ts,
});
export type AdminPayoutItem = z.infer<typeof adminPayoutItemSchema>;

export const adminAdjustmentSchema = z.object({
  id,
  side: z.enum(ADJUSTMENT_SIDES),
  kind: z.enum(ADJUSTMENT_KINDS),
  amount_cents: cents,
  reason: z.string(),
  created_at: ts,
});
export type AdminAdjustment = z.infer<typeof adminAdjustmentSchema>;

/**
 * One worker of the job with their own payout status (fin_worker_statuses): the
 * assigned worker and every worker with a live payout item (a former worker
 * paid before a reopen + reassignment). outstanding_cents is set once they were
 * paid: > 0 still owed to them, < 0 owed back (clawback), 0 settled.
 */
export const workerBalanceSchema = z.object({
  staff_id: id.nullable(),
  staff_name: z.string().nullable(),
  status: z.enum(WORKER_PAYOUT_STATUSES),
  outstanding_cents: cents.nullable(),
  is_assigned: z.boolean(),
});
export type WorkerBalance = z.infer<typeof workerBalanceSchema>;

/** Admin `get_request_workflow` key: the MaintenanceRequestFinancials row plus the ledgers (contract §1.3). */
export const adminFinanceSchema = z.object({
  request_id: id,
  landlord_billing_status: z.enum(LANDLORD_BILLING_STATUSES),
  worker_payout_status: z.enum(WORKER_PAYOUT_STATUSES),
  settlement_status: z.enum(["open", "settled"]),
  original_landlord_price_cents: cents.nullable(),
  final_landlord_price_cents: cents.nullable(),
  original_worker_comp_cents: cents.nullable(),
  final_worker_comp_cents: cents.nullable(),
  cost_known: z.boolean().nullable(),
  invoice_id: id.nullable(),
  invoiced_cents: cents.nullable(),
  landlord_paid_cents: cents,
  landlord_credited_cents: cents,
  landlord_written_off_cents: cents,
  landlord_balance_cents: cents.nullable(),
  worker_paid_cents: cents,
  landlord_adjustments_cents: cents,
  worker_adjustments_cents: cents,
  dispute_open: z.boolean(),
  settled_at: ts.nullable(),
  invoice: adminInvoiceSchema.nullable(),
  invoices: listOf(adminInvoiceSchema),
  transactions: listOf(adminTransactionSchema),
  payout_items: listOf(adminPayoutItemSchema),
  adjustments: listOf(adminAdjustmentSchema),
  worker_balances: listOf(workerBalanceSchema),
});
export type AdminFinance = z.infer<typeof adminFinanceSchema>;

type LedgerRow = Pick<AdminTransaction, "id" | "invoice_id" | "type" | "amount_cents" | "reverses_id">;

/**
 * The credits and write-offs of `invoiceId` with an unreversed remainder,
 * newest first: the originals fin_record_landlord_txn accepts as
 * `p_reverses_id` (same invoice, type credit / write_off, not itself a
 * reversal), each with what is left of it (EXCEEDS_REVERSIBLE above that).
 */
export function reversibleTxns<T extends LedgerRow>(
  transactions: readonly T[],
  invoiceId: number,
): Array<{ txn: T; /** What is left of the original after its reversals (> 0). */ remainingCents: number }> {
  const reversed = new Map<number, number>();
  for (const t of transactions) {
    if (t.reverses_id != null) reversed.set(t.reverses_id, (reversed.get(t.reverses_id) ?? 0) + t.amount_cents);
  }
  return transactions
    .filter((t) => t.invoice_id === invoiceId && (t.type === "credit" || t.type === "write_off") && t.reverses_id == null && t.amount_cents > 0)
    .map((txn) => ({ txn, remainingCents: txn.amount_cents + (reversed.get(txn.id) ?? 0) }))
    .filter((r) => r.remainingCents > 0)
    .sort((a, b) => b.txn.id - a.txn.id);
}

/**
 * Whether fin_void_invoice would accept this invoice: live (issued), and
 * payments net of refunds, credits net of their reversals and write-offs net
 * of theirs are all zero (otherwise HAS_PAYMENTS).
 */
export function canVoidInvoice(
  invoice: Pick<AdminInvoice, "status" | "paid_cents" | "credited_cents" | "written_off_cents"> | null | undefined,
): boolean {
  return (
    invoice != null &&
    invoice.status === "issued" &&
    invoice.paid_cents === 0 &&
    invoice.credited_cents === 0 &&
    invoice.written_off_cents === 0
  );
}

export const myInvoiceRowSchema = z.object({
  invoice_id: id,
  invoice_number: z.string(),
  request_id: id,
  request_number: z.string().nullable(),
  title: z.string(),
  property_name: z.string().nullable(),
  unit_name: z.string().nullable(),
  total_cents: cents,
  paid_cents: cents,
  balance_cents: cents,
  status: z.enum(INVOICE_STATUSES),
  issued_at: ts.nullable(),
  due_date: z.string().nullable(),
});
export type MyInvoiceRow = z.infer<typeof myInvoiceRowSchema>;

export const myPayoutRowSchema = z.object({
  payout_id: id,
  item_id: id,
  request_id: id,
  request_number: z.string().nullable(),
  title: z.string(),
  amount_cents: cents,
  status: z.enum(MY_PAYOUT_STATUSES),
  method: z.enum(FINANCE_METHODS),
  reference: z.string().nullable(),
  paid_at: ts.nullable(),
});
export type MyPayoutRow = z.infer<typeof myPayoutRowSchema>;

export const billedInvoiceSchema = z.object({
  invoice_id: id,
  request_id: id,
  property_id: id.nullable(),
  total_cents: cents,
  issued_at: ts,
});
export type BilledInvoice = z.infer<typeof billedInvoiceSchema>;

export const arAgingRowSchema = z.object({
  landlord_id: id,
  landlord_name: z.string(),
  invoice_count: z.number().int(),
  bucket_0_cents: cents,
  bucket_30_cents: cents,
  bucket_60_cents: cents,
  bucket_90_cents: cents,
  balance_cents: cents,
  oldest_due_date: z.string().nullable(),
});
export type ArAgingRow = z.infer<typeof arAgingRowSchema>;

/**
 * One closed job and worker with something to record. worker_payout_status is
 * that worker's own: due (amount = the agreed pay), adjusted / clawback_pending
 * (amount = what is still outstanding, signed: < 0 the worker owes it back).
 */
export const payoutDueRowSchema = z.object({
  request_id: id,
  request_number: z.string().nullable(),
  title: z.string(),
  staff_id: id.nullable(),
  staff_name: z.string().nullable(),
  worker_payout_status: z.enum(WORKER_PAYOUT_STATUSES),
  amount_cents: cents.nullable(),
  closed_at: ts.nullable(),
  days_since_close: z.number().int().nullable(),
  landlord_billing_status: z.enum(LANDLORD_BILLING_STATUSES),
});
export type PayoutDueRow = z.infer<typeof payoutDueRowSchema>;

export const profitabilityRowSchema = z.object({
  request_id: id,
  request_number: z.string().nullable(),
  title: z.string(),
  property_name: z.string().nullable(),
  closed_at: ts.nullable(),
  original_worker_comp_cents: cents.nullable(),
  final_worker_comp_cents: cents,
  original_landlord_price_cents: cents.nullable(),
  final_landlord_price_cents: cents,
  cost_cents: cents,
  markup_cents: cents.nullable(),
  markup_bps: z.number().int().nullable(),
  effective_markup_bps: z.number().int().nullable(),
  profit_cents: cents,
  margin_bps: z.number().int().nullable(),
  markup_flag: z.enum(["in_band", "out_of_band", "above_35", "below_cost"]).nullable(),
  landlord_adjustments_cents: cents,
  worker_adjustments_cents: cents,
  net_profit_cents: cents,
  landlord_billing_status: z.enum(LANDLORD_BILLING_STATUSES),
  worker_payout_status: z.enum(WORKER_PAYOUT_STATUSES),
});
export type ProfitabilityRow = z.infer<typeof profitabilityRowSchema>;

export const cashInRowSchema = z.object({
  method: z.enum(FINANCE_METHODS).nullable(),
  reference: z.string().nullable(),
  transaction_count: z.number().int(),
  payments_cents: cents,
  refunds_cents: cents,
  net_cents: cents,
  first_received_at: ts,
  last_received_at: ts,
  invoice_numbers: z.array(z.string()).nullable(),
});
export type CashInRow = z.infer<typeof cashInRowSchema>;

export const exceptionRowSchema = z.object({
  kind: z.enum(EXCEPTION_KINDS),
  request_id: id,
  request_number: z.string().nullable(),
  title: z.string(),
  amount_cents: cents.nullable(),
  since: ts.nullable(),
  detail: z.string().nullable(),
});
export type ExceptionRow = z.infer<typeof exceptionRowSchema>;

export const REPORT_ROW_SCHEMAS = {
  ar_aging: arAgingRowSchema,
  payouts_due: payoutDueRowSchema,
  job_profitability: profitabilityRowSchema,
  cash_in: cashInRowSchema,
  exceptions: exceptionRowSchema,
} as const;
export type ReportRow<K extends ReportKind> = z.infer<(typeof REPORT_ROW_SCHEMAS)[K]>;

export const markupRuleSchema = z.object({
  id,
  scope: z.enum(MARKUP_SCOPES),
  category: z.string().nullable(),
  landlord_id: id.nullable(),
  property_id: id.nullable(),
  landlord_name: z.string().nullable().optional(),
  property_name: z.string().nullable().optional(),
  markup_bps: z.number().int(),
  min_bps: z.number().int(),
  max_bps: z.number().int(),
  active: z.boolean(),
  created_at: ts,
  updated_at: ts,
});
export type MarkupRule = z.infer<typeof markupRuleSchema>;

const markupRuleResultSchema = z.object({ rule_id: id, rule: markupRuleSchema });
export type MarkupRuleResult = z.infer<typeof markupRuleResultSchema>;

function envelope<R extends z.ZodTypeAny>(result: R) {
  return z.object({ request_id: id, row_version: z.number().int(), work_stage: z.string(), result });
}
const issueResultSchema = envelope(z.object({ invoice_id: id, invoice_number: z.string(), total_cents: cents }));
const voidInvoiceResultSchema = envelope(z.object({ invoice_id: id, landlord_billing_status: z.enum(LANDLORD_BILLING_STATUSES) }));
const txnResultSchema = envelope(
  z.object({ transaction_id: id, landlord_billing_status: z.enum(LANDLORD_BILLING_STATUSES), balance_cents: cents }),
);
const payoutResultSchema = envelope(z.object({ payout_id: id, total_cents: cents, request_ids: z.array(id) }));
const voidPayoutResultSchema = envelope(z.object({ payout_id: id, request_ids: z.array(id) }));
const adjustmentResultSchema = envelope(
  z.object({
    adjustment_id: id,
    landlord_billing_status: z.enum(LANDLORD_BILLING_STATUSES),
    worker_payout_status: z.enum(WORKER_PAYOUT_STATUSES),
  }),
);
export type IssueInvoiceResult = z.infer<typeof issueResultSchema>;
export type VoidInvoiceResult = z.infer<typeof voidInvoiceResultSchema>;
export type LandlordTxnResult = z.infer<typeof txnResultSchema>;
export type PayoutResult = z.infer<typeof payoutResultSchema>;
export type VoidPayoutResult = z.infer<typeof voidPayoutResultSchema>;
export type AdjustmentResult = z.infer<typeof adjustmentResultSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// Errors
// ─────────────────────────────────────────────────────────────────────────────

/** True for the soft duplicate guard (22023 HINT POSSIBLE_DUPLICATE): offer "record anyway". */
export function isPossibleDuplicate(error: unknown): boolean {
  return isWorkflowError(error) && error.code === "22023" && (error.hint ?? "").toUpperCase() === "POSSIBLE_DUPLICATE";
}

const FINANCE_HINT_COPY: Record<string, string> = {
  OVERPAYMENT: "That is more than the balance due. Record the extra as a credit instead.",
  REFUND_EXCEEDS_PAID: "A refund can't be more than what was paid.",
  EXCEEDS_BALANCE: "A write-off can't be more than the balance due.",
  EXCEEDS_REVERSIBLE: "A reversal can't be more than what is left of the original.",
  HAS_PAYMENTS: "Money is recorded against this invoice. Refund payments and reverse credits or write-offs before voiding.",
  INVOICE_EXISTS: "This job already has an invoice. Void it before issuing a new one.",
  COST_UNKNOWN: "The final price of this job is not known, so it can't be invoiced or paid out.",
  NOT_DUE: "This job is not due for a payout: it is not closed yet, or it is already paid or scheduled.",
  NO_LANDLORD: "This property has no owner to invoice.",
  INVALID_TRANSITION: "This can't be done in the job's current state. Reload to see the latest.",
  SUPERSEDED: "Someone else changed this request — reload.",
  FEATURE_OFF: "The new maintenance workflow is switched off right now.",
  NOT_V2: "This request uses the older workflow.",
  POSSIBLE_DUPLICATE: "A matching transaction (same method, reference and amount) was recorded in the last 7 days.",
  IDEMPOTENCY_KEY_REUSED: "This form was already used for a different entry. Close it and start again.",
  BALANCE_CHANGED: "The balance changed since this was opened. Reload and check what is owed before recording it.",
  HAS_SETTLEMENTS: "This worker has a top-up or clawback recorded on the job. Void that first, then this payout.",
};

export interface FinanceFailure {
  message: string;
  /** The input at fault, without the `p_` prefix, when the server or the client named one. */
  field?: string;
  /** POSSIBLE_DUPLICATE: the form should offer "record anyway". */
  duplicate: boolean;
  /** The view is stale: refetch. */
  stale: boolean;
}

/** Readable copy for any thrown value. Server messages never carry amounts. */
export function describeFinanceFailure(error: unknown): FinanceFailure {
  if (!isWorkflowError(error)) {
    return { message: "Something went wrong. Check your connection and try again.", duplicate: false, stale: false };
  }
  const hint = (error.hint ?? "").toUpperCase();
  if (isPossibleDuplicate(error)) return { message: FINANCE_HINT_COPY.POSSIBLE_DUPLICATE, duplicate: true, stale: false };
  if (FINANCE_HINT_COPY[hint]) {
    return {
      message: FINANCE_HINT_COPY[hint],
      duplicate: false,
      stale: hint === "SUPERSEDED" || hint === "INVALID_TRANSITION" || hint === "BALANCE_CHANGED",
    };
  }
  switch (error.kind) {
    case "forbidden":
      return { message: "You're not allowed to do this.", duplicate: false, stale: false };
    case "not_found":
      return { message: "This is no longer available. Reload the page.", duplicate: false, stale: true };
    case "invalid_input":
      return { message: error.message || "Check the highlighted field.", field: error.field, duplicate: false, stale: false };
    case "network":
      return { message: "We couldn't reach the server. Check your connection and try again.", duplicate: false, stale: false };
    default:
      return { message: error.message || "Something went wrong. Try again.", duplicate: false, stale: false };
  }
}

/**
 * Whether a failed call may be retried with the same idempotency key. A
 * server rejection rolled back and stored nothing, so the next attempt gets a
 * fresh key (as payment-dialog does); a lost response keeps the key so a retry
 * replays.
 */
export function keepKeyAfter(error: unknown): boolean {
  if (!isWorkflowError(error)) return true;
  return error.kind === "network" || error.kind === "serialization";
}

// ─────────────────────────────────────────────────────────────────────────────
// Transport
// ─────────────────────────────────────────────────────────────────────────────

type Fns = Database["public"]["Functions"];
export type FinanceRpcName =
  | "fin_issue_invoice"
  | "fin_void_invoice"
  | "fin_record_landlord_txn"
  | "fin_record_payout"
  | "fin_void_payout"
  | "fin_record_adjustment"
  | "fin_report"
  | "fin_my_invoices"
  | "fin_my_payouts"
  | "fin_my_billed"
  | "admin_list_markup_rules"
  | "admin_upsert_markup_rule"
  | "admin_deactivate_markup_rule";

export interface FinanceRpcResponse {
  data: unknown;
  error: PostgrestErrorLike | null;
  status?: number;
}

/** The slice of the supabase client the wrappers use (tests pass a fake). */
export interface FinanceRpcClient {
  rpc<K extends FinanceRpcName>(fn: K, args?: Fns[K]["Args"]): PromiseLike<FinanceRpcResponse>;
}

async function call<K extends FinanceRpcName>(client: FinanceRpcClient, fn: K, args: Fns[K]["Args"]): Promise<unknown> {
  const once = async () => {
    let res: FinanceRpcResponse;
    try {
      res = await client.rpc(fn, args);
    } catch (cause) {
      throw new WorkflowError({
        kind: "network",
        message: cause instanceof Error ? cause.message : "Network request failed.",
        rpc: fn,
        cause,
      });
    }
    if (res.error) throw toWorkflowError(res.error, { rpc: fn, status: res.status });
    return res.data;
  };
  try {
    return await once();
  } catch (error) {
    // A real serialization failure: retry once with the same key (a replay is safe).
    if (isWorkflowError(error, "serialization")) return once();
    throw error;
  }
}

function parse<S extends z.ZodTypeAny>(schema: S, data: unknown, rpc: string): z.output<S> {
  const parsed = schema.safeParse(data);
  if (parsed.success) return parsed.data;
  throw new WorkflowError({
    kind: "unknown",
    code: CLIENT_SCHEMA_CODE,
    message: `Unexpected response from ${rpc}.`,
    rpc,
    issues: parsed.error.issues,
    cause: parsed.error,
  });
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function checkKey(key: string, rpc: string): string {
  if (typeof key !== "string" || !UUID_RE.test(key)) throw inputError("idempotencyKey", "idempotencyKey must be a UUID.", rpc);
  return key;
}
function checkId(value: number, field: string, rpc: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw inputError(field, `${field} must be a positive whole number.`, rpc);
  return value;
}
function checkPositiveCents(value: number, field: string, rpc: string, allowZero = false): number {
  if (!Number.isSafeInteger(value) || value < 0 || (value === 0 && !allowZero)) {
    throw inputError(field, `${field} must be a positive whole number of cents.`, rpc);
  }
  return value;
}
function checkSignedCents(value: number, field: string, rpc: string): number {
  if (!Number.isSafeInteger(value)) throw inputError(field, `${field} must be a whole number of cents.`, rpc);
  return value;
}
function checkDate(value: string | null | undefined, field: string, rpc: string): string | null {
  if (value == null || value === "") return null;
  if (!DATE_RE.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw inputError(field, `${field} must be a date (YYYY-MM-DD).`, rpc);
  }
  return value;
}
function checkText(value: string | null | undefined, field: string, rpc: string, required: boolean): string | null {
  const t = typeof value === "string" ? value.trim() : "";
  if (!t) {
    if (required) throw inputError(field, `${field} is required.`, rpc);
    return null;
  }
  return t;
}
function checkVersion(value: number, rpc: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw inputError("expectedVersion", "expectedVersion must be a whole number.", rpc);
  return value;
}
/** A YYYY-MM-DD date at local noon as an ISO instant (so the UTC date matches the local one). */
export function dateToInstant(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  return new Date(y, m - 1, d, 12, 0, 0).toISOString();
}

// ─────────────────────────────────────────────────────────────────────────────
// Wrappers
// ─────────────────────────────────────────────────────────────────────────────

export interface IssueInvoiceParams {
  requestId: number;
  dueDate?: string | null;
  expectedVersion: number;
  idempotencyKey: string;
}
export interface VoidInvoiceParams {
  invoiceId: number;
  reason: string;
  idempotencyKey: string;
}
export interface RecordLandlordTxnParams {
  invoiceId: number;
  type: TxnType;
  /** Always positive; a refund is stored negative by the server. */
  amountCents: number;
  method: FinanceMethod | null;
  /** YYYY-MM-DD (local) or an ISO instant; null = now. */
  receivedAt?: string | null;
  reference?: string | null;
  /**
   * Refund: the payment it reverses (optional). Credit / write-off: the
   * original of the same type being reversed (stored negative, at most what
   * is left of it). Null for a new entry.
   */
  reversesId?: number | null;
  forceDuplicate?: boolean;
  idempotencyKey: string;
}
export interface PayoutItemInput {
  requestId: number;
  /** Omit for the default: the agreed pay, or the outstanding balance for a top-up / clawback. */
  amountCents?: number | null;
  /**
   * What the office saw (the screens always send both): the item kind and the
   * default amount. The server refuses with BALANCE_CHANGED when either is no
   * longer true, so a stale view never flips the direction or settles a
   * different figure.
   */
  expectedKind?: PayoutItemKind;
  expectedDefaultCents?: number | null;
}
export interface RecordPayoutParams {
  staffId: number;
  items: readonly PayoutItemInput[];
  method: FinanceMethod;
  paidAt?: string | null;
  reference?: string | null;
  note?: string | null;
  idempotencyKey: string;
}
export interface VoidPayoutParams {
  payoutId: number;
  reason: string;
  idempotencyKey: string;
}
export interface RecordAdjustmentParams {
  requestId: number;
  side: AdjustmentSide;
  /** Signed cents. */
  amountCents: number;
  reason: string;
  kind?: AdjustmentKind;
  expectedVersion: number;
  idempotencyKey: string;
}
export interface UpsertMarkupRuleParams {
  scope: MarkupScope;
  category?: string | null;
  landlordId?: number | null;
  propertyId?: number | null;
  markupBps: number;
  minBps: number;
  maxBps: number;
  idempotencyKey: string;
}

function timeArg(value: string | null | undefined, field: string, rpc: string): string | null {
  if (value == null || value === "") return null;
  if (DATE_RE.test(value)) return dateToInstant(checkDate(value, field, rpc)!);
  if (Number.isNaN(Date.parse(value))) throw inputError(field, `${field} must be a date.`, rpc);
  return value;
}

function checkBps(value: number, field: string, rpc: string): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > 10000) {
    throw inputError(field, `${field} must be between 0 and 10000 basis points.`, rpc);
  }
  return value;
}

export function createFinanceApi(client: FinanceRpcClient) {
  return {
    async issueInvoice(p: IssueInvoiceParams): Promise<IssueInvoiceResult> {
      const rpc = "fin_issue_invoice";
      const data = await call(client, rpc, {
        p_request_id: checkId(p.requestId, "requestId", rpc),
        p_due_date: checkDate(p.dueDate, "dueDate", rpc),
        p_expected_version: checkVersion(p.expectedVersion, rpc),
        p_idempotency_key: checkKey(p.idempotencyKey, rpc),
      });
      return parse(issueResultSchema, data, rpc);
    },

    async voidInvoice(p: VoidInvoiceParams): Promise<VoidInvoiceResult> {
      const rpc = "fin_void_invoice";
      const data = await call(client, rpc, {
        p_invoice_id: checkId(p.invoiceId, "invoiceId", rpc),
        p_reason: checkText(p.reason, "reason", rpc, true)!,
        p_idempotency_key: checkKey(p.idempotencyKey, rpc),
      });
      return parse(voidInvoiceResultSchema, data, rpc);
    },

    async recordLandlordTxn(p: RecordLandlordTxnParams): Promise<LandlordTxnResult> {
      const rpc = "fin_record_landlord_txn";
      if (!TXN_TYPES.includes(p.type)) throw inputError("type", "Choose payment, refund, credit or write-off.", rpc);
      if (p.method !== null && !FINANCE_METHODS.includes(p.method)) throw inputError("method", "Unknown method.", rpc);
      if ((p.type === "payment" || p.type === "refund") && !p.method) throw inputError("method", "Choose how the money moved.", rpc);
      const data = await call(client, rpc, {
        p_invoice_id: checkId(p.invoiceId, "invoiceId", rpc),
        p_type: p.type,
        p_amount_cents: checkPositiveCents(p.amountCents, "amountCents", rpc),
        p_method: p.method,
        p_received_at: timeArg(p.receivedAt, "receivedAt", rpc),
        p_reference: checkText(p.reference, "reference", rpc, false),
        p_idempotency_key: checkKey(p.idempotencyKey, rpc),
        p_reverses_id: p.reversesId == null ? null : checkId(p.reversesId, "reversesId", rpc),
        p_force_duplicate: p.forceDuplicate === true,
      });
      return parse(txnResultSchema, data, rpc);
    },

    async recordPayout(p: RecordPayoutParams): Promise<PayoutResult> {
      const rpc = "fin_record_payout";
      if (!FINANCE_METHODS.includes(p.method)) throw inputError("method", "Unknown method.", rpc);
      if (!Array.isArray(p.items) || p.items.length === 0) throw inputError("items", "List the jobs in this payout.", rpc);
      const items: Json = p.items.map((item, i) => {
        const out: { request_id: number; amount_cents?: number; expected_kind?: PayoutItemKind; expected_default_cents?: number } = {
          request_id: checkId(item.requestId, `items[${i}].requestId`, rpc),
        };
        if (item.amountCents != null) out.amount_cents = checkPositiveCents(item.amountCents, `items[${i}].amountCents`, rpc, true);
        if (item.expectedKind != null) {
          if (!PAYOUT_ITEM_KINDS.includes(item.expectedKind)) throw inputError(`items[${i}].expectedKind`, "Unknown payout kind.", rpc);
          out.expected_kind = item.expectedKind;
        }
        if (item.expectedDefaultCents != null) {
          out.expected_default_cents = checkPositiveCents(item.expectedDefaultCents, `items[${i}].expectedDefaultCents`, rpc, true);
        }
        return out;
      });
      const data = await call(client, rpc, {
        p_staff_id: checkId(p.staffId, "staffId", rpc),
        p_items: items,
        p_method: p.method,
        p_paid_at: timeArg(p.paidAt, "paidAt", rpc),
        p_reference: checkText(p.reference, "reference", rpc, false),
        p_idempotency_key: checkKey(p.idempotencyKey, rpc),
        p_note: checkText(p.note, "note", rpc, false),
      });
      return parse(payoutResultSchema, data, rpc);
    },

    async voidPayout(p: VoidPayoutParams): Promise<VoidPayoutResult> {
      const rpc = "fin_void_payout";
      const data = await call(client, rpc, {
        p_payout_id: checkId(p.payoutId, "payoutId", rpc),
        p_reason: checkText(p.reason, "reason", rpc, true)!,
        p_idempotency_key: checkKey(p.idempotencyKey, rpc),
      });
      return parse(voidPayoutResultSchema, data, rpc);
    },

    async recordAdjustment(p: RecordAdjustmentParams): Promise<AdjustmentResult> {
      const rpc = "fin_record_adjustment";
      if (!ADJUSTMENT_SIDES.includes(p.side)) throw inputError("side", "Choose a side.", rpc);
      const kind = p.kind ?? "adjustment";
      if (!ADJUSTMENT_KINDS.includes(kind)) throw inputError("kind", "Unknown adjustment kind.", rpc);
      const amount = checkSignedCents(p.amountCents, "amountCents", rpc);
      if (kind === "adjustment" && amount === 0) throw inputError("amountCents", "Enter a non-zero amount.", rpc);
      const data = await call(client, rpc, {
        p_request_id: checkId(p.requestId, "requestId", rpc),
        p_side: p.side,
        p_amount_cents: amount,
        p_reason: checkText(p.reason, "reason", rpc, true)!,
        p_kind: kind,
        p_expected_version: checkVersion(p.expectedVersion, rpc),
        p_idempotency_key: checkKey(p.idempotencyKey, rpc),
      });
      return parse(adjustmentResultSchema, data, rpc);
    },

    async report<K extends ReportKind>(kind: K, from?: string | null, to?: string | null): Promise<Array<ReportRow<K>>> {
      const rpc = "fin_report";
      if (!REPORT_KINDS.includes(kind)) throw inputError("kind", "Unknown report.", rpc);
      const data = await call(client, rpc, {
        p_kind: kind,
        p_from: checkDate(from, "from", rpc),
        p_to: checkDate(to, "to", rpc),
      });
      return parse(listOf(REPORT_ROW_SCHEMAS[kind]), data, rpc) as Array<ReportRow<K>>;
    },

    async myInvoices(): Promise<MyInvoiceRow[]> {
      return parse(listOf(myInvoiceRowSchema), await call(client, "fin_my_invoices", {}), "fin_my_invoices");
    },

    async myPayouts(): Promise<MyPayoutRow[]> {
      return parse(listOf(myPayoutRowSchema), await call(client, "fin_my_payouts", {}), "fin_my_payouts");
    },

    async myBilled(year: number): Promise<BilledInvoice[]> {
      const rpc = "fin_my_billed";
      if (!Number.isSafeInteger(year) || year < 2000 || year > 9998) throw inputError("year", "Choose a year.", rpc);
      return parse(listOf(billedInvoiceSchema), await call(client, rpc, { p_year: year }), rpc);
    },

    async listMarkupRules(): Promise<MarkupRule[]> {
      const rpc = "admin_list_markup_rules";
      return parse(listOf(markupRuleSchema), await call(client, rpc, {}), rpc);
    },

    async upsertMarkupRule(p: UpsertMarkupRuleParams): Promise<MarkupRuleResult> {
      const rpc = "admin_upsert_markup_rule";
      if (!MARKUP_SCOPES.includes(p.scope)) throw inputError("scope", "Choose a scope.", rpc);
      const markup = checkBps(p.markupBps, "markupBps", rpc);
      const min = checkBps(p.minBps, "minBps", rpc);
      const max = checkBps(p.maxBps, "maxBps", rpc);
      if (min > max) throw inputError("minBps", "The band's low end is above its high end.", rpc);
      const data = await call(client, rpc, {
        p_scope: p.scope,
        p_category: p.scope === "category" ? checkText(p.category, "category", rpc, true) : null,
        p_landlord_id: p.scope === "landlord" ? checkId(p.landlordId ?? 0, "landlordId", rpc) : null,
        p_property_id: p.scope === "property" ? checkId(p.propertyId ?? 0, "propertyId", rpc) : null,
        p_markup_bps: markup,
        p_min_bps: min,
        p_max_bps: max,
        p_idempotency_key: checkKey(p.idempotencyKey, rpc),
      });
      return parse(markupRuleResultSchema, data, rpc);
    },

    async deactivateMarkupRule(p: { id: number; idempotencyKey: string }): Promise<MarkupRuleResult> {
      const rpc = "admin_deactivate_markup_rule";
      const data = await call(client, rpc, {
        p_id: checkId(p.id, "id", rpc),
        p_idempotency_key: checkKey(p.idempotencyKey, rpc),
      });
      return parse(markupRuleResultSchema, data, rpc);
    },
  };
}

export type FinanceApi = ReturnType<typeof createFinanceApi>;

/** Bound to the app's supabase client. */
export const financeApi: FinanceApi = createFinanceApi(supabase);
