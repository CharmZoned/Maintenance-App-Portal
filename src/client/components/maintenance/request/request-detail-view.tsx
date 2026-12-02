import { useMemo, type ReactNode } from "react";
import { ChevronLeft, MessageSquare } from "lucide-react";
import { LandlordPortalTitle } from "@/components/landlord";
import { PageShell } from "@/components/page-shell";
import { Button } from "@/components/ui/button";
import type { StaffMember } from "@/lib/data";
import {
  formatActivityStamp,
  requestDayInSentence,
  priorityLevel,
  inProgressSince,
  requestNextStep,
  toRequestStatus,
} from "@/lib/request-status";
import { isReportedByOther } from "@/lib/request-reporters";
import { buildTimeline, type RequestViewerRole } from "@/lib/request-timeline";
import type {
  MaintenanceComment,
  MaintenancePhoto,
  MaintenanceStatusEvent,
  WorkOrder,
  WorkOrderStatus,
} from "@/types";
import { MAX_MAINTENANCE_PHOTOS, photoSlotsLeft } from "../work-order-status";
import { completionPhotoSince } from "./completion-proof";
import { PhoneActionBar } from "./phone-action-bar";
import type { PendingPhoto } from "./photo-tiles";
import { RequestActionsPanel } from "./request-actions-panel";
import { RequestDetailsCard } from "./request-details-card";
import {
  assigneeName,
  dayStamp,
  personName,
  photoAuthor,
  placeLabel,
  requestNumberLabel,
  staffById,
  workerHoldsJob,
} from "./request-helpers";
import { RequestHeader } from "./request-header";
import { costLabelFor, landlordBilledLabel } from "./request-money";
import { RequestPhotosCard } from "./request-photos-card";
import { RequestTimeline, type RequestTimelineComposer } from "./request-timeline";
import { backLinkFor, sectionsForRequest, type RequestSectionVisibility } from "./role-visibility";
import { TenantFixCheck, tenantFixState, tenantFixSummary } from "./tenant-fix-check";

/**
 * THE request page (route /maintenance/:id) for admin, worker (`maintenance`),
 * tenant and landlord. Follows the admin desktop frame of Figma
 * "UPGRADED — Request" (25:987) and shows / hides parts by role through
 * sectionsForRole() (spec §2.6). There is no per-role layout any more: the
 * tenant's narrow "Updates" card and the landlord's separate shell are retired.
 *
 * Layout: header title = request title with "#MR-…" beside it; content = request
 * head (back link, summary line, location line), then a two-column grid on
 * desktop (Details / Photos / Timeline | Actions). Roles without an actions
 * panel keep the same grid with an empty right track. Tablet: one column with
 * Actions before Details. Phone: one column, actions last, sticky primary bar.
 *
 * Landlord conversation lives in the shared Timeline (tenant_visible comments
 * + composer), not a separate card.
 *
 * This file is the view only (data in → markup out). The container that
 * loads the request and runs the mutations is RequestDetailPage
 * (../request-detail-page.tsx), with use-request-detail / use-request-actions
 * and the dialogs in ./dialogs.
 */

/**
 * Landlord toolbar title (#101): breadcrumb on desktop, request number on phone.
 * Matches LandlordRequestShell from the pre-unify landlord detail page.
 */
export function landlordRequestShellTitle(requestNumber?: string) {
  const crumb = requestNumber
    ? `Landlord portal / Maintenance / ${requestNumber}`
    : "Landlord portal / Maintenance";
  return <LandlordPortalTitle crumb={crumb} mobileLabel={requestNumber ?? "Maintenance"} />;
}

/**
 * `node`, then `slot` when one is given. The slot shares `node`'s place rather
 * than adding a sibling, so an unset slot leaves the element tree (and the
 * ids React derives from it) exactly as it was.
 */
function withSlotAfter(node: ReactNode, slot: ReactNode): ReactNode {
  if (slot == null || typeof slot === "boolean") return node;
  return (
    <>
      {node}
      {slot}
    </>
  );
}

