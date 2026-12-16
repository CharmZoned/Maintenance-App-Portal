// ── Core entities ──────────────────────────────────────────────────

/** UI keys — map 1:1 to Properties.property_type CHECK via propertyTypeToDb. */
export type PropertyType =
  | "single_family"
  | "multi_family"
  | "condo"
  | "townhouse"
  | "apartment_building"
  | "commercial"
  | "other";

export const PROPERTY_TYPES: PropertyType[] = [
  "single_family",
  "multi_family",
  "condo",
  "townhouse",
  "apartment_building",
  "commercial",
  "other",
];

export const PROPERTY_TYPE_LABELS: Record<PropertyType, string> = {
  single_family: "Single-family",
  multi_family: "Multi-family",
  condo: "Condo",
  townhouse: "Townhouse",
  apartment_building: "Apartment building",
  commercial: "Commercial",
  other: "Other",
};

export function isPropertyType(value: string): value is PropertyType {
  return (PROPERTY_TYPES as string[]).includes(value);
}

export interface Landlord {
  id: number;
  first_name: string;
  last_name: string;
  company_name: string | null;
  email: string;
  phone: string | null;
  preferred_contact: string | null;
  notes: string | null;
  created_at: string;
}

export interface Property {
  id: number;
  name: string;
  type: PropertyType;
  address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
  year_built: number | null;
  notes: string | null;
  color: string;
  landlord_id: number;
  landlord_name?: string | null;
  created_at: string;
  // Joined
  unit_count?: number;
  occupied_count?: number;
}

/** Occupancy only — live Units.status CHECK is Occupied | Vacant. */
export type UnitStatus = "vacant" | "occupied";

export const UNIT_STATUSES: UnitStatus[] = ["vacant", "occupied"];

export function isUnitStatus(value: string): value is UnitStatus {
  return (UNIT_STATUSES as string[]).includes(value);
}

/**
 * Turnaround / rehab — live Units.readiness_status CHECK.
 * Former UI “turnover” maps here (not Units.status).
 */
export type UnitReadiness =
  | "ready"
  | "turnover_needed"
  | "turnover_in_progress"
  | "rehab_needed"
  | "rehab_in_progress";

export const UNIT_READINESSES: UnitReadiness[] = [
  "ready",
  "turnover_needed",
  "turnover_in_progress",
  "rehab_needed",
  "rehab_in_progress",
];

export const UNIT_READINESS_LABELS: Record<UnitReadiness, string> = {
  ready: "Ready for Move-In",
  turnover_needed: "Turnover Needed",
  turnover_in_progress: "Turnover in Progress",
  rehab_needed: "Rehab Needed",
  rehab_in_progress: "Rehab in progress",
};

export function isUnitReadiness(value: string): value is UnitReadiness {
  return (UNIT_READINESSES as string[]).includes(value);
}

export interface Unit {
  id: number;
  property_id: number;
  name: string;
  bedrooms: number;
  bathrooms: number;
  sqft: number | null;
  market_rent: number;
  status: UnitStatus;
  readiness_status: UnitReadiness;
  notes: string | null;
  created_at: string;
  // Joined
  property_name?: string | null;
  property_color?: string | null;
  property_address?: string | null;
  property_city?: string | null;
  active_lease_id?: number | null;
  active_tenant_name?: string | null;
}

export interface Tenant {
  id: number;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  date_of_birth: string | null;
  emergency_contact: string | null;
  employer: string | null;
  monthly_income: number | null;
  notes: string | null;
  created_at: string;
  // Joined (active lease)
  active_unit_id?: number | null;
  active_unit_name?: string | null;
  active_property_name?: string | null;
}

export type LeaseStatus = "upcoming" | "active" | "ended" | "cancelled";

export interface Lease {
  id: number;
  unit_id: number;
  primary_tenant_id: number | null;
  start_date: string;
  end_date: string;
  monthly_rent: number;
  deposit: number;
  rent_due_day: number;
  late_fee: number;
  status: LeaseStatus;
  notes: string | null;
  created_at: string;
  // Joined
  unit_name?: string | null;
  property_id?: number | null;
  property_name?: string | null;
  property_color?: string | null;
  tenant_first_name?: string | null;
  tenant_last_name?: string | null;
  tenant_email?: string | null;
  tenant_phone?: string | null;
  property_address?: string | null;
  property_city?: string | null;
  landlord_id?: number | null;
  /** Only with listLeases({ include_people: true }): the property's landlord (person, else company). */
  landlord_name?: string | null;
  /** Only with listLeases({ include_people: true }): every tenant on the lease, primary first. */
  tenants?: LeaseTenantName[];
}

export interface LeaseTenantName {
  id: number;
  first_name: string | null;
  last_name: string | null;
}

export type ChargeStatus = "open" | "partial" | "paid" | "overdue" | "waived";

