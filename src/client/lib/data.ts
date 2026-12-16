import { supabase } from "./supabase";
import { centsToDollars, sumCents, toCents } from "./money";
import type { BilledRow } from "./billed-spend";
import {
  mapLandlord,
  mapProperty,
  mapUnit,
  mapTenant,
  mapLease,
  mapCharge,
  mapPayment,
  mapVendor,
  mapWorkOrder,
  mapApplication,
  propertyToInsert,
  propertyTypeToDb,
  unitReadinessToDb,
  unitStatusToDb,
  workOrderStatusToDb,
  workOrderPriorityToDb,
  workOrderStatusFromDb,
  workOrderPriorityFromDb,
  WORK_ORDER_OPEN_STATUSES_DB,
  maintenanceCategoryToDb,
} from "./mappers";
import type {
  Landlord,
  Property,
  Unit,
  Tenant,
  Lease,
  LeaseTenantName,
  RentCharge,
  Payment,
  Vendor,
  WorkOrder,
  Application,
  NewProperty,
  NewUnit,
  NewTenant,
  NewLease,
  NewWorkOrder,
  NewVendor,
  NewLandlord,
  NewApplication,
  DashboardSummary,
  UnitStatus,
  WorkOrderStatus,
  ApplicationStatus,
  MaintenancePhoto,
  MaintenanceComment,
  MaintenanceStatusEvent,
  CommentVisibility,
  MaintenanceCategory,
  WorkOrderPriority,
  TenantHomeContext,
  PropertyDocument,
  DocumentVisibility,
} from "../types";
import type { AccountStatus, AppRole, Json, Tables } from "../types.supabase";
import {
  LISTING_PROPERTY_TYPES,
  ListingConflictError,
  isListingConflictMessage,
  listingPhotoExtension,
  listingPhotoFileProblem,
  listingPhotoPublishPath,
  normalizeListingFields,
  withOneCover,
  type ListingDraft,
  type ListingDraftPhoto,
  type ListingFields,
  type ListingPhotoBucket,
  type ListingPropertyType,
  type PublishResult,
  type PublishedListing,
  type UnitListingEvent,
  type UnitListingStatus,
} from "./listing-publishing";
import { friendlyAccountError } from "./account-errors";

export interface UserAccountRow {
  user_id: string;
  email: string | null;
  role: AppRole | null;
  landlord_id: number | null;
  tenant_id: number | null;
  staff_id: number | null;
  account_status: AccountStatus;
  created_at: string;
  /**
   * From list RPC after migration 20261114070000.
   * `null` = unconfirmed (UI blocks Approve). `undefined` = column absent
   * (FE ahead of live mig) — do not block UI; server enforces after apply.
   */
  email_confirmed_at?: string | null;
  /** Sign-up details from auth metadata (admin list RPC, 20261124090000). */
  full_name?: string | null;
  /** What the person chose at registration. `null` = not stated. */
  intent_role?: "tenant" | "landlord" | null;
  signup_address?: string | null;
  phone?: string | null;
}

export interface StaffMember {
  id: number;
  first_name: string;
  last_name: string;
  email: string;
  job_title: string | null;
  gets_request_alerts: boolean;
  /** Optional so older fixtures still type-check; listStaff always sets them. */
  phone?: string | null;
  company_name?: string | null;
  services?: string[];
  /** Office flag; false = no longer takes new work. */
  active?: boolean;
}

export interface NewStaffMember {
  first_name: string;
  last_name: string;
  email: string;
  phone?: string | null;
  company_name?: string | null;
  job_title?: string | null;
  services?: string[];
  gets_request_alerts?: boolean;
  active?: boolean;
}

function throwSb(error: { message: string } | null): never {
  throw new Error(error?.message || "Supabase request failed");
}

/** PostgREST default max-rows is 1000 — page so list/KPI paths are not silently truncated. */
const REST_PAGE_SIZE = 1000;

/** Chunk size for PostgREST `.in()` filters (URL length / practical batching). */
const IN_FILTER_CHUNK = 200;

export async function selectAllPages<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const out: T[] = [];
  for (let from = 0; ; from += REST_PAGE_SIZE) {
    const { data, error } = await fetchPage(from, from + REST_PAGE_SIZE - 1);
    if (error) throwSb(error);
    const rows = data ?? [];
    out.push(...rows);
    if (rows.length < REST_PAGE_SIZE) break;
  }
  return out;
}

/**
 * Lookup read for an `.in()` list, split into IN_FILTER_CHUNK-sized requests so
 * long id lists never overflow the URL. Errors yield no rows for that chunk —
 * this is for display-only enrichment (names, labels), never for money totals.
 */
async function selectInChunks<T>(
  ids: number[],
  fetchChunk: (chunk: number[]) => PromiseLike<{ data: T[] | null; error: unknown }>,
): Promise<T[]> {
  const unique = [...new Set(ids)];
  const out: T[] = [];
  for (let i = 0; i < unique.length; i += IN_FILTER_CHUNK) {
    const { data } = await fetchChunk(unique.slice(i, i + IN_FILTER_CHUNK));
    out.push(...(data ?? []));
  }
  return out;
}

/** selectInChunks that throws on the first failed chunk instead of skipping it. */
async function selectInChunksOrThrow<T>(
  ids: number[],
  fetchChunk: (chunk: number[]) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
): Promise<T[]> {
  const unique = [...new Set(ids)];
  const out: T[] = [];
  for (let i = 0; i < unique.length; i += IN_FILTER_CHUNK) {
    const { data, error } = await fetchChunk(unique.slice(i, i + IN_FILTER_CHUNK));
    if (error) throwSb(error);
    out.push(...(data ?? []));
  }
  return out;
}

async function assertOk<T>(result: { data: T; error: { message: string } | null }): Promise<T> {
  if (result.error) throwSb(result.error);
  return result.data;
}

// ── Landlords ─────────────────────────────────────────────────────

export async function listLandlords(): Promise<Landlord[]> {
  const { data, error } = await supabase.from("Landlords").select("*").order("last_name");
  if (error) throwSb(error);
  return (data ?? []).map(mapLandlord);
}

export async function getLandlord(id: number): Promise<Landlord> {
  const { data, error } = await supabase.from("Landlords").select("*").eq("id", id).single();
  if (error) throwSb(error);
  return mapLandlord(data!);
}

export async function createLandlord(input: NewLandlord): Promise<Landlord> {
  const { data, error } = await supabase
    .from("Landlords")
    .insert({
      first_name: input.first_name,
      last_name: input.last_name,
      email: input.email,
      company_name: input.company_name ?? null,
      mobile_phone: input.phone ?? null,
      preferred_contact: input.preferred_contact ?? null,
      notes: input.notes ?? null,
    })
    .select("*")
    .single();
  if (error) throwSb(error);
  return mapLandlord(data!);
}

export async function updateLandlord(id: number, patch: Partial<NewLandlord>): Promise<Landlord> {
  const row: Record<string, unknown> = {};
  if (patch.first_name !== undefined) row.first_name = patch.first_name;
  if (patch.last_name !== undefined) row.last_name = patch.last_name;
  if (patch.email !== undefined) row.email = patch.email;
  if (patch.company_name !== undefined) row.company_name = patch.company_name;
  if (patch.phone !== undefined) row.mobile_phone = patch.phone;
  if (patch.preferred_contact !== undefined) row.preferred_contact = patch.preferred_contact;
  if (patch.notes !== undefined) row.notes = patch.notes;
  const { data, error } = await supabase.from("Landlords").update(row as never).eq("id", id).select("*").single();
  if (error) throwSb(error);
  return mapLandlord(data!);
}

export async function deleteLandlord(id: number): Promise<void> {
  const { error } = await supabase.from("Landlords").delete().eq("id", id);
  if (error) throwSb(error);
}

// ── Properties ────────────────────────────────────────────────────

export async function listProperties(): Promise<Property[]> {
  const [{ data: props, error: pErr }, { data: units, error: uErr }, { data: landlords, error: lErr }] =
    await Promise.all([
      supabase.from("Properties").select("*").order("property_name"),
      supabase.from("Units").select("id, property_id, status"),
      supabase.from("Landlords").select("id, first_name, last_name, company_name"),
    ]);
  if (pErr) throwSb(pErr);
  if (uErr) throwSb(uErr);
  if (lErr) throwSb(lErr);

  const landlordName = new Map(
    (landlords ?? []).map((l) => [
      l.id,
      l.company_name?.trim() || `${l.first_name} ${l.last_name}`.trim(),
    ]),
  );

  return (props ?? []).map((p) => {
    const punits = (units ?? []).filter((u) => u.property_id === p.id);
    const occupied = punits.filter((u) => lower(u.status) === "occupied").length;
    return mapProperty(p, {
      unit_count: punits.length,
      occupied_count: occupied,
      landlord_name: landlordName.get(p.landlord_id) ?? null,
    });
  });
}

function lower(s: string): string {
  return s.trim().toLowerCase();
}

export async function getProperty(id: number): Promise<Property> {
  const { data, error } = await supabase.from("Properties").select("*").eq("id", id).single();
  if (error) throwSb(error);
  let landlord_name: string | null = null;
  if (data!.landlord_id) {
    const { data: l } = await supabase
      .from("Landlords")
      .select("first_name, last_name, company_name")
      .eq("id", data!.landlord_id)
      .maybeSingle();
    if (l) landlord_name = l.company_name?.trim() || `${l.first_name} ${l.last_name}`.trim();
  }
  const { data: units } = await supabase.from("Units").select("id, status").eq("property_id", id);
  const occupied = (units ?? []).filter((u) => lower(u.status) === "occupied").length;
  return mapProperty(data!, {
    unit_count: units?.length ?? 0,
    occupied_count: occupied,
    landlord_name,
  });
}

export async function createProperty(input: NewProperty): Promise<Property> {
  if (!input.landlord_id) throw new Error("landlord_id is required");
  const row = propertyToInsert({
    name: input.name,
    type: input.type,
    address: input.address,
    city: input.city,
    state: input.state,
    zip: input.zip,
    year_built: input.year_built,
    notes: input.notes,
    color: input.color,
    landlord_id: input.landlord_id,
  });
  const { data, error } = await supabase.from("Properties").insert(row).select("*").single();
  if (error) throwSb(error);
  return mapProperty(data!);
}

export async function updateProperty(id: number, patch: Partial<NewProperty>): Promise<Property> {
  const row: Record<string, unknown> = {};
  if (patch.name !== undefined) row.property_name = patch.name;
  if (patch.type !== undefined) row.property_type = propertyTypeToDb(patch.type);
  if (patch.address !== undefined) row.street_address = patch.address?.trim() || "TBD";
  if (patch.city !== undefined) row.city = patch.city?.trim() || "TBD";
  if (patch.state !== undefined) row.state = patch.state?.trim() || "MD";
  if (patch.zip !== undefined) row.zip = patch.zip?.trim() || "00000";
  if (patch.year_built !== undefined) row.year_built = patch.year_built;
  if (patch.notes !== undefined) row.notes = patch.notes;
  if (patch.color !== undefined) row.color = patch.color;
  if (patch.landlord_id !== undefined) {
    if (!patch.landlord_id) throw new Error("landlord_id is required");
    row.landlord_id = patch.landlord_id;
  }
  const { data, error } = await supabase.from("Properties").update(row as never).eq("id", id).select("*").single();
  if (error) throwSb(error);
  return mapProperty(data!);
}

export async function deleteProperty(id: number): Promise<void> {
  // Remove storage objects before CASCADE deletes PropertyDocuments rows.
  // Under path-bound DELETE, remove must succeed while rows still exist; confirm
  // absence like deletePropertyDocument so a silent no-op cannot leave orphans.
  const { data: docs, error: docsErr } = await supabase
    .from("PropertyDocuments")
    .select("storage_path")
    .eq("property_id", id);
  if (docsErr) throwSb(docsErr);
  const paths = (docs ?? []).map((d) => d.storage_path).filter(Boolean);
  if (paths.length > 0) {
    const { data: removed, error: rmErr } = await supabase.storage
      .from("property-documents")
      .remove(paths);
    const removedSet = new Set((removed ?? []).map((o) => o.name));
    for (const path of paths) {
      if (removedSet.has(path)) continue;
      const presence = await propertyDocumentStoragePresence(path);
      if (presence === "present") {
        throw new Error(rmErr?.message || `Failed to remove document from storage: ${path}`);
      }
      if (presence === "unknown") {
        throw new Error(
          rmErr?.message ||
            `Could not confirm storage removal for ${path}; property left unchanged.`,
        );
      }
    }
  }

  const { error } = await supabase.from("Properties").delete().eq("id", id);
  if (error) throwSb(error);
}

// ── Units ─────────────────────────────────────────────────────────

export async function listUnits(propertyId?: number): Promise<Unit[]> {
  // Paged so a large portfolio is never silently cut at the REST row cap; the
  // id tiebreaker keeps page boundaries stable. Lookups below are chunked so the
  // portfolio-wide call (no propertyId) stays one bulk read, not one per property.
  const units = await selectAllPages<Tables<"Units">>((from, to) => {
    let q = supabase.from("Units").select("*").order("unit_label").order("id", { ascending: true });
    if (propertyId) q = q.eq("property_id", propertyId);
    return q.range(from, to);
  });

  const propIds = [...new Set(units.map((u) => u.property_id))];
  const props = await selectInChunks<{
    id: number;
    property_name: string | null;
    color: string;
    street_address: string;
    city: string;
  }>(propIds, (chunk) =>
    supabase.from("Properties").select("id, property_name, color, street_address, city").in("id", chunk),
  );
  const propMap = new Map(props.map((p) => [p.id, p]));

  const leases = await selectInChunks<{
    id: number;
    unit_id: number;
    primary_tenant_id: number | null;
    status: string;
  }>(
    units.map((u) => u.id),
    (chunk) =>
      supabase
        .from("Leases")
        .select("id, unit_id, primary_tenant_id, status")
        .in("unit_id", chunk)
        .eq("status", "active"),
  );

  const leaseByUnit = new Map(leases.map((l) => [l.unit_id, l]));
  const tenantIds = [...new Set(leases.map((l) => l.primary_tenant_id).filter(Boolean))] as number[];
  const tenants = await selectInChunks<{ id: number; first_name: string; last_name: string }>(tenantIds, (chunk) =>
    supabase.from("Tenants").select("id, first_name, last_name").in("id", chunk),
  );
  const tenantMap = new Map(tenants.map((t) => [t.id, t]));

  return units.map((u) => {
    const p = propMap.get(u.property_id);
    const lease = leaseByUnit.get(u.id);
    const t = lease?.primary_tenant_id ? tenantMap.get(lease.primary_tenant_id) : undefined;
    return mapUnit(u, {
      property_name: p?.property_name,
      property_color: p?.color,
      property_address: p?.street_address,
      property_city: p?.city,
      active_lease_id: lease?.id ?? null,
      active_tenant_name: t ? `${t.first_name} ${t.last_name}` : null,
    });
  });
}

export async function createUnit(input: NewUnit): Promise<Unit> {
  const { data, error } = await supabase
    .from("Units")
    .insert({
      property_id: input.property_id,
      unit_label: input.name,
      bedrooms: input.bedrooms ?? 1,
      bathrooms: input.bathrooms ?? 1,
      sqft: input.sqft ?? null,
      market_rent: input.market_rent ?? 0,
      status: unitStatusToDb((input.status as UnitStatus) ?? "vacant"),
      readiness_status: unitReadinessToDb(input.readiness_status ?? "ready"),
      notes: input.notes ?? null,
    })
    .select("*")
    .single();
  if (error) throwSb(error);
  return mapUnit(data!);
}

export async function updateUnit(id: number, patch: Partial<NewUnit>): Promise<Unit> {
  const row: Record<string, unknown> = {};
  if (patch.name !== undefined) row.unit_label = patch.name;
  if (patch.property_id !== undefined) row.property_id = patch.property_id;
  if (patch.bedrooms !== undefined) row.bedrooms = patch.bedrooms;
  if (patch.bathrooms !== undefined) row.bathrooms = patch.bathrooms;
  if (patch.sqft !== undefined) row.sqft = patch.sqft;
  if (patch.market_rent !== undefined) row.market_rent = patch.market_rent;
  if (patch.status !== undefined) row.status = unitStatusToDb(patch.status as UnitStatus);
  if (patch.readiness_status !== undefined) row.readiness_status = unitReadinessToDb(patch.readiness_status);
  if (patch.notes !== undefined) row.notes = patch.notes;
  const { data, error } = await supabase.from("Units").update(row as never).eq("id", id).select("*").single();
  if (error) throwSb(error);
  return mapUnit(data!);
}

export async function deleteUnit(id: number): Promise<void> {
  const { error } = await supabase.from("Units").delete().eq("id", id);
  if (error) throwSb(error);
}

// ── Tenants ───────────────────────────────────────────────────────

export async function listTenants(q?: string): Promise<Tenant[]> {
  const { data, error } = await supabase.from("Tenants").select("*").order("last_name");
  if (error) throwSb(error);
  let rows = data ?? [];
  if (q?.trim()) {
    const needle = q.trim().toLowerCase();
    rows = rows.filter(
      (t) =>
        t.first_name.toLowerCase().includes(needle) ||
        t.last_name.toLowerCase().includes(needle) ||
        (t.email && t.email.toLowerCase().includes(needle)),
    );
  }

  const unitIds = [...new Set(rows.map((t) => t.unit_id).filter(Boolean))] as number[];
  const { data: units } = unitIds.length
    ? await supabase.from("Units").select("id, unit_label, property_id").in("id", unitIds)
    : { data: [] as { id: number; unit_label: string; property_id: number }[] };
  const unitMap = new Map((units ?? []).map((u) => [u.id, u]));
  const propIds = [...new Set((units ?? []).map((u) => u.property_id))];
  const { data: props } = propIds.length
    ? await supabase.from("Properties").select("id, property_name").in("id", propIds)
    : { data: [] as { id: number; property_name: string | null }[] };
  const propMap = new Map((props ?? []).map((p) => [p.id, p]));

  return rows.map((t) => {
    const u = t.unit_id ? unitMap.get(t.unit_id) : undefined;
    const p = u ? propMap.get(u.property_id) : undefined;
    return mapTenant(t, {
      active_unit_id: t.unit_id,
      active_unit_name: u?.unit_label,
      active_property_name: p?.property_name,
    });
  });
}

export async function getTenant(id: number): Promise<Tenant> {
  const list = await listTenants();
  const t = list.find((x) => x.id === id);
  if (!t) throw new Error("Tenant not found");
  return t;
}

export async function createTenant(input: NewTenant): Promise<Tenant> {
  const email = input.email?.trim();
  if (!email) throw new Error("Email is required");
  const { data, error } = await supabase
    .from("Tenants")
    .insert({
      first_name: input.first_name,
      last_name: input.last_name,
      email,
      mobile_phone: input.phone ?? null,
      date_of_birth: input.date_of_birth ?? null,
      emergency_contact: input.emergency_contact ?? null,
      employer: input.employer ?? null,
      monthly_income: input.monthly_income ?? null,
      notes: input.notes ?? null,
      primary_on_lease: false,
      invite_to_app: false,
    })
    .select("*")
    .single();
  if (error) throwSb(error);
  return mapTenant(data!);
}

export async function updateTenant(id: number, patch: Partial<NewTenant>): Promise<Tenant> {
  const row: Record<string, unknown> = {};
  if (patch.first_name !== undefined) row.first_name = patch.first_name;
  if (patch.last_name !== undefined) row.last_name = patch.last_name;
  if (patch.email !== undefined) {
    if (!patch.email?.trim()) throw new Error("Email is required");
    row.email = patch.email.trim();
  }
  if (patch.phone !== undefined) row.mobile_phone = patch.phone;
  if (patch.date_of_birth !== undefined) row.date_of_birth = patch.date_of_birth;
  if (patch.emergency_contact !== undefined) row.emergency_contact = patch.emergency_contact;
  if (patch.employer !== undefined) row.employer = patch.employer;
  if (patch.monthly_income !== undefined) row.monthly_income = patch.monthly_income;
  if (patch.notes !== undefined) row.notes = patch.notes;
  const { data, error } = await supabase.from("Tenants").update(row as never).eq("id", id).select("*").single();
  if (error) throwSb(error);
  return mapTenant(data!);
}