export interface RequestDetailViewProps {
  role: RequestViewerRole;
  order: WorkOrder;
  photos: MaintenancePhoto[];
  comments: MaintenanceComment[];
  history: MaintenanceStatusEvent[];
  staff: StaffMember[];
  viewerStaffId?: number | null;
  viewerTenantId?: number | null;
  /** The viewer's auth user id: their own status changes read "You". */
  viewerUserId?: string | null;
  /** Auth user id → real name, for status changes (history `changed_by_user_id`). */
  nameForUserId?: (userId: string) => string | null | undefined;
  /** Staff id of the only admin login, for admin messages without an author_staff_id. */
  soleAdminStaffId?: number | null;
  busy?: boolean;
  uploading?: boolean;
  posting?: boolean;
  /** Photos are fetched on their own: a failure shows in the Photos card only. */
  photosError?: string | null;
  onRetryPhotos?: () => void;
  onBack: () => void;
  onAssign?: () => void;
  onChangeStatus?: (next: WorkOrderStatus) => void;
  onEditVendor?: () => void;
  onEditCost?: () => void;
  onEdit?: () => void;
  onDelete?: () => void;
  onAddPhotos?: (files: File[]) => void;
  /** This session's uploads in flight or failed (Photos card "Upload failed — Retry"). */
  pendingPhotos?: PendingPhoto[];
  onRetryPendingPhoto?: (key: string) => void;
  onDiscardPendingPhoto?: (key: string) => void;
  /** Saved photo whose file never arrived: may the viewer upload it again? */
  canRetryMissingPhoto?: (photo: MaintenancePhoto) => boolean;
  onRetryMissingPhoto?: (photo: MaintenancePhoto, file: File) => void;
  onSend?: (body: string, internal: boolean) => void | Promise<void>;
  /** Admin: Reopen on the completed strip. */
  onReopen?: () => void;
  /** Worker: accept a job offered to the pool (FEATURES.workerSelfClaim only). */
  onAcceptJob?: () => void;
  /** Worker: hand a job they hold back to the office (FEATURES.workerSelfClaim only). */
  onReleaseJob?: () => void;
  /** Tenant, completed request: "Yes, it's fixed". */
  onConfirmFixed?: () => void;
  /** Tenant, completed request: "Still a problem" (opens the note dialog). */
  onStillProblem?: () => void;
  /** Landlord: "Message the office about this request". */
  onMessageOffice?: () => void;
  /** Back label when the page was opened from somewhere else (`?from=`). */
  backLabel?: string;
  /** Landlord display name when a tenant views a landlord-filed request (D3). */
  reporterName?: string | null;
  /** Extension slot under the request header (v2: the next-action banner); renders nothing when unset. */
  nextActionSlot?: ReactNode;
  /** Extension slot at the top of the side (actions) column (v2: offer / approval cards); renders nothing when unset. */
  workflowSlot?: ReactNode;
  /**
   * The request runs maintenance workflow v2: the legacy controls the v2 cards
   * replace are hidden (sectionsForRequest). Unset / false: unchanged v1 page.
   */
  workflowV2?: boolean;
  /** Extra nodes (dialogs, banners) rendered inside the page. */
  children?: ReactNode;
}

/**
 * The loaded request page, data in → markup out (no fetching), so every role's
 * frame can be rendered and tested from plain props.
 */
