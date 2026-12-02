/**
 * The pricing editor shared by the offer composer, the counter composer and
 * the change-order review: cost lines, markup mode (rule / custom % / flat $),
 * an optional landlord-price override, and the live preview.
 *
 * Markup policy (plan §11, decision #3): the rule's default is 15% and the
 * normal band 10–20%. Admins may set any percentage or flat amount, with no
 * approval gate; the preview only colour-codes the result.
 */
import { useId } from "react";
import { Plus, Trash2 } from "lucide-react";
import { ChoiceGroup } from "@/components/patterns";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { formatBps, type PricingDisplay, type PricingDisplayError } from "@/lib/maintenance-workflow";
import { cn } from "@/lib/utils";
import { FieldNote, FlagChip, TextField } from "./admin-ui";
import {
  blankLine,
  EDITABLE_LINE_KINDS,
  LINE_KIND_LABEL,
  type EditableLineKind,
  type MarkupModeKey,
  type PricingDraft,
} from "./pricing-draft";

export interface PricingEditorProps {
  idPrefix: string;
  draft: PricingDraft;
  onChange: (draft: PricingDraft) => void;
  /** The resolved rule's rate, for the "Rule (15%)" option. */
  ruleBps: number;
  /** Rule source caption ("default", "rule:4"). */
  ruleSource?: string;
  band: { minBps: number; maxBps: number };
  /** Client-side field errors (`lines[i]`, `markup`, `override`, `lines`). */
  errors: Record<string, string>;
  /** Only show field errors after the first submit attempt. */
  showErrors: boolean;
  /** A server error for one field (mapped from `WorkflowError.field`). */
  serverErrors?: Partial<Record<"lines" | "markup" | "override", string>>;
  preview: PricingDisplay | PricingDisplayError;
  /** Hide the override field (e.g. emergency, where the server prices by rule). */
  allowOverride?: boolean;
  /** Restrict the editable kinds (counter: labor only). */
  kinds?: readonly EditableLineKind[];
}

export function PricingEditor({
  idPrefix,
  draft,
  onChange,
  ruleBps,
  ruleSource,
  band,
  errors,
  showErrors,
  serverErrors = {},
  preview,
  allowOverride = true,
  kinds = EDITABLE_LINE_KINDS,
}: PricingEditorProps) {
  const set = (patch: Partial<PricingDraft>) => onChange({ ...draft, ...patch });
  const linesError = serverErrors.lines ?? (showErrors ? errors.lines : undefined);
  const markupError = serverErrors.markup ?? (showErrors ? errors.markup : undefined);
  const overrideError = serverErrors.override ?? (showErrors ? errors.override : undefined);
  const ruleLabel = `Rule (${formatBps(ruleBps)})`;
  return (
    <div className="flex flex-col gap-4">
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-sm font-medium">Cost lines</legend>
        <ul className="flex flex-col gap-3">
          {draft.lines.map((line, i) => {
            const err = showErrors ? errors[`lines[${i}]`] : undefined;
            const base = `${idPrefix}-line-${i}`;
            return (
              <li key={line.key} className="grid grid-cols-[minmax(0,1fr)_auto] gap-2 rounded-sm bg-muted/40 p-2">
                <div className="grid gap-2 sm:grid-cols-2">
                  <div className="grid gap-1">
                    <label htmlFor={`${base}-kind`} className="text-xs text-muted-foreground">
                      Line {i + 1} type
                    </label>
                    <select
                      id={`${base}-kind`}
                      value={line.kind}
                      onChange={(e) => {
                        const lines = [...draft.lines];
                        lines[i] = { ...line, kind: e.target.value as EditableLineKind };
                        set({ lines });
                      }}
                      className="h-11 w-full rounded-sm bg-card px-2 text-sm shadow-edge outline-none focus:shadow-[inset_0_0_0_2px_var(--ring)] md:h-9"
                    >
                      {kinds.map((k) => (
                        <option key={k} value={k}>
                          {LINE_KIND_LABEL[k]}
                        </option>
                      ))}
                    </select>
                  </div>
                  <div className="grid gap-1">
                    <label htmlFor={`${base}-amount`} className="text-xs text-muted-foreground">
                      Line {i + 1} amount
                    </label>
                    <div className="relative">
                      <span aria-hidden className="pointer-events-none absolute inset-y-0 left-3 flex items-center text-sm text-muted-foreground">
                        $
                      </span>
                      <Input
                        id={`${base}-amount`}
                        inputMode="decimal"
                        placeholder="0.00"
                        value={line.amount}
                        onChange={(e) => {
                          const lines = [...draft.lines];
                          lines[i] = { ...line, amount: e.target.value };
                          set({ lines });
                        }}
                        aria-invalid={err ? true : undefined}
                        aria-describedby={err ? `${base}-err` : undefined}
                        className={cn("h-11 pl-7 md:h-9", err && "shadow-[inset_0_0_0_1px_var(--destructive)]")}
                      />
                    </div>
                  </div>
                  <div className="grid gap-1 sm:col-span-2">
                    <label htmlFor={`${base}-desc`} className="text-xs text-muted-foreground">
                      Line {i + 1} note (optional)
                    </label>
                    <Input
                      id={`${base}-desc`}
                      value={line.description}
                      onChange={(e) => {
                        const lines = [...draft.lines];
                        lines[i] = { ...line, description: e.target.value };
                        set({ lines });
                      }}
                      className="h-11 md:h-9"
                    />
                  </div>
                  {err ? (
                    <FieldNote id={`${base}-err`} tone="error">
                      {err}
                    </FieldNote>
                  ) : null}
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="touch-icon"
                  aria-label={`Remove line ${i + 1}`}
                  disabled={draft.lines.length <= 1}
                  onClick={() => set({ lines: draft.lines.filter((_, j) => j !== i) })}
                >
                  <Trash2 aria-hidden />
                </Button>
              </li>
            );
          })}
        </ul>
        <Button
          type="button"
          variant="secondary"
          size="touch"
          className="self-start md:h-8"
          onClick={() => set({ lines: [...draft.lines, blankLine(kinds.includes("materials") ? "materials" : kinds[0])] })}
        >
          <Plus aria-hidden />
          Add line
        </Button>
        {linesError ? <FieldNote tone="error">{linesError}</FieldNote> : null}
      </fieldset>

      <ChoiceGroup<MarkupModeKey>
        label="Markup"
        name={`${idPrefix}-markup`}
        value={draft.markupMode}
        onChange={(markupMode) => set({ markupMode })}
        options={[
          {
            value: "rule",
            label: ruleLabel,
            description: ruleSource && ruleSource !== "default" ? `From ${ruleSource}` : "Default rule",
          },
          { value: "percent", label: "Custom %" },
          { value: "flat", label: "Flat $" },
        ]}
        className="[&>div]:grid [&>div]:grid-cols-3"
        hint={`Normal range ${formatBps(band.minBps)}–${formatBps(band.maxBps)}. Any markup is allowed.`}
      />
      {draft.markupMode === "percent" ? (
        <TextField
          id={`${idPrefix}-percent`}
          label="Markup percent"
          inputMode="decimal"
          value={draft.percent}
          onChange={(percent) => set({ percent })}
          placeholder="20"
          prefix="%"
          error={markupError}
        />
      ) : null}
      {draft.markupMode === "flat" ? (
        <TextField
          id={`${idPrefix}-flat`}
          label="Flat markup"
          inputMode="decimal"
          value={draft.flat}
          onChange={(flat) => set({ flat })}
          placeholder="40.00"
          prefix="$"
          error={markupError}
        />
      ) : null}
      {draft.markupMode === "rule" && markupError ? <FieldNote tone="error">{markupError}</FieldNote> : null}

      {allowOverride ? (
        <TextField
          id={`${idPrefix}-override`}
          label="Landlord price override (optional)"
          inputMode="decimal"
          value={draft.override}
          onChange={(override) => set({ override })}
          placeholder="Leave blank to use the markup"
          prefix="$"
          error={overrideError}
          hint="Sets the landlord price directly; the markup shown is what it implies."
        />
      ) : null}

      <PricingPreview preview={preview} idPrefix={idPrefix} />
    </div>
  );
}