export async function deleteTenant(id: number): Promise<void> {
  const { error } = await supabase.from("Tenants").delete().eq("id", id);
  if (error) throwSb(error);
}

// ── Leases ────────────────────────────────────────────────────────

type LeaseListParams = {
  tenant_id?: number;
  unit_id?: number;
  unit_ids?: number[];
  status?: string;
  ids?: number[];
};

async function listLeaseRows(params?: LeaseListParams): Promise<Tables<"Leases">[]> {
  let q = supabase.from("Leases").select("*").order("start_date", { ascending: false });
  if (params?.unit_id) q = q.eq("unit_id", params.unit_id);
  if (params?.status) q = q.eq("status", params.status);
  if (params?.tenant_id) q = q.eq("primary_tenant_id", params.tenant_id);
  if (params?.ids?.length) q = q.in("id", params.ids);
  const { data, error } = await q;
  if (error) throwSb(error);
  return data ?? [];
}

/** Page each unit-id chunk. One `.in()` can both exceed the URL limit and the 1000-row cap. */
async function listLeasesForUnitChunks(
  unitIds: number[],
  params: LeaseListParams,
): Promise<Tables<"Leases">[]> {
  const unique = [...new Set(unitIds)];
  const rows: Tables<"Leases">[] = [];
  for (let i = 0; i < unique.length; i += IN_FILTER_CHUNK) {
    const chunk = unique.slice(i, i + IN_FILTER_CHUNK);
    const page = await selectAllPages<Tables<"Leases">>((from, to) => {
      let q = supabase
        .from("Leases")
        .select("*")
        .order("start_date", { ascending: false })
        .order("id", { ascending: true })
        .in("unit_id", chunk)
        .range(from, to);
      if (params.status) q = q.eq("status", params.status);
      if (params.tenant_id) q = q.eq("primary_tenant_id", params.tenant_id);
      if (params.unit_id) q = q.eq("unit_id", params.unit_id);
      if (params.ids?.length) q = q.in("id", params.ids);
      return q;
    });
    rows.push(...page);
  }
  return rows;
}

export async function listLeases(params?: {
  tenant_id?: number;
  unit_id?: number;
  /** One query for several units. Leases has no property_id column. */
  unit_ids?: number[];
  status?: string;
  /** When set, only these lease ids are loaded (avoids full-table enrich for charge lists). */
  ids?: number[];
  /**
   * Also load every tenant on each lease (LeaseTenants) and the property's
   * landlord name. Off by default: only the staff Leases page needs them.
   */
  include_people?: boolean;
}): Promise<Lease[]> {
  if (params?.unit_ids !== undefined && params.unit_ids.length === 0) return [];
  if (params?.ids !== undefined && params.ids.length === 0) return [];
  const leases = params?.unit_ids?.length
    ? await listLeasesForUnitChunks(params.unit_ids, params)
    : await listLeaseRows(params);

  const unitIds = [...new Set((leases ?? []).map((l) => l.unit_id))];
  const tenantIds = [
    ...new Set((leases ?? []).map((l) => l.primary_tenant_id).filter(Boolean)),
  ] as number[];

  const [{ data: units }, { data: tenants }] = await Promise.all([
    unitIds.length
      ? supabase.from("Units").select("id, unit_label, property_id").in("id", unitIds)
      : Promise.resolve({ data: [] as { id: number; unit_label: string; property_id: number }[] }),
    tenantIds.length
      ? supabase.from("Tenants").select("id, first_name, last_name, email, mobile_phone").in("id", tenantIds)
      : Promise.resolve({
          data: [] as {
            id: number;
            first_name: string;
            last_name: string;
            email: string;
            mobile_phone: string | null;
          }[],
        }),
  ]);
  const unitMap = new Map((units ?? []).map((u) => [u.id, u]));
  const propIds = [...new Set((units ?? []).map((u) => u.property_id))];
  const { data: props } = propIds.length
    ? await supabase
        .from("Properties")
        .select("id, property_name, color, street_address, city, landlord_id")
        .in("id", propIds)
    : {
        data: [] as {
          id: number;
          property_name: string | null;
          color: string;
          street_address: string | null;
          city: string | null;
          landlord_id: number | null;
        }[],
      };
  const propMap = new Map((props ?? []).map((p) => [p.id, p]));
  const tenantMap = new Map((tenants ?? []).map((t) => [t.id, t]));
  const people = params?.include_people
    ? await loadLeasePeople(
        (leases ?? []).map((l) => l.id),
        [...new Set((props ?? []).map((p) => p.landlord_id).filter((id): id is number => id != null))],
      )
    : null;

  return (leases ?? []).map((l) => {
    const u = unitMap.get(l.unit_id);
    const p = u ? propMap.get(u.property_id) : undefined;
    const t = l.primary_tenant_id ? tenantMap.get(l.primary_tenant_id) : undefined;
    const lease = mapLease(l, {
      unit_name: u?.unit_label,
      property_id: u?.property_id,
      property_name: p?.property_name,
      property_color: p?.color,
      tenant_first_name: t?.first_name,
      tenant_last_name: t?.last_name,
      tenant_email: t?.email,
      tenant_phone: t?.mobile_phone,
    });
    lease.property_address = p?.street_address ?? null;
    lease.property_city = p?.city ?? null;
    lease.landlord_id = p?.landlord_id ?? null;
    if (people) {
      // A lookup that failed leaves the field undefined (not "no co-tenants" /
      // "no landlord"), so the page can say the names are missing.
      if (people.landlordNames) {
        lease.landlord_name = p?.landlord_id != null ? people.landlordNames.get(p.landlord_id) ?? null : null;
      }
      if (people.tenantsByLease) {
        const others = people.tenantsByLease.get(l.id) ?? [];
        const primary: LeaseTenantName[] = t ? [{ id: t.id, first_name: t.first_name, last_name: t.last_name }] : [];
        lease.tenants = [...primary, ...others.filter((o) => o.id !== l.primary_tenant_id)];
      }
    }
    return lease;
  });
}

/**
 * Tenants on each lease (LeaseTenants → Tenants, name only) and landlord
 * display names (person, else company). Each half is null when its lookup
 * failed, so a failure is never mistaken for "only the primary tenant" or
 * "no landlord name".
 */
async function loadLeasePeople(
  leaseIds: number[],
  landlordIds: number[],
): Promise<{ tenantsByLease: Map<number, LeaseTenantName[]> | null; landlordNames: Map<number, string> | null }> {
  const loadTenants = async (): Promise<Map<number, LeaseTenantName[]>> => {
    const links = await selectInChunksOrThrow<{ lease_id: number; tenant_id: number }>(leaseIds, (chunk) =>
      supabase.from("LeaseTenants").select("lease_id, tenant_id").in("lease_id", chunk),
    );
    const tenants = await selectInChunksOrThrow<LeaseTenantName>(
      [...new Set(links.map((link) => link.tenant_id))],
      (chunk) => supabase.from("Tenants").select("id, first_name, last_name").in("id", chunk),
    );
    const tenantById = new Map(tenants.map((tenant) => [tenant.id, tenant]));
    const byLease = new Map<number, LeaseTenantName[]>();
    for (const link of [...links].sort((a, b) => a.tenant_id - b.tenant_id)) {
      const tenant = tenantById.get(link.tenant_id);
      if (!tenant) continue;
      const list = byLease.get(link.lease_id) ?? [];
      list.push(tenant);
      byLease.set(link.lease_id, list);
    }
    return byLease;
  };
  const loadLandlords = async (): Promise<Map<number, string>> => {
    const landlords = await selectInChunksOrThrow<{
      id: number;
      first_name: string | null;
      last_name: string | null;
      company_name: string | null;
    }>(landlordIds, (chunk) => supabase.from("Landlords").select("id, first_name, last_name, company_name").in("id", chunk));
    const names = new Map<number, string>();
    for (const landlord of landlords) {
      const person = [landlord.first_name, landlord.last_name].map((part) => part?.trim()).filter(Boolean).join(" ");
      const name = person || landlord.company_name?.trim() || "";
      if (name) names.set(landlord.id, name);
    }
    return names;
  };
  const [tenantsByLease, landlordNames] = await Promise.all([
    loadTenants().catch(() => null),
    loadLandlords().catch(() => null),
  ]);
  return { tenantsByLease, landlordNames };
}

/**
 * Current tenant names per property, for the admin Properties search: every
 * tenant on each active lease (primary and LeaseTenants). Only ids and names
 * are read, not the full units list.
 */
export async function listCurrentTenantNamesByProperty(): Promise<Map<number, string[]>> {
  const leases = await selectAllPages<{ id: number; unit_id: number; primary_tenant_id: number | null }>((from, to) =>
    supabase
      .from("Leases")
      .select("id, unit_id, primary_tenant_id")
      .eq("status", "active")
      .order("id", { ascending: true })
      .range(from, to),
  );
  const [units, links] = await Promise.all([
    selectInChunksOrThrow<{ id: number; property_id: number }>(
      leases.map((lease) => lease.unit_id),
      (chunk) => supabase.from("Units").select("id, property_id").in("id", chunk),
    ),
    selectInChunksOrThrow<{ lease_id: number; tenant_id: number }>(
      leases.map((lease) => lease.id),
      (chunk) => supabase.from("LeaseTenants").select("lease_id, tenant_id").in("lease_id", chunk),
    ),
  ]);
  const tenantIdsByLease = new Map<number, number[]>();
  for (const lease of leases) tenantIdsByLease.set(lease.id, lease.primary_tenant_id != null ? [lease.primary_tenant_id] : []);
  for (const link of links) tenantIdsByLease.get(link.lease_id)?.push(link.tenant_id);
  const tenants = await selectInChunksOrThrow<LeaseTenantName>(
    [...tenantIdsByLease.values()].flat(),
    (chunk) => supabase.from("Tenants").select("id, first_name, last_name").in("id", chunk),
  );
  const nameById = new Map(
    tenants.map((tenant) => [
      tenant.id,
      [tenant.first_name, tenant.last_name].map((part) => part?.trim()).filter(Boolean).join(" "),
    ]),
  );
  const propertyByUnit = new Map(units.map((unit) => [unit.id, unit.property_id]));
  const out = new Map<number, string[]>();
  for (const lease of leases) {
    const propertyId = propertyByUnit.get(lease.unit_id);
    if (propertyId == null) continue;
    const list = out.get(propertyId) ?? [];
    for (const tenantId of tenantIdsByLease.get(lease.id) ?? []) {
      const name = nameById.get(tenantId);
      if (name && !list.includes(name)) list.push(name);
    }
    if (list.length > 0) out.set(propertyId, list);
  }
  return out;
}

/**
 * Gap R3 — keep Tenants.unit_id + LeaseTenants aligned with Leases.primary_tenant_id.
 * Product rule on delete/unlink: clear unit_id (and primary_on_lease) when it still
 * matches the lease unit — do not auto-reassign to another lease.
 */
async function linkPrimaryTenantToLease(
  leaseId: number,
  unitId: number,
  primaryTenantId: number,
): Promise<void> {
  const { error: ltErr } = await supabase.from("LeaseTenants").upsert({
    lease_id: leaseId,
    tenant_id: primaryTenantId,
  });
  if (ltErr) throwSb(ltErr);
  const { error: tErr } = await supabase
    .from("Tenants")
    .update({ unit_id: unitId, primary_on_lease: true } as never)
    .eq("id", primaryTenantId);
  if (tErr) throwSb(tErr);
}

/** Clear unit_id only when it still equals the lease unit (conditional update avoids races). */
async function clearTenantUnitsMatching(tenantIds: number[], leaseUnitId: number): Promise<void> {
  if (tenantIds.length === 0) return;
  const { error } = await supabase
    .from("Tenants")
    .update({ unit_id: null, primary_on_lease: false } as never)
    .in("id", tenantIds)
    .eq("unit_id", leaseUnitId);
  if (error) throwSb(error);
}

/**
 * After deleting a lease, clear unit_id only for tenants who are not on another lease
 * (membership or primary). A concurrent replacement lease on the same unit would share
 * unit_id — clearing by unit match alone would wipe that new assignment.
 */
async function clearTenantUnitsAfterLeaseDelete(
  tenantIds: number[],
  leaseUnitId: number,
): Promise<void> {
  if (tenantIds.length === 0) return;

  const [{ data: members, error: mErr }, { data: primaries, error: pErr }] = await Promise.all([
    supabase.from("LeaseTenants").select("tenant_id").in("tenant_id", tenantIds),
    supabase.from("Leases").select("primary_tenant_id").in("primary_tenant_id", tenantIds),
  ]);
  if (mErr) throwSb(mErr);
  if (pErr) throwSb(pErr);

  const keep = new Set<number>([
    ...(members ?? []).map((m) => m.tenant_id),
    ...(primaries ?? [])
      .map((p) => p.primary_tenant_id)
      .filter((id): id is number => id != null),
  ]);
  const toClear = tenantIds.filter((id) => !keep.has(id));
  await clearTenantUnitsMatching(toClear, leaseUnitId);
}

async function unlinkTenantFromLease(
  leaseId: number,
  tenantId: number,
  leaseUnitId: number,
): Promise<void> {
  const { error: ltErr } = await supabase
    .from("LeaseTenants")
    .delete()
    .eq("lease_id", leaseId)
    .eq("tenant_id", tenantId);
  if (ltErr) throwSb(ltErr);
  await clearTenantUnitsMatching([tenantId], leaseUnitId);
}

/**
 * Set LeaseTenants members to the lease unit unconditionally (no source-unit filter).
 * Avoids stale beforeUnit races where a concurrent update already moved occupants.
 */
async function setOccupantsUnit(
  leaseId: number,
  unitId: number,
  skipTenantId: number | null,
): Promise<void> {
  const { data: members, error: mErr } = await supabase
    .from("LeaseTenants")
    .select("tenant_id")
    .eq("lease_id", leaseId);
  if (mErr) throwSb(mErr);
  const ids = (members ?? [])
    .map((m) => m.tenant_id)
    .filter((tid) => skipTenantId == null || tid !== skipTenantId);
  if (ids.length === 0) return;
  const { error: tErr } = await supabase
    .from("Tenants")
    .update({ unit_id: unitId } as never)
    .in("id", ids);
  if (tErr) throwSb(tErr);
}

/** Compare-and-swap predicate so concurrent updateLease calls serialize on the lease row. */
function leaseCasFilter(
  query: {
    eq: (column: string, value: unknown) => typeof query;
    is: (column: string, value: null) => typeof query;
  },
  expected: { unit_id: number; primary_tenant_id: number | null },
) {
  let q = query.eq("unit_id", expected.unit_id);
  if (expected.primary_tenant_id == null) {
    q = q.is("primary_tenant_id", null);
  } else {
    q = q.eq("primary_tenant_id", expected.primary_tenant_id);
  }
  return q;
}

const LEASE_CONCURRENT_MSG = "Lease was modified by another update; please retry";

/** Abort if another update already moved the lease past our expected after-state. */
async function assertLeaseLinkState(
  leaseId: number,
  expected: { unit_id: number; primary_tenant_id: number | null },
): Promise<void> {
  const { data, error } = await supabase
    .from("Leases")
    .select("unit_id, primary_tenant_id")
    .eq("id", leaseId)
    .maybeSingle();
  if (error) throwSb(error);
  if (!data) throw new Error("Lease not found");
  const primary = (data.primary_tenant_id as number | null) ?? null;
  if (data.unit_id !== expected.unit_id || primary !== expected.primary_tenant_id) {
    throw new Error(LEASE_CONCURRENT_MSG);
  }
}

async function syncLeaseTenantLinks(args: {
  leaseId: number;
  beforeUnit: number;
  beforePrimary: number | null;
  afterUnit: number;
  afterPrimary: number | null;
}): Promise<void> {
  const { leaseId, beforeUnit, beforePrimary, afterUnit, afterPrimary } = args;
  const after = { unit_id: afterUnit, primary_tenant_id: afterPrimary };

  // Bail if a newer CAS already superseded us before we write tenants.
  await assertLeaseLinkState(leaseId, after);

  if (beforePrimary != null && beforePrimary !== afterPrimary) {
    await unlinkTenantFromLease(leaseId, beforePrimary, beforeUnit);
    await assertLeaseLinkState(leaseId, after);
  }

  if (afterPrimary != null) {
    await linkPrimaryTenantToLease(leaseId, afterUnit, afterPrimary);
    await assertLeaseLinkState(leaseId, after);
  }

  // Converge members to the lease unit with no beforeUnit filter; re-check before and
  // after so a slower sync cannot leave occupants on a stale afterUnit if a newer
  // CAS winner already moved the lease (post-write assert → repairSupersededLeaseSync).
  await assertLeaseLinkState(leaseId, after);
  await setOccupantsUnit(leaseId, afterUnit, afterPrimary);
  await assertLeaseLinkState(leaseId, after);
}

/**
 * When a slower sync is superseded mid-flight, it may have already upserted a
 * replaced primary into LeaseTenants / set occupant units. Remove those stale
 * writes and re-converge to the *current* lease state — never overwrite the
 * newer lease row. Re-reads + post-write assert with retry so a second concurrent
 * update cannot leave repair applying an obsolete snapshot.
 */
async function repairSupersededLeaseSync(
  leaseId: number,
  afterPrimary: number | null,
  afterUnit: number,
): Promise<void> {
  const maxAttempts = 3;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    const { data: lease, error } = await supabase
      .from("Leases")
      .select("unit_id, primary_tenant_id")
      .eq("id", leaseId)
      .maybeSingle();
    if (error) throwSb(error);
    if (!lease) {
      // Lease deleted under us — only clear our stale afterPrimary unit if still set.
      if (afterPrimary != null) {
        await clearTenantUnitsMatching([afterPrimary], afterUnit);
      }
      return;
    }

    const currentPrimary = (lease.primary_tenant_id as number | null) ?? null;
    const currentUnit = lease.unit_id as number;
    const expected = { unit_id: currentUnit, primary_tenant_id: currentPrimary };

    if (afterPrimary != null && afterPrimary !== currentPrimary) {
      const { error: ltErr } = await supabase
        .from("LeaseTenants")
        .delete()
        .eq("lease_id", leaseId)
        .eq("tenant_id", afterPrimary);
      if (ltErr) throwSb(ltErr);
      await clearTenantUnitsMatching([afterPrimary], afterUnit);
    }

    await setOccupantsUnit(leaseId, currentUnit, currentPrimary);
    if (currentPrimary != null) {
      await linkPrimaryTenantToLease(leaseId, currentUnit, currentPrimary);
    }

    try {
      await assertLeaseLinkState(leaseId, expected);
      return;
    } catch {
      // Lease moved again mid-repair — retry with a fresh snapshot.
    }
  }
  throw new Error(LEASE_CONCURRENT_MSG);
}

/**
 * Best-effort undo after a partial syncLeaseTenantLinks failure (no DB transaction).
 * Only restores if the lease row still matches our after-state (won't clobber a newer winner).
 */
async function compensateLeaseTenantLinkSync(args: {
  leaseId: number;
  beforeUnit: number;
  beforePrimary: number | null;
  afterUnit: number;
  afterPrimary: number | null;
}): Promise<void> {
  const { leaseId, beforeUnit, beforePrimary, afterUnit, afterPrimary } = args;

  let restore = supabase
    .from("Leases")
    .update({
      unit_id: beforeUnit,
      primary_tenant_id: beforePrimary,
    } as never)
    .eq("id", leaseId);
  restore = leaseCasFilter(restore as never, {
    unit_id: afterUnit,
    primary_tenant_id: afterPrimary,
  }) as typeof restore;
  const { data: restored, error: leaseErr } = await restore.select("id").maybeSingle();
  if (leaseErr) throwSb(leaseErr);
  if (!restored) {
    // Another update won — scrub any stale memberships we may have written.
    await repairSupersededLeaseSync(leaseId, afterPrimary, afterUnit);
    return;
  }

  if (afterPrimary != null && afterPrimary !== beforePrimary) {
    const { error: ltErr } = await supabase
      .from("LeaseTenants")
      .delete()
      .eq("lease_id", leaseId)
      .eq("tenant_id", afterPrimary);
    if (ltErr) throwSb(ltErr);
    await clearTenantUnitsMatching([afterPrimary], afterUnit);
  }

  await setOccupantsUnit(leaseId, beforeUnit, null);

  if (beforePrimary != null) {
    await linkPrimaryTenantToLease(leaseId, beforeUnit, beforePrimary);
  }
}