export interface RentCharge {
  id: number;
  lease_id: number;
  period: string;
  due_date: string;
  amount: number;
  amount_paid: number;
  status: ChargeStatus;
  notes: string | null;
  created_at: string;
  // Joined
  unit_id?: number | null;
  lease_rent?: number | null;
  rent_due_day?: number | null;
  unit_name?: string | null;
  property_id?: number | null;
  property_name?: string | null;
  property_color?: string | null;
  tenant_id?: number | null;
  tenant_first_name?: string | null;
  tenant_last_name?: string | null;
}

export type PaymentMethod = "cash" | "check" | "ach" | "credit" | "other";

export interface Payment {
  id: number;
  charge_id: number;
  paid_at: string;
  amount: number;
  method: PaymentMethod;
  reference: string | null;
  notes: string | null;
}

export type VendorCategory = "plumber" | "electrician" | "hvac" | "handyman" | "cleaning" | "landscaping" | "general";

export interface Vendor {
  id: number;
  name: string;
  category: VendorCategory;
  phone: string | null;
  email: string | null;
  notes: string | null;
  color: string;
  created_at: string;
}

export type WorkOrderPriority = "low" | "normal" | "high" | "urgent";
/** Maps to live Supabase CHECK: Open | Scheduled | In Progress | On Hold | Closed */
export type WorkOrderStatus = "open" | "scheduled" | "in_progress" | "on_hold" | "closed";

/** Canonical UI statuses — map 1:1 to MaintenanceRequests_status_check via workOrderStatusToDb. */
export const WORK_ORDER_STATUSES: WorkOrderStatus[] = [
  "open",
  "scheduled",
  "in_progress",
  "on_hold",
  "closed",
];

export type MaintenanceCategory =
  | "Plumbing"
  | "Electrical"
  | "Heating / AC"
  | "Appliance"
  | "Pest control"
  | "Locks / keys / doors"
  | "Windows"
  | "Roof / leaks"
  | "Mold / water damage"
  | "Exterior / yard"
  | "General repair"
  | "Other";

/** Canonical categories — must stay 1:1 with MaintenanceRequests_category_check. */
export const MAINTENANCE_CATEGORIES: MaintenanceCategory[] = [
  "Plumbing",
  "Electrical",
  "Heating / AC",
  "Appliance",
  "Pest control",
  "Locks / keys / doors",
  "Windows",
  "Roof / leaks",
  "Mold / water damage",
  "Exterior / yard",
  "General repair",
  "Other",
];

export function isMaintenanceCategory(value: string): value is MaintenanceCategory {
  return (MAINTENANCE_CATEGORIES as string[]).includes(value);
}

export function isWorkOrderStatus(value: string): value is WorkOrderStatus {
  return (WORK_ORDER_STATUSES as string[]).includes(value);
}

export type CommentVisibility = "tenant_visible" | "internal";

export interface WorkOrder {
  id: number;
  request_number?: string | null;
  property_id: number | null;
  unit_id: number | null;
  tenant_id: number | null;
  submitted_by_landlord_id?: number | null;
  vendor_id: number | null;
  title: string;
  description: string | null;
  category: MaintenanceCategory | string;
  priority: WorkOrderPriority;
  status: WorkOrderStatus;
  permission_to_enter: boolean;
  assigned_staff_id?: number | null;
  /** Visit: start of the arrival window (DB `scheduled_for`). */
  scheduled_at: string | null;
  /**
   * Visit: end of the arrival window (DB `scheduled_end_at`). Null = no window:
   * a date only (noon-UTC sentinel) or an arrival time only. Format with
   * `formatVisit` (lib/request-status).
   */
  scheduled_end_at?: string | null;
  completed_at: string | null;
  /**
   * What the worker is paid (MaintenanceRequestWorkerPrices). Readable by admin,
   * the assigned worker, and workers viewing the job in the pool; null otherwise.
   */
  worker_price: number | null;
  /**
   * What the landlord is billed (MaintenanceRequestLandlordPrices). Readable by
   * admin and the owning landlord; null otherwise.
   */
  landlord_price: number | null;
  /** Internal staff notes (MaintenanceRequestStaffNotes); always null for landlord/tenant. */
  notes: string | null;
  resolution_notes?: string | null;
  hold_reason?: string | null;
  next_follow_up_date?: string | null;
  created_at: string;
  /** Worker job pool (20261118190000): when an admin offered it, a worker accepted it, or last released it. */
  offered_at?: string | null;
  accepted_at?: string | null;
  released_at?: string | null;
  /** Tenant's answer after completion: "confirmed" | "not_fixed"; cleared when reopened. */
  tenant_fix_response?: "confirmed" | "not_fixed" | null;
  tenant_fix_responded_at?: string | null;
  tenant_fix_note?: string | null;
  // Joined
  property_name?: string | null;
  property_color?: string | null;
  unit_name?: string | null;
  tenant_first_name?: string | null;
  tenant_last_name?: string | null;
  vendor_name?: string | null;
  vendor_color?: string | null;
}

