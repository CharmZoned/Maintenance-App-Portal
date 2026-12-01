/**
 * [MIG] Wave 0 migrations applied on top of existing legacy data.
 *
 * The database is built up to just before the first W0 migration
 * (20261201120000), loaded with the pre-migration world (every legacy status,
 * priced / unpriced, pooled, released, reassigned, closed with each tenant fix
 * response, comments in known eras, a pre-C1 duplicate photo row, rent), and
 * then the remaining migrations run. Checks:
 *   - nothing is lost: every table keeps its row count, except the one duplicate
 *     photo row, which moves to private.maintenance_photo_duplicates;
 *   - the D6 audience backfill + M1/M2 correction leave every office-written
 *     internal comment either office-only (NULL) or addressed to a worker who
 *     provably held the job when it was written; worker notes stay the author's;
 *   - the C1 photo-path unique index is in place;
 *   - legacy flows still work on the migrated data.
 *
 * The same pattern (EmulatorDb.createUpTo + buildPreMigrationWorld +
 * applyRemaining) applies to the W1 v2 backfill at integration.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AuthApi } from "../emulator/auth";
import { EmulatorDb, type AppliedMigration } from "../emulator/db";
import type { JwtClaims } from "../emulator/jwt";
import { buildPreMigrationWorld, type Audience, type LegacyCommentKey, type PreMigrationWorld } from "./pre-migration-world";

const FIRST_W0 = "20261201120000";
const LAST_W0 = "20261201130400"; // stop at the end of Wave 0 so later waves do not muddy the W0 checks

let db: EmulatorDb;
let legacy: PreMigrationWorld;
let applied: AppliedMigration[];
let countsBefore: Map<string, number>;

/** Row count of every base table in public and private (discovered, not listed). */
async function tableCounts(target: EmulatorDb): Promise<Map<string, number>> {
  const tables = await target.admin<{ t: string }>(
    `select format('%I.%I', schemaname, tablename) as t from pg_tables
      where schemaname in ('public', 'private') order by 1`,
  );
  const counts = new Map<string, number>();
  for (const { t } of tables) {
    const [row] = await target.admin<{ n: number }>(`select count(*)::int as n from ${t}`);
    counts.set(t, row.n);
  }
  return counts;
}

const claimsFor = (userId: string): JwtClaims => ({ sub: userId, role: "authenticated" });

/** One statement as a signed-in persona, through EmulatorDb.asRole (RLS applies). */
async function as<T = Record<string, unknown>>(userId: string, query: string, params: unknown[] = []): Promise<T[]> {
  return db.queryAs<T>("authenticated", claimsFor(userId), query, params);
}

beforeAll(async () => {
  db = await EmulatorDb.createUpTo({ before: FIRST_W0 });
  expect(db.pendingMigrations[0]?.file.startsWith(FIRST_W0)).toBe(true);
  legacy = await buildPreMigrationWorld(db, new AuthApi(db, () => "http://127.0.0.1"));
  countsBefore = await tableCounts(db);
  applied = await db.applyThrough(LAST_W0);
}, 180_000);

afterAll(async () => {
  await db?.close();
});

