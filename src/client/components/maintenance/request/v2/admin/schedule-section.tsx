/**
 * Scheduling (decision #7: admins schedule): `schedule_visit` shows the
 * window picker inline; a scheduled visit gets "Reschedule" in a short
 * dialog. Both call `mr_schedule_visit` with the window from
 * `VisitWindowFields` (same rules as today: end after start).
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { formatVisit, visitChoiceFrom, type VisitChoice } from "@/lib/request-status";
import { VisitWindowFields, visitPatchFor } from "../../../visit-window-fields";
import { useAdminAction, type AdminPanelContext, type AdminAction } from "./admin-action";
import { ActionError, PanelSection, TOUCH_BUTTON } from "./admin-ui";
import { ConfirmActionDialog } from "./confirm-action-dialog";

function initialChoice(ctx: AdminPanelContext): VisitChoice {
  const visit = ctx.view.visit;
  return visitChoiceFrom({
    scheduled_at: visit?.window_start ?? null,
    scheduled_end_at: visit?.window_end ?? null,
    status: "scheduled",
    assigned_staff_id: ctx.order.assigned_staff_id ?? 0,
  });
}

function schedule(ctx: AdminPanelContext, action: AdminAction, choice: VisitChoice, success: string) {
  const patch = visitPatchFor(choice);
  if (!patch) return Promise.resolve(false);
  return action.run(
    (guard) =>
      ctx.api.mrScheduleVisit({
        ...guard,
        requestId: ctx.requestId,
        windowStart: patch.scheduled_at,
        windowEnd: patch.scheduled_end_at,
      }),
    success,
  );
}

export function ScheduleSection({ ctx }: { ctx: AdminPanelContext }) {
  const [choice, setChoice] = useState<VisitChoice>(() => initialChoice(ctx));
  const action = useAdminAction(ctx, "schedule-visit");
  return (
    <PanelSection title="Schedule the visit" description="The worker and tenant are told the window.">
      <form
        className="flex flex-col gap-3"
        onSubmit={(e) => {
          e.preventDefault();
          void schedule(ctx, action, choice, "Visit scheduled.");
        }}
      >
        <VisitWindowFields value={choice} onChange={setChoice} idPrefix="v2-schedule" />
        <ActionError failure={action.failure} onReload={() => void ctx.onChanged()} />
        <Button type="submit" size="touch" className={TOUCH_BUTTON} disabled={action.busy || !visitPatchFor(choice)}>
          {action.busy ? "Scheduling…" : "Schedule visit"}
        </Button>
      </form>
    </PanelSection>
  );
}

export function RescheduleButton({ ctx }: { ctx: AdminPanelContext }) {
  const [open, setOpen] = useState(false);
  const [choice, setChoice] = useState<VisitChoice>(() => initialChoice(ctx));
  const action = useAdminAction(ctx, "reschedule-visit");
  const visit = ctx.view.visit;
  const current = visit
    ? formatVisit({ scheduled_at: visit.window_start, scheduled_end_at: visit.window_end, status: "scheduled", assigned_staff_id: 0 })
    : null;
  return (
    <>
      <Button
        variant="secondary"
        size="touch"
        className={TOUCH_BUTTON}
        onClick={() => {
          setChoice(initialChoice(ctx));
          setOpen(true);
        }}
      >
        Reschedule
      </Button>
      <ConfirmActionDialog
        open={open}
        onOpenChange={setOpen}
        title="Reschedule the visit"
        description={current ? `Now: ${current}.` : "Pick the new window."}
        primaryLabel="Reschedule"
        primaryDisabled={!visitPatchFor(choice)}
        busy={action.busy}
        failure={action.failure}
        onReload={() => void ctx.onChanged()}
        onConfirm={async () => {
          const ok = await schedule(ctx, action, choice, "Visit rescheduled.");
          if (ok) setOpen(false);
        }}
      >
        <VisitWindowFields value={choice} onChange={setChoice} idPrefix="v2-reschedule" />
      </ConfirmActionDialog>
    </>
  );
}