export async function createLease(input: NewLease): Promise<Lease> {
  const { data, error } = await supabase
    .from("Leases")
    .insert({
      unit_id: input.unit_id,
      primary_tenant_id: input.primary_tenant_id ?? null,
      start_date: input.start_date,
      end_date: input.end_date,
      monthly_rent: input.monthly_rent ?? 0,
      deposit: input.deposit ?? 0,
      rent_due_day: input.rent_due_day ?? 1,
      late_fee: input.late_fee ?? 0,
      status: input.status ?? "active",
      notes: input.notes ?? null,
    })
    .select("*")
    .single();
  if (error) throwSb(error);
  if (input.primary_tenant_id) {
    try {
      await linkPrimaryTenantToLease(data!.id, input.unit_id, input.primary_tenant_id);
    } catch (err) {
      await supabase.from("LeaseTenants").delete().eq("lease_id", data!.id);
      await supabase.from("Leases").delete().eq("id", data!.id);
      throw err;
    }
  }
  const list = await listLeases();
  return list.find((l) => l.id === data!.id) ?? mapLease(data!);
}

export async function updateLease(id: number, patch: Partial<NewLease>): Promise<Lease> {
  const needsLinkSync =
    patch.unit_id !== undefined || patch.primary_tenant_id !== undefined;

  let before: { unit_id: number; primary_tenant_id: number | null } | null = null;
  if (needsLinkSync) {
    const { data: existing, error: existingErr } = await supabase
      .from("Leases")
      .select("unit_id, primary_tenant_id")
      .eq("id", id)
      .single();
    if (existingErr) throwSb(existingErr);
    before = existing!;
  }

  const row: Record<string, unknown> = {};
  for (const key of [
    "unit_id",
    "primary_tenant_id",
    "start_date",
    "end_date",
    "monthly_rent",
    "deposit",
    "rent_due_day",
    "late_fee",
    "status",
    "notes",
  ] as const) {
    if (patch[key] !== undefined) row[key] = patch[key];
  }

  // Serialize concurrent link-affecting updates with a CAS on unit + primary.
  let updateQuery = supabase.from("Leases").update(row as never).eq("id", id);
  if (needsLinkSync && before) {
    updateQuery = leaseCasFilter(updateQuery as never, before) as typeof updateQuery;
  }
  const { data, error } = await updateQuery.select("*").maybeSingle();
  if (error) throwSb(error);
  if (!data) {
    if (needsLinkSync) {
      throw new Error(LEASE_CONCURRENT_MSG);
    }
    throw new Error("Lease not found");
  }

  if (needsLinkSync && before) {
    const afterUnit = data.unit_id as number;
    const afterPrimary = (data.primary_tenant_id as number | null) ?? null;
    try {
      await syncLeaseTenantLinks({
        leaseId: id,
        beforeUnit: before.unit_id,
        beforePrimary: before.primary_tenant_id,
        afterUnit,
        afterPrimary,
      });
    } catch (syncErr) {
      // Best-effort: roll back if we still own after-state; else scrub stale writes only.
      try {
        const superseded =
          syncErr instanceof Error && syncErr.message === LEASE_CONCURRENT_MSG;
        if (superseded) {
          await repairSupersededLeaseSync(id, afterPrimary, afterUnit);
        } else {
          await compensateLeaseTenantLinkSync({
            leaseId: id,
            beforeUnit: before.unit_id,
            beforePrimary: before.primary_tenant_id,
            afterUnit,
            afterPrimary,
          });
        }
      } catch {
        /* keep original sync error */
      }
      throw syncErr;
    }
  }

  const list = await listLeases();
  return list.find((l) => l.id === id) ?? mapLease(data);
}

export async function deleteLease(id: number): Promise<void> {
  const { data: lease, error: leaseReadErr } = await supabase
    .from("Leases")
    .select("id, unit_id, primary_tenant_id")
    .eq("id", id)
    .maybeSingle();
  if (leaseReadErr) throwSb(leaseReadErr);
  if (!lease) {
    throw new Error("Lease not found");
  }

  const snapshot = {
    unit_id: lease.unit_id as number,
    primary_tenant_id: (lease.primary_tenant_id as number | null) ?? null,
  };

  const { data: members, error: membersErr } = await supabase
    .from("LeaseTenants")
    .select("tenant_id")
    .eq("lease_id", id);
  if (membersErr) throwSb(membersErr);

  const tenantIds = [...new Set<number>([
    ...(members ?? []).map((m) => m.tenant_id),
    ...(snapshot.primary_tenant_id != null ? [snapshot.primary_tenant_id] : []),
  ])];

  // CAS-delete the lease while still at the snapshot link state. LeaseTenants
  // cascade (ON DELETE CASCADE), so memberships go with the row — no clear-first
  // partial state, and a concurrent updateLease that already moved unit/primary wins.
  let del = supabase.from("Leases").delete().eq("id", id);
  del = leaseCasFilter(del as never, snapshot) as typeof del;
  const { data: deleted, error } = await del.select("id").maybeSingle();
  if (error) throwSb(error);
  if (!deleted) {
    throw new Error(LEASE_CONCURRENT_MSG);
  }

  // Clear unit links only after the lease is gone, and only if the tenant is not
  // already on a replacement (or other) lease — same unit_id must not be wiped.
  await clearTenantUnitsAfterLeaseDelete(tenantIds, snapshot.unit_id);
}

// ── Rent ──────────────────────────────────────────────────────────

/** Enrich one charge row with lease/unit/tenant display fields (no full charges refetch). */
async function enrichCharge(row: Tables<"RentCharges">): Promise<RentCharge> {
  const { data: leaseRow, error } = await supabase
    .from("Leases")
    .select("*")
    .eq("id", row.lease_id)
    .maybeSingle();
  if (error) throwSb(error);
  if (!leaseRow) return mapCharge(row);

  const [{ data: unit }, { data: tenant }] = await Promise.all([
    supabase.from("Units").select("id, unit_label, property_id").eq("id", leaseRow.unit_id).maybeSingle(),
    leaseRow.primary_tenant_id
      ? supabase
          .from("Tenants")
          .select("id, first_name, last_name, email, mobile_phone")
          .eq("id", leaseRow.primary_tenant_id)
          .maybeSingle()
      : Promise.resolve({ data: null }),
  ]);
  const { data: prop } = unit
    ? await supabase.from("Properties").select("id, property_name, color").eq("id", unit.property_id).maybeSingle()
    : { data: null };

  return mapCharge(row, {
    unit_id: leaseRow.unit_id,
    lease_rent: Number(leaseRow.monthly_rent),
    rent_due_day: leaseRow.rent_due_day,
    unit_name: unit?.unit_label,
    property_id: unit?.property_id,
    property_name: prop?.property_name,
    property_color: prop?.color,
    tenant_id: leaseRow.primary_tenant_id,
    tenant_first_name: tenant?.first_name,
    tenant_last_name: tenant?.last_name,
  });
}

/** Slim lease→unit→property→tenant enrich for charges (no full listLeases graph). */
async function loadChargeLeaseExtras(leaseIds: number[]): Promise<Map<number, Partial<RentCharge>>> {
  const extras = new Map<number, Partial<RentCharge>>();
  if (!leaseIds.length) return extras;

  type SlimLease = {
    id: number;
    unit_id: number;
    monthly_rent: number;
    rent_due_day: number;
    primary_tenant_id: number | null;
  };
  const leaseRows: SlimLease[] = [];
  for (let i = 0; i < leaseIds.length; i += IN_FILTER_CHUNK) {
    const chunk = leaseIds.slice(i, i + IN_FILTER_CHUNK);
    const { data, error } = await supabase
      .from("Leases")
      .select("id, unit_id, monthly_rent, rent_due_day, primary_tenant_id")
      .in("id", chunk);
    if (error) throwSb(error);
    leaseRows.push(...((data ?? []) as SlimLease[]));
  }

  const unitIds = [...new Set(leaseRows.map((l) => l.unit_id))];
  const tenantIds = [
    ...new Set(leaseRows.map((l) => l.primary_tenant_id).filter((id): id is number => id != null)),
  ];

  const [{ data: units, error: unitErr }, { data: tenants, error: tenantErr }] = await Promise.all([
    unitIds.length
      ? (async () => {
          const rows: { id: number; unit_label: string; property_id: number }[] = [];
          for (let i = 0; i < unitIds.length; i += IN_FILTER_CHUNK) {
            const chunk = unitIds.slice(i, i + IN_FILTER_CHUNK);
            const { data, error } = await supabase
              .from("Units")
              .select("id, unit_label, property_id")
              .in("id", chunk);
            if (error) return { data: null, error };
            rows.push(...(data ?? []));
          }
          return { data: rows, error: null };
        })()
      : Promise.resolve({
          data: [] as { id: number; unit_label: string; property_id: number }[],
          error: null,
        }),
    tenantIds.length
      ? (async () => {
          const rows: { id: number; first_name: string; last_name: string }[] = [];
          for (let i = 0; i < tenantIds.length; i += IN_FILTER_CHUNK) {
            const chunk = tenantIds.slice(i, i + IN_FILTER_CHUNK);
            const { data, error } = await supabase
              .from("Tenants")
              .select("id, first_name, last_name")
              .in("id", chunk);
            if (error) return { data: null, error };
            rows.push(...(data ?? []));
          }
          return { data: rows, error: null };
        })()
      : Promise.resolve({
          data: [] as { id: number; first_name: string; last_name: string }[],
          error: null,
        }),
  ]);
  if (unitErr) throwSb(unitErr);
  if (tenantErr) throwSb(tenantErr);

  const unitMap = new Map((units ?? []).map((u) => [u.id, u]));
  const propIds = [...new Set((units ?? []).map((u) => u.property_id))];
  const props: { id: number; property_name: string | null; color: string }[] = [];
  for (let i = 0; i < propIds.length; i += IN_FILTER_CHUNK) {
    const chunk = propIds.slice(i, i + IN_FILTER_CHUNK);
    const { data, error } = await supabase
      .from("Properties")
      .select("id, property_name, color")
      .in("id", chunk);
    if (error) throwSb(error);
    props.push(...(data ?? []));
  }
  const propMap = new Map(props.map((p) => [p.id, p]));
  const tenantMap = new Map((tenants ?? []).map((t) => [t.id, t]));

  for (const lease of leaseRows) {
    const unit = unitMap.get(lease.unit_id);
    const prop = unit ? propMap.get(unit.property_id) : undefined;
    const tenant = lease.primary_tenant_id ? tenantMap.get(lease.primary_tenant_id) : undefined;
    extras.set(lease.id, {
      unit_id: lease.unit_id,
      lease_rent: Number(lease.monthly_rent),
      rent_due_day: lease.rent_due_day,
      unit_name: unit?.unit_label,
      property_id: unit?.property_id,
      property_name: prop?.property_name,
      property_color: prop?.color,
      tenant_id: lease.primary_tenant_id,
      tenant_first_name: tenant?.first_name,
      tenant_last_name: tenant?.last_name,
    });
  }
  return extras;
}

async function listChargePage(period?: string, leaseIds?: number[]): Promise<Tables<"RentCharges">[]> {
  return selectAllPages<Tables<"RentCharges">>((from, to) => {
    let q = supabase.from("RentCharges").select("*").order("due_date", { ascending: false }).range(from, to);
    if (period) q = q.eq("period", period);
    if (leaseIds?.length) q = q.in("lease_id", leaseIds);
    return q;
  });
}

async function listChargesForLeaseChunks(
  period: string | undefined,
  leaseIds: number[],
): Promise<Tables<"RentCharges">[]> {
  const unique = [...new Set(leaseIds)];
  const rows: Tables<"RentCharges">[] = [];
  for (let i = 0; i < unique.length; i += IN_FILTER_CHUNK) {
    rows.push(...(await listChargePage(period, unique.slice(i, i + IN_FILTER_CHUNK))));
  }
  return rows;
}

export async function listCharges(
  period?: string,
  params?: { lease_ids?: number[] },
): Promise<RentCharge[]> {
  // RentCharges has lease_id and period, not property_id.
  if (params?.lease_ids !== undefined && params.lease_ids.length === 0) return [];
  const charges = params?.lease_ids?.length
    ? await listChargesForLeaseChunks(period, params.lease_ids)
    : await listChargePage(period);

  const leaseIds = [...new Set(charges.map((c) => c.lease_id))];
  const leaseExtras = await loadChargeLeaseExtras(leaseIds);

  return charges.map((c) => mapCharge(c, leaseExtras.get(c.lease_id)));
}

export async function generateCharges(
  period: string,
): Promise<{ created: number; period: string; activeLeases: number }> {
  // Slim active-lease fetch — charge gen only needs id / rent / due day (no unit/tenant enrich).
  // Page past PostgREST max-rows so large portfolios are not silently truncated.
  const [leases, existingRows] = await Promise.all([
    selectAllPages<{ id: number; monthly_rent: number; rent_due_day: number }>((from, to) =>
      supabase
        .from("Leases")
        .select("id, monthly_rent, rent_due_day")
        .eq("status", "active")
        .range(from, to),
    ),
    selectAllPages<{ lease_id: number }>((from, to) =>
      supabase.from("RentCharges").select("lease_id").eq("period", period).range(from, to),
    ),
  ]);
  const activeLeases = leases.length;
  if (!activeLeases) return { created: 0, period, activeLeases: 0 };

  const existing = new Set(existingRows.map((r) => r.lease_id));

  const dueDayDefault = 1;
  const toInsert = leases
    .filter((lease) => !existing.has(lease.id))
    .map((lease) => {
      const dueDay = Math.min(lease.rent_due_day || dueDayDefault, 28);
      return {
        lease_id: lease.id,
        period,
        due_date: `${period}-${String(dueDay).padStart(2, "0")}`,
        amount: lease.monthly_rent,
        amount_paid: 0,
        status: "open",
      };
    });

  if (!toInsert.length) return { created: 0, period, activeLeases };

  // Batch upsert: UNIQUE(lease_id, period). ignoreDuplicates is load-bearing — never switch to
  // merge-duplicates (would overwrite amount_paid / status on races). RETURNING = inserted only.
  const { data: inserted, error: insertErr } = await supabase
    .from("RentCharges")
    .upsert(toInsert, {
      onConflict: "lease_id,period",
      ignoreDuplicates: true,
    })
    .select("id");
  if (insertErr) throwSb(insertErr);
  return { created: (inserted ?? []).length, period, activeLeases };
}

export async function listPayments(chargeId: number): Promise<Payment[]> {
  const { data, error } = await supabase
    .from("Payments")
    .select("*")
    .eq("charge_id", chargeId)
    .order("paid_at", { ascending: false });
  if (error) throwSb(error);
  return (data ?? []).map(mapPayment);
}

export async function recordPayment(input: {
  charge_id: number;
  amount: number;
  method?: string;
  reference?: string | null;
  notes?: string | null;
  paid_at?: string;
  /**
   * One key per "Record payment" action (the dialog makes one each time it
   * opens). A second call with the same key records nothing and returns the
   * charge as it stands, so a double-click or a retry cannot pay twice.
   */
  idempotency_key?: string | null;
}): Promise<RentCharge> {
  const { data: updated, error } = await supabase.rpc("record_payment", {
    p_charge_id: input.charge_id,
    p_amount: input.amount,
    p_method: input.method ?? "cash",
    p_reference: input.reference ?? null,
    p_notes: input.notes ?? null,
    p_paid_at: input.paid_at ?? new Date().toISOString(),
    p_idempotency_key: input.idempotency_key ?? null,
  });
  if (error) throwSb(error);
  return enrichCharge(updated!);
}

export async function deletePayment(paymentId: number): Promise<RentCharge> {
  const { data: updated, error } = await supabase.rpc("delete_payment", {
    p_payment_id: paymentId,
  });
  if (error) throwSb(error);
  return enrichCharge(updated!);
}

// ── Vendors ───────────────────────────────────────────────────────

export async function listVendors(): Promise<Vendor[]> {
  const { data, error } = await supabase.from("Vendors").select("*").order("name");
  if (error) throwSb(error);
  return (data ?? []).map(mapVendor);
}

export async function createVendor(input: NewVendor): Promise<Vendor> {
  const { data, error } = await supabase
    .from("Vendors")
    .insert({
      name: input.name,
      category: input.category ?? "general",
      phone: input.phone ?? null,
      email: input.email ?? null,
      notes: input.notes ?? null,
      color: input.color ?? "slate",
    })
    .select("*")
    .single();
  if (error) throwSb(error);
  return mapVendor(data!);
}

export async function updateVendor(id: number, patch: Partial<NewVendor>): Promise<Vendor> {
  const row: Record<string, unknown> = {};
  for (const key of ["name", "category", "phone", "email", "notes", "color"] as const) {
    if (patch[key] !== undefined) row[key] = patch[key];
  }
  const { data, error } = await supabase.from("Vendors").update(row as never).eq("id", id).select("*").single();
  if (error) throwSb(error);
  return mapVendor(data!);
}

export async function deleteVendor(id: number): Promise<void> {
  const { error } = await supabase.from("Vendors").delete().eq("id", id);
  if (error) throwSb(error);
}

// ── Settings ──────────────────────────────────────────────────────

export async function getSettings(): Promise<Record<string, string>> {
  const { data, error } = await supabase.from("Settings").select("key, value");
  if (error) throwSb(error);
  const out: Record<string, string> = {};
  for (const row of data ?? []) out[row.key] = row.value;
  return out;
}

export async function updateSettings(patch: Record<string, string>): Promise<Record<string, string>> {
  for (const [key, value] of Object.entries(patch)) {
    const { error } = await supabase.from("Settings").upsert({
      key,
      value,
      updated_at: new Date().toISOString(),
    });
    if (error) throwSb(error);
  }
  return getSettings();
}

/**
 * Office settings › Rent defaults (admin). Saves the due day and late fee
 * together through `admin_update_rent_defaults` (one transaction, one audit
 * row) and returns every Settings key, so grace days and currency stay as stored.
 */
export async function updateRentDefaults(input: {
  defaultRentDueDay: number;
  lateFeeAmount: number;
}): Promise<Record<string, string>> {
  const { error } = await supabase.rpc("admin_update_rent_defaults", {
    p_default_rent_due_day: input.defaultRentDueDay,
    p_late_fee_amount: input.lateFeeAmount,
  });
  if (error) throwSb(error);
  return getSettings();
}

export type OfficeContactRow = Tables<"OfficeContact">;

/**
 * The office contact singleton. Approved accounts can read it; anyone else
 * (and an environment without the table) gets null, and callers fall back to
 * the VITE_SUPPORT_* values.
 */
export async function getOfficeContact(): Promise<OfficeContactRow | null> {
  const { data, error } = await supabase.from("OfficeContact").select("*").maybeSingle();
  if (error) throwSb(error);
  return (data as OfficeContactRow | null) ?? null;
}

/** Office settings › Office contact (admin). Blank values clear a line. */
export async function updateOfficeContact(input: {
  officePhone: string;
  officeEmail: string;
  afterHoursPhone: string;
}): Promise<OfficeContactRow> {
  const { data, error } = await supabase.rpc("admin_update_office_contact", {
    p_office_phone: input.officePhone,
    p_office_email: input.officeEmail,
    p_after_hours_phone: input.afterHoursPhone,
  });
  if (error) throwSb(error);
  return data as OfficeContactRow;
}

// ── Account: the signed-in user's directory phone ─────────────────

/** Which directory record holds the signed-in user's operational phone. */
export type DirectoryPhoneKind = "tenant" | "landlord" | "staff";

async function myRoleLinks(): Promise<{
  tenant_id: number | null;
  landlord_id: number | null;
  staff_id: number | null;
} | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data, error } = await supabase
    .from("user_roles")
    .select("tenant_id, landlord_id, staff_id")
    .eq("user_id", user.id)
    .maybeSingle();
  if (error) throwSb(error);
  return (data as { tenant_id: number | null; landlord_id: number | null; staff_id: number | null } | null) ?? null;
}

/**
 * The phone stored on the signed-in user's own Tenants / Landlords / Staff row,
 * or null when it is empty. Throws when the row cannot be read.
 */
