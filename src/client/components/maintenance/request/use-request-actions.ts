import { useState, type Dispatch, type SetStateAction } from "react";
import type { AppStateValue } from "@/hooks/use-app-state";
import * as data from "@/lib/data";
import { formatVisit, visitChoiceFrom, type VisitChoice } from "@/lib/request-status";
import type { RequestViewerRole } from "@/lib/request-timeline";
import type { MaintenancePhoto, WorkOrderStatus } from "@/types";
import { visitPatchFor } from "../visit-window-fields";
import { changedPriceFields, WORKER_PRICE_REQUIRED, WORKER_PRICE_REQUIRED_SERVER_ERROR } from "../work-order-status";
import { completionProof, lastReopenedAt } from "./completion-proof";
import type { EditDetailsDraft } from "./dialogs/edit-details-dialog";
import { assigneeName, dayStamp } from "./request-helpers";
import { backLinkFor } from "./role-visibility";
import type { RequestBannerMessage, RequestDetailState } from "./use-request-detail";
import { useRequestPhotoUploads } from "./use-request-photo-uploads";

/** Which of the page's dialogs is open (Delete has its own flag). */
export type RequestDialogKind =
  | "assign"
  | "hold"
  | "complete"
  | "vendor"
  | "cost"
  | "edit"
  | "release"
  | "not-fixed"
  | null;

const COMPLETION_PHOTO_ERROR = "Add at least one photo of the finished work before completing this job.";
const STATUS_ERROR = "Couldn't change the status. Try again.";
const SAVE_ERROR = "Couldn't save. Try again.";

/**
 * "Work Summary" drafts by request id, kept while the app is open, so a
 * worker who cancels the Complete dialog to go take a photo finds their notes
 * again. Cleared once the job is completed.
 */
const completionNotesDrafts = new Map<number, string>();

export interface UseRequestActionsOptions {
  id: number;
  app: AppStateValue;
  role: RequestViewerRole;
  navigate: (to: string) => void;
  viewerUserId: string | null;
  detail: RequestDetailState;
  setBanner: Dispatch<SetStateAction<RequestBannerMessage | null>>;
}

/**
 * Everything the request page can change: status moves, the dialogs' fields
 * and submits, messages, photo uploads, accept / release / reopen, the
 * tenant's fix check and delete. Each mutation sets `busy`, reports in the
 * banner (or inside its dialog) and reloads the request silently.
 *
 * Returns null until the request has loaded; the page renders no control
 * that could call these before then.
 */
