/**
 * UI copy for the maintenance workflow v2 "who acts next" codes (contract §1,
 * plan §7 `NextActionBanner`).
 *
 * Role-safety (plan §3 rule 1, decision #12):
 * - Tenant copy never mentions the landlord / owner, a price, an approval,
 *   money or a quote. The tenant only learns that the office or the
 *   technician is on it.
 * - Worker copy never mentions the landlord or owner; approvals are "the office".
 * Both rules are asserted exhaustively in workflow-copy.test.ts.
 */
import type {
  HoldKind,
  MyAction,
  RequestWorkflowV2,
  ViewerRole,
  WaitingOn,
  WorkStage,
  WorkflowMyApproval,
  WorkflowMyOffer,
} from "./maintenance-workflow";

export type NextActionTone = "act" | "wait" | "warn" | "done";

export interface NextActionCopy {
  tone: NextActionTone;
  title: string;
  detail?: string;
  ctaLabel?: string;
}

/**
 * What `nextActionCopy` reads. A full `get_request_workflow` view fits; so does
 * a list row with the codes. `my_offer` / `my_approval` (when present) drive
 * the expired and superseded copy.
 */
export interface NextActionView {
  viewer_role: ViewerRole;
  work_stage: WorkStage;
  my_action: MyAction | null;
  waiting_on: WaitingOn | null;
  hold_kind: HoldKind | null;
  is_emergency: boolean;
  my_offer?: Pick<WorkflowMyOffer, "status"> | null;
  my_approval?: Pick<WorkflowMyApproval, "status" | "kind"> | null;
}

export interface NextActionOptions {
  /**
   * The thing the viewer acted on was replaced (a `SUPERSEDED` error, or an
   * `OFFER_CLOSED` one for a worker). Shown until the refetch lands.
   */
  superseded?: boolean;
  /** The offer / approval the viewer was looking at has expired (`OFFER_CLOSED` on an expired offer). */
  expired?: boolean;
}

// Compile-time: a full v2 view is accepted.
const _viewFits = (v: RequestWorkflowV2): NextActionView => v;
void _viewFits;

// ─────────────────────────────────────────────────────────────────────────────
// Shared states
// ─────────────────────────────────────────────────────────────────────────────

const SUPERSEDED: Record<ViewerRole, NextActionCopy> = {
  tenant: { tone: "warn", title: "This request was just updated", detail: "Showing the latest details." },
  worker: {
    tone: "warn",
    title: "This offer was replaced",
    detail: "The office changed this job. Check the latest details before you respond.",
  },
  landlord: {
    tone: "warn",
    title: "This request was replaced by a newer version",
    detail: "Review the latest version before you decide.",
  },
  admin: { tone: "warn", title: "Someone else just changed this request", detail: "Showing the latest version." },
};

const EXPIRED: Record<ViewerRole, NextActionCopy> = {
  tenant: { tone: "warn", title: "This step timed out", detail: "Our office will follow up with you." },
  worker: {
    tone: "warn",
    title: "This offer expired",
    detail: "It is no longer open. Contact the office if you still want the job.",
  },
  landlord: {
    tone: "warn",
    title: "This approval request expired",
    detail: "The office will send it again if the work is still needed.",
  },
  admin: { tone: "warn", title: "The response window expired", detail: "Re-offer or follow up." },
};

// ─────────────────────────────────────────────────────────────────────────────
// Tenant
// ─────────────────────────────────────────────────────────────────────────────

function tenantWaitingDetail(waiting: WaitingOn | null): string | undefined {
  if (waiting === "worker") return "Your technician is on it.";
  if (waiting === "office") return "Our office is on it.";
  return undefined;
}

function tenantHoldCopy(kind: HoldKind | null): NextActionCopy {
  switch (kind) {
    case "parts":
      return { tone: "wait", title: "Waiting for parts", detail: "Work will continue once the parts arrive." };
    case "access":
      return {
        tone: "warn",
        title: "We need access to finish",
        detail: "Our office will contact you to arrange entry.",
      };
    case "change_order":
      return { tone: "wait", title: "Work is paused", detail: "We're planning the next step of the repair." };
    default:
      return { tone: "wait", title: "Work is paused", detail: "Our office will update you soon." };
  }
}

