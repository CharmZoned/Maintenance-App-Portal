import { useId, useState } from "react";
import { WorkerPayoutCard } from "@/components/finance/worker-payout-card";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { ChoiceGroup } from "@/components/patterns/choice-group";
import { timeLeft, formatDeadline } from "@/components/patterns/next-action-banner";
import {
  workflowApi,
  type ManualHoldKind,
  type WorkerRespondAction,
  type WorkerWorkflowView,
  type WorkflowMyChangeOrder,
  type WorkflowMyOffer,
  type WorkflowPriceLine,
} from "@/lib/maintenance-workflow";
import { sumCents } from "@/lib/money";
import type { MaintenancePhoto } from "@/types";
import { Note } from "../complete-job-dialog";
import { completionPhotoHint, type CompletionPhotoNeed } from "../completion-proof";
import { ShortDialog } from "../dialogs/short-dialog";
import { AddPhotoTile, FailedTile, PhotoImage, PhotoPlaceholder, UploadingTile, type PendingPhoto } from "../photo-tiles";
import type { WorkerPanelProps } from "./types";
import { useWorkflowAction, type WorkflowActionState } from "./use-workflow-action";
import { ProvideInfoBox } from "./provide-info-box";
import {
  ActionError,
  Divider,
  Fact,
  MoneyField,
  PanelCard,
  TextField,
  money,
  parseMoney,
  useNow,
  visitText,
} from "./workflow-ui";

/**
 * Worker card on the request page (plan §7 worker rows; contract §2 worker view).
 *
 * Before the go-ahead it is the OFFER card: "You'd earn $X", scope, visit
 * window, expiry countdown and the negotiation so far, with Accept · Counter ·
 * Decline · Ask a question (`mr_worker_respond`). Its states: pending,
 * countered ("Waiting for the office"), question asked, expired, superseded
 * ("The office updated this offer"), withdrawn / taken, declined, and
 * accepted-awaiting-authorization ("Accepted — waiting for go-ahead").
 *
 * Once `authorized` it is the JOB card: Start work, Put on hold, Resume,
 * Request a change (change orders, with their status) and Mark complete (a
 * full sheet: notes, the completion-photo rule, optional final cost lines with
 * "Agreed $X · Final $Y").
 *
 * Role safety: only the worker's own amounts exist in the view, and no copy
 * here mentions the landlord or owner: approvals are "the office" (plan §3).
 */

/** The page's completion-photo state, passed down by the container (same rule as the legacy dialog). */
export interface WorkerCompletionKit {
  proofPhotos: MaintenancePhoto[];
  need: CompletionPhotoNeed;
  pending: PendingPhoto[];
  slotsLeft: number;
  uploading: boolean;
  onAddPhotos: (files: File[]) => void;
  onRetryPending: (key: string) => void;
  onDiscardPending: (key: string) => void;
}

export type WorkerOfferPanelProps = WorkerPanelProps & {
  completion?: WorkerCompletionKit;
  /** Pins the clock (tests). */
  now?: Date;
};

export type OfferState =
  | "pending"
  | "expired"
  | "countered"
  | "asked"
  | "accepted"
  | "declined"
  | "superseded"
  | "withdrawn"
  | "none";

/** Which offer card to show. An open offer past its expiry reads as expired before the sweep runs. */
export function offerState(offer: WorkflowMyOffer | null, now: Date): OfferState {
  if (!offer) return "none";
  switch (offer.status) {
    case "open":
      return offer.expires_at && Date.parse(offer.expires_at) <= now.getTime() ? "expired" : "pending";
    case "countered":
      return "countered";
    case "info_requested":
      return "asked";
    case "accepted":
      return "accepted";
    case "declined":
      return "declined";
    case "expired":
      return "expired";
    case "superseded":
      return "superseded";
    case "withdrawn":
      return "withdrawn";
  }
}

const EVENT_LABEL: Record<WorkflowMyOffer["events"][number]["kind"], { you: string; office: string }> = {
  offer: { you: "Offer", office: "Offer from the office" },
  worker_counter: { you: "You countered", office: "Counter" },
  admin_counter: { you: "Counter", office: "The office countered" },
  accept: { you: "You accepted", office: "The office accepted" },
  decline: { you: "You declined", office: "The office declined" },
  info_request: { you: "You asked a question", office: "The office asked a question" },
  info_reply: { you: "You replied", office: "The office replied" },
  withdraw: { you: "Withdrawn", office: "The office withdrew the offer" },
  expire: { you: "Expired", office: "Expired" },
};

function eventWho(actor: string): "you" | "office" {
  return actor === "worker" || actor === "maintenance" ? "you" : "office";
}

