import type { RequestViewerRole } from "@/lib/request-timeline";
import { parseRoute, type Route } from "@/hooks/use-router";
import { safeInternalPath } from "@/lib/safe-redirect";
import { isLandlordFiledRequest } from "@/lib/request-reporters";
import type { WorkOrder } from "@/types";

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
  /** "Internal only" switch on the composer (staff only). */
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
  /** Worker status buttons: Start work / Put on hold / Mark completed. */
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

/**
 * A worker looking at a job they do not hold (a pool offer, or one assigned to
 * someone else): RLS refuses messages and photos from them, so the page hides
 * the controls that could only fail, and leaves out the tenant's name.
 *
 * Fails closed: with no staff id yet (staff still loading, or the login has no
 * linked staff row) the viewer does not hold the job, because RLS only allows
 * the assigned staff id.
 */
export function workerHoldsJob(
  order: Pick<WorkOrder, "assigned_staff_id">,
  viewerStaffId: number | null | undefined,
): boolean {
  if (order.assigned_staff_id == null) return false;
  return viewerStaffId != null && order.assigned_staff_id === viewerStaffId;
}

/** What one viewer may see and do on one request. */
export interface RequestPermissions {
  /** sectionsForRole(role), narrowed for this request. */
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
 * - a worker who does not hold the job cannot message on it or add photos;
 * - a tenant viewing a landlord-filed request on their unit is view only (D3):
 *   no messages, photos or fix answers.
 *
 * Other writes still follow `visibility` by role: status changes, pool accept
 * (`workerStatusActions`), reopen, admin edit / delete / cost / vendor. Release
 * uses `outsider`. A new write on the page belongs here if its rule depends on
 * the request, not only the role.
 */
export function requestPermissions(
  role: RequestViewerRole,
  order: Pick<WorkOrder, "assigned_staff_id" | "submitted_by_landlord_id">,
  viewerStaffId: number | null | undefined,
): RequestPermissions {
  const base = { ...sectionsForRole(role) };
  const outsider = role === "maintenance" && !workerHoldsJob(order, viewerStaffId);
  const tenantViewOnly = role === "tenant" && isLandlordFiledRequest(order);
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
 * Back link per role ("‹ My jobs" for workers). Every role's list lives at
 * /maintenance (the worker shell renders My jobs there; there is no /my-jobs route).
 */
export function backLinkFor(role: RequestViewerRole): { label: string; to: string } {
  switch (role) {
    case "tenant":
      return { label: "Requests", to: "/maintenance" };
    case "maintenance":
      return { label: "My jobs", to: "/maintenance" };
    default:
      return { label: "Maintenance", to: "/maintenance" };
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
 * admin → Dashboard, worker → My jobs, tenant / landlord → Home.
 */
export function notAvailableActionFor(role: RequestViewerRole): { label: string; to: string } {
  switch (role) {
    case "admin":
      return { label: "Go to Dashboard", to: "/" };
    case "maintenance":
      return { label: "Go to My jobs", to: "/maintenance" };
    default:
      return { label: "Go to Home", to: "/home" };
  }
}
