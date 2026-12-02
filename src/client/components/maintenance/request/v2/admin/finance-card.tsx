/**
 * Admin finance card on the request page (wave 3 contract §1.5): the derived
 * statuses (landlord billing, worker payout, settlement), the invoice and its
 * ledger, payout items and adjustments, and the actions — issue / void
 * invoice, record payment / refund / credit / write-off, reverse a credit /
 * write-off (from its ledger row), record / void payout, adjustment. Every
 * action is a dialog from components/finance; on success the panel refetches
 * the workflow view (`onChanged`).
 *
 * Closing a job never implies payment: "Paid" only shows from ledger rows.
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { AdjustmentDialog } from "@/components/finance/adjustment-dialog";
import { useFinanceApi } from "@/components/finance/finance-api-context";
import { BillingChip, InvoiceChip, PayoutChip } from "@/components/finance/finance-ui";
import { IssueInvoiceDialog } from "@/components/finance/issue-invoice-dialog";
import { LandlordTxnDialog } from "@/components/finance/landlord-txn-dialog";
import { PayoutDialog } from "@/components/finance/payout-dialog";
import { ReasonDialog } from "@/components/finance/reason-dialog";
import {
  canVoidInvoice,
  METHOD_LABEL,
  money,
  payoutKindFor,
  reversibleTxns,
  TXN_TYPE_LABEL,
  type AdminFinance,
  type AdminPayoutItem,
  type AdminTransaction,
  type PayoutItemKind,
  type TxnType,
  type WorkerPayoutStatus,
} from "@/lib/finance";
import { formatDate } from "@/lib/utils";
import type { AdminPanelContext } from "./admin-action";
import { PanelSection, ReadOnly, TOUCH_BUTTON } from "./admin-ui";
import { staffName } from "./pricing-draft";

type Dialog =
  | null
  | { kind: "issue" }
  | { kind: "void-invoice" }
  | { kind: "txn"; type: TxnType; reversesId?: number }
  | { kind: "payout"; worker: PayableWorker }
  | { kind: "void-payout"; item: AdminPayoutItem; text: VoidPayoutText }
  | { kind: "adjust" };

const TXN_ACTIONS: Array<{ type: TxnType; label: string }> = [
  { type: "payment", label: "Record payment" },
  { type: "refund", label: "Refund" },
  { type: "credit", label: "Credit" },
  { type: "write_off", label: "Write off" },
];

/** Which finance actions apply now. */
export function financeActions(finance: AdminFinance, stage: string) {
  const live = finance.invoice;
  const billable = finance.landlord_billing_status === "unbilled" || (finance.landlord_billing_status === "disputed" && !live);
  return {
    issue: !live && billable && (stage === "closed" || stage === "cancelled") && finance.cost_known !== false,
    // Exactly fin_void_invoice's check: payments, credits and write-offs each net to zero.
    voidInvoice: canVoidInvoice(live),
    payment: Boolean(live) && live!.balance_cents > 0,
    refund: Boolean(live) && live!.paid_cents > 0,
    credit: Boolean(live),
    writeOff: Boolean(live) && live!.balance_cents > 0,
    payout: payableWorkers(finance, stage).length > 0,
  };
}

/** A ledger row's label: a negative credit / write-off is the reversal of an earlier one. */
function ledgerLabel(t: AdminTransaction): string {
  if (!(t.type in TXN_TYPE_LABEL)) return t.type;
  const label = TXN_TYPE_LABEL[t.type as TxnType];
  return t.reverses_id != null && (t.type === "credit" || t.type === "write_off") ? `${label} reversal` : label;
}

/** A worker of the job with something to record now (see payableWorkers). */
export interface PayableWorker {
  staffId: number;
  /** From the server; the card falls back to the staff list. */
  staffName: string | null;
  isAssigned: boolean;
  status: WorkerPayoutStatus;
  kind: PayoutItemKind;
  /**
   * What fin_record_payout records for this worker when no amount is sent, so
   * the payout dialog sends null only when the typed amount equals it: the
   * agreed pay (final worker comp) for a payout, else what is still
   * outstanding, as a positive amount (a clawback balance is stored negative).
   */
  defaultCents: number | null;
}

/**
 * Who can be paid (or clawed back) on this job now, one entry per worker
 * (worker_balances, the server's fin_worker_statuses): the assigned worker
 * when due, and any worker, a former one too, whose balance is adjusted
 * (owed a top-up) or clawback_pending (owes money back). Only on a closed job,
 * like fin_record_payout.
 */
