import type {
  ClaimedDelivery,
  DeliveryControls,
  DispatchRunRecord,
  NotificationChannel,
  NotificationEventType,
  QueueClient,
  RecheckResult,
} from "./types.ts";

type RpcClient = {
  rpc(fn: string, args?: Record<string, unknown>): Promise<{ data: unknown; error: { message: string } | null }>;
};

export function supabaseQueue(client: RpcClient, workerId: string): QueueClient {
  return {
    async recoverExpiredLeases() {
      const { data, error } = await client.rpc("notification_recover_expired_leases");
      if (error) throw new Error(error.message);
      return typeof data === "number" ? data : 0;
    },
    async claim(workerId, limit, leaseSeconds) {
      const { data, error } = await client.rpc("notification_claim_deliveries", {
        p_worker_id: workerId,
        p_limit: limit,
        p_lease_seconds: leaseSeconds,
      });
      if (error) throw new Error(error.message);
      return Array.isArray(data) ? data.map(asClaimed) : [];
    },
    async recheck(item) {
      const { data, error } = await client.rpc("notification_recheck_delivery", {
        p_delivery_id: item.deliveryId,
        p_target_id: item.targetId,
        p_recipient_user_id: item.recipientUserId,
      });
      if (error) throw new Error(error.message);
      return asRecheck(data);
    },
    async acknowledge(item, outcome, detail) {
      const { error } = await client.rpc("notification_ack_delivery", {
        p_delivery_id: item.deliveryId,
        p_target_id: item.targetId,
        p_worker_id: workerId,
        p_outcome: outcome,
        p_provider_id: detail.providerId,
        p_error: detail.error,
        p_mode: detail.mode,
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

function asClaimed(row: unknown): ClaimedDelivery {
  const r = (row ?? {}) as Record<string, unknown>;
  return {
    deliveryId: str(r.delivery_id ?? r.deliveryId),
    targetId: str(r.target_id ?? r.targetId) || null,
    eventId: str(r.event_id ?? r.eventId),
    eventType: (str(r.event_type ?? r.eventType) || "request.created") as NotificationEventType,
    eventVersion: Number(r.event_version ?? r.eventVersion ?? 1) || 1,
    channel: (str(r.channel) || "email") as NotificationChannel,
    recipientUserId: str(r.recipient_user_id ?? r.recipientUserId),
    recipientEmail: str(r.recipient_email ?? r.recipientEmail) || null,
    destinationPath: str(r.destination_path ?? r.destinationPath) || "/home",
    createdAt: str(r.created_at ?? r.createdAt) || new Date().toISOString(),
    attemptCount: Number(r.attempt_count ?? r.attemptCount ?? 0) || 0,
    firstAttemptAt: str(r.first_attempt_at ?? r.firstAttemptAt) || null,
    idempotencyKey: str(r.idempotency_key ?? r.idempotencyKey),
    subscription: (r.subscription as ClaimedDelivery["subscription"]) ?? null,
    conversationKey: str(r.conversation_key ?? r.conversationKey) || null,
    actorUserId: str(r.actor_user_id ?? r.actorUserId) || null,
  };
}

function asRecheck(row: unknown): RecheckResult {
  const r = (row ?? {}) as Record<string, unknown>;
  return {
    authorized: bool(r.authorized, true),
    preferenceEnabled: bool(r.preference_enabled ?? r.preferenceEnabled, true),
    accountApproved: bool(r.account_approved ?? r.accountApproved, true),
    conversationRead: bool(r.conversation_read ?? r.conversationRead, false),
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

function str(value: unknown): string {
  return typeof value === "string" ? value : value == null ? "" : String(value);
}

function bool(value: unknown, fallback: boolean): boolean {
  return typeof value === "boolean" ? value : fallback;
}
