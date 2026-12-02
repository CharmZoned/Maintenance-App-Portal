import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { workerAuthorized, verifySvixSignature, hmacSha256Base64 } from "../../supabase/functions/_shared/notifications/auth.ts";
import { envOf, gateLiveMode, mergeControls, parseChannelMode } from "../../supabase/functions/_shared/notifications/config.ts";
import { isAllowedPushEndpoint } from "../../supabase/functions/_shared/notifications/endpoints.ts";
import {
  effectiveLeaseSeconds,
  leaseStopAt,
  processDispatch,
  SEND_HOLD_SECONDS,
  uniqueRunWorkerId,
} from "../../supabase/functions/_shared/notifications/processor.ts";
import {
  classifyHttpStatus,
  EMAIL_AUTH_BACKOFF_SECONDS,
  idempotencyWindowExpired,
  nextBackoffMs,
  shouldDeadLetter,
} from "../../supabase/functions/_shared/notifications/retry.ts";
import { parseClaimedRow, parseRecheck, partitionClaimedBatch, supabaseQueue } from "../../supabase/functions/_shared/notifications/supabase-queue.ts";
import { eventCopy, isMessageEvent, renderEmail, renderPushPayload } from "../../supabase/functions/_shared/notifications/templates.ts";
import {
  PUSH_FETCH_TIMEOUT_MS,
  RESEND_FETCH_TIMEOUT_MS,
  resendEmailTransport,
  sanitizeResendTag,
} from "../../supabase/functions/_shared/notifications/transports.ts";
import { providerWebhookStoreResponse } from "../../supabase/functions/_shared/notifications/webhook.ts";
import type { Clock, ProcessorConfig, TransportResult } from "../../supabase/functions/_shared/notifications/types.ts";
import { delivery, FakeNotificationQueue } from "../support/notification-queue.ts";

function cfg(partial: Partial<ProcessorConfig> = {}): ProcessorConfig {
  return {
    ...envOf({}),
    workerId: "test-worker",
    workerSecret: "test-secret",
    portalOrigin: "https://portal.example.test",
    messageEmailDelayMs: 0,
    ...partial,
  };
}

function clock(start = Date.parse("2026-12-02T12:00:00Z")): Clock & { t: number } {
  const c = {
    t: start,
    now: () => c.t,
    sleep: async (ms: number) => {
      c.t += ms;
    },
  };
  return c;
}

describe("[C] notification delivery kill switches", () => {
  it("defaults email and push to capture when env is unset", () => {
    const env = envOf({});
    expect(env.emailMode).toBe("capture");
    expect(env.pushMode).toBe("capture");
    expect(parseChannelMode(undefined)).toBe("capture");
    expect(parseChannelMode("LIVE")).toBe("live");
  });

  it("does not treat VITE_APP_ENV as a sending guard replacement: env live still needs the DB flag", () => {
    expect(gateLiveMode("live", false)).toBe("capture");
    expect(gateLiveMode("allowlist", false)).toBe("capture");
    expect(gateLiveMode("live", true)).toBe("live");
    expect(gateLiveMode("capture", true)).toBe("capture");
  });

  it("keeps email and push kill switches independent", async () => {
    const queue = new FakeNotificationQueue();
    queue.controls = { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] };
    const emailCalls: string[] = [];
    const pushCalls: string[] = [];
    queue.enqueue(delivery({ deliveryId: "d-e", eventId: "e1", channel: "email", recipientUserId: "u1", eventType: "request.created", destinationPath: "/maintenance/1" }));
    queue.enqueue(delivery({
      deliveryId: "d-p",
      eventId: "e1",
      channel: "push",
      recipientUserId: "u1",
      eventType: "request.created",
      destinationPath: "/maintenance/1",
      targetId: "t1",
      subscription: {
        subscriptionId: "t1",
        endpoint: "https://fcm.googleapis.com/fcm/send/abc",
        p256dh: "p",
        auth: "a",
        vapidKeyVersion: "1",
        revoked: false,
      },
    }));

    const summary = await processDispatch({
      queue,
      config: cfg({ emailMode: "live", pushMode: "live" }),
      clock: clock(),
      email: { async send(message) { emailCalls.push(message.to); return liveOk(); } },
      push: { async send() { pushCalls.push("sent"); return liveOk(); } },
    });

    expect(emailCalls).toEqual(["user@example.test"]);
    expect(pushCalls).toEqual([]);
    expect(summary.accepted).toBe(1);
    expect(summary.captured).toBe(1);
    const pushRow = [...queue.rows.values()].find((r) => r.channel === "push");
    expect(pushRow?.outcome).toBe("captured");
  });

  it("never calls a live transport when the channel is in capture mode even if keys exist", async () => {
    const queue = new FakeNotificationQueue();
    queue.enqueue(delivery({ deliveryId: "d1", eventId: "e1", channel: "email", recipientUserId: "u1" }));
    let liveCalled = false;
    await processDispatch({
      queue,
      config: cfg({ emailMode: "capture", resendApiKey: "re_test", resendFrom: "noreply@example.test" }),
      clock: clock(),
      email: {
        async send() {
          liveCalled = true;
          return liveOk();
        },
      },
    });
    expect(liveCalled).toBe(false);
    expect([...queue.rows.values()][0]?.outcome).toBe("captured");
  });
});