function eventStamp(iso: string, now: Date): string {
  return formatDeadline(iso, now);
}

/** The amount the worker last asked for (their latest counter), if any. */
export function lastCounterCents(offer: WorkflowMyOffer): number | null {
  for (let i = offer.events.length - 1; i >= 0; i -= 1) {
    const e = offer.events[i];
    if (e.kind === "worker_counter" && e.worker_amount_cents != null) return e.worker_amount_cents;
  }
  return null;
}

export function WorkerOfferPanel(props: WorkerOfferPanelProps) {
  const { view } = props;
  const now = useNow(props.now);
  const answer =
    view.my_action === "answer_info" ? (
      <ProvideInfoBox requestId={props.requestId} rowVersion={view.row_version} role="worker" onChanged={props.onChanged} />
    ) : null;
  const card =
    view.authorized && view.my_action !== "respond_offer" ? (
      <JobCard {...props} now={now} extra={answer} />
    ) : (
      <OfferCard {...props} now={now} extra={answer} />
    );
  // W3: own payout status, read-only (wave 3 contract §1.5).
  if (!view.my_payout) return card;
  return (
    <>
      {card}
      <WorkerPayoutCard payout={view.my_payout} />
    </>
  );
}

// ── Offer ──────────────────────────────────────────────────────────

const OFFER_CHIP: Record<OfferState, { label: string; tone: "brand" | "muted" | "warning" | "success" | "destructive" } | null> =
  {
    pending: { label: "New offer", tone: "brand" },
    expired: { label: "Expired", tone: "warning" },
    countered: { label: "Countered", tone: "muted" },
    asked: { label: "Question sent", tone: "muted" },
    accepted: { label: "Accepted", tone: "success" },
    declined: { label: "Declined", tone: "muted" },
    superseded: { label: "Updated", tone: "warning" },
    withdrawn: { label: "Withdrawn", tone: "muted" },
    none: null,
  };

function OfferCard({
  requestId,
  view,
  onChanged,
  now,
  extra,
}: WorkerOfferPanelProps & { now: Date; extra: React.ReactNode }) {
  const offer = view.my_offer;
  const state = offerState(offer, now);
  const [dialog, setDialog] = useState<Exclude<WorkerRespondAction, "accept"> | null>(null);

  if (!offer) {
    return (
      <PanelCard title="Job offer">
        <p className="text-sm leading-5 text-muted-foreground">This job isn't offered to you right now.</p>
        {extra}
      </PanelCard>
    );
  }

  const visit = visitText(view.visit, now);
  const left = timeLeft(offer.expires_at, now);
  const counter = lastCounterCents(offer);

  return (
    <PanelCard title="Job offer" chip={OFFER_CHIP[state]}>
      <OfferStateLine state={state} counterCents={counter} />
      <div className="flex flex-col gap-0.5">
        <p className="lg-label text-muted-foreground">
          {state === "accepted" ? "You'll earn" : "You'd earn"}
        </p>
        <p className="lg-stat text-foreground" data-testid="worker-earn">
          {money(offer.worker_amount_cents)}
        </p>
      </div>
      {offer.scope_text?.trim() ? <Fact label="Scope">{offer.scope_text.trim()}</Fact> : null}
      <Fact label="Visit">{visit || "The office sets the visit time after you accept."}</Fact>
      {state === "pending" && offer.expires_at ? (
        <Fact label="Offer expires">
          {left ? `In ${left}` : "Soon"}
          <span className="text-muted-foreground"> · {formatDeadline(offer.expires_at, now)}</span>
        </Fact>
      ) : null}
      {view.is_emergency ? (
        <Note tone="warning">Emergency job: the office needs someone on site quickly.</Note>
      ) : null}

      {offer.events.length > 0 ? <OfferEvents offer={offer} now={now} /> : null}
      {extra}

      {state === "pending" ? (
        <>
          <Divider />
          <AcceptButton requestId={requestId} view={view} offerId={offer.offer_id} onChanged={onChanged} />
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-3 lg:grid-cols-1">
            {view.work_stage === "on_hold" && view.hold_kind === "change_order" ? null : (
              <Button variant="secondary" className="h-11 w-full md:h-8" onClick={() => setDialog("counter")}>
                Counter
              </Button>
            )}
            <Button variant="secondary" className="h-11 w-full md:h-8" onClick={() => setDialog("ask")}>
              Ask a question
            </Button>
            <Button variant="ghost" className="h-11 w-full md:h-8" onClick={() => setDialog("decline")}>
              Decline
            </Button>
          </div>
        </>
      ) : null}

      {dialog ? (
        <RespondDialog
          action={dialog}
          offer={offer}
          view={view}
          onOpenChange={(open) => (open ? null : setDialog(null))}
          onChanged={onChanged}
        />
      ) : null}
    </PanelCard>
  );
}