export interface TenantHomeContext {
  tenant_id: number;
  unit_id: number | null;
  unit_label: string | null;
  property_id: number | null;
  property_name: string | null;
  /** Formatted property address from Properties columns, when present. */
  property_address: string | null;
}

export interface MaintenancePhoto {
  id: number;
  maintenance_request_id: number;
  storage_path: string;
  caption: string | null;
  created_at: string;
  uploaded_by_role: string | null;
  /** Auth user who added it (the completion-photo rule counts only the worker's own). */
  uploaded_by_user_id?: string | null;
  /** Signed URL for display (ephemeral). */
  url?: string | null;
  /**
   * Storage reported no file at storage_path: the row was saved but the upload
   * never finished. Such a photo does not prove a fix.
   */
  missing?: boolean;
}

export interface MaintenanceComment {
  id: number;
  maintenance_request_id: number;
  body: string;
  visibility: CommentVisibility;
  author_role: string | null;
  author_staff_id: number | null;
  author_tenant_id: number | null;
  /** Auth user who wrote the comment (for landlord "You" and multi-author threads). */
  author_user_id?: string | null;
  created_at: string;
}

export interface MaintenanceStatusEvent {
  id: number;
  maintenance_request_id: number;
  from_status: string | null;
  to_status: string;
  changed_by_role: string | null;
  /** Auth user who made the change (null for system / deleted users). */
  changed_by_user_id?: string | null;
  note: string | null;
  created_at: string;
}

export type DocumentVisibility = "tenant" | "staff" | "landlord";

export type PropertyDocumentCategory = "lease" | "addendum" | "notice" | "other";

export interface PropertyDocument {
  id: number;
  property_id: number;
  unit_id: number | null;
  title: string;
  file_name: string;
  content_type: string | null;
  byte_size: number | null;
  storage_path: string;
  visibility: DocumentVisibility;
  /** LD-29 / LP-B2 category CHECK; prefer over title heuristics for badges/chips. */
  category?: PropertyDocumentCategory | string | null;
  uploaded_by_role: string | null;
  notes: string | null;
  created_at: string;
  unit_name?: string | null;
  property_name?: string | null;
}

export type ApplicationStatus = "new" | "screening" | "approved" | "declined" | "withdrawn";

export interface Application {
  id: number;
  unit_id: number | null;
  first_name: string;
  last_name: string;
  email: string | null;
  phone: string | null;
  monthly_income: number | null;
  employer: string | null;
  desired_move_in: string | null;
  status: ApplicationStatus;
  notes: string | null;
  created_at: string;
  unit_name?: string | null;
  property_name?: string | null;
}

export interface DashboardSummary {
  period: string;
  properties: number;
  units: number;
  occupied: number;
  vacant: number;
  occupancy_rate: number;
  active_leases: number;
  upcoming_move_outs: number;
  month_outstanding: number;
  month_collected: number;
  overdue_total: number;
  overdue_count: number;
  open_work_orders: number;
  urgent_work_orders: number;
  recent_work_orders: {
    id: number; title: string; priority: string; status: string;
    property_name: string | null; unit_name: string | null; created_at: string;
  }[];
  upcoming_expirations: {
    id: number; end_date: string;
    tenant_first_name: string | null; tenant_last_name: string | null;
    unit_name: string | null; property_name: string | null;
  }[];
}

// ── Input types for mutations ──────────────────────────────────────

export type NewProperty = Partial<Omit<Property, "id" | "created_at" | "unit_count" | "occupied_count" | "landlord_name">> & {
  name: string;
  landlord_id: number;
};
export type NewLandlord = Partial<Omit<Landlord, "id" | "created_at">> & {
  first_name: string;
  last_name: string;
  email: string;
};
export type NewUnit = Partial<Omit<Unit, "id" | "created_at" | "property_name" | "property_color" | "property_address" | "property_city" | "active_lease_id" | "active_tenant_name">> & { property_id: number; name: string };
export type NewTenant = Partial<Omit<Tenant, "id" | "created_at" | "active_unit_id" | "active_unit_name" | "active_property_name">> & { first_name: string; last_name: string };
export type NewLease = Partial<Omit<Lease, "id" | "created_at" | "unit_name" | "property_id" | "property_name" | "property_color" | "tenant_first_name" | "tenant_last_name" | "tenant_email" | "tenant_phone">> & { unit_id: number; start_date: string; end_date: string };
export type NewWorkOrder = Partial<
  Omit<
    WorkOrder,
    | "id"
    | "created_at"
    | "property_name"
    | "property_color"
    | "unit_name"
    | "tenant_first_name"
    | "tenant_last_name"
    | "vendor_name"
    | "vendor_color"
    | "request_number"
  >
> & { title: string };
export type NewVendor = Partial<Omit<Vendor, "id" | "created_at">> & { name: string };
export type NewApplication = Partial<Omit<Application, "id" | "created_at" | "unit_name" | "property_name">> & { first_name: string; last_name: string };
