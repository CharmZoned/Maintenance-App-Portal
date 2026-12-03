/**
 * [MIG] W2 slice 2.0 (20261203100000_w2_flow_foundations) applied on top of
 * existing legacy data.
 *
 * The pre-migration world is loaded where it was written for (just before
 * Wave 0), every migration up to slice 2.0 runs, one setting is given a
 * non-default value and each persona's view is recorded; then 2.0 runs.
 * Checks:
 *   - the Wave 2 settings get their defaults, an existing value is kept, and
 *     v2 actions start off;
 *   - existing requests stay legacy and keep their status;
 *   - the re-created request, photo and storage read policies show every
 *     persona exactly what it saw before (no v2 offers exist yet, so the
 *     preview branch adds nothing);
 *   - legacy writes (an admin edit, a legacy flow) still work on migrated rows.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AuthApi } from "../emulator/auth";
import { EmulatorDb } from "../emulator/db";
import type { PersonaKey } from "../emulator/seed";
import { buildPreMigrationWorld, type PreMigrationWorld } from "./pre-migration-world";

const FIRST_W0 = "20261201120000";
const LAST_BEFORE_W2 = "20261202210000";
const W2_FOUNDATIONS = "20261203100000";

const PERSONAS: PersonaKey[] = ["admin", "worker", "worker2", "worker3", "tenant", "tenant2", "landlord", "landlord2", "pending"];

let db: EmulatorDb;
let legacy: PreMigrationWorld;
let statusBefore: Map<number, string>;
let visibleBefore: Record<string, Visible>;

type Visible = { requests: number[]; photos: number[]; objects: string[] };

async function visibleTo(persona: PersonaKey): Promise<Visible> {
  const claims = { sub: legacy.world.users[persona].id, role: "authenticated" };
  const ids = async (query: string) =>
    (await db.queryAs<{ v: string | number }>("authenticated", claims, query)).map((r) => r.v);
  return {
    requests: (await ids(`select id::int as v from public."MaintenanceRequests" order by 1`)).map(Number),
    photos: (await ids(`select id::int as v from public."MaintenanceRequestPhotos" order by 1`)).map(Number),
    objects: (await ids(`select name as v from storage.objects where bucket_id = 'maintenance-photos' order by 1`)).map(
      String,
    ),
  };
}

beforeAll(async () => {
  db = await EmulatorDb.createUpTo({ before: FIRST_W0 });
  legacy = await buildPreMigrationWorld(db, new AuthApi(db, () => "http://127.0.0.1"));
  await db.applyThrough(LAST_BEFORE_W2);
  // An owner who already tuned a timer keeps their value.
  await db.admin(`insert into public."Settings" (key, value) values ('maintenance_offer_ttl_hours', '12')`);
  const rows = await db.admin<{ id: number; status: string }>(`select id::int, status from public."MaintenanceRequests"`);
  statusBefore = new Map(rows.map((r) => [r.id, r.status]));
  visibleBefore = {};
  for (const p of PERSONAS) visibleBefore[p] = await visibleTo(p);
  const applied = await db.applyRemaining();
  expect(applied.some((m) => m.file.startsWith(W2_FOUNDATIONS))).toBe(true);
}, 240_000);

afterAll(async () => {
  await db?.close();
});

describe("[MIG] W2.0 foundations on existing data", () => {
  test("[MIG] Wave 2 settings get their defaults; an existing value is kept; actions start off", async () => {
    const rows = await db.admin<{ key: string; value: string }>(
      `select key, value from public."Settings" where key like 'maintenance\\_%' order by key`,
    );
    const settings = Object.fromEntries(rows.map((r) => [r.key, r.value]));
    expect(settings).toMatchObject({
      maintenance_workflow_v2_actions_enabled: "false",
      maintenance_offer_ttl_hours: "12",
      maintenance_offer_ttl_hours_urgent: "4",
      maintenance_approval_ttl_hours: "48",
      maintenance_approval_ttl_hours_urgent: "4",
      maintenance_reapproval_min_cents: "10000",
      maintenance_reapproval_pct_bps: "1000",
      maintenance_emergency_cap_cents: "50000",
      maintenance_emergency_window_hours: "72",
    });
    const [on] = await db.admin<{ on: boolean }>(`select private.maintenance_workflow_v2_actions_enabled() as on`);
    expect(on.on).toBe(false);
  });

  test("[MIG] existing requests stay legacy and keep their status", async () => {
    const rows = await db.admin<{ id: number; status: string; workflow_version: number; work_stage: string | null }>(
      `select id::int, status, workflow_version::int, work_stage from public."MaintenanceRequests"`,
    );
    expect(rows.length).toBe(statusBefore.size);
    for (const r of rows) {
      expect(r).toMatchObject({ workflow_version: 1, work_stage: null, status: statusBefore.get(r.id) });
    }
  });

  test("[MIG] every persona sees exactly the requests, photos and photo files it saw before", async () => {
    expect(visibleBefore.worker.requests.length, "the legacy world gives Sam requests to see").toBeGreaterThan(0);
    expect(visibleBefore.admin.photos.length, "the legacy world has photos").toBeGreaterThan(0);
    for (const p of PERSONAS) {
      expect(await visibleTo(p), p).toEqual(visibleBefore[p]);
    }
  });

  test("[MIG] legacy writes still work on migrated rows", async () => {
    const admin = { sub: legacy.world.users.admin.id, role: "authenticated" };
    const id = legacy.requests.openNew;
    const rows = await db.queryAs<{ priority: string }>(
      "authenticated",
      admin,
      `update public."MaintenanceRequests" set priority = 'High' where id = $1 returning priority`,
      [id],
    );
    expect(rows).toEqual([{ priority: "High" }]);
  });
});
