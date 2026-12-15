import { describe, expect, it } from "vitest";
import {
  parseSearchParam,
  propertyMatchesSearch,
  tenantNamesByProperty,
  withSearchParam,
} from "./property-search";

const maple = { name: "Maple Court", address: "12 Elm St", city: "Baltimore", state: "MD", zip: "21201" };

describe("properties search", () => {
  it("matches the address, the landlord and a tenant, ignoring case", () => {
    expect(propertyMatchesSearch(maple, "Lena Owner", ["Tina Renter"], "elm st")).toBe(true);
    expect(propertyMatchesSearch(maple, "Lena Owner", ["Tina Renter"], "LENA")).toBe(true);
    expect(propertyMatchesSearch(maple, "Lena Owner", ["Tina Renter"], "tina")).toBe(true);
    expect(propertyMatchesSearch(maple, "Lena Owner", ["Tina Renter"], "21201")).toBe(true);
    expect(propertyMatchesSearch(maple, "Lena Owner", ["Tina Renter"], "oscar")).toBe(false);
  });

  it("needs every word to match somewhere, and a blank search matches everything", () => {
    expect(propertyMatchesSearch(maple, "Lena Owner", ["Tina Renter"], "lena elm")).toBe(true);
    expect(propertyMatchesSearch(maple, "Lena Owner", ["Tina Renter"], "lena birch")).toBe(false);
    expect(propertyMatchesSearch(maple, "Lena Owner", [], "   ")).toBe(true);
  });

  it("collects each property's current tenants once", () => {
    const byProperty = tenantNamesByProperty([
      { property_id: 1, active_tenant_name: "Tina Renter" },
      { property_id: 1, active_tenant_name: " Tom Lease " },
      { property_id: 1, active_tenant_name: "Tina Renter" },
      { property_id: 2, active_tenant_name: null },
    ]);
    expect(byProperty.get(1)).toEqual(["Tina Renter", "Tom Lease"]);
    expect(byProperty.has(2)).toBe(false);
  });

  it("keeps the search in ?q= next to other params", () => {
    expect(withSearchParam("?owner=3", "elm st")).toBe("?owner=3&q=elm+st");
    expect(parseSearchParam("?owner=3&q=elm+st")).toBe("elm st");
    expect(withSearchParam("?owner=3&q=elm", "  ")).toBe("?owner=3");
    expect(withSearchParam("?q=elm", "")).toBe("");
  });
});
