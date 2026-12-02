/**
 * Landlord response review (`review_landlord_response`): the landlord
 * rejected the price, asked a question or asked for reconsideration (target
 * amount + note).
 *
 * - Absorb (`mr_admin_reprice`, contract amendment 2): when the worker has
 *   accepted the price, re-price the landlord side only — same worker comp, a
 *   lower markup or a landlord-price override (default: the landlord's
 *   target) — and send it to the owner again. No new offer to the worker.
 *   Also re-sends an expired approval, or one addressed to a former owner.
 * - New offer: a new offer version (`mr_create_offer`) the worker must accept
 *   again, or countering the worker with a lower comp.
 * - Withdraw the offer (`mr_withdraw_offer`).
 *
 * Also exports `VerbalApproval`: record a landlord's phone / verbal approval
 * of a pending approval (`mr_record_verbal_approval`, note required).
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { WorkflowAdminApproval } from "@/lib/maintenance-workflow";
import { toCents } from "@/lib/money";
import { useAdminAction, fieldError, type AdminPanelContext } from "./admin-action";
import { PanelSection, ReadOnly, TextAreaField, TextField, TOUCH_BUTTON } from "./admin-ui";
import { ConfirmActionDialog } from "./confirm-action-dialog";
import { OfferComposer } from "./offer-composer";
import { centsToInput, draftFromVersion, money, parsePercentToBps, type PricingDraft } from "./pricing-draft";
import { latestApproval, latestOffer, versionById } from "./version-figures";

const RESPONSE_TITLE: Partial<Record<WorkflowAdminApproval["status"], string>> = {
  rejected: "The landlord rejected the price",
  info_requested: "The landlord asked a question",
  reconsideration_requested: "The landlord asked for a different price",
  expired: "The landlord approval request expired",
};

function isExpiredPending(approval: WorkflowAdminApproval): boolean {
  return approval.status === "pending" && approval.expires_at != null && Date.parse(approval.expires_at) <= Date.now();
}

export function LandlordResponseReview({ ctx }: { ctx: AdminPanelContext }) {
  const { view } = ctx;
  const approval =
    latestApproval(view, ["rejected", "info_requested", "reconsideration_requested", "expired"] as const) ??
    view.approvals.find(isExpiredPending) ??
    null;
  const version = versionById(view, approval?.price_version_id) ?? versionById(view, view.current_version_id);
  const offer = latestOffer(view, ["accepted"]) ?? latestOffer(view);
  const [mode, setMode] = useState<"none" | "absorb" | "counter">("none");
  const [repriceOpen, setRepriceOpen] = useState(false);
  const [withdrawOpen, setWithdrawOpen] = useState(false);

  if (!approval) {
    return (
      <PanelSection title="Landlord response">
        <p className="text-sm text-muted-foreground">No landlord response to review.</p>
      </PanelSection>
    );
  }

  const target = approval.reconsider_target_cents ?? null;
  const absorbDraft: PricingDraft = { ...draftFromVersion(version), override: target != null ? centsToInput(target) : "" };
  const scopes = { scopeWorker: version?.scope_text_worker ?? "", scopeLandlord: version?.scope_text_landlord ?? "" };

  const title = RESPONSE_TITLE[isExpiredPending(approval) ? "expired" : approval.status] ?? "Landlord response";
  // The worker accepted the price this approval is about: the office can absorb the
  // difference on the landlord side without asking the worker again.
  const canAbsorb =
    view.work_stage === "reviewing" &&
    approval.price_version_id === view.current_version_id &&
    view.offers.some((o) => o.status === "accepted" && o.price_version_id === approval.price_version_id);

  return (
    <PanelSection title={title} description={`Asked to approve ${money(approval.landlord_price_cents)}.`}>
      <div className="grid grid-cols-2 gap-3">
        {target != null ? <ReadOnly label="Target price" value={money(target)} /> : null}
        <ReadOnly
          label={approval.status === "info_requested" ? "Question" : "Note"}
          value={approval.response_note?.trim() || "No note"}
          className={target != null ? undefined : "col-span-2"}
        />
      </div>
      {approval.status === "info_requested" ? (
        <p className="text-sm text-muted-foreground">Reply in the landlord's office thread, then re-price or re-send.</p>
      ) : null}
      <div className="flex flex-col gap-2 md:flex-row md:flex-wrap">
        {canAbsorb ? (
          <Button size="touch" className={TOUCH_BUTTON} onClick={() => setRepriceOpen(true)} data-testid="absorb-reprice">
            {target != null ? "Absorb: lower the markup" : "Absorb: re-send to the landlord"}
          </Button>
        ) : null}
        <Button
          variant={canAbsorb ? "secondary" : "default"}
          size="touch"
          className={TOUCH_BUTTON}
          onClick={() => setMode("absorb")}
        >
          {canAbsorb ? "New offer" : target != null ? "Absorb: lower the markup" : "Re-price"}
        </Button>
        <Button variant="secondary" size="touch" className={TOUCH_BUTTON} onClick={() => setMode("counter")}>
          Counter the worker
        </Button>
        <Button variant="destructive" size="touch" className={TOUCH_BUTTON} onClick={() => setWithdrawOpen(true)}>
          Withdraw offer
        </Button>
      </div>
      <OfferComposer
        ctx={ctx}
        open={mode === "absorb"}
        onClose={() => setMode("none")}
        title={target != null ? "Absorb the difference" : "Re-price"}
        description={
          target != null
            ? "Same worker comp; the landlord price is set to the target, so the markup drops. Adjust before sending."
            : "A new price version for the landlord to approve."
        }
        scope="reprice-absorb"
        initial={{ draft: absorbDraft, staffId: offer?.staff_id ?? null, ...scopes }}
      />
      <OfferComposer
        ctx={ctx}
        open={mode === "counter"}
        onClose={() => setMode("none")}
        title="Counter the worker"
        description="Offer the worker a lower amount; the landlord approves the new price after the worker accepts."
        scope="reprice-counter"
        initial={{ draft: draftFromVersion(version), staffId: offer?.staff_id ?? null, ...scopes }}
      />
      <WithdrawOfferDialog ctx={ctx} open={withdrawOpen} onOpenChange={setWithdrawOpen} />
      {canAbsorb ? (
        <AbsorbRepriceDialog
          ctx={ctx}
          open={repriceOpen}
          onOpenChange={setRepriceOpen}
          targetCents={target}
          currentCents={approval.landlord_price_cents}
          workerCents={version?.worker_comp_cents ?? null}
        />
      ) : null}
    </PanelSection>
  );
}

/**
 * "Absorb": re-price the landlord side only (`mr_admin_reprice`). Same worker
 * comp; either a landlord price (default: the landlord's target) or a new
 * markup percentage; blank both to re-send the same price.
 */
