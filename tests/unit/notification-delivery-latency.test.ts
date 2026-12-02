import { describe, expect, it } from "vitest";
import { processDispatch } from "../../supabase/functions/_shared/notifications/processor.ts";
import { envOf } from "../../supabase/functions/_shared/notifications/config.ts";
import { defaultClock } from "../../supabase/functions/_shared/notifications/types.ts";
import { delivery, FakeNotificationQueue } from "../support/notification-queue.ts";

describe("[C] new-message submission latency", () => {
  it("submits a new-message email to the capture transport in under 5s including the 2s read-watermark delay", async () => {
    const queue = new FakeNotificationQueue();
    const createdAt = new Date().toISOString();
    queue.enqueue(delivery({
      deliveryId: "msg-1",
      eventId: "evt-msg-1",
      channel: "email",
      recipientUserId: "u-msg",
      eventType: "office.message",
      destinationPath: "/messages?thread=office:7",
      createdAt,
    }));
    const started = performance.now();
    const summary = await processDispatch({
      queue,
      config: {
        ...envOf({}),
        workerId: "latency-worker",
        workerSecret: "x",
        portalOrigin: "https://portal.example.test",
        messageEmailDelayMs: 2_000,
        emailMode: "capture",
        pushMode: "capture",
      },
      clock: defaultClock,
    });
    const elapsedMs = performance.now() - started;
    expect(summary.queueUnavailable).toBe(false);
    expect(summary.claimed).toBe(1);
    expect(summary.captured).toBe(1);
    expect(summary.accepted).toBe(0);
    expect([...queue.rows.values()][0]?.outcome).toBe("captured");
    expect(elapsedMs).toBeLessThan(5_000);
    // Evidence: processor wait + capture ack, measured with performance.now().
    expect(elapsedMs).toBeGreaterThan(1_500);
    expect(summary.elapsedMs).toBeLessThan(5_000);
  });

  it("submits a new-message push immediately (no email delay) well under 5s", async () => {
    const queue = new FakeNotificationQueue();
    queue.enqueue(delivery({
      deliveryId: "msg-push",
      eventId: "evt-msg-2",
      channel: "push",
      recipientUserId: "u-msg",
      eventType: "request.message",
      destinationPath: "/messages?thread=request:4",
      targetId: "phone",
      subscription: {
        subscriptionId: "phone",
        endpoint: "https://fcm.googleapis.com/fcm/send/abc",
        p256dh: "p",
        auth: "a",
        vapidKeyVersion: "1",
        revoked: false,
      },
    }));
    const started = performance.now();
    const summary = await processDispatch({
      queue,
      config: {
        ...envOf({}),
        workerId: "latency-worker",
        portalOrigin: "https://portal.example.test",
        messageEmailDelayMs: 2_000,
        emailMode: "capture",
        pushMode: "capture",
      },
      clock: defaultClock,
    });
    const elapsedMs = performance.now() - started;
    expect(summary.captured).toBe(1);
    expect(elapsedMs).toBeLessThan(1_000);
    expect(summary.elapsedMs).toBeLessThan(1_000);
  });
});
