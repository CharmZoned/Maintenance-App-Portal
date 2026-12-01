import { NextActionBanner, type NextActionTone } from "@/components/patterns/next-action-banner";
import type { RequestWorkflowV2, WaitingOn } from "@/lib/maintenance-workflow";
import { nextActionCopy } from "@/lib/workflow-copy";

/**
 * The request page's v2 `nextActionSlot`: `NextActionBanner` from
 * `nextActionCopy(view)` (role-safe copy), plus the actor chip and the
 * deadline the view carries for this viewer.
 */

/** Actor chip words. A tenant / worker only ever waits on the office or the technician (contract §1). */
export function actorLabel(view: Pick<RequestWorkflowV2, "viewer_role" | "waiting_on">, tone: NextActionTone): string {
  if (tone === "act") return "Your turn";
  if (tone === "warn") return "Heads up";
  if (tone === "done") return "Done";
  const waiting: WaitingOn | null = view.waiting_on;
  switch (waiting) {
    case "office":
      return "Office";
    case "worker":
      return view.viewer_role === "admin" ? "Worker" : "Technician";
    case "landlord":
      // Only an admin view can carry `landlord`.
      return view.viewer_role === "admin" ? "Landlord" : "Office";
    case "tenant":
      return view.viewer_role === "admin" ? "Tenant" : "Office";
    default:
      return "Waiting";
  }
}

/** The deadline this viewer should act by, when the view carries one. */
export function deadlineFor(view: RequestWorkflowV2): string | null {
  if (view.viewer_role === "worker" && view.my_action === "respond_offer") return view.my_offer?.expires_at ?? null;
  if (view.viewer_role === "landlord" && (view.my_action === "approve_price" || view.my_action === "ratify_emergency")) {
    return view.my_approval?.expires_at ?? null;
  }
  return null;
}

export function WorkflowNextAction({
  view,
  onCta,
  now,
}: {
  view: RequestWorkflowV2;
  /** Scroll to / focus the card that holds the action. Omitted → no CTA. */
  onCta?: () => void;
  now?: Date;
}) {
  const copy = nextActionCopy(view);
  // The tenant's fix check is its own card with Yes / Still a problem: no second button for it.
  const cta =
    copy.ctaLabel && onCta && !(view.viewer_role === "tenant" && view.my_action === "confirm_fix")
      ? { label: copy.ctaLabel, onClick: onCta }
      : null;
  return (
    <NextActionBanner
      tone={copy.tone}
      title={copy.title}
      detail={copy.detail}
      actor={actorLabel(view, copy.tone)}
      deadline={deadlineFor(view)}
      cta={cta}
      now={now}
    />
  );
}
