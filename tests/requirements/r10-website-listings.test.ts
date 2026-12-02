/**
 * [R10] Website listings: drafts, publish, take-down and the public feed
 * (docs/ux-ui-plans/Website Listing Publishing.md,
 * supabase/migrations/20261202200000_website_listing_publishing.sql).
 *
 * The admin acts through the app's own data layer (src/client/lib/data.ts), as
 * the editor does; the feed is read with the service key, as the marketing
 * site does.
 */
import { beforeEach, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import { seedListingFixtures } from "../emulator/listing-fixtures";
import { ListingConflictError, type ListingDraftPhoto, type ListingFields } from "@/lib/listing-publishing";
import {
  clientFor,
  expectDenied,
  pngFile,
  resetWorld,
  serviceClient,
  signInApp,
  sql,
  type World,
} from "../support/harness";

const FIELDS: ListingFields = {
  headline: "Sunny two bedroom by the park",
  description: "Hardwood floors, big windows and a short walk to the park.",
  market_rent: 1550,
  neighborhood: "Mount Vernon",
  available_on: null,
  listing_property_type: null,
  inquiry_email: "leasing@example.com",
  inquiry_phone: "(410) 555-0100",
};

let world: World;
let unitId: number;

async function feed(): Promise<Array<{ source_id: string; listing_headline: string; market_rent: number; photos: Array<{ storage_path: string }> }>> {
  const { data: rows, error } = await serviceClient().from("website_listings").select("*");
  if (error) throw new Error(error.message);
  return (rows ?? []).map((r) => ({ ...r, market_rent: Number(r.market_rent) })) as never;
}

async function draftWithPhoto(fields: ListingFields = FIELDS, baseRevision = 0) {
  const path = await data.uploadListingDraftPhoto(unitId, pngFile("front.png"));
  const photo: ListingDraftPhoto = { bucket: "listing-drafts", path, alt_text: "Front of the home", width: 1, height: 1, cover: true };
  return data.saveListingDraft({ unitId, baseRevision, fields, photos: [photo] });
}

beforeEach(async () => {
  world = await resetWorld();
  unitId = world.units.b.id;
  // Seeded units are Occupied; this one is now empty and ready to let.
  await sql(`update public."Units" set status = 'Vacant' where id = $1`, [unitId]);
  await signInApp("admin");
});

describe("[R10] Website listings", () => {
  test("an admin saves drafts as revisions, sees what blocks one, and publishes it to the feed", async () => {
    const empty = await data.saveListingDraft({ unitId, baseRevision: 0, fields: { ...FIELDS, headline: null }, photos: [] });
    expect(empty.revision).toBe(1);
    expect(await data.listingDraftBlockers(unitId, 1)).toEqual(["Add a headline", "Add at least one photo"]);

    const draft = await draftWithPhoto(FIELDS, 1);
    expect(draft.revision).toBe(2);
    expect(await data.listingDraftBlockers(unitId, 2)).toEqual([]);

    // Saving does not touch the public side.
    expect(await feed()).toEqual([]);

    const result = await data.publishListingDraft(draft);
    expect(result).toMatchObject({ already_published: false, old_rent: 1450, new_rent: 1550 });

    const rows = await feed();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ listing_headline: FIELDS.headline, market_rent: 1550 });
    expect(rows[0].photos.map((p) => p.storage_path)).toEqual([`${unitId}/v2-${draft.photos[0].path.split("/")[1]}`]);

    const status = (await data.listUnitListingStatus()).find((s) => s.unit_id === unitId)!;
    expect(status).toMatchObject({ marketed: true, live: true, blockers: [], published_revision: 2, last_event_type: "published" });

    const [event] = await data.listListingEvents(unitId);
    expect(event).toMatchObject({ event_type: "published", draft_revision: 2, old_rent: 1450, new_rent: 1550, reason: "Listing published" });
    expect(event.actor_user_id).toBe(world.users.admin.id);

    // Publishing an edited rent overwrites the unit's market rent.
    const [unit] = await sql<{ market_rent: number }>(`select market_rent::float8 as market_rent from public."Units" where id = $1`, [unitId]);
    expect(unit.market_rent).toBe(1550);
  });

  test("repeating a publish of the live revision makes no new event or copies", async () => {
    const draft = await draftWithPhoto();
    await data.publishListingDraft(draft);
    const again = await data.publishListingDraft(draft);
    expect(again.already_published).toBe(true);
    expect((await data.listListingEvents(unitId)).filter((e) => e.event_type === "published")).toHaveLength(1);
    const objects = await sql(`select name from storage.objects where bucket_id = 'listing-photos'`);
    expect(objects).toHaveLength(1);
  });

  test("a live edit stays a draft until it is published", async () => {
    const first = await draftWithPhoto();
    await data.publishListingDraft(first);
    const edit = await data.saveListingDraft({
      unitId,
      baseRevision: first.revision,
      fields: { ...FIELDS, headline: "Updated headline", market_rent: 1550 },
      photos: first.photos,
    });
    expect((await feed())[0].listing_headline).toBe(FIELDS.headline);
    const status = (await data.listUnitListingStatus()).find((s) => s.unit_id === unitId)!;
    expect(status).toMatchObject({ live: true, draft_revision: 2, published_revision: 1 });

    await data.publishListingDraft(edit);
    expect((await feed())[0].listing_headline).toBe("Updated headline");
  });

  test("a stale draft is refused on save and on publish", async () => {
    const draft = await draftWithPhoto();
    await data.saveListingDraft({ unitId, baseRevision: 1, fields: FIELDS, photos: draft.photos });
    await expect(data.saveListingDraft({ unitId, baseRevision: 1, fields: FIELDS, photos: draft.photos })).rejects.toBeInstanceOf(
      ListingConflictError,
    );
    await expect(data.publishListingDraft(draft)).rejects.toBeInstanceOf(ListingConflictError);
    // The failed publish removed the copy it made, and nothing went live.
    expect(await sql(`select name from storage.objects where bucket_id = 'listing-photos'`)).toEqual([]);
    expect(await feed()).toEqual([]);
  });

  test("a home in turnover needs an availability date; rehab and occupied homes cannot publish", async () => {
    await sql(`update public."Units" set readiness_status = 'Turnover Needed' where id = $1`, [unitId]);
    const draft = await draftWithPhoto();
    expect(await data.listingDraftBlockers(unitId, draft.revision)).toEqual(["Add an availability date for a home in turnover"]);
    await expect(data.publishListingDraft(draft)).rejects.toThrow(/availability date/);

    const dated = await data.saveListingDraft({ unitId, baseRevision: 1, fields: { ...FIELDS, available_on: "2027-01-15" }, photos: draft.photos });
    expect(await data.listingDraftBlockers(unitId, dated.revision)).toEqual([]);

    await sql(`update public."Units" set status = 'Occupied' where id = $1`, [unitId]);
    expect(await data.listingDraftBlockers(unitId, dated.revision)).toEqual(["Mark the home vacant to list it"]);
    await sql(`update public."Units" set status = 'Vacant', readiness_status = 'Rehab Needed' where id = $1`, [unitId]);
    expect(await data.listingDraftBlockers(unitId, dated.revision)).toContain("Homes in rehab cannot be listed");
  });

  test("a lease on file keeps a vacant listing live; marking the unit occupied takes it down", async () => {
    const draft = await draftWithPhoto();
    await data.publishListingDraft(draft);
    await sql(
      `insert into public."Leases" (unit_id, primary_tenant_id, start_date, end_date, monthly_rent, status)
       values ($1, $2, current_date + 30, current_date + 395, 1550, 'upcoming')`,
      [unitId, world.tenants.tenant2.id],
    );
    expect(await feed()).toHaveLength(1);

    await sql(`update public."Units" set status = 'Occupied' where id = $1`, [unitId]);
    expect(await feed()).toEqual([]);
    const status = (await data.listUnitListingStatus()).find((s) => s.unit_id === unitId)!;
    expect(status).toMatchObject({ marketed: false, live: false, last_event_type: "taken_down", last_event_reason: "Marked occupied" });

    // Vacant again: back in the queue, published only on an explicit publish.
    await sql(`update public."Units" set status = 'Vacant' where id = $1`, [unitId]);
    expect(await feed()).toEqual([]);
    expect((await data.publishListingDraft(draft)).already_published).toBe(false);
    expect(await feed()).toHaveLength(1);
  });

  test("taking down needs a reason and records it", async () => {
    const draft = await draftWithPhoto();
    await data.publishListingDraft(draft);
    await expect(data.takeDownListing(unitId, "  ")).rejects.toThrow(/reason/i);
    await data.takeDownListing(unitId, "Lease signed");
    expect(await feed()).toEqual([]);
    const [event] = await data.listListingEvents(unitId);
    expect(event).toMatchObject({ event_type: "taken_down", reason: "Lease signed", draft_revision: 1 });
    expect(event.snapshot.photos?.length).toBe(1);
  });

  test("a published version can be restored as a new draft", async () => {
    const first = await draftWithPhoto();
    await data.publishListingDraft(first);
    const second = await data.saveListingDraft({ unitId, baseRevision: 1, fields: { ...FIELDS, headline: "Second" }, photos: first.photos });
    await data.publishListingDraft(second);

    const firstEvent = (await data.listListingEvents(unitId)).find((e) => e.event_type === "published" && e.draft_revision === 1)!;
    expect(await data.restoreListingVersion(unitId, firstEvent.id)).toBe(3);
    const restored = (await data.getLatestListingDraft(unitId))!;
    expect(restored).toMatchObject({ revision: 3, headline: FIELDS.headline });
    expect(restored.photos[0]).toMatchObject({ bucket: "listing-photos", cover: true });
    expect((await data.listListingEvents(unitId))[0]).toMatchObject({ event_type: "restored_to_draft", draft_revision: 3 });
    expect(await data.listingDraftBlockers(unitId, 3)).toEqual([]);
  });

  test("unreferenced copies under the unit are listed for clean-up; referenced ones are not", async () => {
    const draft = await draftWithPhoto();
    await data.publishListingDraft(draft);
    await sql(
      `insert into storage.objects (bucket_id, name, created_at) values
         ('listing-photos', $1 || '/v9-left-behind.png', now() - interval '2 hours'),
         ('listing-photos', $1 || '/v9-just-now.png', now())`,
      [String(unitId)],
    );
    const client = await clientFor("admin");
    const { data: orphans } = await client.rpc("list_orphan_listing_photos", { p_unit_id: unitId });
    expect(orphans).toEqual([`${unitId}/v9-left-behind.png`]);
  });

  test("non-admins cannot read drafts, upload draft photos, publish or take down", async () => {
    const draft = await draftWithPhoto();
    for (const persona of ["landlord", "tenant2", "worker"] as const) {
      const client = await clientFor(persona);
      expectDenied(await client.from("UnitListingDrafts").select("*"), `${persona} reads drafts`);
      expectDenied(await client.from("UnitListingEvents").select("*"), `${persona} reads history`);
      expectDenied(
        await client.from("UnitListingDrafts").insert({ unit_id: unitId, revision: 2, photos: [] }).select(),
        `${persona} saves a draft`,
      );
      const upload = await client.storage.from("listing-drafts").upload(`${unitId}/x.png`, pngFile(), { contentType: "image/png" });
      expect(upload.error, `${persona} uploads a draft photo`).not.toBeNull();
      const signed = await client.storage.from("listing-drafts").createSignedUrl(draft.photos[0].path, 60);
      expect(signed.error, `${persona} reads a draft photo`).not.toBeNull();
      for (const [fn, args] of [
        ["publish_unit_listing", { p_unit_id: unitId, p_draft_revision: 1 }],
        ["take_down_unit_listing", { p_unit_id: unitId, p_reason: "x" }],
        ["list_unit_listing_status", {}],
        ["unit_listing_draft_blockers", { p_unit_id: unitId, p_draft_revision: 1 }],
        ["restore_unit_listing_version", { p_unit_id: unitId, p_event_id: 1 }],
        ["list_orphan_listing_photos", { p_unit_id: unitId }],
      ] as const) {
        const { error } = await client.rpc(fn, args as never);
        expect(error, `${persona} calls ${fn}`).not.toBeNull();
      }
    }
    expect(await feed()).toEqual([]);
  });

  test("oversized and unsupported photo files are refused by the draft bucket", async () => {
    const client = await clientFor("admin");
    const big = new File([new Uint8Array(10 * 1024 * 1024 + 1)], "big.png", { type: "image/png" });
    expect((await client.storage.from("listing-drafts").upload(`${unitId}/big.png`, big, { contentType: "image/png" })).error).not.toBeNull();
    const gif = new File([new Uint8Array(10)], "a.gif", { type: "image/gif" });
    expect((await client.storage.from("listing-drafts").upload(`${unitId}/a.gif`, gif, { contentType: "image/gif" })).error).not.toBeNull();
    await expect(data.uploadListingDraftPhoto(unitId, gif)).rejects.toThrow(/JPEG, PNG or WebP/);
  });

  test("the synthetic listing homes behave as labeled: two to list, one occupied control", async () => {
    const fixtures = await seedListingFixtures({ admin: (query, params) => sql(query, params) as never }, world);
    const status = new Map((await data.listUnitListingStatus()).map((s) => [s.unit_id, s]));
    expect(status.get(fixtures.readyVacancy.id)?.blockers).toEqual(["Add a headline", "Add a description", "Add at least one photo"]);
    expect(status.get(fixtures.turnoverVacancy.id)?.blockers).toEqual([
      "Add a headline",
      "Add a description",
      "Add an availability date for a home in turnover",
      "Add at least one photo",
    ]);
    expect(status.get(fixtures.occupiedControl.id)?.blockers).toContain("Mark the home vacant to list it");
  });
});
