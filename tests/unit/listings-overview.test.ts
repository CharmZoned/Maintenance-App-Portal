import { describe, expect, test } from "vitest";
import {
  canBeListed,
  liveUnits,
  marketedUnits,
  statusByUnit,
  takenDownUnits,
  vacantUnlistedUnits,
} from "@/lib/listings-overview";
import type { UnitListingStatus } from "@/lib/listing-publishing";
import type { Property, Unit } from "@/types";

function unit(id: number, propertyId: number, name: string, partial: Partial<Unit> = {}): Unit {
  return {
    id,
    property_id: propertyId,
    name,
    bedrooms: 2,
    bathrooms: 1,
    sqft: null,
    market_rent: 1400,
    status: "occupied",
    readiness_status: "ready",
    notes: null,
    created_at: "2026-01-01T00:00:00Z",
    ...partial,
  };
}

function property(id: number, name: string): Property {
  return { id, name } as Property;
}

export function listingStatus(unit_id: number, partial: Partial<UnitListingStatus> = {}): UnitListingStatus {
  return {
    unit_id,
    source_id: `U-${unit_id}`,
    marketed: false,
    live: false,
    blockers: ["Add a headline"],
    draft_revision: null,
    draft_created_at: null,
    draft_blockers: ["Add a headline"],
    published_revision: null,
    last_event_type: null,
    last_event_at: null,
    last_event_reason: null,
    published_cover_path: null,
    draft_cover_bucket: null,
    draft_cover_path: null,
    ...partial,
  };
}

const propertyById = new Map([
  [1, property(1, "Maple Court")],
  [2, property(2, "Birch House")],
]);

const units = [
  unit(11, 1, "2B", { status: "vacant", readiness_status: "turnover_needed" }),
  unit(12, 1, "1A", { status: "vacant" }),
  unit(13, 1, "10C", { status: "vacant" }),
  unit(14, 1, "4D", { status: "vacant", readiness_status: "rehab_needed" }),
  unit(21, 2, "1", { status: "vacant" }),
  unit(22, 2, "2", { status: "vacant" }),
  unit(23, 2, "3"),
];

const statuses = statusByUnit([
  listingStatus(11),
  listingStatus(12),
  // A vacant home with a lease on file is still listable: occupancy decides, not leases.
  listingStatus(13, { draft_revision: 2, draft_blockers: [] }),
  listingStatus(14, { blockers: ["Homes in rehab cannot be listed", "Add a headline"] }),
  listingStatus(21),
  listingStatus(22, { marketed: true, live: true, blockers: [], published_revision: 1, last_event_type: "published" }),
  listingStatus(23, {
    blockers: ["Mark the home vacant to list it"],
    last_event_type: "taken_down",
    last_event_at: "2026-11-30T10:00:00Z",
    last_event_reason: "Marked occupied",
  }),
]);

describe("vacantUnlistedUnits", () => {
  test("ready homes first, then by property and unit label; marketed and ineligible homes are left out", () => {
    const result = vacantUnlistedUnits({ units, statuses, propertyById });
    expect(result.map((u) => u.id)).toEqual([21, 12, 13, 11]);
  });

  test("with unknown listing status every vacant home counts", () => {
    const result = vacantUnlistedUnits({ units, statuses: null, propertyById });
    expect(result.map((u) => u.id)).toEqual([21, 22, 12, 13, 11, 14]);
  });

  test("a unit the status read did not return is not offered", () => {
    const partial = statusByUnit([listingStatus(12)]);
    expect(vacantUnlistedUnits({ units, statuses: partial, propertyById }).map((u) => u.id)).toEqual([12]);
  });
});

describe("liveUnits and marketedUnits", () => {
  const withHidden = statusByUnit([
    ...statuses.values(),
    listingStatus(12, { marketed: true, live: false, blockers: ["Add an availability date for a home in turnover"] }),
  ]);

  test("live means in the public feed: marketed with no blockers", () => {
    expect(liveUnits({ units, statuses: withHidden, propertyById }).map((u) => u.id)).toEqual([22]);
  });

  test("the Live view also lists marketed homes a blocker keeps off the site", () => {
    expect(marketedUnits({ units, statuses: withHidden, propertyById }).map((u) => u.id)).toEqual([22, 12]);
  });
});

describe("takenDownUnits", () => {
  test("lists homes whose last event took them down and that are not marketed", () => {
    expect(takenDownUnits({ units, statuses, propertyById }).map((u) => u.id)).toEqual([23]);
  });
});

describe("canBeListed", () => {
  test("missing details do not stop a home being listed; occupancy, rehab and commercial do", () => {
    expect(canBeListed(listingStatus(1, { blockers: ["Add a headline", "Add at least one photo"] }))).toBe(true);
    expect(canBeListed(listingStatus(1, { blockers: ["Mark the home vacant to list it"] }))).toBe(false);
    expect(canBeListed(listingStatus(1, { blockers: ["Homes in rehab cannot be listed"] }))).toBe(false);
    expect(canBeListed(listingStatus(1, { blockers: ["Commercial properties cannot be listed"] }))).toBe(false);
  });
});
