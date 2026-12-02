import { emailIsAllowlisted, mergeControls, userIsAllowlisted } from "./config.ts";
import { idempotencyWindowExpired, nextAttemptAt, sanitizeError, shouldDeadLetter } from "./retry.ts";
import { isMessageEvent, pushTtlSeconds, pushUrgency, renderEmail, renderPushPayload } from "./templates.ts";
import { captureEmailTransport, capturePushTransport, emptyResult, livePushTransport, resendEmailTransport, sanitizeResendTag } from "./transports.ts";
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

export async function processDispatch(deps: ProcessorDeps): Promise<DispatchSummary> {
  const clock = deps.clock ?? defaultClock;
  const started = clock.now();
  const summary: DispatchSummary = {
    startedAt: new Date(started).toISOString(),
    finishedAt: "",
    workerId: deps.config.workerId,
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

  try {
    await deps.queue.recoverExpiredLeases();
    const batch = await deps.queue.claim(deps.config.workerId, deps.config.batchLimit, deps.config.leaseSeconds);
    const rejected = batch.rejected ?? [];
    summary.claimed = batch.length + rejected.length;
    summary.invalidClaimRows = rejected.length;
    summary.permanentFailed += rejected.filter((row) => row.deadLettered).length;
    await waitForMessageEmailDelay(batch, deps.config.messageEmailDelayMs, clock);
    for (const item of batch) {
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
      summary[outcome] += 1;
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

function invalidClaimRowsError(count: number): string {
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
): Promise<Exclude<keyof DispatchSummary, "startedAt" | "finishedAt" | "workerId" | "claimed" | "elapsedMs" | "error" | "queueUnavailable">> {
  const now = ctx.clock.now();
  const mode = item.channel === "email" ? ctx.emailMode : ctx.pushMode;

  if (mode === "off") {
    await ctx.queue.acknowledge(item, "suppressed", { providerId: null, error: "channel_off", mode });
    return "suppressed";
  }

  if (shouldDeadLetter(item.attemptCount, ctx.config.maxAttempts)) {
    await ctx.queue.acknowledge(item, "dead_letter", { providerId: null, error: "retry_exhausted", mode });
    return "deadLettered";
  }

  if (item.channel === "email" && idempotencyWindowExpired(item, now, ctx.config.idempotencyTtlMs)) {
    await ctx.queue.acknowledge(item, "quarantined", { providerId: null, error: "idempotency_window_expired", mode });
    return "quarantined";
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
    return "retryable";
  }

  const suppressed = suppressionReason(item, recheck);
  if (suppressed) {
    await ctx.queue.acknowledge(item, "suppressed", { providerId: null, error: suppressed, mode });
    return "suppressed";
  }

  const result = item.channel === "email"
    ? await sendEmail(item, recheck, ctx)
    : await sendPush(item, recheck, ctx);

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
    return result.captured ? "captured" : "accepted";
  }

  if (result.outcome === "retryable") {
    await ctx.queue.retry(
      item,
      nextAttemptAt(now, item.attemptCount + 1, result.retryAfterSeconds),
      result.error ?? "retryable",
      result.retryAfterSeconds,
    );
    return "retryable";
  }

  await ctx.queue.acknowledge(item, "permanent_failed", {
    providerId: result.providerId,
    error: result.error,
    mode,
  });
  return "permanentFailed";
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
