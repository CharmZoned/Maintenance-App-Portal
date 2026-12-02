import { useEffect, useRef, useState } from "react";
import { useApp } from "@/context";
import { centsToDollars, formatCents, parseMoneyToCents, toCents } from "@/lib/money";
import { formatDate, formatMoney, toIsoDate } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { ConfirmDelete } from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import type { Payment, PaymentMethod, RentCharge } from "@/types";

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  charge: RentCharge | null;
  onSaved?: () => void;
}

const METHODS: { value: PaymentMethod; label: string }[] = [
  { value: "cash", label: "Cash" },
  { value: "check", label: "Check" },
  { value: "ach", label: "ACH / bank transfer" },
  { value: "credit", label: "Credit card" },
  { value: "other", label: "Other" },
];

/** What is still owed on a charge, in integer cents (never negative). */
export function remainingCents(charge: Pick<RentCharge, "amount" | "amount_paid">): number {
  return Math.max(0, (toCents(charge.amount) ?? 0) - (toCents(charge.amount_paid) ?? 0));
}

/** Cents as text for the amount box: "1449.90", or "1450" for whole dollars. Exact, no float error. */
export function centsToAmountText(cents: number): string {
  const whole = Math.trunc(cents / 100);
  const rem = Math.abs(cents % 100);
  return rem === 0 ? String(whole) : `${whole}.${String(rem).padStart(2, "0")}`;
}

/** Cents from the amount box, or null when it is not a positive amount in whole cents. */
export function amountTextToCents(text: string): number | null {
  const cents = parseMoneyToCents(text);
  return cents !== null && cents > 0 ? cents : null;
}