export function payableWorkers(finance: AdminFinance, stage: string): PayableWorker[] {
  if (stage !== "closed") return [];
  return finance.worker_balances.flatMap((b) => {
    const kind = payoutKindFor(b.status);
    if (kind == null || b.staff_id == null) return [];
    return [
      {
        staffId: b.staff_id,
        staffName: b.staff_name,
        isAssigned: b.is_assigned,
        status: b.status,
        kind,
        defaultCents: kind === "payout" ? finance.final_worker_comp_cents : b.outstanding_cents == null ? null : Math.abs(b.outstanding_cents),
      },
    ];
  });
}

const PAYOUT_ITEM_LABEL: Record<PayoutItemKind, string> = {
  payout: "Payout",
  adjustment: "Top-up",
  clawback: "Clawback",
};

/** The button for one payable worker: says which way the money goes, and whose it is when there are several. */
export function payoutButtonLabel(w: PayableWorker, name: string, several: boolean): string {
  const who = several || !w.isAssigned ? ` · ${name}` : "";
  switch (w.kind) {
    case "adjustment":
      return `Pay ${money(w.defaultCents)} still owed${who}`;
    case "clawback":
      return `Collect ${money(w.defaultCents)} clawback${who}`;
    default:
      return `Record payout${who}`;
  }
}

export interface VoidPayoutText {
  label: string;
  title: string;
  description: string;
  /** The success toast. */
  done: string;
}

/**
 * The void action for one live payout item: says what it voids (payout, top-up
 * or clawback; whose, when there are several workers or it is a former
 * worker's) and what happens after.
 */
export function voidPayoutText(item: AdminPayoutItem, name: string, isAssigned: boolean, severalWorkers: boolean): VoidPayoutText {
  const what = item.kind === "adjustment" ? "top-up" : item.kind === "clawback" ? "clawback" : "payout";
  const who = severalWorkers || !isAssigned ? ` · ${name}` : "";
  const others = item.payout_total_cents !== item.amount_cents ? " The other jobs in the same payout are voided too." : "";
  let description: string;
  if (item.kind === "adjustment") {
    description = `The ${money(item.amount_cents)} top-up to ${name} is undone: it is owed to them again.`;
  } else if (item.kind === "clawback") {
    description = `The ${money(-item.amount_cents)} clawback from ${name} is undone: they owe it again.`;
  } else if (isAssigned) {
    description = `${name}'s pay for this job becomes due again.`;
  } else {
    description = `${name} is no longer this job's worker: after the void they can't be paid for it again.`;
  }
  const done = `${what.charAt(0).toUpperCase()}${what.slice(1)} voided`;
  return { label: `Void ${what}${who}`, title: `Void ${what}`, description: description + others, done };
}

