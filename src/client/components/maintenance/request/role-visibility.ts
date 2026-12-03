import type { RequestViewerRole } from "@/lib/request-timeline";
import { parseRoute, type Route } from "@/hooks/use-router";
import { isReportedByOther } from "@/lib/request-reporters";
import { safeInternalPath } from "@/lib/safe-redirect";
import type { WorkOrder } from "@/types";
import { workerHoldsJob } from "./request-helpers";

export type { RequestViewerRole };

/**
 * Which parts of the ONE request page a role sees (brief N3, owner review
 * "one request page for every role, show/hide by role"). The page renders the
 * same layout for everyone and consults this instead of branching per role.
 */
export interface RequestSectionVisibility {
  /** Right-hand actions panel (admin: status/vendor/cost/edit/delete; worker: Start → Complete, hold). */
  actionsPanel: boolean;
  /** Internal notes and office-only events in the timeline. */
  internalNotes: boolean;
  /** "Internal Message" switch on the composer (staff only). */
  internalToggle: boolean;
  /** Vendor value (admin only: Vendors is admin-only under RLS since 20261119090000). */
  vendor: boolean;
  /** Which price the viewer may see; null hides the Cost value. Mirrors the price-table RLS. */
  cost: "worker" | "landlord" | "both" | null;
  /** Cost / vendor are tappable to edit (admin). */
  costVendorEditable: boolean;
  /** Message box under the timeline. Landlords post tenant_visible comments (no internal toggle). */
  composer: boolean;
  /** Add-photo tile in the photos card. */
  addPhotos: boolean;
  /** Edit details / Delete under the actions panel. */
  editAndDelete: boolean;
  /** Worker status buttons: Start work / Put on hold / Mark Completed. */
  workerStatusActions: boolean;
  /** Admin "Change status" main control. */
  changeStatus: boolean;
}

const VISIBILITY: Record<RequestViewerRole, RequestSectionVisibility> = {
  admin: {
    actionsPanel: true,
    internalNotes: true,
    internalToggle: true,
    vendor: true,
    cost: "both",
    costVendorEditable: true,
    composer: true,
    addPhotos: true,
    editAndDelete: true,
    workerStatusActions: false,
    changeStatus: true,
  },
  maintenance: {
    actionsPanel: true,
    internalNotes: true,
    internalToggle: true,
    vendor: false,
    cost: "worker",
    costVendorEditable: false,
    composer: true,
    addPhotos: true,
    editAndDelete: false,
    workerStatusActions: true,
    changeStatus: false,
  },
  tenant: {
    actionsPanel: false,
    internalNotes: false,
    internalToggle: false,
    vendor: false,
    cost: null,
    costVendorEditable: false,
    composer: true,
    addPhotos: true,
    editAndDelete: false,
    workerStatusActions: false,
    changeStatus: false,
  },
  landlord: {
    actionsPanel: false,
    internalNotes: false,
    internalToggle: false,
    vendor: false,
    cost: "landlord",
    costVendorEditable: false,
    composer: true,
    addPhotos: false,
    editAndDelete: false,
    workerStatusActions: false,
    changeStatus: false,
  },
  // Unknown role: read-only. No actions, no message box, no photos, no prices.
  viewer: {
    actionsPanel: false,
    internalNotes: false,
    internalToggle: false,
    vendor: false,
    cost: null,
    costVendorEditable: false,
    composer: false,
    addPhotos: false,
    editAndDelete: false,
    workerStatusActions: false,
    changeStatus: false,
  },
};

export function sectionsForRole(role: RequestViewerRole): RequestSectionVisibility {
  return VISIBILITY[role];
}

/** What one viewer may see and do on one request. */
export interface RequestPermissions {
  /** sectionsForRole(role), narrowed for this request. A copy, never the shared role table. */
  visibility: RequestSectionVisibility;
  /** Worker who does not hold this job: no messages, no photos, no tenant name. */
  outsider: boolean;
  /** May post on the timeline (the page still closes the composer once completed). */
  canSend: boolean;
  /** May upload photos, including retrying their own failed uploads. */
  canAddPhotos: boolean;
  /** Tenant may see and answer "Is it fixed?" / "Still a problem". */
  canAnswerFix: boolean;
}

