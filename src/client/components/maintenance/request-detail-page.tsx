import { useCallback, useMemo, useState } from "react";
import { useApp } from "@/context";
import { PageShell } from "@/components/page-shell";
import { FEATURES } from "@/lib/feature-flags";
import { isReportedByOther, useRequestReporterNames } from "@/lib/request-reporters";
import type { Vendor } from "@/types";
import { CompleteJobDialog } from "./request/complete-job-dialog";
import { AssignDialog } from "./request/dialogs/assign-dialog";
import { CostDialog } from "./request/dialogs/cost-dialog";
import { DeleteRequestDialog } from "./request/dialogs/delete-request-dialog";
import { EditDetailsDialog } from "./request/dialogs/edit-details-dialog";
import { HoldDialog } from "./request/dialogs/hold-dialog";
import { NotFixedDialog } from "./request/dialogs/not-fixed-dialog";
import { ReleaseDialog } from "./request/dialogs/release-dialog";
import { VendorDialog } from "./request/dialogs/vendor-dialog";
import { landlordRequestShellTitle, RequestDetailView } from "./request/request-detail-view";
import { assignableStaff, officeHrefForRequest, placeLabel } from "./request/request-helpers";
import {
  RequestBanner,
  RequestErrorState,
  RequestLoadingState,
  RequestNotAvailableState,
} from "./request/request-states";
import {
  backLinkFor,
  backLinkFromSearch,
  notAvailableActionFor,
  requestPermissions,
  sectionsForRole,
  viewerRoleFrom,
} from "./request/role-visibility";
import { useRequestActions } from "./request/use-request-actions";
import { useRequestDetail, type RequestBannerMessage } from "./request/use-request-detail";
import { photoSlotsLeft } from "./work-order-status";

// The page's pure helpers and view moved to request/* (WS-4a). Re-exported
// here so existing imports and tests keep working.
export {
  assignableStaff,
  assigneeName,
  dayStamp,
  officeHrefForRequest,
  personName,
  photoAuthor,
  placeLabel,
  requestNumberLabel,
  staffById,
  staffIdForAccount,
  workerHoldsJob,
} from "./request/request-helpers";
export { costLabelFor, formatPrice, landlordBilledLabel } from "./request/request-money";
export {
  landlordRequestShellTitle,
  RequestDetailView,
  type RequestDetailViewProps,
} from "./request/request-detail-view";

/**
 * THE request page (route /maintenance/:id) for every role: loads the request
 * (useRequestDetail), wires what the viewer may do (useRequestActions, gated
 * by sectionsForRole) into RequestDetailView, and mounts the dialogs
 * (request/dialogs/*) and the banner. Layout and per-role rules are described
 * on RequestDetailView (request/request-detail-view.tsx).
 */
