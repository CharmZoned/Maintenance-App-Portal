import { useState } from "react";
import { Check } from "lucide-react";
import { Button } from "@/components/ui/button";
import { workflowApi, type TenantWorkflowView } from "@/lib/maintenance-workflow";
import { cn } from "@/lib/utils";
import { tenantStepper } from "@/lib/workflow-copy";
import { ShortDialog } from "../dialogs/short-dialog";
import type { TenantPanelProps } from "./types";
import { useWorkflowAction } from "./use-workflow-action";
import { ProvideInfoBox } from "./provide-info-box";
import { ActionError, Fact, PanelCard, TextField, useNow, visitText } from "./workflow-ui";

/**
 * Tenant progress card (plan §7 tenant rows; contract §1 tenant column).
 *
 * The stepper Reported → Reviewing → Scheduled → In progress → Completed →
 * Your check (`tenantStepper`), a "who's on it" line from `waiting_on`
 * (office or technician, never anyone else), the visit window, the answer box
 * when the office asked the tenant something, and Withdraw while the request
 * is still submitted / reviewing (`mr_cancel` with `tenant_withdrew`).
 *
 * Role safety (decisions #12, #13): no money, no price, no approval step and
 * no mention of the property owner anywhere; the technician's name only once
 * the work is authorized. Tests scan the markup for every stage.
 */

export type TenantProgressPanelProps = TenantPanelProps & {
  /** The assigned technician's name; shown only once the work is authorized. */
  workerName?: string | null;
  now?: Date;
};

/** Stages after authorization, when the technician's name may be shown (decision #13). */
const NAMED_STAGES = new Set<TenantWorkflowView["work_stage"]>([
  "authorized",
  "scheduled",
  "in_progress",
  "on_hold",
  "work_completed",
  "closed",
]);

export function tenantWhoLine(view: TenantWorkflowView, workerName?: string | null): string | null {
  const name = NAMED_STAGES.has(view.work_stage) ? workerName?.trim() : "";
  if (view.waiting_on === "worker") return name ? `${name}, your technician, is on it.` : "Your technician is on it.";
  if (view.waiting_on === "office") return "Our office is on it.";
  return null;
}

export function TenantProgressPanel({ requestId, view, onChanged, workerName, now: fixedNow }: TenantProgressPanelProps) {
  const now = useNow(fixedNow);
  const stepper = tenantStepper(view.work_stage);
  const who = tenantWhoLine(view, workerName);
  const visit = view.work_stage === "scheduled" || view.work_stage === "authorized" ? visitText(view.visit, now) : "";
  const canWithdraw = view.work_stage === "submitted" || view.work_stage === "reviewing";
  const [withdrawing, setWithdrawing] = useState(false);
  const showName = NAMED_STAGES.has(view.work_stage) && workerName?.trim();

  return (
    <PanelCard
      title="Progress"
      chip={stepper.cancelled ? { label: "Cancelled", tone: "muted" } : stepper.paused ? { label: "Paused", tone: "warning" } : null}
    >
      <ol className={cn("flex flex-col gap-0", stepper.cancelled && "opacity-60")} aria-label="Request progress">
        {stepper.steps.map((step, i) => (
          <li
            key={step.label}
            aria-current={step.state === "current" ? "step" : undefined}
            className="relative flex min-h-9 items-start gap-3 pb-2 last:pb-0"
          >
            {i < stepper.steps.length - 1 ? (
              <span
                aria-hidden
                className={cn("absolute left-[11px] top-6 h-[calc(100%-1rem)] w-px", step.state === "done" ? "bg-brand" : "bg-border")}
              />
            ) : null}
            <span
              aria-hidden
              className={cn(
                "relative z-10 flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                step.state === "done" && "bg-brand text-on-brand",
                step.state === "current" && "bg-brand-tint text-brand-text ring-2 ring-brand",
                step.state === "upcoming" && "bg-muted text-muted-foreground",
              )}
            >
              {step.state === "done" ? <Check className="size-3.5" /> : i + 1}
            </span>
            <span className="pt-0.5 text-sm leading-5">
              <span className={cn(step.state === "upcoming" ? "text-muted-foreground" : "font-medium text-foreground")}>
                {step.label}
              </span>
              <span className="sr-only">
                {step.state === "done" ? " (done)" : step.state === "current" ? " (current step)" : ""}
              </span>
              {step.state === "current" && stepper.paused ? (
                <span className="block text-muted-foreground">Paused for now</span>
              ) : null}
            </span>
          </li>
        ))}
      </ol>
      {stepper.cancelled ? <p className="text-sm leading-5 text-muted-foreground">This request was cancelled.</p> : null}

      {who ? <p className="text-sm font-medium leading-5 text-foreground">{who}</p> : null}
      {showName && !who ? <Fact label="Your technician">{workerName!.trim()}</Fact> : null}
      {visit ? <Fact label="Visit">{visit}</Fact> : null}

      {view.my_action === "answer_info" ? (
        <ProvideInfoBox requestId={requestId} rowVersion={view.row_version} role="tenant" onChanged={onChanged} />
      ) : null}

      {canWithdraw ? (
        <Button variant="ghost" className="h-11 w-full md:h-8" onClick={() => setWithdrawing(true)}>
          Withdraw request
        </Button>
      ) : null}
      {withdrawing ? (
        <WithdrawDialog requestId={requestId} view={view} onClose={() => setWithdrawing(false)} onChanged={onChanged} />
      ) : null}
    </PanelCard>
  );
}

function WithdrawDialog({
  requestId,
  view,
  onClose,
  onChanged,
}: {
  requestId: number;
  view: TenantWorkflowView;
  onClose: () => void;
  onChanged: () => void | Promise<void>;
}) {
  const [note, setNote] = useState("");
  const action = useWorkflowAction(`mr_cancel:${requestId}:tenant_withdrew:${view.row_version}`, "tenant", onChanged);
  return (
    <ShortDialog
      open
      onOpenChange={(o) => (o ? null : onClose())}
      title="Withdraw this request?"
      description="We'll stop work on it. You can report the problem again any time."
      primaryLabel={action.busy ? "Withdrawing…" : "Withdraw request"}
      busy={action.busy}
      onPrimary={() =>
        void action
          .run((idempotencyKey) =>
            workflowApi.mrCancel({
              requestId,
              cancelCode: "tenant_withdrew",
              note: note.trim() || null,
              expectedVersion: view.row_version,
              idempotencyKey,
            }),
          )
          .then((ok) => (ok ? onClose() : undefined))
      }
    >
      <TextField label="Why" value={note} onChange={setNote} multiline />
      <ActionError action={action} />
    </ShortDialog>
  );
}
