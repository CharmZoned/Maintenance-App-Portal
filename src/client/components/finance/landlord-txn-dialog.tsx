/**
 * Record a landlord payment, refund, credit or write-off against a live
 * invoice (wave 3 contract §1.3 fin_record_landlord_txn), cloned from the rent
 * PaymentDialog: amount typed as text (inputMode decimal) and parsed to cents
 * with `parseMoneyToCents`; one idempotency key per open dialog, invoice and
 * entry; the POSSIBLE_DUPLICATE warning with "Record anyway".
 *
 * A credit or write-off is either a new (positive) entry or the reversal of
 * an earlier credit / write-off of the same type on this invoice: the "Entry"
 * select lists the originals with an unreversed remainder (reversibleTxns),
 * and a reversal sends `reversesId` with a positive amount of at most that
 * remainder (the server stores it negative). Reversing every credit and
 * write-off, and refunding every payment, is what lets the invoice be voided.
 */
import { useEffect, useMemo, useState } from "react";
import {
  FINANCE_METHODS,
  METHOD_LABEL,
  money,
  reversibleTxns,
  TXN_TYPE_LABEL,
  TXN_TYPES,
  type AdminInvoice,
  type AdminTransaction,
  type FinanceMethod,
  type TxnType,
} from "@/lib/finance";
import { formatDate } from "@/lib/utils";
import { useFinanceApi } from "./finance-api-context";
import { FinanceDialogShell } from "./finance-dialog-shell";
import {
  amountCents,
  centsText,
  DuplicateWarning,
  FormError,
  MoneyField,
  NativeSelect,
  PlainField,
  todayIso,
} from "./finance-ui";
import { useFinanceSubmit } from "./use-finance-submit";

export interface LandlordTxnDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  invoice: Pick<AdminInvoice, "id" | "invoice_number" | "total_cents" | "paid_cents" | "balance_cents">;
  initialType?: TxnType;
  /** The request's landlord ledger (rows of other invoices are ignored): the source of reversible credits / write-offs. */
  transactions?: readonly LedgerTxn[];
  /** Open as the reversal of this credit / write-off (it must be reversible and of `initialType`). */
  initialReversesId?: number | null;
  onSaved?: (entry: { type: TxnType; reversesId: number | null }) => void | Promise<void>;
}

export type LedgerTxn = Pick<AdminTransaction, "id" | "invoice_id" | "type" | "amount_cents" | "reverses_id" | "received_at" | "reference">;

const NO_TXNS: readonly LedgerTxn[] = [];

/** The amount a new entry of `type` starts with: what is owed, or what can be refunded. */
export function defaultTxnCents(type: TxnType, invoice: Pick<AdminInvoice, "paid_cents" | "balance_cents">): number {
  if (type === "refund") return Math.max(0, invoice.paid_cents);
  if (type === "credit") return 0;
  return Math.max(0, invoice.balance_cents);
}

function reversalLabel(type: TxnType, txn: LedgerTxn, remainingCents: number): string {
  const what = TXN_TYPE_LABEL[type].toLowerCase();
  const left = remainingCents === txn.amount_cents ? "" : ` · ${money(remainingCents)} left`;
  return `Reverse ${what} of ${money(txn.amount_cents)} · ${formatDate(txn.received_at)}${txn.reference ? ` · ${txn.reference}` : ""}${left}`;
}