/**
 * The live totals: worker gets $X · landlord price $Y · gross profit $Z, then
 * "Markup 20%" and "Margin 16.67%" as separate labels, and the flag chip.
 * Announced politely as they change.
 */
export function PricingPreview({
  preview,
  idPrefix,
  title = "Live preview",
}: {
  preview: PricingDisplay | PricingDisplayError;
  idPrefix: string;
  title?: string;
}) {
  const id = useId();
  return (
    <div
      className="flex flex-col gap-2 rounded-sm bg-muted/60 p-3"
      data-testid={`${idPrefix}-preview`}
      aria-labelledby={`${id}-t`}
      role="group"
    >
      <div className="flex items-center justify-between gap-2">
        <span id={`${id}-t`} className="text-xs font-medium text-muted-foreground">
          {title}
        </span>
        {preview.ok ? <FlagChip flag={preview.flag.code} /> : null}
      </div>
      <div aria-live="polite" aria-atomic="true" className="flex flex-col gap-1.5">
        {preview.ok ? (
          <>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
              <dt className="text-muted-foreground">Worker gets</dt>
              <dd className="text-right font-medium tabular-nums" data-figure="worker">
                {preview.workerComp}
              </dd>
              <dt className="text-muted-foreground">Landlord price</dt>
              <dd className="text-right font-semibold tabular-nums" data-figure="price">
                {preview.price}
                {preview.isOverride ? <span className="ml-1 text-xs font-normal text-muted-foreground">(override)</span> : null}
              </dd>
              <dt className="text-muted-foreground">Gross profit</dt>
              <dd
                className={cn("text-right font-medium tabular-nums", preview.profitCents < 0 && "text-destructive")}
                data-figure="profit"
              >
                {preview.profit}
              </dd>
            </dl>
            <p className="text-xs text-muted-foreground" data-figure="rates">
              <span>Markup {preview.effectiveMarkup}</span>
              <span aria-hidden> · </span>
              <span>Margin {preview.margin}</span>
            </p>
            {preview.flag.code === "below_cost" ? (
              <FieldNote tone="error">The landlord price is below cost: this job loses money.</FieldNote>
            ) : null}
          </>
        ) : (
          <p className="text-sm text-muted-foreground">{preview.error}</p>
        )}
      </div>
    </div>
  );
}
