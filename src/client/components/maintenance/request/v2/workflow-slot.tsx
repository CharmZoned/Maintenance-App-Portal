import type { RequestWorkflowV2 } from "@/lib/maintenance-workflow";
import type { WorkOrder } from "@/types";
import { AdminWorkflowPanel } from "./admin/admin-workflow-panel";
import { LandlordApprovalPanel } from "./landlord-approval-panel";
import { RequestOfficeThreads } from "./office-threads";
import { TenantProgressPanel } from "./tenant-progress-panel";
import { WorkerOfferPanel, type WorkerCompletionKit } from "./worker-offer-panel";

/** The id the next-action banner's CTA scrolls to and focuses. */
export const WORKFLOW_SLOT_ID = "request-workflow";

export interface WorkflowSlotProps {
  requestId: number;
  order: WorkOrder;
  view: RequestWorkflowV2;
  onChanged: () => void | Promise<void>;
  /** Worker: the page's completion-photo state (Mark complete sheet). */
  completion?: WorkerCompletionKit;
  /** Tenant: the technician's name, shown only once authorized. */
  workerName?: string | null;
  now?: Date;
}

/**
 * The v2 card at the top of the request page's side column (plan §7), one per
 * viewer role as the SERVER reports it (`view.viewer_role`), so a page role
 * and a view can never disagree about what money may show.
 */
export function WorkflowSlot({ requestId, order, view, onChanged, completion, workerName, now }: WorkflowSlotProps) {
  let panel;
  switch (view.viewer_role) {
    case "admin":
      panel = <AdminWorkflowPanel requestId={requestId} order={order} view={view} onChanged={onChanged} />;
      break;
    case "worker":
      panel = (
        <WorkerOfferPanel
          requestId={requestId}
          order={order}
          view={view}
          onChanged={onChanged}
          completion={completion}
          now={now}
        />
      );
      break;
    case "landlord":
      panel = <LandlordApprovalPanel requestId={requestId} order={order} view={view} onChanged={onChanged} now={now} />;
      break;
    case "tenant":
      panel = (
        <TenantProgressPanel
          requestId={requestId}
          order={order}
          view={view}
          onChanged={onChanged}
          workerName={workerName}
          now={now}
        />
      );
      break;
  }
  return (
    <div id={WORKFLOW_SLOT_ID} tabIndex={-1} className="flex min-w-0 flex-col gap-4 outline-none md:gap-6">
      {panel}
      {/* W3: request-linked private office threads (admin, worker on the job/offer, owner). */}
      <RequestOfficeThreads requestId={requestId} order={order} view={view} />
    </div>
  );
}
