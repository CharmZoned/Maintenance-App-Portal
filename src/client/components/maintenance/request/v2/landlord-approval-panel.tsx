import { useState } from "react";
import { LandlordInvoiceCard } from "@/components/finance/landlord-invoice-card";
import { Button } from "@/components/ui/button";
import { formatDeadline, timeLeft } from "@/components/patterns/next-action-banner";
import {
  workflowApi,
  type ApprovalStatus,
  type LandlordDecision,
  type LandlordWorkflowView,
  type RatifyDecision,
  type WorkflowMyApproval,
} from "@/lib/maintenance-workflow";
import { Note } from "../complete-job-dialog";
import { ShortDialog } from "../dialogs/short-dialog";
import type { LandlordPanelProps } from "./types";
import { useWorkflowAction } from "./use-workflow-action";
import { ProvideInfoBox } from "./provide-info-box";
import { ActionError, Divider, Fact, MoneyField, PanelCard, TextField, money, parseMoney, useNow, visitText } from "./workflow-ui";

/**
 * Landlord approval card (plan §7 landlord row; contract §2 landlord view;
 * decision #1: sequential, the worker has already accepted).
 *
 * Shows the scope summary, "Price $X" (the landlord price, the ONLY money a
 * landlord sees, plus `previous_approved_cents` for a re-approval diff), the
 * visit window and an emergency note. Actions on a pending approval:
 * Approve · Reject (reason) · Ask a question · Ask to reconsider (target +
 * reason) → `mr_landlord_decide`. An emergency ratification gets Ratify ·
 * Dispute → `mr_ratify_emergency`.
 *
 * States: awaiting you, re-approval needed, approved, rejected, question
 * sent, reconsideration asked, expired, withdrawn / replaced, ratified,
 * disputed. Worker pay, markup and profit are not in the view and never
 * render (asserted in tests).
 */

export type LandlordPanelPropsWithClock = LandlordPanelProps & { now?: Date };

export type ApprovalState =
  | "awaiting"
  | "reapproval"
  | "ratify"
  | "approved"
  | "rejected"
  | "asked"
  | "reconsider"
  | "expired"
  | "withdrawn"
  | "superseded"
  | "ratified"
  | "disputed"
  | "none";

export function approvalState(approval: WorkflowMyApproval | null, now: Date): ApprovalState {
  if (!approval) return "none";
  const pastDue = approval.expires_at != null && Date.parse(approval.expires_at) <= now.getTime();
  const map: Record<ApprovalStatus, ApprovalState> = {
    not_requested: "none",
    pending: approval.kind === "change_order" ? "reapproval" : "awaiting",
    approved: "approved",
    auto_approved_nte: "approved",
    grandfathered: "approved",
    rejected: "rejected",
    info_requested: "asked",
    reconsideration_requested: "reconsider",
    withdrawn: "withdrawn",
    expired: "expired",
    superseded: "superseded",
    emergency_pending_ratification: "ratify",
    ratified: "ratified",
    disputed: "disputed",
  };
  const state = map[approval.status];
  if ((state === "awaiting" || state === "reapproval") && pastDue) return "expired";
  return state;
}

const CHIP: Record<ApprovalState, { label: string; tone: "brand" | "muted" | "warning" | "success" | "destructive" } | null> = {
  awaiting: { label: "Awaiting you", tone: "brand" },
  reapproval: { label: "Re-approval needed", tone: "brand" },
  ratify: { label: "Review needed", tone: "brand" },
  approved: { label: "Approved", tone: "success" },
  ratified: { label: "Ratified", tone: "success" },
  rejected: { label: "Rejected", tone: "destructive" },
  asked: { label: "Question sent", tone: "muted" },
  reconsider: { label: "Asked to reconsider", tone: "muted" },
  expired: { label: "Expired", tone: "warning" },
  withdrawn: { label: "Withdrawn", tone: "muted" },
  superseded: { label: "Replaced", tone: "warning" },
  disputed: { label: "Disputed", tone: "warning" },
  none: null,
};

const STATE_LINE: Partial<Record<ApprovalState, { title: string; body: string; warn?: boolean }>> = {
  approved: { title: "You approved this price", body: "The office is arranging the work." },
  ratified: { title: "You ratified the emergency work", body: "Thank you. The office will finish the job." },
  rejected: { title: "You rejected this price", body: "The office will follow up with you." },
  asked: { title: "Question sent", body: "The office will reply in your messages, then ask again." },
  reconsider: { title: "You asked for a different price", body: "The office will come back with an updated price." },
  expired: {
    title: "This approval request expired",
    body: "The office will send it again if the work is still needed.",
    warn: true,
  },
  withdrawn: { title: "The office withdrew this request", body: "Nothing for you to do.", warn: true },
  superseded: {
    title: "This price was replaced by a newer one",
    body: "The latest version shows here once the office sends it.",
    warn: true,
  },
  disputed: { title: "You disputed the emergency work", body: "The office will contact you.", warn: true },
};

