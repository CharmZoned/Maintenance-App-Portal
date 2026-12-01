/**
 * Admin pricing and offer composer (plan §7 "Pricing / offer composer",
 * §11): pick the worker, enter the cost lines, choose the markup, see the
 * live price, write the two scopes, and send the offer (`mr_create_offer`).
 *
 * Used for the first offer (`price_and_offer`) and for every re-offer: after
 * a decline, a rejected counter, a landlord rejection or reconsideration.
 */
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { ActionError, FieldNote, SelectField, TextAreaField, TextField, TOUCH_BUTTON } from "./admin-ui";
import { fieldError, useAdminAction, type AdminPanelContext } from "./admin-action";
import { ComposerShell } from "./composer-shell";
import { PricingEditor } from "./pricing-editor";
import {
  emptyDraft,
  hasErrors,
  markupArgsFor,
  parseDraft,
  previewDraft,
  ruleOf,
  scopeMentionsMoney,
  staffName,
  workerChoices,
  type PricingDraft,
} from "./pricing-draft";

export const SCOPE_MONEY_WARNING =
  "Leave prices and numbers out: this text is shown to the other side, which must not see amounts.";

export interface OfferComposerInitial {
  draft?: PricingDraft;
  staffId?: number | null;
  scopeWorker?: string;
  scopeLandlord?: string;
}

/** `datetime-local` text → ISO, or an error. Blank = server default (TTL by priority). */
export function expiryFromInput(text: string, now: Date = new Date()): { iso: string | null } | { error: string } {
  if (!text.trim()) return { iso: null };
  const date = new Date(text);
  if (Number.isNaN(date.getTime())) return { error: "Enter a valid date and time." };
  if (date.getTime() <= now.getTime()) return { error: "Pick a time in the future." };
  return { iso: date.toISOString() };
}

