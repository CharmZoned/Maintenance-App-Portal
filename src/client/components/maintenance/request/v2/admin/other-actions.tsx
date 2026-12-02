/**
 * The admin's secondary actions, each behind a confirm dialog that says what
 * happens: reassign (`mr_reassign`), withdraw offer (`mr_withdraw_offer`),
 * cancel (`mr_cancel`), reopen (`mr_reopen`), plus start / resume work for
 * `start_work` / `resolve_hold` (`mr_start_work`, `mr_resume`).
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { CANCEL_CODES, type CancelCode, type WorkStage } from "@/lib/maintenance-workflow";
import { parseMoneyToCents } from "@/lib/money";
import { fieldError, useAdminAction, type AdminPanelContext } from "./admin-action";
import { ActionError, PanelSection, SelectField, TextAreaField, TextField, TOUCH_BUTTON } from "./admin-ui";
import { ConfirmActionDialog } from "./confirm-action-dialog";
import { DeclareEmergencyButton, PRE_WORK_STAGES } from "./emergency";
import { InfoRequestButton } from "./info-request-dialog";
import { VerbalApproval, WithdrawOfferDialog } from "./landlord-response-review";
import { RescheduleButton } from "./schedule-section";
import { latestApproval, latestOffer } from "./version-figures";

export const CANCEL_CODE_LABEL: Record<CancelCode, string> = {
  tenant_withdrew: "Tenant withdrew",
  duplicate: "Duplicate request",
  resolved_without_visit: "Resolved without a visit",
  landlord_declined: "Landlord declined",
  other: "Other",
};

const REASSIGN_STAGES: readonly WorkStage[] = ["authorized", "scheduled", "in_progress", "on_hold"];
const TERMINAL: readonly WorkStage[] = ["closed", "cancelled"];
const DISPATCHED: readonly WorkStage[] = ["authorized", "scheduled", "in_progress", "on_hold", "work_completed"];

/** Which secondary actions apply to the current stage. */
export function availableActions(view: AdminPanelContext["view"]) {
  const stage = view.work_stage;
  const openOffer = latestOffer(view, ["open", "countered", "info_requested"]);
  const pendingApproval = latestApproval(view, ["pending"] as const);
  return {
    infoRequest: stage === "submitted" || stage === "reviewing",
    withdraw: stage === "reviewing" && Boolean(openOffer || pendingApproval),
    reassign: REASSIGN_STAGES.includes(stage),
    reschedule: stage === "scheduled" && view.my_action !== "schedule_visit",
    emergency: (PRE_WORK_STAGES as readonly string[]).includes(stage) && !view.is_emergency,
    cancel: !TERMINAL.includes(stage),
    reopen: stage === "work_completed" || stage === "closed",
    verbal: pendingApproval,
  };
}

export function OtherActions({ ctx }: { ctx: AdminPanelContext }) {
  const avail = availableActions(ctx.view);
  const [dialog, setDialog] = useState<null | "withdraw" | "reassign" | "cancel" | "reopen">(null);
  const close = (open: boolean) => (open ? undefined : setDialog(null));
  const any = Object.values(avail).some(Boolean);
  if (!any) return null;
  return (
    <PanelSection title="More actions">
      <div className="flex flex-col gap-2 md:flex-row md:flex-wrap">
        {avail.verbal ? <VerbalApproval ctx={ctx} approval={avail.verbal} /> : null}
        {avail.infoRequest ? <InfoRequestButton ctx={ctx} /> : null}
        {avail.reschedule ? <RescheduleButton ctx={ctx} /> : null}
        {avail.withdraw ? (
          <Button variant="secondary" size="touch" className={TOUCH_BUTTON} onClick={() => setDialog("withdraw")}>
            Withdraw offer
          </Button>
        ) : null}
        {avail.reassign ? (
          <Button variant="secondary" size="touch" className={TOUCH_BUTTON} onClick={() => setDialog("reassign")}>
            Reassign
          </Button>
        ) : null}
        {avail.reopen ? (
          <Button variant="secondary" size="touch" className={TOUCH_BUTTON} onClick={() => setDialog("reopen")}>
            Reopen
          </Button>
        ) : null}
        {avail.emergency ? <DeclareEmergencyButton ctx={ctx} /> : null}
        {avail.cancel ? (
          <Button variant="destructive" size="touch" className={TOUCH_BUTTON} onClick={() => setDialog("cancel")}>
            Cancel request
          </Button>
        ) : null}
      </div>
      <WithdrawOfferDialog ctx={ctx} open={dialog === "withdraw"} onOpenChange={close} />
      <ReassignDialog ctx={ctx} open={dialog === "reassign"} onOpenChange={close} />
      <CancelDialog ctx={ctx} open={dialog === "cancel"} onOpenChange={close} />
      <ReopenDialog ctx={ctx} open={dialog === "reopen"} onOpenChange={close} />
    </PanelSection>
  );
}

function ReassignDialog({ ctx, open, onOpenChange }: { ctx: AdminPanelContext; open: boolean; onOpenChange: (o: boolean) => void }) {
  const action = useAdminAction(ctx, "reassign");
  const [reason, setReason] = useState("");
  const hasVisit = ctx.view.visit?.status === "planned";
  return (
    <ConfirmActionDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Reassign this job?"
      description="Take the job off the current worker."
      consequences={[
        "The current worker is removed from the job.",
        hasVisit ? "The planned visit is cancelled." : "Any planned visit is cancelled.",
        "The request goes back to review so you can offer it to someone else.",
        "The approved landlord price stays approved: re-offering at the same price needs no new approval.",
      ]}
      primaryLabel="Reassign"
      busy={action.busy}
      failure={action.failure}
      onReload={() => void ctx.onChanged()}
      onConfirm={async () => {
        const ok = await action.run(
          (guard) => ctx.api.mrReassign({ ...guard, requestId: ctx.requestId, reason: reason.trim() || null }),
          "Job reassigned. Offer it to another worker.",
        );
        if (ok) onOpenChange(false);
      }}
    >
      <TextAreaField id="reassign-reason" label="Reason (optional)" value={reason} onChange={setReason} error={fieldError(action.failure, "reason")} />
    </ConfirmActionDialog>
  );
}