function OfferStateLine({ state, counterCents }: { state: OfferState; counterCents: number | null }) {
  switch (state) {
    case "pending":
      return null;
    case "countered":
      return (
        <StateNote title="Waiting for the office">
          {counterCents != null ? `You asked for ${money(counterCents)}. ` : ""}The office will accept, counter or decline.
        </StateNote>
      );
    case "asked":
      return <StateNote title="Waiting for the office">You asked a question. The office will reply in your messages.</StateNote>;
    case "accepted":
      return <StateNote title="Accepted — waiting for go-ahead">The office will confirm before you start. Don't start work yet.</StateNote>;
    case "declined":
      return <StateNote title="You declined this offer">Contact the office if you change your mind.</StateNote>;
    case "expired":
      return (
        <StateNote title="This offer expired" warn>
          It's no longer open. Contact the office if you still want the job.
        </StateNote>
      );
    case "superseded":
      return (
        <StateNote title="The office updated this offer" warn>
          This version is closed. The latest offer shows here once the office sends it.
        </StateNote>
      );
    case "withdrawn":
      return (
        <StateNote title="This offer was withdrawn" warn>
          The job was taken or withdrawn by the office.
        </StateNote>
      );
    case "none":
      return null;
  }
}

function StateNote({ title, children, warn = false }: { title: string; children: React.ReactNode; warn?: boolean }) {
  return (
    <div className={warn ? "rounded-sm bg-warning-tint px-3 py-2" : "rounded-sm bg-muted px-3 py-2"}>
      <p className={warn ? "text-sm font-semibold leading-5 text-warning" : "text-sm font-semibold leading-5 text-foreground"}>
        {title}
      </p>
      <p className="text-sm leading-5 text-muted-foreground">{children}</p>
    </div>
  );
}

