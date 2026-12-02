import type { ClaimedDelivery } from "./types.ts";

const BACKOFF_MS = [15_000, 60_000, 4 * 60_000, 15 * 60_000, 45 * 60_000, 2 * 60 * 60_000, 6 * 60 * 60_000];

export function nextBackoffMs(attemptCount: number, jitterRatio = 0.2, random = Math.random): number {
  const index = Math.max(0, Math.min(BACKOFF_MS.length - 1, attemptCount - 1));
  const base = BACKOFF_MS[index] ?? BACKOFF_MS[BACKOFF_MS.length - 1];
  const jitter = base * jitterRatio * (random() * 2 - 1);
  return Math.max(1_000, Math.round(base + jitter));
}

export function nextAttemptAt(
  nowMs: number,
  attemptCount: number,
  retryAfterSeconds: number | null,
  random = Math.random,
): Date {
  if (retryAfterSeconds != null && retryAfterSeconds > 0) {
    return new Date(nowMs + retryAfterSeconds * 1000);
  }
  return new Date(nowMs + nextBackoffMs(attemptCount, 0.2, random));
}

export function idempotencyWindowExpired(
  item: ClaimedDelivery,
  nowMs: number,
  ttlMs: number,
): boolean {
  const start = item.firstAttemptAt ? Date.parse(item.firstAttemptAt) : nowMs;
  if (!Number.isFinite(start)) return false;
  return nowMs - start >= ttlMs;
}

export function shouldDeadLetter(attemptCount: number, maxAttempts: number): boolean {
  // Claim increments attempts before the worker sees the row, so the Nth
  // send is attemptCount === maxAttempts. Dead-letter only after that send.
  return attemptCount > maxAttempts;
}

export function parseRetryAfter(header: string | null, fallbackSeconds: number | null = null): number | null {
  if (!header) return fallbackSeconds;
  const asInt = Number(header);
  if (Number.isFinite(asInt) && asInt >= 0) return Math.min(asInt, 24 * 60 * 60);
  const asDate = Date.parse(header);
  if (Number.isFinite(asDate)) {
    const seconds = Math.ceil((asDate - Date.now()) / 1000);
    return seconds > 0 ? Math.min(seconds, 24 * 60 * 60) : 1;
  }
  return fallbackSeconds;
}

/**
 * Resend error names that describe the sending account or its configuration
 * (API key, sender domain, region), not the one message being sent. Resend
 * returns several of these as 422. Treating them as permanent would ack every
 * queued email `permanent_failed` after a key rotation or a bad RESEND_FROM.
 */
const RESEND_CONFIG_ERROR_NAMES = new Set([
  "missing_api_key",
  "invalid_api_key",
  "restricted_api_key",
  "invalid_from_address",
  "invalid_access",
  "invalid_region",
]);

export function classifyHttpStatus(status: number, channel: "email" | "push", providerErrorName?: string | null): {
  outcome: "accepted" | "retryable" | "permanent_failed";
  revokeSubscription: boolean;
} {
  if (status >= 200 && status < 300) return { outcome: "accepted", revokeSubscription: false };
  if (channel === "push" && (status === 404 || status === 410)) {
    return { outcome: "permanent_failed", revokeSubscription: true };
  }
  if (status === 429 || status >= 500) return { outcome: "retryable", revokeSubscription: false };
  if (status === 408) return { outcome: "retryable", revokeSubscription: false };
  if (channel === "email" && status === 409) {
    // Concurrent request with the same Idempotency-Key: the other send owns it.
    return { outcome: "retryable", revokeSubscription: false };
  }
  if (channel === "email" && isEmailProviderAuthFailure(status, providerErrorName)) {
    return { outcome: "retryable", revokeSubscription: false };
  }
  // Other 4xx (including a 422 for a bad recipient or field) is about this message.
  return { outcome: "permanent_failed", revokeSubscription: false };
}

/**
 * Account-level email failure: a rejected/rotated API key (401/403) or a
 * Resend 422 whose error name is a configuration problem. These retry with
 * EMAIL_AUTH_BACKOFF_SECONDS, abort the rest of the batch and set
 * summary.error. They do not retry forever: each claim still counts an
 * attempt, so a row dead-letters once it passes maxAttempts.
 */
export function isEmailProviderAuthFailure(
  status: number | null | undefined,
  providerErrorName?: string | null,
): boolean {
  if (status === 401 || status === 403) return true;
  return status === 422 && !!providerErrorName && RESEND_CONFIG_ERROR_NAMES.has(providerErrorName.toLowerCase());
}

export const EMAIL_AUTH_BACKOFF_SECONDS = 15 * 60;

export function isKeyFormatError(message: string): boolean {
  return /key must be|invalid key|malformed|DataError|p256dh|VAPID/i.test(message);
}

export function sanitizeError(message: string | null | undefined, max = 180): string | null {
  if (!message) return null;
  return message.replace(/\s+/g, " ").trim().slice(0, max) || null;
}