function CancelDialog({ ctx, open, onOpenChange }: { ctx: AdminPanelContext; open: boolean; onOpenChange: (o: boolean) => void }) {
  const action = useAdminAction(ctx, "cancel");
  const [code, setCode] = useState<CancelCode | "">("");
  const [note, setNote] = useState("");
  const [fee, setFee] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const dispatched = DISPATCHED.includes(ctx.view.work_stage);
  const feeCents = fee.trim() ? parseMoneyToCents(fee) : null;
  const feeError = fieldError(action.failure, "feeCents", "fee_cents") ?? (submitted && fee.trim() && feeCents === null ? "Enter the fee in dollars." : undefined);
  const codeError = fieldError(action.failure, "cancelCode", "cancel_code") ?? (submitted && !code ? "Choose why." : undefined);
  return (
    <ConfirmActionDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setSubmitted(false);
      }}
      title="Cancel this request?"
      description="Ends the request for everyone."
      consequences={[
        "Open offers and landlord approvals are withdrawn.",
        "Any planned visit is cancelled.",
        "A cancelled request can't be reopened.",
      ]}
      primaryLabel="Cancel request"
      busy={action.busy}
      failure={feeError || codeError ? null : action.failure}
      onReload={() => void ctx.onChanged()}
      onConfirm={async () => {
        setSubmitted(true);
        if (!code || (fee.trim() && feeCents === null)) return;
        const cancelCode = code;
        const ok = await action.run(
          (guard) =>
            ctx.api.mrCancel({ ...guard, requestId: ctx.requestId, cancelCode, note: note.trim() || null, feeCents }),
          "Request cancelled.",
        );
        if (ok) onOpenChange(false);
      }}
    >
      <SelectField id="cancel-code" label="Why" value={code} onChange={(v) => setCode(v as CancelCode | "")} error={codeError}>
        <option value="">Choose a reason</option>
        {CANCEL_CODES.map((c) => (
          <option key={c} value={c}>
            {CANCEL_CODE_LABEL[c]}
          </option>
        ))}
      </SelectField>
      <TextAreaField id="cancel-note" label="Note (optional)" value={note} onChange={setNote} rows={2} />
      {dispatched ? (
        <TextField
          id="cancel-fee"
          label="Cancellation fee (optional)"
          prefix="$"
          inputMode="decimal"
          value={fee}
          onChange={setFee}
          error={feeError}
          hint="Charged to the landlord, e.g. a trip charge."
        />
      ) : null}
    </ConfirmActionDialog>
  );
}

function ReopenDialog({ ctx, open, onOpenChange }: { ctx: AdminPanelContext; open: boolean; onOpenChange: (o: boolean) => void }) {
  const action = useAdminAction(ctx, "reopen");
  const [reason, setReason] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const reasonError = fieldError(action.failure, "reason") ?? (submitted && !reason.trim() ? "Say why it's being reopened." : undefined);
  return (
    <ConfirmActionDialog
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
        if (!next) setSubmitted(false);
      }}
      title="Reopen this request?"
      description="For work that needs another visit."
      consequences={[
        "The request goes back to authorized.",
        "A $0 warranty price is added; schedule the new visit next.",
      ]}
      primaryLabel="Reopen"
      busy={action.busy}
      failure={reasonError ? null : action.failure}
      onReload={() => void ctx.onChanged()}
      onConfirm={async () => {
        setSubmitted(true);
        if (!reason.trim()) return;
        const ok = await action.run(
          (guard) => ctx.api.mrReopen({ ...guard, requestId: ctx.requestId, reason: reason.trim() }),
          "Request reopened. Schedule the new visit.",
        );
        if (ok) onOpenChange(false);
      }}
    >
      <TextAreaField id="reopen-reason" label="Reason" value={reason} onChange={setReason} error={reasonError} required />
    </ConfirmActionDialog>
  );
}

/** `start_work` / `resolve_hold`: one button. */
export function WorkStepSection({ ctx, step }: { ctx: AdminPanelContext; step: "start" | "resume" }) {
  const action = useAdminAction(ctx, step === "start" ? "start-work" : "resume-work");
  return (
    <PanelSection
      title={step === "start" ? "Start the work" : "Resolve the hold"}
      description={step === "start" ? "Mark the work as started on the worker's behalf." : `On hold: ${ctx.order.hold_reason ?? ctx.view.hold_kind ?? "waiting"}.`}
    >
      <ActionError failure={action.failure} onReload={() => void ctx.onChanged()} />
      <Button
        size="touch"
        className={TOUCH_BUTTON}
        disabled={action.busy}
        onClick={() =>
          void action.run(
            (guard) =>
              step === "start"
                ? ctx.api.mrStartWork({ ...guard, requestId: ctx.requestId })
                : ctx.api.mrResume({ ...guard, requestId: ctx.requestId }),
            step === "start" ? "Work started." : "Work resumed.",
          )
        }
      >
        {action.busy ? "Working…" : step === "start" ? "Start work" : "Resume work"}
      </Button>
    </PanelSection>
  );
}
