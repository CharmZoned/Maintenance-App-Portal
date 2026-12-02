/**
 * Frozen delivery contract for Agent C processors and Agent A RPCs.
 * Agent A owns event capture, recipient authorization, and claim SQL.
 * Agent C owns adapters, retries, kill switches, and the Edge worker.
 */

export const NOTIFICATION_CHANNELS = ["email", "push"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_EVENT_TYPES = [
  "request.created",
  "request.assigned",
  "visit.scheduled",
  "visit.rescheduled",
  "work.started",
  "work.completed",
  "request.reopened",
  "request.released",
  "request.urgent",
  "office.message",
  "request.message",
] as const;
export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];

export const DELIVERY_OUTCOMES = [
  "accepted",
  "captured",
  "suppressed",
  "retryable",
  "permanent_failed",
  "quarantined",
  "dead_letter",
] as const;
export type DeliveryOutcome = (typeof DELIVERY_OUTCOMES)[number];

export const CHANNEL_MODES = ["off", "capture", "allowlist", "live"] as const;
export type ChannelMode = (typeof CHANNEL_MODES)[number];

export type PushSubscriptionTarget = {
  subscriptionId: string;
  endpoint: string;
  p256dh: string;
  auth: string;
  vapidKeyVersion: string | null;
  revoked: boolean;
};

export type ClaimedDelivery = {
  deliveryId: string;
  /** Push child target. Null for email (one delivery row per recipient/channel). */
  targetId: string | null;
  eventId: string;
  eventType: NotificationEventType | string;
  eventVersion: number;
  channel: NotificationChannel;
  recipientUserId: string;
  recipientEmail: string | null;
  /** Allowlisted relative path such as `/maintenance/12` or `/messages?thread=office:7`. */
  destinationPath: string;
  createdAt: string;
  attemptCount: number;
  firstAttemptAt: string | null;
  /** Worker id that holds the current lease. Set by claim; ack/retry must match. */
  claimedBy?: string | null;
  idempotencyKey: string;
  subscription: PushSubscriptionTarget | null;
  conversationKey: string | null;
  actorUserId: string | null;
};

export type RecheckResult = {
  authorized: boolean;
  preferenceEnabled: boolean;
  accountApproved: boolean;
  conversationRead: boolean;
  recipientEmail: string | null;
  subscription: PushSubscriptionTarget | null;
  suppressionReason: string | null;
};

export type DeliveryControls = {
  emailLive: boolean;
  pushLive: boolean;
  emailAllowlist: string[];
  pushAllowlistUserIds: string[];
};

export type ProcessorConfig = {
  workerId: string;
  workerSecret: string;
  batchLimit: number;
  leaseSeconds: number;
  maxAttempts: number;
  /** Resend stores idempotency keys for 24h; quarantine before that window ends. */
  idempotencyTtlMs: number;
  messageEmailDelayMs: number;
  portalOrigin: string;
  emailMode: ChannelMode;
  pushMode: ChannelMode;
  emailAllowlist: string[];
  pushAllowlistUserIds: string[];
  resendApiKey: string | null;
  resendFrom: string | null;
  vapidPublicKey: string | null;
  vapidPrivateKey: string | null;
  vapidSubject: string | null;
};

export type TransportResult = {
  outcome: "accepted" | "retryable" | "permanent_failed";
  providerId: string | null;
  statusCode: number | null;
  retryAfterSeconds: number | null;
  error: string | null;
  /** Capture/allowlist adapters set this so ops can tell a send never left the worker. */
  captured: boolean;
  revokeSubscription?: boolean;
  /** Provider error code (Resend `name`, e.g. `invalid_from_address`), when the response had one. */
  providerErrorName?: string | null;
};

export type EmailMessage = {
  to: string;
  subject: string;
  text: string;
  html: string;
  idempotencyKey: string;
  tags: Record<string, string>;
};

export type PushMessage = {
  endpoint: string;
  p256dh: string;
  auth: string;
  ttlSeconds: number;
  urgency: "very-low" | "low" | "normal" | "high";
  topic: string;
  body: Uint8Array;
};

export type EmailTransport = {
  send(message: EmailMessage): Promise<TransportResult>;
};

export type PushTransport = {
  send(message: PushMessage): Promise<TransportResult>;
};

/** A claimed row that could not be parsed. It never reaches processOne. */
export type ClaimRejection = {
  deliveryId: string | null;
  targetId: string | null;
  error: string;
  /** True only when the row was acked permanent_failed and left the queue. */
  deadLettered: boolean;
};

/** Valid claimed rows, plus any malformed siblings isolated from the same lease. */
export type ClaimedBatch = ClaimedDelivery[] & { rejected?: ClaimRejection[] };

export type QueueClient = {
  recoverExpiredLeases(): Promise<number>;
  claim(workerId: string, limit: number, leaseSeconds: number, maxAttempts?: number): Promise<ClaimedBatch>;
  recheck(item: ClaimedDelivery): Promise<RecheckResult>;
  /**
   * Call immediately before a provider send. Resolves true only while this
   * worker still holds the claim (claimed_by + attempts match, lease not
   * expired) and extends the lease to at least now + holdSeconds, so the row
   * cannot be reclaimed while the send is in flight. False means do not send.
   */
  fence(item: ClaimedDelivery, holdSeconds: number): Promise<boolean>;
  acknowledge(item: ClaimedDelivery, outcome: Exclude<DeliveryOutcome, "retryable">, detail: {
    providerId: string | null;
    error: string | null;
    mode: ChannelMode;
  }): Promise<void>;
  retry(item: ClaimedDelivery, nextAttemptAt: Date, error: string, retryAfterSeconds: number | null): Promise<void>;
  revokeSubscription(subscriptionId: string, reason: string): Promise<void>;
  loadControls(): Promise<DeliveryControls>;
  recordRun(run: DispatchRunRecord): Promise<void>;
};

export type DispatchRunRecord = {
  startedAt: string;
  finishedAt: string;
  workerId: string;
  claimed: number;
  accepted: number;
  captured: number;
  suppressed: number;
  retryable: number;
  permanentFailed: number;
  quarantined: number;
  deadLettered: number;
  elapsedMs: number;
  error: string | null;
};

export type DispatchSummary = DispatchRunRecord & {
  queueUnavailable: boolean;
  /** Malformed rows in the claimed batch. Non-zero means the run is not clean. */
  invalidClaimRows: number;
};

export type Clock = {
  now(): number;
  sleep(ms: number): Promise<void>;
};

export const defaultClock: Clock = {
  now: () => Date.now(),
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};
