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

export function classifyHttpStatus(status: number, channel: "email" | "push"): {
  outcome: "accepted" | "retryable" | "permanent_failed";
  revokeSubscription: boolean;
} {
  if (status >= 200 && status < 300) return { outcome: "accepted", revokeSubscription: false };
  if (channel === "push" && (status === 404 || status === 410)) {
    return { outcome: "permanent_failed", revokeSubscription: true };
  }
  if (status === 429 || status >= 500) return { outcome: "retryable", revokeSubscription: false };
  if (status === 408) return { outcome: "retryable", revokeSubscription: false };
  if (channel === "email" && (status === 401 || status === 403 || status === 409)) {
    return { outcome: "retryable", revokeSubscription: false };
  }
  return { outcome: "permanent_failed", revokeSubscription: false };
}

export function isEmailProviderAuthFailure(status: number | null | undefined): boolean {
  return status === 401 || status === 403;
}

export const EMAIL_AUTH_BACKOFF_SECONDS = 15 * 60;

export function isKeyFormatError(message: string): boolean {
  return /key must be|invalid key|malformed|DataError|p256dh|VAPID/i.test(message);
}

export function sanitizeError(message: string | null | undefined, max = 180): string | null {
  if (!message) return null;
  return message.replace(/\s+/g, " ").trim().slice(0, max) || null;
}
