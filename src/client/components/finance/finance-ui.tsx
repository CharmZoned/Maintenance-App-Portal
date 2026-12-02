/**
 * Small shared pieces of the finance screens: status chips, a cents money
 * field (the rent payment dialog's pattern: text input, inputMode decimal,
 * parsed with `parseMoneyToCents`, never `parseFloat`), and the duplicate
 * warning with its "Record anyway" confirmation.
 */
import { useId, type ReactNode } from "react";
import { TriangleAlert } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  BILLING_STATUS_LABEL,
  billingTone,
  INVOICE_STATUS_LABEL,
  MY_PAYOUT_STATUS_LABEL,
  PAYOUT_STATUS_LABEL,
  payoutTone,
  type FinanceTone,
  type InvoiceStatus,
  type LandlordBillingStatus,
  type MyPayoutStatus,
  type WorkerPayoutStatus,
} from "@/lib/finance";
import { parseMoneyToCents } from "@/lib/money";
import { cn } from "@/lib/utils";

const TONE_BADGE: Record<FinanceTone, "neutral" | "info" | "success" | "warning" | "destructive"> = {
  neutral: "neutral",
  info: "info",
  success: "success",
  warning: "warning",
  danger: "destructive",
};

export function BillingChip({ status }: { status: LandlordBillingStatus }) {
  return (
    <Badge variant={TONE_BADGE[billingTone(status)]} data-status={status}>
      {BILLING_STATUS_LABEL[status]}
    </Badge>
  );
}

export function InvoiceChip({ status }: { status: InvoiceStatus }) {
  return (
    <Badge variant={TONE_BADGE[billingTone(status)]} data-status={status}>
      {INVOICE_STATUS_LABEL[status]}
    </Badge>
  );
}

export function PayoutChip({ status }: { status: WorkerPayoutStatus }) {
  return (
    <Badge variant={TONE_BADGE[payoutTone(status)]} data-status={status}>
      {PAYOUT_STATUS_LABEL[status]}
    </Badge>
  );
}

export function MyPayoutChip({ status }: { status: MyPayoutStatus }) {
  return (
    <Badge variant={TONE_BADGE[payoutTone(status)]} data-status={status}>
      {MY_PAYOUT_STATUS_LABEL[status]}
    </Badge>
  );
}

/** Cents from the amount box (positive, or signed when `allowNegative`); null when not whole cents. */
export function amountCents(text: string, opts: { allowNegative?: boolean; allowZero?: boolean } = {}): number | null {
  const cents = parseMoneyToCents(text, { allowNegative: opts.allowNegative });
  if (cents === null) return null;
  if (cents === 0 && !opts.allowZero) return null;
  if (cents < 0 && !opts.allowNegative) return null;
  return cents;
}

/** Cents as text for an amount box: "1449.90", or "1450" for whole dollars. Exact. */
export function centsText(cents: number): string {
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.trunc(abs / 100);
  const rem = abs % 100;
  return `${negative ? "-" : ""}${rem === 0 ? whole : `${whole}.${String(rem).padStart(2, "0")}`}`;
}

export function MoneyField({
  id,
  label,
  value,
  onChange,
  hint,
  error,
  allowNegative,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
  error?: string | null;
  allowNegative?: boolean;
}) {
  const noteId = `${id}-note`;
  const note = error ?? hint;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">
          $
        </span>
        <Input
          id={id}
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={value}
          placeholder={allowNegative ? "-25.00 or 25.00" : "0.00"}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={note ? noteId : undefined}
          className={cn("h-11 pl-7 md:h-9", error && "shadow-[inset_0_0_0_1px_var(--destructive)]")}
        />
      </div>
      {note ? (
        <p id={noteId} className={cn("text-xs leading-4", error ? "text-destructive" : "text-muted-foreground")}>
          {note}
        </p>
      ) : null}
    </div>
  );
}

/** A labelled native field (date, text). */
export function PlainField({
  id,
  label,
  value,
  onChange,
  type = "text",
  placeholder,
  error,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: string;
  placeholder?: string;
  error?: string | null;
  hint?: ReactNode;
}) {
  const noteId = `${id}-note`;
  const note = error ?? hint;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Input
        id={id}
        type={type}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? noteId : undefined}
        className="h-11 md:h-9"
      />
      {note ? (
        <p id={noteId} className={cn("text-xs leading-4", error ? "text-destructive" : "text-muted-foreground")}>
          {note}
        </p>
      ) : null}
    </div>
  );
}

/** A labelled native select: one Tab stop, works with every screen reader. */
export function NativeSelect({
  id,
  label,
  value,
  onChange,
  children,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
}) {
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="h-11 w-full rounded-sm bg-card px-3 text-sm text-foreground shadow-edge outline-none focus:shadow-[inset_0_0_0_2px_var(--ring),0_0_0_3px_var(--brand-tint)] md:h-9"
      >
        {children}
      </select>
    </div>
  );
}

export function FormError({ message }: { message: string | null }) {
  if (!message) return null;
  return (
    <p role="alert" className="rounded-sm bg-destructive-tint px-3 py-2 text-sm text-destructive">
      {message}
    </p>
  );
}

/**
 * The soft duplicate guard (POSSIBLE_DUPLICATE): what matched, and a
 * "Record anyway" confirmation. Nothing was recorded.
 */
export function DuplicateWarning({
  message,
  busy,
  onConfirm,
}: {
  message: string;
  busy: boolean;
  onConfirm: () => void;
}) {
  const id = useId();
  return (
    <div role="alert" aria-labelledby={id} className="flex flex-col gap-2 rounded-sm bg-warning-tint px-3 py-2" data-testid="duplicate-warning">
      <p id={id} className="flex items-start gap-2 text-sm font-medium text-warning">
        <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span>Possible duplicate. {message} Nothing was recorded.</span>
      </p>
      <div>
        <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={onConfirm}>
          Record anyway
        </Button>
      </div>
    </div>
  );
}

/** Local date as YYYY-MM-DD (date inputs). */
export function todayIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}
