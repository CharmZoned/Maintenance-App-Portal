import type { ChannelMode, DeliveryControls, ProcessorConfig } from "./types.ts";

const CHANNEL_MODES = new Set<ChannelMode>(["off", "capture", "allowlist", "live"]);

export function parseChannelMode(raw: string | undefined | null): ChannelMode {
  const value = raw?.trim().toLowerCase();
  if (value && CHANNEL_MODES.has(value as ChannelMode)) return value as ChannelMode;
  // Live email/push to real customers is never the default.
  return "capture";
}

export function parseCsv(raw: string | undefined | null): string[] {
  if (!raw) return [];
  return raw
    .split(/[, \n]+/)
    .map((part) => part.trim().toLowerCase())
    .filter((part) => part.length > 0);
}

export function parsePositiveInt(raw: string | undefined | null, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

export function envOf(source: Record<string, string | undefined>): ProcessorConfig {
  return {
    workerId: source.NOTIFICATION_WORKER_ID?.trim() || "dispatch-notifications",
    workerSecret: source.NOTIFICATION_WORKER_SECRET?.trim() || "",
    batchLimit: parsePositiveInt(source.NOTIFICATION_BATCH_LIMIT, 25),
    leaseSeconds: parsePositiveInt(source.NOTIFICATION_LEASE_SECONDS, 45),
    maxAttempts: parsePositiveInt(source.NOTIFICATION_MAX_ATTEMPTS, 8),
    idempotencyTtlMs: parsePositiveInt(source.NOTIFICATION_IDEMPOTENCY_TTL_MS, 23 * 60 * 60 * 1000),
    messageEmailDelayMs: parsePositiveInt(source.NOTIFICATION_MESSAGE_EMAIL_DELAY_MS, 2_000),
    portalOrigin: (source.NOTIFICATION_PORTAL_ORIGIN || source.PORTAL_ORIGIN || "").replace(/\/+$/, ""),
    emailMode: parseChannelMode(source.NOTIFICATION_EMAIL_MODE),
    pushMode: parseChannelMode(source.NOTIFICATION_PUSH_MODE),
    emailAllowlist: parseCsv(source.NOTIFICATION_EMAIL_ALLOWLIST),
    pushAllowlistUserIds: parseCsv(source.NOTIFICATION_PUSH_ALLOWLIST),
    resendApiKey: source.RESEND_API_KEY?.trim() || null,
    resendFrom: source.RESEND_FROM_EMAIL?.trim() || null,
    vapidPublicKey: source.VAPID_PUBLIC_KEY?.trim() || null,
    vapidPrivateKey: source.VAPID_PRIVATE_KEY?.trim() || null,
    vapidSubject: source.VAPID_SUBJECT?.trim() || null,
  };
}

export function mergeControls(env: ProcessorConfig, db: DeliveryControls): {
  emailMode: ChannelMode;
  pushMode: ChannelMode;
  emailAllowlist: string[];
  pushAllowlistUserIds: string[];
} {
  const emailAllowlist = unique([...env.emailAllowlist, ...db.emailAllowlist.map((e) => e.trim().toLowerCase())]);
  const pushAllowlistUserIds = unique([
    ...env.pushAllowlistUserIds,
    ...db.pushAllowlistUserIds.map((id) => id.trim().toLowerCase()),
  ]);
  return {
    emailMode: gateLiveMode(env.emailMode, db.emailLive),
    pushMode: gateLiveMode(env.pushMode, db.pushLive),
    emailAllowlist,
    pushAllowlistUserIds,
  };
}

/**
 * Independent channel kill switch: env live is not enough. The database flag
 * defaults false, so development / staging never open live customer sends
 * until an operator explicitly flips both gates.
 */
export function gateLiveMode(envMode: ChannelMode, dbLive: boolean): ChannelMode {
  if (envMode === "live" && !dbLive) return "capture";
  if (envMode === "allowlist" && !dbLive) return "capture";
  return envMode;
}

export function emailIsAllowlisted(email: string | null, allowlist: string[]): boolean {
  if (!email) return false;
  return allowlist.includes(email.trim().toLowerCase());
}

export function userIsAllowlisted(userId: string, allowlist: string[]): boolean {
  return allowlist.includes(userId.trim().toLowerCase());
}

function unique(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}