function tenantCopy(view: NextActionView): NextActionCopy {
  if (view.my_action === "answer_info") {
    return {
      tone: "act",
      title: "We need a few more details",
      detail: "Answer our question so we can move your request forward.",
      ctaLabel: "Answer",
    };
  }
  if (view.my_action === "confirm_fix") {
    return {
      tone: "act",
      title: "Is it fixed?",
      detail: "Let us know whether the problem is solved.",
      ctaLabel: "Check the fix",
    };
  }
  const detail = tenantWaitingDetail(view.waiting_on);
  switch (view.work_stage) {
    case "submitted":
      return { tone: "wait", title: "Request received", detail: "Our office will review it shortly." };
    case "reviewing":
      return { tone: "wait", title: "We're reviewing your request", detail: detail ?? "Our office is on it." };
    case "authorized":
      return { tone: "wait", title: "Getting your visit scheduled", detail: "We'll confirm a time with you soon." };
    case "scheduled":
      return { tone: "wait", title: "Visit scheduled", detail: "A technician will come during the scheduled window." };
    case "in_progress":
      return { tone: "wait", title: "Work in progress", detail: detail ?? "Your technician is on it." };
    case "on_hold":
      return tenantHoldCopy(view.hold_kind);
    case "work_completed":
      return { tone: "done", title: "Work completed", detail: "Thanks for confirming. We're doing a final check." };
    case "closed":
      return { tone: "done", title: "Request closed" };
    case "cancelled":
      return { tone: "done", title: "Request cancelled" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Worker
// ─────────────────────────────────────────────────────────────────────────────

function workerHoldCopy(kind: HoldKind | null): NextActionCopy {
  switch (kind) {
    case "change_order":
      return { tone: "wait", title: "Change order with the office", detail: "Work is blocked until the office decides." };
    case "parts":
      return { tone: "wait", title: "On hold: waiting for parts" };
    case "access":
      return { tone: "wait", title: "On hold: waiting for access" };
    default:
      return { tone: "wait", title: "On hold" };
  }
}

function workerCopy(view: NextActionView): NextActionCopy {
  switch (view.my_action) {
    case "respond_offer":
      return {
        tone: "act",
        title: "New job offer",
        detail: "Accept, counter, decline or ask a question.",
        ctaLabel: "Review offer",
      };
    case "answer_info":
      return { tone: "act", title: "The office asked a question", ctaLabel: "Reply" };
    case "start_work":
      return { tone: "act", title: "Start work when you arrive", ctaLabel: "Start work" };
    case "complete_work":
      return {
        tone: "act",
        title: "Mark the job complete when you're done",
        detail: "Add notes and a photo of the finished work.",
        ctaLabel: "Mark complete",
      };
    case "resume_work":
      return { ...workerHoldCopy(view.hold_kind), tone: "act", ctaLabel: "Resume work" };
    default:
      break;
  }
  switch (view.work_stage) {
    case "submitted":
    case "reviewing":
      return {
        tone: "wait",
        title: "Waiting for the office",
        detail: "The office will confirm before you start.",
      };
    case "authorized":
      return { tone: "wait", title: "You're assigned", detail: "Waiting for the office to schedule the visit." };
    case "scheduled":
      return { tone: "wait", title: "Visit scheduled" };
    case "in_progress":
      return { tone: "wait", title: "Work in progress" };
    case "on_hold":
      return workerHoldCopy(view.hold_kind);
    case "work_completed":
      return { tone: "done", title: "Submitted", detail: "The office will verify the work." };
    case "closed":
      return { tone: "done", title: "Job closed" };
    case "cancelled":
      return { tone: "done", title: "Job cancelled" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Landlord
// ─────────────────────────────────────────────────────────────────────────────

function landlordCopy(view: NextActionView): NextActionCopy {
  switch (view.my_action) {
    case "approve_price": {
      const reapproval = view.my_approval?.kind === "change_order";
      return {
        tone: "act",
        title: reapproval ? "A price change needs your approval" : "A repair price needs your approval",
        detail: "Approve, reject, ask a question or request a different price.",
        ctaLabel: "Review price",
      };
    }
    case "ratify_emergency":
      return {
        tone: "act",
        title: "Emergency work needs your review",
        detail: "We made the property safe right away. Please ratify or dispute it.",
        ctaLabel: "Review",
      };
    case "answer_info":
      return { tone: "act", title: "The office asked a question", ctaLabel: "Reply" };
    default:
      break;
  }
  switch (view.work_stage) {
    case "submitted":
      return { tone: "wait", title: "New request", detail: "The office is reviewing it." };
    case "reviewing":
      return { tone: "wait", title: "The office is preparing a price" };
    case "authorized":
      return { tone: "wait", title: "Approved", detail: "The office is scheduling the visit." };
    case "scheduled":
      return { tone: "wait", title: "Visit scheduled" };
    case "in_progress":
      return { tone: "wait", title: "Work in progress" };
    case "on_hold":
      return view.hold_kind === "change_order"
        ? { tone: "wait", title: "On hold", detail: "The office is reviewing a change to the job." }
        : { tone: "wait", title: "On hold" };
    case "work_completed":
      return { tone: "wait", title: "Work completed", detail: "The office is verifying the work." };
    case "closed":
      return { tone: "done", title: "Request closed" };
    case "cancelled":
      return { tone: "done", title: "Request cancelled" };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Admin
// ─────────────────────────────────────────────────────────────────────────────

const ADMIN_ACTIONS: Partial<Record<MyAction, NextActionCopy>> = {
  triage: { tone: "act", title: "Triage this request", ctaLabel: "Triage" },
  price_and_offer: { tone: "act", title: "Price the job and offer it to a worker", ctaLabel: "Create offer" },
  review_worker_response: { tone: "act", title: "The worker responded to the offer", ctaLabel: "Review response" },
  review_landlord_response: { tone: "act", title: "The landlord responded", ctaLabel: "Review response" },
  schedule_visit: { tone: "act", title: "Schedule the visit", ctaLabel: "Schedule" },
  review_change_order: { tone: "act", title: "Review the change order", ctaLabel: "Review change order" },
  resolve_hold: { tone: "act", title: "Resolve the hold", ctaLabel: "Review hold" },
  verify_completion: { tone: "act", title: "Verify the work and close", ctaLabel: "Verify & close" },
  start_work: { tone: "act", title: "Start the work", ctaLabel: "Start work" },
};

const ADMIN_WAITING: Record<WaitingOn, string> = {
  office: "Waiting for the office",
  worker: "Waiting for the worker",
  landlord: "Waiting for the landlord",
  tenant: "Waiting for the tenant",
};

function adminCopy(view: NextActionView): NextActionCopy {
  const action = view.my_action ? ADMIN_ACTIONS[view.my_action] : undefined;
  const emergency = view.is_emergency ? "Emergency authorization is active." : undefined;
  if (action) return emergency ? { ...action, detail: action.detail ?? emergency } : action;
  if (view.work_stage === "closed") return { tone: "done", title: "Closed" };
  if (view.work_stage === "cancelled") return { tone: "done", title: "Cancelled" };
  if (view.waiting_on) return { tone: "wait", title: ADMIN_WAITING[view.waiting_on], detail: emergency };
  return { tone: "wait", title: stageLabel(view.work_stage, "admin"), detail: emergency };
}

// ─────────────────────────────────────────────────────────────────────────────
// Entry points
// ─────────────────────────────────────────────────────────────────────────────

const EXPIRED_STATUSES = new Set(["expired"]);
const SUPERSEDED_STATUSES = new Set(["superseded", "withdrawn"]);

function closedStateOf(view: NextActionView): "expired" | "superseded" | null {
  // Only when there is nothing for the viewer to do: a newer open offer or
  // approval would have given them an action.
  if (view.my_action !== null) return null;
  const status =
    view.viewer_role === "worker" ? view.my_offer?.status : view.viewer_role === "landlord" ? view.my_approval?.status : undefined;
  if (!status) return null;
  if (EXPIRED_STATUSES.has(status)) return "expired";
  if (SUPERSEDED_STATUSES.has(status)) return "superseded";
  return null;
}

/** The banner copy for a viewer: tone, one-line title, optional detail and CTA label. */
export function nextActionCopy(view: NextActionView, opts: NextActionOptions = {}): NextActionCopy {
  const role = view.viewer_role;
  if (opts.superseded) return SUPERSEDED[role];
  if (opts.expired) return EXPIRED[role];
  const closed = closedStateOf(view);
  if (closed === "expired") return EXPIRED[role];
  if (closed === "superseded") return SUPERSEDED[role];
  switch (role) {
    case "tenant":
      return tenantCopy(view);
    case "worker":
      return workerCopy(view);
    case "landlord":
      return landlordCopy(view);
    case "admin":
      return adminCopy(view);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Stage labels
// ─────────────────────────────────────────────────────────────────────────────

/** The tenant tracker stepper (plan §7). */
export const TENANT_STEPS = ["Reported", "Reviewing", "Scheduled", "In progress", "Completed", "Your check"] as const;
export type TenantStep = (typeof TENANT_STEPS)[number];

const TENANT_LABELS: Record<WorkStage, string> = {
  submitted: "Reported",
  reviewing: "Reviewing",
  // The tenant never learns about the approval step: authorized is still "Reviewing".
  authorized: "Reviewing",
  scheduled: "Scheduled",
  in_progress: "In progress",
  on_hold: "On hold",
  work_completed: "Completed",
  closed: "Closed",
  cancelled: "Cancelled",
};

const WORKER_LABELS: Record<WorkStage, string> = {
  submitted: "New",
  reviewing: "Offer",
  authorized: "Assigned",
  scheduled: "Scheduled",
  in_progress: "In progress",
  on_hold: "On hold",
  work_completed: "Submitted",
  closed: "Closed",
  cancelled: "Cancelled",
};

const LANDLORD_LABELS: Record<WorkStage, string> = {
  submitted: "New",
  reviewing: "Reviewing",
  authorized: "Approved",
  scheduled: "Scheduled",
  in_progress: "In progress",
  on_hold: "On hold",
  work_completed: "Work completed",
  closed: "Closed",
  cancelled: "Cancelled",
};

const ADMIN_LABELS: Record<WorkStage, string> = {
  submitted: "New",
  reviewing: "Reviewing",
  authorized: "Authorized",
  scheduled: "Scheduled",
  in_progress: "In progress",
  on_hold: "On hold",
  work_completed: "Work completed",
  closed: "Closed",
  cancelled: "Cancelled",
};

const LABELS: Record<ViewerRole, Record<WorkStage, string>> = {
  tenant: TENANT_LABELS,
  worker: WORKER_LABELS,
  landlord: LANDLORD_LABELS,
  admin: ADMIN_LABELS,
};

/** A short, role-appropriate label for a stage (status chips, list rows). */
export function stageLabel(stage: WorkStage, role: ViewerRole): string {
  return LABELS[role][stage];
}

export type StepState = "done" | "current" | "upcoming";

export interface TenantStepper {
  steps: { label: TenantStep; state: StepState }[];
  /** Cancelled requests show the stepper greyed out with a "Cancelled" note. */
  cancelled: boolean;
  /** On hold: the current step is "In progress", shown paused. */
  paused: boolean;
}

const TENANT_STEP_INDEX: Record<WorkStage, number> = {
  submitted: 0,
  reviewing: 1,
  authorized: 1,
  scheduled: 2,
  in_progress: 3,
  on_hold: 3,
  work_completed: 5,
  closed: 6,
  cancelled: -1,
};

/**
 * The tenant stepper. `work_completed` makes "Your check" current (the fix
 * check is the tenant's step); `closed` marks every step done.
 */
export function tenantStepper(stage: WorkStage): TenantStepper {
  const at = TENANT_STEP_INDEX[stage];
  return {
    steps: TENANT_STEPS.map((label, i) => ({
      label,
      state: at < 0 ? "upcoming" : i < at ? "done" : i === at ? "current" : "upcoming",
    })),
    cancelled: stage === "cancelled",
    paused: stage === "on_hold",
  };
}