export function RequestDetailPage({
  id,
  navigate,
  viewerStaffId = null,
  viewerTenantId = null,
  viewerUserId = null,
  viewerDisplayName = null,
}: {
  id: number;
  navigate: (to: string) => void;
  /** Viewer's own Staff id (admin / worker): their timeline entries read "You". */
  viewerStaffId?: number | null;
  /** Viewer's own Tenant id: their entries read "You". */
  viewerTenantId?: number | null;
  /** Viewer's own auth user id: their status changes read "You". */
  viewerUserId?: string | null;
  /** Viewer's display name (auth metadata / account): "You" avatars keep real initials. */
  viewerDisplayName?: string | null;
}) {
  const app = useApp();
  const role = viewerRoleFrom(app);
  const isWorker = role === "maintenance";
  // `?from=` (maintenance list, calendar): Back returns to that view.
  const back = useMemo(
    () =>
      typeof window === "undefined"
        ? backLinkFor(role)
        : backLinkFromSearch(role, window.location.search, window.location.origin),
    // Read once per request page (`id` re-reads it); the query does not change while it is open.
    [role, id],
  );

  const [banner, setBanner] = useState<RequestBannerMessage | null>(null);
  // Stable, so a success banner's auto-dismiss timer is not restarted by re-renders.
  const dismissBanner = useCallback(() => setBanner(null), []);
  const detail = useRequestDetail({ id, app, role, viewerStaffId, viewerUserId, viewerDisplayName, setBanner });
  const actions = useRequestActions({ id, app, role, navigate, viewerUserId, detail, setBanner });
  const { order, photos, history, staff, accounts, staffMap, myStaffId, loading, loadError } = detail;
  const reporterNames = useRequestReporterNames(
    useMemo(() => (order && role === "tenant" ? [order] : []), [order, role]),
  );

  const goBack = () => navigate(back.to);
  const unresolvedTitle = role === "landlord" ? landlordRequestShellTitle() : "Request";
  const unresolvedHeading = role !== "landlord";

  if (loading) {
    return (
      <PageShell title={unresolvedTitle} titleIsPageHeading={unresolvedHeading}>
        <RequestLoadingState withActionsPanel={sectionsForRole(role).actionsPanel} />
      </PageShell>
    );
  }

  if (loadError) {
    return (
      <PageShell title={unresolvedTitle} titleIsPageHeading={unresolvedHeading}>
        <RequestErrorState backLabel={back.label} onBack={goBack} onRetry={() => void detail.load()} />
      </PageShell>
    );
  }

  if (!order || !actions) {
    const action = notAvailableActionFor(role);
    return (
      <PageShell title={unresolvedTitle} titleIsPageHeading={unresolvedHeading}>
        <RequestNotAvailableState
          backLabel={back.label}
          onBack={goBack}
          actionLabel={action.label}
          onAction={() => navigate(action.to)}
        />
      </PageShell>
    );
  }

  const current = order;
  const dialogContext = [current.title, placeLabel(current)].filter(Boolean).join(" · ");
  const permissions = requestPermissions(role, current, myStaffId);
  const { visibility, canSend, canAddPhotos, canAnswerFix } = permissions;
  const holdsJob = isWorker && !permissions.outsider;
  const { busy, dialog, closeDialog, proof, pending } = actions;
  const selfClaim = FEATURES.workerSelfClaim;
  const vendors: Vendor[] = app.vendors;

  return (
    <RequestDetailView
      role={role}
      order={current}
      photos={photos}
      comments={detail.comments}
      history={history}
      staff={staff}
      viewerStaffId={myStaffId}
      viewerTenantId={viewerTenantId}
      viewerUserId={viewerUserId}
      soleAdminStaffId={detail.soleAdminStaffId}
      busy={busy}
      uploading={actions.uploading}
      posting={actions.posting}
      onBack={goBack}
      onAssign={visibility.changeStatus && app.canAcceptAndSchedule ? actions.openAssign : undefined}
      onChangeStatus={
        visibility.changeStatus || (visibility.workerStatusActions && holdsJob) ? actions.changeStatus : undefined
      }
      onEditVendor={visibility.costVendorEditable ? actions.openVendor : undefined}
      onEditCost={visibility.costVendorEditable ? actions.openCost : undefined}
      onEdit={visibility.editAndDelete ? actions.openEdit : undefined}
      onDelete={visibility.editAndDelete ? () => actions.setDeleteOpen(true) : undefined}
      onAddPhotos={canAddPhotos ? actions.addPhotos : undefined}
      pendingPhotos={pending}
      onRetryPendingPhoto={canAddPhotos ? actions.retryPending : undefined}
      onDiscardPendingPhoto={actions.dropPending}
      canRetryMissingPhoto={
        canAddPhotos ? (photo) => Boolean(viewerUserId) && photo.uploaded_by_user_id === viewerUserId : undefined
      }
      onRetryMissingPhoto={canAddPhotos ? actions.retryMissing : undefined}
      onSend={canSend ? actions.send : undefined}
      onReopen={visibility.changeStatus ? actions.reopen : undefined}
      onAcceptJob={
        selfClaim && isWorker && current.status === "open" && current.assigned_staff_id == null
          ? actions.acceptJob
          : undefined
      }
      onReleaseJob={selfClaim && holdsJob && current.status !== "closed" ? actions.openRelease : undefined}
      onConfirmFixed={canAnswerFix ? actions.confirmFixed : undefined}
      onStillProblem={canAnswerFix ? actions.openNotFixed : undefined}
      onMessageOffice={role === "landlord" ? () => navigate(officeHrefForRequest(current)) : undefined}
      backLabel={back.label}
      reporterName={isReportedByOther(current) ? (reporterNames.get(current.id) ?? null) : null}
      permissions={permissions}
      nameForUserId={detail.nameForUserId}
      photosError={detail.photosError}
      onRetryPhotos={() => void detail.retryPhotos()}
    >
      <AssignDialog
        open={dialog === "assign"}
        onOpenChange={closeDialog}
        context={dialogContext}
        people={assignableStaff(staff, accounts, current.assigned_staff_id)}
        staffId={actions.assign.staffId}
        onStaffIdChange={actions.assign.setStaffId}
        visit={actions.assign.visit}
        onVisitChange={actions.assign.setVisit}
        requiresWorkerPrice={actions.assign.requiresWorkerPrice}
        onAddCost={actions.openCost}
        busy={busy}
        onAssign={actions.assign.confirm}
      />

      <HoldDialog
        open={dialog === "hold"}
        onOpenChange={closeDialog}
        reason={actions.hold.reason}
        onReasonChange={actions.hold.setReason}
        followUpDate={actions.hold.followUpDate}
        onFollowUpDateChange={actions.hold.setFollowUpDate}
        busy={busy}
        onConfirm={actions.hold.confirm}
      />

      <CompleteJobDialog
        open={dialog === "complete"}
        onOpenChange={closeDialog}
        context={dialogContext}
        notes={actions.complete.notes}
        onNotesChange={actions.complete.changeNotes}
        proofPhotos={isWorker ? proof.photos : []}
        need={isWorker ? proof.need : "none"}
        pending={pending}
        slotsLeft={Math.max(0, photoSlotsLeft(photos, isWorker, proof.since) - pending.length)}
        uploading={actions.uploading}
        onAddPhotos={canAddPhotos ? actions.addPhotos : undefined}
        onRetryPending={canAddPhotos ? actions.retryPending : undefined}
        onDiscardPending={actions.dropPending}
        error={actions.complete.error}
        busy={busy}
        onSubmit={actions.complete.confirm}
      />

      <ReleaseDialog
        open={dialog === "release"}
        onOpenChange={closeDialog}
        reason={actions.release.reason}
        onReasonChange={actions.release.changeReason}
        error={actions.release.error}
        busy={busy}
        onConfirm={actions.release.confirm}
      />

      <NotFixedDialog
        open={dialog === "not-fixed"}
        onOpenChange={closeDialog}
        note={actions.notFixed.note}
        onNoteChange={actions.notFixed.changeNote}
        error={actions.notFixed.error}
        busy={busy}
        onConfirm={actions.notFixed.confirm}
      />

      <VendorDialog
        open={dialog === "vendor"}
        onOpenChange={closeDialog}
        vendors={vendors}
        choice={actions.vendor.choice}
        onChoiceChange={actions.vendor.setChoice}
        busy={busy}
        onSave={actions.vendor.save}
      />

      <CostDialog
        open={dialog === "cost"}
        onOpenChange={closeDialog}
        workerPrice={actions.cost.workerPrice}
        onWorkerPriceChange={actions.cost.changeWorkerPrice}
        landlordPrice={actions.cost.landlordPrice}
        onLandlordPriceChange={actions.cost.changeLandlordPrice}
        error={actions.cost.error}
        busy={busy}
        onSave={actions.cost.save}
      />

      <EditDetailsDialog
        open={dialog === "edit"}
        onOpenChange={closeDialog}
        draft={actions.edit.draft}
        onDraftChange={actions.edit.changeDraft}
        busy={busy}
        onSave={actions.edit.save}
      />

      <DeleteRequestDialog
        open={actions.deleteOpen}
        onOpenChange={actions.setDeleteOpen}
        order={current}
        onConfirm={actions.confirmDelete}
      />

      {banner ? <RequestBanner tone={banner.tone} message={banner.message} onDismiss={dismissBanner} /> : null}
    </RequestDetailView>
  );
}
