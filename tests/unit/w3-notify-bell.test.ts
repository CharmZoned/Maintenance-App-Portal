/**
 * The bell with the v2 feed (contract §2.5): lib/notifications.ts buildNotifications with
 * feed rows, lib/notification-feed.ts helpers. Flag off (no feed) must be the legacy bell
 * exactly; flag on drops derived rows for v2 requests (the feed covers them) and keeps v1.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { InboxConversation } from "../../src/client/lib/inbox";
import {
  feedItem,
  feedRowId,
  isFeedItemId,
  watchFeed,
  type FeedRow,
} from "../../src/client/lib/notification-feed";
import {
  buildNotifications,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationRequestRow,
  type NotificationViewer,
  type StatusEventRow,
} from "../../src/client/lib/notifications";
import { supabase } from "../../src/client/lib/supabase";

const now = new Date("2026-12-02T15:00:00Z");
const H = (hoursAgo: number) => new Date(now.getTime() - hoursAgo * 3_600_000).toISOString();

const tina: NotificationViewer = { role: "tenant", userId: "u-tina", tenantId: 7, staffId: null };
const lena: NotificationViewer = { role: "landlord", userId: "u-lena", tenantId: null, staffId: null };

const request = (id: number, title: string, workflow_version?: number, priority = "Normal"): NotificationRequestRow => ({
  id,
  title,
  priority,
  created_at: H(48),
  scheduled_for: null,
  submitted_by_tenant_id: 7,
  assigned_staff_id: 3,
  property_id: 1,
  ...(workflow_version ? { workflow_version } : {}),
});

const status = (id: number, requestId: number, to: string, hoursAgo: number): StatusEventRow => ({
  id,
  created_at: H(hoursAgo),
  maintenance_request_id: requestId,
  from_status: "Open",
  to_status: to,
  changed_by_user_id: "u-sam",
  changed_by_role: "maintenance",
});

const feedRow = (id: number, hoursAgo: number, partial: Partial<FeedRow> = {}): FeedRow => ({
  id,
  event_id: 100 + id,
  audience: "tenant",
  kind: "visit_scheduled",
  title: "Visit booked",
  body: "A visit is booked for your request “Leaky tap”. Open it for the time.",
  href: "/maintenance/9",
  created_at: H(hoursAgo),
  read_at: null,
  ...partial,
});

const legacyTap = request(5, "Kitchen tap", 1);
const v2Tap = request(9, "Leaky tap", 2);
const events = [status(1, 5, "Closed", 3), status(2, 9, "Scheduled", 2), status(3, 9, "In Progress", 1)];

describe("[R6] bell, flag off: the legacy bell, unchanged", () => {
  it("derives status rows for every request when no feed is passed, whatever workflow it is on", () => {
    const off = buildNotifications({ viewer: tina, inbox: [], statusEvents: events, urgent: [], requests: [legacyTap, v2Tap], reads: [], now });
    const plain = buildNotifications({
      viewer: tina, inbox: [], statusEvents: events, urgent: [],
      requests: [request(5, "Kitchen tap"), request(9, "Leaky tap")], reads: [], now,
    });
    expect(off).toEqual(plain);
    expect(off.map((i) => i.id)).toEqual(["status:3", "status:2", "status:1"]);
    expect(off.some((i) => isFeedItemId(i.id))).toBe(false);
  });
});

describe("[R6] bell, flag on: the feed for v2, derived rows for v1", () => {
  it("drops derived rows of v2 requests, keeps v1 rows and messages, and adds the feed", () => {
    const message: InboxConversation = {
      key: "wo:9",
      kind: "request",
      requestId: 9,
      unread: true,
      last: { at: H(0.5), body: "On my way", authorRole: "maintenance", authorUserId: "u-sam", authorTenantId: null, authorStaffId: 3 },
    };
    const items = buildNotifications({
      viewer: tina,
      inbox: [message],
      statusEvents: events,
      urgent: [],
      requests: [legacyTap, v2Tap],
      reads: [],
      now,
      feed: [feedRow(41, 2), feedRow(42, 1, { kind: "work_started", body: "Work started on your request “Leaky tap”.", read_at: H(0.2) })],
    });
    expect(items.map((i) => i.id)).toEqual(["msg:wo:9", "feed:42", "feed:41", "status:1"]);
    expect(items.find((i) => i.id === "feed:41")).toMatchObject({ unread: true, href: "/maintenance/9", sentence: expect.stringMatching(/visit is booked/) });
    expect(items.find((i) => i.id === "feed:42")).toMatchObject({ unread: false });
  });

  it("drops an owner's derived urgent row for a v2 request (the feed has request_submitted)", () => {
    const urgentV1 = request(5, "Gas smell", 1, "Urgent");
    const urgentV2 = request(9, "Burst pipe", 2, "Urgent");
    const off = buildNotifications({ viewer: lena, inbox: [], statusEvents: [], urgent: [urgentV1, urgentV2], requests: [], reads: [], now });
    expect(off.map((i) => i.id)).toEqual(["urgent:5", "urgent:9"].sort());
    const on = buildNotifications({ viewer: lena, inbox: [], statusEvents: [], urgent: [urgentV1, urgentV2], requests: [], reads: [], now, feed: [] });
    expect(on.map((i) => i.id)).toEqual(["urgent:5"]);
  });

  it("feed rows: ids round-trip, only site paths become links, old rows fall out of the window", () => {
    expect(feedRowId("feed:42")).toBe(42);
    expect(feedRowId("status:42")).toBeNull();
    expect(feedRowId("feed:x")).toBeNull();
    expect(feedItem(feedRow(1, 1, { href: "https://evil.example/x" }), now).href).toBeUndefined();
    expect(feedItem(feedRow(1, 1, { href: "//evil.example/x" }), now).href).toBeUndefined();
    const old = buildNotifications({ viewer: tina, inbox: [], statusEvents: [], urgent: [], requests: [], reads: [], now, feed: [feedRow(7, 24 * 40)] });
    expect(old).toEqual([]);
  });
});

describe("[R6] bell actions for feed rows", () => {
  afterEach(() => vi.restoreAllMocks());

  it("opening a feed row marks it read through notification_mark_read; Mark all read uses the all-read RPC", async () => {
    const rpc = vi.spyOn(supabase, "rpc").mockResolvedValue({ data: 1, error: null } as never);
    const upsert = vi.fn().mockResolvedValue({ error: null });
    const del = { neq: () => ({ lte: () => Promise.resolve({ error: null }) }) };
    vi.spyOn(supabase, "from").mockReturnValue({ upsert, delete: () => del } as never);
    const item = feedItem(feedRow(42, 1), now);
    await markNotificationRead(item, { items: [item], inbox: [] }, tina);
    expect(rpc).toHaveBeenCalledWith("notification_mark_read", { p_ids: [42] });

    const older = feedItem(feedRow(41, 3), now);
    const legacy = { id: "status:1", sentence: "x", time: "", at: H(5), unread: true };
    await markAllNotificationsRead({ items: [item, older, legacy], inbox: [] }, tina);
    expect(rpc).toHaveBeenCalledWith("notification_mark_all_read", { p_before: item.at });
    // The legacy '*' point moves to the newest NON-feed row only.
    expect(upsert).toHaveBeenCalledWith({ item_key: "*", read_at: legacy.at }, { onConflict: "user_id,item_key" });
  });

  it("Mark all read with no feed rows makes no feed call (flag off)", async () => {
    const rpc = vi.spyOn(supabase, "rpc").mockResolvedValue({ data: 0, error: null } as never);
    const del = { neq: () => ({ lte: () => Promise.resolve({ error: null }) }) };
    vi.spyOn(supabase, "from").mockReturnValue({ upsert: vi.fn().mockResolvedValue({ error: null }), delete: () => del } as never);
    await markAllNotificationsRead({ items: [{ id: "status:1", sentence: "x", time: "", at: H(5), unread: true }], inbox: [] }, tina);
    expect(rpc).not.toHaveBeenCalled();
  });

  it("watchFeed subscribes to the reader's own rows only, and not at all without a user", () => {
    const on = vi.fn();
    const channelObj = { on: (...args: unknown[]) => { on(...args); return channelObj; }, subscribe: () => channelObj };
    const channel = vi.spyOn(supabase, "channel").mockReturnValue(channelObj as never);
    const remove = vi.spyOn(supabase, "removeChannel").mockResolvedValue("ok" as never);
    expect(typeof watchFeed(null, () => undefined)).toBe("function");
    expect(channel).not.toHaveBeenCalled();

    const stop = watchFeed("u-tina", () => undefined);
    expect(channel).toHaveBeenCalledWith("notifications:u-tina");
    expect(on).toHaveBeenCalledWith(
      "postgres_changes",
      { event: "*", schema: "public", table: "NotificationRecipients", filter: "user_id=eq.u-tina" },
      expect.any(Function),
    );
    stop();
    expect(remove).toHaveBeenCalled();
  });
});