export function AbsorbRepriceDialog({
  ctx,
  open,
  onOpenChange,
  targetCents,
  currentCents,
  workerCents,
}: {
  ctx: AdminPanelContext;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  targetCents: number | null;
  currentCents: number;
  workerCents: number | null;
}) {
  const action = useAdminAction(ctx, "admin-reprice");
  const [price, setPrice] = useState(targetCents != null ? centsToInput(targetCents) : "");
  const [markup, setMarkup] = useState("");
  const [reason, setReason] = useState("");
  const [submitted, setSubmitted] = useState(false);

  const priceCents = price.trim() ? toCents(price) : null;
  const markupBps = markup.trim() ? parsePercentToBps(markup) : null;
  const priceError =
    fieldError(action.failure, "overrideCents") ??
    (submitted && price.trim() && (priceCents == null || priceCents < 0) ? "Enter an amount like 220 or 219.50." : undefined);
  const markupError =
    fieldError(action.failure, "markupBps") ??
    (submitted && markup.trim() && markupBps == null ? "Enter a percentage between 0 and 100." : undefined) ??
    (submitted && price.trim() && markup.trim() ? "Set a landlord price or a markup, not both." : undefined);

  return (
    <ConfirmActionDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setSubmitted(false);
      }}
      title="Absorb the difference"
      description={`The landlord was asked to approve ${money(currentCents)}.`}
      consequences={[
        workerCents != null
          ? `The worker keeps ${money(workerCents)}; they are not asked again.`
          : "The worker's amount stays the same; they are not asked again.",
        "A new landlord price is sent to the landlord for approval.",
        "Leave both fields blank to re-send the same price.",
      ]}
      primaryLabel="Send to landlord"
      busy={action.busy}
      failure={priceError || markupError ? null : action.failure}
      onReload={() => void ctx.onChanged()}
      onConfirm={async () => {
        setSubmitted(true);
        if ((price.trim() && (priceCents == null || priceCents < 0)) || (markup.trim() && markupBps == null)) return;
        if (price.trim() && markup.trim()) return;
        const ok = await action.run(
          (guard) =>
            ctx.api.mrAdminReprice({
              ...guard,
              requestId: ctx.requestId,
              overrideCents: priceCents,
              markupBps,
              reason: reason.trim() || null,
            }),
          "Sent to the landlord.",
        );
        if (ok) onOpenChange(false);
      }}
    >
      <TextField
        id="reprice-price"
        label="Landlord price"
        value={price}
        onChange={setPrice}
        inputMode="decimal"
        prefix="$"
        error={priceError}
        hint={targetCents != null ? `The landlord asked for ${money(targetCents)}.` : "Optional."}
      />
      <TextField
        id="reprice-markup"
        label="Or a markup"
        value={markup}
        onChange={setMarkup}
        inputMode="decimal"
        prefix="%"
        error={markupError}
        hint="Optional. Applied to the same worker and material costs."
      />
      <TextAreaField id="reprice-reason" label="Note (optional)" value={reason} onChange={setReason} />
    </ConfirmActionDialog>
  );
}