export function OfferComposer({
  ctx,
  open,
  onClose,
  title = "Price and offer",
  description,
  initial,
  scope = "create-offer",
  successMessage = "Offer sent.",
}: {
  ctx: AdminPanelContext;
  open: boolean;
  onClose: () => void;
  title?: string;
  description?: string;
  initial?: OfferComposerInitial;
  /** Idempotency scope (one per intent kind). */
  scope?: string;
  successMessage?: string;
}) {
  const { view, order, staff } = ctx;
  const rule = ruleOf(view);
  const [draft, setDraft] = useState<PricingDraft>(() => initial?.draft ?? emptyDraft());
  const [staffId, setStaffId] = useState<string>(() => (initial?.staffId ? String(initial.staffId) : ""));
  const [scopeWorker, setScopeWorker] = useState(initial?.scopeWorker ?? "");
  const [scopeLandlord, setScopeLandlord] = useState(initial?.scopeLandlord ?? "");
  const [expires, setExpires] = useState("");
  const [note, setNote] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const action = useAdminAction(ctx, scope);

  const choices = useMemo(() => workerChoices(staff, order.category), [staff, order.category]);
  const picked = staff.find((s) => String(s.id) === staffId) ?? null;
  const parsed = useMemo(() => parseDraft(draft, rule.bps), [draft, rule.bps]);
  const preview = useMemo(() => previewDraft(parsed, rule.band), [parsed, rule.band]);
  const expiry = expiryFromInput(expires);

  const staffError = fieldError(action.failure, "staffId") ?? (submitted && !staffId ? "Choose a worker." : undefined);
  const expiryError = fieldError(action.failure, "expiresAt", "expires_at") ?? (submitted && "error" in expiry ? expiry.error : undefined);
  const serverErrors = {
    lines: fieldError(action.failure, "lines"),
    markup: fieldError(action.failure, "markupBps", "markupFlatCents", "markup", "markup_bps", "markup_flat_cents"),
    override: fieldError(action.failure, "landlordOverrideCents", "landlord_override_cents"),
  };
  const fieldMapped = Boolean(
    staffError || expiryError || serverErrors.lines || serverErrors.markup || serverErrors.override ||
      fieldError(action.failure, "scopeWorker", "scopeLandlord", "scope_worker", "scope_landlord", "note"),
  );

  const label = picked ? `Send offer to ${staffName(picked)}` : "Send offer";

  async function submit() {
    setSubmitted(true);
    if (!staffId || hasErrors(parsed.errors) || "error" in expiry || !preview.ok) return;
    const ok = await action.run(
      (guard) =>
        ctx.api.mrCreateOffer({
          ...guard,
          requestId: ctx.requestId,
          staffId: Number(staffId),
          lines: parsed.lines,
          ...markupArgsFor(parsed),
          landlordOverrideCents: parsed.overrideCents,
          note: note.trim() || null,
          scopeWorker: scopeWorker.trim() || null,
          scopeLandlord: scopeLandlord.trim() || null,
          expiresAt: expiry.iso,
        }),
      picked ? `Offer sent to ${staffName(picked)}.` : successMessage,
    );
    if (ok) onClose();
  }

  const footer = (
    <>
      <Button type="button" variant="ghost" size="touch" className={TOUCH_BUTTON} onClick={onClose} disabled={action.busy}>
        Cancel
      </Button>
      <Button
        type="button"
        size="touch"
        className={TOUCH_BUTTON}
        onClick={() => void submit()}
        disabled={action.busy}
        aria-busy={action.busy || undefined}
      >
        {action.busy ? "Sending…" : label}
      </Button>
    </>
  );

  return (
    <ComposerShell open={open} onClose={onClose} title={title} description={description} footer={footer}>
      <SelectField
        id="offer-worker"
        label="Worker"
        value={staffId}
        onChange={setStaffId}
        error={staffError}
        hint={ctx.staffLoading ? "Loading the team…" : order.category ? `Trades matching ${order.category} first.` : undefined}
        required
      >
        <option value="">Choose a worker</option>
        {choices.matching.length > 0 ? (
          <optgroup label={`Matches ${order.category}`}>
            {choices.matching.map((s) => (
              <option key={s.id} value={String(s.id)}>
                {staffName(s)}
              </option>
            ))}
          </optgroup>
        ) : null}
        {choices.others.length > 0 ? (
          <optgroup label={choices.matching.length > 0 ? "Everyone else" : "Team"}>
            {choices.others.map((s) => (
              <option key={s.id} value={String(s.id)}>
                {staffName(s)}
                {s.services?.length ? ` · ${s.services.join(", ")}` : ""}
              </option>
            ))}
          </optgroup>
        ) : null}
      </SelectField>

      <PricingEditor
        idPrefix="offer"
        draft={draft}
        onChange={(next) => {
          setDraft(next);
          if (action.failure && !action.failure.stale) action.clearFailure();
        }}
        ruleBps={rule.bps}
        ruleSource={rule.source}
        band={rule.band}
        errors={parsed.errors}
        showErrors={submitted}
        serverErrors={serverErrors}
        preview={preview}
      />

      <TextAreaField
        id="offer-scope-worker"
        label="Scope shown to worker"
        value={scopeWorker}
        onChange={setScopeWorker}
        warning={scopeMentionsMoney(scopeWorker) ? SCOPE_MONEY_WARNING : undefined}
        error={fieldError(action.failure, "scopeWorker", "scope_worker")}
        hint="What the worker is asked to do."
      />
      <TextAreaField
        id="offer-scope-landlord"
        label="Scope shown to landlord"
        value={scopeLandlord}
        onChange={setScopeLandlord}
        warning={scopeMentionsMoney(scopeLandlord) ? SCOPE_MONEY_WARNING : undefined}
        error={fieldError(action.failure, "scopeLandlord", "scope_landlord")}
        hint="What the landlord approves."
      />
      <TextField
        id="offer-expires"
        label="Offer expires (optional)"
        type="datetime-local"
        value={expires}
        onChange={setExpires}
        error={expiryError}
        hint="Blank: the default window (24 hours, 4 for emergencies)."
      />
      <TextField
        id="offer-note"
        label="Office note (optional)"
        value={note}
        onChange={setNote}
        error={fieldError(action.failure, "note")}
        hint="For the office's records, kept with this price."
      />
      {submitted && !preview.ok ? <FieldNote tone="error">{preview.error}</FieldNote> : null}
      {action.failure && !fieldMapped ? <ActionError failure={action.failure} onReload={() => void ctx.onChanged()} /> : null}
      {action.failure && fieldMapped ? (
        <p role="alert" className="sr-only">
          {action.failure.message}
        </p>
      ) : null}
    </ComposerShell>
  );
}
