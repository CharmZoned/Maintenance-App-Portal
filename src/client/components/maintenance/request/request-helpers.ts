import type { StaffMember, UserAccountRow } from "@/lib/data";
import { officeMessageHref } from "@/lib/messages";
import { requestDayWord } from "@/lib/request-status";
import type { MaintenancePhoto, WorkOrder } from "@/types";

/**
 * Pure helpers for the request page (labels, people, place). Re-exported
 * from request-detail-page.tsx, where they lived before the WS-4a split.
 */

/** "#MR-001000", or "#<id>" for rows without a request number. */
export function requestNumberLabel(order: Pick<WorkOrder, "id" | "request_number">): string {
  const raw = order.request_number?.trim();
  if (!raw) return `#${order.id}`;
  return raw.startsWith("#") ? raw : `#${raw}`;
}

export function personName(first?: string | null, last?: string | null): string {
  return [first, last].filter(Boolean).join(" ").trim();
}

type StaffLookup = ReadonlyMap<number, Pick<StaffMember, "first_name" | "last_name" | "job_title">>;

export function staffById(staff: readonly StaffMember[]): Map<number, StaffMember> {
  return new Map(staff.map((s) => [s.id, s]));
}

/** The assigned worker's real name, or null. Never "Assigned (staff)". */
export function assigneeName(order: Pick<WorkOrder, "assigned_staff_id">, staff: StaffLookup): string | null {
  if (order.assigned_staff_id == null) return null;
  const s = staff.get(order.assigned_staff_id);
  return s ? personName(s.first_name, s.last_name) || null : null;
}

/**
 * "Unit 1A · Maple Court"; "Common area · Maple Court" when the request has a
 * property but no unit; "" when neither is readable (e.g. a pooled job).
 */
export function placeLabel(order: Pick<WorkOrder, "unit_name" | "property_name">): string {
  const unit = order.unit_name?.trim();
  const property = order.property_name?.trim();
  if (unit && property) return `Unit ${unit} · ${property}`;
  if (unit) return `Unit ${unit}`;
  if (property) return `Common area · ${property}`;
  return "";
}

/** Day form: "Today", "Yesterday", or "Sat 14 Nov" — the one shared day word (requestDayWord). */
export function dayStamp(iso: string | null | undefined, now: Date = new Date()): string {
  return requestDayWord(iso, now);
}

/**
 * Who can be picked in "Assign to": staff whose login is an APPROVED worker
 * account, plus staff with no login at all. Pending / rejected / suspended
 * accounts (e.g. a worker still in the approval queue) and admin logins are
 * left out. The current assignee always stays in the list. Without the
 * accounts list (it failed to load) every staff record is offered.
 */
export function assignableStaff(
  staff: readonly StaffMember[],
  accounts: readonly Pick<UserAccountRow, "staff_id" | "email" | "role" | "account_status">[],
  currentAssigneeId: number | null | undefined,
): StaffMember[] {
  if (accounts.length === 0) return [...staff];
  return staff.filter((s) => {
    if (s.id === currentAssigneeId) return true;
    const email = s.email?.trim().toLowerCase();
    const linked = accounts.filter(
      (a) => a.staff_id === s.id || (email && a.email?.trim().toLowerCase() === email),
    );
    if (linked.length === 0) return true;
    return linked.some((a) => a.role === "maintenance" && a.account_status === "approved");
  });
}

/**
 * Staff a v2 job can be offered to: active, with an approved maintenance
 * login linked by staff_id (the server's v2_is_bookable_worker; review r2
 * minor 6). Staff with no login are left out. With no account list (it could
 * not be loaded) every active staff member is kept and the server decides.
 */
export function offerableStaff(
  staff: readonly StaffMember[],
  accounts: readonly Pick<UserAccountRow, "staff_id" | "role" | "account_status">[],
): StaffMember[] {
  const active = staff.filter((s) => s.active !== false);
  if (accounts.length === 0) return active;
  return active.filter((s) =>
    accounts.some((a) => a.staff_id === s.id && a.role === "maintenance" && a.account_status === "approved"),
  );
}

/** Staff record behind a login: user_roles.staff_id, else the Staff row with the same email. */
export function staffIdForAccount(
  account: Pick<UserAccountRow, "staff_id" | "email">,
  staff: readonly Pick<StaffMember, "id" | "email">[],
): number | null {
  if (account.staff_id != null) return account.staff_id;
  const email = account.email?.trim().toLowerCase();
  if (!email) return null;
  return staff.find((s) => s.email?.trim().toLowerCase() === email)?.id ?? null;
}

/** Who added a photo, by the uploader role stored on the row (lightbox caption). */
export function photoAuthor(
  photo: MaintenancePhoto,
  names: { tenant: string; assignee: string | null },
): string {
  switch (photo.uploaded_by_role) {
    case "tenant":
      return names.tenant || "Tenant";
    case "maintenance":
      return names.assignee || "Maintenance";
    case "landlord":
      return "Landlord";
    default:
      return "Landlord Gopher";
  }
}

/** "MR-001000" (no "#"), for the office message's About line. */
function plainRequestNumber(order: Pick<WorkOrder, "id" | "request_number">): string {
  return requestNumberLabel(order).replace(/^#/, "");
}

/** Office thread link with "About: Maple Court · Unit 1A · MR-001000 · Kitchen faucet leaking". */
export function officeHrefForRequest(
  order: Pick<WorkOrder, "id" | "request_number" | "title" | "property_name" | "unit_name">,
): string {
  const unit = order.unit_name?.trim();
  return officeMessageHref({
    about: [order.property_name, unit ? `Unit ${unit}` : null, plainRequestNumber(order), order.title],
    requestId: order.id,
  });
}

/**
 * A worker looking at a job they do not hold (a pool offer, or one assigned to
 * someone else): RLS refuses messages and photos from them, so the page hides
 * the controls that could only fail, and leaves out the tenant's name.
 */
export function workerHoldsJob(
  order: Pick<WorkOrder, "assigned_staff_id">,
  viewerStaffId: number | null | undefined,
): boolean {
  if (order.assigned_staff_id == null || viewerStaffId == null) return false;
  return order.assigned_staff_id === viewerStaffId;
}