export async function getMyDirectoryPhone(kind: DirectoryPhoneKind): Promise<string | null> {
  const links = await myRoleLinks();
  if (kind === "tenant") {
    if (links?.tenant_id == null) throw new Error("Your account is not linked to a tenant record.");
    const { data, error } = await supabase
      .from("Tenants")
      .select("mobile_phone")
      .eq("id", links.tenant_id)
      .maybeSingle();
    if (error) throwSb(error);
    return (data as { mobile_phone: string | null } | null)?.mobile_phone ?? null;
  }
  if (kind === "landlord") {
    if (links?.landlord_id == null) throw new Error("Your account is not linked to an owner record.");
    const { data, error } = await supabase
      .from("Landlords")
      .select("mobile_phone")
      .eq("id", links.landlord_id)
      .maybeSingle();
    if (error) throwSb(error);
    return (data as { mobile_phone: string | null } | null)?.mobile_phone ?? null;
  }
  if (links?.staff_id == null) throw new Error("Your account is not linked to a Team Member record.");
  const { data, error } = await supabase.from("Staff").select("phone").eq("id", links.staff_id).maybeSingle();
  if (error) throwSb(error);
  return (data as { phone: string | null } | null)?.phone ?? null;
}

/**
 * Save the signed-in user's directory phone and return the value the database
 * stored. Tenants and owners use their phone-only procedures; staff use a
 * phone-only call to `update_staff_profile` (an empty string clears it, null
 * would leave it unchanged).
 */
export async function updateMyDirectoryPhone(kind: DirectoryPhoneKind, phone: string): Promise<string | null> {
  const value = phone.trim();
  if (kind === "tenant") {
    const { data, error } = await supabase.rpc("update_tenant_phone", { p_mobile_phone: value || null });
    if (error) throwSb(error);
    return (data as string | null) ?? null;
  }
  if (kind === "landlord") {
    const { data, error } = await supabase.rpc("update_landlord_phone", { p_mobile_phone: value || null });
    if (error) throwSb(error);
    return (data as string | null) ?? null;
  }
  const { data, error } = await supabase.rpc("update_staff_profile", { p_phone: value });
  if (error) throwSb(error);
  return (data as { phone: string | null } | null)?.phone ?? null;
}

// ── Maintenance / work orders ─────────────────────────────────────

/** Staff/admin-only; RLS returns no rows for landlord/tenant (not an error). */
async function loadStaffNotesByRequestIds(
  requestIds: number[],
): Promise<Map<number, string | null>> {
  const map = new Map<number, string | null>();
  if (requestIds.length === 0) return map;
  const { data, error } = await supabase
    .from("MaintenanceRequestStaffNotes")
    .select("maintenance_request_id, notes")
    .in("maintenance_request_id", requestIds);
  if (error) throwSb(error);
  for (const row of data ?? []) {
    map.set(row.maintenance_request_id, row.notes);
  }
  return map;
}

async function upsertStaffNotes(requestId: number, notes: string | null): Promise<void> {
  const { error } = await supabase.from("MaintenanceRequestStaffNotes").upsert({
    maintenance_request_id: requestId,
    notes: notes?.trim() || null,
    updated_at: new Date().toISOString(),
  });
  if (error) throwSb(error);
}

type RequestPriceTable = "MaintenanceRequestWorkerPrices" | "MaintenanceRequestLandlordPrices";

/**
 * Worker price and landlord price live in separate tables so each audience
 * reads only its own. RLS returns no rows for a price the caller may not see.
 */
async function loadPricesByRequestIds(
  requestIds: number[],
): Promise<{ worker: Map<number, number>; landlord: Map<number, number> }> {
  const worker = new Map<number, number>();
  const landlord = new Map<number, number>();
  if (requestIds.length === 0) return { worker, landlord };
  const read = async (table: RequestPriceTable, into: Map<number, number>) => {
    const { data, error } = await supabase
      .from(table)
      .select("maintenance_request_id, amount")
      .in("maintenance_request_id", requestIds);
    if (error) throwSb(error);
    for (const row of data ?? []) into.set(row.maintenance_request_id, Number(row.amount));
  };
  await Promise.all([
    read("MaintenanceRequestWorkerPrices", worker),
    read("MaintenanceRequestLandlordPrices", landlord),
  ]);
  return { worker, landlord };
}

/**
 * Completed requests since `closedSince` with their landlord price only, for
 * billed spend. Slim on purpose: no joins, no notes, no worker prices; RLS
 * scopes the rows (an owner sees only their properties' requests and their
 * own price table).
 */
export async function listBilledRequests(closedSince: string): Promise<BilledRow[]> {
  const { data, error } = await supabase
    .from("MaintenanceRequests")
    .select("id, property_id, closed_at, created_at")
    .eq("status", workOrderStatusToDb("closed"))
    .gte("closed_at", closedSince);
  if (error) throwSb(error);
  const rows = data ?? [];
  const prices = new Map<number, number>();
  if (rows.length > 0) {
    const { data: priced, error: priceError } = await supabase
      .from("MaintenanceRequestLandlordPrices")
      .select("maintenance_request_id, amount")
      .in("maintenance_request_id", rows.map((r) => r.id));
    if (priceError) throwSb(priceError);
    for (const p of priced ?? []) prices.set(p.maintenance_request_id, Number(p.amount));
  }
  return rows.map((r) => ({
    id: r.id,
    property_id: r.property_id,
    status: "closed" as const,
    landlord_price: prices.get(r.id) ?? null,
    completed_at: r.closed_at,
    created_at: r.created_at,
  }));
}

/** Admin-only (RLS). null removes the price. */
async function setRequestPrice(table: RequestPriceTable, requestId: number, amount: number | null): Promise<void> {
  if (amount == null) {
    const { error } = await supabase.from(table).delete().eq("maintenance_request_id", requestId);
    if (error) throwSb(error);
    return;
  }
  const { error } = await supabase.from(table).upsert({
    maintenance_request_id: requestId,
    amount,
    updated_at: new Date().toISOString(),
  });
  if (error) throwSb(error);
}

export async function listWorkOrders(params?: {
  status?: string;
  property_id?: number;
  /** One unit's requests (unit page). */
  unit_id?: number;
  /** Home widgets: non-closed statuses only (accurate open counts without Closed rows). */
  open_only?: boolean;
  limit?: number;
  /** Skip the staff-notes and price batches (unused on tenant/landlord Home). */
  skip_staff_notes?: boolean;
  /** Only requests closed on or after this ISO instant (pair with status "closed"). */
  closed_since?: string;
}): Promise<WorkOrder[]> {
  let q = supabase.from("MaintenanceRequests").select("*").order("created_at", { ascending: false });
  if (params?.property_id) q = q.eq("property_id", params.property_id);
  if (params?.unit_id) q = q.eq("unit_id", params.unit_id);
  if (params?.status) q = q.eq("status", workOrderStatusToDb(params.status as WorkOrderStatus));
  else if (params?.open_only) q = q.in("status", [...WORK_ORDER_OPEN_STATUSES_DB]);
  if (params?.closed_since) q = q.gte("closed_at", params.closed_since);
  if (params?.limit != null && params.limit > 0) q = q.limit(params.limit);
  const { data: rows, error } = await q;
  if (error) throwSb(error);
  return hydrateWorkOrderRows(rows ?? [], Boolean(params?.skip_staff_notes));
}

/**
 * One request by id, with the same columns and joins as listWorkOrders. RLS
 * still applies: a row the viewer may not read comes back as null (the request
 * page shows "not available"), never as an error.
 */
export async function getWorkOrder(id: number): Promise<WorkOrder | null> {
  const { data: row, error } = await supabase.from("MaintenanceRequests").select("*").eq("id", id).maybeSingle();
  if (error) throwSb(error);
  if (!row) return null;
  const [order] = await hydrateWorkOrderRows([row], false);
  return order ?? null;
}

type MaintenanceRequestRow = Tables<"MaintenanceRequests">;

/** Joins the names, notes and prices a `WorkOrder` carries onto raw request rows. */
async function hydrateWorkOrderRows(
  rows: MaintenanceRequestRow[],
  skipNotes: boolean,
): Promise<WorkOrder[]> {
  const propIds = [...new Set(rows.map((r) => r.property_id).filter(Boolean))] as number[];
  const unitIds = [...new Set(rows.map((r) => r.unit_id).filter(Boolean))] as number[];
  const tenantIds = [
    ...new Set(rows.map((r) => r.submitted_by_tenant_id).filter(Boolean)),
  ] as number[];
  const vendorIds = [...new Set(rows.map((r) => r.vendor_id).filter(Boolean))] as number[];
  const requestIds = rows.map((r) => r.id);

  const [{ data: props }, { data: units }, { data: tenants }, { data: vendors }, notesMap, prices] =
    await Promise.all([
      propIds.length
        ? supabase.from("Properties").select("id, property_name, color").in("id", propIds)
        : Promise.resolve({ data: [] as { id: number; property_name: string | null; color: string }[] }),
      unitIds.length
        ? supabase.from("Units").select("id, unit_label").in("id", unitIds)
        : Promise.resolve({ data: [] as { id: number; unit_label: string }[] }),
      tenantIds.length
        ? supabase.from("Tenants").select("id, first_name, last_name").in("id", tenantIds)
        : Promise.resolve({ data: [] as { id: number; first_name: string; last_name: string }[] }),
      vendorIds.length
        ? supabase.from("Vendors").select("id, name, color").in("id", vendorIds)
        : Promise.resolve({ data: [] as { id: number; name: string; color: string }[] }),
      skipNotes
        ? Promise.resolve(new Map<number, string | null>())
        : loadStaffNotesByRequestIds(requestIds),
      loadPricesByRequestIds(skipNotes ? [] : requestIds),
    ]);

  const propMap = new Map((props ?? []).map((p) => [p.id, p]));
  const unitMap = new Map((units ?? []).map((u) => [u.id, u]));
  const tenantMap = new Map((tenants ?? []).map((t) => [t.id, t]));
  const vendorMap = new Map((vendors ?? []).map((v) => [v.id, v]));

  return rows.map((r) => {
    const p = r.property_id ? propMap.get(r.property_id) : undefined;
    const u = r.unit_id ? unitMap.get(r.unit_id) : undefined;
    const t = r.submitted_by_tenant_id ? tenantMap.get(r.submitted_by_tenant_id) : undefined;
    const v = r.vendor_id ? vendorMap.get(r.vendor_id) : undefined;
    return mapWorkOrder(r, {
      property_name: p?.property_name,
      property_color: p?.color,
      unit_name: u?.unit_label,
      tenant_first_name: t?.first_name,
      tenant_last_name: t?.last_name,
      vendor_name: v?.name,
      vendor_color: v?.color,
      notes: notesMap.get(r.id) ?? null,
      worker_price: prices.worker.get(r.id) ?? null,
      landlord_price: prices.landlord.get(r.id) ?? null,
    });
  });
}


/**
 * Requests the admin dashboard needs, and no more: every open request plus the
 * closed ones completed on or after `closedSince` (ISO instant). Older closed
 * requests are history the dashboard never shows, and loading them all makes
 * the page slower every month. Two bounded row queries, one join pass.
 */
export async function listWorkOrdersForDashboard(closedSince: string): Promise<WorkOrder[]> {
  const [open, closed] = await Promise.all([
    supabase
      .from("MaintenanceRequests")
      .select("*")
      .in("status", [...WORK_ORDER_OPEN_STATUSES_DB])
      .order("created_at", { ascending: false }),
    supabase
      .from("MaintenanceRequests")
      .select("*")
      .eq("status", workOrderStatusToDb("closed"))
      .gte("closed_at", closedSince)
      .order("created_at", { ascending: false }),
  ]);
  if (open.error) throwSb(open.error);
  if (closed.error) throwSb(closed.error);
  return hydrateWorkOrderRows([...(open.data ?? []), ...(closed.data ?? [])], false);
}

export async function createWorkOrder(input: NewWorkOrder): Promise<WorkOrder> {
  // New WOs start Open — companion-heavy statuses go through update / Accept & schedule.
  const { data, error } = await supabase
    .from("MaintenanceRequests")
    .insert({
      title: input.title,
      description: input.description?.trim() || input.title,
      category: maintenanceCategoryToDb((input.category as string) || "General repair"),
      priority: workOrderPriorityToDb(input.priority ?? "normal"),
      status: "Open",
      property_id: input.property_id ?? null,
      unit_id: input.unit_id ?? null,
      vendor_id: input.vendor_id ?? null,
      submitted_by_tenant_id: input.tenant_id ?? null,
      assigned_staff_id: null,
      scheduled_for: null,
      permission_to_enter: input.permission_to_enter ?? false,
      resolution_notes: null,
      hold_reason: null,
      next_follow_up_date: null,
      started_at: null,
      closed_at: null,
    })
    .select("*")
    .single();
  if (error) throwSb(error);
  const initialNotes = input.notes?.trim() || null;
  if (initialNotes) {
    await upsertStaffNotes(data!.id, initialNotes);
  }
  if (input.worker_price != null) {
    await setRequestPrice("MaintenanceRequestWorkerPrices", data!.id, input.worker_price);
  }
  if (input.landlord_price != null) {
    await setRequestPrice("MaintenanceRequestLandlordPrices", data!.id, input.landlord_price);
  }
  const list = await listWorkOrders();
  return (
    list.find((w) => w.id === data!.id) ??
    mapWorkOrder(data!, {
      notes: initialNotes,
      worker_price: input.worker_price ?? null,
      landlord_price: input.landlord_price ?? null,
    })
  );
}

/**
 * Tenant self-submit: RLS requires Open, own tenant_id, own unit_id, no schedule/assignment.
 *
 * `client_submission_id` (a UUID the form makes once per draft) makes the save
 * idempotent: sending the same draft again (a retry, a double tap, a response
 * lost on a bad connection) returns the request already created instead of a
 * duplicate (unique index maintenance_requests_client_submission_id_key).
 */
/**
 * Landlord self-submit on an owned property (unit optional for common area /
 * whole property). RLS: Open, unassigned, submitted_by_tenant_id NULL,
 * landlord_owns_property / landlord_owns_unit. Idempotent via
 * client_submission_id like the tenant path.
 */
export async function submitLandlordMaintenanceRequest(
  input: {
    title: string;
    description: string;
    category: MaintenanceCategory | string;
    property_id: number;
    unit_id?: number | null;
    permission_to_enter?: boolean;
    priority?: WorkOrderPriority;
    client_submission_id?: string;
  },
  opts?: { signal?: AbortSignal },
): Promise<WorkOrder> {
  const signal = opts?.signal;
  signal?.throwIfAborted();

  let roleQuery = supabase
    .from("user_roles")
    .select("landlord_id, role, account_status")
    .eq("user_id", (await supabase.auth.getUser()).data.user?.id ?? "");
  if (signal) roleQuery = roleQuery.abortSignal(signal);
  const { data: role, error: roleErr } = await roleQuery.maybeSingle();
  if (roleErr) throwSb(roleErr);
  if (
    !role ||
    role.role !== "landlord" ||
    role.account_status !== "approved" ||
    role.landlord_id == null
  ) {
    throw new Error("Only approved landlords can report an issue.");
  }

  const propertyId = input.property_id;
  if (!Number.isFinite(propertyId) || propertyId <= 0) {
    throw new Error("Choose a property.");
  }

  signal?.throwIfAborted();
  let propertyQuery = supabase
    .from("Properties")
    .select("id, landlord_id")
    .eq("id", propertyId);
  if (signal) propertyQuery = propertyQuery.abortSignal(signal);
  const { data: property, error: propertyErr } = await propertyQuery.maybeSingle();
  if (propertyErr) throwSb(propertyErr);
  if (!property || property.landlord_id !== role.landlord_id) {
    throw new Error("That property isn’t linked to your account.");
  }

  let unitId: number | null = input.unit_id ?? null;
  if (unitId != null) {
    signal?.throwIfAborted();
    let unitQuery = supabase
      .from("Units")
      .select("id, property_id")
      .eq("id", unitId);
    if (signal) unitQuery = unitQuery.abortSignal(signal);
    const { data: unit, error: unitErr } = await unitQuery.maybeSingle();
    if (unitErr) throwSb(unitErr);
    if (!unit || unit.property_id !== propertyId) {
      throw new Error("That unit doesn’t belong to the selected property.");
    }
  }

  signal?.throwIfAborted();
  let insertQuery = supabase
    .from("MaintenanceRequests")
    .insert({
      title: input.title.trim(),
      description: input.description.trim(),
      category: maintenanceCategoryToDb(input.category),
      priority: workOrderPriorityToDb(input.priority ?? "normal"),
      status: "Open",
      property_id: propertyId,
      unit_id: unitId,
      submitted_by_landlord_id: role.landlord_id,
      submitted_by_tenant_id: null,
      permission_to_enter: input.permission_to_enter ?? false,
      assigned_staff_id: null,
      scheduled_for: null,
      started_at: null,
      closed_at: null,
      hold_reason: null,
      next_follow_up_date: null,
      resolution_notes: null,
      is_test_data: false,
      client_submission_id: input.client_submission_id ?? null,
    })
    .select("*");
  if (signal) insertQuery = insertQuery.abortSignal(signal);
  const { data, error } = await insertQuery.single();
  if (error) {
    if (error.code === "23505" && input.client_submission_id) {
      const { data: existing, error: existingErr } = await supabase
        .from("MaintenanceRequests")
        .select("*")
        .eq("client_submission_id", input.client_submission_id)
        .maybeSingle();
      if (existingErr) throwSb(existingErr);
      if (existing) return mapWorkOrder(existing);
    }
    throwSb(error);
  }
  signal?.throwIfAborted();
  return mapWorkOrder(data!);
}

export async function submitTenantMaintenanceRequest(
  input: {
    title: string;
    description: string;
    category: MaintenanceCategory | string;
    permission_to_enter: boolean;
    priority?: WorkOrderPriority;
    client_submission_id?: string;
  },
  opts?: { signal?: AbortSignal },
): Promise<WorkOrder> {
  const signal = opts?.signal;
  signal?.throwIfAborted();

  let roleQuery = supabase
    .from("user_roles")
    .select("tenant_id, role, account_status")
    .eq("user_id", (await supabase.auth.getUser()).data.user?.id ?? "");
  if (signal) roleQuery = roleQuery.abortSignal(signal);
  const { data: role, error: roleErr } = await roleQuery.maybeSingle();
  if (roleErr) throwSb(roleErr);
  if (!role || role.role !== "tenant" || role.account_status !== "approved" || role.tenant_id == null) {
    throw new Error("Only approved tenants can submit maintenance requests.");
  }

  signal?.throwIfAborted();
  let tenantQuery = supabase
    .from("Tenants")
    .select("id, unit_id")
    .eq("id", role.tenant_id);
  if (signal) tenantQuery = tenantQuery.abortSignal(signal);
  const { data: tenant, error: tenantErr } = await tenantQuery.single();
  if (tenantErr) throwSb(tenantErr);
  if (!tenant.unit_id) {
    throw new Error("Your tenant profile has no unit assigned. Ask staff to link a unit before submitting.");
  }

  signal?.throwIfAborted();
  let unitQuery = supabase
    .from("Units")
    .select("id, property_id")
    .eq("id", tenant.unit_id);
  if (signal) unitQuery = unitQuery.abortSignal(signal);
  const { data: unit, error: unitErr } = await unitQuery.single();
  if (unitErr) throwSb(unitErr);

  signal?.throwIfAborted();
  let insertQuery = supabase
    .from("MaintenanceRequests")
    .insert({
      title: input.title.trim(),
      description: input.description.trim(),
      category: maintenanceCategoryToDb(input.category),
      priority: workOrderPriorityToDb(input.priority ?? "normal"),
      status: "Open",
      property_id: unit.property_id,
      unit_id: tenant.unit_id,
      submitted_by_tenant_id: role.tenant_id,
      permission_to_enter: input.permission_to_enter,
      assigned_staff_id: null,
      scheduled_for: null,
      started_at: null,
      closed_at: null,
      hold_reason: null,
      next_follow_up_date: null,
      resolution_notes: null,
      is_test_data: false,
      client_submission_id: input.client_submission_id ?? null,
    })
    .select("*");
  if (signal) insertQuery = insertQuery.abortSignal(signal);
  const { data, error } = await insertQuery.single();
  if (error) {
    // Same draft sent twice: hand back the request the first send created.
    if (error.code === "23505" && input.client_submission_id) {
      const { data: existing, error: existingErr } = await supabase
        .from("MaintenanceRequests")
        .select("*")
        .eq("client_submission_id", input.client_submission_id)
        .maybeSingle();
      if (existingErr) throwSb(existingErr);
      if (existing) return mapWorkOrder(existing);
    }
    throwSb(error);
  }
  signal?.throwIfAborted();
  return mapWorkOrder(data!);
}

