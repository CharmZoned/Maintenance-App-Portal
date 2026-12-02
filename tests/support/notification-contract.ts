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

const PII_IN_PAYLOAD = /(Maple Court|Tina|Rae Renter|\$\d|\d+\.\d{2}|On my way|password|Bearer )/i;

/** Generic lock-screen / email copy must not leak tenant, address, price, or chat. */
export function assertGenericNotificationCopy(text: string): void {
  if (PII_IN_PAYLOAD.test(text)) {
    throw new Error(`notification copy is not generic: ${text.slice(0, 180)}`);
  }
}