export function LandlordTxnDialog({
  open,
  onOpenChange,
  invoice,
  initialType = "payment",
  transactions = NO_TXNS,
  initialReversesId = null,
  onSaved,
}: LandlordTxnDialogProps) {
  const api = useFinanceApi();
  const [opens, setOpens] = useState(0);
  const [type, setType] = useState<TxnType>(initialType);
  const [reversesId, setReversesId] = useState<number | null>(null);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<FinanceMethod>("ach");
  const [receivedOn, setReceivedOn] = useState(todayIso());
  const [reference, setReference] = useState("");

  const reversible = useMemo(() => reversibleTxns(transactions, invoice.id), [transactions, invoice.id]);
  const reversing = reversible.find((r) => r.txn.id === reversesId && r.txn.type === type) ?? null;

  // Reset the form each time the dialog opens (not on a parent refresh).
  useEffect(() => {
    if (!open) return;
    setOpens((n) => n + 1);
    setType(initialType);
    const target = reversible.find((r) => r.txn.id === initialReversesId && r.txn.type === initialType) ?? null;
    setReversesId(target ? target.txn.id : null);
    const start = target ? target.remainingCents : defaultTxnCents(initialType, invoice);
    setAmount(start > 0 ? centsText(start) : "");
    setMethod("ach");
    setReceivedOn(todayIso());
    setReference("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, invoice.id]);

  const cents = amountCents(amount);
  const cashType = type === "payment" || type === "refund";
  const reversalId = reversing ? reversing.txn.id : null;
  const identity = useMemo(
    () => [type, cents, cashType ? method : "other", receivedOn, reference.trim(), reversalId ?? ""].join("|"),
    [type, cents, cashType, method, receivedOn, reference, reversalId],
  );
  const submit = useFinanceSubmit(`fin-txn:${invoice.id}:${opens}:${identity}`);
  const { clear } = submit;
  useEffect(() => clear(), [identity, clear]);

  const amountError =
    amount.trim() !== "" && cents === null
      ? "Enter a positive amount in dollars and cents (at most two decimals)."
      : reversing && cents !== null && cents > reversing.remainingCents
        ? `At most ${money(reversing.remainingCents)} is left to reverse.`
        : null;
  const verb = reversing ? "Reverse" : "Record";
  const title = `${verb} ${TXN_TYPE_LABEL[type].toLowerCase()}`;
  const entryChoices = type === "credit" || type === "write_off" ? reversible.filter((r) => r.txn.type === type) : [];

  async function save(force: boolean) {
    if (cents === null || amountError) return;
    const ok = await submit.run((key) =>
      api.recordLandlordTxn({
        invoiceId: invoice.id,
        type,
        amountCents: cents,
        method: cashType ? method : null,
        receivedAt: receivedOn,
        reference: reference.trim() || null,
        reversesId: reversalId,
        forceDuplicate: force,
        idempotencyKey: key,
      }),
    );
    if (ok) {
      await onSaved?.({ type, reversesId: reversalId });
      onOpenChange(false);
    }
  }

  return (
    <FinanceDialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={
        <>
          Invoice {invoice.invoice_number} · {money(invoice.total_cents)} · paid {money(invoice.paid_cents)} · balance{" "}
          <span className="tabular-nums">{money(invoice.balance_cents)}</span>
        </>
      }
      submitLabel={title}
      submitDisabled={cents === null || amountError !== null || submit.duplicate}
      busy={submit.busy}
      onSubmit={() => void save(false)}
      testId="landlord-txn-dialog"
    >
      <NativeSelect
        id="fin-txn-type"
        label="Type"
        value={type}
        onChange={(v) => {
          const next = v as TxnType;
          setType(next);
          setReversesId(null);
          const start = defaultTxnCents(next, invoice);
          setAmount(start > 0 ? centsText(start) : "");
        }}
      >
        {TXN_TYPES.map((t) => (
          <option key={t} value={t}>
            {TXN_TYPE_LABEL[t]}
          </option>
        ))}
      </NativeSelect>
      {entryChoices.length > 0 ? (
        <NativeSelect
          id="fin-txn-reverses"
          label="Entry"
          value={reversalId == null ? "" : String(reversalId)}
          onChange={(v) => {
            const target = entryChoices.find((r) => String(r.txn.id) === v) ?? null;
            setReversesId(target ? target.txn.id : null);
            const start = target ? target.remainingCents : defaultTxnCents(type, invoice);
            setAmount(start > 0 ? centsText(start) : "");
          }}
        >
          <option value="">New {TXN_TYPE_LABEL[type].toLowerCase()}</option>
          {entryChoices.map((r) => (
            <option key={r.txn.id} value={String(r.txn.id)}>
              {reversalLabel(type, r.txn, r.remainingCents)}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <MoneyField
          id="fin-txn-amount"
          label="Amount"
          value={amount}
          onChange={setAmount}
          error={amountError}
          hint={reversing ? `Up to ${money(reversing.remainingCents)}.` : undefined}
        />
        <PlainField id="fin-txn-date" label={type === "refund" ? "Refunded on" : reversing ? "Reversed on" : "Received on"} type="date" value={receivedOn} onChange={setReceivedOn} />
      </div>
      {cashType ? (
        <NativeSelect id="fin-txn-method" label="Method" value={method} onChange={(v) => setMethod(v as FinanceMethod)}>
          {FINANCE_METHODS.map((m) => (
            <option key={m} value={m}>
              {METHOD_LABEL[m]}
            </option>
          ))}
        </NativeSelect>
      ) : null}
      <PlainField
        id="fin-txn-reference"
        label="Reference"
        value={reference}
        onChange={setReference}
        placeholder="Check #, transaction ID"
        hint="Shown to the landlord with the payment."
      />
      {submit.duplicate && submit.failure ? (
        <DuplicateWarning message={submit.failure.message} busy={submit.busy} onConfirm={() => void save(true)} />
      ) : (
        <FormError message={submit.failure?.message ?? null} />
      )}
    </FinanceDialogShell>
  );
}
