/**
 * Shared helpers for the W3 notification suites (w3-notify*.test.ts): personas, the v2
 * workflow steps (as in w2-workflow.test.ts), and readers for NotificationRecipients.
 * Not a test file.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { expect } from "vitest";
import * as data from "@/lib/data";
import { clientFor, pngFile, resetWorld, signInApp, signOutApp, sql, type World } from "../support/harness";

export type Persona =
  | "admin" | "admin2" | "worker" | "worker2" | "worker3" | "tenant" | "tenant2" | "landlord" | "landlord2";
export const PERSONA_LIST: Persona[] = [
  "admin", "admin2", "worker", "worker2", "worker3", "tenant", "tenant2", "landlord", "landlord2",
];
type RpcError = { code: string; hint: string | null; message: string };
type RpcResult = { data: any; error: RpcError | null };
export type Envelope = { request_id: number; row_version: number; work_stage: string; result: Record<string, any> };

export interface Kit {
  world: World;
  clients: Record<Persona, SupabaseClient>;
}

export const kit = {} as Kit;

export async function setupKit(): Promise<void> {
  kit.world = await resetWorld({ trades: true });
  kit.clients = {} as Record<Persona, SupabaseClient>;
  for (const p of PERSONA_LIST) kit.clients[p] = await clientFor(p);
}

export async function setSwitch(on: boolean): Promise<void> {
  await sql(
    `insert into public."Settings" (key, value) values ('maintenance_workflow_v2_enabled', $1)
     on conflict (key) do update set value = excluded.value`,
    [on ? "true" : "false"],
  );
}

/** Settings.notifications_email_enabled (default off: no email outbox rows at all). */
export async function setEmailSwitch(on: boolean): Promise<void> {
  await sql(
    `insert into public."Settings" (key, value) values ('notifications_email_enabled', $1)
     on conflict (key) do update set value = excluded.value`,
    [on ? "true" : "false"],
  );
}

export async function rpc(p: Persona, fn: string, args: Record<string, unknown> = {}): Promise<RpcResult> {
  return (await kit.clients[p].rpc(fn, args)) as RpcResult;
}

export async function rowVersion(id: number): Promise<number> {
  return Number((await sql<{ v: number }>(`select row_version as v from public."MaintenanceRequests" where id = $1`, [id]))[0].v);
}

export async function ok(
  p: Persona,
  fn: string,
  requestId: number,
  args: Record<string, unknown>,
  opts: { key?: string } = {},
): Promise<Envelope> {
  const res = await rpc(p, fn, {
    ...args,
    p_expected_version: await rowVersion(requestId),
    p_idempotency_key: opts.key ?? randomUUID(),
  });
  expect(res.error, `${p} ${fn}: ${res.error?.message} (${res.error?.code}/${res.error?.hint})`).toBeNull();
  return res.data as Envelope;
}

export async function newRequest(
  title: string,
  opts: { unit?: "a" | "b"; priority?: string } = {},
): Promise<number> {
  const unit = opts.unit ?? "a";
  const [row] = await sql<{ id: string }>(
    `insert into public."MaintenanceRequests"
       (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter, priority)
     values ($1, $2, $3, $4, 'Details from the tenant.', 'Plumbing', true, $5) returning id`,
    [
      unit === "a" ? kit.world.units.a.id : kit.world.units.b.id,
      kit.world.property.id,
      unit === "a" ? kit.world.tenants.tenant.id : kit.world.tenants.tenant2.id,
      title,
      opts.priority ?? "Normal",
    ],
  );
  return Number(row.id);
}

export const LABOR = (cents: number) => [{ kind: "labor", description: "Fix the leak", amount_cents: cents }];

export async function offer(id: number, staff: number, cents = 20000, bps = 2000): Promise<{ version_id: number; offer_id: number }> {
  const env = await ok("admin", "mr_create_offer", id, {
    p_request_id: id, p_staff_id: staff, p_lines: LABOR(cents), p_markup_bps: bps, p_markup_flat_cents: null,
    p_landlord_override_cents: null, p_note: null, p_scope_worker: "Fix the kitchen leak",
    p_scope_landlord: "Kitchen leak repair", p_expires_at: null,
  });
  return env.result as { version_id: number; offer_id: number };
}