export function RequestDetailView({
  role,
  order,
  photos,
  comments,
  history,
  staff,
  viewerStaffId = null,
  viewerTenantId = null,
  viewerUserId = null,
  nameForUserId,
  soleAdminStaffId = null,
  busy = false,
  uploading = false,
  posting = false,
  photosError = null,
  onRetryPhotos,
  onBack,
  onAssign,
  onChangeStatus,
  onEditVendor,
  onEditCost,
  onEdit,
  onDelete,
  onAddPhotos,
  pendingPhotos = [],
  onRetryPendingPhoto,
  onDiscardPendingPhoto,
  canRetryMissingPhoto,
  onRetryMissingPhoto,
  onSend,
  onReopen,
  onAcceptJob,
  onReleaseJob,
  onConfirmFixed,
  onStillProblem,
  onMessageOffice,
  backLabel,
  reporterName = null,
  nextActionSlot,
  workflowSlot,
  workflowV2 = false,
  children,
}: RequestDetailViewProps) {
  const roleVisibility = sectionsForRequest(role, { v2: workflowV2 });
  const isWorker = role === "maintenance";
  // A worker who does not hold this job cannot message, add photos, or change its status.
  const outsider = isWorker && !workerHoldsJob(order, viewerStaffId);
  // A tenant viewing a landlord-filed request on their unit sees it view-only (D3).
  const tenantReadOnly = role === "tenant" && isReportedByOther(order);
  const visibility: RequestSectionVisibility =
    outsider || tenantReadOnly
      ? { ...roleVisibility, composer: false, addPhotos: false, internalNotes: false, workerStatusActions: false }
      : roleVisibility;
  const back = { ...backLinkFor(role), ...(backLabel ? { label: backLabel } : {}) };
  const staffMap = useMemo(() => staffById(staff), [staff]);
  const status = toRequestStatus(order);
  const assignee = assigneeName(order, staffMap);
  const assigneeStaff = order.assigned_staff_id != null ? staffMap.get(order.assigned_staff_id) : undefined;
  // The tenant's name stays off a job the worker has not taken.
  const reporter = outsider ? "" : personName(order.tenant_first_name, order.tenant_last_name);
  const number = requestNumberLabel(order);
  const completed = status === "Completed";
  const fixState = role === "tenant" && !tenantReadOnly ? tenantFixState(order) : null;

  const entries = useMemo(
    () =>
      buildTimeline(
        order,
        history,
        // Read-only viewer: status events only. Landlord sees tenant_visible
        // comments (same thread as tenants); RLS already hides internals.
        role === "viewer" ? [] : comments,
        {
          staffById: staffMap,
          tenantName: reporter || undefined,
          viewerStaffId,
          viewerTenantId,
          viewerUserId,
          nameForUserId,
          soleAdminStaffId,
        },
        role,
      ),
    [
      order,
      history,
      comments,
      staffMap,
      reporter,
      viewerStaffId,
      viewerTenantId,
      viewerUserId,
      nameForUserId,
      soleAdminStaffId,
      role,
    ],
  );
  // "Reported by" uses the same person as the timeline's first entry, so the
  // page never names the reporter two different ways. Landlord-filed requests
  // show the landlord's display name (or "Your landlord" for tenants).
  const reporterLabel = outsider
    ? ""
    : isReportedByOther(order)
      ? reporterName?.trim() || (role === "tenant" ? "Your landlord" : "Landlord")
      : (entries.find((e) => e.kind === "reported")?.actor.name ?? reporter);

  const composer: RequestTimelineComposer | null =
    visibility.composer && !completed && onSend
      ? {
          showInternalToggle: visibility.internalToggle,
          posting,
          onSend,
          // W3 (v2 only): the shared thread is labelled; money warning for all but the tenant.
          ...(workflowV2 ? { sharedThreadNotice: role === "tenant" ? ("label" as const) : ("label_and_warning" as const) } : {}),
        }
      : null;

  const costLabel = costLabelFor(order, visibility.cost);
  const actions = visibility.actionsPanel ? (
    <RequestActionsPanel
      role={role}
      visibility={visibility}
      status={status}
      dbStatus={order.status}
      busy={busy}
      vendorLabel={visibility.vendor ? order.vendor_name?.trim() || null : undefined}
      costLabel={costLabel}
      onAssign={onAssign}
      onChangeStatus={onChangeStatus}
      onEditVendor={onEditVendor}
      onEditCost={onEditCost}
      onEdit={onEdit}
      onDelete={onDelete}
      onAcceptJob={onAcceptJob}
      onReleaseJob={onReleaseJob}
    />
  ) : null;

  // Landlord keeps #101's portal crumb / mobileLabel in the chrome; other roles
  // keep the unified phone back + desktop title treatment from this PR.
  const shellTitle =
    role === "landlord" ? (
      landlordRequestShellTitle(number)
    ) : (
      <>
        {/* Phone (Header / Phone, Type = Back): back icon + parent label. The number sits by the title below. */}
        <span className="flex items-center gap-1 md:hidden">
          <button
            type="button"
            onClick={onBack}
            aria-label={`Back to ${back.label}`}
            className="-ml-3 flex size-11 shrink-0 items-center justify-center rounded-sm text-foreground outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40"
          >
            <ChevronLeft className="size-5" aria-hidden />
          </button>
          <span className="lg-section min-w-0 flex-1 truncate">{back.label}</span>
        </span>
        <span className="hidden md:inline">{order.title}</span>
        <span className="hidden pl-2 align-baseline text-sm font-normal tracking-normal text-muted-foreground md:inline">
          {number}
        </span>
      </>
    );

  return (
    <PageShell title={shellTitle} titleIsPageHeading={role !== "landlord"}>
      {/* Phone content is p-4 (16px): pull the shell's 24px padding in by 8px. */}
      <div className="flex flex-col gap-4 max-md:-mx-2 max-md:-mt-2 md:gap-6">
        {/* nextActionSlot: v2 NextActionBanner, directly under the header. */}
        {withSlotAfter(
          <RequestHeader
            title={order.title}
            requestNumber={number}
            status={status}
            nextStep={requestNextStep(order, { assigneeName: assignee, startedAt: inProgressSince(history) })}
            priority={priorityLevel(order.priority)}
            location={placeLabel(order)}
            reportedBy={reporterLabel}
            reportedWhen={dayStamp(order.created_at)}
            assigneeName={assignee}
            backLabel={back.label}
            onBack={onBack}
            phoneBackInHeader={role !== "landlord"}
            titleIsPageHeading={role === "landlord"}
            actions={
              onMessageOffice ? (
                <Button variant="secondary" size="touch" className="md:h-8 md:px-3" onClick={onMessageOffice}>
                  <MessageSquare aria-hidden />
                  Message the office about this request
                </Button>
              ) : null
            }
          />,
          nextActionSlot,
        )}

        <div className="flex flex-col gap-4 md:gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_20rem] lg:items-start">
          {workflowSlot ? (
            // One side column on every width (phone / tablet: before Details), workflow card on top.
            <div className="flex min-w-0 flex-col gap-4 md:gap-6 lg:col-start-2 lg:row-start-1">
              {workflowSlot}
              {actions ? <div className="hidden md:block">{actions}</div> : null}
            </div>
          ) : actions ? (
            // Tablet: before Details. Desktop: the right track.
            <div className="hidden md:block lg:col-start-2 lg:row-start-1">{actions}</div>
          ) : null}
          <div className="flex min-w-0 flex-col gap-4 md:gap-6 lg:col-start-1 lg:row-start-1">
            {fixState && (fixState !== "ask" || (onConfirmFixed && onStillProblem)) ? (
              <TenantFixCheck
                state={fixState}
                completedBy={assignee}
                completedWhen={order.completed_at ? requestDayInSentence(order.completed_at) : ""}
                respondedWhen={order.tenant_fix_responded_at ? requestDayInSentence(order.tenant_fix_responded_at) : ""}
                busy={busy}
                onConfirm={() => onConfirmFixed?.()}
                onStillProblem={() => onStillProblem?.()}
              />
            ) : null}
            <RequestDetailsCard
              order={order}
              assignee={assignee}
              assigneeRole={assigneeStaff?.job_title?.trim() || "Maintenance"}
              status={status}
              completed={completed}
              billed={role === "landlord" ? landlordBilledLabel(order) : null}
              tenantCheck={role !== "tenant" ? tenantFixSummary(order, requestDayInSentence) : null}
            />
            <RequestPhotosCard
              photos={photos}
              max={MAX_MAINTENANCE_PHOTOS}
              slotsLeft={photoSlotsLeft(photos, isWorker, completionPhotoSince(order, history))}
              canAdd={visibility.addPhotos}
              uploading={uploading}
              onAdd={visibility.addPhotos ? onAddPhotos : undefined}
              pending={pendingPhotos}
              onRetryPending={onRetryPendingPhoto}
              onDiscardPending={onDiscardPendingPhoto}
              canRetryMissing={visibility.addPhotos ? canRetryMissingPhoto : undefined}
              onRetryMissing={onRetryMissingPhoto}
              uploaderName={(photo) => photoAuthor(photo, { tenant: reporter, assignee })}
              loadError={photosError}
              onRetry={onRetryPhotos}
            />
            <RequestTimeline
              entries={entries}
              formatWhen={formatActivityStamp}
              composer={composer}
              readOnlyNote={
                visibility.composer && completed ? "This request is completed. Messages are closed." : undefined
              }
              onReopen={completed ? onReopen : undefined}
              reopenBusy={busy}
              composerOnPhone={false}
            />
          </div>
          {actions ? <div className="md:hidden">{actions}</div> : null}
        </div>

        <PhoneActionBar
          role={role}
          visibility={visibility}
          status={status}
          dbStatus={order.status}
          composer={composer}
          busy={busy}
          onAssign={onAssign}
          onChangeStatus={onChangeStatus}
          onAcceptJob={onAcceptJob}
        />
      </div>
      {children}
    </PageShell>
  );
}
