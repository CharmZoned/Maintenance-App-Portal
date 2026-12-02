import { describe, expect, it } from "vitest";
import { workerAuthorized, verifySvixSignature, hmacSha256Base64 } from "../../supabase/functions/_shared/notifications/auth.ts";
import { envOf, gateLiveMode, mergeControls, parseChannelMode } from "../../supabase/functions/_shared/notifications/config.ts";
import { isAllowedPushEndpoint } from "../../supabase/functions/_shared/notifications/endpoints.ts";
import { processDispatch } from "../../supabase/functions/_shared/notifications/processor.ts";
import { classifyHttpStatus, idempotencyWindowExpired, nextBackoffMs } from "../../supabase/functions/_shared/notifications/retry.ts";
import { eventCopy, isMessageEvent, renderEmail, renderPushPayload } from "../../supabase/functions/_shared/notifications/templates.ts";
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
    expect([...queue.rows.values()][0]?.outcome).toBe("dead_letter");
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
    expect(isMessageEvent("office.message")).toBe(true);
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