export function PaymentDialog({ open, onOpenChange, charge, onSaved }: Props) {
  const app = useApp();
  const [amount, setAmount] = useState("0");
  /** The payment awaiting confirmation — its id is the open state. */
  const [confirming, setConfirming] = useState<number | null>(null);
  const [method, setMethod] = useState<PaymentMethod>("ach");
  const [paidAt, setPaidAt] = useState(toIsoDate(new Date()));
  const [reference, setReference] = useState("");
  const [notes, setNotes] = useState("");
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<Payment[]>([]);
  /**
   * One key per payment identity (charge, amount, method, paid-on date,
   * reference): a double-click or retry after a lost response replays the same
   * key so the server records it once, while editing any payment field or
   * retrying after a server rejection mints a fresh key instead of hitting 22023.
   */
  const [idempotencyKey, setIdempotencyKey] = useState(() => crypto.randomUUID());
  const chargeId = charge?.id ?? null;
  const chargeRef = useRef(charge);
  chargeRef.current = charge;

  // Reset form defaults only when opening or switching charges (not when a
  // parent refresh passes a new object reference for the same open charge).
  useEffect(() => {
    const current = chargeRef.current;
    if (!open || chargeId === null || !current) return;
    setAmount(centsToAmountText(remainingCents(current)));
    setMethod("ach");
    setPaidAt(toIsoDate(new Date()));
    setReference("");
    setNotes("");
  }, [open, chargeId]);

  // Mint a fresh idempotency key whenever the dialog opens, switches charges,
  // or the user edits any field included in the server's idempotency_hash.
  useEffect(() => {
    if (open && chargeId !== null) setIdempotencyKey(crypto.randomUUID());
  }, [open, chargeId, amount, method, paidAt, reference]);

  useEffect(() => {
    if (!open || chargeId === null) return;
    const listPayments = app.listPayments;
    let cancelled = false;
    (async () => {
      try {
        const payments = await listPayments(chargeId);
        if (!cancelled) setHistory(payments);
      } catch {
        if (!cancelled) setHistory([]);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, chargeId, app.listPayments]);

  async function save() {
    if (!charge) return;
    const cents = amountTextToCents(amount);
    if (cents === null) return;
    setSaving(true);
    try {
      await app.recordPayment({
        charge_id: charge.id,
        amount: centsToDollars(cents),
        method,
        reference: reference.trim() || null,
        notes: notes.trim() || null,
        paid_at: paidAt,
        idempotency_key: idempotencyKey,
      });
      onSaved?.();
      onOpenChange(false);
    } catch (err) {
      // A server-rejected call (Postgres/PostgREST error code) rolled back and
      // wrote nothing; mint a fresh key so the next attempt cannot collide. A
      // network/lost-response error has no code and keeps the key for safe replay.
      if (typeof (err as { code?: unknown })?.code === "string") {
        setIdempotencyKey(crypto.randomUUID());
      }
      app.setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  async function deletePayment(id: number) {
    try {
      await app.deletePayment(id);
      setHistory((prev) => prev.filter((p) => p.id !== id));
      onSaved?.();
    } catch (err) {
      app.setError((err as Error).message);
    }
  }

  const pending = history.find((p) => p.id === confirming) ?? null;

  if (!charge) return null;
  const remaining = remainingCents(charge);

  return (
    <>
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{app.canMutatePortfolio ? "Record payment" : "Payment history"}</DialogTitle>
        </DialogHeader>

        <div className="rounded-md bg-muted/40 p-3 text-sm">
          <div className="font-medium">
            {charge.property_name} · {charge.unit_name}
          </div>
          <div className="text-xs text-muted-foreground">
            {charge.tenant_first_name} {charge.tenant_last_name} · Due {formatDate(charge.due_date)} · {formatMoney(charge.amount, app.settings.currency)} charged
          </div>
          <div className="mt-1 text-xs">
            Paid so far: <span className="font-medium tabular-nums">{formatMoney(charge.amount_paid, app.settings.currency)}</span> ·
            Remaining: <span className="font-medium tabular-nums">{formatCents(remaining, app.settings.currency)}</span>
          </div>
        </div>

        {app.canMutatePortfolio && (
          <div className="grid gap-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label htmlFor="pay-amount">Amount</Label>
                <Input id="pay-amount" type="text" inputMode="decimal" autoComplete="off" value={amount} onChange={(e) => setAmount(e.target.value)} />
              </div>
              <div>
                <Label htmlFor="pay-date">Paid on</Label>
                <Input id="pay-date" type="date" value={paidAt} onChange={(e) => setPaidAt(e.target.value)} />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <Label>Method</Label>
                <Select value={method} onValueChange={(v) => setMethod(v as PaymentMethod)}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {METHODS.map((m) => <SelectItem key={m.value} value={m.value}>{m.label}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
              <div>
                <Label htmlFor="pay-ref">Reference</Label>
                <Input id="pay-ref" value={reference} onChange={(e) => setReference(e.target.value)} placeholder="Check #, transaction ID" />
              </div>
            </div>
            <div>
              <Label htmlFor="pay-notes">Notes</Label>
              <Textarea id="pay-notes" value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} />
            </div>
          </div>
        )}

        {history.length > 0 && (
          <div className="mt-2">
            <div className="section-label mb-1.5">Past payments</div>
            <ul className="divide-y divide-border overflow-hidden rounded-md shadow-edge">
              {history.map((p) => (
                <li key={p.id} className="flex items-center justify-between gap-2 px-3 py-2 text-sm">
                  <div>
                    <span className="font-medium tabular-nums">{formatMoney(p.amount, app.settings.currency)}</span>
                    <span className="text-muted-foreground"> · {formatDate(p.paid_at)} · {p.method}</span>
                    {p.reference && <span className="text-muted-foreground"> · {p.reference}</span>}
                  </div>
                  {app.canMutatePortfolio && (
                    <button
                      type="button"
                      className="text-xs text-muted-foreground transition-colors duration-150 hover:text-destructive"
                      onClick={() => setConfirming(p.id)}
                      aria-label={`Remove the ${formatMoney(p.amount, app.settings.currency)} payment from ${formatDate(p.paid_at)}`}
                    >
                      Remove
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}

        <DialogFooter className="mt-2">
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>Close</Button>
          {app.canMutatePortfolio && (
            <Button type="button" onClick={save} disabled={saving || amountTextToCents(amount) === null}>
              Record payment
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>

      {pending ? (
        <ConfirmDelete
          open
          onOpenChange={(o) => !o && setConfirming(null)}
          title={`Remove the ${formatMoney(pending.amount, app.settings.currency)} payment?`}
          description="The charge it was applied to goes back to its outstanding balance."
          confirmLabel="Remove payment"
          onConfirm={() => {
            const id = pending.id;
            setConfirming(null);
            deletePayment(id);
          }}
        />
      ) : null}
    </>
  );
}
