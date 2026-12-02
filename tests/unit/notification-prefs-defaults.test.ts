/**
 * Account notification prefs on current staging are localStorage-only and
 * default every toggle to true, including push. PR #136: email defaults off
 * until rollout/user enable; push must not show enabled without a saved
 * subscription. This source lock fails when Agent B changes the defaults —
 * update the assertions to the contract, do not treat local true as delivery.
 */
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, test } from "vitest";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const ACCOUNT = readFileSync(resolve(ROOT, "src/client/components/account/account-page.tsx"), "utf8");
const HOST = readFileSync(resolve(ROOT, "src/client/components/messages/notifications-host.tsx"), "utf8");

describe("[R6] Account prefs and bell refresh — staging source lock", () => {
  test("prefs are keyed per user in localStorage, not a server table", () => {
    expect(ACCOUNT).toContain("lg-account-notification-prefs:");
    expect(ACCOUNT).toMatch(/backend pending/i);
    expect(ACCOUNT).not.toMatch(/from\("NotificationPreferences"\)/);
  });

  test("defaultPrefs currently enables email and push locally (PR #136 pitfall)", () => {
    expect(ACCOUNT).toMatch(/emailRequestUpdates:\s*true/);
    expect(ACCOUNT).toMatch(/emailNewMessages:\s*true/);
    expect(ACCOUNT).toMatch(/alertNewRequests:\s*true/);
    expect(ACCOUNT).toMatch(/pushThisDevice:\s*true/);
  });

  test("bell refresh is focus + inbox event, not Realtime or polling", () => {
    expect(HOST).toContain("INBOX_CHANGED_EVENT");
    expect(HOST).toContain('addEventListener("focus"');
    expect(HOST).not.toMatch(/postgres_changes|\.channel\(/);
    expect(HOST).not.toMatch(/setInterval/);
  });
});

describe("PR #136 prefs and refresh still to implement", () => {
  test.todo("email defaults off; push switch is not enabled without permission + saved subscription");
  test.todo("save failures are visible; prefs are read from NotificationPreferences");
  test.todo("one refresh coordinator: focus plus bounded polling or authorized Realtime, cleaned up on account change");
});
