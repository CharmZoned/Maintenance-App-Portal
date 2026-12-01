/**
 * Small building blocks shared by the admin v2 sections: the markup flag
 * chip, a section card, labelled fields (44px on phone), a native select and
 * the inline error for a failed action.
 */
import { useId, type ReactNode, type SelectHTMLAttributes } from "react";
import { CircleAlert, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { MARKUP_FLAG_LABEL, MARKUP_FLAG_TONE } from "@/lib/maintenance-workflow";
import type { MarkupFlag } from "@/lib/pricing";
import { cn } from "@/lib/utils";
import type { ActionFailure } from "./admin-action";
import { FLAG_TONE_BADGE } from "./pricing-draft";

/** Markup flag chip, colour-coded by tone (plan §11). `null` (unknown cost) renders nothing. */
export function FlagChip({ flag, className }: { flag: MarkupFlag | null | undefined; className?: string }) {
  if (!flag) return null;
  const tone = MARKUP_FLAG_TONE[flag];
  return (
    <Badge variant={FLAG_TONE_BADGE[tone]} data-tone={tone} data-flag={flag} className={className}>
      {MARKUP_FLAG_LABEL[flag]}
    </Badge>
  );
}

/** A titled card section of the panel. */
export function PanelSection({
  title,
  description,
  children,
  actions,
  className,
  headingLevel = 3,
  labelledBy,
}: {
  title: ReactNode;
  description?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  className?: string;
  headingLevel?: 2 | 3;
  labelledBy?: string;
}) {
  const id = useId();
  const headingId = labelledBy ?? `${id}-title`;
  const Heading = headingLevel === 2 ? "h2" : "h3";
  return (
    <section aria-labelledby={headingId} className={cn("flex flex-col gap-3 rounded-md bg-card p-4 shadow-edge", className)}>
      <div className="flex items-start justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-0.5">
          <Heading id={headingId} className="text-[15px] font-semibold leading-tight">
            {title}
          </Heading>
          {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

const FIELD_CLASS = "h-11 md:h-9";

/** Label + input, with a hint or an error under it (linked with aria-describedby). */
export function TextField({
  id,
  label,
  value,
  onChange,
  hint,
  error,
  warning,
  inputMode,
  type = "text",
  placeholder,
  required,
  disabled,
  prefix,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
  error?: string;
  /** A soft (non-blocking) warning. */
  warning?: ReactNode;
  inputMode?: "decimal" | "text" | "numeric";
  type?: string;
  placeholder?: string;
  required?: boolean;
  disabled?: boolean;
  /** "$" or "%" shown inside the field. */
  prefix?: string;
}) {
  const describedBy = `${id}-desc`;
  const note = error ?? warning ?? hint;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <div className="relative">
        {prefix ? (
          <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">
            {prefix}
          </span>
        ) : null}
        <Input
          id={id}
          type={type}
          inputMode={inputMode}
          value={value}
          placeholder={placeholder}
          aria-required={required || undefined}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={note ? describedBy : undefined}
          className={cn(FIELD_CLASS, prefix && "pl-7", error && "shadow-[inset_0_0_0_1px_var(--destructive)]")}
        />
      </div>
      {note ? <FieldNote id={describedBy} tone={error ? "error" : warning ? "warning" : "muted"}>{note}</FieldNote> : null}
    </div>
  );
}

export function TextAreaField({
  id,
  label,
  value,
  onChange,
  hint,
  error,
  warning,
  required,
  rows = 3,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: ReactNode;
  error?: string;
  warning?: ReactNode;
  required?: boolean;
  rows?: number;
}) {
  const describedBy = `${id}-desc`;
  const note = error ?? warning ?? hint;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        rows={rows}
        value={value}
        aria-required={required || undefined}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? describedBy : undefined}
        className={cn("min-h-[4.5rem]", error && "shadow-[inset_0_0_0_1px_var(--destructive)]")}
      />
      {note ? <FieldNote id={describedBy} tone={error ? "error" : warning ? "warning" : "muted"}>{note}</FieldNote> : null}
    </div>
  );
}

export function FieldNote({
  id,
  tone = "muted",
  children,
}: {
  id?: string;
  tone?: "muted" | "error" | "warning";
  children: ReactNode;
}) {
  return (
    <p
      id={id}
      className={cn(
        "text-xs leading-4",
        tone === "error" ? "text-destructive" : tone === "warning" ? "font-medium text-warning" : "text-muted-foreground",
      )}
    >
      {children}
    </p>
  );
}

/** A native select: one Tab stop, arrow keys, and it works with every screen reader. */
export function SelectField({
  id,
  label,
  value,
  onChange,
  children,
  error,
  hint,
  required,
  ...rest
}: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  children: ReactNode;
  error?: string;
  hint?: ReactNode;
} & Omit<SelectHTMLAttributes<HTMLSelectElement>, "onChange" | "value" | "id" | "children">) {
  const describedBy = `${id}-desc`;
  const note = error ?? hint;
  return (
    <div className="grid gap-1.5">
      <Label htmlFor={id}>{label}</Label>
      <select
        id={id}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? describedBy : undefined}
        aria-required={required || undefined}
        className={cn(
          "w-full rounded-sm bg-card px-3 text-[0.9375rem] text-foreground shadow-edge outline-none focus:shadow-[inset_0_0_0_2px_var(--ring),0_0_0_3px_var(--brand-tint)] disabled:opacity-50",
          FIELD_CLASS,
          error && "shadow-[inset_0_0_0_1px_var(--destructive)]",
        )}
        {...rest}
      >
        {children}
      </select>
      {note ? <FieldNote id={describedBy} tone={error ? "error" : "muted"}>{note}</FieldNote> : null}
    </div>
  );
}

/** Inline error for a failed action; superseded / expired add a Reload button. */
export function ActionError({ failure, onReload }: { failure: ActionFailure | null; onReload?: () => void }) {
  if (!failure) return null;
  return (
    <div role="alert" className="flex items-start gap-2 rounded-sm bg-destructive-tint px-3 py-2 text-sm text-destructive">
      <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span className="min-w-0 flex-1">{failure.message}</span>
      {failure.stale && onReload ? (
        <Button type="button" variant="secondary" size="sm" onClick={onReload} className="shrink-0">
          <RefreshCw aria-hidden />
          Reload
        </Button>
      ) : null}
    </div>
  );
}

/** A label / value pair (read-only information is text, never a disabled input). */
export function ReadOnly({ label, value, className }: { label: string; value: ReactNode; className?: string }) {
  return (
    <div className={cn("flex flex-col gap-0.5", className)}>
      <span className="text-xs text-muted-foreground">{label}</span>
      <span className="text-sm font-medium text-foreground">{value}</span>
    </div>
  );
}

/** Full-width 44px buttons on phone, compact on desktop. */
export const TOUCH_BUTTON = "w-full md:h-8 md:w-auto md:px-3";