export async function updateWorkOrder(
  id: number,
  patch: Partial<NewWorkOrder>,
  opts?: { previousStatus?: WorkOrderStatus },
): Promise<WorkOrder> {
  const row: Record<string, unknown> = {};
  if (patch.title !== undefined) row.title = patch.title;
  if (patch.description !== undefined) {
    const next = patch.description?.trim();
    // Never coerce empty description to title — protect_maintenance_request blocks non-admin description changes.
    if (next) row.description = next;
  }
  if (patch.category !== undefined) row.category = maintenanceCategoryToDb(patch.category);
  if (patch.permission_to_enter !== undefined) row.permission_to_enter = patch.permission_to_enter;
  if (patch.priority !== undefined) row.priority = workOrderPriorityToDb(patch.priority);
  if (patch.status !== undefined) {
    row.status = workOrderStatusToDb(patch.status);
    const prev = opts?.previousStatus;
    if (patch.status === "in_progress" && prev !== "in_progress") {
      row.started_at = new Date().toISOString();
    }
    // Companion CHECK: Closed needs closed_at; any other status needs closed_at null
    if (patch.status === "closed") {
      if (prev !== "closed") row.closed_at = new Date().toISOString();
    } else {
      row.closed_at = null;
    }
  }
  if (patch.property_id !== undefined) row.property_id = patch.property_id;
  if (patch.unit_id !== undefined) row.unit_id = patch.unit_id;
  if (patch.vendor_id !== undefined) row.vendor_id = patch.vendor_id;
  if (patch.tenant_id !== undefined) row.submitted_by_tenant_id = patch.tenant_id;
  if (patch.assigned_staff_id !== undefined) row.assigned_staff_id = patch.assigned_staff_id;
  if (patch.scheduled_at !== undefined) {
    row.scheduled_for = patch.scheduled_at
      ? patch.scheduled_at.length === 10
        ? `${patch.scheduled_at}T12:00:00.000Z`
        : patch.scheduled_at
      : null;
  }
  // Arrival-window end. Leaving it out while moving scheduled_for clears the
  // window in the database (keep_visit_window), so a stale end never sticks.
  if (patch.scheduled_end_at !== undefined) row.scheduled_end_at = patch.scheduled_end_at;
  if (patch.resolution_notes !== undefined) row.resolution_notes = patch.resolution_notes;
  if (patch.hold_reason !== undefined) row.hold_reason = patch.hold_reason;
  if (patch.next_follow_up_date !== undefined) row.next_follow_up_date = patch.next_follow_up_date;

  // Notes live in MaintenanceRequestStaffNotes — skip empty MR patch (notes-only saves).
  if (Object.keys(row).length > 0) {
    const { error } = await supabase
      .from("MaintenanceRequests")
      .update(row as never)
      .eq("id", id)
      .select("*")
      .single();
    if (error) throwSb(error);
  }
  if (patch.notes !== undefined) {
    await upsertStaffNotes(id, patch.notes);
  }
  // Prices are admin-only; callers for other roles must leave these undefined.
  if (patch.worker_price !== undefined) {
    await setRequestPrice("MaintenanceRequestWorkerPrices", id, patch.worker_price);
  }
  if (patch.landlord_price !== undefined) {
    await setRequestPrice("MaintenanceRequestLandlordPrices", id, patch.landlord_price);
  }
  const list = await listWorkOrders();
  const found = list.find((w) => w.id === id);
  if (found) return found;
  const { data: fallback, error: fbErr } = await supabase
    .from("MaintenanceRequests")
    .select("*")
    .eq("id", id)
    .single();
  if (fbErr) throwSb(fbErr);
  const [notesMap, prices] = await Promise.all([loadStaffNotesByRequestIds([id]), loadPricesByRequestIds([id])]);
  return mapWorkOrder(fallback!, {
    notes: notesMap.get(id) ?? null,
    worker_price: prices.worker.get(id) ?? null,
    landlord_price: prices.landlord.get(id) ?? null,
  });
}

function formatPropertyAddress(prop: {
  street_address: string | null;
  city: string | null;
  state: string | null;
  zip: string | null;
} | null): string | null {
  if (!prop) return null;
  const line1 = prop.street_address?.trim() || "";
  const line2 = [prop.city, prop.state].filter(Boolean).join(", ");
  const withZip = prop.zip ? `${line2}${line2 ? " " : ""}${prop.zip}` : line2;
  const full = [line1, withZip].filter(Boolean).join(", ");
  return full || null;
}

/**
 * False once `userId` has signed out or someone else has signed in. Chained
 * reads (the unit row, then the property) must not go out with no token: a
 * role switch signs out between them, and that request is a 401.
 */
async function signedInAs(userId: string): Promise<boolean> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return session?.user.id === userId;
}

/** Unit + property label for the signed-in tenant (submit context). */
export async function getTenantHomeContext(): Promise<TenantHomeContext | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const userId = user.id;

  const { data: role, error: roleErr } = await supabase
    .from("user_roles")
    .select("tenant_id, role, account_status")
    .eq("user_id", user.id)
    .maybeSingle();
  if (roleErr) throwSb(roleErr);
  if (!role || role.role !== "tenant" || role.account_status !== "approved" || role.tenant_id == null) {
    return null;
  }

  const { data: tenant, error: tenantErr } = await supabase
    .from("Tenants")
    .select("id, unit_id")
    .eq("id", role.tenant_id)
    .single();
  if (tenantErr) throwSb(tenantErr);

  if (!tenant.unit_id) {
    return {
      tenant_id: tenant.id,
      unit_id: null,
      unit_label: null,
      property_id: null,
      property_name: null,
      property_address: null,
    };
  }

  if (!(await signedInAs(userId))) return null;

  const { data: unit, error: unitErr } = await supabase
    .from("Units")
    .select("id, unit_label, property_id")
    .eq("id", tenant.unit_id)
    .single();
  if (unitErr) throwSb(unitErr);

  let propertyName: string | null = null;
  let propertyAddress: string | null = null;
  if (unit.property_id != null) {
    if (!(await signedInAs(userId))) return null;
    const { data: prop, error: propErr } = await supabase
      .from("Properties")
      .select("id, property_name, street_address, city, state, zip")
      .eq("id", unit.property_id)
      .maybeSingle();
    if (propErr) throwSb(propErr);
    propertyName = prop?.property_name ?? null;
    propertyAddress = formatPropertyAddress(prop);
  }

  return {
    tenant_id: tenant.id,
    unit_id: unit.id,
    unit_label: unit.unit_label,
    property_id: unit.property_id,
    property_name: propertyName,
    property_address: propertyAddress,
  };
}

/**
 * RentCharges for the signed-in tenant’s own leases only (primary or LeaseTenants),
 * preferring active leases. Used by Tenant Home so unit-mate / prior-lease charges
 * are not rolled into “your” balance.
 */
export async function listChargesForTenantLeases(tenantId: number): Promise<RentCharge[]> {
  const { data: primaryRows, error: primaryErr } = await supabase
    .from("Leases")
    .select("id, status")
    .eq("primary_tenant_id", tenantId);
  if (primaryErr) throwSb(primaryErr);

  const { data: memberRows, error: memberErr } = await supabase
    .from("LeaseTenants")
    .select("lease_id")
    .eq("tenant_id", tenantId);
  if (memberErr) throwSb(memberErr);

  const idSet = new Set<number>();
  const statusById = new Map<number, string>();
  for (const row of primaryRows ?? []) {
    idSet.add(row.id);
    statusById.set(row.id, row.status);
  }
  for (const row of memberRows ?? []) idSet.add(row.lease_id);

  if (idSet.size === 0) return [];

  const missingStatus = [...idSet].filter((id) => !statusById.has(id));
  if (missingStatus.length > 0) {
    const { data: extra, error: extraErr } = await supabase
      .from("Leases")
      .select("id, status")
      .in("id", missingStatus);
    if (extraErr) throwSb(extraErr);
    for (const row of extra ?? []) statusById.set(row.id, row.status);
  }

  const activeIds = [...idSet].filter((id) => statusById.get(id) === "active");
  const leaseIds = activeIds.length > 0 ? activeIds : [...idSet];

  const rows = await selectAllPages<Tables<"RentCharges">>((from, to) =>
    supabase
      .from("RentCharges")
      .select("*")
      .in("lease_id", leaseIds)
      .order("due_date", { ascending: false })
      .range(from, to),
  );
  return rows.map((row) => mapCharge(row));
}

/** Exact count of tenant-visible property documents (for Home summary copy). */
export async function countPropertyDocuments(propertyId: number): Promise<number> {
  const { count, error } = await supabase
    .from("PropertyDocuments")
    .select("*", { count: "exact", head: true })
    .eq("property_id", propertyId);
  if (error) throwSb(error);
  return count ?? 0;
}

export async function deleteWorkOrder(id: number): Promise<void> {
  const { error } = await supabase.from("MaintenanceRequests").delete().eq("id", id);
  if (error) throwSb(error);
}

const PHOTO_BUCKET = "maintenance-photos";

export async function listMaintenancePhotos(requestId: number): Promise<MaintenancePhoto[]> {
  const { data, error } = await supabase
    .from("MaintenanceRequestPhotos")
    .select("*")
    .eq("maintenance_request_id", requestId)
    .order("created_at", { ascending: true });
  if (error) throwSb(error);
  const rows = data ?? [];
  if (rows.length === 0) return [];

  // Prefer one batch sign; fall back per path if a batch entry is missing
  // (older Storage hosts / incomplete responses).
  const paths = rows.map((row) => row.storage_path);
  const { data: signedList } = await supabase.storage
    .from(PHOTO_BUCKET)
    .createSignedUrls(paths, 3600);
  const urlByPath = new Map<string, string>();
  // Paths Storage answered for and said have no file: the row was saved but the
  // upload never finished (a whole failed batch call proves nothing either way).
  const notFound = new Set<string>();
  for (const entry of signedList ?? []) {
    if (entry.path && entry.signedUrl) urlByPath.set(entry.path, entry.signedUrl);
    else if (entry.path && entry.error) notFound.add(entry.path);
  }
  await Promise.all(
    rows.map(async (row) => {
      if (urlByPath.has(row.storage_path)) return;
      const { data: signed } = await supabase.storage
        .from(PHOTO_BUCKET)
        .createSignedUrl(row.storage_path, 3600);
      if (signed?.signedUrl) {
        urlByPath.set(row.storage_path, signed.signedUrl);
        notFound.delete(row.storage_path);
      }
    }),
  );

  return rows.map((row) => ({
    id: row.id,
    maintenance_request_id: row.maintenance_request_id,
    storage_path: row.storage_path,
    caption: row.caption,
    created_at: row.created_at,
    uploaded_by_role: row.uploaded_by_role,
    uploaded_by_user_id: row.uploaded_by_user_id ?? null,
    url: urlByPath.get(row.storage_path) ?? null,
    missing: notFound.has(row.storage_path),
  }));
}

/**
 * First photo (oldest) per request, for list thumbnails: ONE batched query on
 * MaintenanceRequestPhotos plus one batch sign of only those first paths.
 * Requests without a readable photo map to null. RLS trims rows per role.
 */
export async function listFirstMaintenancePhotos(
  requestIds: readonly number[],
): Promise<Map<number, string | null>> {
  const ids = Array.from(new Set(requestIds));
  const out = new Map<number, string | null>(ids.map((id) => [id, null]));
  if (ids.length === 0) return out;
  const { data, error } = await supabase
    .from("MaintenanceRequestPhotos")
    .select("maintenance_request_id, storage_path, created_at, id")
    .in("maintenance_request_id", ids)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });
  if (error) throwSb(error);
  const firstPath = new Map<number, string>();
  for (const row of data ?? []) {
    if (!firstPath.has(row.maintenance_request_id)) firstPath.set(row.maintenance_request_id, row.storage_path);
  }
  if (firstPath.size === 0) return out;
  const paths = Array.from(firstPath.values());
  const { data: signedList } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrls(paths, 3600);
  const urlByPath = new Map<string, string>();
  for (const entry of signedList ?? []) {
    if (entry.path && entry.signedUrl) urlByPath.set(entry.path, entry.signedUrl);
  }
  for (const [requestId, path] of firstPath) out.set(requestId, urlByPath.get(path) ?? null);
  return out;
}

export async function uploadMaintenancePhoto(
  requestId: number,
  file: File,
  caption?: string,
  opts?: { signal?: AbortSignal },
): Promise<MaintenancePhoto> {
  const signal = opts?.signal;
  signal?.throwIfAborted();

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");

  signal?.throwIfAborted();
  let roleQuery = supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", user.id);
  if (signal) roleQuery = roleQuery.abortSignal(signal);
  const { data: roleRow } = await roleQuery.maybeSingle();

  const rawExt = file.name.includes(".") ? file.name.split(".").pop() : "jpg";
  const ext = (rawExt ?? "jpg").toLowerCase().replace(/[^a-z0-9]/g, "") || "jpg";
  const path = `${requestId}/${crypto.randomUUID()}.${ext}`;

  // Insert metadata first so storage path-bind (EXISTS on storage_path) allows upload;
  // roll back the row if storage fails (mirrors uploadPropertyDocument).
  signal?.throwIfAborted();
  let photoInsert = supabase
    .from("MaintenanceRequestPhotos")
    .insert({
      maintenance_request_id: requestId,
      storage_path: path,
      caption: caption?.trim() || null,
      uploaded_by_user_id: user.id,
      uploaded_by_role: roleRow?.role ?? null,
    })
    .select("*");
  if (signal) photoInsert = photoInsert.abortSignal(signal);
  const { data, error } = await photoInsert.single();
  if (error) throwSb(error);

  // The row must never outlive a failed upload: a row without its file would
  // otherwise show as a broken photo (and, before 20261124120000, counted as
  // the worker's completion proof). The uploader may delete their own row while
  // it has no file, so this works for every role.
  const rollBack = async (reason: string): Promise<never> => {
    const { error: delErr } = await supabase.from("MaintenanceRequestPhotos").delete().eq("id", data!.id);
    if (delErr) throw new Error(`${reason} (also failed to roll back photo row: ${delErr.message})`);
    throw new Error(reason);
  };

  if (signal?.aborted) {
    await rollBack("Upload cancelled.").catch(() => undefined);
    signal.throwIfAborted();
  }
  const uploadPromise = supabase.storage.from(PHOTO_BUCKET).upload(path, file, {
    cacheControl: "3600",
    upsert: false,
    contentType: file.type || undefined,
  });
  let upErr: { message: string } | null;
  try {
    ({ error: upErr } = await raceAbort(uploadPromise, signal));
  } catch (err) {
    // Aborted while uploading: drop the row once the upload settles, so a late
    // success cannot leave a file without a row or a row without a file.
    void uploadPromise.then(async ({ error }) => {
      if (error) {
        await supabase.from("MaintenanceRequestPhotos").delete().eq("id", data!.id);
      } else {
        await supabase.storage.from(PHOTO_BUCKET).remove([path]);
        await supabase.from("MaintenanceRequestPhotos").delete().eq("id", data!.id);
      }
    });
    throw err;
  }
  if (upErr) await rollBack(upErr.message);

  signal?.throwIfAborted();
  const { data: signed } = await supabase.storage.from(PHOTO_BUCKET).createSignedUrl(path, 3600);
  return {
    id: data!.id,
    maintenance_request_id: data!.maintenance_request_id,
    storage_path: data!.storage_path,
    caption: data!.caption,
    created_at: data!.created_at,
    uploaded_by_role: data!.uploaded_by_role,
    uploaded_by_user_id: data!.uploaded_by_user_id ?? null,
    url: signed?.signedUrl ?? null,
    missing: false,
  };
}

/**
 * Finish a photo whose row was saved but whose file never arrived (`missing`):
 * upload `file` to the row's own storage path, so the photo keeps its place.
 */
export async function retryMissingMaintenancePhoto(
  photo: Pick<MaintenancePhoto, "storage_path">,
  file: File,
): Promise<void> {
  const { error } = await supabase.storage.from(PHOTO_BUCKET).upload(photo.storage_path, file, {
    cacheControl: "3600",
    upsert: false,
    contentType: file.type || undefined,
  });
  if (error) throw new Error(error.message);
}

/** Reject with AbortError when `signal` aborts before `promise` settles. */
function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  signal.throwIfAborted();
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      reject(new DOMException("Aborted", "AbortError"));
    };
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      },
      (err) => {
        signal.removeEventListener("abort", onAbort);
        reject(err);
      },
    );
  });
}

export async function listMaintenanceComments(requestId: number): Promise<MaintenanceComment[]> {
  const { data, error } = await supabase
    .from("MaintenanceRequestComments")
    .select("*")
    .eq("maintenance_request_id", requestId)
    .order("created_at", { ascending: true });
  if (error) throwSb(error);
  return (data ?? []).map((row) => ({
    id: row.id,
    maintenance_request_id: row.maintenance_request_id,
    body: row.body,
    visibility: (row.visibility as CommentVisibility) || "tenant_visible",
    author_role: row.author_role,
    author_staff_id: row.author_staff_id,
    author_tenant_id: row.author_tenant_id,
    author_user_id: row.author_user_id ?? null,
    created_at: row.created_at,
  }));
}

export async function addMaintenanceComment(
  requestId: number,
  body: string,
  visibility: CommentVisibility = "tenant_visible",
): Promise<MaintenanceComment> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");

  const { data: roleRow, error: roleErr } = await supabase
    .from("user_roles")
    .select("role, staff_id, tenant_id")
    .eq("user_id", user.id)
    .maybeSingle();
  if (roleErr) throwSb(roleErr);

  const { data, error } = await supabase
    .from("MaintenanceRequestComments")
    .insert({
      maintenance_request_id: requestId,
      body: body.trim(),
      visibility,
      author_user_id: user.id,
      author_role: roleRow?.role ?? null,
      author_staff_id: roleRow?.staff_id ?? null,
      author_tenant_id: roleRow?.tenant_id ?? null,
    })
    .select("*")
    .single();
  if (error) throwSb(error);
  return {
    id: data!.id,
    maintenance_request_id: data!.maintenance_request_id,
    body: data!.body,
    visibility: (data!.visibility as CommentVisibility) || "tenant_visible",
    author_role: data!.author_role,
    author_staff_id: data!.author_staff_id,
    author_tenant_id: data!.author_tenant_id,
    author_user_id: data!.author_user_id ?? null,
    created_at: data!.created_at,
  };
}

export async function listMaintenanceStatusHistory(
  requestId: number,
): Promise<MaintenanceStatusEvent[]> {
  const { data, error } = await supabase
    .from("MaintenanceRequestStatusHistory")
    .select("*")
    .eq("maintenance_request_id", requestId)
    .order("created_at", { ascending: true });
  if (error) throwSb(error);
  return (data ?? []).map((row) => ({
    id: row.id,
    maintenance_request_id: row.maintenance_request_id,
    from_status: row.from_status,
    to_status: row.to_status,
    changed_by_role: row.changed_by_role,
    changed_by_user_id: row.changed_by_user_id ?? null,
    note: row.note,
    created_at: row.created_at,
  }));
}

/**
 * When each request last moved to In Progress (the start of its current
 * in-progress spell, as inProgressSince computes from full history), from ONE
 * status-history query for all the ids (list rows: "Started today"). Only
 * in-progress transitions are fetched, newest first, so a row cap can never
 * drop the latest start. Requests with no such row map to null. RLS trims the
 * history to what the viewer may read.
 */
export async function listInProgressSince(
  requestIds: readonly number[],
): Promise<Map<number, string | null>> {
  const ids = Array.from(new Set(requestIds));
  const out = new Map<number, string | null>(ids.map((id) => [id, null]));
  if (ids.length === 0) return out;
  const { data, error } = await supabase
    .from("MaintenanceRequestStatusHistory")
    .select("maintenance_request_id, to_status, created_at")
    .in("maintenance_request_id", ids)
    // `_` matches any one character: "in_progress" and "In Progress" alike.
    .ilike("to_status", "in_progress")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false });
  if (error) throwSb(error);
  for (const row of data ?? []) {
    // Newest first: the first row per request is its latest move to In Progress.
    if (out.get(row.maintenance_request_id) != null) continue;
    if (workOrderStatusFromDb(row.to_status) !== "in_progress") continue;
    out.set(row.maintenance_request_id, row.created_at);
  }
  return out;
}

