/**
 * Record a landlord payment, refund, credit or write-off against a live
 * invoice (wave 3 contract §1.3 fin_record_landlord_txn), cloned from the rent
 * PaymentDialog: amount typed as text (inputMode decimal) and parsed to cents
 * with `parseMoneyToCents`; one idempotency key per open dialog, invoice and
 * entry; the POSSIBLE_DUPLICATE warning with "Record anyway".
 */
import { useEffect, useMemo, useState } from "react";
import {
  FINANCE_METHODS,
  METHOD_LABEL,
  money,
  TXN_TYPE_LABEL,
  TXN_TYPES,
  type AdminInvoice,
  type FinanceMethod,
  type TxnType,
} from "@/lib/finance";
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
  onSaved?: () => void | Promise<void>;
}

/** The amount a new entry of `type` starts with: what is owed, or what can be refunded. */
export function defaultTxnCents(type: TxnType, invoice: Pick<AdminInvoice, "paid_cents" | "balance_cents">): number {
  if (type === "refund") return Math.max(0, invoice.paid_cents);
  if (type === "credit") return 0;
  return Math.max(0, invoice.balance_cents);
}

export function LandlordTxnDialog({ open, onOpenChange, invoice, initialType = "payment", onSaved }: LandlordTxnDialogProps) {
  const api = useFinanceApi();
  const [opens, setOpens] = useState(0);
  const [type, setType] = useState<TxnType>(initialType);
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState<FinanceMethod>("ach");
  const [receivedOn, setReceivedOn] = useState(todayIso());
  const [reference, setReference] = useState("");

  // Reset the form each time the dialog opens (not on a parent refresh).
  useEffect(() => {
    if (!open) return;
    setOpens((n) => n + 1);
    setType(initialType);
    const start = defaultTxnCents(initialType, invoice);
    setAmount(start > 0 ? centsText(start) : "");
    setMethod("ach");
    setReceivedOn(todayIso());
    setReference("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, invoice.id]);

  const cents = amountCents(amount);
  const cashType = type === "payment" || type === "refund";
  const identity = useMemo(
    () => [type, cents, cashType ? method : "other", receivedOn, reference.trim()].join("|"),
    [type, cents, cashType, method, receivedOn, reference],
  );
  const submit = useFinanceSubmit(`fin-txn:${invoice.id}:${opens}:${identity}`);
  const { clear } = submit;
  useEffect(() => clear(), [identity, clear]);

  const amountError =
    amount.trim() !== "" && cents === null ? "Enter a positive amount in dollars and cents (at most two decimals)." : null;

  async function save(force: boolean) {
    if (cents === null) return;
    const ok = await submit.run((key) =>
      api.recordLandlordTxn({
        invoiceId: invoice.id,
        type,
        amountCents: cents,
        method: cashType ? method : null,
        receivedAt: receivedOn,
        reference: reference.trim() || null,
        forceDuplicate: force,
        idempotencyKey: key,
      }),
    );
    if (ok) {
      await onSaved?.();
      onOpenChange(false);
    }
  }

  return (
    <FinanceDialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={`Record ${TXN_TYPE_LABEL[type].toLowerCase()}`}
      description={
        <>
          Invoice {invoice.invoice_number} · {money(invoice.total_cents)} · paid {money(invoice.paid_cents)} · balance{" "}
          <span className="tabular-nums">{money(invoice.balance_cents)}</span>
        </>
      }
      submitLabel={`Record ${TXN_TYPE_LABEL[type].toLowerCase()}`}
      submitDisabled={cents === null || submit.duplicate}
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
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <MoneyField id="fin-txn-amount" label="Amount" value={amount} onChange={setAmount} error={amountError} />
        <PlainField id="fin-txn-date" label={type === "refund" ? "Refunded on" : "Received on"} type="date" value={receivedOn} onChange={setReceivedOn} />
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
