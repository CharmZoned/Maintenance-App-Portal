/**
 * Account notification prefs persist on the server. Email/push default off
 * until the user enables them. Push on this device is not a localStorage
 * toggle that starts true.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";
import { categoriesFromRows } from "@/lib/notification-preferences";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ACCOUNT = readFileSync(resolve(ROOT, "src/client/components/account/account-page.tsx"), "utf8");
const HOST = readFileSync(resolve(ROOT, "src/client/components/messages/notifications-host.tsx"), "utf8");
const PREFS = readFileSync(resolve(ROOT, "src/client/lib/notification-preferences.ts"), "utf8");
const REALTIME = readFileSync(resolve(ROOT, "src/client/lib/inbox-realtime.ts"), "utf8");

describe("[R6] Account prefs and bell refresh", () => {
  test("prefs are saved through the server category RPC, not localStorage", () => {
    expect(ACCOUNT).not.toContain("lg-account-notification-prefs:");
    expect(PREFS).toContain("set_notification_preference_category");
    expect(PREFS).toContain("list_notification_preferences");
  });

  test("missing server rows keep email and push off", () => {
    const rows = categoriesFromRows([], "admin");
    expect(rows.every((row) => !row.email && !row.push)).toBe(true);
  });

  test("new_messages is on when either canonical or chat.* keys are enabled", () => {
    const rows = categoriesFromRows(
      [
        { user_id: "u", event_type: "chat.office_message", channel: "email", enabled: true },
        { user_id: "u", event_type: "request.message", channel: "email", enabled: true },
      ],
      "tenant",
    );
    expect(rows.find((row) => row.category === "new_messages")?.email).toBe(true);
  });

  test("bell refresh coordinator uses Realtime plus a poll fallback", () => {
    expect(HOST).toContain("startInboxRealtime");
    expect(REALTIME).toContain("postgres_changes");
    expect(REALTIME).toContain("POLL_MS");
  });
});