describe("[MIG] W0 on existing data", () => {
  test("[MIG] every W0 migration applied on top of the legacy world", () => {
    expect(applied.length).toBeGreaterThanOrEqual(12);
    expect(applied.every((m) => m.file >= FIRST_W0 && m.file.slice(0, 14) <= LAST_W0)).toBe(true);
    // Only migrations from later waves remain pending.
    expect(db.pendingMigrations.every((m) => m.file.slice(0, 14) > LAST_W0)).toBe(true);
  });

  test("[MIG] the legacy world covers every legacy status, priced and unpriced", async () => {
    const rows = await db.admin<{ status: string; priced: boolean; n: number }>(
      `select r.status,
              exists (select 1 from public."MaintenanceRequestWorkerPrices" p where p.maintenance_request_id = r.id) as priced,
              count(*)::int as n
         from public."MaintenanceRequests" r group by 1, 2 order by 1, 2`,
    );
    expect(new Set(rows.map((r) => r.status))).toEqual(new Set(["Open", "Scheduled", "In Progress", "On Hold", "Closed"]));
    expect(rows.some((r) => r.priced)).toBe(true);
    expect(rows.some((r) => !r.priced)).toBe(true);
    const [fix] = await db.admin<{ responses: string[] }>(
      `select array_agg(distinct tenant_fix_response order by tenant_fix_response) as responses
         from public."MaintenanceRequests" where tenant_fix_response is not null`,
    );
    expect(fix.responses).toEqual(["confirmed", "not_fixed"]);
  });

  test("[MIG] row counts are preserved in every table (the duplicate photo row is archived, not lost)", async () => {
    const after = await tableCounts(db);
    const changed: string[] = [];
    for (const [table, before] of countsBefore) {
      const now = after.get(table);
      const expected = table === 'public."MaintenanceRequestPhotos"' ? before - 1 : before;
      if (now !== expected) changed.push(`${table}: ${before} -> ${now ?? "dropped"} (expected ${expected})`);
    }
    expect(changed).toEqual([]);
    expect(after.get("private.maintenance_photo_duplicates")).toBe(1);
  });

  test("[MIG] C1: the photo-path unique migration kept the oldest row and archived the duplicate", async () => {
    const [index] = await db.admin<{ def: string }>(
      `select indexdef as def from pg_indexes
        where schemaname = 'public' and indexname = 'maintenance_request_photos_storage_path_key'`,
    );
    expect(index?.def).toMatch(/UNIQUE INDEX .* \(storage_path\)/);
    const dupPaths = await db.admin(
      `select storage_path from public."MaintenanceRequestPhotos" group by 1 having count(*) > 1`,
    );
    expect(dupPaths).toEqual([]);
    const kept = await db.admin<{ id: number }>(
      `select id::int from public."MaintenanceRequestPhotos" where storage_path = $1`,
      [legacy.photos.storagePath],
    );
    expect(kept).toEqual([{ id: legacy.photos.original }]);
    const archived = await db.admin<{ photo_id: number; kept_photo_id: number; by: string }>(
      `select photo_id::int, kept_photo_id::int, photo ->> 'uploaded_by_user_id' as by
         from private.maintenance_photo_duplicates`,
    );
    expect(archived).toEqual([
      { photo_id: legacy.photos.duplicate, kept_photo_id: legacy.photos.original, by: legacy.world.users.worker.id },
    ]);
  });

  test("[MIG] D6: internal comments end up office-only or addressed to a worker who provably held the job", async () => {
    const rows = await db.admin<{
      id: number;
      visibility: string;
      author_role: string | null;
      author_staff_id: number | null;
      audience_staff_id: number | null;
      created_at: string;
      assignee: number | null;
      hold_start: string | null;
      released_at: string | null;
      other_worker_since: boolean;
    }>(
      `select c.id::int, c.visibility, c.author_role::text, c.author_staff_id::int, c.audience_staff_id::int,
              c.created_at, r.assigned_staff_id::int as assignee, r.released_at,
              greatest(r.accepted_at,
                       (select max(h.created_at) from public."MaintenanceRequestStatusHistory" h
                         where h.maintenance_request_id = r.id and h.to_status = 'Scheduled')) as hold_start,
              exists (select 1 from public."MaintenanceRequestComments" o
                       where o.maintenance_request_id = r.id and o.author_role = 'maintenance'
                         and o.author_staff_id is distinct from r.assigned_staff_id
                         and o.created_at >= greatest(r.accepted_at,
                               (select max(h.created_at) from public."MaintenanceRequestStatusHistory" h
                                 where h.maintenance_request_id = r.id and h.to_status = 'Scheduled'))) as other_worker_since
         from public."MaintenanceRequestComments" c
         join public."MaintenanceRequests" r on r.id = c.maintenance_request_id`,
    );
    expect(rows.length).toBe(Object.keys(legacy.comments).length);
    const problems: string[] = [];
    for (const c of rows) {
      if (c.visibility !== "internal") {
        if (c.audience_staff_id !== null) problems.push(`${c.id}: tenant-visible row has an audience`);
        continue;
      }
      const workerWrote = c.author_role === "maintenance" && c.author_staff_id !== null;
      if (workerWrote) {
        if (c.audience_staff_id !== c.author_staff_id) problems.push(`${c.id}: worker note not addressed to its author`);
        continue;
      }
      if (c.audience_staff_id === null) continue; // office only: always safe
      const provable =
        c.audience_staff_id === c.assignee &&
        c.hold_start !== null &&
        new Date(c.created_at) >= new Date(c.hold_start) &&
        (c.released_at === null || new Date(c.released_at) < new Date(c.hold_start)) &&
        !c.other_worker_since;
      if (!provable) problems.push(`${c.id}: office note addressed to staff ${c.audience_staff_id} without proof`);
    }
    expect(problems).toEqual([]);
  });

  test("[MIG] D6: each legacy comment has the audience its era implies", async () => {
    const staffFor: Record<Audience, number | null> = {
      worker: legacy.world.staff.worker.id,
      worker2: legacy.world.staff.worker2.id,
      office: null,
    };
    const entries = Object.entries(legacy.expect.internalAudience) as Array<[LegacyCommentKey, Audience]>;
    const actual = await db.admin<{ id: number; audience: number | null }>(
      `select id::int, audience_staff_id::int as audience from public."MaintenanceRequestComments" where id = any($1::bigint[])`,
      [`{${entries.map(([key]) => legacy.comments[key]).join(",")}}`],
    );
    const byId = new Map(actual.map((r) => [r.id, r.audience]));
    const got = Object.fromEntries(entries.map(([key]) => [key, byId.get(legacy.comments[key])]));
    const want = Object.fromEntries(entries.map(([key, who]) => [key, staffFor[who]]));
    expect(got).toEqual(want);
  });

  test("[MIG] M2: requests a worker held before but nobody holds now got a hand-over stamp", async () => {
    const rows = await db.admin<{ id: number }>(
      `select maintenance_request_id::int as id from private.maintenance_request_handovers order by 1`,
    );
    expect(rows.map((r) => r.id)).toContain(legacy.requests.released);
    expect(rows.map((r) => r.id)).not.toContain(legacy.requests.pooled);
  });
});