export function useRequestActions({ id, app, role, navigate, viewerUserId, detail, setBanner }: UseRequestActionsOptions) {
  const isWorker = role === "maintenance";
  const { order, photos, history, staffMap, load, refresh, retryPhotos } = detail;

  const [busy, setBusy] = useState(false);
  const [posting, setPosting] = useState(false);
  const [dialog, setDialog] = useState<RequestDialogKind>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);

  // Dialog fields.
  const [assignStaffId, setAssignStaffId] = useState<string>("");
  const [assignVisit, setAssignVisit] = useState<VisitChoice>(() => visitChoiceFrom({ scheduled_at: null }));
  const [holdReason, setHoldReason] = useState("");
  const [followUpDate, setFollowUpDate] = useState("");
  const [resolutionNotes, setResolutionNotes] = useState("");
  const [vendorChoice, setVendorChoice] = useState("none");
  const [workerPriceText, setWorkerPriceText] = useState("");
  const [landlordPriceText, setLandlordPriceText] = useState("");
  const [costError, setCostError] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<EditDetailsDraft>({
    title: "",
    category: "",
    priority: "normal",
    description: "",
    entry: false,
  });
  const [completeError, setCompleteError] = useState<string | null>(null);
  const [releaseReason, setReleaseReason] = useState("");
  const [releaseError, setReleaseError] = useState<string | null>(null);
  const [notFixedNote, setNotFixedNote] = useState("");
  const [notFixedError, setNotFixedError] = useState<string | null>(null);

  // Same rule as the server: this worker's own stored photo since they took
  // the job and since it was last reopened.
  const proof = order ? completionProof({ order, history, photos, viewerUserId }) : null;

  const uploads = useRequestPhotoUploads({
    id,
    app,
    order,
    isWorker,
    photos,
    setPhotos: detail.setPhotos,
    proofSince: proof?.since ?? null,
    quiet: dialog === "complete",
    refresh,
    retryPhotos,
    setBanner,
  });

  if (!order || !proof || !uploads.callbacks) return null;
  const current = order;
  const assignee = assigneeName(current, staffMap);
  const needsCompletionPhoto = isWorker && proof.need !== "none";
  const requiresWorkerPrice = current.worker_price == null && Number(assignStaffId) !== current.assigned_staff_id;

  const success = (message: string) => setBanner({ tone: "success", message });
  const failure = (message: string) => setBanner({ tone: "error", message });

  async function applyStatus(
    next: WorkOrderStatus,
    extra: Parameters<typeof app.updateWorkOrder>[1],
    message: string,
  ) {
    setBusy(true);
    try {
      await app.updateWorkOrder(current.id, { status: next, ...extra }, { previousStatus: current.status });
      setDialog(null);
      if (next === "closed") completionNotesDrafts.delete(current.id);
      success(current.status === "closed" && next !== "closed" ? "Request reopened." : message);
      refresh();
    } catch (err) {
      const raw = (err as Error)?.message ?? "";
      if (next === "closed" && dialog === "complete") {
        // Said where the worker is looking; the banner would sit on top of the dialog.
        if (/photo/i.test(raw)) {
          setCompleteError(`${COMPLETION_PHOTO_ERROR} Add one above, then try again.`);
          void retryPhotos(); // a photo may have lost its file: show it as failed
        } else {
          setCompleteError("Couldn't mark it completed. Check your connection and try again.");
        }
      } else if (raw === WORKER_PRICE_REQUIRED_SERVER_ERROR || raw === WORKER_PRICE_REQUIRED) {
        setDialog(null);
        failure(WORKER_PRICE_REQUIRED);
        refresh();
      } else {
        failure(next === "closed" && /photo/i.test(raw) ? COMPLETION_PHOTO_ERROR : STATUS_ERROR);
      }
    } finally {
      setBusy(false);
    }
  }

  function openAssign() {
    setAssignStaffId(current.assigned_staff_id != null ? String(current.assigned_staff_id) : "");
    setAssignVisit(visitChoiceFrom(current));
    setDialog("assign");
  }

  function openHold() {
    setHoldReason(current.hold_reason?.trim() || "");
    setFollowUpDate(current.next_follow_up_date?.slice(0, 10) || "");
    setDialog("hold");
  }

  function openComplete() {
    // After a reopen the old "what fixed it" describes the fix that did not hold: start fresh.
    const previous = lastReopenedAt(history) == null ? current.resolution_notes?.trim() || "" : "";
    setResolutionNotes(completionNotesDrafts.get(current.id) ?? previous);
    setCompleteError(null);
    setDialog("complete");
  }

  function changeCompletionNotes(notes: string) {
    setResolutionNotes(notes);
    completionNotesDrafts.set(current.id, notes);
    setCompleteError(null);
  }

  function changeStatus(next: WorkOrderStatus) {
    if (busy) return;
    switch (next) {
      case "on_hold":
        openHold();
        return;
      case "closed":
        openComplete();
        return;
      case "scheduled":
        if (current.assigned_staff_id == null || !current.scheduled_at) {
          openAssign();
          return;
        }
        void applyStatus("scheduled", {}, `${assignee ?? "Technician"} assigned for ${formatVisit(current)}.`);
        return;
      case "open":
        // "New" means not assigned yet (spec §1), so clear the assignee.
        void applyStatus("open", { assigned_staff_id: null }, "Moved back to New.");
        return;
      case "in_progress":
        void applyStatus("in_progress", {}, current.status === "on_hold" ? "Work resumed." : "Work started.");
        return;
    }
  }

  async function confirmAssign() {
    const staffId = Number(assignStaffId);
    const visit = visitPatchFor(assignVisit);
    if (!staffId || !visit || requiresWorkerPrice) return;
    const name = assigneeName({ assigned_staff_id: staffId }, staffMap) ?? "Technician";
    await applyStatus(
      "scheduled",
      { assigned_staff_id: staffId, ...visit },
      `${name} assigned for ${formatVisit({ ...visit, status: "scheduled", assigned_staff_id: staffId })}.`,
    );
  }

  async function confirmHold() {
    const reason = holdReason.trim();
    if (!reason || !followUpDate) return;
    await applyStatus(
      "on_hold",
      { hold_reason: reason, next_follow_up_date: followUpDate },
      `Put on hold until ${dayStamp(followUpDate)}.`,
    );
  }

  async function confirmComplete() {
    const notes = resolutionNotes.trim();
    if (!notes || needsCompletionPhoto) return;
    setCompleteError(null);
    await applyStatus("closed", { resolution_notes: notes }, "Marked completed.");
  }

  async function send(body: string, internal: boolean) {
    setPosting(true);
    try {
      const staffViewer = role === "admin" || role === "maintenance";
      await app.addMaintenanceComment(current.id, body, staffViewer && internal ? "internal" : "tenant_visible");
      success("Message sent.");
      refresh();
    } catch (err) {
      failure("Couldn't send your message. Try again.");
      // Rethrow so the composer keeps the typed text.
      throw err;
    } finally {
      setPosting(false);
    }
  }

  function openVendor() {
    setVendorChoice(current.vendor_id != null ? String(current.vendor_id) : "none");
    setDialog("vendor");
  }

  async function saveVendor() {
    setBusy(true);
    try {
      await app.updateWorkOrder(current.id, { vendor_id: vendorChoice === "none" ? null : Number(vendorChoice) });
      setDialog(null);
      success("Vendor updated.");
      refresh();
    } catch {
      failure(SAVE_ERROR);
    } finally {
      setBusy(false);
    }
  }

  function openCost() {
    setWorkerPriceText(current.worker_price != null ? String(current.worker_price) : "");
    setLandlordPriceText(current.landlord_price != null ? String(current.landlord_price) : "");
    setCostError(null);
    setDialog("cost");
  }

  async function saveCost() {
    let patch: ReturnType<typeof changedPriceFields>;
    try {
      patch = changedPriceFields({ workerPrice: workerPriceText, landlordPrice: landlordPriceText }, current);
    } catch (err) {
      setCostError((err as Error).message);
      return;
    }
    if (Object.keys(patch).length === 0) {
      setDialog(null);
      return;
    }
    setBusy(true);
    try {
      await app.updateWorkOrder(current.id, patch);
      setDialog(null);
      success("Maintenance amounts saved.");
      refresh();
    } catch {
      failure(SAVE_ERROR);
    } finally {
      setBusy(false);
    }
  }

  function openEdit() {
    setEditDraft({
      title: current.title,
      category: current.category || "",
      priority: current.priority,
      description: current.description ?? "",
      entry: current.permission_to_enter,
    });
    setDialog("edit");
  }

  async function saveEdit() {
    const title = editDraft.title.trim();
    if (!title) return;
    setBusy(true);
    try {
      await app.updateWorkOrder(current.id, {
        title,
        category: editDraft.category || current.category,
        priority: editDraft.priority,
        description: editDraft.description,
        permission_to_enter: editDraft.entry,
      });
      setDialog(null);
      success("Details saved.");
      refresh();
    } catch {
      failure(SAVE_ERROR);
    } finally {
      setBusy(false);
    }
  }

  async function acceptJob() {
    if (busy) return;
    setBusy(true);
    try {
      await app.acceptMaintenanceRequest(current.id);
      success("Job accepted.");
      // Keep `busy` until the reload lands: otherwise Accept job is clickable
      // again on the stale (still pooled) row and a second accept fails.
      await load({ silent: true });
    } catch (err) {
      const raw = (err as Error)?.message ?? "";
      failure(/taken/i.test(raw) ? "Someone else has already taken this job." : "Couldn't accept the job. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function reopen() {
    if (busy) return;
    void applyStatus(current.assigned_staff_id != null ? "scheduled" : "open", {}, "Request reopened.");
  }

  function openRelease() {
    setReleaseReason("");
    setReleaseError(null);
    setDialog("release");
  }

  async function confirmRelease() {
    const reason = releaseReason.trim();
    if (!reason || busy) return;
    setBusy(true);
    setReleaseError(null);
    try {
      await data.releaseMaintenanceRequest(current.id, reason);
      setDialog(null);
      // The job is no longer this worker's: it leaves their list (and this page).
      app.setNotice("Job released. The Landlord Gopher Team will reassign it.");
      navigate(backLinkFor(role).to);
    } catch {
      setReleaseError("Couldn't release the job. Check your connection and try again.");
      setBusy(false);
    }
  }

  async function confirmFixed() {
    if (busy) return;
    setBusy(true);
    try {
      await data.confirmMaintenanceRequestFixed(current.id);
      success("Thanks for confirming it's fixed.");
      await load({ silent: true });
    } catch {
      failure("Couldn't save your answer. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function openNotFixed() {
    setNotFixedNote("");
    setNotFixedError(null);
    setDialog("not-fixed");
  }

  async function confirmNotFixed() {
    const note = notFixedNote.trim();
    if (!note || busy) return;
    setBusy(true);
    setNotFixedError(null);
    try {
      await data.reopenMaintenanceRequestNotFixed(current.id, note);
      setDialog(null);
      success("Request reopened. We've let the Landlord Gopher Team know.");
      await load({ silent: true });
    } catch (err) {
      const raw = (err as Error)?.message ?? "";
      setNotFixedError(
        /already confirmed/i.test(raw)
          ? "You already confirmed this is fixed. Submit a new maintenance request instead."
          : "Couldn't reopen the request. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function confirmDelete() {
    setBusy(true);
    try {
      await app.deleteWorkOrder(current.id);
      app.setNotice("Request deleted.");
      navigate("/maintenance");
    } catch {
      failure("Couldn't delete the request. Try again.");
      setBusy(false);
    }
  }

  const { addPhotos, retryPending, dropPending, retryMissing } = uploads.callbacks;

  return {
    busy,
    posting,
    uploading: uploads.uploading,
    /** This session's uploads in flight or failed. */
    pending: uploads.pending,
    /** The worker's completion-photo rule (completionProof). */
    proof,
    dialog,
    /** Radix onOpenChange for every dialog: closing clears `dialog`. */
    closeDialog: (open: boolean) => {
      if (!open) setDialog(null);
    },
    deleteOpen,
    setDeleteOpen,

    // Page controls.
    changeStatus,
    openAssign,
    openVendor,
    openCost,
    openEdit,
    openRelease,
    openNotFixed,
    addPhotos,
    retryPending,
    dropPending,
    retryMissing: (photo: MaintenancePhoto, file: File) => void retryMissing(photo, file),
    send,
    reopen,
    acceptJob: () => void acceptJob(),
    confirmFixed: () => void confirmFixed(),
    confirmDelete: () => void confirmDelete(),

    // Dialog fields and submits.
    assign: {
      staffId: assignStaffId,
      setStaffId: setAssignStaffId,
      visit: assignVisit,
      setVisit: setAssignVisit,
      requiresWorkerPrice,
      confirm: () => void confirmAssign(),
    },
    hold: {
      reason: holdReason,
      setReason: setHoldReason,
      followUpDate,
      setFollowUpDate,
      confirm: () => void confirmHold(),
    },
    complete: {
      notes: resolutionNotes,
      changeNotes: changeCompletionNotes,
      error: completeError,
      confirm: () => void confirmComplete(),
    },
    vendor: {
      choice: vendorChoice,
      setChoice: setVendorChoice,
      save: () => void saveVendor(),
    },
    cost: {
      workerPrice: workerPriceText,
      changeWorkerPrice: (text: string) => {
        setWorkerPriceText(text);
        setCostError(null);
      },
      landlordPrice: landlordPriceText,
      changeLandlordPrice: (text: string) => {
        setLandlordPriceText(text);
        setCostError(null);
      },
      error: costError,
      save: () => void saveCost(),
    },
    edit: {
      draft: editDraft,
      changeDraft: (patch: Partial<EditDetailsDraft>) => setEditDraft((draft) => ({ ...draft, ...patch })),
      save: () => void saveEdit(),
    },
    release: {
      reason: releaseReason,
      changeReason: (reason: string) => {
        setReleaseReason(reason);
        setReleaseError(null);
      },
      error: releaseError,
      confirm: () => void confirmRelease(),
    },
    notFixed: {
      note: notFixedNote,
      changeNote: (note: string) => {
        setNotFixedNote(note);
        setNotFixedError(null);
      },
      error: notFixedError,
      confirm: () => void confirmNotFixed(),
    },
  };
}

export type RequestActions = NonNullable<ReturnType<typeof useRequestActions>>;
