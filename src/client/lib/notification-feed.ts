/**
 * The durable notification feed (maintenance workflow v2, contract §2.5): the signed-in
 * user's own NotificationRecipients rows.
 *
 * The server writes these rows (private.fanout_workflow_event) with the text already
 * rendered for the reader's audience, so the client only shows `body` — it never builds
 * workflow copy itself and never sees another audience's numbers. RLS returns own rows only.
 *
 *   - read:      loadFeed()                         newest first, capped
 *   - mark read: markFeedRead(ids) / markAllFeedRead(before) — the RPCs that can only set read_at
 *   - live:      watchFeed(userId, onChange)        Realtime postgres_changes on own rows; the
 *                                                   bell keeps its focus reload as the fallback
 *
 * Used by lib/notifications.ts only when FEATURES.maintenanceV2 is on; with the flag off
 * nothing here runs and the bell is exactly the legacy one.
 */
import { formatMessageTime, type NotificationItemData } from "@/lib/messages";
import { supabase } from "@/lib/supabase";

/** One NotificationRecipients row as the bell reads it. */
export interface FeedRow {
  id: number;
  event_id: number | null;
  audience: "admin" | "worker" | "landlord" | "tenant";
  kind: string;
  title: string;
  body: string;
  href: string | null;
  created_at: string;
  read_at: string | null;
}

export const FEED_COLUMNS = "id, event_id, audience, kind, title, body, href, created_at, read_at";
/** At most this many feed rows are read per load. */
export const FEED_SCAN = 30;
const FEED_PREFIX = "feed:";

export const feedItemId = (rowId: number) => `${FEED_PREFIX}${rowId}`;

export function isFeedItemId(id: string): boolean {
  return id.startsWith(FEED_PREFIX);
}

/** The NotificationRecipients id behind a bell row id, or null. */
export function feedRowId(itemId: string): number | null {
  if (!isFeedItemId(itemId)) return null;
  const n = Number(itemId.slice(FEED_PREFIX.length));
  return Number.isInteger(n) && n > 0 ? n : null;
}

/** A safe in-app link: a path on this site, else none. */
function safeHref(href: string | null): string | undefined {
  if (!href || !href.startsWith("/") || href.startsWith("//")) return undefined;
  return href;
}

/** One bell row from a feed row. The sentence is the server's audience-rendered body. */
export function feedItem(row: FeedRow, now: Date = new Date()): NotificationItemData {
  return {
    id: feedItemId(row.id),
    sentence: row.body,
    at: row.created_at,
    time: formatMessageTime(row.created_at, now),
    unread: row.read_at == null,
    href: safeHref(row.href),
  };
}

function fail(error: { message: string } | null): void {
  if (error) throw new Error(error.message);
}

/** The reader's newest feed rows (RLS: own rows only), created at or after `since`. */
export async function loadFeed(opts: { since?: string; limit?: number } = {}): Promise<FeedRow[]> {
  let query = supabase
    .from("NotificationRecipients")
    .select(FEED_COLUMNS)
    .order("created_at", { ascending: false })
    .limit(opts.limit ?? FEED_SCAN);
  if (opts.since) query = query.gte("created_at", opts.since);
  const { data, error } = await query;
  fail(error);
  return (data ?? []) as FeedRow[];
}

/** Mark feed rows read (the RPC ignores ids that are not the caller's). */
export async function markFeedRead(rowIds: readonly number[]): Promise<void> {
  if (rowIds.length === 0) return;
  const { error } = await supabase.rpc("notification_mark_read", { p_ids: [...rowIds] });
  fail(error);
}

/** Mark every own feed row created at or before `before` read (a server time: rows that land meanwhile stay unread). */
export async function markAllFeedRead(before: string | null): Promise<void> {
  const { error } = await supabase.rpc("notification_mark_all_read", { p_before: before });
  fail(error);
}

/**
 * Live updates: calls `onChange` when one of the reader's own rows is inserted or updated
 * (Realtime applies the table's RLS too). Returns the cleanup. Best effort: if Realtime is
 * unavailable nothing happens and the bell's focus reload still catches up.
 */
export function watchFeed(userId: string | null, onChange: () => void): () => void {
  if (!userId) return () => undefined;
  try {
    const channel = supabase
      .channel(`notifications:${userId}`)
      .on(
        "postgres_changes",
        { event: "*", schema: "public", table: "NotificationRecipients", filter: `user_id=eq.${userId}` },
        () => onChange(),
      )
      .subscribe();
    return () => {
      void supabase.removeChannel(channel).catch(() => undefined);
    };
  } catch {
    return () => undefined;
  }
}