describe("[C] notification processing, retries, and dedupe", () => {
  it("reuses the same event/recipient/channel row instead of inserting a duplicate", () => {
    const queue = new FakeNotificationQueue();
    const first = queue.enqueue(delivery({ deliveryId: "d1", eventId: "e1", channel: "email", recipientUserId: "u1" }));
    const second = queue.enqueue(delivery({ deliveryId: "d-other", eventId: "e1", channel: "email", recipientUserId: "u1" }));
    expect(second.deliveryId).toBe(first.deliveryId);
    expect(queue.rows.size).toBe(1);
  });

  it("lets each opted-in device keep its own push target", () => {
    const queue = new FakeNotificationQueue();
    queue.enqueue(delivery({ deliveryId: "d1", eventId: "e1", channel: "push", recipientUserId: "u1", targetId: "phone" }));
    queue.enqueue(delivery({ deliveryId: "d2", eventId: "e1", channel: "push", recipientUserId: "u1", targetId: "tablet" }));
    expect(queue.rows.size).toBe(2);
  });

  it("does not hand a leased row to a second worker until the lease expires", async () => {
    const queue = new FakeNotificationQueue();
    queue.enqueue(delivery({ deliveryId: "d1", eventId: "e1", channel: "email", recipientUserId: "u1" }));
    const first = await queue.claim("w1", 10, 45);
    const second = await queue.claim("w2", 10, 45);
    expect(first).toHaveLength(1);
    expect(second).toHaveLength(0);
    queue.now += 46_000;
    expect(await queue.recoverExpiredLeases()).toBe(1);
    const third = await queue.claim("w2", 10, 45);
    expect(third).toHaveLength(1);
    expect(third[0]?.idempotencyKey).toBe(first[0]?.idempotencyKey);
  });

  it("reuses the same provider idempotency key after a crash between accept and ack", async () => {
    const queue = new FakeNotificationQueue();
    const item = delivery({ deliveryId: "d1", eventId: "e1", channel: "email", recipientUserId: "u1", eventType: "request.created", destinationPath: "/maintenance/9" });
    queue.enqueue(item);
    const keys: string[] = [];
    const transport = {
      async send(message: { idempotencyKey: string }): Promise<TransportResult> {
        keys.push(message.idempotencyKey);
        return liveOk();
      },
    };
    const c = clock();
    await processDispatch({
      queue,
      config: cfg({ emailMode: "live" }),
      clock: c,
      controls: { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] },
      email: transport,
    });
    const row = [...queue.rows.values()][0]!;
    row.status = "pending";
    row.nextAttemptAt = c.t;
    row.outcome = null;
    await processDispatch({
      queue,
      config: cfg({ emailMode: "live" }),
      clock: c,
      controls: { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] },
      email: transport,
    });
    expect(keys).toEqual([item.idempotencyKey, item.idempotencyKey]);
  });

  it("retries 429/5xx with backoff and Retry-After, then dead-letters after max attempts", async () => {
    const queue = new FakeNotificationQueue();
    queue.enqueue(delivery({ deliveryId: "d1", eventId: "e1", channel: "email", recipientUserId: "u1", eventType: "work.completed", destinationPath: "/maintenance/3" }));
    const c = clock();
    const retryCfg = cfg({ emailMode: "live", maxAttempts: 3 });
    const controls = { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] };
    const failing = {
      async send(): Promise<TransportResult> {
        return {
          outcome: "retryable",
          providerId: null,
          statusCode: 429,
          retryAfterSeconds: 12,
          error: "rate_limited",
          captured: false,
        };
      },
    };
    await processDispatch({ queue, config: retryCfg, clock: c, controls, email: failing });
    const row = [...queue.rows.values()][0]!;
    expect(row.status).toBe("pending");
    expect(row.nextAttemptAt).toBe(c.t + 12_000);
    c.t = row.nextAttemptAt;
    await processDispatch({ queue, config: retryCfg, clock: c, controls, email: failing });
    c.t = [...queue.rows.values()][0]!.nextAttemptAt;
    await processDispatch({ queue, config: retryCfg, clock: c, controls, email: failing });
    expect([...queue.rows.values()][0]?.outcome).toBeNull();
    c.t = [...queue.rows.values()][0]!.nextAttemptAt;
    await processDispatch({ queue, config: retryCfg, clock: c, controls, email: failing });
    expect([...queue.rows.values()][0]?.outcome).toBe("dead_letter");
    expect(shouldDeadLetter(3, 3)).toBe(false);
    expect(shouldDeadLetter(4, 3)).toBe(true);
    expect(nextBackoffMs(1, 0, () => 0)).toBe(15_000);
  });

  it("quarantines email retries after the Resend idempotency window", async () => {
    const queue = new FakeNotificationQueue();
    const created = "2026-12-01T12:00:00.000Z";
    queue.enqueue(delivery({
      deliveryId: "d1",
      eventId: "e1",
      channel: "email",
      recipientUserId: "u1",
      createdAt: created,
      firstAttemptAt: created,
      attemptCount: 2,
      eventType: "work.completed",
      destinationPath: "/maintenance/3",
    }));
    const now = Date.parse("2026-12-02T12:00:00.000Z");
    expect(idempotencyWindowExpired([...queue.rows.values()][0]!, now, 23 * 60 * 60 * 1000)).toBe(true);
    const c = clock(now);
    await processDispatch({
      queue,
      config: cfg({ emailMode: "live", idempotencyTtlMs: 23 * 60 * 60 * 1000 }),
      clock: c,
      controls: { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] },
      email: { async send() { throw new Error("should not send"); } },
    });
    expect([...queue.rows.values()][0]?.outcome).toBe("quarantined");
  });

  it("suppresses when the recipient opted out, lost access, or already read the conversation", async () => {
    const queue = new FakeNotificationQueue();
    queue.enqueue(delivery({ deliveryId: "pref", eventId: "e1", channel: "email", recipientUserId: "u1" }), {
      recheck: {
        authorized: true,
        preferenceEnabled: false,
        accountApproved: true,
        conversationRead: false,
        recipientEmail: "user@example.test",
        subscription: null,
        suppressionReason: null,
      },
    });
    queue.enqueue(delivery({ deliveryId: "auth", eventId: "e2", channel: "email", recipientUserId: "u2", recipientEmail: "two@example.test" }), {
      recheck: {
        authorized: false,
        preferenceEnabled: true,
        accountApproved: true,
        conversationRead: false,
        recipientEmail: "two@example.test",
        subscription: null,
        suppressionReason: null,
      },
    });
    queue.enqueue(delivery({ deliveryId: "read", eventId: "e3", channel: "email", recipientUserId: "u3", recipientEmail: "three@example.test" }), {
      recheck: {
        authorized: true,
        preferenceEnabled: true,
        accountApproved: true,
        conversationRead: true,
        recipientEmail: "three@example.test",
        subscription: null,
        suppressionReason: null,
      },
    });
    await processDispatch({ queue, config: cfg({ emailMode: "live" }), clock: clock(), controls: { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] } });
    const outcomes = [...queue.rows.values()].map((r) => r.lastError);
    expect(outcomes.sort()).toEqual(["conversation_read", "not_authorized", "preference_disabled"]);
  });

  it("retires a push endpoint on 404/410 and does not retry that device", async () => {
    const queue = new FakeNotificationQueue();
    queue.enqueue(delivery({
      deliveryId: "d1",
      eventId: "e1",
      channel: "push",
      recipientUserId: "u1",
      targetId: "dead",
      eventType: "work.completed",
      destinationPath: "/maintenance/3",
      subscription: {
        subscriptionId: "dead",
        endpoint: "https://fcm.googleapis.com/fcm/send/gone",
        p256dh: "p",
        auth: "a",
        vapidKeyVersion: "1",
        revoked: false,
      },
    }));
    await processDispatch({
      queue,
      config: cfg({ pushMode: "live" }),
      clock: clock(),
      controls: { emailLive: false, pushLive: true, emailAllowlist: [], pushAllowlistUserIds: [] },
      push: {
        async send(): Promise<TransportResult> {
          return {
            outcome: "permanent_failed",
            providerId: null,
            statusCode: 410,
            retryAfterSeconds: null,
            error: "gone",
            captured: false,
            revokeSubscription: true,
          };
        },
      },
    });
    expect(queue.revoked.get("dead")).toBe("gone");
    expect([...queue.rows.values()][0]?.outcome).toBe("permanent_failed");
    expect(classifyHttpStatus(410, "push")).toEqual({ outcome: "permanent_failed", revokeSubscription: true });
    expect(classifyHttpStatus(401, "email")).toEqual({ outcome: "retryable", revokeSubscription: false });
    expect(classifyHttpStatus(403, "email")).toEqual({ outcome: "retryable", revokeSubscription: false });
    expect(classifyHttpStatus(409, "email")).toEqual({ outcome: "retryable", revokeSubscription: false });
    expect(classifyHttpStatus(422, "email")).toEqual({ outcome: "permanent_failed", revokeSubscription: false });
  });

  it("does not send email using a claimed snapshot address when recheck omits recipientEmail", async () => {
    const queue = new FakeNotificationQueue();
    queue.enqueue(
      delivery({
        deliveryId: "d1",
        eventId: "e1",
        channel: "email",
        recipientUserId: "u1",
        recipientEmail: "stale@example.test",
        eventType: "work.completed",
        destinationPath: "/maintenance/3",
      }),
      {
        recheck: {
          authorized: true,
          preferenceEnabled: true,
          accountApproved: true,
          conversationRead: false,
          recipientEmail: null,
          subscription: null,
          suppressionReason: null,
        },
      },
    );
    const sent: string[] = [];
    const summary = await processDispatch({
      queue,
      config: cfg({ emailMode: "live" }),
      clock: clock(),
      controls: { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] },
      email: {
        async send(message) {
          sent.push(message.to);
          return liveOk();
        },
      },
    });
    expect(sent).toEqual([]);
    expect(summary.permanentFailed).toBe(1);
    expect([...queue.rows.values()][0]?.lastError).toBe("missing_recipient_email");
  });

  it("does not send push using a claimed snapshot subscription when recheck omits it", async () => {
    const queue = new FakeNotificationQueue();
    queue.enqueue(
      delivery({
        deliveryId: "d1",
        eventId: "e1",
        channel: "push",
        recipientUserId: "u1",
        targetId: "phone",
        eventType: "work.completed",
        destinationPath: "/maintenance/3",
        subscription: {
          subscriptionId: "phone",
          endpoint: "https://fcm.googleapis.com/fcm/send/abc",
          p256dh: "p",
          auth: "a",
          vapidKeyVersion: "1",
          revoked: false,
        },
      }),
      {
        recheck: {
          authorized: true,
          preferenceEnabled: true,
          accountApproved: true,
          conversationRead: false,
          recipientEmail: null,
          subscription: null,
          suppressionReason: null,
        },
      },
    );
    let sent = false;
    const summary = await processDispatch({
      queue,
      config: cfg({ pushMode: "live" }),
      clock: clock(),
      controls: { emailLive: false, pushLive: true, emailAllowlist: [], pushAllowlistUserIds: [] },
      push: {
        async send() {
          sent = true;
          return liveOk();
        },
      },
    });
    expect(sent).toBe(false);
    expect(summary.permanentFailed).toBe(1);
    expect([...queue.rows.values()][0]?.lastError).toBe("subscription_missing");
  });

  it("retries instead of sending when recheck omits required booleans", async () => {
    const queue = new FakeNotificationQueue();
    queue.enqueue(delivery({
      deliveryId: "d1",
      eventId: "e1",
      channel: "email",
      recipientUserId: "u1",
      eventType: "work.completed",
      destinationPath: "/maintenance/3",
    }));
    queue.rawRechecks.set("d1", { recipient_email: "user@example.test" });
    const sent: string[] = [];
    const summary = await processDispatch({
      queue,
      config: cfg({ emailMode: "live" }),
      clock: clock(),
      controls: { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] },
      email: {
        async send(message) {
          sent.push(message.to);
          return liveOk();
        },
      },
    });
    expect(sent).toEqual([]);
    expect(summary.retryable).toBe(1);
    expect([...queue.rows.values()][0]?.status).toBe("pending");
    expect([...queue.rows.values()][0]?.lastError).toMatch(/invalid_authorized/);
  });

  it("does not claim rows when delivery controls cannot be loaded", async () => {
    const queue = new FakeNotificationQueue();
    queue.loadControlsError = new Error("controls down");
    queue.enqueue(delivery({ deliveryId: "d1", eventId: "e1", channel: "email", recipientUserId: "u1" }));
    const summary = await processDispatch({
      queue,
      config: cfg({ emailMode: "live" }),
      clock: clock(),
      email: { async send() { throw new Error("should not send"); } },
    });
    expect(summary.queueUnavailable).toBe(true);
    expect(summary.claimed).toBe(0);
    expect([...queue.rows.values()][0]?.status).toBe("pending");
    expect(queue.runs).toHaveLength(1);
  });

  it("sanitizes Resend tags and posts only [A-Za-z0-9_-] values", async () => {
    expect(sanitizeResendTag("request.created")).toBe("request_created");
    expect(sanitizeResendTag("d.1")).toBe("d_1");
    expect(sanitizeResendTag("!!!")).toBe("___");
    expect(sanitizeResendTag("")).toBe("unknown");
    const bodies: Array<{ tags: Array<{ name: string; value: string }> }> = [];
    const transport = resendEmailTransport({
      apiKey: "re_test",
      from: "noreply@example.test",
      fetchImpl: async (_url, init) => {
        expect(init?.signal).toBeDefined();
        bodies.push(JSON.parse(String(init?.body)) as { tags: Array<{ name: string; value: string }> });
        return new Response(JSON.stringify({ id: "re_1" }), { status: 200 });
      },
    });
    const queue = new FakeNotificationQueue();
    queue.enqueue(delivery({
      deliveryId: "deliv.1",
      eventId: "e1",
      channel: "email",
      recipientUserId: "u1",
      eventType: "request.created",
      destinationPath: "/maintenance/3",
    }));
    await processDispatch({
      queue,
      config: cfg({ emailMode: "live" }),
      clock: clock(),
      controls: { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] },
      email: transport,
    });
    expect(bodies[0]?.tags).toEqual([
      { name: "event", value: "request_created" },
      { name: "delivery", value: "deliv_1" },
    ]);
  });

  it("retries a thrown transport error and still processes the rest of the batch", async () => {
    const queue = new FakeNotificationQueue();
    queue.enqueue(delivery({ deliveryId: "poison", eventId: "e1", channel: "email", recipientUserId: "u1" }));
    queue.enqueue(delivery({ deliveryId: "ok", eventId: "e2", channel: "email", recipientUserId: "u2", recipientEmail: "two@example.test" }));
    const sent: string[] = [];
    const summary = await processDispatch({
      queue,
      config: cfg({ emailMode: "live" }),
      clock: clock(),
      controls: { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] },
      email: {
        async send(message) {
          if (message.to === "user@example.test") throw new Error("network down");
          sent.push(message.to);
          return liveOk();
        },
      },
    });
    expect(sent).toEqual(["two@example.test"]);
    expect(summary.retryable).toBe(1);
    expect(summary.accepted).toBe(1);
    expect(summary.error).toBeNull();
  });

  it("maps VAPID/key-format throws to permanent_failed", async () => {
    const queue = new FakeNotificationQueue();
    queue.enqueue(delivery({
      deliveryId: "d1",
      eventId: "e1",
      channel: "push",
      recipientUserId: "u1",
      targetId: "bad",
      eventType: "work.completed",
      destinationPath: "/maintenance/3",
      subscription: {
        subscriptionId: "bad",
        endpoint: "https://fcm.googleapis.com/fcm/send/abc",
        p256dh: "not-a-key",
        auth: "a",
        vapidKeyVersion: "1",
        revoked: false,
      },
    }));
    const summary = await processDispatch({
      queue,
      config: cfg({ pushMode: "live" }),
      clock: clock(),
      controls: { emailLive: false, pushLive: true, emailAllowlist: [], pushAllowlistUserIds: [] },
      push: {
        async send() {
          throw new Error("VAPID public key must be an uncompressed P-256 point");
        },
      },
    });
    expect(summary.permanentFailed).toBe(1);
    expect([...queue.rows.values()][0]?.outcome).toBe("permanent_failed");
  });

  it("treats email 401/403 as retryable with long backoff, aborts the batch, and sets summary.error", async () => {
    const queue = new FakeNotificationQueue();
    queue.enqueue(delivery({ deliveryId: "d1", eventId: "e1", channel: "email", recipientUserId: "u1" }));
    queue.enqueue(delivery({ deliveryId: "d2", eventId: "e2", channel: "email", recipientUserId: "u2", recipientEmail: "two@example.test" }));
    const sent: string[] = [];
    const c = clock();
    const summary = await processDispatch({
      queue,
      config: cfg({ emailMode: "live" }),
      clock: c,
      controls: { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] },
      email: {
        async send(message) {
          sent.push(message.to);
          return {
            outcome: "retryable",
            providerId: null,
            statusCode: 401,
            retryAfterSeconds: null,
            error: "invalid_api_key",
            captured: false,
          };
        },
      },
    });
    expect(sent).toEqual(["user@example.test"]);
    expect(summary.retryable).toBe(2);
    expect(summary.error).toBe("invalid_api_key");
    expect([...queue.rows.values()].every((row) => row.status === "pending")).toBe(true);
    expect([...queue.rows.values()][0]?.nextAttemptAt).toBe(c.t + EMAIL_AUTH_BACKOFF_SECONDS * 1000);
  });

  it("treats Resend config 422s like auth failures but keeps a per-message 422 permanent", async () => {
    expect(classifyHttpStatus(422, "email", "invalid_from_address")).toEqual({ outcome: "retryable", revokeSubscription: false });
    expect(classifyHttpStatus(422, "email", "invalid_access")).toEqual({ outcome: "retryable", revokeSubscription: false });
    expect(classifyHttpStatus(422, "email", "invalid_parameter")).toEqual({ outcome: "permanent_failed", revokeSubscription: false });
    expect(classifyHttpStatus(422, "push", "invalid_from_address")).toEqual({ outcome: "permanent_failed", revokeSubscription: false });

    const transport = (name: string) =>
      resendEmailTransport({
        apiKey: "re_test",
        from: "bad-sender@unverified.example",
        fetchImpl: async () =>
          new Response(JSON.stringify({ name, message: `${name} from Resend` }), { status: 422 }),
      });
    const config422 = await transport("invalid_from_address").send({
      to: "user@example.test", subject: "s", text: "t", html: "h", idempotencyKey: "k", tags: {},
    });
    expect(config422.outcome).toBe("retryable");
    expect(config422.providerErrorName).toBe("invalid_from_address");
    const message422 = await transport("invalid_parameter").send({
      to: "user@example.test", subject: "s", text: "t", html: "h", idempotencyKey: "k", tags: {},
    });
    expect(message422.outcome).toBe("permanent_failed");

    // End to end: a misconfigured RESEND_FROM keeps the queue, aborts the batch, reports the
    // error, and stops after maxAttempts instead of retrying forever.
    const c = clock();
    const queue = new FakeNotificationQueue();
    queue.now = c.t;
    queue.enqueue(delivery({ deliveryId: "d1", eventId: "e1", channel: "email", recipientUserId: "u1" }));
    queue.enqueue(delivery({ deliveryId: "d2", eventId: "e2", channel: "email", recipientUserId: "u2", recipientEmail: "two@example.test" }));
    const sent: string[] = [];
    const maxAttempts = 3;
    const run = () =>
      processDispatch({
        queue,
        config: cfg({ emailMode: "live", maxAttempts }),
        clock: c,
        controls: { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] },
        email: {
          async send(message) {
            sent.push(message.to);
            return transport("invalid_from_address").send(message);
          },
        },
      });
    const first = await run();
    expect(sent).toEqual(["user@example.test"]);
    expect(first.permanentFailed).toBe(0);
    expect(first.retryable).toBe(2);
    expect(first.error).toBe("invalid_from_address from Resend");
    expect([...queue.rows.values()].every((row) => row.status === "pending")).toBe(true);
    expect([...queue.rows.values()][0]?.nextAttemptAt).toBe(c.t + EMAIL_AUTH_BACKOFF_SECONDS * 1000);
    for (let i = 0; i < maxAttempts + 2; i += 1) {
      c.t += EMAIL_AUTH_BACKOFF_SECONDS * 1000 + 1;
      queue.now = c.t;
      await run();
    }
    expect([...queue.rows.values()].map((row) => row.outcome)).toEqual(["dead_letter", "dead_letter"]);
  });

  it("stamps a unique worker id per run and ignores ack from a stale claim", async () => {
    expect(uniqueRunWorkerId("dispatch", () => "11111111-1111-1111-1111-111111111111")).toBe(
      "dispatch:11111111-1111-1111-1111-111111111111",
    );
    const queue = new FakeNotificationQueue();
    queue.enqueue(delivery({ deliveryId: "d1", eventId: "e1", channel: "email", recipientUserId: "u1" }));
    const first = await queue.claim("run-a", 10, 45);
    queue.now += 46_000;
    await queue.recoverExpiredLeases();
    const second = await queue.claim("run-b", 10, 45);
    expect(second[0]?.attemptCount).toBe(2);
    await queue.acknowledge(first[0]!, "accepted", { providerId: "stale", error: null, mode: "live" });
    expect([...queue.rows.values()][0]?.outcome).toBeNull();
    expect([...queue.rows.values()][0]?.leasedBy).toBe("run-b");
    const fresh = new FakeNotificationQueue();
    fresh.enqueue(delivery({ deliveryId: "d2", eventId: "e2", channel: "email", recipientUserId: "u2" }));
    const summary = await processDispatch({
      queue: fresh,
      config: cfg({ emailMode: "live", workerId: "test-worker" }),
      clock: clock(),
      controls: { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] },
      email: { async send() { return liveOk(); } },
    });
    expect(summary.workerId).toMatch(/^test-worker:/);
    expect(summary.accepted).toBe(1);
  });

  it("stops starting sends while less than the send timeout plus margin is left on the lease", async () => {
    // Cutoff must cover the slowest provider call (Resend 15s, push 10s) plus margin.
    expect(SEND_HOLD_SECONDS).toBeGreaterThanOrEqual(RESEND_FETCH_TIMEOUT_MS / 1000 + 5);
    expect(SEND_HOLD_SECONDS).toBeGreaterThanOrEqual(PUSH_FETCH_TIMEOUT_MS / 1000 + 5);
    expect(leaseStopAt(0, 45)).toBeLessThanOrEqual((45 - SEND_HOLD_SECONDS) * 1000);
    // A configured lease too short to fit one send is raised, not silently starved.
    expect(effectiveLeaseSeconds(10)).toBeGreaterThan(SEND_HOLD_SECONDS);

    const c = clock();
    const queue = new FakeNotificationQueue();
    queue.now = c.t;
    for (const n of [1, 2, 3]) {
      queue.enqueue(delivery({ deliveryId: `d${n}`, eventId: `e${n}`, channel: "email", recipientUserId: `u${n}`, recipientEmail: `${n}@example.test` }));
    }
    const sentAt: number[] = [];
    const claimedAt = c.t;
    await processDispatch({
      queue,
      config: cfg({ emailMode: "live", leaseSeconds: 45 }),
      clock: c,
      controls: { emailLive: true, pushLive: false, emailAllowlist: [], pushAllowlistUserIds: [] },
      email: {
        async send() {
          sentAt.push(c.t - claimedAt);
          c.t += 12_000;
          queue.now = c.t;
          return liveOk();
        },
      },
    });
    // Sends start at 0s and 12s; 24s would leave < SEND_HOLD_SECONDS of a 45s lease.
    expect(sentAt).toEqual([0, 12_000]);
    expect(sentAt.every((t) => t + RESEND_FETCH_TIMEOUT_MS <= 45_000)).toBe(true);
    expect([...queue.rows.values()].filter((row) => row.status === "leased")).toHaveLength(1);
  });

  it("does not send a push the stale worker lost to a newer claim", async () => {
    const c = clock();
    const queue = new FakeNotificationQueue();
    queue.now = c.t;
    queue.enqueue(delivery({
      deliveryId: "d1",
      eventId: "e1",
      channel: "push",
      recipientUserId: "u1",
      targetId: "t1",
      subscription: {
        subscriptionId: "s1",
        endpoint: "https://fcm.googleapis.com/fcm/send/abc",
        p256dh: "p",
        auth: "a",
        vapidKeyVersion: "1",
        revoked: false,
      },
    }));
    const sends: string[] = [];
    const run = (name: string) =>
      processDispatch({
        queue,
        config: cfg({ pushMode: "live", workerId: name }),
        clock: c,
        controls: { emailLive: false, pushLive: true, emailAllowlist: [], pushAllowlistUserIds: [] },
        push: {
          async send() {
            sends.push(name);
            return liveOk();
          },
        },
      });
    let stalled = false;
    queue.onRecheck = async () => {
      if (stalled) return;
      stalled = true;
      // Run A stalls (slow recheck / GC pause) past its lease; run B reclaims and sends.
      c.t += 60_000;
      queue.now = c.t;
      await run("run-b");
    };
    await run("run-a");
    expect(sends).toEqual(["run-b"]);
    expect([...queue.rows.values()][0]?.outcome).toBe("accepted");
  });

  it("extends the lease before a send so an in-flight push is not reclaimed and sent twice", async () => {
    const c = clock();
    const queue = new FakeNotificationQueue();
    queue.now = c.t;
    queue.enqueue(delivery({
      deliveryId: "d1",
      eventId: "e1",
      channel: "push",
      recipientUserId: "u1",
      targetId: "t1",
      subscription: {
        subscriptionId: "s1",
        endpoint: "https://fcm.googleapis.com/fcm/send/abc",
        p256dh: "p",
        auth: "a",
        vapidKeyVersion: "1",
        revoked: false,
      },
    }));
    const sends: string[] = [];
    let nested = false;
    const run = (name: string): Promise<unknown> =>
      processDispatch({
        queue,
        config: cfg({ pushMode: "live", workerId: name, leaseSeconds: 45 }),
        clock: c,
        controls: { emailLive: false, pushLive: true, emailAllowlist: [], pushAllowlistUserIds: [] },
        push: {
          async send() {
            sends.push(name);
            if (!nested) {
              nested = true;
              // The send hangs until just before its 10s timeout, which ends past the
              // original 45s lease; the next cron run starts meanwhile.
              c.t += PUSH_FETCH_TIMEOUT_MS - 1;
              queue.now = c.t;
              await run("run-b");
            }
            return liveOk();
          },
        },
      });
    // Run A starts its only send 40s into a 45s lease.
    queue.onRecheck = () => {
      if (nested) return;
      c.t += 40_000;
      queue.now = c.t;
    };
    await run("run-a");
    expect(sends).toEqual(["run-a"]);
    expect([...queue.rows.values()][0]?.outcome).toBe("accepted");
  });
});

