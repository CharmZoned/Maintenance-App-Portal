/**
 * PR #136 notification-contract probes for Agent D (QA).
 *
 * Product tables/RPCs/Edge Functions do not exist on current staging.
 * Helpers let tests skip until Agent A's schema lands, then assert
 * authorization, uniqueness, and suppression without importing lane A/B/C
 * modules (those files are not this lane's to own).
 *
 * Auth `outbox()` is signup/recovery mail only. Do not treat it as product
 * email or push. Fake transports belong in this helper once a dispatcher
 * is injectable; until then, capture arrays stay empty.
 */
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { expect } from "vitest";
import { sql } from "./harness";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Bell read-state table already on staging — not the PR #136 contract. */
export const EXISTING_BELL_TABLE = "NotificationReads";

export interface CatalogRelation {
  schema: string;
  name: string;
}

export interface CatalogRoutine {
  schema: string;
  name: string;
  signature: string;
  prosecdef: boolean;
  anonExecute: boolean;
  authenticatedExecute: boolean;
}

export function repoRoot(): string {
  return ROOT;
}

export function dispatchFunctionDir(): string {
  return resolve(ROOT, "supabase/functions/dispatch-notifications");
}

export function webPushScaffoldPaths(): { sw: string; manifest: string } {
  return {
    sw: resolve(ROOT, "public/sw.js"),
    manifest: resolve(ROOT, "public/manifest.webmanifest"),
  };
}

export function webPushScaffoldPresent(): boolean {
  const { sw, manifest } = webPushScaffoldPaths();
  return existsSync(sw) || existsSync(manifest);
}

export function dispatchFunctionPresent(): boolean {
  return existsSync(dispatchFunctionDir());
}

/** Relations whose names look like the PR #136 notification contract. */
export async function notificationContractRelations(): Promise<CatalogRelation[]> {
  return sql<CatalogRelation>(
    `select n.nspname as schema, c.relname as name
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname in ('public', 'private')
        and c.relkind in ('r', 'p', 'v')
        and (
          c.relname ~* 'notification'
          or c.relname ~* 'push.?subscription'
        )
        and c.relname <> $1
      order by 1, 2`,
    [EXISTING_BELL_TABLE],
  );
}

export async function notificationContractPresent(): Promise<boolean> {
  return (await notificationContractRelations()).length > 0;
}

export async function publicRelationExists(name: string): Promise<boolean> {
  const [row] = await sql<{ ok: boolean }>(
    `select to_regclass(format('%I.%I', 'public', $1::text)) is not null as ok`,
    [name],
  );
  return row?.ok === true;
}

export async function relationRls(schema: string, name: string): Promise<{ rls: boolean; force: boolean } | null> {
  const [row] = await sql<{ rls: boolean; force: boolean }>(
    `select c.relrowsecurity as rls, c.relforcerowsecurity as force
       from pg_class c
       join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $1 and c.relname = $2 and c.relkind in ('r', 'p')`,
    [schema, name],
  );
  return row ?? null;
}

/** Routines that look like notification dispatch, claim, or device RPCs. */
export async function notificationRoutines(): Promise<CatalogRoutine[]> {
  return sql<CatalogRoutine>(
    `select n.nspname as schema,
            p.proname as name,
            format('%s.%s(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid)) as signature,
            p.prosecdef as prosecdef,
            has_function_privilege('anon', p.oid, 'EXECUTE') as "anonExecute",
            has_function_privilege('authenticated', p.oid, 'EXECUTE') as "authenticatedExecute"
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
      where n.nspname in ('public', 'private')
        and p.proname ~* '(notification|push_subscription|vapid|dispatch_notification)'
        and p.prorettype not in ('trigger'::regtype, 'event_trigger'::regtype)
      order by 1, 2`,
  );
}

/**
 * Skip this test until Agent A's contract tables exist.
 * Vitest records it as skipped (CI stays green on current staging).
 */
export async function skipUnlessNotificationContract(ctx: { skip: (note?: string) => void }): Promise<void> {
  if (!(await notificationContractPresent())) {
    ctx.skip();
  }
}

export async function relationColumns(schema: string, name: string): Promise<Set<string>> {
  const rows = await sql<{ column_name: string }>(
    `select column_name
       from information_schema.columns
      where table_schema = $1 and table_name = $2`,
    [schema, name],
  );
  return new Set(rows.map((r) => r.column_name));
}

/** Skip until every named column exists (avoids treating 42703 as an RLS denial). */
export async function skipUnlessColumns(
  ctx: { skip: (note?: string) => void },
  schema: string,
  name: string,
  required: readonly string[],
): Promise<boolean> {
  const cols = await relationColumns(schema, name);
  if (required.some((col) => !cols.has(col))) {
    ctx.skip();
    return false;
  }
  return true;
}

type WriteResult = { data: unknown; error: { code?: string; message?: string } | null };

export type RlsWriteOp = "insert" | "update" | "delete";

export interface RlsWriteDeniedOptions {
  /** Which statement the client attempted. */
  op: RlsWriteOp;
  /**
   * Privileged (superuser / service-role) read run after the attempt.
   * Return true only when the target row is unchanged, or the forged row was
   * never inserted. A row that is merely invisible to the caller afterward is
   * NOT proof: the write may have committed and then been hidden from
   * `RETURNING` by the SELECT policy.
   */
  verifyUnchanged: () => Promise<boolean> | boolean;
}

