import type { Property, Unit } from "@/types";
import { isStructuralBlocker, type UnitListingStatus } from "@/lib/listing-publishing";

/**
 * Which homes are on the public website, which vacant ones are waiting to be
 * listed, and which were taken down.
 *
 * Shared by the Dashboard ("Homes live online", the vacancy attention items)
 * and the Website listings page, so both always tell the same story. Every
 * answer comes from `list_unit_listing_status()`, which applies the database's
 * one eligibility rule (`private.unit_listing_blockers`):
 *
 * - Live: marketed and no blockers — the home is in the public feed.
 * - Vacant to list: saved occupancy is Vacant (`Units.status`), not marketed,
 *   and nothing about the home itself blocks it (occupied, unmanaged, rehab,
 *   commercial). A lease on file does not matter: the saved occupancy decides.
 *   Missing listing details are shown on the row, not hidden.
 */

export type ListingStatusByUnit = Map<number, UnitListingStatus>;

export function statusByUnit(rows: readonly UnitListingStatus[]): ListingStatusByUnit {
  return new Map(rows.map((r) => [r.unit_id, r]));
}

/** True when nothing about the home itself stops it being listed. */
export function canBeListed(status: UnitListingStatus): boolean {
  return !status.blockers.some(isStructuralBlocker);
}

/**
 * Vacant units waiting to be published. With `statuses` null (listing status
 * unknown) every vacant unit is returned. Ready homes first, then property
 * name, then unit label.
 */
export function vacantUnlistedUnits(input: {
  units: Unit[];
  statuses: ListingStatusByUnit | null;
  propertyById: Map<number, Property>;
}): Unit[] {
  const { units, statuses, propertyById } = input;
  return units
    .filter((u) => {
      if (u.status !== "vacant") return false;
      if (!statuses) return true;
      const status = statuses.get(u.id);
      return status != null && !status.marketed && canBeListed(status);
    })
    .sort((a, b) => {
      // Ready homes first: they are the ones that could be earning rent today.
      const ready = Number(b.readiness_status === "ready") - Number(a.readiness_status === "ready");
      if (ready !== 0) return ready;
      return byPlace(a, b, propertyById);
    });
}

/** Units in the public feed (marketed, no blockers), by property name then unit label. */
export function liveUnits(input: {
  units: Unit[];
  statuses: ListingStatusByUnit;
  propertyById: Map<number, Property>;
}): Unit[] {
  return input.units
    .filter((u) => input.statuses.get(u.id)?.live === true)
    .sort((a, b) => byPlace(a, b, input.propertyById));
}

/**
 * Units marked for the website: the live ones plus any whose listing is
 * marketed but kept out of the feed by a blocker (for the Live view, which
 * shows why). By property name then unit label.
 */
export function marketedUnits(input: {
  units: Unit[];
  statuses: ListingStatusByUnit;
  propertyById: Map<number, Property>;
}): Unit[] {
  return input.units
    .filter((u) => input.statuses.get(u.id)?.marketed === true)
    .sort((a, b) => byPlace(a, b, input.propertyById));
}

/** Previously published units now off the site, most recently taken down first. */
export function takenDownUnits(input: {
  units: Unit[];
  statuses: ListingStatusByUnit;
  propertyById: Map<number, Property>;
}): Unit[] {
  const at = (u: Unit) => input.statuses.get(u.id)?.last_event_at ?? "";
  return input.units
    .filter((u) => {
      const s = input.statuses.get(u.id);
      return s != null && !s.marketed && s.last_event_type === "taken_down";
    })
    .sort((a, b) => at(b).localeCompare(at(a)) || byPlace(a, b, input.propertyById));
}

function byPlace(a: Unit, b: Unit, propertyById: Map<number, Property>): number {
  const pa = propertyById.get(a.property_id)?.name ?? a.property_name ?? "";
  const pb = propertyById.get(b.property_id)?.name ?? b.property_name ?? "";
  return pa.localeCompare(pb) || a.name.localeCompare(b.name, undefined, { numeric: true }) || a.id - b.id;
}
