import { emailIsAllowlisted, mergeControls, userIsAllowlisted } from "./config.ts";
import {
  EMAIL_AUTH_BACKOFF_SECONDS,
  idempotencyWindowExpired,
  isEmailProviderAuthFailure,
  isKeyFormatError,
  nextAttemptAt,
  sanitizeError,
  shouldDeadLetter,
} from "./retry.ts";
import { isMessageEvent, pushTtlSeconds, pushUrgency, renderEmail, renderPushPayload } from "./templates.ts";
import {
  captureEmailTransport,
  capturePushTransport,
  emptyResult,
  livePushTransport,
  PUSH_FETCH_TIMEOUT_MS,
  RESEND_FETCH_TIMEOUT_MS,
  resendEmailTransport,
  sanitizeResendTag,
} from "./transports.ts";
import type {
  ChannelMode,
  ClaimedDelivery,
  Clock,
  DeliveryControls,
  DispatchSummary,
  EmailTransport,
  ProcessorConfig,
  PushTransport,
  QueueClient,
  RecheckResult,
  TransportResult,
} from "./types.ts";
import { defaultClock } from "./types.ts";

export type ProcessorDeps = {
  queue: QueueClient;
  config: ProcessorConfig;
  clock?: Clock;
  email?: EmailTransport;
  push?: PushTransport;
  controls?: DeliveryControls;
};

const EMPTY_CONTROLS: DeliveryControls = {
  emailLive: false,
  pushLive: false,
  emailAllowlist: [],
  pushAllowlistUserIds: [],
};

/** Longest a single provider call can take before its AbortSignal fires. */
export const SEND_TIMEOUT_SECONDS = Math.ceil(Math.max(RESEND_FETCH_TIMEOUT_MS, PUSH_FETCH_TIMEOUT_MS) / 1000);
/** Slack for the fence RPC round trip, the ack after the send, and clock drift. */
export const SEND_MARGIN_SECONDS = 10;
/**
 * Lease time that must remain when a send starts. The fence extends the
 * lease to at least this before every provider call, and the loop stops
 * starting new items once less than this is left of the claim lease.
 */
export const SEND_HOLD_SECONDS = SEND_TIMEOUT_SECONDS + SEND_MARGIN_SECONDS;
const LEASE_STOP_BUFFER_SECONDS = SEND_HOLD_SECONDS;
/** A lease shorter than this would leave no time to send anything. */
export const MIN_LEASE_SECONDS = SEND_HOLD_SECONDS + 15;

export function effectiveLeaseSeconds(leaseSeconds: number): number {
  return Math.max(MIN_LEASE_SECONDS, Math.floor(leaseSeconds) || 0);
}

type SummaryCountKey = Exclude<
  keyof DispatchSummary,
  "startedAt" | "finishedAt" | "workerId" | "claimed" | "elapsedMs" | "error" | "queueUnavailable" | "invalidClaimRows"
>;

type ItemOutcome = {
  /** null: nothing to count (the fence said another worker owns the row now). */
  key: SummaryCountKey | null;
  abortError?: string;
};

export function uniqueRunWorkerId(base: string, randomUUID: () => string = () => crypto.randomUUID()): string {
  const prefix = (base.trim() || "dispatch-notifications").slice(0, 43);
  return `${prefix}:${randomUUID()}`.slice(0, 80);
}

export function leaseStopAt(startedMs: number, leaseSeconds: number, bufferSeconds = LEASE_STOP_BUFFER_SECONDS): number {
  const lease = Math.max(1, leaseSeconds);
  const buffer = Math.min(Math.max(1, bufferSeconds), Math.max(1, lease - 1));
  return startedMs + (lease - buffer) * 1000;
}