function OfferEvents({ offer, now }: { offer: WorkflowMyOffer; now: Date }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-1.5">
      <h3 id={headingId} className="lg-label text-muted-foreground">
        History
      </h3>
      <ol className="flex flex-col gap-1.5">
        {offer.events.map((event, index) => {
          const who = eventWho(event.actor_role);
          const label = event.actor_role === "system" ? EVENT_LABEL[event.kind].office : EVENT_LABEL[event.kind][who];
          return (
            <li key={`${event.created_at}-${index}`} className="text-sm leading-5">
              <span className="font-medium text-foreground">{label}</span>
              {event.worker_amount_cents != null ? (
                <span className="text-foreground"> · {money(event.worker_amount_cents)}</span>
              ) : null}
              <span className="text-muted-foreground"> · {eventStamp(event.created_at, now)}</span>
              {event.reason?.trim() ? (
                <span className="block text-muted-foreground">“{event.reason.trim()}”</span>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function AcceptButton({
  requestId,
  view,
  offerId,
  onChanged,
}: {
  requestId: number;
  view: WorkerWorkflowView;
  offerId: number;
  onChanged: () => void | Promise<void>;
}) {
  const action = useWorkflowAction(`mr_worker_respond:${offerId}:accept:${view.row_version}`, "worker", onChanged);
  void requestId;
  return (
    <>
      <Button
        size="touch"
        className="w-full"
        disabled={action.busy}
        onClick={() =>
          void action.run((idempotencyKey) =>
            workflowApi.mrWorkerRespond({
              offerId,
              action: "accept",
              expectedVersion: view.row_version,
              idempotencyKey,
            }),
          )
        }
      >
        {action.busy ? "Accepting…" : "Accept offer"}
      </Button>
      <ActionError action={action} />
    </>
  );
}

const RESPOND_COPY: Record<
  Exclude<WorkerRespondAction, "accept">,
  { title: string; description: string; primary: string; reasonLabel: string; reasonRequired: boolean }
> = {
  counter: {
    title: "Counter the offer",
    description: "Tell the office what you'd do the job for, and why.",
    primary: "Send counter",
    reasonLabel: "Why",
    reasonRequired: true,
  },
  decline: {
    title: "Decline the offer",
    description: "The office will offer the job to someone else.",
    primary: "Decline offer",
    reasonLabel: "Reason",
    reasonRequired: false,
  },
  ask: {
    title: "Ask a question",
    description: "The office replies in your messages. The offer stays open.",
    primary: "Send question",
    reasonLabel: "Your question",
    reasonRequired: true,
  },
};

function RespondDialog({
  action: kind,
  offer,
  view,
  onOpenChange,
  onChanged,
}: {
  action: Exclude<WorkerRespondAction, "accept">;
  offer: WorkflowMyOffer;
  view: WorkerWorkflowView;
  onOpenChange: (open: boolean) => void;
  onChanged: () => void | Promise<void>;
}) {
  const copy = RESPOND_COPY[kind];
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const action = useWorkflowAction(`mr_worker_respond:${offer.offer_id}:${kind}:${view.row_version}`, "worker", onChanged);
  const cents = kind === "counter" ? parseMoney(amount) : null;
  const ready =
    (kind !== "counter" || (cents !== null && cents > 0)) && (!copy.reasonRequired || Boolean(reason.trim()));
  return (
    <ShortDialog
      open
      onOpenChange={onOpenChange}
      title={copy.title}
      description={copy.description}
      primaryLabel={action.busy ? "Sending…" : copy.primary}
      primaryDisabled={!ready}
      busy={action.busy}
      onPrimary={() =>
        void action
          .run((idempotencyKey) =>
            workflowApi.mrWorkerRespond({
              offerId: offer.offer_id,
              action: kind,
              counterCents: kind === "counter" ? cents : null,
              reason: reason.trim() || null,
              expectedVersion: view.row_version,
              idempotencyKey,
            }),
          )
          .then((ok) => {
            if (ok) onOpenChange(false);
          })
      }
    >
      {kind === "counter" ? (
        <MoneyField
          label="Your price"
          value={amount}
          onChange={setAmount}
          required
          hint={`The offer is ${money(offer.worker_amount_cents)}.`}
          invalid={action.field === "counter_cents" || action.field === "counterCents"}
        />
      ) : null}
      <TextField
        label={copy.reasonLabel}
        value={reason}
        onChange={setReason}
        multiline
        required={copy.reasonRequired}
      />
      <ActionError action={action} />
    </ShortDialog>
  );
}

// ── Job (authorized) ───────────────────────────────────────────────

const CO_STATUS: Record<WorkflowMyChangeOrder["status"], { label: string; tone: "muted" | "success" | "destructive" | "brand" }> = {
  proposed: { label: "Waiting for the office", tone: "brand" },
  admin_accepted: { label: "Accepted", tone: "success" },
  applied: { label: "Accepted", tone: "success" },
  rejected: { label: "Not accepted", tone: "destructive" },
  withdrawn: { label: "Withdrawn", tone: "muted" },
};

function signedMoney(cents: number): string {
  return cents < 0 ? `−${money(-cents)}` : `+${money(cents)}`;
}

function JobCard({
  requestId,
  order,
  view,
  onChanged,
  completion,
  now,
  extra,
}: WorkerOfferPanelProps & { now: Date; extra: React.ReactNode }) {
  const [dialog, setDialog] = useState<"hold" | "change" | "complete" | null>(null);
  const stage = view.work_stage;
  // The comp on the price the job runs on follows every approved change
  // (an office change order the worker accepted, or the worker's own change
  // order); the accepted offer is the fallback for an older server.
  const agreed =
    view.my_comp_cents ?? (view.my_offer?.status === "accepted" ? view.my_offer.worker_amount_cents : null);
  const pendingCo = view.my_change_orders.some((co) => co.status === "proposed");
  const paused = pendingCo || (stage === "on_hold" && view.hold_kind === "change_order");
  const visit = visitText(view.visit, now);
  const canHold = stage === "scheduled" || stage === "in_progress";
  const canChange = (stage === "in_progress" || stage === "on_hold") && !pendingCo;
  const chip =
    stage === "work_completed"
      ? { label: "Submitted", tone: "success" as const }
      : stage === "closed"
        ? { label: "Closed", tone: "muted" as const }
        : stage === "cancelled"
          ? { label: "Cancelled", tone: "muted" as const }
          : stage === "on_hold"
            ? { label: "On hold", tone: "warning" as const }
            : null;

  return (
    <PanelCard title="Your job" chip={chip}>
      {agreed != null ? (
        <div className="flex flex-col gap-0.5">
          <p className="lg-label text-muted-foreground">You'll earn</p>
          <p className="lg-stat text-foreground" data-testid="worker-earn">
            {money(agreed)}
          </p>
        </div>
      ) : null}
      {view.my_offer?.scope_text?.trim() ? <Fact label="Scope">{view.my_offer.scope_text.trim()}</Fact> : null}
      <Fact label="Visit">{visit || "The office will schedule the visit."}</Fact>

      {paused ? (
        <div role="status">
          <Note tone="warning">Work paused — waiting for the office to decide on your change request.</Note>
        </div>
      ) : null}
      {stage === "authorized" ? (
        <p className="text-sm leading-5 text-muted-foreground">You're assigned. The office will schedule the visit.</p>
      ) : null}
      {stage === "work_completed" ? (
        <p className="text-sm leading-5 text-muted-foreground">Submitted. The office will verify the work.</p>
      ) : null}
      {extra}

      {stage === "scheduled" ? (
        <OneClick
          scope={`mr_start_work:${requestId}:${view.row_version}`}
          label="Start work"
          busyLabel="Starting…"
          onChanged={onChanged}
          call={(idempotencyKey) =>
            workflowApi.mrStartWork({ requestId, expectedVersion: view.row_version, idempotencyKey })
          }
        />
      ) : null}
      {stage === "in_progress" ? (
        <Button size="touch" className="w-full" onClick={() => setDialog("complete")}>
          Mark complete
        </Button>
      ) : null}
      {stage === "on_hold" && !paused ? (
        <OneClick
          scope={`mr_resume:${requestId}:${view.row_version}`}
          label="Resume work"
          busyLabel="Resuming…"
          onChanged={onChanged}
          call={(idempotencyKey) => workflowApi.mrResume({ requestId, expectedVersion: view.row_version, idempotencyKey })}
        />
      ) : null}
      {canHold || canChange ? (
        <div className="grid grid-cols-1 gap-2">
          {canHold ? (
            <Button variant="secondary" className="h-11 w-full md:h-8" onClick={() => setDialog("hold")}>
              Put on hold
            </Button>
          ) : null}
          {canChange ? (
            <Button variant="secondary" className="h-11 w-full md:h-8" onClick={() => setDialog("change")}>
              Request a change
            </Button>
          ) : null}
        </div>
      ) : null}

      {view.my_change_orders.length > 0 ? <ChangeOrderList items={view.my_change_orders} /> : null}

      {dialog === "hold" ? (
        <HoldDialogV2 requestId={requestId} view={view} onClose={() => setDialog(null)} onChanged={onChanged} />
      ) : null}
      {dialog === "change" ? (
        <ChangeOrderDialog requestId={requestId} view={view} onClose={() => setDialog(null)} onChanged={onChanged} />
      ) : null}
      {dialog === "complete" ? (
        <CompleteSheet
          requestId={requestId}
          context={[order.title, order.property_name].filter(Boolean).join(" · ")}
          view={view}
          agreedCents={agreed}
          completion={completion}
          onClose={() => setDialog(null)}
          onChanged={onChanged}
        />
      ) : null}
    </PanelCard>
  );
}

function OneClick({
  scope,
  label,
  busyLabel,
  call,
  onChanged,
}: {
  scope: string;
  label: string;
  busyLabel: string;
  call: (idempotencyKey: string) => Promise<unknown>;
  onChanged: () => void | Promise<void>;
}) {
  const action = useWorkflowAction(scope, "worker", onChanged);
  return (
    <>
      <Button size="touch" className="w-full" disabled={action.busy} onClick={() => void action.run(call)}>
        {action.busy ? busyLabel : label}
      </Button>
      <ActionError action={action} />
    </>
  );
}

function ChangeOrderList({ items }: { items: WorkflowMyChangeOrder[] }) {
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <Divider />
      <h3 id={headingId} className="lg-label text-muted-foreground">
        Change requests
      </h3>
      <ul className="flex flex-col gap-2">
        {items.map((co) => {
          const status = CO_STATUS[co.status];
          return (
            <li key={co.id} className="flex flex-col gap-0.5 rounded-sm bg-muted/60 px-3 py-2">
              <div className="flex items-start gap-2">
                <p className="min-w-0 flex-1 text-sm font-medium leading-5 text-foreground">{co.scope_change}</p>
                <span
                  className={
                    status.tone === "success"
                      ? "shrink-0 text-xs font-medium text-success"
                      : status.tone === "destructive"
                        ? "shrink-0 text-xs font-medium text-destructive"
                        : status.tone === "brand"
                          ? "shrink-0 text-xs font-medium text-brand-text"
                          : "shrink-0 text-xs font-medium text-muted-foreground"
                  }
                >
                  {status.label}
                </span>
              </div>
              <p className="text-xs leading-4 text-muted-foreground">
                Labor {signedMoney(co.worker_delta_cents)} · Materials {signedMoney(co.materials_delta_cents)}
                {co.reason?.trim() ? ` · ${co.reason.trim()}` : ""}
              </p>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

const HOLD_OPTIONS: { value: ManualHoldKind; label: string }[] = [
  { value: "parts", label: "Parts" },
  { value: "access", label: "Access" },
  { value: "other", label: "Other" },
];

function HoldDialogV2({
  requestId,
  view,
  onClose,
  onChanged,
}: {
  requestId: number;
  view: WorkerWorkflowView;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const [kind, setKind] = useState<ManualHoldKind | null>(null);
  const [note, setNote] = useState("");
  const [followUp, setFollowUp] = useState("");
  const dateId = useId();
  const action = useWorkflowAction(`mr_hold:${requestId}:${view.row_version}`, "worker", onChanged);
  return (
    <ShortDialog
      open
      onOpenChange={(open) => (open ? null : onClose())}
      title="Put on hold"
      description="The tenant sees that work is paused, not your note."
      primaryLabel={action.busy ? "Saving…" : "Put on hold"}
      primaryDisabled={!kind}
      busy={action.busy}
      onPrimary={() =>
        void action
          .run((idempotencyKey) =>
            workflowApi.mrHold({
              requestId,
              holdKind: kind!,
              note: note.trim() || null,
              followUp: followUp || null,
              expectedVersion: view.row_version,
              idempotencyKey,
            }),
          )
          .then((ok) => (ok ? onClose() : undefined))
      }
    >
      <ChoiceGroup label="Waiting for" name="hold-kind" value={kind} onChange={setKind} options={HOLD_OPTIONS} />
      <TextField label="Note for the office" value={note} onChange={setNote} multiline />
      <div className="grid gap-1.5">
        <label htmlFor={dateId} className="text-sm font-medium leading-none">
          Follow-up date <span className="font-normal text-muted-foreground">(optional)</span>
        </label>
        <input
          id={dateId}
          type="date"
          className="flex h-11 w-full rounded-sm bg-card px-3 text-sm text-foreground shadow-edge outline-none md:h-8"
          value={followUp}
          onChange={(e) => setFollowUp(e.target.value)}
        />
      </div>
      <ActionError action={action} />
    </ShortDialog>
  );
}

function ChangeOrderDialog({
  requestId,
  view,
  onClose,
  onChanged,
}: {
  requestId: number;
  view: WorkerWorkflowView;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const [scope, setScope] = useState("");
  const [labor, setLabor] = useState("");
  const [materials, setMaterials] = useState("");
  const [reason, setReason] = useState("");
  const action = useWorkflowAction(`mr_propose_change_order:${requestId}:${view.row_version}`, "worker", onChanged);
  const laborCents = labor.trim() ? parseMoney(labor, true) : 0;
  const materialsCents = materials.trim() ? parseMoney(materials, true) : 0;
  const ready = Boolean(scope.trim()) && Boolean(reason.trim()) && laborCents !== null && materialsCents !== null;
  return (
    <ShortDialog
      open
      onOpenChange={(open) => (open ? null : onClose())}
      title="Request a change"
      description="Work pauses until the office decides."
      primaryLabel={action.busy ? "Sending…" : "Send request"}
      primaryDisabled={!ready}
      busy={action.busy}
      onPrimary={() =>
        void action
          .run((idempotencyKey) =>
            workflowApi.mrProposeChangeOrder({
              requestId,
              scopeChange: scope,
              workerDeltaCents: laborCents ?? 0,
              materialsDeltaCents: materialsCents ?? 0,
              reason: reason.trim(),
              expectedVersion: view.row_version,
              idempotencyKey,
            }),
          )
          .then((ok) => (ok ? onClose() : undefined))
      }
    >
      <TextField label="What changed" value={scope} onChange={setScope} multiline required />
      <MoneyField label="Extra labor" value={labor} onChange={setLabor} allowNegative hint="What you'd add to your price." />
      <MoneyField label="Extra materials" value={materials} onChange={setMaterials} allowNegative />
      <TextField label="Why" value={reason} onChange={setReason} required />
      <ActionError action={action} />
    </ShortDialog>
  );
}

// ── Completion sheet ───────────────────────────────────────────────

type LineDraft = { key: number; kind: "labor" | "materials" | "trip"; description: string; amount: string };

const LINE_KINDS: { value: LineDraft["kind"]; label: string }[] = [
  { value: "labor", label: "Labor" },
  { value: "materials", label: "Materials" },
  { value: "trip", label: "Trip" },
];

/** Final lines as `p_final_lines`, or null when any amount is unreadable. */
export function finalLinesFrom(drafts: readonly LineDraft[]): WorkflowPriceLine[] | null {
  const lines: WorkflowPriceLine[] = [];
  for (const d of drafts) {
    if (!d.amount.trim() && !d.description.trim()) continue;
    const cents = parseMoney(d.amount);
    if (cents === null) return null;
    lines.push({ kind: d.kind, description: d.description.trim() || null, amount_cents: cents });
  }
  return lines;
}

/** Money in a note the tenant reads: "$120", "USD 120", "120 dollars", "120.50". The UI warns (contract: notes are money-free). */
export function looksLikeMoney(text: string): boolean {
  return /[$€£]\s*\d|\d\s*[$€£]|\b(usd|us\$)\s?\d|\d\s?(usd|bucks)\b|\b\d+\.\d{2}\b|\bdollars?\b/i.test(text);
}

function CompleteSheet({
  requestId,
  context,
  view,
  agreedCents,
  completion,
  onClose,
  onChanged,
}: {
  requestId: number;
  context: string;
  view: WorkerWorkflowView;
  agreedCents: number | null;
  completion?: WorkerCompletionKit;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const [notes, setNotes] = useState("");
  const [differs, setDiffers] = useState(false);
  const [drafts, setDrafts] = useState<LineDraft[]>([{ key: 1, kind: "labor", description: "", amount: "" }]);
  const action = useWorkflowAction(`mr_mark_work_complete:${requestId}:${view.row_version}`, "worker", onChanged);
  const notesId = useId();
  const photoHeadingId = useId();
  const need = completion?.need ?? "none";
  const hint = completionPhotoHint(need);
  const lines = differs ? finalLinesFrom(drafts) : [];
  const finalCents = lines && lines.length > 0 ? sumCents(lines.map((l) => l.amount_cents)) : null;
  const ready = Boolean(notes.trim()) && need === "none" && !completion?.uploading && lines !== null && (!differs || (lines?.length ?? 0) > 0);

  return (
    <Dialog open onOpenChange={(open) => (open ? null : onClose())}>
      <DialogContent className="max-w-[520px] max-md:fixed max-md:inset-0 max-md:max-w-none max-md:overflow-y-auto max-md:rounded-none">
        <DialogHeader>
          <DialogTitle>Mark complete</DialogTitle>
          <DialogDescription>{context || "Tell the office what you did."}</DialogDescription>
        </DialogHeader>
        <form
          className="grid gap-5"
          onSubmit={(e) => {
            e.preventDefault();
            if (!ready || action.busy) return;
            void action
              .run((idempotencyKey) =>
                workflowApi.mrMarkWorkComplete({
                  requestId,
                  notes,
                  finalLines: differs && lines && lines.length > 0 ? lines : null,
                  expectedVersion: view.row_version,
                  idempotencyKey,
                }),
              )
              .then((ok) => (ok ? onClose() : undefined));
          }}
        >
          {completion ? (
            <section aria-labelledby={photoHeadingId} className="grid gap-2">
              <h3 id={photoHeadingId} className="text-sm font-medium leading-5 text-foreground">
                Photo of the finished work
              </h3>
              {hint ? <Note tone={need === "first" ? "muted" : "warning"}>{hint}</Note> : null}
              <ul className="flex flex-wrap gap-3">
                {completion.proofPhotos.map((photo, index) => (
                  <li key={photo.id}>
                    <div
                      className="relative size-24 overflow-hidden rounded-sm border border-border bg-muted"
                      role="img"
                      aria-label={`Your photo ${index + 1}`}
                    >
                      <PhotoPlaceholder />
                      {photo.url ? <PhotoImage url={photo.url} /> : null}
                    </div>
                  </li>
                ))}
                {completion.pending.map((item) => (
                  <li key={item.key}>
                    {item.status === "uploading" ? (
                      <UploadingTile photo={item} />
                    ) : (
                      <FailedTile
                        label={item.name}
                        previewUrl={item.previewUrl}
                        onRetry={() => completion.onRetryPending(item.key)}
                        onRemove={() => completion.onDiscardPending(item.key)}
                      />
                    )}
                  </li>
                ))}
                {completion.slotsLeft > 0 ? (
                  <li>
                    <AddPhotoTile
                      label="Add photo"
                      uploading={completion.uploading}
                      onFiles={completion.onAddPhotos}
                      testId="complete-photo-input"
                    />
                  </li>
                ) : null}
              </ul>
            </section>
          ) : null}

          <div className="grid gap-1.5">
            <label htmlFor={notesId} className="text-sm font-medium leading-none">
              What fixed it?
            </label>
            <textarea
              id={notesId}
              rows={3}
              className="flex min-h-[5rem] w-full rounded-sm bg-card px-3 py-2 text-sm leading-relaxed text-foreground shadow-edge outline-none"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
            />
            <p className="text-xs leading-4 text-muted-foreground">
              Shown to everyone on this request. Leave prices out: put them in the final cost below.
            </p>
            {looksLikeMoney(notes) ? <Note tone="warning">These notes look like they include a price.</Note> : null}
          </div>

          <FinalCost
            agreedCents={agreedCents}
            differs={differs}
            onDiffersChange={setDiffers}
            drafts={drafts}
            onDraftsChange={setDrafts}
            finalCents={finalCents}
            invalid={lines === null}
          />

          <ActionErrorInSheet action={action} />

          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="ghost"
              size="touch"
              className="w-full md:h-7 md:w-auto md:px-2"
              disabled={action.busy}
              onClick={onClose}
            >
              Cancel
            </Button>
            <Button type="submit" size="touch" className="w-full md:h-7 md:w-auto md:px-2" disabled={!ready || action.busy}>
              {action.busy ? "Saving…" : "Mark complete"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function ActionErrorInSheet({ action }: { action: WorkflowActionState }) {
  return <ActionError action={action} />;
}

function FinalCost({
  agreedCents,
  differs,
  onDiffersChange,
  drafts,
  onDraftsChange,
  finalCents,
  invalid,
}: {
  agreedCents: number | null;
  differs: boolean;
  onDiffersChange: (differs: boolean) => void;
  drafts: LineDraft[];
  onDraftsChange: (drafts: LineDraft[]) => void;
  finalCents: number | null;
  invalid: boolean;
}) {
  const headingId = useId();
  const checkId = useId();
  const update = (key: number, patch: Partial<LineDraft>) =>
    onDraftsChange(drafts.map((d) => (d.key === key ? { ...d, ...patch } : d)));
  const variance = agreedCents != null && finalCents != null ? finalCents - agreedCents : null;
  return (
    <section aria-labelledby={headingId} className="grid gap-3">
      <h3 id={headingId} className="text-sm font-medium leading-5 text-foreground">
        Final cost
      </h3>
      <label htmlFor={checkId} className="flex min-h-11 items-center gap-2 text-sm leading-5 text-foreground md:min-h-0">
        <input
          id={checkId}
          type="checkbox"
          className="size-4"
          checked={differs}
          onChange={(e) => onDiffersChange(e.target.checked)}
        />
        The final cost is different from what was agreed
      </label>
      {differs ? (
        <>
          <ul className="grid gap-3">
            {drafts.map((d, index) => (
              <li key={d.key} className="grid gap-2 rounded-sm bg-muted/60 p-3">
                <div className="flex gap-2">
                  <select
                    aria-label={`Line ${index + 1} kind`}
                    className="h-11 rounded-sm bg-card px-2 text-sm shadow-edge md:h-8"
                    value={d.kind}
                    onChange={(e) => update(d.key, { kind: e.target.value as LineDraft["kind"] })}
                  >
                    {LINE_KINDS.map((k) => (
                      <option key={k.value} value={k.value}>
                        {k.label}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label={`Line ${index + 1} amount`}
                    inputMode="decimal"
                    placeholder="Amount"
                    className="h-11 min-w-0 flex-1 rounded-sm bg-card px-3 text-sm shadow-edge md:h-8"
                    value={d.amount}
                    onChange={(e) => update(d.key, { amount: e.target.value })}
                  />
                  {drafts.length > 1 ? (
                    <Button
                      type="button"
                      variant="ghost"
                      className="h-11 md:h-8"
                      aria-label={`Remove line ${index + 1}`}
                      onClick={() => onDraftsChange(drafts.filter((x) => x.key !== d.key))}
                    >
                      Remove
                    </Button>
                  ) : null}
                </div>
                <input
                  aria-label={`Line ${index + 1} description`}
                  placeholder="What it was for (e.g. replacement cartridge)"
                  className="h-11 w-full rounded-sm bg-card px-3 text-sm shadow-edge md:h-8"
                  value={d.description}
                  onChange={(e) => update(d.key, { description: e.target.value })}
                />
              </li>
            ))}
          </ul>
          <Button
            type="button"
            variant="secondary"
            className="h-11 w-full md:h-8 md:w-auto md:justify-self-start"
            onClick={() =>
              onDraftsChange([...drafts, { key: Math.max(0, ...drafts.map((d) => d.key)) + 1, kind: "materials", description: "", amount: "" }])
            }
          >
            Add a line
          </Button>
          {invalid ? <Note tone="error">Enter each amount like 120 or 120.50.</Note> : null}
        </>
      ) : null}
      <p className="text-sm leading-5 text-foreground" data-testid="final-variance">
        {agreedCents != null ? `Agreed ${money(agreedCents)}` : "Agreed price not shown"}
        {differs && finalCents != null ? ` · Final ${money(finalCents)}` : ""}
        {variance != null && variance !== 0 ? (
          <span className={variance > 0 ? "text-warning" : "text-muted-foreground"}>
            {" "}
            ({variance > 0 ? `${money(variance)} over` : `${money(-variance)} under`})
          </span>
        ) : null}
      </p>
      {variance != null && variance !== 0 ? (
        <p className="text-xs leading-4 text-muted-foreground">
          The office reviews a different final cost before the job is closed. Say why in each line's description.
        </p>
      ) : null}
    </section>
  );
}