export function WithdrawOfferDialog({
  ctx,
  open,
  onOpenChange,
}: {
  ctx: AdminPanelContext;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const action = useAdminAction(ctx, "withdraw-offer");
  const [reason, setReason] = useState("");
  return (
    <ConfirmActionDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Withdraw the offer?"
      description="Stops the current offer and any approval that depends on it."
      consequences={[
        "The open offer is withdrawn; the worker can no longer accept it.",
        "Any landlord approval waiting on it is withdrawn too.",
        "The request stays in review so you can price it again.",
      ]}
      primaryLabel="Withdraw offer"
      busy={action.busy}
      failure={action.failure}
      onReload={() => void ctx.onChanged()}
      onConfirm={async () => {
        const ok = await action.run(
          (guard) => ctx.api.mrWithdrawOffer({ ...guard, requestId: ctx.requestId, reason: reason.trim() || null }),
          "Offer withdrawn.",
        );
        if (ok) onOpenChange(false);
      }}
    >
      <TextAreaField id="withdraw-reason" label="Reason (optional)" value={reason} onChange={setReason} />
    </ConfirmActionDialog>
  );
}

/** "Record verbal approval" for the pending approval (decision #30: allowed, audited, note required). */
export function VerbalApproval({ ctx, approval }: { ctx: AdminPanelContext; approval: WorkflowAdminApproval }) {
  const [open, setOpen] = useState(false);
  const [note, setNote] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const action = useAdminAction(ctx, `verbal-approval:${approval.id}`);
  const noteError = fieldError(action.failure, "note") ?? (submitted && !note.trim() ? "Say who approved and how, e.g. by phone." : undefined);
  return (
    <>
      <Button variant="secondary" size="touch" className={TOUCH_BUTTON} onClick={() => setOpen(true)}>
        Record verbal approval
      </Button>
      <ConfirmActionDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setSubmitted(false);
        }}
        title="Record verbal approval"
        description={`The landlord approved ${money(approval.landlord_price_cents)} by phone or in person.`}
        consequences={[
          "The price is approved as if the landlord had approved it here.",
          "Your name and the note are kept in the audit log.",
        ]}
        primaryLabel="Record approval"
        busy={action.busy}
        failure={noteError && fieldError(action.failure, "note") ? null : action.failure}
        onReload={() => void ctx.onChanged()}
        onConfirm={async () => {
          setSubmitted(true);
          if (!note.trim()) return;
          const ok = await action.run(
            (guard) => ctx.api.mrRecordVerbalApproval({ ...guard, approvalId: approval.id, note: note.trim() }),
            "Verbal approval recorded.",
          );
          if (ok) setOpen(false);
        }}
      >
        <TextAreaField id="verbal-note" label="Note" value={note} onChange={setNote} error={noteError} required hint="Required: who approved, when and how." />
      </ConfirmActionDialog>
    </>
  );
}