// ── Worker job pool (RPCs from 20261118190000_worker_job_pool.sql) ──

/** Worker: take a job offered to the pool. The RPC assigns it and sets status Scheduled. */
export async function acceptMaintenanceRequest(requestId: number): Promise<void> {
  const { error } = await supabase.rpc("accept_maintenance_request", { p_request_id: requestId });
  if (error) throwSb(error);
}

/** Worker: hand an accepted job back to the admin. The reason goes to the office only. */
export async function releaseMaintenanceRequest(requestId: number, reason: string): Promise<void> {
  const { error } = await supabase.rpc("release_maintenance_request", {
    p_request_id: requestId,
    p_reason: reason.trim(),
  });
  if (error) throwSb(error);
}

/** Reporting tenant: the completed fix holds. */
export async function confirmMaintenanceRequestFixed(requestId: number): Promise<void> {
  const { error } = await supabase.rpc("confirm_maintenance_request_fixed", {
    p_request_id: requestId,
    p_fixed: true,
  });
  if (error) throwSb(error);
}

/** Reporting tenant: still a problem. Saves the note as a message and reopens the request. */
export async function reopenMaintenanceRequestNotFixed(requestId: number, note: string): Promise<void> {
  const { error } = await supabase.rpc("reopen_maintenance_request_not_fixed", {
    p_request_id: requestId,
    p_note: note.trim(),
  });
  if (error) throwSb(error);
}

export interface AvailableJobLocation {
  maintenance_request_id: number;
  unit_label: string | null;
  property_name: string | null;
  street_address: string | null;
}

/** Worker: address fields for the pooled jobs they may accept (Units/Properties stay closed until then). */
export async function listAvailableJobLocations(): Promise<AvailableJobLocation[]> {
  const { data, error } = await supabase.rpc("list_available_job_locations");
  if (error) throwSb(error);
  return ((data ?? []) as Record<string, unknown>[]).map((row) => ({
    maintenance_request_id: Number(row.maintenance_request_id),
    unit_label: (row.unit_label as string | null) ?? null,
    property_name: (row.property_name as string | null) ?? null,
    street_address: (row.street_address as string | null) ?? null,
  }));
}

/**
 * Worker: the address of ONE pooled job. The RPC returns a table, so the id is
 * filtered server-side; the client check keeps it correct if a backend ignores
 * the filter. Null when the job is not in the viewer's pool.
 */
export async function getAvailableJobLocation(requestId: number): Promise<AvailableJobLocation | null> {
  const { data, error } = await supabase
    .rpc("list_available_job_locations")
    .eq("maintenance_request_id", requestId);
  if (error) throwSb(error);
  const row = ((data ?? []) as Record<string, unknown>[]).find(
    (r) => Number(r.maintenance_request_id) === requestId,
  );
  if (!row) return null;
  return {
    maintenance_request_id: Number(row.maintenance_request_id),
    unit_label: (row.unit_label as string | null) ?? null,
    property_name: (row.property_name as string | null) ?? null,
    street_address: (row.street_address as string | null) ?? null,
  };
}

// ── Dashboard ─────────────────────────────────────────────────────

type DashboardChargeRow = {
  amount: number | string;
  amount_paid: number | string;
  status: string;
  due_date: string;
};

type DashboardLeaseRow = {
  id: number;
  status: string;
  end_date: string;
  unit_id: number;
  primary_tenant_id: number | null;
};

type DashboardWoRow = {
  id: number;
  title: string;
  priority: string;
  status: string;
  property_id: number | null;
  unit_id: number | null;
  created_at: string;
};

/** Outstanding balance in integer cents (no float drift). */
function chargeBalanceCents(c: DashboardChargeRow): number {
  return (toCents(c.amount) ?? 0) - (toCents(c.amount_paid) ?? 0);
}

async function loadDashboardAggregateRows(period: string): Promise<{
  propertyCount: number;
  units: { id: number; status: string }[];
  activeLeases: DashboardLeaseRow[];
  charges: DashboardChargeRow[];
  workOrders: DashboardWoRow[];
}> {
  // Slim aggregates — avoid full listProperties/listUnits/listLeases/listCharges/listWorkOrders graphs.
  // Page open WOs + period charges past PostgREST max-rows so money/WO KPIs stay accurate.
  const [propertyRows, units, activeLeases, charges, workOrders] = await Promise.all([
    selectAllPages<{ id: number }>((from, to) =>
      supabase.from("Properties").select("id").range(from, to),
    ),
    selectAllPages<{ id: number; status: string }>((from, to) =>
      supabase.from("Units").select("id, status").range(from, to),
    ),
    selectAllPages<DashboardLeaseRow>((from, to) =>
      supabase
        .from("Leases")
        .select("id, status, end_date, unit_id, primary_tenant_id")
        .eq("status", "active")
        .range(from, to),
    ),
    selectAllPages<DashboardChargeRow>((from, to) =>
      supabase
        .from("RentCharges")
        .select("amount, amount_paid, status, due_date")
        .eq("period", period)
        .range(from, to),
    ),
    selectAllPages<DashboardWoRow>((from, to) =>
      supabase
        .from("MaintenanceRequests")
        .select("id, title, priority, status, property_id, unit_id, created_at")
        .in("status", [...WORK_ORDER_OPEN_STATUSES_DB])
        .order("created_at", { ascending: false })
        .range(from, to),
    ),
  ]);

  return {
    propertyCount: propertyRows.length,
    units,
    activeLeases,
    charges,
    workOrders,
  };
}

async function enrichDashboardSlices(
  recentTop: DashboardWoRow[],
  upcomingTop: DashboardLeaseRow[],
): Promise<{
  unitMap: Map<number, { id: number; unit_label: string; property_id: number }>;
  propMap: Map<number, { id: number; property_name: string | null }>;
  tenantMap: Map<number, { id: number; first_name: string; last_name: string }>;
}> {
  const unitIds = [
    ...new Set(
      [...recentTop.map((w) => w.unit_id), ...upcomingTop.map((l) => l.unit_id)].filter(
        (id): id is number => id != null,
      ),
    ),
  ];
  const tenantIds = [
    ...new Set(upcomingTop.map((l) => l.primary_tenant_id).filter((id): id is number => id != null)),
  ];
  const knownPropIds = [
    ...new Set(recentTop.map((w) => w.property_id).filter((id): id is number => id != null)),
  ];

  // Units + tenants + WO property ids in parallel; fill any unit-only property ids after.
  const [
    { data: sliceUnits, error: unitErr },
    { data: tenants, error: tenantErr },
    { data: knownProps, error: knownPropErr },
  ] = await Promise.all([
    unitIds.length
      ? supabase.from("Units").select("id, unit_label, property_id").in("id", unitIds)
      : Promise.resolve({
          data: [] as { id: number; unit_label: string; property_id: number }[],
          error: null,
        }),
    tenantIds.length
      ? supabase.from("Tenants").select("id, first_name, last_name").in("id", tenantIds)
      : Promise.resolve({
          data: [] as { id: number; first_name: string; last_name: string }[],
          error: null,
        }),
    knownPropIds.length
      ? supabase.from("Properties").select("id, property_name").in("id", knownPropIds)
      : Promise.resolve({
          data: [] as { id: number; property_name: string | null }[],
          error: null,
        }),
  ]);
  if (unitErr) throwSb(unitErr);
  if (tenantErr) throwSb(tenantErr);
  if (knownPropErr) throwSb(knownPropErr);

  const unitMap = new Map((sliceUnits ?? []).map((u) => [u.id, u]));
  const propMap = new Map((knownProps ?? []).map((p) => [p.id, p]));
  const missingPropIds = [
    ...new Set(
      (sliceUnits ?? [])
        .map((u) => u.property_id)
        .filter((id) => !propMap.has(id)),
    ),
  ];
  if (missingPropIds.length) {
    const { data: moreProps, error: propErr } = await supabase
      .from("Properties")
      .select("id, property_name")
      .in("id", missingPropIds);
    if (propErr) throwSb(propErr);
    for (const p of moreProps ?? []) propMap.set(p.id, p);
  }

  return {
    unitMap,
    propMap,
    tenantMap: new Map((tenants ?? []).map((t) => [t.id, t])),
  };
}

export async function getDashboardSummary(): Promise<DashboardSummary> {
  const now = new Date();
  const period = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  const in30 = new Date(now);
  in30.setDate(in30.getDate() + 30);
  const in30Iso = in30.toISOString().slice(0, 10);
  const todayIso = now.toISOString().slice(0, 10);

  const { propertyCount, units, activeLeases, charges, workOrders } =
    await loadDashboardAggregateRows(period);

  const occupied = units.filter((u) => lower(u.status) === "occupied").length;
  const vacant = units.filter((u) => lower(u.status) === "vacant").length;
  // Sort by end_date (soonest first) — intentional vs old listLeases start_date order for top-5 membership.
  const upcoming = activeLeases
    .filter((l) => l.end_date <= in30Iso && l.end_date >= todayIso)
    .sort((a, b) => a.end_date.localeCompare(b.end_date));
  const upcomingTop = upcoming.slice(0, 5);

  const month_outstanding = centsToDollars(
    sumCents(
      charges
        .filter((c) => c.status !== "paid" && c.status !== "waived")
        .map(chargeBalanceCents),
    ),
  );
  const month_collected = centsToDollars(
    sumCents(charges.map((c) => toCents(c.amount_paid) ?? 0)),
  );
  const overdue = charges.filter(
    (c) =>
      c.status === "overdue" ||
      (c.due_date < todayIso && c.status !== "paid" && c.status !== "waived"),
  );

  // Query already filters open statuses; normalize via shared mappers for display + urgent count.
  const openWo = workOrders.filter((w) => workOrderStatusFromDb(w.status) !== "closed");
  const urgentWo = openWo.filter((w) => workOrderPriorityFromDb(w.priority) === "urgent");
  const recentTop = openWo.slice(0, 5);

  const { unitMap, propMap, tenantMap } = await enrichDashboardSlices(recentTop, upcomingTop);

  return {
    period,
    properties: propertyCount,
    units: units.length,
    occupied,
    vacant,
    occupancy_rate: units.length ? Math.round((occupied / units.length) * 100) : 0,
    active_leases: activeLeases.length,
    upcoming_move_outs: upcoming.length,
    month_outstanding,
    month_collected,
    overdue_total: centsToDollars(sumCents(overdue.map(chargeBalanceCents))),
    overdue_count: overdue.length,
    open_work_orders: openWo.length,
    urgent_work_orders: urgentWo.length,
    recent_work_orders: recentTop.map((w) => {
      const u = w.unit_id != null ? unitMap.get(w.unit_id) : undefined;
      const propId = w.property_id ?? u?.property_id;
      const p = propId != null ? propMap.get(propId) : undefined;
      return {
        id: w.id,
        title: w.title,
        priority: workOrderPriorityFromDb(w.priority),
        status: workOrderStatusFromDb(w.status),
        property_name: p?.property_name ?? null,
        unit_name: u?.unit_label ?? null,
        created_at: w.created_at,
      };
    }),
    upcoming_expirations: upcomingTop.map((l) => {
      const u = unitMap.get(l.unit_id);
      const p = u ? propMap.get(u.property_id) : undefined;
      const t = l.primary_tenant_id ? tenantMap.get(l.primary_tenant_id) : undefined;
      return {
        id: l.id,
        end_date: l.end_date,
        tenant_first_name: t?.first_name ?? null,
        tenant_last_name: t?.last_name ?? null,
        unit_name: u?.unit_label ?? null,
        property_name: p?.property_name ?? null,
      };
    }),
  };
}

void assertOk;

// ── Staff (admin role linking) ────────────────────────────────────

const STAFF_COLUMNS =
  "id, first_name, last_name, email, job_title, gets_request_alerts, phone, company_name, services, active";

type StaffRow = Pick<
  Tables<"Staff">,
  | "id"
  | "first_name"
  | "last_name"
  | "email"
  | "job_title"
  | "gets_request_alerts"
  | "phone"
  | "company_name"
  | "services"
> & { active?: boolean | null };

function mapStaff(s: StaffRow): StaffMember {
  return {
    id: s.id,
    first_name: s.first_name,
    last_name: s.last_name,
    email: s.email,
    job_title: s.job_title,
    gets_request_alerts: Boolean(s.gets_request_alerts),
    phone: s.phone ?? null,
    company_name: s.company_name ?? null,
    services: s.services ?? [],
    // Absent before 20261124090000 — treat as active.
    active: s.active !== false,
  };
}

export async function listStaff(): Promise<StaffMember[]> {
  const { data, error } = await supabase.from("Staff").select(STAFF_COLUMNS).order("last_name");
  if (error) throwSb(error);
  return ((data ?? []) as StaffRow[]).map(mapStaff);
}

function staffPayload(input: Partial<NewStaffMember>): Record<string, unknown> {
  const row: Record<string, unknown> = {};
  if (input.first_name !== undefined) row.first_name = input.first_name.trim();
  if (input.last_name !== undefined) row.last_name = input.last_name.trim();
  if (input.email !== undefined) {
    const email = input.email.trim().toLowerCase();
    if (!email) throw new Error("Email is required");
    row.email = email;
  }
  if (input.phone !== undefined) row.phone = input.phone?.trim() || null;
  if (input.company_name !== undefined) row.company_name = input.company_name?.trim() || null;
  if (input.job_title !== undefined) row.job_title = input.job_title?.trim() || null;
  if (input.services !== undefined) row.services = input.services;
  if (input.gets_request_alerts !== undefined) row.gets_request_alerts = input.gets_request_alerts;
  if (input.active !== undefined) row.active = input.active;
  return row;
}

/** Admin: add a team member (Staff row). Their login links on approval. */
export async function createStaff(input: NewStaffMember): Promise<StaffMember> {
  if (!input.first_name.trim() || !input.last_name.trim()) throw new Error("First and last name are required");
  const { data, error } = await supabase
    .from("Staff")
    .insert(staffPayload(input) as never)
    .select(STAFF_COLUMNS)
    .single();
  if (error) throwSb(error);
  return mapStaff(data as StaffRow);
}

export async function updateStaff(id: number, patch: Partial<NewStaffMember>): Promise<StaffMember> {
  const { data, error } = await supabase
    .from("Staff")
    .update(staffPayload(patch) as never)
    .eq("id", id)
    .select(STAFF_COLUMNS)
    .single();
  if (error) throwSb(error);
  return mapStaff(data as StaffRow);
}

/**
 * The signed-in worker's trades (Staff.services), read-only: the office sets
 * them. null when the login has no staff record.
 */
export async function getMyTrades(): Promise<string[] | null> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return null;
  const { data: roleRow, error: roleErr } = await supabase
    .from("user_roles")
    .select("staff_id")
    .eq("user_id", user.id)
    .maybeSingle();
  if (roleErr) throwSb(roleErr);
  if (roleRow?.staff_id == null) return null;
  const { data, error } = await supabase.from("Staff").select("services").eq("id", roleRow.staff_id).maybeSingle();
  if (error) throwSb(error);
  return data ? ((data as { services: string[] | null }).services ?? []) : null;
}

/** Admin: open (not Closed) requests assigned to each Staff id. */
export async function countOpenJobsByStaff(): Promise<Map<number, number>> {
  const rows = await selectAllPages<{ assigned_staff_id: number | null }>((from, to) =>
    supabase
      .from("MaintenanceRequests")
      .select("assigned_staff_id")
      .not("assigned_staff_id", "is", null)
      .in("status", [...WORK_ORDER_OPEN_STATUSES_DB])
      .order("id")
      .range(from, to),
  );
  const counts = new Map<number, number>();
  for (const r of rows) {
    if (r.assigned_staff_id == null) continue;
    counts.set(r.assigned_staff_id, (counts.get(r.assigned_staff_id) ?? 0) + 1);
  }
  return counts;
}

// ── User accounts (admin approval queue) ──────────────────────────

export async function listUserAccounts(): Promise<UserAccountRow[]> {
  const { data, error } = await supabase.rpc("list_user_accounts_for_admin");
  if (error) throw new Error(friendlyAccountError(error.message));
  return (data ?? []).map((row) => {
    const mapped: UserAccountRow = {
      user_id: row.user_id,
      email: row.email,
      role: row.role,
      landlord_id: row.landlord_id,
      tenant_id: row.tenant_id,
      staff_id: row.staff_id,
      account_status: (row.account_status || "pending") as AccountStatus,
      created_at: row.created_at,
    };
    // Preserve absence when live RPC predates the column (do not coerce to null).
    if ("email_confirmed_at" in row) {
      mapped.email_confirmed_at = row.email_confirmed_at ?? null;
    }
    if ("full_name" in row) {
      mapped.full_name = row.full_name ?? null;
      mapped.intent_role =
        row.intent_role === "tenant" || row.intent_role === "landlord" ? row.intent_role : null;
      mapped.signup_address = row.signup_address ?? null;
      mapped.phone = row.phone ?? null;
    }
    return mapped;
  });
}

export async function setAccountStatus(
  userId: string,
  status: AccountStatus,
): Promise<Tables<"user_roles">> {
  const { data, error } = await supabase.rpc("set_account_status", {
    p_user_id: userId,
    p_status: status,
  });
  if (error) throw new Error(friendlyAccountError(error.message));
  return data!;
}

export async function adminSetUserRole(
  userId: string,
  role: AppRole,
  links?: { landlord_id?: number | null; tenant_id?: number | null; staff_id?: number | null },
): Promise<Tables<"user_roles">> {
  const { data, error } = await supabase.rpc("admin_set_user_role", {
    p_user_id: userId,
    p_role: role,
    p_landlord_id: links?.landlord_id ?? null,
    p_tenant_id: links?.tenant_id ?? null,
    p_staff_id: links?.staff_id ?? null,
  });
  if (error) throw new Error(friendlyAccountError(error.message));
  return data!;
}

/** Details for a Tenant / Landlord / Staff row created during approval. */
export interface NewSubjectFromSignup {
  first_name: string;
  last_name: string;
  email: string;
  phone?: string | null;
  company_name?: string | null;
  job_title?: string | null;
  notes?: string | null;
  services?: string[];
}

/**
 * Admin: set role + link (existing record id, or a new record created from the
 * sign-up) and optionally approve — one atomic server call
 * (`admin_assign_account_role`, 20261124090000). Errors are plain language.
 */
export async function assignAccountRole(
  userId: string,
  role: AppRole,
  opts: { linkId?: number | null; create?: NewSubjectFromSignup | null; approve: boolean },
): Promise<Tables<"user_roles">> {
  const { data, error } = await supabase.rpc("admin_assign_account_role", {
    p_user_id: userId,
    p_role: role,
    p_link_id: opts.create ? null : (opts.linkId ?? null),
    p_create: opts.create ? ({ ...opts.create } as Record<string, unknown>) : null,
    p_approve: opts.approve,
  });
  if (error) throw new Error(friendlyAccountError(error.message));
  return data!;
}

// ── Applications (rental applicants — not account approval) ───────

export async function listApplications(status?: ApplicationStatus | "all"): Promise<Application[]> {
  let q = supabase.from("Applications").select("*").order("created_at", { ascending: false });
  if (status && status !== "all") q = q.eq("status", status);
  const { data: rows, error } = await q;
  if (error) throwSb(error);

  const unitIds = [...new Set((rows ?? []).map((r) => r.unit_id).filter(Boolean))] as number[];
  const { data: units } = unitIds.length
    ? await supabase.from("Units").select("id, unit_label, property_id").in("id", unitIds)
    : { data: [] as { id: number; unit_label: string; property_id: number }[] };
  const unitMap = new Map((units ?? []).map((u) => [u.id, u]));
  const propIds = [...new Set((units ?? []).map((u) => u.property_id))];
  const { data: props } = propIds.length
    ? await supabase.from("Properties").select("id, property_name").in("id", propIds)
    : { data: [] as { id: number; property_name: string | null }[] };
  const propMap = new Map((props ?? []).map((p) => [p.id, p]));

  return (rows ?? []).map((row) => {
    const unit = row.unit_id != null ? unitMap.get(row.unit_id) : undefined;
    const prop = unit ? propMap.get(unit.property_id) : undefined;
    return mapApplication(row, {
      unit_name: unit?.unit_label ?? null,
      property_name: prop?.property_name ?? null,
    });
  });
}

