import type { ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { RequestStatus } from "@/lib/request-status";
import type { RequestViewerRole } from "@/lib/request-timeline";
import type { WorkOrderStatus } from "@/types";
import {
  RequestStatusMenu,
  WORKER_ACTION_LABEL,
  WORKER_ACTION_TARGET,
  workerPrimaryAction,
} from "./request-actions-panel";
import { RequestComposer, type RequestTimelineComposer } from "./request-timeline";
import type { RequestSectionVisibility } from "./role-visibility";

/**
 * Phone sticky bottom (spec §4): the message box (staff and tenant), then one
 * full-width primary (admin and worker). Landlord: nothing sticky.
 */
export function PhoneActionBar({
  role,
  visibility,
  status,
  dbStatus,
  composer,
  busy,
  onAssign,
  onChangeStatus,
  onAcceptJob,
}: {
  role: RequestViewerRole;
  visibility: RequestSectionVisibility;
  status: RequestStatus;
  /** Stored status: the Change status menu ticks this, not the display label. */
  dbStatus: WorkOrderStatus;
  /** Phone: the message box sits in this sticky bar, above the primary action. */
  composer: RequestTimelineComposer | null;
  busy: boolean;
  onAssign?: () => void;
  onChangeStatus?: (next: WorkOrderStatus) => void;
  onAcceptJob?: () => void;
}) {
  let control: ReactNode = null;
  if (visibility.changeStatus) {
    control =
      status === "New" && onAssign ? (
        <Button size="touch" className="w-full" disabled={busy} onClick={onAssign}>
          Assign Technician and Schedule Visit
        </Button>
      ) : (
        <RequestStatusMenu current={dbStatus} disabled={busy} onChangeStatus={onChangeStatus}>
          <Button size="touch" className="w-full" disabled={busy}>
            Change status
            <ChevronDown aria-hidden />
          </Button>
        </RequestStatusMenu>
      );
  } else if (visibility.workerStatusActions && role === "maintenance") {
    const primary = workerPrimaryAction(status);
    if (status === "New" && onAcceptJob) {
      control = (
        <Button size="touch" className="w-full" disabled={busy} onClick={onAcceptJob}>
          Accept job
        </Button>
      );
    } else if (primary) {
      control = (
        <Button
          size="touch"
          className="w-full"
          disabled={busy || !onChangeStatus}
          onClick={() => onChangeStatus?.(WORKER_ACTION_TARGET[primary])}
        >
          {WORKER_ACTION_LABEL[primary]}
        </Button>
      );
    }
  }
  if (!control && !composer) return null;
  return (
    <div className="sticky bottom-0 z-20 -mx-4 -mb-6 flex flex-col gap-3 border-t border-border bg-background px-4 pb-[calc(0.75rem+env(safe-area-inset-bottom))] pt-3 md:hidden">
      {composer ? <RequestComposer composer={composer} variant="bar" /> : null}
      {control}
    </div>
  );
}
