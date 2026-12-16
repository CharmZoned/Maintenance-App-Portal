import type { Lease, LeaseStatus } from "@/types";

/**
 * Leases page wording and filtering (client review, Dec 2026). Pure, so the
 * column text and the Previous Tenants filter are unit-tested without rendering.
 */

/** The page's tabs. "previous" = leases whose tenants have moved out (ended or cancelled). */
export type LeaseFilter = "active" | "upcoming" | "previous" | "all";

export const LEASE_FILTERS: { value: LeaseFilter; label: string }[] = [
  { value: "active", label: "Active Leases" },
  { value: "upcoming", label: "Upcoming" },
  { value: "previous", label: "Previous Tenants" },
  { value: "all", label: "All" },
];

const PREVIOUS: ReadonlySet<LeaseStatus> = new Set<LeaseStatus>(["ended", "cancelled"]);

export function matchesLeaseFilter(lease: Pick<Lease, "status">, filter: LeaseFilter): boolean {
  if (filter === "all") return true;
  if (filter === "previous") return PREVIOUS.has(lease.status);
  return lease.status === filter;
}

/**
 * "Property Address" column: the street address on the first line, the unit
 * on the second. Falls back to the property name when no address is stored.
 */
export function leaseAddressLines(
  lease: Pick<Lease, "property_address" | "property_name" | "unit_name">,
): { street: string; unit: string } {
  const street = lease.property_address?.trim() || lease.property_name?.trim() || "Address not set";
  const unit = lease.unit_name?.trim() ? `Unit ${lease.unit_name.trim()}` : "";
  return { street, unit };
}

/** One entry per tenant on the lease, primary first; falls back to the primary tenant alone. */
export function leaseTenantList(
  lease: Pick<Lease, "tenants" | "primary_tenant_id" | "tenant_first_name" | "tenant_last_name">,
): { id: number; name: string }[] {
  const source =
    lease.tenants && lease.tenants.length > 0
      ? lease.tenants
      : lease.primary_tenant_id != null
        ? [{ id: lease.primary_tenant_id, first_name: lease.tenant_first_name ?? null, last_name: lease.tenant_last_name ?? null }]
        : [];
  const seen = new Set<number>();
  const out: { id: number; name: string }[] = [];
  for (const tenant of source) {
    if (seen.has(tenant.id)) continue;
    seen.add(tenant.id);
    const name = [tenant.first_name, tenant.last_name].map((part) => part?.trim()).filter(Boolean).join(" ");
    out.push({ id: tenant.id, name: name || "Unnamed tenant" });
  }
  return out;
}

/** Search across every tenant's name, the address, the unit, the property and the landlord. */
export function leaseMatchesSearch(lease: Lease, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  const haystack = [
    ...leaseTenantList(lease).map((tenant) => tenant.name),
    lease.property_address,
    lease.property_city,
    lease.property_name,
    lease.unit_name,
    lease.landlord_name,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(needle);
}

/**
 * True when the page asked for every tenant and landlord name and some lookup
 * failed (listLeases leaves the field undefined then). The table falls back
 * to the primary tenant, so the page must say the list may be incomplete.
 */
export function leasePeopleIncomplete(leases: readonly Pick<Lease, "tenants" | "landlord_id" | "landlord_name">[]): boolean {
  return leases.some((l) => l.tenants === undefined || (l.landlord_id != null && l.landlord_name === undefined));
}
