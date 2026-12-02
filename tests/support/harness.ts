/**
 * Shared helpers for requirement + workflow tests.
 *
 * Two ways to act as a user:
 *   - `signInApp("tenant")` signs the APP'S OWN Supabase client in, so calls into
 *     src/client/lib/data.ts run exactly as they do in the browser.
 *   - `clientFor("tenant")` returns a separate signed-in client for checking what
 *     the database itself allows (RLS), independent of the app's code.
 */
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { expect } from "vitest";
import { supabase as appClient } from "@/lib/supabase";
import { ANON_KEY, SERVICE_ROLE_KEY } from "../emulator/jwt";
import type { Mail } from "../emulator/auth";
import { PASSWORD, PERSONAS, WORKER_TRADES, type PersonaKey, type World } from "../emulator/seed";
import { EMULATOR_URL } from "./ports";

export { PASSWORD, PERSONAS, WORKER_TRADES };
export type { PersonaKey, World };

/** A refusal from the emulator's control plane; `code` is the Postgres SQLSTATE when the database refused. */
export class EmulatorError extends Error {
  constructor(
    message: string,
    readonly code: string | null,
  ) {
    super(message);
    this.name = "EmulatorError";
  }
}

async function control<T>(route: string, init?: { method?: string; body?: unknown }): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${EMULATOR_URL}/__emulator${route}`, {
      method: init?.method ?? "GET",
      headers: { "content-type": "application/json" },
      body: init?.body === undefined ? undefined : JSON.stringify(init.body),
    });
  } catch (cause) {
    // The unit group is pointed at an address that cannot answer (vitest.config.ts).
    throw new Error(
      `Could not reach the test emulator at ${EMULATOR_URL}. Only the "db" test group has one: ` +
        `put this file in a db folder or name it *.db.test.ts (see vitest.config.ts).`,
      { cause },
    );
  }
  const json = (await res.json()) as T & { message?: string; code?: string | null };
  if (!res.ok) throw new EmulatorError(`emulator ${route}: ${json.message ?? res.status}`, json.code ?? null);
  return json;
}

export interface ResetWorldOptions {
  /** Approve the `admin2` login as a second admin (it is seeded suspended otherwise). */
  secondAdmin?: boolean;
  /** Give worker / worker2 / worker3 their trades (WORKER_TRADES); otherwise every Staff.services is empty. */
  trades?: boolean;
}

/** Wipe the database and load the standard test world (see tests/emulator/seed.ts). */
export async function resetWorld(opts: ResetWorldOptions = {}): Promise<World> {
  await appClient.auth.signOut({ scope: "local" });
  const { world } = await control<{ world: World }>("/reset", {
    method: "POST",
    body: { seed: true, secondAdmin: opts.secondAdmin === true, trades: opts.trades === true },
  });
  return world;
}

/**
 * Turn the seeded `admin2` login into a second approved admin, in the current
 * world. (The standard world keeps exactly one approved admin.)
 */
export async function approveSecondAdmin(): Promise<void> {
  await sql(
    `update public.user_roles set account_status = 'approved'
      where user_id = (select id from auth.users where email = $1) and role = 'admin'`,
    [PERSONAS.admin2.email],
  );
}

/** Superuser SQL — the equivalent of the Supabase SQL editor. For fixtures and assertions only. */
export async function sql<T = Record<string, unknown>>(query: string, params: unknown[] = []): Promise<T[]> {
  const { rows } = await control<{ rows: T[] }>("/sql", { method: "POST", body: { query, params } });
  return rows;
}

/**
 * Raw SQL as a signed-in persona (or `"anon"`): one statement, in a transaction
 * with `role = authenticated` (or `anon`) and the persona's JWT claims, exactly
 * as PostgREST runs a request, so RLS, column grants and security_invoker views
 * apply. Use it to probe joins and views the REST emulator cannot express
 * (EMU001). Throws `EmulatorError` (with the SQLSTATE in `code`) when refused.
 *
 * `rollback: true` undoes any write after reading the result.
 */
export async function sqlAs<T = Record<string, unknown>>(
  persona: PersonaKey | "anon" | { email: string },
  query: string,
  params: unknown[] = [],
  opts: { rollback?: boolean } = {},
): Promise<T[]> {
  const who =
    persona === "anon"
      ? { anon: true }
      : { email: typeof persona === "string" ? PERSONAS[persona].email : persona.email };
  const { rows } = await control<{ rows: T[] }>("/sql-as", {
    method: "POST",
    body: { ...who, query, params, rollback: opts.rollback === true },
  });
  return rows;
}

/** Emails the auth layer "sent" (sign-up confirmation, password recovery). */
export async function outbox(): Promise<Mail[]> {
  return (await control<{ mail: Mail[] }>("/outbox")).mail;
}

export async function setAutoconfirm(autoconfirm: boolean): Promise<void> {
  await control("/config", { method: "POST", body: { autoconfirm } });
}

function freshClient(key: string): SupabaseClient {
  return createClient(EMULATOR_URL, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** Not signed in at all (only the public anon key). */
export function anonClient(): SupabaseClient {
  return freshClient(ANON_KEY);
}

/** Bypasses RLS. Stands in for the website backend / an operator; the portal never has this key. */
export function serviceClient(): SupabaseClient {
  return freshClient(SERVICE_ROLE_KEY);
}

export async function clientForLogin(email: string, password = PASSWORD): Promise<SupabaseClient> {
  const client = freshClient(ANON_KEY);
  const { error } = await client.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`sign-in failed for ${email}: ${error.message}`);
  return client;
}

export function clientFor(persona: PersonaKey): Promise<SupabaseClient> {
  return clientForLogin(PERSONAS[persona].email);
}

/** Sign the app's own client in as a persona; data-layer calls then run as that user. */
export async function signInApp(persona: PersonaKey | { email: string; password?: string }): Promise<void> {
  const email = typeof persona === "string" ? PERSONAS[persona].email : persona.email;
  const password = typeof persona === "string" ? PASSWORD : (persona.password ?? PASSWORD);
  await appClient.auth.signOut({ scope: "local" });
  const { error } = await appClient.auth.signInWithPassword({ email, password });
  if (error) throw new Error(`sign-in failed for ${email}: ${error.message}`);
}

export async function signOutApp(): Promise<void> {
  await appClient.auth.signOut({ scope: "local" });
}

/** Follow an emailed link (sign-up confirmation / recovery) and return the session it grants. */
export async function followMailLink(link: string): Promise<{ access_token: string; refresh_token: string; type: string }> {
  const res = await fetch(link, { redirect: "manual" });
  const location = res.headers.get("location") ?? "";
  const hash = new URLSearchParams(location.split("#")[1] ?? "");
  const access_token = hash.get("access_token");
  if (!access_token) throw new Error(`mail link did not grant a session: ${location}`);
  return { access_token, refresh_token: hash.get("refresh_token") ?? "", type: hash.get("type") ?? "" };
}

type Result = { data: unknown; error: { message: string; code?: string } | null };

/**
 * A write/read was refused. Postgres refuses in two shapes: an error, or (for
 * RLS-filtered UPDATE/DELETE/SELECT) silently touching zero rows.
 */
export function expectDenied(result: Result, why?: string): void {
  const rows = Array.isArray(result.data) ? result.data.length : result.data == null ? 0 : 1;
  expect(result.error !== null || rows === 0, why ?? "expected the database to refuse this").toBe(true);
}

export function expectOk<T extends Result>(result: T, why?: string): NonNullable<T["data"]> {
  expect(result.error, `${why ?? "expected success"}: ${result.error?.message ?? ""}`).toBeNull();
  return result.data as NonNullable<T["data"]>;
}

/** A tiny valid PNG, for photo uploads. */
export function pngFile(name = "photo.png"): File {
  const bytes = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
    "base64",
  );
  return new File([bytes], name, { type: "image/png" });
}

export function pdfFile(name = "lease.pdf"): File {
  return new File([Buffer.from("%PDF-1.4\n% test document\n")], name, { type: "application/pdf" });
}

export function tomorrow(): string {
  return new Date(Date.now() + 24 * 3600 * 1000).toISOString().slice(0, 10);
}