export function LandlordApprovalPanel(props: LandlordPanelPropsWithClock) {
  // W3: the owner's own invoice, under the approval card (wave 3 contract §1.5).
  const invoice = props.view.my_invoice;
  if (!invoice) return <ApprovalCard {...props} />;
  return (
    <>
      <ApprovalCard {...props} />
      <LandlordInvoiceCard invoice={invoice} />
    </>
  );
}

function ApprovalCard({ requestId, view, onChanged, now: fixedNow }: LandlordPanelPropsWithClock) {
  const now = useNow(fixedNow);
  const approval = view.my_approval;
  const state = approvalState(approval, now);
  const [dialog, setDialog] = useState<"reject" | "ask" | "reconsider" | "dispute" | null>(null);
  const visit = visitText(view.visit, now);
  const answer =
    view.my_action === "answer_info" ? (
      <ProvideInfoBox requestId={requestId} rowVersion={view.row_version} role="landlord" onChanged={onChanged} />
    ) : null;

  if (!approval || state === "none") {
    return (
      <PanelCard title="Approval">
        {view.approved_price_cents != null ? (
          <Fact label="Approved price">{money(view.approved_price_cents)}</Fact>
        ) : (
          <p className="text-sm leading-5 text-muted-foreground">The office is preparing a price. You'll be asked to approve it here.</p>
        )}
        {visit ? <Fact label="Visit">{visit}</Fact> : null}
        {answer}
      </PanelCard>
    );
  }

  const open = state === "awaiting" || state === "reapproval";
  const ratify = state === "ratify";
  const left = timeLeft(approval.expires_at, now);
  const line = STATE_LINE[state];
  const previous = approval.previous_approved_cents;
  const changed = previous != null && previous !== approval.landlord_price_cents;

  return (
    <PanelCard title={ratify ? "Emergency work" : "Approval"} chip={CHIP[state]}>
      {line ? (
        <div className={line.warn ? "rounded-sm bg-warning-tint px-3 py-2" : "rounded-sm bg-muted px-3 py-2"}>
          <p className={line.warn ? "text-sm font-semibold leading-5 text-warning" : "text-sm font-semibold leading-5 text-foreground"}>
            {line.title}
          </p>
          <p className="text-sm leading-5 text-muted-foreground">{line.body}</p>
        </div>
      ) : null}
      {ratify ? (
        <Note tone="warning">
          This was an emergency, so we made the property safe right away. Please ratify the work or dispute it.
        </Note>
      ) : view.is_emergency ? (
        <Note tone="warning">Emergency: the office acted quickly to make the property safe.</Note>
      ) : null}

      <div className="flex flex-col gap-0.5">
        <p className="lg-label text-muted-foreground">Price</p>
        <p className="lg-stat text-foreground" data-testid="landlord-price">
          {money(approval.landlord_price_cents)}
        </p>
        {changed ? (
          <p className="text-sm leading-5 text-foreground" data-testid="landlord-price-diff">
            Price changed from {money(previous)} to {money(approval.landlord_price_cents)}
          </p>
        ) : null}
      </div>
      {approval.scope_text?.trim() ? <Fact label="Work">{approval.scope_text.trim()}</Fact> : null}
      <Fact label="Visit">{visit || "The office schedules the visit once the price is approved."}</Fact>
      {(open || ratify) && approval.expires_at ? (
        <Fact label="Respond by">
          {formatDeadline(approval.expires_at, now)}
          {left ? <span className="text-muted-foreground"> · {left} left</span> : null}
        </Fact>
      ) : null}
      {answer}

      {open ? (
        <>
          <Divider />
          <DecideButton approval={approval} view={view} onChanged={onChanged} />
          <div className="grid grid-cols-1 gap-2">
            <Button variant="secondary" className="h-11 w-full md:h-8" onClick={() => setDialog("reconsider")}>
              Ask to reconsider
            </Button>
            <Button variant="secondary" className="h-11 w-full md:h-8" onClick={() => setDialog("ask")}>
              Ask a question
            </Button>
            <Button variant="ghost" className="h-11 w-full md:h-8" onClick={() => setDialog("reject")}>
              Reject
            </Button>
          </div>
        </>
      ) : null}
      {ratify ? (
        <>
          <Divider />
          <RatifyButton approval={approval} view={view} onChanged={onChanged} />
          <Button variant="ghost" className="h-11 w-full md:h-8" onClick={() => setDialog("dispute")}>
            Dispute
          </Button>
        </>
      ) : null}

      {dialog === "dispute" ? (
        <DisputeDialog approval={approval} view={view} onClose={() => setDialog(null)} onChanged={onChanged} />
      ) : dialog ? (
        <DecisionDialog kind={dialog} approval={approval} view={view} onClose={() => setDialog(null)} onChanged={onChanged} />
      ) : null}
    </PanelCard>
  );
}