export async function createApplication(input: NewApplication): Promise<Application> {
  const { data, error } = await supabase
    .from("Applications")
    .insert({
      first_name: input.first_name,
      last_name: input.last_name,
      email: input.email ?? null,
      phone: input.phone ?? null,
      unit_id: input.unit_id ?? null,
      monthly_income: input.monthly_income ?? null,
      employer: input.employer ?? null,
      desired_move_in: input.desired_move_in ?? null,
      status: input.status ?? "new",
      notes: input.notes ?? null,
    })
    .select("*")
    .single();
  if (error) throwSb(error);
  return mapApplication(data!);
}

export async function updateApplication(
  id: number,
  patch: Partial<NewApplication>,
): Promise<Application> {
  const row: Record<string, unknown> = {};
  if (patch.first_name !== undefined) row.first_name = patch.first_name;
  if (patch.last_name !== undefined) row.last_name = patch.last_name;
  if (patch.email !== undefined) row.email = patch.email;
  if (patch.phone !== undefined) row.phone = patch.phone;
  if (patch.unit_id !== undefined) row.unit_id = patch.unit_id;
  if (patch.monthly_income !== undefined) row.monthly_income = patch.monthly_income;
  if (patch.employer !== undefined) row.employer = patch.employer;
  if (patch.desired_move_in !== undefined) row.desired_move_in = patch.desired_move_in;
  if (patch.status !== undefined) row.status = patch.status;
  if (patch.notes !== undefined) row.notes = patch.notes;
  const { data, error } = await supabase
    .from("Applications")
    .update(row as never)
    .eq("id", id)
    .select("*")
    .single();
  if (error) throwSb(error);
  return mapApplication(data!);
}

export async function deleteApplication(id: number): Promise<void> {
  const { error } = await supabase.from("Applications").delete().eq("id", id);
  if (error) throwSb(error);
}

// ── Property documents ────────────────────────────────────────────

const DOC_BUCKET = "property-documents";
const DOC_LIST_LIMIT = 200;
const DOC_SIGNED_URL_TTL_SEC = 120;

/** Mirrors storage.buckets.allowed_mime_types for property-documents (20261114100000). */
export const PROPERTY_DOCUMENT_ALLOWED_MIME_TYPES = [
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif",
  "text/plain",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "application/vnd.ms-excel",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
] as const;

export const PROPERTY_DOCUMENT_ACCEPT = PROPERTY_DOCUMENT_ALLOWED_MIME_TYPES.join(",");

function mapPropertyDocument(
  row: Tables<"PropertyDocuments">,
  extras?: { unit_name?: string | null; property_name?: string | null },
): PropertyDocument {
  return {
    id: row.id,
    property_id: row.property_id,
    unit_id: row.unit_id,
    title: row.title,
    file_name: row.file_name,
    content_type: row.content_type,
    byte_size: row.byte_size,
    storage_path: row.storage_path,
    visibility: (row.visibility as DocumentVisibility) || "staff",
    category: (row.category as PropertyDocument["category"]) || "other",
    uploaded_by_role: row.uploaded_by_role,
    notes: row.notes,
    created_at: row.created_at,
    unit_name: extras?.unit_name ?? null,
    property_name: extras?.property_name ?? null,
  };
}

export async function listPropertyDocuments(params?: {
  property_id?: number;
  /** One unit's documents (unit page). */
  unit_id?: number;
  /** Cap rows (Home uses 3; default DOC_LIST_LIMIT). */
  limit?: number;
}): Promise<PropertyDocument[]> {
  const limit =
    params?.limit != null && params.limit > 0
      ? Math.min(params.limit, DOC_LIST_LIMIT)
      : DOC_LIST_LIMIT;
  let q = supabase
    .from("PropertyDocuments")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (params?.property_id != null) q = q.eq("property_id", params.property_id);
  if (params?.unit_id != null) q = q.eq("unit_id", params.unit_id);
  const { data, error } = await q;
  if (error) throwSb(error);
  const rows = data ?? [];
  if (rows.length === 0) return [];

  const unitIds = [...new Set(rows.map((r) => r.unit_id).filter((id): id is number => id != null))];
  const propertyIds = [...new Set(rows.map((r) => r.property_id))];

  const [{ data: units }, { data: props }] = await Promise.all([
    unitIds.length
      ? supabase.from("Units").select("id, unit_label").in("id", unitIds)
      : Promise.resolve({ data: [] as { id: number; unit_label: string }[] }),
    supabase.from("Properties").select("id, property_name").in("id", propertyIds),
  ]);

  const unitMap = new Map((units ?? []).map((u) => [u.id, u.unit_label]));
  const propMap = new Map((props ?? []).map((p) => [p.id, p.property_name]));

  return rows.map((row) =>
    mapPropertyDocument(row, {
      unit_name: row.unit_id != null ? unitMap.get(row.unit_id) ?? null : null,
      property_name: propMap.get(row.property_id) ?? null,
    }),
  );
}

/** Mint a short-lived signed URL on download click (not on list). Forces attachment disposition. */
export async function getPropertyDocumentDownloadUrl(doc: {
  storage_path: string;
  file_name?: string | null;
}): Promise<string> {
  const { data, error } = await supabase.storage
    .from(DOC_BUCKET)
    .createSignedUrl(doc.storage_path, DOC_SIGNED_URL_TTL_SEC, {
      download: doc.file_name?.trim() || true,
    });
  if (error || !data?.signedUrl) {
    throw new Error(error?.message || "Could not create download link.");
  }
  return data.signedUrl;
}

export async function uploadPropertyDocument(input: {
  property_id: number;
  unit_id?: number | null;
  title: string;
  file: File;
  visibility: DocumentVisibility;
  notes?: string | null;
  /** lease | addendum | notice | other — landlord share dialog; admin path defaults other. */
  category?: "lease" | "addendum" | "notice" | "other";
}): Promise<PropertyDocument> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");

  const mime = (input.file.type || "").toLowerCase();
  if (
    !mime ||
    !(PROPERTY_DOCUMENT_ALLOWED_MIME_TYPES as readonly string[]).includes(mime)
  ) {
    throw new Error(
      `File type not allowed${mime ? ` (${mime})` : ""}. Allowed: PDF, images, Word, Excel, plain text.`,
    );
  }

  const { data: roleRow, error: roleErr } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", user.id)
    .maybeSingle();
  if (roleErr) throwSb(roleErr);

  const rawExt = input.file.name.includes(".") ? input.file.name.split(".").pop() : "bin";
  const ext = (rawExt ?? "bin").toLowerCase().replace(/[^a-z0-9]/g, "") || "bin";
  const path = `${input.property_id}/${crypto.randomUUID()}.${ext}`;
  const role = roleRow?.role ?? null;
  const category = input.category ?? "other";

  // Insert metadata first so storage DELETE (path-bound) can roll back if upload fails.
  // Landlords use the LP-B2 RPC (RLS insert is admin-only); admins insert directly.
  let row: Tables<"PropertyDocuments">;
  if (role === "landlord") {
    if (input.visibility !== "landlord" && input.visibility !== "tenant") {
      throw new Error("Landlords can share with the tenant or the office only.");
    }
    const { data, error } = await supabase.rpc("submit_landlord_property_document", {
      p_property_id: input.property_id,
      p_unit_id: input.unit_id ?? null,
      p_title: input.title.trim(),
      p_file_name: input.file.name,
      p_storage_path: path,
      p_visibility: input.visibility,
      p_category: category,
      p_content_type: input.file.type || null,
      p_byte_size: input.file.size,
      p_notes: input.notes?.trim() || null,
    });
    if (error) throwSb(error);
    row = data!;
  } else {
    const { data, error } = await supabase
      .from("PropertyDocuments")
      .insert({
        property_id: input.property_id,
        unit_id: input.unit_id ?? null,
        title: input.title.trim(),
        file_name: input.file.name,
        content_type: input.file.type || null,
        byte_size: input.file.size,
        storage_path: path,
        visibility: input.visibility,
        category,
        uploaded_by_user_id: user.id,
        uploaded_by_role: role,
        notes: input.notes?.trim() || null,
      })
      .select("*")
      .single();
    if (error) throwSb(error);
    row = data!;
  }

  const { error: upErr } = await supabase.storage.from(DOC_BUCKET).upload(path, input.file, {
    cacheControl: "3600",
    upsert: false,
    contentType: input.file.type || undefined,
  });
  if (upErr) {
    // RLS turns a disallowed delete into a 0-row success, so confirm the row went.
    const { data: rolledBack, error: delErr } = await supabase
      .from("PropertyDocuments")
      .delete()
      .eq("id", row.id)
      .select("id");
    if (delErr || !rolledBack?.length) {
      const why = delErr?.message ?? "the document row was not removed";
      throw new Error(`${upErr.message} (also failed to roll back document row: ${why})`);
    }
    throw new Error(upErr.message);
  }

  return mapPropertyDocument(row);
}

export async function updatePropertyDocumentVisibility(
  id: number,
  visibility: DocumentVisibility,
): Promise<PropertyDocument> {
  const { data, error } = await supabase
    .from("PropertyDocuments")
    .update({ visibility })
    .eq("id", id)
    .select("*")
    .single();
  if (error) throwSb(error);
  return mapPropertyDocument(data!);
}

type StorageObjectPresence = "present" | "absent" | "unknown";

function isStorageObjectNotFoundError(error: {
  message?: string;
  statusCode?: string | number;
  status?: number;
} | null): boolean {
  if (!error) return false;
  const msg = (error.message ?? "").toLowerCase();
  const code = String(error.statusCode ?? error.status ?? "").toLowerCase();
  // Live Storage often uses 404; the local emulator signs missing objects as 400 not_found.
  if (code === "404") return true;
  return /not[_ ]?found|object not found|does not exist/.test(msg);
}

/**
 * Probe whether a property-document storage object is still visible to the caller.
 * Ambiguous sign failures must not be treated as absent (avoids orphaning the file
 * by deleting metadata after a transient remove+sign outage).
 */
async function propertyDocumentStoragePresence(storagePath: string): Promise<StorageObjectPresence> {
  const { data, error } = await supabase.storage
    .from(DOC_BUCKET)
    .createSignedUrl(storagePath, DOC_SIGNED_URL_TTL_SEC);
  if (data?.signedUrl && error == null) return "present";
  if (isStorageObjectNotFoundError(error)) return "absent";
  return "unknown";
}

export async function deletePropertyDocument(id: number): Promise<void> {
  const { data: doc, error } = await supabase
    .from("PropertyDocuments")
    .select("storage_path")
    .eq("id", id)
    .maybeSingle();
  if (error) throwSb(error);
  if (!doc) throw new Error("Document not found.");

  // Bucket RLS SELECT joins PropertyDocuments by storage_path — remove the object
  // while the row still exists, then delete metadata (same storage-then-DB order
  // as deleteProperty, but required for SELECT RLS rather than CASCADE).
  const { data: removed, error: rmErr } = await supabase.storage
    .from(DOC_BUCKET)
    .remove([doc.storage_path]);
  const confirmedRemoved = rmErr == null && (removed?.length ?? 0) > 0;
  if (!confirmedRemoved) {
    // Retry-safe: a prior attempt may have removed storage then failed on DB delete.
    // Only continue when absence is clear. Present → RLS/permission no-op; unknown →
    // do not delete metadata (could orphan a still-existing object).
    const presence = await propertyDocumentStoragePresence(doc.storage_path);
    if (presence === "present") {
      throw new Error(rmErr?.message || "Failed to remove document from storage.");
    }
    if (presence === "unknown") {
      throw new Error(
        rmErr?.message ||
          "Could not confirm document was removed from storage; metadata left unchanged.",
      );
    }
  }

  const { data: deleted, error: delErr } = await supabase
    .from("PropertyDocuments")
    .delete()
    .eq("id", id)
    .select("id");
  if (delErr) {
    throw new Error(
      `${delErr.message} (storage object already removed; metadata row may remain)`,
    );
  }
  if (!deleted?.length) {
    throw new Error("Storage object removed but document metadata could not be deleted.");
  }
}

// ── Admin dashboard readers (read-only) ───────────────────────────
// Slim reads for lib/admin-dashboard.ts. Each one is a secondary source: the
// dashboard hook catches a failure and degrades just the card that needed it.

/** Charges for several periods in one read (dashboard calendar: last, this and next month). */
export async function listChargesForPeriods(periods: string[]): Promise<RentCharge[]> {
  if (periods.length === 0) return [];
  const charges = await selectAllPages<Tables<"RentCharges">>((from, to) =>
    supabase
      .from("RentCharges")
      .select("*")
      .in("period", periods)
      .order("due_date", { ascending: false })
      .order("id", { ascending: true })
      .range(from, to),
  );
  const leaseExtras = await loadChargeLeaseExtras([...new Set(charges.map((c) => c.lease_id))]);
  return charges.map((c) => mapCharge(c, leaseExtras.get(c.lease_id)));
}

/** Charges by id, enriched like listCharges (unit / property / tenant display fields). */
async function loadChargesByIds(chargeIds: number[]): Promise<Map<number, RentCharge>> {
  const out = new Map<number, RentCharge>();
  const ids = [...new Set(chargeIds)];
  if (ids.length === 0) return out;
  const rows: Tables<"RentCharges">[] = [];
  for (let i = 0; i < ids.length; i += IN_FILTER_CHUNK) {
    const { data, error } = await supabase
      .from("RentCharges")
      .select("*")
      .in("id", ids.slice(i, i + IN_FILTER_CHUNK));
    if (error) throwSb(error);
    rows.push(...(data ?? []));
  }
  const leaseExtras = await loadChargeLeaseExtras([...new Set(rows.map((c) => c.lease_id))]);
  for (const row of rows) out.set(row.id, mapCharge(row, leaseExtras.get(row.lease_id)));
  return out;
}

// ── Website listings ──────────────────────────────────────────────
//
// Publishing flow and rules: docs/ux-ui-plans/Website Listing Publishing.md and
// supabase/migrations/20261202210000_website_listing_publishing.sql. Every read
// and write below is admin only (private.is_admin()) in the database.

const LISTING_DRAFT_BUCKET = "listing-drafts";
const LISTING_PHOTO_BUCKET = "listing-photos";

/**
 * Listing status of every unit: live, blockers, latest draft and last event
 * (`list_unit_listing_status`). Replaces reading `currently_being_marketed`
 * directly, so the portal and the public feed apply the same rule.
 */
export async function listUnitListingStatus(): Promise<UnitListingStatus[]> {
  const { data, error } = await supabase.rpc("list_unit_listing_status");
  if (error) throwSb(error);
  return (data ?? []).map((r) => ({
    unit_id: Number(r.unit_id),
    source_id: r.source_id,
    marketed: Boolean(r.marketed),
    live: Boolean(r.live),
    blockers: r.blockers ?? [],
    draft_revision: r.draft_revision ?? null,
    draft_created_at: r.draft_created_at ?? null,
    draft_blockers: r.draft_blockers ?? [],
    published_revision: r.published_revision ?? null,
    last_event_type: (r.last_event_type as UnitListingStatus["last_event_type"]) ?? null,
    last_event_at: r.last_event_at ?? null,
    last_event_reason: r.last_event_reason ?? null,
    published_cover_path: r.published_cover_path ?? null,
    draft_cover_bucket: (r.draft_cover_bucket as ListingPhotoBucket | null) ?? null,
    draft_cover_path: r.draft_cover_path ?? null,
  }));
}

function toListingPropertyType(value: string | null | undefined): ListingPropertyType | null {
  return value && (LISTING_PROPERTY_TYPES as string[]).includes(value) ? (value as ListingPropertyType) : null;
}

function mapListingDraft(row: Tables<"UnitListingDrafts">): ListingDraft {
  const photos = Array.isArray(row.photos) ? (row.photos as unknown as ListingDraftPhoto[]) : [];
  return {
    unit_id: row.unit_id,
    revision: row.revision,
    created_at: row.created_at,
    created_by: row.created_by,
    headline: row.headline,
    description: row.description,
    market_rent: row.market_rent == null ? null : Number(row.market_rent),
    neighborhood: row.neighborhood,
    available_on: row.available_on,
    listing_property_type: toListingPropertyType(row.listing_property_type),
    inquiry_email: row.inquiry_email,
    inquiry_phone: row.inquiry_phone,
    photos: photos.map((p) => ({
      bucket: p.bucket,
      path: p.path,
      alt_text: p.alt_text ?? "",
      width: Number(p.width),
      height: Number(p.height),
      cover: Boolean(p.cover),
    })),
  };
}

/** What is public for a unit now: its listing columns and published photos. */
export async function getPublishedListing(unitId: number): Promise<PublishedListing> {
  const [{ data: unit, error }, { data: photos, error: photoError }] = await Promise.all([
    supabase
      .from("Units")
      .select(
        "id, property_id, source_id, currently_being_marketed, listing_headline, listing_description, neighborhood, available_on, inquiry_email, inquiry_phone, listing_property_type, market_rent",
      )
      .eq("id", unitId)
      .single(),
    supabase
      .from("UnitListingPhotos")
      .select("storage_path, alt_text, width, height, sort_order")
      .eq("unit_id", unitId)
      .order("sort_order", { ascending: true })
      .order("id", { ascending: true }),
  ]);
  if (error) throwSb(error);
  if (photoError) throwSb(photoError);
  return {
    unit_id: unit!.id,
    property_id: unit!.property_id,
    source_id: unit!.source_id,
    marketed: Boolean(unit!.currently_being_marketed),
    headline: unit!.listing_headline,
    description: unit!.listing_description,
    market_rent: unit!.market_rent == null ? null : Number(unit!.market_rent),
    neighborhood: unit!.neighborhood,
    available_on: unit!.available_on,
    listing_property_type: toListingPropertyType(unit!.listing_property_type),
    inquiry_email: unit!.inquiry_email,
    inquiry_phone: unit!.inquiry_phone,
    photos: (photos ?? []).map((p) => ({
      storage_path: p.storage_path,
      alt_text: p.alt_text,
      width: p.width,
      height: p.height,
      sort_order: p.sort_order,
    })),
  };
}

/** The latest saved draft for a unit, or null when none was ever saved. */
export async function getLatestListingDraft(unitId: number): Promise<ListingDraft | null> {
  const { data, error } = await supabase
    .from("UnitListingDrafts")
    .select("*")
    .eq("unit_id", unitId)
    .order("revision", { ascending: false })
    .limit(1);
  if (error) throwSb(error);
  const row = data?.[0];
  return row ? mapListingDraft(row) : null;
}

/**
 * Save a draft as the next revision after `baseRevision` (0 for the first).
 * Throws ListingConflictError when someone saved since `baseRevision`.
 */
export async function saveListingDraft(input: {
  unitId: number;
  baseRevision: number;
  fields: ListingFields;
  photos: ListingDraftPhoto[];
}): Promise<ListingDraft> {
  const fields = normalizeListingFields(input.fields);
  const { data, error } = await supabase
    .from("UnitListingDrafts")
    .insert({
      unit_id: input.unitId,
      revision: input.baseRevision + 1,
      ...fields,
      photos: withOneCover(input.photos).map((p) => ({
        bucket: p.bucket,
        path: p.path,
        alt_text: p.alt_text.trim(),
        width: Math.round(p.width),
        height: Math.round(p.height),
        cover: p.cover,
      })) as unknown as Json,
    })
    .select("*")
    .single();
  if (error) {
    if (isListingConflictMessage(error.message)) throw new ListingConflictError();
    throwSb(error);
  }
  return mapListingDraft(data!);
}

/** Blockers on one saved draft (empty: it can be published). */
export async function listingDraftBlockers(unitId: number, revision: number): Promise<string[]> {
  const { data, error } = await supabase.rpc("unit_listing_draft_blockers", {
    p_unit_id: unitId,
    p_draft_revision: revision,
  });
  if (error) throwSb(error);
  return data ?? [];
}

/**
 * Upload one photo to the private draft bucket as `<unitId>/<uuid>.<ext>`.
 * Uses XHR so the editor can show upload progress; `signal` cancels it.
 * Returns the storage path. Check the file with listingPhotoFileProblem first.
 */