/**
 * A cross-user write was refused by privilege or RLS. Not by a missing column,
 * and not merely hidden from the caller afterward.
 *
 * - `42703` / PostgREST schema-cache misses fail the probe.
 * - Any returned row fails the probe (the write landed and is visible).
 * - INSERT must be rejected with `42501` / a row-level-security error. An
 *   error-free empty `RETURNING` fails, even if the row is invisible.
 * - UPDATE / DELETE may be rejected with `42501`, or silently filtered by RLS
 *   (no error, zero rows).
 * - In every case `verifyUnchanged` (a privileged read) must confirm the row
 *   was not written.
 */
export async function expectRlsWriteDenied(
  result: WriteResult,
  why: string,
  opts: RlsWriteDeniedOptions,
): Promise<void> {
  const code = result.error?.code ?? "";
  const message = result.error?.message ?? "";
  expect(
    code !== "42703" && code !== "PGRST204" && !/undefined column|could not find the/i.test(message),
    `${why}: schema mismatch (${code || "ok"} ${message})`.trim(),
  ).toBe(true);
  const rows = Array.isArray(result.data) ? result.data.length : result.data == null ? 0 : 1;
  expect(rows, `${why}: ${opts.op} returned ${rows} row(s); the write landed`).toBe(0);
  if (result.error !== null) {
    const rlsError = code === "42501" || /permission denied|row-level security/i.test(message);
    expect(rlsError, `${why}: expected 42501 / RLS error, got ${code || "error"} ${message}`.trim()).toBe(true);
  } else {
    expect(
      opts.op,
      `${why}: insert returned success with an empty RETURNING; that is not a denial`,
    ).not.toBe("insert");
  }
  expect(await opts.verifyUnchanged(), `${why}: privileged read shows the ${opts.op} was written`).toBe(true);
}

export type PushKeyRow = Record<string, unknown>;

const PUSH_KEY_COLUMN = /endpoint|p256dh|^auth$|auth_secret|auth_key/i;

/**
 * Leaks in one caller's read of a push-subscription table.
 * The caller's own rows (owner column === viewerId) may carry their keys.
 * A key-like column on a row owned by someone else, or by nobody, is a leak,
 * as is any row carrying one of the other user's seeded endpoint/key values.
 */
export function pushKeyLeaks(
  rows: readonly PushKeyRow[],
  viewerId: string,
  other: { endpoint: string; p256dh: string; auth: string },
  ownerColumn = "user_id",
): string[] {
  const problems: string[] = [];
  const secrets = new Set([other.endpoint, other.p256dh, other.auth]);
  for (const row of rows) {
    const owner = typeof row[ownerColumn] === "string" ? (row[ownerColumn] as string) : null;
    const keyCols = Object.keys(row).filter((key) => PUSH_KEY_COLUMN.test(key));
    if (Object.values(row).some((v) => typeof v === "string" && secrets.has(v))) {
      problems.push(`row owned by ${owner ?? "nobody"} exposes another user's endpoint or key`);
    }
    if (keyCols.length > 0 && owner !== viewerId) {
      problems.push(`key columns [${keyCols.join(", ")}] on a row owned by ${owner ?? "nobody"}`);
    }
  }
  return problems;
}

/** In-memory product email/push capture. Distinct from Auth `outbox()`. */
export interface CapturedEmail {
  to: string;
  eventId: string;
  idempotencyKey: string;
  template: string;
  /** Must stay generic — no names, addresses, prices, or message excerpts. */
  subject: string;
  text: string;
}

export interface CapturedPush {
  subscriptionId: string;
  endpoint: string;
  eventId: string;
  /** Lock-screen body; must be generic. */
  body: string;
}

export function createNotificationCapture() {
  const email: CapturedEmail[] = [];
  const push: CapturedPush[] = [];
  return {
    email,
    push,
    async sendEmail(row: CapturedEmail) {
      email.push(row);
    },
    async sendPush(row: CapturedPush) {
      push.push(row);
    },
    reset() {
      email.length = 0;
      push.length = 0;
    },
  };
}

const PII_FIXTURES = /Maple Court|Tina|Rae Renter|On my way|password|Bearer /i;
const STREET_ADDRESS =
  /\b\d{1,5}\s+[A-Za-z][A-Za-z.'-]*(?:\s+[A-Za-z][A-Za-z.'-]*)*\s+(?:street|st\.?|avenue|ave\.?|road|rd\.?|court|ct\.?|lane|ln\.?|drive|dr\.?|blvd\.?|way|place|pl\.?)\b/i;
const CHAT_EXCERPT = /\bwrote\s*:|[“"][^”"]{8,}[”"]/;
const CURRENCY = /\$\s*\d|\b\d+\.\d{2}\b/;

/** Generic lock-screen / email copy must not leak tenant, address, price, or chat. */
export function assertGenericNotificationCopy(text: string): void {
  if (PII_FIXTURES.test(text) || STREET_ADDRESS.test(text) || CHAT_EXCERPT.test(text) || CURRENCY.test(text)) {
    throw new Error(`notification copy is not generic: ${text.slice(0, 180)}`);
  }
}
