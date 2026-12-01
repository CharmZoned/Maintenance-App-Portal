/**
 * Worker response review (`review_worker_response`): the worker countered,
 * declined or asked a question on the open offer.
 *
 * - Counter: accept it (after a preview of the recalculated landlord price
 *   and profit), counter back, or reject it (`mr_admin_respond`).
 * - Decline: re-offer, to the same or another worker (`mr_create_offer`).
 * - Question: answer with a counter that re-opens the offer, or re-offer.
 * - Any: re-offer to another worker.
 */
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { ChoiceGroup } from "@/components/patterns";
import { formatBps, pricingPreviewFromForm, type MarkupMode, type WorkflowAdminOffer, type WorkflowPriceVersion } from "@/lib/maintenance-workflow";
import { parseMoneyToCents } from "@/lib/money";
import { fieldError, useAdminAction, type AdminPanelContext } from "./admin-action";
import { ActionError, PanelSection, ReadOnly, TextAreaField, TextField, TOUCH_BUTTON } from "./admin-ui";
import { ConfirmActionDialog } from "./confirm-action-dialog";
import { OfferComposer } from "./offer-composer";
import { PricingPreview } from "./pricing-editor";
import { centsToInput, draftFromVersion, markupArgsFor, money, parsePercentToBps, ruleOf, staffName, type MarkupModeKey } from "./pricing-draft";
import { displayFromVersion, lastEvent, latestOffer, versionById } from "./version-figures";

/** The markup an offered version used, for previews that keep it. */
export function markupModeOfVersion(version: WorkflowPriceVersion | null, ruleBps: number): MarkupMode {
  if (!version) return { mode: "rule", bps: ruleBps };
  if (version.markup_source === "custom_flat" && version.markup_cents != null && !version.is_override) {
    return { mode: "flat", cents: version.markup_cents };
  }
  if (version.markup_bps != null) return { mode: "percent", bps: version.markup_bps };
  return { mode: "rule", bps: ruleBps };
}

/** Lines for a new worker comp: labor/trip replaced by one labor line; materials and the rest kept. */
export function linesWithComp(version: WorkflowPriceVersion | null, compCents: number) {
  const rest = (version?.lines ?? [])
    .filter((l) => l.kind !== "labor" && l.kind !== "trip")
    .map((l) => ({ kind: l.kind, description: l.description ?? null, amount_cents: l.amount_cents }));
  if (version && version.lines.length === 0 && version.materials_cents > 0) {
    rest.push({ kind: "materials", description: null, amount_cents: version.materials_cents });
  }
  return [{ kind: "labor" as const, description: null, amount_cents: compCents }, ...rest];
}

export function WorkerResponseReview({ ctx }: { ctx: AdminPanelContext }) {
  const { view } = ctx;
  const offer = latestOffer(view, ["countered", "declined", "info_requested"]);
  const worker = offer?.staff_id != null ? ctx.staff.find((s) => s.id === offer.staff_id) ?? null : null;
  const workerLabel = staffName(worker) || "The worker";
  const offered = versionById(view, offer?.price_version_id);
  const [mode, setMode] = useState<"none" | "accept" | "counter" | "reoffer">("none");
  const [rejectOpen, setRejectOpen] = useState(false);

  if (!offer) {
    return (
      <PanelSection title="Worker response">
        <p className="text-sm text-muted-foreground">No worker response to review.</p>
      </PanelSection>
    );
  }

  const counter = lastEvent(offer, "worker_counter");
  const decline = lastEvent(offer, "decline");
  const question = lastEvent(offer, "info_request");

  return (
    <PanelSection
      title={
        offer.status === "countered"
          ? `${workerLabel} countered`
          : offer.status === "declined"
            ? `${workerLabel} declined`
            : `${workerLabel} asked a question`
      }
      description={`Offered ${money(offer.worker_amount_cents)}.`}
    >
      {offer.status === "countered" ? (
        <div className="grid grid-cols-2 gap-3">
          <ReadOnly label="Counter" value={money(counter?.worker_amount_cents ?? null)} />
          <ReadOnly label="Reason" value={counter?.reason?.trim() || offer.response_reason?.trim() || "—"} />
        </div>
      ) : offer.status === "declined" ? (
        <ReadOnly label="Reason" value={decline?.reason?.trim() || offer.response_reason?.trim() || "No reason given"} />
      ) : (
        <ReadOnly label="Question" value={question?.reason?.trim() || offer.response_reason?.trim() || "—"} />
      )}

      <div className="flex flex-col gap-2 md:flex-row md:flex-wrap">
        {offer.status === "countered" ? (
          <>
            <Button size="touch" className={TOUCH_BUTTON} onClick={() => setMode("accept")} aria-expanded={mode === "accept"}>
              Accept counter
            </Button>
            <Button
              variant="secondary"
              size="touch"
              className={TOUCH_BUTTON}
              onClick={() => setMode("counter")}
              aria-expanded={mode === "counter"}
            >
              Counter back
            </Button>
            <Button variant="destructive" size="touch" className={TOUCH_BUTTON} onClick={() => setRejectOpen(true)}>
              Reject counter
            </Button>
          </>
        ) : null}
        {offer.status === "info_requested" ? (
          <Button size="touch" className={TOUCH_BUTTON} onClick={() => setMode("counter")} aria-expanded={mode === "counter"}>
            Answer and re-open
          </Button>
        ) : null}
        <Button
          variant={offer.status === "declined" ? "default" : "secondary"}
          size="touch"
          className={TOUCH_BUTTON}
          onClick={() => setMode("reoffer")}
        >
          {offer.status === "declined" ? "Re-offer" : "Re-offer to another worker"}
        </Button>
      </div>

      {mode === "accept" && counter?.worker_amount_cents != null ? (
        <AcceptCounter ctx={ctx} offer={offer} counterCents={counter.worker_amount_cents} offered={offered} onCancel={() => setMode("none")} />
      ) : null}
      {mode === "counter" ? (
        <CounterBack
          ctx={ctx}
          offer={offer}
          offered={offered}
          answering={offer.status === "info_requested"}
          onCancel={() => setMode("none")}
        />
      ) : null}
      <OfferComposer
        ctx={ctx}
        open={mode === "reoffer"}
        onClose={() => setMode("none")}
        title="Re-offer"
        description="Creates a new price version and offer. The current offer is replaced."
        scope="reoffer"
        initial={{
          draft: draftFromVersion(offered),
          scopeWorker: offered?.scope_text_worker ?? "",
          scopeLandlord: offered?.scope_text_landlord ?? "",
        }}
      />
      <RejectCounter ctx={ctx} offer={offer} open={rejectOpen} onOpenChange={setRejectOpen} workerLabel={workerLabel} />
    </PanelSection>
  );
}

