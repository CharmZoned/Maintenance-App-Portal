import { sanitizeError } from "./retry.ts";
import type {
  ClaimedBatch,
  ClaimedDelivery,
  ClaimRejection,
  DeliveryControls,
  DispatchRunRecord,
  NotificationEventType,
  QueueClient,
  RecheckResult,
} from "./types.ts";

type RpcClient = {
  rpc(fn: string, args?: Record<string, unknown>): Promise<{ data: unknown; error: { message: string } | null }>;
};

export function supabaseQueue(client: RpcClient, workerId: string): QueueClient {
  let activeWorkerId = workerId;
  return {
    async recoverExpiredLeases() {
      const { data, error } = await client.rpc("notification_recover_expired_leases");
      if (error) throw new Error(error.message);
      return typeof data === "number" ? data : 0;
    },
    async claim(workerId, limit, leaseSeconds, maxAttempts) {
      activeWorkerId = workerId;
      const { data, error } = await client.rpc("notification_claim_deliveries", {
        p_worker_id: workerId,
        p_limit: limit,
        p_lease_seconds: leaseSeconds,
        p_max_attempts: maxAttempts ?? 8,
      });
      if (error) throw new Error(error.message);
      if (data == null) return [];
      if (!Array.isArray(data)) throw new Error("invalid_claim_payload");
      const { valid, invalid } = partitionClaimedBatch(data);
      // Each malformed row is isolated and dead-lettered by its own delivery_id.
      // A failed or throwing dead-letter is reported, never propagated, so the
      // valid siblings in the same lease are still processed and acked.
      const rejected: ClaimRejection[] = [];
      for (const bad of invalid) {
        rejected.push({
          deliveryId: bad.deliveryId,
          targetId: bad.targetId,
          error: bad.error,
          deadLettered: await deadLetterInvalidRow(client, workerId, bad),
        });
      }
      const batch: ClaimedBatch = valid.map((item) => {
        item.claimedBy = workerId;
        return item;
      });
      if (rejected.length > 0) batch.rejected = rejected;
      return batch;
    },
    async recheck(item) {
      const { data, error } = await client.rpc("notification_recheck_delivery", {
        p_delivery_id: item.deliveryId,
        p_target_id: item.targetId,
        p_recipient_user_id: item.recipientUserId,
      });
      if (error) throw new Error(error.message);
      return parseRecheck(data);
    },
    async fence(item, holdSeconds) {
      const { data, error } = await client.rpc("notification_fence_delivery", {
        p_delivery_id: item.deliveryId,
        p_target_id: item.targetId,
        p_worker_id: item.claimedBy || activeWorkerId,
        p_attempts: item.attemptCount,
        p_hold_seconds: Math.ceil(holdSeconds),
      });
      if (error) throw new Error(error.message);
      return data === true;
    },
    async acknowledge(item, outcome, detail) {
      const { error } = await client.rpc("notification_ack_delivery", {
        p_delivery_id: item.deliveryId,
        p_target_id: item.targetId,
        p_worker_id: item.claimedBy || activeWorkerId,
        p_outcome: outcome,
        p_provider_id: detail.providerId,
        p_error: detail.error,
        p_mode: detail.mode,
        p_attempts: item.attemptCount,
      });
      if (error) throw new Error(error.message);
    },
    async retry(item, nextAttemptAt, errorText, retryAfterSeconds) {
      const { error } = await client.rpc("notification_retry_delivery", {
        p_delivery_id: item.deliveryId,
        p_target_id: item.targetId,
        p_next_attempt_at: nextAttemptAt.toISOString(),
        p_error: errorText,
        p_retry_after_seconds: retryAfterSeconds,
        p_worker_id: item.claimedBy || activeWorkerId,
        p_attempts: item.attemptCount,
      });
      if (error) throw new Error(error.message);
    },
    async revokeSubscription(subscriptionId, reason) {
      const { error } = await client.rpc("notification_revoke_push_subscription", {
        p_subscription_id: subscriptionId,
        p_reason: reason,
      });
      if (error) throw new Error(error.message);
    },
    async loadControls() {
      const { data, error } = await client.rpc("notification_get_delivery_controls");
      if (error) throw new Error(error.message);
      return asControls(data);
    },
    async recordRun(run: DispatchRunRecord) {
      const { error } = await client.rpc("notification_record_dispatch_run", {
        p_started_at: run.startedAt,
        p_finished_at: run.finishedAt,
        p_worker_id: run.workerId,
        p_claimed: run.claimed,
        p_accepted: run.accepted,
        p_captured: run.captured,
        p_suppressed: run.suppressed,
        p_retryable: run.retryable,
        p_permanent_failed: run.permanentFailed,
        p_quarantined: run.quarantined,
        p_dead_lettered: run.deadLettered,
        p_elapsed_ms: run.elapsedMs,
        p_error: run.error,
      });
      if (error) throw new Error(error.message);
    },
  };
}

/**
 * Ack one malformed claimed row permanent_failed by its id, under this
 * worker's claim. Never throws: an id-less row, an RPC error, or a thrown
 * call only reports false, so siblings still process.
 */
async function deadLetterInvalidRow(client: RpcClient, workerId: string, bad: InvalidClaimedRow): Promise<boolean> {
  if (!bad.deliveryId) return false;
  try {
    const { error } = await client.rpc("notification_ack_delivery", {
      p_delivery_id: bad.deliveryId,
      p_target_id: bad.targetId,
      p_worker_id: workerId,
      p_outcome: "permanent_failed",
      p_provider_id: null,
      p_error: sanitizeError(bad.error) ?? "invalid_claim_row",
      p_mode: "capture",
      p_attempts: bad.attemptCount,
    });
    return !error;
  } catch {
    return false;
  }
}

