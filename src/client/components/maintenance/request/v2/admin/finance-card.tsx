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
  reversibleTxns,
  TXN_TYPE_LABEL,
  type AdminFinance,
  type AdminTransaction,
  type TxnType,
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
  | { kind: "payout" }
  | { kind: "void-payout"; payoutId: number }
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
    payout: finance.worker_payout_status === "due" && stage === "closed",
  };
}

/** A ledger row's label: a negative credit / write-off is the reversal of an earlier one. */
function ledgerLabel(t: AdminTransaction): string {
  if (!(t.type in TXN_TYPE_LABEL)) return t.type;
  const label = TXN_TYPE_LABEL[t.type as TxnType];
  return t.reverses_id != null && (t.type === "credit" || t.type === "write_off") ? `${label} reversal` : label;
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
  const worker = staff.find((s) => s.id === order.assigned_staff_id);
  const workerName = worker ? staffName(worker) : "The worker";
  const livePayout = finance.payout_items.find((item) => !item.voided && item.payout_status !== "void");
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
                    {item.voided || item.payout_status === "void" ? "Void payout" : "Payout"}
                    <span className="text-muted-foreground">
                      {" "}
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
          {avail.payout ? (
            <Button size="touch" variant="secondary" className={TOUCH_BUTTON} onClick={() => setDialog({ kind: "payout" })}>
              Record payout
            </Button>
          ) : null}
          {livePayout ? (
            <Button
              size="touch"
              variant="ghost"
              className={TOUCH_BUTTON}
              onClick={() => setDialog({ kind: "void-payout", payoutId: livePayout.payout_id })}
            >
              Void payout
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
      {dialog?.kind === "payout" && order.assigned_staff_id != null ? (
        <PayoutDialog
          open
          onOpenChange={close}
          staffId={order.assigned_staff_id}
          workerName={workerName}
          jobs={[
            {
              requestId,
              label: `${order.request_number ? `#${order.request_number} ` : ""}${order.title}`,
              defaultCents: finance.final_worker_comp_cents,
            },
          ]}
          onSaved={saved("Payout recorded")}
        />
      ) : null}
      {dialog?.kind === "void-payout" ? (
        <ReasonDialog
          open
          onOpenChange={close}
          title="Void payout"
          description="Every job in this payout becomes due again."
          submitLabel="Void payout"
          scope={`fin-void-payout:${dialog.payoutId}`}
          onSubmit={(reason, key) => api.voidPayout({ payoutId: dialog.payoutId, reason, idempotencyKey: key })}
          onSaved={saved("Payout voided")}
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