export async function approvalId(id: number): Promise<number> {
  const [row] = await sql<{ id: string }>(
    `select id from public."LandlordApprovals" where request_id = $1 order by id desc limit 1`, [id]);
  return Number(row.id);
}

export async function toAuthorized(id: number, cents = 20000): Promise<{ version_id: number; offer_id: number }> {
  await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
  const o = await offer(id, kit.world.staff.worker.id, cents);
  await ok("worker", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
  await ok("landlord", "mr_landlord_decide", id, { p_approval_id: await approvalId(id), p_decision: "approve", p_note: null, p_target_cents: null });
  return o;
}

export function tomorrow9(): Date {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  d.setUTCHours(13, 0, 0, 0);
  return d;
}

export async function schedule(id: number): Promise<Envelope> {
  const start = tomorrow9();
  return ok("admin", "mr_schedule_visit", id, {
    p_request_id: id, p_window_start: start.toISOString(), p_window_end: new Date(start.getTime() + 4 * 3600 * 1000).toISOString(),
  });
}

export async function toInProgress(id: number, cents = 20000): Promise<void> {
  await toAuthorized(id, cents);
  await schedule(id);
  await ok("worker", "mr_start_work", id, { p_request_id: id });
}

export async function complete(id: number): Promise<Envelope> {
  await signInApp("worker");
  await data.uploadMaintenancePhoto(id, pngFile("done.png"));
  await signOutApp();
  return ok("worker", "mr_mark_work_complete", id, { p_request_id: id, p_notes: "Replaced the trap and tested.", p_final_lines: null });
}

// ── Reading notifications ──────────────────────────────────────────

export interface NoteRow {
  id: number;
  persona: Persona;
  audience: string;
  kind: string;
  title: string;
  body: string;
  href: string | null;
  read_at: string | null;
  event_id: number | null;
}

const personaOf = (email: string) => email.split("@")[0] as Persona;

/** Recipient rows of the latest event of a type on a request (by persona). */
export async function notesFor(requestId: number, eventType: string): Promise<NoteRow[]> {
  const rows = await sql<NoteRow & { email: string }>(
    `select r.id::int as id, u.email, r.audience, r.kind, r.title, r.body, r.href, r.read_at, r.event_id::int as event_id
       from public."NotificationRecipients" r join auth.users u on u.id = r.user_id
      where r.event_id = (select max(e.id) from public."MaintenanceWorkflowEvents" e
                           where e.request_id = $1 and e.event_type = $2)
      order by u.email`,
    [requestId, eventType],
  );
  return rows.map((r) => ({ ...r, persona: personaOf(r.email) }));
}

/** Rows with no workflow event (request submitted), for one request. */
export async function submittedNotes(requestId: number): Promise<NoteRow[]> {
  const rows = await sql<NoteRow & { email: string }>(
    `select r.id::int as id, u.email, r.audience, r.kind, r.title, r.body, r.href, r.read_at, r.event_id
       from public."NotificationRecipients" r join auth.users u on u.id = r.user_id
      where r.dedupe_key = $1 order by u.email`,
    [`submitted:${requestId}`],
  );
  return rows.map((r) => ({ ...r, persona: personaOf(r.email) }));
}

/** Exactly these personas got the latest `eventType` event on `requestId`, with these kinds. */
export async function expectRecipients(
  requestId: number,
  eventType: string,
  want: Partial<Record<Persona, string>>,
): Promise<NoteRow[]> {
  const rows = await notesFor(requestId, eventType);
  const got = Object.fromEntries(rows.map((r) => [r.persona, r.kind]));
  expect(got, `recipients of ${eventType} on request ${requestId}`).toEqual(want);
  for (const r of rows) expect(r.href).toBe(`/maintenance/${requestId}`);
  return rows;
}

export const money = (cents: number) =>
  `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export const TENANT_FORBIDDEN = /\$|dollar|usd|price|landlord|owner|approv/i;

/** Every "$1,234.56" in a text, as cents. */
export function amountsIn(text: string): number[] {
  return [...text.matchAll(/\$([\d,]+\.\d{2})/g)].map((m) => Math.round(Number(m[1].replace(/,/g, "")) * 100));
}
