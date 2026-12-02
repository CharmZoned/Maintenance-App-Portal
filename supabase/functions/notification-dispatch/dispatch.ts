/**
 * The pure part of the notification email dispatcher (no Deno, no network), so it can be
 * unit tested from vitest (tests/unit/notification-dispatch.test.ts). index.ts wires it to
 * Supabase and fetch.
 *
 * Contract §2.4 / decision #26: email is a paid service that is not approved yet, so the
 * dispatcher ships DARK. Without RESEND_API_KEY every claimed row is marked `skipped`; it is
 * never sent. The function is not deployed and is not declared in supabase/config.toml.
 */

/** One row as public.notification_claim_deliveries returns it. */
export interface ClaimedDelivery {
  delivery_id: number;
  recipient_id: number;
  to_email: string | null;
  title: string;
  body: string;
  href: string | null;
  idempotency_key: string;
  attempts: number;
}

export interface DispatchConfig {
  /** RESEND_API_KEY. Unset or blank: nothing is sent, every row is skipped. */
  apiKey?: string | null;
  /** NOTIFICATION_FROM_EMAIL, e.g. "Landlord Gopher <notifications@example.com>". Required to send. */
  from?: string | null;
  /** PORTAL_BASE_URL, used to turn the row's href into a link. Optional. */
  portalBaseUrl?: string | null;
}

/** The outcome public.notification_finish_delivery records. */
export type Outcome = "sent" | "skipped" | "failed" | "retry";

export interface SendRequest {
  url: string;
  init: { method: "POST"; headers: Record<string, string>; body: string };
}

export type Plan =
  | { action: "skip"; reason: "email_disabled" | "no_sender" | "no_address" }
  | { action: "send"; request: SendRequest };

export const RESEND_URL = "https://api.resend.com/emails";
/** Attempts after which a temporary failure becomes final (the RPC also caps at 8). */
export const MAX_ATTEMPTS = 8;

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;

function linkFor(href: string | null, base: string | null | undefined): string | null {
  if (!href || !base?.trim()) return null;
  try {
    return new URL(href, base.trim()).toString();
  } catch {
    return null;
  }
}

/** What to do with one claimed row. Pure. */
export function planDelivery(row: ClaimedDelivery, config: DispatchConfig): Plan {
  if (!config.apiKey?.trim()) return { action: "skip", reason: "email_disabled" };
  if (!config.from?.trim()) return { action: "skip", reason: "no_sender" };
  const to = row.to_email?.trim() ?? "";
  if (!EMAIL.test(to)) return { action: "skip", reason: "no_address" };

  const link = linkFor(row.href, config.portalBaseUrl);
  const text = [row.body, link ? `\nOpen it: ${link}` : null, "\n— Landlord Gopher"].filter(Boolean).join("\n");
  return {
    action: "send",
    request: {
      url: RESEND_URL,
      init: {
        method: "POST",
        headers: {
          Authorization: `Bearer ${config.apiKey.trim()}`,
          "Content-Type": "application/json",
          // The provider drops a second send with the same key (a retry after a lost reply).
          "Idempotency-Key": row.idempotency_key,
        },
        body: JSON.stringify({ from: config.from.trim(), to: [to], subject: row.title, text }),
      },
    },
  };
}

/**
 * Turn the provider's answer into an outcome. 2xx → sent; 429 / 5xx / network error →
 * retry (failed once attempts reach MAX_ATTEMPTS); any other 4xx → failed (it will not
 * get better by retrying).
 */
export function outcomeFor(
  response: { status: number } | null,
  attempts: number,
): Exclude<Outcome, "skipped"> {
  if (response && response.status >= 200 && response.status < 300) return "sent";
  const temporary = response == null || response.status === 429 || response.status >= 500;
  if (!temporary) return "failed";
  return attempts >= MAX_ATTEMPTS ? "failed" : "retry";
}

/** A short, secret-free error for last_error (≤ 200 chars). */
export function errorText(input: unknown): string {
  const raw = input instanceof Error ? input.message : String(input ?? "");
  return raw.replace(/Bearer\s+\S+/gi, "Bearer ***").replace(/re_[A-Za-z0-9_]+/g, "re_***").slice(0, 200);
}

export interface DispatchDeps {
  claim(limit: number): Promise<ClaimedDelivery[]>;
  finish(id: number, outcome: Outcome, providerId: string | null, error: string | null): Promise<void>;
  send(request: SendRequest): Promise<{ status: number; id: string | null; error: string | null }>;
}

export interface DispatchSummary {
  claimed: number;
  sent: number;
  skipped: number;
  failed: number;
  retry: number;
}

/** One batch: claim, plan, send or skip, record. Never throws for a single row. */
export async function dispatchBatch(deps: DispatchDeps, config: DispatchConfig, limit = 25): Promise<DispatchSummary> {
  const rows = await deps.claim(limit);
  const summary: DispatchSummary = { claimed: rows.length, sent: 0, skipped: 0, failed: 0, retry: 0 };
  for (const row of rows) {
    const plan = planDelivery(row, config);
    if (plan.action === "skip") {
      await deps.finish(row.delivery_id, "skipped", null, plan.reason);
      summary.skipped += 1;
      continue;
    }
    let outcome: Exclude<Outcome, "skipped">;
    let providerId: string | null = null;
    let error: string | null = null;
    try {
      const res = await deps.send(plan.request);
      outcome = outcomeFor(res, row.attempts);
      providerId = res.id;
      error = outcome === "sent" ? null : errorText(res.error ?? `HTTP ${res.status}`);
    } catch (err) {
      outcome = outcomeFor(null, row.attempts);
      error = errorText(err);
    }
    await deps.finish(row.delivery_id, outcome, providerId, error);
    summary[outcome] += 1;
  }
  return summary;
}
