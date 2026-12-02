/**
 * W3 / WS-6: the bell against the emulator (contract §2.5). The app's own client loads the
 * bell exactly as the browser does (lib/notifications.ts loadNotifications).
 *   - flag off (v2: false): the legacy bell — no NotificationRecipients read, derived rows as today;
 *   - flag on  (v2: true):  feed rows for the v2 request, no derived status rows for it, and
 *                           mark-read through the RPCs.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test, vi } from "vitest";
import {
  currentNotificationViewer,
  loadNotifications,
  markAllNotificationsRead,
  markNotificationRead,
} from "@/lib/notifications";
import { supabase } from "@/lib/supabase";
import { signInApp, signOutApp, sql } from "../support/harness";
import { kit, newRequest, schedule, setSwitch, setupKit, toAuthorized } from "./w3-notify-kit";

let v2Id = 0;

beforeAll(async () => {
  await setupKit();
  await setSwitch(true);
  v2Id = await newRequest("Bell leaky tap");
  await toAuthorized(v2Id, 20000);
  await schedule(v2Id);
});

beforeEach(async () => {
  await signInApp("tenant");
});

afterEach(async () => {
  vi.restoreAllMocks();
  await signOutApp();
});

afterAll(async () => {
  await setSwitch(false);
});

describe("[R6] the bell with the v2 flag off is the legacy bell", () => {
  test("no feed read, no feed rows; the v2 request still shows as a derived status row", async () => {
    const from = vi.spyOn(supabase, "from");
    const rpc = vi.spyOn(supabase, "rpc");
    const viewer = (await currentNotificationViewer())!;
    const snapshot = await loadNotifications(viewer, { v2: false });
    const tables = from.mock.calls.map((c) => c[0]);
    expect(tables).not.toContain("NotificationRecipients");
    expect(rpc).not.toHaveBeenCalled();
    expect(snapshot.items.some((i) => i.id.startsWith("feed:"))).toBe(false);
    const statusRow = snapshot.items.find((i) => i.id.startsWith("status:") && i.href === `/maintenance/${v2Id}`);
    expect(statusRow?.sentence).toMatch(/is booked/);
  });
});

describe("[R6] the bell with the v2 flag on reads the feed", () => {
  test("feed rows replace derived rows for the v2 request; they mark read through the RPCs", async () => {
    const viewer = (await currentNotificationViewer())!;
    const snapshot = await loadNotifications(viewer, { v2: true });
    const mine = snapshot.items.filter((i) => i.href === `/maintenance/${v2Id}`);
    expect(mine.some((i) => i.id.startsWith("status:"))).toBe(false);
    const feed = mine.filter((i) => i.id.startsWith("feed:"));
    expect(feed.map((i) => i.sentence)).toEqual([
      "A visit is booked for your request “Bell leaky tap”. Open it for the time.",
      "Your request “Bell leaky tap” is moving ahead. We're scheduling a visit next.",
    ]);
    expect(feed.every((i) => i.unread)).toBe(true);

    await markNotificationRead(feed[0], snapshot, viewer);
    const [row] = await sql<{ read_at: string | null }>(
      `select read_at from public."NotificationRecipients" where id = $1`, [Number(feed[0].id.slice(5))]);
    expect(row.read_at).not.toBeNull();

    await markAllNotificationsRead(snapshot, viewer);
    const after = await loadNotifications(viewer, { v2: true });
    expect(after.items.filter((i) => i.id.startsWith("feed:")).every((i) => !i.unread)).toBe(true);
    const unread = await sql<{ n: number }>(
      `select count(*)::int as n from public."NotificationRecipients" where user_id = $1 and read_at is null`,
      [kit.world.users.tenant.id],
    );
    expect(unread[0].n).toBe(0);
  });

  test("a landlord's v1 urgent request keeps its derived row next to the feed", async () => {
    await setSwitch(false);
    const legacy = await newRequest("Bell legacy urgent", { priority: "Urgent" });
    await setSwitch(true);
    const v2 = await newRequest("Bell v2 urgent", { priority: "Urgent" });
    await signInApp("landlord");
    const viewer = (await currentNotificationViewer())!;
    const snapshot = await loadNotifications(viewer, { v2: true });
    expect(snapshot.items.some((i) => i.id === `urgent:${legacy}`)).toBe(true);
    expect(snapshot.items.some((i) => i.id === `urgent:${v2}`)).toBe(false);
    expect(snapshot.items.some((i) => i.id.startsWith("feed:") && i.href === `/maintenance/${v2}`)).toBe(true);
  });
});
