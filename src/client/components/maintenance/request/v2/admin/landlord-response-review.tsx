/**
 * Landlord response review (`review_landlord_response`): the landlord
 * rejected the price, asked a question or asked for reconsideration (target
 * amount + note).
 *
 * - Re-price: a new offer version (`mr_create_offer`), either absorbing the
 *   difference (same worker comp, landlord price set to the target, i.e. a
 *   lower markup) or countering the worker with a lower comp.
 * - Withdraw the offer (`mr_withdraw_offer`).
 *
 * Also exports `VerbalApproval`: record a landlord's phone / verbal approval
 * of a pending approval (`mr_record_verbal_approval`, note required).
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import type { WorkflowAdminApproval } from "@/lib/maintenance-workflow";
import { useAdminAction, fieldError, type AdminPanelContext } from "./admin-action";
import { PanelSection, ReadOnly, TextAreaField, TOUCH_BUTTON } from "./admin-ui";
import { ConfirmActionDialog } from "./confirm-action-dialog";
import { OfferComposer } from "./offer-composer";
import { centsToInput, draftFromVersion, money, type PricingDraft } from "./pricing-draft";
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
        <Button size="touch" className={TOUCH_BUTTON} onClick={() => setMode("absorb")}>
          {target != null ? "Absorb: lower the markup" : "Re-price"}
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
    </PanelSection>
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
