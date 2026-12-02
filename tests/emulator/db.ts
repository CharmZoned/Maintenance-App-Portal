import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite, type Transaction } from "@electric-sql/pglite";
import type { JwtClaims } from "./jwt";

const HERE = dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = resolve(HERE, "../..");
const BASELINE_DIR = join(HERE, "baseline");
const MIGRATIONS_DIR = join(REPO_ROOT, "supabase", "migrations");

export type DbRole = "anon" | "authenticated" | "service_role";

export interface AppliedMigration {
  source: "baseline" | "repo";
  file: string;
}

export interface PgError extends Error {
  code?: string;
  detail?: string;
  hint?: string;
}

function sqlFiles(dir: string): string[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".sql"))
    .sort();
}

type PlanStep = AppliedMigration & { path: string };

/** Every migration step in order: the emulator baseline, then supabase/migrations. */
export function migrationPlan(): PlanStep[] {
  return [
    ...sqlFiles(BASELINE_DIR).map((file) => ({ source: "baseline" as const, file, path: join(BASELINE_DIR, file) })),
    ...sqlFiles(MIGRATIONS_DIR).map((file) => ({ source: "repo" as const, file, path: join(MIGRATIONS_DIR, file) })),
  ];
}

/** The numeric version prefix of a migration file name ("20261201120000_x.sql" -> "20261201120000"). */
export function migrationVersion(file: string): string {
  return file.split("_")[0];
}

/**
 * Where `createUpTo` stops:
 *   { before: "20261201120000" } applies every repo migration whose version is lower;
 *   { through: "20261201120000" } also applies the ones with that version prefix.
 * The baseline always applies.
 */
export type MigrationStop = { before: string } | { through: string };

/** Migration versions are the 14-digit file prefix (yyyymmddhhmmss). */
const FULL_VERSION = /^\d{14}$/;

function stopsHere(step: PlanStep, stop: MigrationStop): boolean {
  if (step.source === "baseline") return false;
  const version = migrationVersion(step.file);
  if ("before" in stop) return version >= stop.before;
  // `through` must be a full version: a short prefix such as "202612021" would match every
  // file of that day and silently apply more than intended.
  if (!FULL_VERSION.test(stop.through)) {
    throw new Error(`migration stop 'through' must be a full 14-digit version, got "${stop.through}"`);
  }
  return version > stop.through;
}

/**
 * A real Postgres (PGlite, in-process) carrying the project's schema:
 *   1. tests/emulator/baseline/*  — emulator-only platform shim (auth/storage helpers)
 *   2. supabase/migrations/*      — full schema history (pre-portal setup + portal phases)
 *
 * New files dropped into supabase/migrations are picked up automatically.
 * Pre-portal setup scripts live in migrations (not duplicated in baseline).
 *
 * For migration-on-existing-data tests, `createUpTo` stops part-way through the
 * history; load a fixture with `admin`, then `applyRemaining` (or `applyThrough`).
 */
export class EmulatorDb {
  private constructor(
    private readonly pg: PGlite,
    readonly migrations: AppliedMigration[],
    private pending: PlanStep[],
  ) {}

  static async create(): Promise<EmulatorDb> {
    const db = new EmulatorDb(await EmulatorDb.boot(), [], migrationPlan());
    await db.applyRemaining();
    return db;
  }

  /** Baseline plus the repo migrations up to `stop`; the rest wait for `applyRemaining` / `applyThrough`. */
  static async createUpTo(stop: MigrationStop): Promise<EmulatorDb> {
    const plan = migrationPlan();
    const cut = plan.findIndex((step) => stopsHere(step, stop));
    const head = cut === -1 ? plan : plan.slice(0, cut);
    const tail = cut === -1 ? [] : plan.slice(cut);
    const db = new EmulatorDb(await EmulatorDb.boot(), [], [...head, ...tail]);
    await db.applySteps(head.length);
    return db;
  }

  private static async boot(): Promise<PGlite> {
    const pg = new PGlite();
    await pg.waitReady;
    return pg;
  }

  /** Migrations not applied yet (only non-empty after `createUpTo`). */
  get pendingMigrations(): AppliedMigration[] {
    return this.pending.map(({ source, file }) => ({ source, file }));
  }

  /** Apply every migration not applied yet. Returns what was applied. */
  async applyRemaining(): Promise<AppliedMigration[]> {
    return this.applySteps(this.pending.length);
  }

  /** Apply pending migrations whose version is at or below `version` (prefix match included). */
  async applyThrough(version: string): Promise<AppliedMigration[]> {
    const cut = this.pending.findIndex((step) => stopsHere(step, { through: version }));
    return this.applySteps(cut === -1 ? this.pending.length : cut);
  }

  private async applySteps(count: number): Promise<AppliedMigration[]> {
    const steps = this.pending.slice(0, count);
    const done: AppliedMigration[] = [];
    for (const step of steps) {
      try {
        await this.pg.exec(readFileSync(step.path, "utf8"));
      } catch (err) {
        const e = err as PgError;
        throw new Error(
          `Migration failed: ${step.source}/${step.file}\n  ${e.code ?? ""} ${e.message}` +
            (e.detail ? `\n  detail: ${e.detail}` : ""),
        );
      }
      this.pending = this.pending.slice(1);
      const applied = { source: step.source, file: step.file };
      this.migrations.push(applied);
      done.push(applied);
    }
    return done;
  }

  /** Superuser query — the equivalent of the Supabase SQL editor. */
  async admin<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    const res = await this.pg.query<T>(sql, params);
    return res.rows;
  }

  async adminExec(sql: string): Promise<void> {
    await this.pg.exec(sql);
  }

  /**
   * Run `fn` the way PostgREST / Storage would: inside a transaction, as the
   * request's database role, with the JWT claims visible to auth.uid() and RLS.
   */
  async asRole<T>(role: DbRole, claims: JwtClaims, fn: (tx: Transaction) => Promise<T>): Promise<T> {
    return this.pg.transaction(async (tx) => {
      await tx.query(
        `select set_config('role', $1, true), set_config('request.jwt.claims', $2, true)`,
        [role, JSON.stringify(claims)],
      );
      return fn(tx);
    }) as Promise<T>;
  }

  /**
   * One SQL statement as a database role with JWT claims (what `asRole` sets
   * up), returning its rows. Commits unless `rollback` is set. Used by the
   * test-only /__emulator/sql-as route: it lets tests probe joins and views
   * under RLS, which the REST emulator's select syntax cannot express.
   */
  async queryAs<T = Record<string, unknown>>(
    role: DbRole,
    claims: JwtClaims,
    sql: string,
    params: unknown[] = [],
    opts: { rollback?: boolean } = {},
  ): Promise<T[]> {
    return this.asRole(role, claims, async (tx) => {
      const res = await tx.query<T>(sql, params);
      if (opts.rollback) await tx.rollback();
      return res.rows;
    });
  }

  /** Wipe all data (schema, policies and storage buckets stay). */
  async reset(): Promise<void> {
    const tables = await this.admin<{ t: string }>(
      `select format('%I.%I', schemaname, tablename) as t
         from pg_tables
        where schemaname = 'public'
           or schemaname = 'private'
           or (schemaname = 'auth' and tablename = 'users')
           or (schemaname = 'storage' and tablename = 'objects')`,
    );
    await this.pg.exec(
      `truncate table ${tables.map((r) => r.t).join(", ")} restart identity cascade;
       alter sequence public.maintenance_request_number_seq restart;`,
    );
  }

  async close(): Promise<void> {
    await this.pg.close();
  }
}
