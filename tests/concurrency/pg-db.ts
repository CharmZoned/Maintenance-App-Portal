/**
 * Real-Postgres database for the concurrency suite (plan §18.3, Appendix B #4).
 *
 * PGlite runs one connection, so "simultaneous" calls in the emulator suite run
 * one after the other. This runner uses a real server (DATABASE_URL, e.g. the
 * `postgres:17` service in CI) and separate connections, so two transactions
 * really overlap and row locks really block.
 *
 * Each run creates a throwaway database, loads the emulator's platform shim
 * plus every supabase/migrations file (same order as EmulatorDb), and drops it
 * at the end. Only one shim change is needed for a real server: roles are
 * cluster-wide and may already exist from an earlier run, so `CREATE ROLE x`
 * becomes "create unless it exists".
 */
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import pg from "pg";
import { migrationPlan, type AppliedMigration } from "../emulator/db";
import type { SeedAuth, SeedDb } from "../emulator/seed";

export const DATABASE_URL = process.env.DATABASE_URL?.trim() || undefined;

/** The platform shim with each `CREATE ROLE name ...;` made idempotent (roles outlive a database). */
export function realPostgresShim(shim: string): string {
  return shim.replace(/^CREATE ROLE (\w+)([^;]*);/gm, (_all, name: string, rest: string) =>
    `DO $shim$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${name}') THEN CREATE ROLE ${name}${rest}; END IF; END $shim$;`,
  );
}

export interface ConcurrencyDb {
  name: string;
  migrations: AppliedMigration[];
  /** Superuser statement on its own connection from the pool. */
  admin<T = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<T[]>;
  /** A new dedicated connection to the test database. Close it with `end()`. */
  connect(): Promise<pg.Client>;
  /** Seed adapters (tests/emulator/seed.ts runs unchanged on real Postgres). */
  seedDb: SeedDb;
  seedAuth: SeedAuth;
  drop(): Promise<void>;
}

function withDatabase(url: string, database: string): string {
  const u = new URL(url);
  u.pathname = `/${database}`;
  return u.toString();
}

export async function createConcurrencyDb(url: string): Promise<ConcurrencyDb> {
  const name = `lg_concurrency_${randomBytes(4).toString("hex")}`;
  const root = new pg.Client({ connectionString: url });
  await root.connect();
  try {
    await root.query(`create database ${name}`);
  } finally {
    await root.end();
  }

  const dbUrl = withDatabase(url, name);
  const pool = new pg.Pool({ connectionString: dbUrl, max: 4 });
  const applied: AppliedMigration[] = [];
  const setup = await pool.connect();
  try {
    for (const step of migrationPlan()) {
      const text = readFileSync(step.path, "utf8");
      try {
        await setup.query(step.source === "baseline" ? realPostgresShim(text) : text);
      } catch (err) {
        const e = err as Error & { code?: string; position?: string };
        throw new Error(`Migration failed on real Postgres: ${step.source}/${step.file}\n  ${e.code ?? ""} ${e.message}`);
      }
      applied.push({ source: step.source, file: step.file });
    }
  } finally {
    setup.release();
  }

  const admin = async <T,>(sql: string, params: unknown[] = []): Promise<T[]> =>
    (await pool.query(sql, params)).rows as T[];

  return {
    name,
    migrations: applied,
    admin,
    connect: async () => {
      const client = new pg.Client({ connectionString: dbUrl });
      await client.connect();
      return client;
    },
    seedDb: { admin },
    seedAuth: {
      async createUser({ email, confirmed }) {
        const [row] = await admin<{ id: string; email: string }>(
          `insert into auth.users (email, encrypted_password, email_confirmed_at)
           values ($1, 'not-used', case when $2::boolean then now() end) returning id::text, email`,
          [email.trim().toLowerCase(), confirmed],
        );
        return row;
      },
    },
    drop: async () => {
      await pool.end();
      const cleanup = new pg.Client({ connectionString: url });
      await cleanup.connect();
      try {
        await cleanup.query(`drop database if exists ${name} with (force)`);
      } finally {
        await cleanup.end();
      }
    },
  };
}

/**
 * One persona's session on its own connection, the way PostgREST runs a
 * request: a transaction with `role` and `request.jwt.claims` set locally.
 */
export class Session {
  constructor(
    readonly client: pg.Client,
    readonly userId: string,
  ) {}

  async begin(): Promise<void> {
    await this.client.query("begin");
    await this.client.query(
      `select set_config('role', 'authenticated', true), set_config('request.jwt.claims', $1, true)`,
      [JSON.stringify({ sub: this.userId, role: "authenticated" })],
    );
  }

  async query<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    return (await this.client.query(sql, params)).rows as T[];
  }

  commit(): Promise<unknown> {
    return this.client.query("commit");
  }

  rollback(): Promise<unknown> {
    return this.client.query("rollback");
  }

  /** begin; one statement; commit (rollback on error). Rejects with the database error. */
  async run<T = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
    await this.begin();
    try {
      const rows = await this.query<T>(sql, params);
      await this.commit();
      return rows;
    } catch (err) {
      await this.rollback().catch(() => undefined);
      throw err;
    }
  }

  /** Backend pid, to watch this session from another connection. */
  async pid(): Promise<number> {
    const [row] = (await this.client.query(`select pg_backend_pid() as pid`)).rows as Array<{ pid: number }>;
    return row.pid;
  }

  end(): Promise<void> {
    return this.client.end();
  }
}

/** Resolves once `pid` is waiting on a lock (proves two transactions really overlap). */
export async function waitUntilBlocked(db: ConcurrencyDb, pid: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const [row] = await db.admin<{ waiting: boolean }>(
      `select coalesce((select wait_event_type = 'Lock' from pg_stat_activity where pid = $1), false) as waiting`,
      [pid],
    );
    if (row.waiting) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`backend ${pid} never blocked on a lock within ${timeoutMs}ms`);
}