/**
 * The one place that decides who may post on a request's timeline, upload
 * photos to it (add, retry a failed upload, re-upload a missing file, proof
 * photos in the mark-completed dialog) and answer the tenant fix check.
 * Mirrors RLS:
 * - a worker who does not hold the job cannot message on it or add photos
 *   (`workerHoldsJob` in request-helpers.ts fails closed when the staff id is missing);
 * - a tenant viewing a landlord-filed request on their unit is view only (D3):
 *   no messages, photos or fix answers.
 *
 * Internal notes stay on the role table. Other writes still follow `visibility`
 * by role: status changes, pool accept (`workerStatusActions`), reopen, admin
 * edit / delete / cost / vendor. Release uses `outsider`. Start, Complete, and
 * Hold stay on screen; the page withholds `onChangeStatus` unless the worker
 * holds the job, which disables those buttons.
 */
export function requestPermissions(
  role: RequestViewerRole,
  order: Pick<WorkOrder, "assigned_staff_id" | "submitted_by_landlord_id">,
  viewerStaffId: number | null | undefined,
): RequestPermissions {
  const base = { ...sectionsForRole(role) };
  const outsider = role === "maintenance" && !workerHoldsJob(order, viewerStaffId);
  const tenantViewOnly = role === "tenant" && isReportedByOther(order);
  const visibility: RequestSectionVisibility =
    outsider || tenantViewOnly ? { ...base, composer: false, addPhotos: false } : base;
  return {
    visibility,
    outsider,
    canSend: visibility.composer,
    canAddPhotos: visibility.addPhotos,
    canAnswerFix: role === "tenant" && !tenantViewOnly,
  };
}

/**
 * Viewer role from the app flags (useApp()). The app exposes isAdmin / isTenant /
 * isLandlord and canEditWorkOrders. Only a non-admin who may edit work orders
 * is the worker; anyone else (role not known, or no edit right) gets the
 * read-only `viewer` role rather than worker controls.
 */
export function viewerRoleFrom(app: {
  isAdmin: boolean;
  isTenant: boolean;
  isLandlord: boolean;
  canEditWorkOrders: boolean;
}): RequestViewerRole {
  if (app.isAdmin) return "admin";
  if (app.isTenant) return "tenant";
  if (app.isLandlord) return "landlord";
  if (app.canEditWorkOrders) return "maintenance";
  return "viewer";
}

/**
 * Back link per role ("‹ My Jobs" for workers). Every role's list lives at
 * /maintenance (the worker shell renders My Jobs there; there is no /my-jobs route).
 * Labels match the nav and page titles (terminology D17).
 */
export function backLinkFor(role: RequestViewerRole): { label: string; to: string } {
  switch (role) {
    case "tenant":
      return { label: "Maintenance Requests", to: "/maintenance" };
    case "maintenance":
      return { label: "My Jobs", to: "/maintenance" };
    default:
      return { label: "Maintenance Requests", to: "/maintenance" };
  }
}

const FROM_LABELS: Partial<Record<Route["name"], string>> = {
  dashboard: "Dashboard",
  home: "Home",
  calendar: "Calendar",
  messages: "Messages",
  properties: "Properties",
  property: "Property",
  tenant: "Tenant",
  people: "People",
};

/**
 * Back link that honours `?from=<encoded path>` (set by the maintenance list
 * and calendar so Back returns to the same view, filters included). Only a
 * safe internal path (safeInternalPath: same origin, a real portal route) that
 * is not another request page is used; anything else falls back to
 * backLinkFor(role).
 */
export function backLinkFromSearch(
  role: RequestViewerRole,
  search: string,
  origin: string,
): { label: string; to: string } {
  const fallback = backLinkFor(role);
  const raw = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("from");
  const pathname = safeInternalPath(raw, origin);
  if (!raw || !pathname) return fallback;
  const route = parseRoute(pathname);
  if (route.name === "request") return fallback;
  // safeInternalPath keeps the path only; carry the list's own query (filters, view) back too.
  const query = new URL(raw, origin).search;
  const label = route.name === "maintenance" ? fallback.label : (FROM_LABELS[route.name] ?? "Back");
  return { label, to: `${pathname}${query}` };
}

/**
 * Primary button on the "This request isn't available" state (spec §3):
 * admin → Dashboard, worker → My Jobs, tenant / landlord → Home.
 */
export function notAvailableActionFor(role: RequestViewerRole): { label: string; to: string } {
  switch (role) {
    case "admin":
      return { label: "Go to Dashboard", to: "/" };
    case "maintenance":
      return { label: "Go to My Jobs", to: "/maintenance" };
    default:
      return { label: "Go to Home", to: "/home" };
  }
}
