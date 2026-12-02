import { expect, test } from "vitest";
import { AuthApi } from "../emulator/auth";
import { EmulatorDb } from "../emulator/db";
import { seedWorld } from "../emulator/seed";

const MIGRATION = "20261202200000";

/** Give a unit everything the old listing trigger wanted, then mark it marketed. */
async function market(db: EmulatorDb, unitId: number): Promise<void> {
  await db.admin(
    `update public."Units"
        set listing_headline = 'Sunny two bedroom', listing_description = 'Close to the park.'
      where id = $1`,
    [unitId],
  );
  await db.admin(
    `insert into public."UnitListingPhotos" (unit_id, storage_path, alt_text, width, height)
     values ($1::bigint, $1::text || '/front.jpg', 'Front of the home', 1200, 800)`,
    [unitId],
  );
  await db.admin(`update public."Units" set currently_being_marketed = true where id = $1`, [unitId]);
}

test("[MIG] occupied homes marketed before the release are taken down and leave the feed", async () => {
  const db = await EmulatorDb.createUpTo({ before: MIGRATION });
  try {
    const { units } = await seedWorld(db, new AuthApi(db, () => "http://127.0.0.1"));
    // Seeded units are Occupied. Unit B is made vacant: it stays live.
    await db.admin(`update public."Units" set status = 'Vacant' where id = $1`, [units.b.id]);
    await market(db, units.a.id);
    await market(db, units.b.id);

    const feedBefore = await db.admin<{ unit_label: string }>(
      `select unit_label from public.website_listings order by unit_label`,
    );
    // The old view did not look at occupancy.
    expect(feedBefore.map((r) => r.unit_label)).toEqual(["1A", "2B"]);

    await db.applyThrough(MIGRATION);

    const marketed = await db.admin<{ id: number; currently_being_marketed: boolean }>(
      `select id, currently_being_marketed from public."Units" where id = any($1::bigint[]) order by id`,
      [`{${units.a.id},${units.b.id}}`],
    );
    expect(marketed).toEqual([
      { id: units.a.id, currently_being_marketed: false },
      { id: units.b.id, currently_being_marketed: true },
    ]);

    const events = await db.admin<{ unit_id: number; event_type: string; reason: string; photos: unknown }>(
      `select unit_id, event_type, reason, snapshot -> 'photos' as photos from public."UnitListingEvents"`,
    );
    expect(events).toEqual([
      {
        unit_id: units.a.id,
        event_type: "taken_down",
        reason: "Occupied at migration",
        photos: [
          { storage_path: `${units.a.id}/front.jpg`, alt_text: "Front of the home", width: 1200, height: 800, sort_order: 0 },
        ],
      },
    ]);

    const feedAfter = await db.admin<{ unit_label: string }>(`select unit_label from public.website_listings`);
    expect(feedAfter.map((r) => r.unit_label)).toEqual(["2B"]);
  } finally {
    await db.close();
  }
});
