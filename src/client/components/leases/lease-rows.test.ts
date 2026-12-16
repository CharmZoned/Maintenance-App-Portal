import { describe, expect, it } from "vitest";
import type { Lease } from "@/types";
import {
  leaseAddressLines,
  leaseMatchesSearch,
  leasePeopleIncomplete,
  leaseTenantList,
  matchesLeaseFilter,
} from "./lease-rows";

function lease(partial: Partial<Lease>): Lease {
  return {
    id: 1,
    unit_id: 10,
    primary_tenant_id: 5,
    start_date: "2026-01-01",
    end_date: "2026-12-31",
    monthly_rent: 1200,
    deposit: 1200,
    rent_due_day: 1,
    late_fee: 50,
    status: "active",
    notes: null,
    created_at: "2026-01-01T00:00:00Z",
    ...partial,
  };
}

describe("leases page rows", () => {
  it("Previous Tenants holds ended and cancelled leases only", () => {
    expect(matchesLeaseFilter(lease({ status: "ended" }), "previous")).toBe(true);
    expect(matchesLeaseFilter(lease({ status: "cancelled" }), "previous")).toBe(true);
    expect(matchesLeaseFilter(lease({ status: "active" }), "previous")).toBe(false);
    expect(matchesLeaseFilter(lease({ status: "upcoming" }), "previous")).toBe(false);
    expect(matchesLeaseFilter(lease({ status: "active" }), "active")).toBe(true);
    expect(matchesLeaseFilter(lease({ status: "ended" }), "all")).toBe(true);
  });

  it("Property Address shows the street, then the unit; falls back to the property name", () => {
    expect(leaseAddressLines(lease({ property_address: "12 Elm St", property_name: "Maple Court", unit_name: "2B" }))).toEqual({
      street: "12 Elm St",
      unit: "Unit 2B",
    });
    expect(leaseAddressLines(lease({ property_address: " ", property_name: "Maple Court", unit_name: null }))).toEqual({
      street: "Maple Court",
      unit: "",
    });
    expect(leaseAddressLines(lease({})).street).toBe("Address not set");
  });

  it("lists every tenant on the lease, primary first, without repeats", () => {
    const l = lease({
      tenants: [
        { id: 5, first_name: "Tina", last_name: "Renter" },
        { id: 7, first_name: "Omar", last_name: "Cotenant" },
        { id: 5, first_name: "Tina", last_name: "Renter" },
      ],
    });
    expect(leaseTenantList(l)).toEqual([
      { id: 5, name: "Tina Renter" },
      { id: 7, name: "Omar Cotenant" },
    ]);
  });

  it("falls back to the primary tenant when co-tenants were not loaded", () => {
    expect(leaseTenantList(lease({ tenant_first_name: "Tina", tenant_last_name: "Renter" }))).toEqual([
      { id: 5, name: "Tina Renter" },
    ]);
    expect(leaseTenantList(lease({ primary_tenant_id: null }))).toEqual([]);
  });

  it("search finds co-tenants, the address and the landlord", () => {
    const l = lease({
      tenants: [
        { id: 5, first_name: "Tina", last_name: "Renter" },
        { id: 7, first_name: "Omar", last_name: "Cotenant" },
      ],
      property_address: "12 Elm St",
      landlord_name: "Lena Owner",
    });
    expect(leaseMatchesSearch(l, "omar")).toBe(true);
    expect(leaseMatchesSearch(l, "elm st")).toBe(true);
    expect(leaseMatchesSearch(l, "lena")).toBe(true);
    expect(leaseMatchesSearch(l, "  ")).toBe(true);
    expect(leaseMatchesSearch(l, "nobody")).toBe(false);
  });

  it("flags a page whose co-tenant or landlord lookup failed", () => {
    const loaded = lease({ tenants: [{ id: 5, first_name: "Tina", last_name: "Renter" }], landlord_id: 3, landlord_name: "Lena Owner" });
    expect(leasePeopleIncomplete([loaded])).toBe(false);
    // A landlord with no name is "Not set", not a failure.
    expect(leasePeopleIncomplete([{ ...loaded, landlord_name: null }])).toBe(false);
    expect(leasePeopleIncomplete([{ ...loaded, tenants: undefined }])).toBe(true);
    expect(leasePeopleIncomplete([{ ...loaded, landlord_name: undefined }])).toBe(true);
    expect(leasePeopleIncomplete([])).toBe(false);
  });
});