describe("[C] templates, endpoints, and worker auth", () => {
  it("keeps email and lock-screen copy generic with allowlisted links", () => {
    const item = delivery({
      deliveryId: "d1",
      eventId: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee",
      channel: "email",
      recipientUserId: "u1",
      eventType: "request.message",
      destinationPath: "/messages?thread=office:1",
    });
    const email = renderEmail(item, "https://portal.example.test");
    const push = renderPushPayload(item);
    expect(email.html).not.toMatch(/@|\$|tenant|address|price/i);
    expect(email.text).toContain("https://portal.example.test/messages?thread=office:1");
    expect(push.body).toBe(eventCopy("request.message").body);
    expect(push.data.path).toBe("/messages?thread=office:1");
    expect(push.dest).toBe("/messages?thread=office:1");
    expect(push.eventId).toBe("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    expect(push.data.dest).toBe(push.dest);
    expect(isMessageEvent("office.message")).toBe(true);
    expect(isMessageEvent("chat.office_message")).toBe(true);
    expect(isMessageEvent("chat.request_comment")).toBe(true);
  });

  it("rejects private, local, and non-https push endpoints", () => {
    expect(isAllowedPushEndpoint("https://fcm.googleapis.com/fcm/send/abc")).toBe(true);
    expect(isAllowedPushEndpoint("https://web.push.apple.com/abc")).toBe(true);
    expect(isAllowedPushEndpoint("https://127.0.0.1/push")).toBe(false);
    expect(isAllowedPushEndpoint("http://fcm.googleapis.com/fcm/send/abc")).toBe(false);
    expect(isAllowedPushEndpoint("https://evil.example/push")).toBe(false);
    expect(isAllowedPushEndpoint("https://192.168.1.9/push")).toBe(false);
  });

  it("requires the worker secret; the public app key is not enough", () => {
    const req = new Request("https://example.test/functions/v1/dispatch-notifications", {
      method: "POST",
      headers: { authorization: "Bearer public-anon-key" },
    });
    expect(workerAuthorized(req, "worker-secret")).toBe(false);
    const ok = new Request(req.url, {
      method: "POST",
      headers: { "x-notification-worker-secret": "worker-secret" },
    });
    expect(workerAuthorized(ok, "worker-secret")).toBe(true);
  });

  it("verifies Resend/Svix webhook signatures and rejects stale timestamps", async () => {
    const secretBytes = new Uint8Array(32);
    secretBytes.fill(7);
    const secret = `whsec_${btoa(String.fromCharCode(...secretBytes))}`;
    const id = "msg_1";
    const timestamp = String(Math.floor(Date.parse("2026-12-02T12:00:00Z") / 1000));
    const body = JSON.stringify({ type: "email.delivered", data: { email_id: "re_1" } });
    const signature = await hmacSha256Base64(secretBytes, `${id}.${timestamp}.${body}`);
    expect(await verifySvixSignature({
      secret,
      body,
      id,
      timestamp,
      signatureHeader: `v1,${signature}`,
      nowMs: Date.parse("2026-12-02T12:00:00Z"),
    })).toBe(true);
    expect(await verifySvixSignature({
      secret,
      body,
      id,
      timestamp,
      signatureHeader: `v1,${signature}`,
      nowMs: Date.parse("2026-12-02T13:00:00Z"),
    })).toBe(false);
  });
});

describe("[C] fail-closed RPC payloads and webhook recorder", () => {
  it("rejects a recheck that is not exactly one object with required booleans", () => {
    expect(() => parseRecheck(undefined)).toThrow(/invalid_recheck_payload/);
    expect(() => parseRecheck([])).toThrow(/invalid_recheck_payload/);
    expect(() => parseRecheck([{}, {}])).toThrow(/invalid_recheck_payload/);
    expect(() => parseRecheck({ authorized: true, preference_enabled: true, account_approved: true })).toThrow(
      /invalid_conversation_read/,
    );
    expect(() => parseRecheck({ channel: "sms" })).toThrow(/invalid_/);
    expect(
      parseRecheck({
        authorized: true,
        preference_enabled: true,
        account_approved: true,
        conversation_read: false,
        recipient_email: "user@example.test",
      }),
    ).toMatchObject({ authorized: true, recipientEmail: "user@example.test" });
  });

  it("rejects claimed rows whose channel is not email or push", () => {
    expect(() => parseClaimedRow({
      delivery_id: "d1",
      event_id: "e1",
      event_type: "request.created",
      channel: "sms",
      recipient_user_id: "u1",
      idempotency_key: "k1",
    })).toThrow(/invalid_claim_channel/);
  });

  it("keeps valid claimed rows when a sibling in the same batch is malformed", () => {
    const good = {
      delivery_id: "good",
      event_id: "e1",
      event_type: "request.created",
      channel: "email",
      recipient_user_id: "u1",
      idempotency_key: "k1",
    };
    const bad = {
      delivery_id: "bad",
      event_id: "e2",
      event_type: "request.created",
      channel: "sms",
      recipient_user_id: "u2",
      idempotency_key: "k2",
    };
    const { valid, invalid } = partitionClaimedBatch([good, bad, { ...good, delivery_id: "good2", event_id: "e3", idempotency_key: "k3" }]);
    expect(valid.map((row) => row.deliveryId)).toEqual(["good", "good2"]);
    expect(invalid).toEqual([
      { deliveryId: "bad", targetId: null, attemptCount: null, error: "invalid_claim_channel" },
    ]);
  });

  it("acks only the malformed claimed row and still returns its valid siblings", async () => {
    const calls: Array<{ fn: string; args?: Record<string, unknown> }> = [];
    const queue = supabaseQueue(
      {
        async rpc(fn, args) {
          calls.push({ fn, args });
          if (fn === "notification_claim_deliveries") {
            return {
              data: [
                {
                  delivery_id: "good",
                  event_id: "e1",
                  event_type: "request.created",
                  channel: "email",
                  recipient_user_id: "u1",
                  idempotency_key: "k1",
                },
                {
                  delivery_id: "bad",
                  event_id: "e2",
                  event_type: "request.created",
                  channel: "sms",
                  recipient_user_id: "u2",
                  idempotency_key: "k2",
                  attempt_count: 1,
                },
                "not-an-object",
              ],
              error: null,
            };
          }
          return { data: null, error: null };
        },
      },
      "test-worker",
    );
    const claimed = await queue.claim("test-worker", 10, 45);
    expect(claimed.map((row) => row.deliveryId)).toEqual(["good"]);
    expect(claimed[0]?.claimedBy).toBe("test-worker");
    expect(claimed.rejected).toEqual([
      { deliveryId: "bad", targetId: null, error: "invalid_claim_channel", deadLettered: true },
      { deliveryId: null, targetId: null, error: "invalid_claim_row", deadLettered: false },
    ]);
    const acks = calls.filter((call) => call.fn === "notification_ack_delivery");
    expect(acks).toHaveLength(1);
    expect(acks[0]?.args).toMatchObject({
      p_delivery_id: "bad",
      p_outcome: "permanent_failed",
      p_error: "invalid_claim_channel",
      p_worker_id: "test-worker",
      p_attempts: 1,
    });
    expect(calls.some((call) => call.fn === "notification_claim_deliveries" && call.args && "p_max_attempts" in call.args)).toBe(true);
  });

  describe("mixed claimed batch through processDispatch", () => {
    const goodRow = (id: string) => ({
      delivery_id: id,
      event_id: `e-${id}`,
      event_type: "request.created",
      channel: "email",
      recipient_user_id: `u-${id}`,
      idempotency_key: `k-${id}`,
      destination_path: "/maintenance/1",
      created_at: "2026-12-02T11:59:00Z",
    });
    const badRow = { ...goodRow("bad"), channel: "sms" };

    function rpcHarness(badAck: "ok" | "error" | "throw") {
      const calls: Array<{ fn: string; args?: Record<string, unknown> }> = [];
      const client = {
        async rpc(fn: string, args?: Record<string, unknown>) {
          calls.push({ fn, args });
          if (fn === "notification_get_delivery_controls") {
            return { data: { email_live: false, push_live: false }, error: null };
          }
          if (fn === "notification_claim_deliveries") {
            return { data: [goodRow("good1"), badRow, goodRow("good2"), { channel: "email" }], error: null };
          }
          if (fn === "notification_recheck_delivery") {
            return {
              data: {
                authorized: true,
                preference_enabled: true,
                account_approved: true,
                conversation_read: false,
                recipient_email: "user@example.test",
              },
              error: null,
            };
          }
          if (fn === "notification_fence_delivery") return { data: true, error: null };
          if (fn === "notification_ack_delivery" && args?.p_delivery_id === "bad") {
            if (badAck === "throw") throw new Error("ack exploded");
            if (badAck === "error") return { data: null, error: { message: "ack rejected" } };
          }
          return { data: null, error: null };
        },
      };
      return { calls, queue: supabaseQueue(client, "test-worker") };
    }

    for (const badAck of ["ok", "error", "throw"] as const) {
      it(`acks valid rows, isolates the bad row and reports the run (bad-row ack: ${badAck})`, async () => {
        const { calls, queue } = rpcHarness(badAck);
        const summary = await processDispatch({ queue, config: cfg(), clock: clock() });

        const acks = calls.filter((call) => call.fn === "notification_ack_delivery");
        const goodAcks = acks.filter((call) => call.args?.p_delivery_id !== "bad");
        expect(goodAcks.map((call) => [call.args?.p_delivery_id, call.args?.p_outcome])).toEqual([
          ["good1", "captured"],
          ["good2", "captured"],
        ]);
        // Valid rows still pass the send fence under this run's claim before capture.
        const fences = calls.filter((call) => call.fn === "notification_fence_delivery");
        expect(fences.map((call) => call.args?.p_delivery_id)).toEqual(["good1", "good2"]);
        for (const ack of goodAcks) expect(ack.args?.p_worker_id).toBe(summary.workerId);
        expect(acks.filter((call) => call.args?.p_delivery_id === "bad")).toHaveLength(1);
        expect(acks.find((call) => call.args?.p_delivery_id === "bad")?.args).toMatchObject({
          p_outcome: "permanent_failed",
          p_error: "invalid_claim_channel",
          p_worker_id: summary.workerId,
        });
        expect(calls.some((call) => call.fn === "notification_recheck_delivery" && call.args?.p_delivery_id === "bad")).toBe(false);
        expect(calls.some((call) => call.fn === "notification_fence_delivery" && call.args?.p_delivery_id === "bad")).toBe(false);

        expect(summary.captured).toBe(2);
        expect(summary.claimed).toBe(4);
        expect(summary.invalidClaimRows).toBe(2);
        expect(summary.permanentFailed).toBe(badAck === "ok" ? 1 : 0);
        expect(summary.error).toBe("invalid_claim_rows:2");
        expect(summary.queueUnavailable).toBe(false);
        const run = calls.find((call) => call.fn === "notification_record_dispatch_run");
        expect(run?.args).toMatchObject({ p_claimed: 4, p_captured: 2, p_error: "invalid_claim_rows:2" });
      });
    }

    it("a clean batch reports no invalid rows and no error", async () => {
      const calls: Array<{ fn: string; args?: Record<string, unknown> }> = [];
      const queue = supabaseQueue(
        {
          async rpc(fn, args) {
            calls.push({ fn, args });
            if (fn === "notification_get_delivery_controls") return { data: { email_live: false, push_live: false }, error: null };
            if (fn === "notification_claim_deliveries") return { data: [goodRow("only")], error: null };
            if (fn === "notification_recheck_delivery") {
              return {
                data: { authorized: true, preference_enabled: true, account_approved: true, conversation_read: false, recipient_email: "user@example.test" },
                error: null,
              };
            }
            if (fn === "notification_fence_delivery") return { data: true, error: null };
            return { data: null, error: null };
          },
        },
        "test-worker",
      );
      const summary = await processDispatch({ queue, config: cfg(), clock: clock() });
      expect(summary).toMatchObject({ claimed: 1, captured: 1, invalidClaimRows: 0, error: null });
    });

    it("the worker returns 500 ok:false when any claimed row was malformed", () => {
      const source = readFileSync(resolve("supabase/functions/dispatch-notifications/index.ts"), "utf8");
      expect(source).toContain("summary.queueUnavailable ? 503 : summary.invalidClaimRows > 0 ? 500 : 200");
      expect(source).toContain("ok: status === 200");
      expect(source).toContain("invalidClaimRows: summary.invalidClaimRows");
    });
  });

  it("returns 503 when the provider-event recorder RPC is missing", () => {
    expect(providerWebhookStoreResponse(null)).toEqual({ status: 200, body: { ok: true } });
    expect(
      providerWebhookStoreResponse({
        message: "Could not find the function public.notification_record_provider_event in the schema cache",
      }),
    ).toEqual({ status: 503, body: { error: "recorder_unavailable" } });
    expect(providerWebhookStoreResponse({ message: "duplicate key" }).status).toBe(500);
  });
});

describe("[C] merged controls", () => {
  it("unions env and database allowlists", () => {
    const merged = mergeControls(cfg({ emailMode: "allowlist", emailAllowlist: ["a@test"] }), {
      emailLive: true,
      pushLive: false,
      emailAllowlist: ["B@TEST"],
      pushAllowlistUserIds: [],
    });
    expect(merged.emailMode).toBe("allowlist");
    expect(merged.emailAllowlist.sort()).toEqual(["a@test", "b@test"]);
  });
});

function liveOk(): TransportResult {
  return {
    outcome: "accepted",
    providerId: "prov_1",
    statusCode: 200,
    retryAfterSeconds: null,
    error: null,
    captured: false,
  };
}