export type InvalidClaimedRow = {
  deliveryId: string | null;
  targetId: string | null;
  attemptCount: number | null;
  error: string;
};

export function partitionClaimedBatch(rows: unknown[]): {
  valid: ClaimedDelivery[];
  invalid: InvalidClaimedRow[];
} {
  const valid: ClaimedDelivery[] = [];
  const invalid: InvalidClaimedRow[] = [];
  for (const row of rows) {
    try {
      valid.push(parseClaimedRow(row));
    } catch (err) {
      invalid.push({
        ...claimRowIdentity(row),
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return { valid, invalid };
}

export function parseClaimedRow(row: unknown): ClaimedDelivery {
  const r = oneObject(row, "invalid_claim_row");
  const channel = r.channel;
  if (channel !== "email" && channel !== "push") {
    throw new Error("invalid_claim_channel");
  }
  const eventType = str(r.event_type ?? r.eventType);
  if (!eventType) throw new Error("invalid_claim_event_type");
  return {
    deliveryId: requiredStr(r.delivery_id ?? r.deliveryId, "delivery_id"),
    targetId: str(r.target_id ?? r.targetId) || null,
    eventId: requiredStr(r.event_id ?? r.eventId, "event_id"),
    eventType: eventType as NotificationEventType,
    eventVersion: Number(r.event_version ?? r.eventVersion ?? 1) || 1,
    channel,
    recipientUserId: requiredStr(r.recipient_user_id ?? r.recipientUserId, "recipient_user_id"),
    recipientEmail: str(r.recipient_email ?? r.recipientEmail) || null,
    destinationPath: str(r.destination_path ?? r.destinationPath) || "/home",
    createdAt: str(r.created_at ?? r.createdAt) || new Date().toISOString(),
    attemptCount: Number(r.attempt_count ?? r.attemptCount ?? 0) || 0,
    firstAttemptAt: str(r.first_attempt_at ?? r.firstAttemptAt) || null,
    idempotencyKey: requiredStr(r.idempotency_key ?? r.idempotencyKey, "idempotency_key"),
    subscription: (r.subscription as ClaimedDelivery["subscription"]) ?? null,
    conversationKey: str(r.conversation_key ?? r.conversationKey) || null,
    actorUserId: str(r.actor_user_id ?? r.actorUserId) || null,
  };
}

export function parseRecheck(row: unknown): RecheckResult {
  const r = oneObject(row, "invalid_recheck_payload");
  return {
    authorized: requiredBool(r.authorized, "authorized"),
    preferenceEnabled: requiredBool(r.preference_enabled ?? r.preferenceEnabled, "preference_enabled"),
    accountApproved: requiredBool(r.account_approved ?? r.accountApproved, "account_approved"),
    conversationRead: requiredBool(r.conversation_read ?? r.conversationRead, "conversation_read"),
    recipientEmail: str(r.recipient_email ?? r.recipientEmail) || null,
    subscription: (r.subscription as RecheckResult["subscription"]) ?? null,
    suppressionReason: str(r.suppression_reason ?? r.suppressionReason) || null,
  };
}

function asControls(row: unknown): DeliveryControls {
  const r = (row ?? {}) as Record<string, unknown>;
  return {
    emailLive: bool(r.email_live ?? r.emailLive, false),
    pushLive: bool(r.push_live ?? r.pushLive, false),
    emailAllowlist: Array.isArray(r.email_allowlist ?? r.emailAllowlist)
      ? ((r.email_allowlist ?? r.emailAllowlist) as unknown[]).map((v) => String(v))
      : [],
    pushAllowlistUserIds: Array.isArray(r.push_allowlist_user_ids ?? r.pushAllowlistUserIds)
      ? ((r.push_allowlist_user_ids ?? r.pushAllowlistUserIds) as unknown[]).map((v) => String(v))
      : [],
  };
}

function claimRowIdentity(row: unknown): {
  deliveryId: string | null;
  targetId: string | null;
  attemptCount: number | null;
} {
  const obj = Array.isArray(row) && row.length === 1 ? row[0] : row;
  if (typeof obj !== "object" || obj === null) {
    return { deliveryId: null, targetId: null, attemptCount: null };
  }
  const r = obj as Record<string, unknown>;
  const rawAttempts = r.attempt_count ?? r.attemptCount;
  const attempts = typeof rawAttempts === "number" ? rawAttempts : typeof rawAttempts === "string" ? Number(rawAttempts) : NaN;
  return {
    deliveryId: str(r.delivery_id ?? r.deliveryId) || null,
    targetId: str(r.target_id ?? r.targetId) || null,
    attemptCount: Number.isFinite(attempts) ? attempts : null,
  };
}

function oneObject(value: unknown, error: string): Record<string, unknown> {
  const row = Array.isArray(value) ? value[0] : value;
  if (Array.isArray(value) && value.length !== 1) throw new Error(error);
  if (typeof row !== "object" || row === null) throw new Error(error);
  return row as Record<string, unknown>;
}

function str(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function requiredStr(value: unknown, field: string): string {
  const s = typeof value === "string" ? value.trim() : "";
  if (!s) throw new Error(`invalid_${field}`);
  return s;
}

function requiredBool(value: unknown, field: string): boolean {
  if (typeof value !== "boolean") throw new Error(`invalid_${field}`);
  return value;
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}
