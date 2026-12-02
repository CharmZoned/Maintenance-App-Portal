import { useCallback, useMemo, useState } from "react";
import { useApp } from "@/context";
import { PageShell } from "@/components/page-shell";
import { FEATURES } from "@/lib/feature-flags";
import { useResource } from "@/hooks/use-resource";
import { isV2Workflow, workflowApi } from "@/lib/maintenance-workflow";
import { NextActionBanner } from "@/components/patterns/next-action-banner";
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
import {
  assignableStaff,
  assigneeName,
  officeHrefForRequest,
  placeLabel,
  workerHoldsJob,
} from "./request/request-helpers";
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
  sectionsForRequest,
  sectionsForRole,
  viewerRoleFrom,
} from "./request/role-visibility";
import { useRequestActions } from "./request/use-request-actions";
import { useRequestDetail, type RequestBannerMessage } from "./request/use-request-detail";
import { WorkflowNextAction } from "./request/v2/next-action";
import { WORKFLOW_SLOT_ID, WorkflowSlot } from "./request/v2/workflow-slot";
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

  // Maintenance workflow v2 (FEATURES.maintenanceV2). WorkOrder does not carry
  // workflow_version, so the server's workflow view decides: a v1 request
  // answers with the short form and keeps the legacy page. Flag off: no call.
  const v2Flag = FEATURES.maintenanceV2;
  const workflow = useResource(() => workflowApi.getRequestWorkflow(id), [id], { enabled: v2Flag });
  const reloadWorkflow = workflow.reload;
  const loadDetail = detail.load;
  const onWorkflowChanged = useCallback(async () => {
    await Promise.all([loadDetail({ silent: true }), reloadWorkflow({ silent: true })]);
  }, [loadDetail, reloadWorkflow]);

  const goBack = () => navigate(back.to);
  const unresolvedTitle = role === "landlord" ? landlordRequestShellTitle() : "Request";
  const unresolvedHeading = role !== "landlord";

  if (loading || (v2Flag && workflow.loading && !workflow.data)) {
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
  const holdsJob = isWorker && workerHoldsJob(current, myStaffId);
  const { busy, dialog, closeDialog, proof, pending } = actions;
  const selfClaim = FEATURES.workerSelfClaim;
  const v2View = workflow.data && isV2Workflow(workflow.data) ? workflow.data : null;
  // Flag on but the workflow view failed: we cannot tell v1 from v2, so the
  // legacy controls v2 replaces stay hidden until Retry succeeds.
  const workflowUnknown = v2Flag && !workflow.data;
  const v2 = v2View != null || workflowUnknown;
  const visibility = sectionsForRequest(role, { v2 });
  const vendors: Vendor[] = app.vendors;
  const focusWorkflow = () => {
    const el = typeof document === "undefined" ? null : document.getElementById(WORKFLOW_SLOT_ID);
    el?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    el?.focus();
  };
  const nextActionSlot = v2View ? (
    <WorkflowNextAction view={v2View} onCta={focusWorkflow} />
  ) : workflowUnknown ? (
    <NextActionBanner
      tone="warn"
      title="We couldn't load the next step for this request"
      detail="Check your connection and try again."
      cta={{ label: "Retry", onClick: () => void workflow.reload() }}
    />
  ) : undefined;
  const workflowSlot = v2View ? (
    <WorkflowSlot
      requestId={current.id}
      order={current}
      view={v2View}
      onChanged={onWorkflowChanged}
      completion={
        isWorker
          ? {
              proofPhotos: proof.photos,
              need: proof.need,
              pending,
              slotsLeft: Math.max(0, photoSlotsLeft(photos, true, proof.since) - pending.length),
              uploading: actions.uploading,
              onAddPhotos: actions.addPhotos,
              onRetryPending: actions.retryPending,
              onDiscardPending: actions.dropPending,
            }
          : undefined
      }
      workerName={role === "tenant" && current.assigned_staff_id != null ? assigneeName(current, staffMap) : null}
    />
  ) : undefined;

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
      onChangeStatus={visibility.changeStatus || (visibility.workerStatusActions && holdsJob) ? actions.changeStatus : undefined}
      onEditVendor={visibility.costVendorEditable ? actions.openVendor : undefined}
      onEditCost={visibility.costVendorEditable && visibility.cost ? actions.openCost : undefined}
      onEdit={visibility.editAndDelete ? actions.openEdit : undefined}
      onDelete={visibility.editAndDelete ? () => actions.setDeleteOpen(true) : undefined}
      onAddPhotos={visibility.addPhotos ? actions.addPhotos : undefined}
      pendingPhotos={pending}
      onRetryPendingPhoto={actions.retryPending}
      onDiscardPendingPhoto={actions.dropPending}
      canRetryMissingPhoto={(photo) => Boolean(viewerUserId) && photo.uploaded_by_user_id === viewerUserId}
      onRetryMissingPhoto={actions.retryMissing}
      onSend={visibility.composer ? actions.send : undefined}
      onReopen={visibility.changeStatus ? actions.reopen : undefined}
      onAcceptJob={
        selfClaim && !v2 && isWorker && current.status === "open" && current.assigned_staff_id == null
          ? actions.acceptJob
          : undefined
      }
      onReleaseJob={selfClaim && !v2 && holdsJob && current.status !== "closed" ? actions.openRelease : undefined}
      onConfirmFixed={role === "tenant" && !isReportedByOther(current) ? actions.confirmFixed : undefined}
      onStillProblem={role === "tenant" && !isReportedByOther(current) ? actions.openNotFixed : undefined}
      onMessageOffice={role === "landlord" ? () => navigate(officeHrefForRequest(current)) : undefined}
      backLabel={back.label}
      reporterName={isReportedByOther(current) ? (reporterNames.get(current.id) ?? null) : null}
      nameForUserId={detail.nameForUserId}
      photosError={detail.photosError}
      onRetryPhotos={() => void detail.retryPhotos()}
      {...(v2 ? { workflowV2: true, nextActionSlot, workflowSlot } : {})}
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
        onAddPhotos={actions.addPhotos}
        onRetryPending={actions.retryPending}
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