function AcceptCounter({
  ctx,
  offer,
  counterCents,
  offered,
  onCancel,
}: {
  ctx: AdminPanelContext;
  offer: WorkflowAdminOffer;
  counterCents: number;
  offered: WorkflowPriceVersion | null;
  onCancel: () => void;
}) {
  const rule = ruleOf(ctx.view);
  const action = useAdminAction(ctx, `accept-counter:${offer.id}`);
  // The server's counter version when it is there; else the same markup on the countered comp.
  const counterVersion = ctx.view.versions.find((v) => v.kind === "worker_counter" && v.status === "proposed") ?? null;
  const preview = useMemo(() => {
    const stored = counterVersion ? displayFromVersion(counterVersion) : null;
    if (stored) return stored;
    return pricingPreviewFromForm(linesWithComp(offered, counterCents), markupModeOfVersion(offered, rule.bps), null, rule.band);
  }, [counterVersion, offered, counterCents, rule.bps, rule.band]);
  return (
    <div className="flex flex-col gap-3 rounded-sm border border-border p-3">
      <PricingPreview preview={preview} idPrefix="accept-counter" title="If you accept" />
      <p className="text-sm text-muted-foreground">The landlord is then asked to approve this price.</p>
      <ActionError failure={action.failure} onReload={() => void ctx.onChanged()} />
      <div className="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
        <Button variant="ghost" size="touch" className={TOUCH_BUTTON} onClick={onCancel} disabled={action.busy}>
          Cancel
        </Button>
        <Button
          size="touch"
          className={TOUCH_BUTTON}
          disabled={action.busy}
          onClick={() =>
            void action.run(
              (guard) => ctx.api.mrAdminRespond({ ...guard, offerId: offer.id, action: "accept_counter" }),
              "Counter accepted. The landlord has been asked to approve.",
            )
          }
        >
          {action.busy ? "Accepting…" : `Accept ${money(counterCents)}`}
        </Button>
      </div>
    </div>
  );
}

