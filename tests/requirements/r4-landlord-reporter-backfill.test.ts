/**
 * R4 — Requests a landlord filed before `submitted_by_landlord_id` existed
 * (20261130140000 let landlords file; 20261202100000 added the column).
 *
 * The migration backfills the reporter from each request's "Created" history
 * row, so those requests keep the landlord's photo upload and show to the
 * unit's tenant. Office-filed requests are left alone.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import { clientFor, pngFile, resetWorld, signInApp, signOutApp, sql, type World } from "../support/harness";

let world: World;

/** A request as it looked before the column: no reporter, created by `role`. */
async function legacyRequest(title: string, role: "landlord" | "admin", userId: string): Promise<number> {
  const [row] = await sql<{ id: number }>(
    `insert into public."MaintenanceRequests" (title, description, category, unit_id, property_id, status)
     values ($1, 'Filed before the reporter column', 'Plumbing', $2, $3, 'Open')
     returning id`,
    [title, world.units.a.id, world.property.id],
  );
  const id = Number(row.id);
  await sql(
    `update public."MaintenanceRequestStatusHistory"
        set changed_by_role = $2::public.app_role, changed_by_user_id = $3
      where maintenance_request_id = $1 and from_status is null`,
    [id, role, userId],
  );
  return id;
}

beforeAll(async () => {
  world = await resetWorld();
});

afterAll(async () => {
  await signOutApp();
});

describe("[R4] Landlord-filed requests from before the reporter column", () => {
  let landlordFiled: number;
  let officeFiled: number;

  test("the backfill sets the landlord on landlord-filed rows only", async () => {
    landlordFiled = await legacyRequest("Leak filed by the owner", "landlord", world.users.landlord.id);
    officeFiled = await legacyRequest("Leak filed by the office", "admin", world.users.admin.id);

    const [{ n }] = await sql<{ n: number }>(`select private.backfill_landlord_request_reporters() as n`);
    expect(Number(n)).toBe(1);

    const rows = await sql<{ id: number; submitted_by_landlord_id: number | null }>(
      `select id, submitted_by_landlord_id from public."MaintenanceRequests" where id = any($1::bigint[]) order by id`,
      [[landlordFiled, officeFiled]],
    );
    expect(rows.map((r) => [Number(r.id), r.submitted_by_landlord_id == null ? null : Number(r.submitted_by_landlord_id)])).toEqual([
      [landlordFiled, world.landlord.id],
      [officeFiled, null],
    ]);
  });

  test("the landlord can still add a photo to their open, unassigned request", async () => {
    await signInApp("landlord");
    await data.uploadMaintenancePhoto(landlordFiled, pngFile("before.png"));
    const photos = await sql(`select 1 from public."MaintenanceRequestPhotos" where maintenance_request_id = $1`, [
      landlordFiled,
    ]);
    expect(photos).toHaveLength(1);
  });

  test("the unit's tenant sees the landlord-filed request, not the office-filed one", async () => {
    const tenant = await clientFor("tenant");
    const seen = (await tenant.from("MaintenanceRequests").select("id").in("id", [landlordFiled, officeFiled])).data ?? [];
    expect(seen.map((r) => Number(r.id))).toEqual([landlordFiled]);
  });

  test("not callable from the app", async () => {
    const landlord = await clientFor("landlord");
    const call = await landlord.schema("private").rpc("backfill_landlord_request_reporters");
    expect(call.error).not.toBeNull();
  });
});
