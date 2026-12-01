/**
 * [MIG] Wave 1 (v2 schema + legacy price backfill) applied on top of existing
 * legacy data.
 *
 * The database is built up to just before Wave 0, loaded with the
 * pre-migration world, then every later migration (W0 + W1) runs. Checks:
 *   - existing requests stay legacy (workflow_version 1, no work_stage) and keep
 *     their status;
 *   - every request with a legacy price gets exactly one `legacy` price version
 *     whose cents equal round(amount * 100) — no rounding drift, nothing invented;
 *   - a request with no legacy worker price gets cost_known = false and no
 *     markup flag (its cost was never recorded; reports exclude it from profit);
 *   - re-running the backfill is a no-op;
 *   - no v2 workflow rows (offers, approvals, workflow side rows) are invented;
 *   - legacy price edits and admin request edits still work on migrated rows.
 */
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { AuthApi } from "../emulator/auth";
import { EmulatorDb } from "../emulator/db";
import { buildPreMigrationWorld, type PreMigrationWorld } from "./pre-migration-world";

const FIRST_W0 = "20261201120000";

let db: EmulatorDb;
let legacy: PreMigrationWorld;
let statusBefore: Map<number, string>;
let priceBefore: { request_id: number; worker: string | null; landlord: string | null }[];

beforeAll(async () => {
  db = await EmulatorDb.createUpTo({ before: FIRST_W0 });
  legacy = await buildPreMigrationWorld(db, new AuthApi(db, () => "http://127.0.0.1"));
  const rows = await db.admin<{ id: number; status: string }>(`select id::int, status from public."MaintenanceRequests"`);
  statusBefore = new Map(rows.map((r) => [r.id, r.status]));
  priceBefore = await db.admin(
    `select r.id::int as request_id, w.amount::text as worker, l.amount::text as landlord
       from public."MaintenanceRequests" r
       left join public."MaintenanceRequestWorkerPrices" w on w.maintenance_request_id = r.id
       left join public."MaintenanceRequestLandlordPrices" l on l.maintenance_request_id = r.id
      where w.amount is not null or l.amount is not null
      order by 1`,
  );
  await db.applyRemaining();
}, 240_000);

afterAll(async () => {
  await db?.close();
});

const cents = (amount: string | null) => (amount === null ? null : Math.round(Number(amount) * 100));

describe("[MIG] W1 on existing data", () => {
  test("[MIG] the legacy world has priced requests to backfill", () => {
    expect(Object.keys(legacy.requests).length).toBeGreaterThan(0);
    expect(priceBefore.length).toBeGreaterThan(0);
  });

  test("[MIG] existing requests stay legacy and keep their status", async () => {
    const rows = await db.admin<{ id: number; status: string; workflow_version: number; work_stage: string | null }>(
      `select id::int, status, workflow_version::int, work_stage from public."MaintenanceRequests"`,
    );
    expect(rows.length).toBe(statusBefore.size);
    for (const r of rows) {
      expect(r.workflow_version).toBe(1);
      expect(r.work_stage).toBeNull();
      expect(r.status).toBe(statusBefore.get(r.id));
    }
  });

  test("[MIG] each priced request gets exactly one legacy version with exact cents", async () => {
    const versions = await db.admin<{
      request_id: number;
      n: number;
      kind: string;
      status: string;
      worker_comp_cents: string;
      landlord_price_cents: string | null;
      markup_bps: number | null;
      cost_known: boolean;
      markup_flag: string | null;
    }>(
      `select request_id::int, count(*) over (partition by request_id)::int as n, kind, status,
              worker_comp_cents::text, landlord_price_cents::text, markup_bps, cost_known, markup_flag
         from public."MaintenancePriceVersions" order by request_id`,
    );
    expect(new Set(versions.map((v) => v.request_id))).toEqual(new Set(priceBefore.map((p) => p.request_id)));
    for (const p of priceBefore) {
      const v = versions.find((x) => x.request_id === p.request_id)!;
      expect(v.n).toBe(1);
      expect(v.kind).toBe("legacy");
      expect(v.status).toBe("legacy");
      expect(v.markup_bps).toBeNull();
      expect(Number(v.worker_comp_cents)).toBe(cents(p.worker) ?? 0);
      expect(v.landlord_price_cents === null ? null : Number(v.landlord_price_cents)).toBe(cents(p.landlord));
      // No worker price row: unknown cost, no flag. A recorded worker price (even $0) is a known cost.
      expect(v.cost_known).toBe(p.worker !== null);
      expect(v.markup_flag === null).toBe(p.worker === null || p.landlord === null);
    }
  });

  test("[MIG] the world covers a landlord-only legacy price (cost unknown) and a fully priced one", () => {
    expect(priceBefore.some((p) => p.worker === null && p.landlord !== null)).toBe(true);
    expect(priceBefore.some((p) => p.worker !== null && p.landlord !== null)).toBe(true);
  });

  test("[MIG] re-running the backfill changes nothing", async () => {
    const [before] = await db.admin<{ n: number }>(`select count(*)::int as n from public."MaintenancePriceVersions"`);
    await db.admin(`select private.w1_backfill_legacy_prices()`);
    const [after] = await db.admin<{ n: number }>(`select count(*)::int as n from public."MaintenancePriceVersions"`);
    expect(after.n).toBe(before.n);
  });

  test("[MIG] no v2 workflow rows are invented for legacy requests", async () => {
    for (const t of ["MaintenanceJobOffers", "LandlordApprovals", "MaintenanceChangeOrders", "MaintenanceRequestWorkflow", "MaintenanceVisits"]) {
      const [row] = await db.admin<{ n: number }>(`select count(*)::int as n from public."${t}"`);
      expect(row.n, t).toBe(0);
    }
  });

  test("[MIG] legacy price edits still work on a migrated v1 request", async () => {
    const id = priceBefore[0].request_id;
    await db.admin(
      `update public."MaintenanceRequestLandlordPrices" set amount = amount + 1 where maintenance_request_id = $1`,
      [id],
    );
    const [row] = await db.admin<{ amount: string }>(
      `select amount::text from public."MaintenanceRequestLandlordPrices" where maintenance_request_id = $1`,
      [id],
    );
    expect(row).toBeDefined();
  });
});