export async function processDispatch(deps: ProcessorDeps): Promise<DispatchSummary> {
  const clock = deps.clock ?? defaultClock;
  const started = clock.now();
  const runWorkerId = uniqueRunWorkerId(deps.config.workerId);
  const summary: DispatchSummary = {
    startedAt: new Date(started).toISOString(),
    finishedAt: "",
    workerId: runWorkerId,
    claimed: 0,
    accepted: 0,
    captured: 0,
    suppressed: 0,
    retryable: 0,
    permanentFailed: 0,
    quarantined: 0,
    deadLettered: 0,
    elapsedMs: 0,
    error: null,
    queueUnavailable: false,
    invalidClaimRows: 0,
  };

  let controls = deps.controls ?? EMPTY_CONTROLS;
  try {
    controls = deps.controls ?? (await deps.queue.loadControls());
  } catch (err) {
    summary.error = sanitizeError(err instanceof Error ? err.message : String(err));
    summary.queueUnavailable = true;
    return finish(summary, clock, started, deps);
  }
  const gated = mergeControls(deps.config, controls);
  const emailTransport = deps.email ?? buildEmailTransport(deps.config, gated.emailMode);
  const pushTransport = deps.push ?? buildPushTransport(deps.config, gated.pushMode);
  const leaseSeconds = effectiveLeaseSeconds(deps.config.leaseSeconds);
  const stopAt = leaseStopAt(started, leaseSeconds);

  try {
    await deps.queue.recoverExpiredLeases();
    const batch = await deps.queue.claim(
      runWorkerId,
      deps.config.batchLimit,
      leaseSeconds,
      deps.config.maxAttempts,
    );
    for (const item of batch) item.claimedBy = runWorkerId;
    const rejected = batch.rejected ?? [];
    summary.claimed = batch.length + rejected.length;
    summary.invalidClaimRows = rejected.length;
    summary.permanentFailed += rejected.filter((row) => row.deadLettered).length;
    await waitForMessageEmailDelay(batch, deps.config.messageEmailDelayMs, clock);
    for (let i = 0; i < batch.length; i += 1) {
      if (clock.now() >= stopAt) break;
      const item = batch[i]!;
      const outcome = await processOne(item, {
        queue: deps.queue,
        config: deps.config,
        clock,
        email: emailTransport,
        push: pushTransport,
        emailMode: gated.emailMode,
        pushMode: gated.pushMode,
        emailAllowlist: gated.emailAllowlist,
        pushAllowlistUserIds: gated.pushAllowlistUserIds,
      });
      if (outcome.key) summary[outcome.key] += 1;
      if (outcome.abortError) {
        summary.error = sanitizeError(outcome.abortError);
        const remainingAt = new Date(clock.now() + EMAIL_AUTH_BACKOFF_SECONDS * 1000);
        for (const rest of batch.slice(i + 1)) {
          try {
            await deps.queue.retry(rest, remainingAt, "batch_aborted_provider_auth", EMAIL_AUTH_BACKOFF_SECONDS);
            summary.retryable += 1;
          } catch {
            // Lease recovery will pick these up.
          }
        }
        break;
      }
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    summary.error = sanitizeError(message);
    if (/does not exist|schema cache|queue unavailable/i.test(message)) {
      summary.queueUnavailable = true;
    }
  }

  if (summary.invalidClaimRows > 0 && summary.error == null) {
    summary.error = invalidClaimRowsError(summary.invalidClaimRows);
  }
  return finish(summary, clock, started, deps);
}

export function invalidClaimRowsError(count: number): string {
  return `invalid_claim_rows:${count}`;
}

async function finish(
  summary: DispatchSummary,
  clock: Clock,
  started: number,
  deps: ProcessorDeps,
): Promise<DispatchSummary> {
  const finished = clock.now();
  summary.finishedAt = new Date(finished).toISOString();
  summary.elapsedMs = Math.max(0, finished - started);
  try {
    await deps.queue.recordRun(summary);
  } catch {
    // Monitoring must not fail the worker.
  }
  return summary;
}

async function processOne(
  item: ClaimedDelivery,
  ctx: {
    queue: QueueClient;
    config: ProcessorConfig;
    clock: Clock;
    email: EmailTransport;
    push: PushTransport;
    emailMode: ChannelMode;
    pushMode: ChannelMode;
    emailAllowlist: string[];
    pushAllowlistUserIds: string[];
  },
): Promise<ItemOutcome> {
  try {
    return await processOneInner(item, ctx);
  } catch (err) {
    const message = sanitizeError(err instanceof Error ? err.message : String(err)) ?? "item_failed";
    try {
      await ctx.queue.retry(
        item,
        nextAttemptAt(ctx.clock.now(), item.attemptCount + 1, null),
        message,
        null,
      );
    } catch {
      // Lease recovery will retry.
    }
    return { key: "retryable" };
  }
}

async function processOneInner(
  item: ClaimedDelivery,
  ctx: {
    queue: QueueClient;
    config: ProcessorConfig;
    clock: Clock;
    email: EmailTransport;
    push: PushTransport;
    emailMode: ChannelMode;
    pushMode: ChannelMode;
    emailAllowlist: string[];
    pushAllowlistUserIds: string[];
  },
): Promise<ItemOutcome> {
  const now = ctx.clock.now();
  const mode = item.channel === "email" ? ctx.emailMode : ctx.pushMode;

  if (mode === "off") {
    await ctx.queue.acknowledge(item, "suppressed", { providerId: null, error: "channel_off", mode });
    return { key: "suppressed" };
  }

  if (shouldDeadLetter(item.attemptCount, ctx.config.maxAttempts)) {
    await ctx.queue.acknowledge(item, "dead_letter", { providerId: null, error: "retry_exhausted", mode });
    return { key: "deadLettered" };
  }

  if (item.channel === "email" && idempotencyWindowExpired(item, now, ctx.config.idempotencyTtlMs)) {
    await ctx.queue.acknowledge(item, "quarantined", { providerId: null, error: "idempotency_window_expired", mode });
    return { key: "quarantined" };
  }

  let recheck: RecheckResult;
  try {
    recheck = await ctx.queue.recheck(item);
  } catch (err) {
    await ctx.queue.retry(
      item,
      nextAttemptAt(now, item.attemptCount + 1, null),
      sanitizeError(err instanceof Error ? err.message : String(err)) ?? "recheck_failed",
      null,
    );
    return { key: "retryable" };
  }

  const suppressed = suppressionReason(item, recheck);
  if (suppressed) {
    await ctx.queue.acknowledge(item, "suppressed", { providerId: null, error: suppressed, mode });
    return { key: "suppressed" };
  }

  // Fence: a stale-ack check alone cannot stop a second push send. Confirm
  // this worker still owns the claim and extend the lease past the send
  // timeout, so no other run can reclaim the row while the send is in flight.
  if (!(await ctx.queue.fence(item, SEND_HOLD_SECONDS))) {
    return { key: null };
  }

  let result: TransportResult;
  try {
    result = item.channel === "email"
      ? await sendEmail(item, recheck, ctx)
      : await sendPush(item, recheck, ctx);
  } catch (err) {
    result = mapTransportThrow(err);
  }

  if (result.revokeSubscription && recheck.subscription) {
    await ctx.queue.revokeSubscription(recheck.subscription.subscriptionId, result.error ?? "gone");
  }

  if (result.outcome === "accepted") {
    const ackOutcome = result.captured ? "captured" : "accepted";
    await ctx.queue.acknowledge(item, ackOutcome, {
      providerId: result.providerId,
      error: null,
      mode,
    });
    return { key: result.captured ? "captured" : "accepted" };
  }

  if (result.outcome === "retryable") {
    const authFail = item.channel === "email" && isEmailProviderAuthFailure(result.statusCode, result.providerErrorName);
    const retryAfter = authFail
      ? Math.max(result.retryAfterSeconds ?? 0, EMAIL_AUTH_BACKOFF_SECONDS)
      : result.retryAfterSeconds;
    await ctx.queue.retry(
      item,
      nextAttemptAt(now, item.attemptCount + 1, retryAfter),
      result.error ?? (authFail ? "email_provider_unauthorized" : "retryable"),
      retryAfter,
    );
    return {
      key: "retryable",
      abortError: authFail ? (result.error ?? "email_provider_unauthorized") : undefined,
    };
  }

  await ctx.queue.acknowledge(item, "permanent_failed", {
    providerId: result.providerId,
    error: result.error,
    mode,
  });
  return { key: "permanentFailed" };
}

function mapTransportThrow(err: unknown): TransportResult {
  const message = err instanceof Error ? err.message : String(err);
  if (isKeyFormatError(message)) {
    return emptyResult(sanitizeError(message) ?? "key_format", "permanent_failed");
  }
  return {
    outcome: "retryable",
    providerId: null,
    statusCode: null,
    retryAfterSeconds: null,
    error: sanitizeError(message) ?? "transport_error",
    captured: false,
  };
}

function suppressionReason(item: ClaimedDelivery, recheck: RecheckResult): string | null {
  if (recheck.suppressionReason) return recheck.suppressionReason;
  if (!recheck.accountApproved) return "account_not_approved";
  if (!recheck.authorized) return "not_authorized";
  if (!recheck.preferenceEnabled) return "preference_disabled";
  if (isMessageEvent(item.eventType) && recheck.conversationRead) return "conversation_read";
  return null;
}

async function sendEmail(
  item: ClaimedDelivery,
  recheck: RecheckResult,
  ctx: { config: ProcessorConfig; email: EmailTransport; emailMode: ChannelMode; emailAllowlist: string[] },
) {
  const to = recheck.recipientEmail;
  if (!to) return emptyResult("missing_recipient_email");
  const rendered = renderEmail(item, ctx.config.portalOrigin);
  const live = ctx.emailMode === "live" || (ctx.emailMode === "allowlist" && emailIsAllowlisted(to, ctx.emailAllowlist));
  const transport = live ? ctx.email : captureEmailTransport();
  return transport.send({
    to,
    ...rendered,
    idempotencyKey: item.idempotencyKey,
    tags: { event: sanitizeResendTag(item.eventType), delivery: sanitizeResendTag(item.deliveryId) },
  });
}

async function sendPush(
  item: ClaimedDelivery,
  recheck: RecheckResult,
  ctx: { config: ProcessorConfig; push: PushTransport; pushMode: ChannelMode; pushAllowlistUserIds: string[] },
) {
  const sub = recheck.subscription;
  if (!sub || sub.revoked) return emptyResult("subscription_missing", "permanent_failed");
  const payload = renderPushPayload(item);
  const body = new TextEncoder().encode(JSON.stringify(payload));
  const live =
    ctx.pushMode === "live" ||
    (ctx.pushMode === "allowlist" && userIsAllowlisted(item.recipientUserId, ctx.pushAllowlistUserIds));
  const transport = live ? ctx.push : capturePushTransport();
  return transport.send({
    endpoint: sub.endpoint,
    p256dh: sub.p256dh,
    auth: sub.auth,
    ttlSeconds: pushTtlSeconds(item.eventType),
    urgency: pushUrgency(item.eventType),
    topic: item.eventId.replace(/-/g, "").slice(0, 32),
    body,
  });
}

async function waitForMessageEmailDelay(batch: ClaimedDelivery[], delayMs: number, clock: Clock): Promise<void> {
  if (delayMs <= 0) return;
  const now = clock.now();
  let waitMs = 0;
  for (const item of batch) {
    if (item.channel !== "email" || !isMessageEvent(item.eventType)) continue;
    const created = Date.parse(item.createdAt);
    if (!Number.isFinite(created)) continue;
    waitMs = Math.max(waitMs, delayMs - (now - created));
  }
  if (waitMs > 0) await clock.sleep(Math.min(waitMs, delayMs));
}

function buildEmailTransport(config: ProcessorConfig, mode: ChannelMode): EmailTransport {
  if ((mode === "live" || mode === "allowlist") && config.resendApiKey && config.resendFrom) {
    return resendEmailTransport({ apiKey: config.resendApiKey, from: config.resendFrom });
  }
  return captureEmailTransport();
}

function buildPushTransport(config: ProcessorConfig, mode: ChannelMode): PushTransport {
  if (
    (mode === "live" || mode === "allowlist") &&
    config.vapidPublicKey &&
    config.vapidPrivateKey &&
    config.vapidSubject
  ) {
    return livePushTransport({
      vapidPublicKey: config.vapidPublicKey,
      vapidPrivateKey: config.vapidPrivateKey,
      vapidSubject: config.vapidSubject,
    });
  }
  return capturePushTransport();
}