describe("[MIG] legacy flows still work after W0", () => {
  test("[MIG] Sam no longer reads the office's notes from a job he released", async () => {
    const sam = legacy.world.users.worker.id;
    // Sam no longer holds the released job, so he cannot read it at all now.
    const visible = await as<{ id: number }>(
      sam,
      `select id::int from public."MaintenanceRequestComments" where maintenance_request_id = $1`,
      [legacy.requests.released],
    );
    expect(visible.map((r) => r.id)).not.toContain(legacy.comments.releasedOfficeNoteSamEra);
  });

  test("[MIG] Riley never reads Sam's era on the reassigned job", async () => {
    const riley = legacy.world.users.worker2.id;
    const visible = await as<{ id: number }>(
      riley,
      `select id::int from public."MaintenanceRequestComments" where maintenance_request_id = $1 order by id`,
      [legacy.requests.reassigned],
    );
    expect(visible.map((r) => r.id)).toEqual([legacy.comments.reassignedRileyNote]);
  });

  test("[MIG] a pooled legacy job is accepted after the migration; the pooled office note follows the worker", async () => {
    const sam = legacy.world.users.worker.id;
    await as(sam, `select (public.accept_maintenance_request($1)).id`, [legacy.requests.pooled]);
    const [request] = await db.admin<{ status: string; assigned: number }>(
      `select status, assigned_staff_id::int as assigned from public."MaintenanceRequests" where id = $1`,
      [legacy.requests.pooled],
    );
    expect(request).toEqual({ status: "Scheduled", assigned: legacy.world.staff.worker.id });
    const notes = await as<{ id: number }>(
      sam,
      `select id::int from public."MaintenanceRequestComments" where maintenance_request_id = $1`,
      [legacy.requests.pooled],
    );
    expect(notes.map((r) => r.id)).toContain(legacy.comments.pooledOfficeNote);
  });

  test("[MIG] the full legacy lifecycle runs on the migrated schema: report, offer, accept, start, photo, close, confirm", async () => {
    const { users, units, tenants } = legacy.world;
    const [created] = await as<{ id: number }>(
      users.tenant.id,
      `insert into public."MaintenanceRequests" (unit_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
       values ($1, $2, 'Post-migration leak', 'Under the sink.', 'Plumbing', true) returning id::int`,
      [units.a.id, tenants.tenant.id],
    );
    const id = created.id;
    await as(
      users.admin.id,
      `select (public.offer_maintenance_request($1, date_trunc('day', now()) + interval '1 day 9 hours', 95, 140,
               date_trunc('day', now()) + interval '1 day 12 hours')).id`,
      [id],
    );
    await as(users.worker.id, `select (public.accept_maintenance_request($1)).id`, [id]);
    await as(users.worker.id, `update public."MaintenanceRequests" set status = 'In Progress' where id = $1`, [id]);
    const path = `${id}/after.png`;
    await as(
      users.worker.id,
      `insert into public."MaintenanceRequestPhotos" (maintenance_request_id, storage_path, uploaded_by_role, uploaded_by_user_id)
       values ($1, $2, 'maintenance', auth.uid())`,
      [id, path],
    );
    await db.admin(
      `insert into storage.objects (bucket_id, name, owner, owner_id) values ('maintenance-photos', $1, $2::uuid, $2::uuid::text)`,
      [path, users.worker.id],
    );
    await as(
      users.worker.id,
      `update public."MaintenanceRequests" set status = 'Closed', resolution_notes = 'Tightened the trap.' where id = $1`,
      [id],
    );
    await as(users.tenant.id, `select (public.confirm_maintenance_request_fixed($1, true, 'All good')).id`, [id]);
    const [done] = await db.admin<{ status: string; response: string; closed: boolean; history: string[] }>(
      `select status, tenant_fix_response as response, closed_at is not null as closed,
              (select array_agg(h.to_status order by h.id) from public."MaintenanceRequestStatusHistory" h
                where h.maintenance_request_id = r.id) as history
         from public."MaintenanceRequests" r where id = $1`,
      [id],
    );
    expect(done).toMatchObject({ status: "Closed", response: "confirmed", closed: true });
    expect(done.history.filter((s, i, all) => i === 0 || s !== all[i - 1])).toEqual([
      "Open",
      "Scheduled",
      "In Progress",
      "Closed",
    ]);
  });

  test("[MIG] the tenant still sees their legacy closed job with its fix response; the landlord sees property-level work", async () => {
    const { users } = legacy.world;
    const mine = await as<{ id: number; response: string | null }>(
      users.tenant.id,
      `select id::int, tenant_fix_response as response from public."MaintenanceRequests" where id = $1`,
      [legacy.requests.closedConfirmed],
    );
    expect(mine).toEqual([{ id: legacy.requests.closedConfirmed, response: "confirmed" }]);
    const landlordSees = await as<{ id: number }>(
      users.landlord.id,
      `select id::int from public."MaintenanceRequests" where id = $1`,
      [legacy.requests.propertyLevel],
    );
    expect(landlordSees).toHaveLength(1);
  });

  test("[MIG] legacy rent keeps its balances; record_payment works with an idempotency key, once", async () => {
    const admin = legacy.world.users.admin.id;
    const [charge] = await db.admin<{ amount_paid: string; status: string }>(
      `select amount_paid::text, status from public."RentCharges" where id = $1`,
      [legacy.rent.chargeIds[1]],
    );
    expect(Number(charge.amount_paid)).toBe(700);
    const key = "6f1f7d1e-2f4b-4c8e-9a51-0b7f4b3d2c10";
    const call = `select (public.record_payment($1, 750, 'ach', 'ACH-3', null, now(), $2::uuid)).amount_paid::text as paid`;
    const [first] = await as<{ paid: string }>(admin, call, [legacy.rent.chargeIds[1], key]);
    const [replay] = await as<{ paid: string }>(admin, call, [legacy.rent.chargeIds[1], key]);
    expect(Number(first.paid)).toBe(1450);
    expect(Number(replay.paid)).toBe(1450);
    const [payments] = await db.admin<{ n: number }>(
      `select count(*)::int as n from public."Payments" where charge_id = $1`,
      [legacy.rent.chargeIds[1]],
    );
    expect(payments.n).toBe(2);
  });
});

describe("[MIG] the fixture is sharp enough to catch the bug the correction fixed", () => {
  let early: EmulatorDb;

  afterAll(async () => {
    await early?.close();
  });

  test("[MIG] with only the original D6 backfill (no M1 correction), Sam's era leaks to Riley", async () => {
    early = await EmulatorDb.createUpTo({ before: FIRST_W0 });
    const world = await buildPreMigrationWorld(early, new AuthApi(early, () => "http://127.0.0.1"));
    await early.applyThrough("20261201120500");
    expect(early.pendingMigrations[0]?.file).toMatch(/^20261201120600_/);
    const [row] = await early.admin<{ audience: number | null }>(
      `select audience_staff_id::int as audience from public."MaintenanceRequestComments" where id = $1`,
      [world.comments.reassignedOfficeNoteSamEra],
    );
    expect(row.audience, "the uncorrected backfill hands Sam's pay note to the current assignee").toBe(
      world.world.staff.worker2.id,
    );
  }, 180_000);
});
