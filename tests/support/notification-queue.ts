import { parseRecheck } from "../../supabase/functions/_shared/notifications/supabase-queue.ts";
import type {
  ClaimedDelivery,
  DeliveryControls,
  DispatchRunRecord,
  QueueClient,
  RecheckResult,
} from "../../supabase/functions/_shared/notifications/types.ts";

type Stored = ClaimedDelivery & {
  status: "pending" | "leased" | "done";
  nextAttemptAt: number;
  leaseUntil: number | null;
  leasedBy: string | null;
  outcome: string | null;
  providerId: string | null;
  lastError: string | null;
  mode: string | null;
};

function ownsClaim(row: Stored | undefined, item: ClaimedDelivery): row is Stored {
  if (!row || row.status !== "leased") return false;
  if (item.claimedBy && row.leasedBy !== item.claimedBy) return false;
  if (row.attemptCount !== item.attemptCount) return false;
  return true;
}

export class FakeNotificationQueue implements QueueClient {
  rows = new Map<string, Stored>();
  revoked = new Map<string, string>();
  runs: DispatchRunRecord[] = [];
  controls: DeliveryControls = {
    emailLive: false,
    pushLive: false,
    emailAllowlist: [],
    pushAllowlistUserIds: [],
  };
  rechecks = new Map<string, RecheckResult>();
  rawRechecks = new Map<string, unknown>();
  loadControlsError: Error | null = null;
  now = Date.now();

  keyOf(item: Pick<ClaimedDelivery, "eventId" | "recipientUserId" | "channel" | "targetId">): string {
    return `${item.eventId}:${item.recipientUserId}:${item.channel}:${item.targetId ?? ""}`;
  }

  enqueue(item: ClaimedDelivery, opts?: { nextAttemptAt?: number; recheck?: RecheckResult }): Stored {
    const key = this.keyOf(item);
    const existing = this.rows.get(key);
    if (existing) return existing;
    const stored: Stored = {
      ...item,
      status: "pending",
      nextAttemptAt: opts?.nextAttemptAt ?? this.now,
      leaseUntil: null,
      leasedBy: null,
      outcome: null,
      providerId: null,
      lastError: null,
      mode: null,
    };
    this.rows.set(key, stored);
    if (opts?.recheck) this.rechecks.set(item.deliveryId, opts.recheck);
    return stored;
  }

  async recoverExpiredLeases(): Promise<number> {
    let recovered = 0;
    for (const row of this.rows.values()) {
      if (row.status === "leased" && (row.leaseUntil ?? 0) <= this.now) {
        row.status = "pending";
        row.leaseUntil = null;
        row.leasedBy = null;
        recovered += 1;
      }
    }
    return recovered;
  }

  async claim(workerId: string, limit: number, leaseSeconds: number, maxAttempts = 8): Promise<ClaimedDelivery[]> {
    const due = [...this.rows.values()]
      .filter((row) =>
        row.status === "pending"
        && row.nextAttemptAt <= this.now
        && row.attemptCount <= maxAttempts
      )
      .slice(0, limit);
    const leaseUntil = this.now + leaseSeconds * 1000;
    for (const row of due) {
      row.status = "leased";
      row.leasedBy = workerId;
      row.leaseUntil = leaseUntil;
      row.attemptCount += 1;
      if (!row.firstAttemptAt) row.firstAttemptAt = new Date(this.now).toISOString();
    }
    return due.map((row) => ({ ...row, claimedBy: workerId }));
  }

  async recheck(item: ClaimedDelivery): Promise<RecheckResult> {
    if (this.onRecheck) await this.onRecheck(item);
    if (this.rawRechecks.has(item.deliveryId)) {
      return parseRecheck(this.rawRechecks.get(item.deliveryId));
    }
    return (
      this.rechecks.get(item.deliveryId) ?? {
        authorized: true,
        preferenceEnabled: true,
        accountApproved: true,
        conversationRead: false,
        recipientEmail: item.recipientEmail,
        subscription: item.subscription,
        suppressionReason: null,
      }
    );
  }

  /** Runs inside recheck, before the send: lets a test move time or start another worker. */
  onRecheck: ((item: ClaimedDelivery) => Promise<void> | void) | null = null;
  fenceCalls = 0;

  async fence(item: ClaimedDelivery, holdSeconds: number): Promise<boolean> {
    this.fenceCalls += 1;
    const row = this.rows.get(this.keyOf(item));
    if (!ownsClaim(row, item)) return false;
    if ((row.leaseUntil ?? 0) <= this.now) return false;
    row.leaseUntil = Math.max(row.leaseUntil ?? 0, this.now + holdSeconds * 1000);
    return true;
  }

  async acknowledge(
    item: ClaimedDelivery,
    outcome: string,
    detail: { providerId: string | null; error: string | null; mode: string },
  ): Promise<void> {
    const row = this.rows.get(this.keyOf(item));
    if (!ownsClaim(row, item)) return;
    row.status = "done";
    row.outcome = outcome;
    row.providerId = detail.providerId;
    row.lastError = detail.error;
    row.mode = detail.mode;
    row.leaseUntil = null;
    row.leasedBy = null;
  }

  async retry(item: ClaimedDelivery, nextAttemptAt: Date, error: string, _retryAfterSeconds: number | null): Promise<void> {
    const row = this.rows.get(this.keyOf(item));
    if (!ownsClaim(row, item)) return;
    row.status = "pending";
    row.nextAttemptAt = nextAttemptAt.getTime();
    row.lastError = error;
    row.leaseUntil = null;
    row.leasedBy = null;
  }

  async revokeSubscription(subscriptionId: string, reason: string): Promise<void> {
    this.revoked.set(subscriptionId, reason);
  }

  async loadControls(): Promise<DeliveryControls> {
    if (this.loadControlsError) throw this.loadControlsError;
    return { ...this.controls, emailAllowlist: [...this.controls.emailAllowlist], pushAllowlistUserIds: [...this.controls.pushAllowlistUserIds] };
  }

  async recordRun(run: DispatchRunRecord): Promise<void> {
    this.runs.push(run);
  }
}

export function delivery(partial: Partial<ClaimedDelivery> & Pick<ClaimedDelivery, "deliveryId" | "eventId" | "channel" | "recipientUserId">): ClaimedDelivery {
  return {
    targetId: partial.channel === "push" ? partial.targetId ?? "sub-1" : null,
    eventType: "request.message",
    eventVersion: 1,
    recipientEmail: "user@example.test",
    destinationPath: "/messages?thread=office:1",
    createdAt: new Date().toISOString(),
    attemptCount: 0,
    firstAttemptAt: null,
    subscription: null,
    conversationKey: "office:1",
    actorUserId: "actor",
    ...partial,
    idempotencyKey:
      partial.idempotencyKey ??
      `${partial.channel}:${partial.eventId}:${partial.recipientUserId}:${partial.targetId ?? ""}`,
  };
}