export function FinanceCard({ ctx }: { ctx: AdminPanelContext }) {
  const { view, order, staff, requestId } = ctx;
  const finance = view.finance;
  const api = useFinanceApi();
  const [dialog, setDialog] = useState<Dialog>(null);
  if (!finance) return null;

  const live = finance.invoice;
  const avail = financeActions(finance, view.work_stage);
  // Credits / write-offs on the live invoice with something left to reverse.
  const reversible = new Set(live ? reversibleTxns(finance.transactions, live.id).map((r) => r.txn.id) : []);
  const close = (open: boolean) => {
    if (!open) setDialog(null);
  };
  const saved = (message: string) => async () => {
    ctx.notifySuccess(message);
    await ctx.onChanged();
  };
  const nameOf = (staffId: number, fromServer: string | null) => {
    const member = staff.find((s) => s.id === staffId);
    return member ? staffName(member) : (fromServer ?? "The worker");
  };
  const payable = payableWorkers(finance, view.work_stage);
  const balances = finance.worker_balances.filter(
    (b) => b.staff_id != null && b.outstanding_cents != null && b.outstanding_cents !== 0,
  );
  // The newest live item (a top-up / clawback comes before the payout it settles,
  // which the server requires: HAS_SETTLEMENTS).
  const livePayout = finance.payout_items.find((item) => !item.voided && item.payout_status !== "void");
  const livePayoutText = livePayout
    ? voidPayoutText(
        livePayout,
        nameOf(livePayout.staff_id, finance.worker_balances.find((b) => b.staff_id === livePayout.staff_id)?.staff_name ?? null),
        finance.worker_balances.find((b) => b.staff_id === livePayout.staff_id)?.is_assigned ?? livePayout.staff_id === order.assigned_staff_id,
        finance.worker_balances.length > 1,
      )
    : null;
  const txnAllowed: Record<TxnType, boolean> = {
    payment: avail.payment,
    refund: avail.refund,
    credit: avail.credit,
    write_off: avail.writeOff,
  };

  return (
    <PanelSection
      title="Finance"
      description="Closing a job never marks it paid: money shows here only once recorded."
      actions={<BillingChip status={finance.landlord_billing_status} />}
    >
      <div data-testid="finance-card" className="flex flex-col gap-3">
        <div className="grid grid-cols-2 gap-3">
          <ReadOnly label="Landlord" value={<BillingChip status={finance.landlord_billing_status} />} />
          <ReadOnly label="Worker" value={<PayoutChip status={finance.worker_payout_status} />} />
          <ReadOnly label="Settlement" value={finance.settlement_status === "settled" ? "Settled" : "Open"} />
          <ReadOnly label="Final price" value={money(finance.final_landlord_price_cents)} />
        </div>

        {live ? (
          <div className="flex flex-col gap-2 rounded-sm bg-muted/40 p-3" data-testid="finance-invoice">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">Invoice {live.invoice_number}</span>
              <InvoiceChip status={live.ledger_status} />
            </div>
            <div className="grid grid-cols-2 gap-2 text-sm sm:grid-cols-4">
              <ReadOnly label="Total" value={money(live.total_cents)} />
              <ReadOnly label="Paid" value={money(live.paid_cents)} />
              <ReadOnly label="Balance" value={<span data-figure="balance">{money(live.balance_cents)}</span>} />
              <ReadOnly label="Due" value={live.due_date ? formatDate(live.due_date) : "—"} />
            </div>
            {!avail.voidInvoice ? (
              <p className="text-xs text-muted-foreground" data-testid="finance-void-hint">
                To void this invoice, refund its payments and reverse its credits and write-offs first.
              </p>
            ) : null}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">No live invoice.</p>
        )}

        {finance.transactions.length > 0 ? (
          <div>
            <div className="section-label mb-1.5">Landlord ledger</div>
            <ul className="divide-y divide-border overflow-hidden rounded-md shadow-edge" data-testid="finance-ledger">
              {finance.transactions.map((t) => (
                <li key={t.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span>
                    {ledgerLabel(t)}
                    <span className="text-muted-foreground">
                      {" "}
                      · {formatDate(t.received_at)}
                      {t.method ? ` · ${METHOD_LABEL[t.method]}` : ""}
                      {t.reference ? ` · ${t.reference}` : ""}
                    </span>
                  </span>
                  <span className="flex items-center gap-2">
                    <span className="font-medium tabular-nums">{money(t.amount_cents)}</span>
                    {reversible.has(t.id) ? (
                      <Button
                        size="sm"
                        variant="ghost"
                        aria-label={`Reverse ${TXN_TYPE_LABEL[t.type as TxnType].toLowerCase()} of ${money(t.amount_cents)}`}
                        onClick={() => setDialog({ kind: "txn", type: t.type as TxnType, reversesId: t.id })}
                      >
                        Reverse
                      </Button>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {finance.payout_items.length > 0 ? (
          <div>
            <div className="section-label mb-1.5">Worker payouts</div>
            <ul className="divide-y divide-border overflow-hidden rounded-md shadow-edge" data-testid="finance-payouts">
              {finance.payout_items.map((item) => (
                <li key={item.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span>
                    {item.voided || item.payout_status === "void" ? "Void payout" : PAYOUT_ITEM_LABEL[item.kind]}
                    <span className="text-muted-foreground">
                      {" "}
                      {finance.worker_balances.length > 1 ? `· ${nameOf(item.staff_id, null)} ` : ""}
                      · {item.paid_at ? formatDate(item.paid_at) : "not paid yet"} · {METHOD_LABEL[item.method]}
                      {item.reference ? ` · ${item.reference}` : ""}
                    </span>
                  </span>
                  <span className="font-medium tabular-nums">{money(item.amount_cents)}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {balances.length > 0 ? (
          <div>
            <div className="section-label mb-1.5">Worker balance to settle</div>
            <ul className="divide-y divide-border overflow-hidden rounded-md shadow-edge" data-testid="finance-worker-balances">
              {balances.map((b) => (
                <li key={b.staff_id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span>
                    {nameOf(b.staff_id as number, b.staff_name)}
                    {b.is_assigned ? "" : <span className="text-muted-foreground"> (former worker)</span>}
                    <span className="text-muted-foreground">
                      {" "}
                      · {(b.outstanding_cents as number) > 0 ? "still owed to the worker" : "owed back by the worker"}
                    </span>
                  </span>
                  <span className="font-medium tabular-nums">{money(Math.abs(b.outstanding_cents as number))}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        {finance.adjustments.length > 0 ? (
          <div>
            <div className="section-label mb-1.5">Adjustments</div>
            <ul className="divide-y divide-border overflow-hidden rounded-md shadow-edge">
              {finance.adjustments.map((a) => (
                <li key={a.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <span>
                    {a.kind === "dispute" ? "Dispute opened" : a.kind === "dispute_resolved" ? "Dispute resolved" : `${a.side === "landlord" ? "Landlord" : "Worker"} adjustment`}
                    <span className="text-muted-foreground"> · {a.reason}</span>
                  </span>
                  <span className="font-medium tabular-nums">{a.amount_cents !== 0 ? money(a.amount_cents) : ""}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : null}

        <div className="flex flex-col gap-2 md:flex-row md:flex-wrap">
          {avail.issue ? (
            <Button size="touch" className={TOUCH_BUTTON} onClick={() => setDialog({ kind: "issue" })}>
              Issue invoice
            </Button>
          ) : null}
          {TXN_ACTIONS.filter((a) => txnAllowed[a.type]).map((a) => (
            <Button
              key={a.type}
              size="touch"
              variant={a.type === "payment" ? "default" : "secondary"}
              className={TOUCH_BUTTON}
              onClick={() => setDialog({ kind: "txn", type: a.type })}
            >
              {a.label}
            </Button>
          ))}
          {avail.voidInvoice ? (
            <Button size="touch" variant="ghost" className={TOUCH_BUTTON} onClick={() => setDialog({ kind: "void-invoice" })}>
              Void invoice
            </Button>
          ) : null}
          {payable.map((w) => (
            <Button
              key={w.staffId}
              size="touch"
              variant="secondary"
              className={TOUCH_BUTTON}
              onClick={() => setDialog({ kind: "payout", worker: w })}
            >
              {payoutButtonLabel(w, nameOf(w.staffId, w.staffName), payable.length > 1)}
            </Button>
          ))}
          {livePayout && livePayoutText ? (
            <Button
              size="touch"
              variant="ghost"
              className={TOUCH_BUTTON}
              onClick={() => setDialog({ kind: "void-payout", item: livePayout, text: livePayoutText })}
            >
              {livePayoutText.label}
            </Button>
          ) : null}
          <Button size="touch" variant="ghost" className={TOUCH_BUTTON} onClick={() => setDialog({ kind: "adjust" })}>
            Adjustment
          </Button>
        </div>
      </div>

      {dialog?.kind === "issue" ? (
        <IssueInvoiceDialog
          open
          onOpenChange={close}
          requestId={requestId}
          rowVersion={view.row_version}
          totalCents={finance.final_landlord_price_cents}
          onSaved={async (number) => saved(`Invoice ${number} issued`)()}
        />
      ) : null}
      {dialog?.kind === "void-invoice" && live ? (
        <ReasonDialog
          open
          onOpenChange={close}
          title={`Void invoice ${live.invoice_number}`}
          description="The job goes back to not invoiced. You can issue a new invoice afterwards."
          submitLabel="Void invoice"
          scope={`fin-void-invoice:${live.id}`}
          onSubmit={(reason, key) => api.voidInvoice({ invoiceId: live.id, reason, idempotencyKey: key })}
          onSaved={saved("Invoice voided")}
        />
      ) : null}
      {dialog?.kind === "txn" && live ? (
        <LandlordTxnDialog
          open
          onOpenChange={close}
          invoice={live}
          initialType={dialog.type}
          transactions={finance.transactions}
          initialReversesId={dialog.reversesId ?? null}
          onSaved={async (entry) => saved(`${TXN_TYPE_LABEL[entry.type]} ${entry.reversesId != null ? "reversed" : "recorded"}`)()}
        />
      ) : null}
      {dialog?.kind === "payout" ? (
        <PayoutDialog
          open
          onOpenChange={close}
          staffId={dialog.worker.staffId}
          workerName={nameOf(dialog.worker.staffId, dialog.worker.staffName)}
          jobs={[
            {
              requestId,
              label: `${order.request_number ? `#${order.request_number} ` : ""}${order.title}`,
              defaultCents: dialog.worker.defaultCents,
              kind: dialog.worker.kind,
            },
          ]}
          onSaved={saved(dialog.worker.kind === "clawback" ? "Clawback recorded" : "Payout recorded")}
        />
      ) : null}
      {dialog?.kind === "void-payout" ? (
        <ReasonDialog
          open
          onOpenChange={close}
          title={dialog.text.title}
          description={dialog.text.description}
          submitLabel={dialog.text.title}
          scope={`fin-void-payout:${dialog.item.payout_id}`}
          onSubmit={(reason, key) => api.voidPayout({ payoutId: dialog.item.payout_id, reason, idempotencyKey: key })}
          onSaved={saved(dialog.text.done)}
        />
      ) : null}
      {dialog?.kind === "adjust" ? (
        <AdjustmentDialog
          open
          onOpenChange={close}
          requestId={requestId}
          rowVersion={view.row_version}
          disputeOpen={finance.dispute_open}
          onSaved={saved("Saved")}
        />
      ) : null}
    </PanelSection>
  );
}
