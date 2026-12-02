import { useEffect, useId, useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { WorkflowVisit } from "@/lib/maintenance-workflow";
import { formatCents, parseMoneyToCents } from "@/lib/money";
import { formatVisit } from "@/lib/request-status";
import { cn } from "@/lib/utils";
import { Note } from "../complete-job-dialog";
import type { WorkflowActionState } from "./use-workflow-action";

/**
 * Small shared pieces for the v2 role cards (worker offer, landlord approval,
 * tenant progress). Admin has its own panel (./admin).
 */

/** "$120" / "$120.50" (cents only when there are some). */
export function money(cents: number): string {
  return formatCents(cents);
}

/** The visit window in the request page's words ("Wed 25 Nov · 8–12"), or "". */
export function visitText(visit: WorkflowVisit | null, now?: Date): string {
  if (!visit || visit.status === "cancelled") return "";
  return formatVisit(
    { scheduled_at: visit.window_start, scheduled_end_at: visit.window_end, status: "scheduled", assigned_staff_id: 0 },
    { now },
  ).replace(/ \(missed\)$/, "");
}

/** A clock that re-renders every `ms` (expiry countdowns). `fixed` pins it (tests). */
export function useNow(fixed?: Date, ms = 30_000): Date {
  const [now, setNow] = useState(() => fixed ?? new Date());
  useEffect(() => {
    if (fixed) {
      setNow(fixed);
      return;
    }
    const timer = window.setInterval(() => setNow(new Date()), ms);
    return () => window.clearInterval(timer);
  }, [fixed, ms]);
  return now;
}

/** The side-column card every v2 role panel sits in (same frame as the Actions card). */
export function PanelCard({
  title,
  chip,
  children,
  labelledBy,
  className,
}: {
  title: string;
  /** A short state chip beside the title ("Waiting", "Expired"). */
  chip?: { label: string; tone: "brand" | "muted" | "warning" | "success" | "destructive" } | null;
  children: ReactNode;
  labelledBy?: string;
  className?: string;
}) {
  const fallbackId = useId();
  const headingId = labelledBy ?? fallbackId;
  return (
    <section
      aria-labelledby={headingId}
      className={cn("flex w-full flex-col gap-3 rounded-md border border-border bg-card p-4 md:p-5", className)}
    >
      <div className="flex items-center gap-2">
        <h2 id={headingId} className="min-w-0 flex-1 text-[17px] font-semibold leading-[22px] text-foreground">
          {title}
        </h2>
        {chip ? <StateChip label={chip.label} tone={chip.tone} /> : null}
      </div>
      {children}
    </section>
  );
}

export function StateChip({
  label,
  tone,
}: {
  label: string;
  tone: "brand" | "muted" | "warning" | "success" | "destructive";
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium",
        tone === "brand" && "bg-brand-tint text-brand-text",
        tone === "muted" && "bg-muted text-muted-foreground",
        tone === "warning" && "bg-warning-tint text-warning",
        tone === "success" && "bg-success-tint text-success",
        tone === "destructive" && "bg-destructive-tint text-destructive",
      )}
    >
      {label}
    </span>
  );
}

/** Read-only field: label above, value below (KIT_GUIDE "Read-only Field"). */
export function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <p className="text-[13px] font-medium leading-[18px] text-muted-foreground">{label}</p>
      <div className="break-words text-[15px] leading-[22px] text-foreground">{children}</div>
    </div>
  );
}

export function Divider() {
  return <div role="presentation" className="h-px bg-border" />;
}

/** The action's failure (or stale-state notice), as an alert under the controls. */
export function ActionError({ action }: { action: Pick<WorkflowActionState, "error" | "errorKind"> }) {
  if (!action.error) return null;
  return (
    <div role="alert">
      <Note tone={action.errorKind === "error" ? "error" : "warning"}>{action.error}</Note>
    </div>
  );
}

/** A text box with its label (and optional hint), ids wired up. */
export function TextField({
  label,
  value,
  onChange,
  multiline = false,
  required = false,
  hint,
  placeholder,
  invalid,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  multiline?: boolean;
  required?: boolean;
  hint?: string;
  placeholder?: string;
  invalid?: boolean;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>
        {label}
        {required ? null : <span className="font-normal text-muted-foreground"> (optional)</span>}
      </Label>
      {multiline ? (
        <Textarea
          id={id}
          rows={3}
          value={value}
          placeholder={placeholder}
          aria-invalid={invalid || undefined}
          aria-describedby={hint ? hintId : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <Input
          id={id}
          className="h-11 md:h-8"
          value={value}
          placeholder={placeholder}
          aria-invalid={invalid || undefined}
          aria-describedby={hint ? hintId : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
      {hint ? (
        <p id={hintId} className="text-xs leading-4 text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/**
 * A dollar amount typed as text and read as integer cents ("$1,234.50" →
 * 123450). `parseMoney` is the same rule; an unreadable value shows an error.
 */
export function MoneyField({
  label,
  value,
  onChange,
  required = false,
  allowNegative = false,
  hint,
  invalid,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  required?: boolean;
  allowNegative?: boolean;
  hint?: string;
  invalid?: boolean;
}) {
  const id = useId();
  const hintId = `${id}-hint`;
  const parsed = value.trim() ? parseMoney(value, allowNegative) : null;
  const bad = (value.trim() !== "" && parsed === null) || invalid;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>
        {label}
        {required ? null : <span className="font-normal text-muted-foreground"> (optional)</span>}
      </Label>
      <div className="relative">
        <span className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-muted-foreground" aria-hidden>
          $
        </span>
        <Input
          id={id}
          inputMode="decimal"
          className="h-11 pl-6 md:h-8"
          value={value}
          aria-invalid={bad || undefined}
          aria-describedby={hint || bad ? hintId : undefined}
          onChange={(e) => onChange(e.target.value)}
        />
      </div>
      {bad ? (
        <p id={hintId} className="text-xs leading-4 text-destructive">
          Enter an amount like 120 or 120.50.
        </p>
      ) : hint ? (
        <p id={hintId} className="text-xs leading-4 text-muted-foreground">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

/** Cents from what was typed (a leading "$" is fine); null when it is not an amount. */
export function parseMoney(text: string, allowNegative = false): number | null {
  return parseMoneyToCents(text.replace(/^\s*\$\s*/, ""), { allowNegative });
}