function CounterBack({
  ctx,
  offer,
  offered,
  answering,
  onCancel,
}: {
  ctx: AdminPanelContext;
  offer: WorkflowAdminOffer;
  offered: WorkflowPriceVersion | null;
  answering: boolean;
  onCancel: () => void;
}) {
  const rule = ruleOf(ctx.view);
  const action = useAdminAction(ctx, `admin-counter:${offer.id}`);
  const [comp, setComp] = useState(() => centsToInput(offer.worker_amount_cents));
  const [markupMode, setMarkupMode] = useState<MarkupModeKey>("rule");
  const [percent, setPercent] = useState("");
  const [flat, setFlat] = useState("");
  const [override, setOverride] = useState("");
  const [reason, setReason] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const compCents = parseMoneyToCents(comp);
  const bps = markupMode === "percent" ? parsePercentToBps(percent) : null;
  const flatCents = markupMode === "flat" ? parseMoneyToCents(flat) : null;
  const overrideCents = override.trim() ? parseMoneyToCents(override) : null;
  const errors = {
    comp: compCents === null ? "Enter what the worker gets, e.g. 220." : undefined,
    markup:
      markupMode === "percent" && bps === null
        ? "Enter a markup between 0 and 100%."
        : markupMode === "flat" && flatCents === null
          ? "Enter a flat markup in dollars."
          : undefined,
    override: override.trim() && overrideCents === null ? "Enter the landlord price in dollars." : undefined,
    reason: answering && !reason.trim() ? "Write the answer to the worker's question." : undefined,
  };
  const invalid = Object.values(errors).some(Boolean);
  const markup: MarkupMode =
    markupMode === "percent" && bps !== null
      ? { mode: "percent", bps }
      : markupMode === "flat" && flatCents !== null
        ? { mode: "flat", cents: flatCents }
        : { mode: "rule", bps: rule.bps };
  const preview = useMemo(
    () =>
      compCents === null
        ? ({ ok: false, error: "Enter the worker's amount to see the price." } as const)
        : pricingPreviewFromForm(linesWithComp(offered, compCents), markup, overrideCents, rule.band),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [compCents, offered, markupMode, bps, flatCents, overrideCents, rule.band, rule.bps],
  );

  async function submit() {
    setSubmitted(true);
    if (invalid || compCents === null) return;
    const args = markupArgsFor({ lines: [], markup, overrideCents, errors: {} });
    const ok = await action.run(
      (guard) =>
        ctx.api.mrAdminRespond({
          ...guard,
          offerId: offer.id,
          action: "counter",
          compCents,
          ...args,
          overrideCents,
          reason: reason.trim() || null,
        }),
      answering ? "Answer sent and the offer re-opened." : "Counter sent to the worker.",
    );
    if (ok) onCancel();
  }

  const show = (msg?: string) => (submitted ? msg : undefined);
  return (
    <form
      className="flex flex-col gap-3 rounded-sm border border-border p-3"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
      aria-label={answering ? "Answer and re-open" : "Counter back"}
    >
      <TextField
        id="counter-comp"
        label="Worker gets"
        inputMode="decimal"
        prefix="$"
        value={comp}
        onChange={setComp}
        error={fieldError(action.failure, "compCents", "comp_cents") ?? show(errors.comp)}
      />
      <ChoiceGroup<MarkupModeKey>
        label="Markup"
        name="counter-markup"
        value={markupMode}
        onChange={setMarkupMode}
        options={[
          { value: "rule", label: `Rule (${formatBps(rule.bps)})` },
          { value: "percent", label: "Custom %" },
          { value: "flat", label: "Flat $" },
        ]}
        className="[&>div]:grid [&>div]:grid-cols-3"
      />
      {markupMode === "percent" ? (
        <TextField id="counter-percent" label="Markup percent" prefix="%" inputMode="decimal" value={percent} onChange={setPercent} error={show(errors.markup)} />
      ) : null}
      {markupMode === "flat" ? (
        <TextField id="counter-flat" label="Flat markup" prefix="$" inputMode="decimal" value={flat} onChange={setFlat} error={show(errors.markup)} />
      ) : null}
      <TextField
        id="counter-override"
        label="Landlord price override (optional)"
        prefix="$"
        inputMode="decimal"
        value={override}
        onChange={setOverride}
        error={fieldError(action.failure, "overrideCents", "override_cents") ?? show(errors.override)}
      />
      <TextAreaField
        id="counter-reason"
        label={answering ? "Answer to the worker" : "Reason (optional)"}
        value={reason}
        onChange={setReason}
        error={fieldError(action.failure, "reason") ?? show(errors.reason)}
        hint="The worker sees this."
      />
      <PricingPreview preview={preview} idPrefix="counter" />
      <ActionError failure={fieldError(action.failure, "compCents", "comp_cents", "overrideCents", "override_cents", "reason") ? null : action.failure} onReload={() => void ctx.onChanged()} />
      <div className="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
        <Button type="button" variant="ghost" size="touch" className={TOUCH_BUTTON} onClick={onCancel} disabled={action.busy}>
          Cancel
        </Button>
        <Button type="submit" size="touch" className={TOUCH_BUTTON} disabled={action.busy}>
          {action.busy ? "Sending…" : answering ? "Send answer" : "Send counter"}
        </Button>
      </div>
    </form>
  );
}

function RejectCounter({
  ctx,
  offer,
  open,
  onOpenChange,
  workerLabel,
}: {
  ctx: AdminPanelContext;
  offer: WorkflowAdminOffer;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workerLabel: string;
}) {
  const action = useAdminAction(ctx, `reject-counter:${offer.id}`);
  const [reason, setReason] = useState("");
  return (
    <ConfirmActionDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Reject the counter?"
      description="The worker's counter is turned down."
      consequences={[
        `${workerLabel}'s offer is closed as declined.`,
        "You can then re-offer the job, to them or another worker.",
      ]}
      primaryLabel="Reject counter"
      busy={action.busy}
      failure={action.failure}
      onReload={() => void ctx.onChanged()}
      onConfirm={async () => {
        const ok = await action.run(
          (guard) =>
            ctx.api.mrAdminRespond({ ...guard, offerId: offer.id, action: "reject_counter", reason: reason.trim() || null }),
          "Counter rejected.",
        );
        if (ok) onOpenChange(false);
      }}
    >
      <TextAreaField id="reject-counter-reason" label="Reason (optional)" value={reason} onChange={setReason} hint="The worker sees this." />
    </ConfirmActionDialog>
  );
}