function DecideButton({
  approval,
  view,
  onChanged,
}: {
  approval: WorkflowMyApproval;
  view: LandlordWorkflowView;
  onChanged: () => void | Promise<void>;
}) {
  const action = useWorkflowAction(`mr_landlord_decide:${approval.approval_id}:approve:${view.row_version}`, "landlord", onChanged);
  return (
    <>
      <Button
        size="touch"
        className="w-full"
        disabled={action.busy}
        onClick={() =>
          void action.run((idempotencyKey) =>
            workflowApi.mrLandlordDecide({
              approvalId: approval.approval_id,
              decision: "approve",
              expectedVersion: view.row_version,
              idempotencyKey,
            }),
          )
        }
      >
        {action.busy ? "Approving…" : `Approve ${money(approval.landlord_price_cents)}`}
      </Button>
      <ActionError action={action} />
    </>
  );
}

function RatifyButton({
  approval,
  view,
  onChanged,
}: {
  approval: WorkflowMyApproval;
  view: LandlordWorkflowView;
  onChanged: () => void | Promise<void>;
}) {
  const action = useWorkflowAction(`mr_ratify_emergency:${approval.approval_id}:ratify:${view.row_version}`, "landlord", onChanged);
  return (
    <>
      <Button
        size="touch"
        className="w-full"
        disabled={action.busy}
        onClick={() =>
          void action.run((idempotencyKey) =>
            workflowApi.mrRatifyEmergency({
              approvalId: approval.approval_id,
              decision: "ratify" satisfies RatifyDecision,
              expectedVersion: view.row_version,
              idempotencyKey,
            }),
          )
        }
      >
        {action.busy ? "Saving…" : "Ratify"}
      </Button>
      <ActionError action={action} />
    </>
  );
}

const DECISION_COPY: Record<
  Exclude<LandlordDecision, "approve">,
  { title: string; description: string; primary: string; noteLabel: string; noteRequired: boolean }
> = {
  reject: {
    title: "Reject this price",
    description: "The office will follow up with you about what happens next.",
    primary: "Reject price",
    noteLabel: "Reason",
    noteRequired: false,
  },
  ask: {
    title: "Ask a question",
    description: "The office replies in your messages, then asks you again.",
    primary: "Send question",
    noteLabel: "Your question",
    noteRequired: true,
  },
  reconsider: {
    title: "Ask to reconsider",
    description: "Tell the office what price would work for you, and why.",
    primary: "Send request",
    noteLabel: "Why",
    noteRequired: true,
  },
};

function DecisionDialog({
  kind,
  approval,
  view,
  onClose,
  onChanged,
}: {
  kind: Exclude<LandlordDecision, "approve">;
  approval: WorkflowMyApproval;
  view: LandlordWorkflowView;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const copy = DECISION_COPY[kind];
  const [note, setNote] = useState("");
  const [target, setTarget] = useState("");
  const action = useWorkflowAction(`mr_landlord_decide:${approval.approval_id}:${kind}:${view.row_version}`, "landlord", onChanged);
  const targetCents = kind === "reconsider" ? parseMoney(target) : null;
  const ready = (kind !== "reconsider" || (targetCents !== null && targetCents > 0)) && (!copy.noteRequired || Boolean(note.trim()));
  return (
    <ShortDialog
      open
      onOpenChange={(o) => (o ? null : onClose())}
      title={copy.title}
      description={copy.description}
      primaryLabel={action.busy ? "Sending…" : copy.primary}
      primaryDisabled={!ready}
      busy={action.busy}
      onPrimary={() =>
        void action
          .run((idempotencyKey) =>
            workflowApi.mrLandlordDecide({
              approvalId: approval.approval_id,
              decision: kind,
              note: note.trim() || null,
              targetCents: kind === "reconsider" ? targetCents : null,
              expectedVersion: view.row_version,
              idempotencyKey,
            }),
          )
          .then((ok) => (ok ? onClose() : undefined))
      }
    >
      {kind === "reconsider" ? (
        <MoneyField
          label="Price that would work"
          value={target}
          onChange={setTarget}
          required
          hint={`The price asked is ${money(approval.landlord_price_cents)}.`}
          invalid={action.field === "target_cents" || action.field === "targetCents"}
        />
      ) : null}
      <TextField label={copy.noteLabel} value={note} onChange={setNote} multiline required={copy.noteRequired} />
      <ActionError action={action} />
    </ShortDialog>
  );
}

function DisputeDialog({
  approval,
  view,
  onClose,
  onChanged,
}: {
  approval: WorkflowMyApproval;
  view: LandlordWorkflowView;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const [note, setNote] = useState("");
  const action = useWorkflowAction(`mr_ratify_emergency:${approval.approval_id}:dispute:${view.row_version}`, "landlord", onChanged);
  return (
    <ShortDialog
      open
      onOpenChange={(o) => (o ? null : onClose())}
      title="Dispute the emergency work"
      description="The office will contact you about it."
      primaryLabel={action.busy ? "Sending…" : "Dispute"}
      busy={action.busy}
      onPrimary={() =>
        void action
          .run((idempotencyKey) =>
            workflowApi.mrRatifyEmergency({
              approvalId: approval.approval_id,
              decision: "dispute",
              note: note.trim() || null,
              expectedVersion: view.row_version,
              idempotencyKey,
            }),
          )
          .then((ok) => (ok ? onClose() : undefined))
      }
    >
      <TextField label="What's wrong" value={note} onChange={setNote} multiline />
      <ActionError action={action} />
    </ShortDialog>
  );
}
