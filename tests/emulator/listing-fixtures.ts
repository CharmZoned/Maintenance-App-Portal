/**
 * Synthetic homes for trying website listing publishing end to end
 * (docs/ux-ui-plans/Website Listing Publishing.md, "Staging and acceptance").
 *
 * The demo world flags every unit `is_test_data`, and test data is never
 * listed. These rows leave `is_test_data` at its default `false`, so the feed is
 * exercised with the same filters production uses. They are clearly labeled
 * instead: the property name says "synthetic", the street is fictional, and
 * each unit label names what it is for.
 *
 *   - Ready vacancy: vacant, ready, can be published once details and a photo are added.
 *   - Turnover vacancy: vacant, turnover needed, needs an availability date.
 *   - Occupied control: occupied, never offered for listing.
 *
 * Nothing is published: an admin does that through the portal. Used by the
 * staging reset (scripts/staging/seed.ts) and `pnpm dev:local`; one statement
 * per call, as the rest of the seed.
 */
import type { SeedDb, World } from "./seed";

export const LISTING_FIXTURE_PROPERTY = "Listing test homes (synthetic)";

export interface ListingFixtures {
  property: { id: number };
  readyVacancy: { id: number };
  turnoverVacancy: { id: number };
  occupiedControl: { id: number };
}

export async function seedListingFixtures(db: SeedDb, world: World): Promise<ListingFixtures> {
  const [property] = await db.admin<{ id: string | number }>(
    `insert into public."Properties" (property_name, street_address, city, state, zip, property_type, landlord_id)
     values ($1, '100 Example Way', 'Baltimore', 'MD', '21201', 'Multi-family', $2) returning id`,
    [LISTING_FIXTURE_PROPERTY, world.landlord.id],
  );
  const propertyId = Number(property.id);
  const unit = async (label: string, status: string, readiness: string, rent: number) => {
    const [row] = await db.admin<{ id: string | number }>(
      `insert into public."Units" (property_id, unit_label, bedrooms, bathrooms, sqft, status, readiness_status, market_rent)
       values ($1, $2, 2, 1, 850, $3, $4, $5) returning id`,
      [propertyId, label, status, readiness, rent],
    );
    return { id: Number(row.id) };
  };
  return {
    property: { id: propertyId },
    readyVacancy: await unit("Ready vacancy", "Vacant", "Ready", 1395),
    turnoverVacancy: await unit("Turnover vacancy", "Vacant", "Turnover Needed", 1425),
    occupiedControl: await unit("Occupied control", "Occupied", "Ready", 1450),
  };
}
