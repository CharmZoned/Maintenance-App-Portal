/**
 * One authorized Realtime refresh coordinator for the bell, Messages badge,
 * and inbox pages. Database publication is not enough on its own — this
 * subscribes as the signed-in user (RLS applies) and fans out through the
 * existing `lg:inbox-changed` event so surfaces do not scan independently.
 */
import { announceInboxChanged } from "./inbox";
import { supabase } from "./supabase";

const CHANNEL_PREFIX = "lg-inbox-rt:";
const DEBOUNCE_MS = 250;
const POLL_MS = 60_000;

/** Tables published on supabase_realtime (including Agent A activity). */
const REALTIME_TABLES = [
  "OfficeMessages",
  "MaintenanceRequestComments",
  "MaintenanceRequests",
  "NotificationActivity",
] as const;

type RealtimeHandle = {
  userId: string;
  channel: ReturnType<typeof supabase.channel>;
  subscribed: boolean;
  poll: number | null;
  debounce: number | null;
};

let handle: RealtimeHandle | null = null;

function bump(): void {
  if (!handle) return;
  if (handle.debounce != null) window.clearTimeout(handle.debounce);
  handle.debounce = window.setTimeout(() => {
    if (handle) handle.debounce = null;
    announceInboxChanged();
  }, DEBOUNCE_MS);
}

function stopPoll(current: RealtimeHandle): void {
  if (current.poll != null) {
    window.clearInterval(current.poll);
    current.poll = null;
  }
}

function startPoll(current: RealtimeHandle): void {
  if (current.poll != null) return;
  current.poll = window.setInterval(() => {
    if (document.visibilityState !== "visible") return;
    announceInboxChanged();
  }, POLL_MS);
}

function tearDown(current: RealtimeHandle): void {
  stopPoll(current);
  if (current.debounce != null) window.clearTimeout(current.debounce);
  void supabase.removeChannel(current.channel);
}

/** Start (or replace) the singleton Realtime subscription for this account. */
export function startInboxRealtime(userId: string): void {
  if (typeof window === "undefined") return;
  if (handle?.userId === userId) return;
  if (handle) tearDown(handle);

  const channel = supabase.channel(`${CHANNEL_PREFIX}${userId}`);
  for (const table of REALTIME_TABLES) {
    channel.on("postgres_changes", { event: "*", schema: "public", table }, () => bump());
  }

  const next: RealtimeHandle = {
    userId,
    channel,
    subscribed: false,
    poll: null,
    debounce: null,
  };
  handle = next;
  startPoll(next);

  channel.subscribe((status) => {
    if (handle !== next) return;
    next.subscribed = status === "SUBSCRIBED";
    if (next.subscribed) stopPoll(next);
    else startPoll(next);
  });
}

export function stopInboxRealtime(): void {
  if (!handle) return;
  tearDown(handle);
  handle = null;
}

export function inboxRealtimeUserId(): string | null {
  return handle?.userId ?? null;
}

/** True when the live channel is subscribed (tests and diagnostics). */
export function inboxRealtimeIsLive(): boolean {
  return Boolean(handle?.subscribed);
}