export async function uploadListingDraftPhoto(
  unitId: number,
  file: File,
  opts: { onProgress?: (fraction: number) => void; signal?: AbortSignal } = {},
): Promise<string> {
  const problem = listingPhotoFileProblem(file);
  if (problem) throw new Error(problem);
  const path = `${unitId}/${crypto.randomUUID()}.${listingPhotoExtension(file.type)}`;
  const base = (import.meta.env.VITE_SUPABASE_URL as string | undefined)?.replace(/\/+$/, "");
  const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error("Not signed in.");

  if (!base || typeof XMLHttpRequest === "undefined") {
    // No XHR (tests outside a browser): a plain upload, without progress.
    const { error } = await supabase.storage
      .from(LISTING_DRAFT_BUCKET)
      .upload(path, file, { contentType: file.type, upsert: false, cacheControl: "3600" });
    if (error) throw new Error(error.message);
    opts.onProgress?.(1);
    return path;
  }

  const encoded = path.split("/").map(encodeURIComponent).join("/");
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("POST", `${base}/storage/v1/object/${LISTING_DRAFT_BUCKET}/${encoded}`);
    xhr.setRequestHeader("authorization", `Bearer ${session.access_token}`);
    if (anonKey) xhr.setRequestHeader("apikey", anonKey);
    xhr.setRequestHeader("content-type", file.type);
    xhr.setRequestHeader("cache-control", "max-age=3600");
    xhr.setRequestHeader("x-upsert", "false");
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) opts.onProgress?.(Math.min(1, e.loaded / e.total));
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        opts.onProgress?.(1);
        resolve();
        return;
      }
      let message = `Upload failed (${xhr.status}).`;
      try {
        const body = JSON.parse(xhr.responseText) as { message?: string };
        if (body.message) message = body.message;
      } catch {
        /* keep the status message */
      }
      reject(new Error(message));
    };
    xhr.onerror = () => reject(new Error("The upload was interrupted. Check your connection and try again."));
    xhr.onabort = () => reject(new DOMException("Upload cancelled.", "AbortError"));
    if (opts.signal) {
      if (opts.signal.aborted) {
        reject(new DOMException("Upload cancelled.", "AbortError"));
        return;
      }
      opts.signal.addEventListener("abort", () => xhr.abort(), { once: true });
    }
    xhr.send(file);
  });
  return path;
}

/** Delete draft uploads no saved revision uses (removed before saving). Best effort. */
export async function removeListingDraftFiles(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  await supabase.storage.from(LISTING_DRAFT_BUCKET).remove(paths);
}

/** Viewable URLs for draft photos: signed for the private bucket, public for published files. */
export async function listingPhotoUrls(
  photos: ReadonlyArray<Pick<ListingDraftPhoto, "bucket" | "path">>,
): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const drafts = photos.filter((p) => p.bucket === LISTING_DRAFT_BUCKET).map((p) => p.path);
  for (const p of photos) {
    if (p.bucket === LISTING_PHOTO_BUCKET) out.set(`${p.bucket}:${p.path}`, publicListingPhotoUrl(p.path));
  }
  if (drafts.length > 0) {
    const { data, error } = await supabase.storage.from(LISTING_DRAFT_BUCKET).createSignedUrls(drafts, 3600);
    if (error) throwSb(error);
    for (const row of data ?? []) {
      if (row.path && row.signedUrl) out.set(`${LISTING_DRAFT_BUCKET}:${row.path}`, row.signedUrl);
    }
  }
  return out;
}

/** Public URL of a published listing photo. */
export function publicListingPhotoUrl(path: string): string {
  return supabase.storage.from(LISTING_PHOTO_BUCKET).getPublicUrl(path).data.publicUrl;
}

/** Listing history for a unit, newest first. */
export async function listListingEvents(unitId: number): Promise<UnitListingEvent[]> {
  const { data, error } = await supabase
    .from("UnitListingEvents")
    .select("*")
    .eq("unit_id", unitId)
    .order("id", { ascending: false })
    .limit(50);
  if (error) throwSb(error);
  return (data ?? []).map((e) => ({
    id: e.id,
    created_at: e.created_at,
    unit_id: e.unit_id,
    event_type: e.event_type,
    draft_revision: e.draft_revision,
    actor_user_id: e.actor_user_id,
    reason: e.reason,
    old_rent: e.old_rent == null ? null : Number(e.old_rent),
    new_rent: e.new_rent == null ? null : Number(e.new_rent),
    snapshot: (e.snapshot ?? {}) as UnitListingEvent["snapshot"],
  }));
}

function isDuplicateObjectError(error: { message?: string; statusCode?: string | number; status?: number } | null): boolean {
  if (!error) return false;
  const code = String(error.statusCode ?? error.status ?? "");
  return code === "409" || /already exists|duplicate/i.test(error.message ?? "");
}

/**
 * Publish a saved draft (plan, "Publish order"):
 *  1. delete files under `<unitId>/` in listing-photos that nothing references
 *     (copies a closed tab left behind);
 *  2. copy the draft's new files to `<unitId>/v<revision>-<file>` in listing-photos;
 *  3. call publish_unit_listing; if it fails, delete the copies made in step 2.
 * Repeating the publish of the live revision makes no new copies or events.
 */
export async function publishListingDraft(draft: Pick<ListingDraft, "unit_id" | "revision" | "photos">): Promise<PublishResult> {
  const unitId = draft.unit_id;

  const { data: orphans, error: orphanError } = await supabase.rpc("list_orphan_listing_photos", { p_unit_id: unitId });
  if (orphanError) throwSb(orphanError);
  if (orphans && orphans.length > 0) {
    // Best effort: a leftover file is harmless, so it never blocks the publish.
    await supabase.storage.from(LISTING_PHOTO_BUCKET).remove(orphans);
  }

  const created: string[] = [];
  try {
    for (const photo of draft.photos) {
      if (photo.bucket !== LISTING_DRAFT_BUCKET) continue;
      const target = listingPhotoPublishPath(unitId, draft.revision, photo);
      const { error } = await supabase.storage
        .from(LISTING_DRAFT_BUCKET)
        .copy(photo.path, target, { destinationBucket: LISTING_PHOTO_BUCKET });
      if (error) {
        // The version path is unique to this draft revision, so a file already
        // there is this same photo (a repeat or retried publish).
        if (isDuplicateObjectError(error as never)) continue;
        throw new Error(`A photo could not be prepared for the website: ${error.message}`);
      }
      created.push(target);
    }

    const { data, error } = await supabase.rpc("publish_unit_listing", {
      p_unit_id: unitId,
      p_draft_revision: draft.revision,
    });
    if (error) {
      if (isListingConflictMessage(error.message)) throw new ListingConflictError();
      throwSb(error);
    }
    const result = (data ?? {}) as Record<string, unknown>;
    return {
      source_id: String(result.source_id ?? ""),
      event_id: Number(result.event_id),
      already_published: Boolean(result.already_published),
      old_rent: result.old_rent == null ? null : Number(result.old_rent),
      new_rent: result.new_rent == null ? null : Number(result.new_rent),
    };
  } catch (err) {
    if (created.length > 0) {
      await supabase.storage.from(LISTING_PHOTO_BUCKET).remove(created).catch(() => undefined);
    }
    throw err;
  }
}

/** Take a live listing off the website. `reason` is required. */
export async function takeDownListing(unitId: number, reason: string): Promise<void> {
  const { error } = await supabase.rpc("take_down_unit_listing", { p_unit_id: unitId, p_reason: reason });
  if (error) throwSb(error);
}

/** Restore a published version as a new draft revision; returns that revision. */
export async function restoreListingVersion(unitId: number, eventId: number): Promise<number> {
  const { data, error } = await supabase.rpc("restore_unit_listing_version", {
    p_unit_id: unitId,
    p_event_id: eventId,
  });
  if (error) throwSb(error);
  return Number(data);
}

/**
 * A payment a tenant says they sent by Zelle that the office has not confirmed
 * yet (`PaymentIntents.status = 'zelle_reported'`). Oldest report first.
 */
export interface PaymentAwaitingVerification {
  id: number;
  charge_id: number;
  tenant_id: number;
  amount: number;
  method: string;
  /** When the tenant reported the payment (the intent's last update). */
  reported_at: string;
  /** The rent charge it pays, with unit / property / tenant display fields; null when unreadable. */
  charge: RentCharge | null;
}

/**
 * How many reported payments one read returns. The list is oldest first, so a
 * longer queue is worked from the front: verifying payments brings newer ones
 * into view. Callers that show the list say so when it is this long.
 */
export const PAYMENTS_AWAITING_VERIFICATION_LIMIT = 100;

export async function listPaymentsAwaitingVerification(): Promise<PaymentAwaitingVerification[]> {
  const { data, error } = await supabase
    .from("PaymentIntents")
    .select("id, charge_id, tenant_id, amount, method, updated_at")
    .eq("status", "zelle_reported")
    .order("updated_at", { ascending: true })
    .limit(PAYMENTS_AWAITING_VERIFICATION_LIMIT);
  if (error) throwSb(error);
  const rows = data ?? [];
  const charges = await loadChargesByIds(rows.map((r) => r.charge_id));
  return rows.map((r) => ({
    id: r.id,
    charge_id: r.charge_id,
    tenant_id: r.tenant_id,
    amount: Number(r.amount),
    method: r.method,
    reported_at: r.updated_at,
    charge: charges.get(r.charge_id) ?? null,
  }));
}

/** One row of MaintenanceRequestStatusHistory, newest first across all requests. */
export interface RecentStatusEvent {
  id: number;
  maintenance_request_id: number;
  /** null = the request was created. */
  from_status: WorkOrderStatus | null;
  to_status: WorkOrderStatus;
  changed_by_user_id: string | null;
  changed_by_role: AppRole | null;
  note: string | null;
  created_at: string;
}

export async function listRecentMaintenanceStatusEvents(limit = 40): Promise<RecentStatusEvent[]> {
  const { data, error } = await supabase
    .from("MaintenanceRequestStatusHistory")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throwSb(error);
  return (data ?? []).map((row) => ({
    id: row.id,
    maintenance_request_id: row.maintenance_request_id,
    from_status: row.from_status == null ? null : workOrderStatusFromDb(row.from_status),
    to_status: workOrderStatusFromDb(row.to_status),
    changed_by_user_id: row.changed_by_user_id,
    changed_by_role: row.changed_by_role,
    note: row.note,
    created_at: row.created_at,
  }));
}

/** A request comment with its author's account id, newest first across all requests. */
export interface RecentMaintenanceComment extends MaintenanceComment {
  author_user_id: string | null;
}

export async function listRecentMaintenanceComments(limit = 40): Promise<RecentMaintenanceComment[]> {
  const { data, error } = await supabase
    .from("MaintenanceRequestComments")
    .select("*")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throwSb(error);
  return (data ?? []).map((row) => ({
    id: row.id,
    maintenance_request_id: row.maintenance_request_id,
    body: row.body,
    visibility: (row.visibility as CommentVisibility) || "tenant_visible",
    author_role: row.author_role,
    author_staff_id: row.author_staff_id,
    author_tenant_id: row.author_tenant_id,
    author_user_id: row.author_user_id,
    created_at: row.created_at,
  }));
}

/** A recorded payment with the charge it was applied to, newest first. */
export interface RecentPayment extends Payment {
  charge: RentCharge | null;
}

export async function listRecentPayments(limit = 20): Promise<RecentPayment[]> {
  const { data, error } = await supabase
    .from("Payments")
    .select("*")
    .order("paid_at", { ascending: false })
    .limit(limit);
  if (error) throwSb(error);
  const rows = data ?? [];
  const charges = await loadChargesByIds(rows.map((r) => r.charge_id));
  return rows.map((row) => ({ ...mapPayment(row), charge: charges.get(row.charge_id) ?? null }));
}

/** Who added a document and where it belongs, newest first (no storage access). */
export interface RecentDocumentUpload {
  id: number;
  created_at: string;
  title: string;
  file_name: string;
  property_id: number;
  unit_id: number | null;
  uploaded_by_user_id: string | null;
  uploaded_by_role: AppRole | null;
  uploaded_by_tenant_id: number | null;
}

export async function listRecentDocumentUploads(limit = 20): Promise<RecentDocumentUpload[]> {
  const { data, error } = await supabase
    .from("PropertyDocuments")
    .select(
      "id, created_at, title, file_name, property_id, unit_id, uploaded_by_user_id, uploaded_by_role, uploaded_by_tenant_id",
    )
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throwSb(error);
  return (data ?? []).map((row) => ({
    id: row.id,
    created_at: row.created_at,
    title: row.title,
    file_name: row.file_name,
    property_id: row.property_id,
    unit_id: row.unit_id,
    uploaded_by_user_id: row.uploaded_by_user_id,
    uploaded_by_role: row.uploaded_by_role,
    uploaded_by_tenant_id: row.uploaded_by_tenant_id,
  }));
}

/**
 * One direct thread between a portal user and the office (OfficeMessages),
 * summarised by its latest message. `unread` is true when any message from
 * someone other than the signed-in user is newer than that viewer's
 * OfficeThreadReads row for the thread.
 */
export interface OfficeThreadSummary {
  thread_user_id: string;
  last_message_at: string;
  last_message_body: string;
  last_author_role: AppRole;
  last_author_user_id: string | null;
  unread: boolean;
}

export interface OfficeMessage {
  id: number;
  created_at: string;
  thread_user_id: string;
  author_user_id: string | null;
  author_role: AppRole;
  body: string;
  /** The maintenance request this message is about ("Regarding #MR-…"), if any. */
  request_id?: number | null;
}

const OFFICE_THREAD_SCAN_LIMIT = 300;
/** Cap per-conversation history so opening a thread cannot pull unbounded rows. */
export const OFFICE_MESSAGE_PAGE_LIMIT = 200;

/**
 * Latest office threads, newest first. Reads the most recent `messageLimit`
 * messages, so a thread whose last message is older than that window is not
 * listed (and not counted as unread). Empty threads (no messages yet) are not
 * returned — callers that need a blank own-thread inject one locally.
 */
export async function listOfficeThreads(messageLimit = OFFICE_THREAD_SCAN_LIMIT): Promise<OfficeThreadSummary[]> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const myId = user?.id ?? null;

  const [messages, reads] = await Promise.all([
    supabase
      .from("OfficeMessages")
      .select("id, created_at, thread_user_id, author_user_id, author_role, body")
      .order("created_at", { ascending: false })
      .limit(messageLimit),
    // RLS returns only the caller's own read rows.
    supabase.from("OfficeThreadReads").select("thread_user_id, last_read_at"),
  ]);
  if (messages.error) throwSb(messages.error);
  if (reads.error) throwSb(reads.error);

  return summarizeOfficeThreads(messages.data ?? [], reads.data ?? [], myId);
}

/**
 * Unread office-thread count without loading message bodies — for nav badges.
 * Scans the same recent window as `listOfficeThreads` (id + authorship only).
 */
export async function countUnreadOfficeThreads(
  messageLimit = OFFICE_THREAD_SCAN_LIMIT,
): Promise<number> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  const myId = user?.id ?? null;

  const [messages, reads] = await Promise.all([
    supabase
      .from("OfficeMessages")
      .select("created_at, thread_user_id, author_user_id, author_role")
      .order("created_at", { ascending: false })
      .limit(messageLimit),
    supabase.from("OfficeThreadReads").select("thread_user_id, last_read_at"),
  ]);
  if (messages.error) throwSb(messages.error);
  if (reads.error) throwSb(reads.error);

  const summaries = summarizeOfficeThreads(
    (messages.data ?? []).map((m) => ({ ...m, body: "", id: 0 })),
    reads.data ?? [],
    myId,
  );
  return summaries.filter((t) => t.unread).length;
}

function summarizeOfficeThreads(
  messages: Array<{
    created_at: string;
    thread_user_id: string;
    author_user_id: string | null;
    author_role: AppRole;
    body: string;
  }>,
  reads: Array<{ thread_user_id: string; last_read_at: string }>,
  myId: string | null,
): OfficeThreadSummary[] {
  const lastRead = new Map(reads.map((r) => [r.thread_user_id, Date.parse(r.last_read_at)]));
  const threads = new Map<string, OfficeThreadSummary>();
  for (const m of messages) {
    let thread = threads.get(m.thread_user_id);
    if (!thread) {
      // Rows arrive newest first, so the first row seen is the thread's latest message.
      thread = {
        thread_user_id: m.thread_user_id,
        last_message_at: m.created_at,
        last_message_body: m.body,
        last_author_role: m.author_role,
        last_author_user_id: m.author_user_id,
        unread: false,
      };
      threads.set(m.thread_user_id, thread);
    }
    const fromOther = myId != null && m.author_user_id != null && m.author_user_id !== myId;
    if (fromOther) {
      const readAt = lastRead.get(m.thread_user_id);
      if (readAt == null || Date.parse(m.created_at) > readAt) thread.unread = true;
    }
  }
  return [...threads.values()];
}

/**
 * Messages in one office thread, oldest first.
 * Returns at most `OFFICE_MESSAGE_PAGE_LIMIT` most recent rows (then reversed).
 */
export async function listOfficeMessages(
  threadUserId: string,
  limit = OFFICE_MESSAGE_PAGE_LIMIT,
): Promise<OfficeMessage[]> {
  const { data, error } = await supabase
    .from("OfficeMessages")
    .select("id, created_at, thread_user_id, author_user_id, author_role, body, request_id")
    .eq("thread_user_id", threadUserId)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throwSb(error);
  const rows = (data ?? []).slice().reverse();
  return rows.map((row) => ({
    id: row.id,
    created_at: row.created_at,
    thread_user_id: row.thread_user_id,
    author_user_id: row.author_user_id,
    author_role: row.author_role,
    body: row.body,
    request_id: row.request_id ?? null,
  }));
}

/**
 * Send a direct office message. Non-admins may only write to their own thread
 * (`thread_user_id` must be their user id). Admins may write to any office
 * thread user (RLS enforces `is_office_thread_user`). `requestId` links the
 * message to a request the sender can see ("Regarding #MR-…"); RLS checks it.
 */
export async function sendOfficeMessage(
  threadUserId: string,
  body: string,
  opts?: { requestId?: number | null },
): Promise<OfficeMessage> {
  const trimmed = body.trim();
  if (!trimmed) throw new Error("Message cannot be empty.");
  if (trimmed.length > 5000) throw new Error("Message is too long (max 5000 characters).");

  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");

  const { data: roleRow, error: roleErr } = await supabase
    .from("user_roles")
    .select("role")
    .eq("user_id", user.id)
    .maybeSingle();
  if (roleErr) throwSb(roleErr);
  if (!roleRow?.role) throw new Error("No portal role for this account.");

  const { data, error } = await supabase
    .from("OfficeMessages")
    .insert({
      thread_user_id: threadUserId,
      author_user_id: user.id,
      author_role: roleRow.role,
      body: trimmed,
      request_id: opts?.requestId ?? null,
    })
    .select("id, created_at, thread_user_id, author_user_id, author_role, body, request_id")
    .single();
  if (error) throwSb(error);
  return {
    id: data!.id,
    created_at: data!.created_at,
    thread_user_id: data!.thread_user_id,
    author_user_id: data!.author_user_id,
    author_role: data!.author_role,
    body: data!.body,
    request_id: data!.request_id ?? null,
  };
}

/**
 * Request numbers ("MR-001000") for the given ids, for the "Regarding" line on
 * office messages. Only requests the caller can see come back (RLS).
 */
export async function listRequestNumbers(ids: number[]): Promise<Map<number, string>> {
  const unique = [...new Set(ids.filter((id) => Number.isFinite(id)))];
  const numbers = new Map<number, string>();
  if (unique.length === 0) return numbers;
  const { data, error } = await supabase
    .from("MaintenanceRequests")
    .select("id, request_number")
    .in("id", unique);
  if (error) throwSb(error);
  for (const row of data ?? []) {
    if (row.request_number) numbers.set(Number(row.id), row.request_number);
  }
  return numbers;
}

/** Upsert the caller's last-read marker for an office thread. */
export async function markOfficeThreadRead(threadUserId: string): Promise<void> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error("Not signed in.");

  const { error } = await supabase.from("OfficeThreadReads").upsert(
    {
      user_id: user.id,
      thread_user_id: threadUserId,
      last_read_at: new Date().toISOString(),
    },
    { onConflict: "user_id,thread_user_id" },
  );
  if (error) throwSb(error);
}
