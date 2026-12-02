/**
 * [CAT] Catalogue guards (plan §13, §18.2; WS-7).
 *
 * Generic: every check discovers tables, columns, views and functions from the
 * Postgres catalog (tests/catalogue/catalogue.ts), so new tables from later
 * migrations are covered without editing this file. Reviewed exceptions live
 * in the JSON allow-lists next to it, one reason per entry.
 *
 *   (a) no money column on a table published to Realtime (payloads skip RLS column rules);
 *   (b) no money column on MaintenanceRequests, MaintenanceRequestStatusHistory or
 *       Staff (rows every role, or tenants and landlords, can read; plan §3 rule 1);
 *   (c) every public table / view with a money column is FORCE RLS / security_invoker
 *       and is listed in money-tables.json;
 *   (d) every public view is security_invoker, or listed in view-exemptions.json;
 *   (e) every SECURITY DEFINER function in public / private pins search_path, and
 *       none is executable by anon unless listed in definer-anon-allowlist.json.
 *
 * The last describe proves each scan catches a planted violation, on a
 * throwaway schema that is dropped afterwards.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { sql } from "../support/harness";
import {
  definerFunctions,
  MONEY_COLUMN,
  moneyColumnsOf,
  moneyRelationProblem,
  moneyRelations,
  realtimeMoneyColumns,
  realtimeTables,
  relationExists,
  RENT_COLUMN,
  searchPathProblem,
  views,
} from "./catalogue";

const HERE = dirname(fileURLToPath(import.meta.url));
const readJson = <T>(file: string): T => JSON.parse(readFileSync(join(HERE, file), "utf8")) as T;

const MONEY_TABLES = readJson<{ tables: Record<string, string> }>("money-tables.json").tables;
const VIEW_EXEMPTIONS = readJson<{ views: Record<string, string> }>("view-exemptions.json").views;
const DEFINER_ANON = readJson<{ functions: Record<string, string> }>("definer-anon-allowlist.json").functions;

const API_SCHEMAS = ["public"];
const DEFINER_SCHEMAS = ["public", "private"];

describe("[CAT] money and privilege catalogue guards", () => {
  test("[CAT] the column patterns match money names and skip look-alikes", () => {
    for (const name of [
      "amount",
      "amount_paid",
      "worker_price_cents",
      "markup_bps",
      "profit",
      "margin",
      "payout_status",
      "cost",
      "worker_cost",
      "cost_known",
      "fee",
      "trip_fee",
      "discount",
      "tax",
      "tax_rate",
      "total",
      "invoice_total",
      "charge",
      "landlord_charge",
      "charge_id",
    ]) {
      expect(MONEY_COLUMN.test(name), name).toBe(true);
    }
    for (const name of ["monthly_rent", "market_rent", "deposit", "late_fee", "rent_due_day"]) {
      expect(RENT_COLUMN.test(name), name).toBe(true);
    }
    for (const name of ["parent_id", "current_status", "category", "title", "rented_at", "costume", "taxonomy", "feedback", "totally", "discounted_by_name", "recharged_at"]) {
      expect(MONEY_COLUMN.test(name) || RENT_COLUMN.test(name), name).toBe(false);
    }
  });

  test("[CAT] (a) no table in the supabase_realtime publication has a money column", async () => {
    const published = await realtimeTables(sql, API_SCHEMAS);
    expect(published.length, "the publication exists and publishes something").toBeGreaterThan(0);
    const hits = await realtimeMoneyColumns(sql, API_SCHEMAS);
    expect(
      hits.map((h) => `${h.schema}.${h.relation}.${h.column}`),
      "Realtime sends whole rows to every subscriber who can SELECT the row; keep money on a separate RLS table",
    ).toEqual([]);
  });

  for (const relation of ["MaintenanceRequests", "MaintenanceRequestStatusHistory", "Staff"]) {
    test(`[CAT] (b) ${relation} has no money column`, async () => {
      expect(await relationExists(sql, "public", relation)).toBe(true);
      expect(
        await moneyColumnsOf(sql, "public", relation),
        "tenants, workers and landlords read these rows; money lives in its own RLS tables",
      ).toEqual([]);
    });
  }

  test("[CAT] (c) every public table or view with a money column is locked down", async () => {
    const problems = (await moneyRelations(sql, API_SCHEMAS))
      .map((r) => ({ r, problem: moneyRelationProblem(r) }))
      .filter((x) => x.problem !== null)
      .map(({ r, problem }) => `${r.schema}.${r.relation} (${r.columns.join(", ")}): ${problem}`);
    expect(problems).toEqual([]);
  });

  test("[CAT] (c) every public table or view with a money column is in money-tables.json", async () => {
    const found = await moneyRelations(sql, API_SCHEMAS);
    const unreviewed = found
      .filter((r) => !(r.relation in MONEY_TABLES))
      .map((r) => `${r.relation} (${r.columns.join(", ")})`);
    expect(
      unreviewed,
      "new money table: review who can read it, then add it to tests/catalogue/money-tables.json with a reason",
    ).toEqual([]);
  });

  test("[CAT] (c) money-tables.json has a reason for every entry and no stale entries", async () => {
    const found = new Set((await moneyRelations(sql, API_SCHEMAS)).map((r) => r.relation));
    for (const [name, reason] of Object.entries(MONEY_TABLES)) {
      expect(reason.trim().length, `${name} needs a reason`).toBeGreaterThan(10);
    }
    const stale = Object.keys(MONEY_TABLES).filter((name) => !found.has(name));
    expect(stale, "listed in money-tables.json but no longer a public relation with a money column").toEqual([]);
  });

  test("[CAT] (d) every public view is security_invoker, or exempt with a reason", async () => {
    const all = await views(sql, API_SCHEMAS);
    expect(all.length).toBeGreaterThan(0);
    const offenders = all.filter((v) => !v.securityInvoker && !(v.view in VIEW_EXEMPTIONS)).map((v) => `${v.schema}.${v.view}`);
    expect(offenders, "add WITH (security_invoker = true), or list the view in view-exemptions.json").toEqual([]);
    const names = new Set(all.map((v) => v.view));
    for (const [name, reason] of Object.entries(VIEW_EXEMPTIONS)) {
      expect(names.has(name), `stale exemption ${name}`).toBe(true);
      expect(reason.trim().length, `${name} needs a reason`).toBeGreaterThan(10);
    }
  });

  test("[CAT] (e) every SECURITY DEFINER function in public and private pins a safe search_path", async () => {
    const fns = await definerFunctions(sql, DEFINER_SCHEMAS);
    expect(fns.length).toBeGreaterThan(0);
    const offenders = fns
      .map((f) => ({ f, problem: searchPathProblem(f.searchPath) }))
      .filter((x) => x.problem !== null)
      .map(({ f, problem }) => `${f.signature}: ${problem}`);
    expect(offenders).toEqual([]);
  });

  test("[CAT] (e) no SECURITY DEFINER function is executable by anon unless allow-listed", async () => {
    const fns = await definerFunctions(sql, DEFINER_SCHEMAS);
    const offenders = fns.filter((f) => f.anonExecutable && !(f.signature in DEFINER_ANON)).map((f) => f.signature);
    expect(offenders, "REVOKE EXECUTE ... FROM public, anon; or list it in definer-anon-allowlist.json").toEqual([]);
    const signatures = new Set(fns.filter((f) => f.anonExecutable).map((f) => f.signature));
    for (const [signature, reason] of Object.entries(DEFINER_ANON)) {
      expect(signatures.has(signature), `stale allow-list entry ${signature}`).toBe(true);
      expect(reason.trim().length, `${signature} needs a reason`).toBeGreaterThan(10);
    }
  });
});

describe("[CAT] the scans catch planted violations", () => {
  const PROBE = "cat_probe";

  beforeAll(async () => {
    await sql(`drop schema if exists ${PROBE} cascade`);
    await sql(`create schema ${PROBE}`);
    await sql(`grant usage on schema ${PROBE} to anon, authenticated`);
    await sql(
      `create table ${PROBE}.leaky (id bigint primary key, worker_price_cents bigint, note text,
         total_cost bigint, tax bigint, landlord_charge bigint, costume text, taxonomy text)`,
    );
    await sql(`grant select on ${PROBE}.leaky to anon, authenticated`);
    await sql(`create table ${PROBE}.rls_only (id bigint primary key, monthly_rent numeric)`);
    await sql(`alter table ${PROBE}.rls_only enable row level security`);
    await sql(`create table ${PROBE}.locked (id bigint primary key, amount numeric)`);
    await sql(`alter table ${PROBE}.locked enable row level security`);
    await sql(`alter table ${PROBE}.locked force row level security`);
    await sql(`create view ${PROBE}.owner_view as select id, worker_price_cents from ${PROBE}.leaky`);
    await sql(`create view ${PROBE}.invoker_view with (security_invoker = true) as select id from ${PROBE}.locked`);
    await sql(`alter publication supabase_realtime add table ${PROBE}.leaky`);
    await sql(
      `create function ${PROBE}.unpinned() returns int language sql security definer as $$ select 1 $$`,
    );
    await sql(
      `create function ${PROBE}.pinned() returns int language sql security definer set search_path to '' as $$ select 1 $$`,
    );
    await sql(`revoke all on function ${PROBE}.pinned() from public, anon`);
  });

  afterAll(async () => {
    await sql(`drop schema if exists ${PROBE} cascade`);
  });

  test("[CAT] (a) a money column on a published table is reported", async () => {
    expect(await realtimeMoneyColumns(sql, [PROBE])).toEqual(
      ["landlord_charge", "tax", "total_cost", "worker_price_cents"].map((column) => ({ schema: PROBE, relation: "leaky", column })),
    );
  });

  test("[CAT] (b) money columns of a named relation are reported", async () => {
    expect(await moneyColumnsOf(sql, PROBE, "leaky")).toEqual(["worker_price_cents", "total_cost", "tax", "landlord_charge"]);
    expect(await moneyColumnsOf(sql, PROBE, "rls_only")).toEqual([]);
  });

  test("[CAT] (c) tables without FORCE RLS and owner-rights views are flagged; locked ones pass", async () => {
    const byName = Object.fromEntries((await moneyRelations(sql, [PROBE])).map((r) => [r.relation, moneyRelationProblem(r)]));
    expect(Object.keys(byName).sort()).toEqual(["leaky", "locked", "owner_view", "rls_only"]);
    expect(byName.leaky).toMatch(/FORCE ROW LEVEL SECURITY/);
    expect(byName.rls_only).toMatch(/force=false/);
    expect(byName.owner_view).toMatch(/security_invoker/);
    expect(byName.locked).toBeNull();
  });

  test("[CAT] (d) a view without security_invoker is reported", async () => {
    expect(await views(sql, [PROBE])).toEqual([
      { schema: PROBE, view: "invoker_view", securityInvoker: true },
      { schema: PROBE, view: "owner_view", securityInvoker: false },
    ]);
  });

  test("[CAT] (e) an unpinned, anon-executable definer is reported; a pinned, revoked one is not", async () => {
    const fns = Object.fromEntries((await definerFunctions(sql, [PROBE])).map((f) => [f.signature, f]));
    expect(fns[`${PROBE}.unpinned()`]).toMatchObject({ searchPath: null, anonExecutable: true });
    expect(searchPathProblem(fns[`${PROBE}.unpinned()`].searchPath)).toMatch(/does not pin/);
    expect(fns[`${PROBE}.pinned()`]).toMatchObject({ searchPath: '""', anonExecutable: false });
    expect(searchPathProblem(fns[`${PROBE}.pinned()`].searchPath)).toBeNull();
  });
});
