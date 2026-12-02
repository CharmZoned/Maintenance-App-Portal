import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { allowlistedDestination, allowlistedSearch } from "@/lib/notification-navigation";
import { PUSH_LOCK_SCREEN_BODY, PUSH_LOCK_SCREEN_TITLE } from "@/lib/notification-contract";
import { categoriesFromRows } from "@/lib/notification-preferences";
import { describePushCapability, detectPushPlatform, installGuidance } from "@/lib/push-platform";

describe("allowlistedDestination", () => {
  test("keeps request and message destinations", () => {
    expect(allowlistedDestination("/maintenance/42")).toBe("/maintenance/42");
    expect(allowlistedDestination("/messages?thread=wo:12")).toBe("/messages?thread=wo%3A12");
    expect(allowlistedDestination("/messages?thread=not-a-thread")).toBe("/messages");
    expect(allowlistedDestination("https://evil.example/messages")).toBeNull();
  });

  test("drops unknown query keys", () => {
    expect(allowlistedSearch("/messages", "?thread=wo:1&utm=x")).toBe("?thread=wo%3A1");
    expect(allowlistedSearch("/home", "?thread=wo:1")).toBe("");
  });
});

describe("push platform", () => {
  test("iPhone Safari tabs need Home Screen install", () => {
    expect(detectPushPlatform({ userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)" })).toBe("ios");
    expect(
      describePushCapability({
        platform: "ios",
        standalone: false,
        supported: true,
        permission: "default",
        subscriptionSaved: false,
      }),
    ).toBe("install_required");
    expect(
      describePushCapability({
        platform: "ios",
        standalone: true,
        supported: true,
        permission: "granted",
        subscriptionSaved: true,
      }),
    ).toBe("enabled");
    expect(installGuidance("ios").steps.some((step) => /Home Screen/i.test(step))).toBe(true);
  });

  test("Android does not require installation", () => {
    expect(detectPushPlatform({ userAgent: "Mozilla/5.0 (Linux; Android 14) Chrome/120" })).toBe("android");
    expect(
      describePushCapability({
        platform: "android",
        standalone: false,
        supported: true,
        permission: "default",
        subscriptionSaved: false,
      }),
    ).toBe("permission_prompt");
  });

  test("denied permission is never shown as enabled", () => {
    expect(
      describePushCapability({
        platform: "android",
        standalone: true,
        supported: true,
        permission: "denied",
        subscriptionSaved: false,
      }),
    ).toBe("permission_denied");
  });
});

describe("preference defaults", () => {
  test("missing server rows are off, never locally defaulted on", () => {
    const rows = categoriesFromRows([], "tenant");
    expect(rows.every((row) => !row.email && !row.push)).toBe(true);
    expect(rows.map((row) => row.category)).toEqual(["request_updates", "new_messages"]);
  });
});

describe("service worker lock-screen copy", () => {
  test("keeps generic title and body and never interpolates payload fields into them", () => {
    const source = readFileSync(resolve("public/sw.js"), "utf8");
    expect(source).toContain(PUSH_LOCK_SCREEN_TITLE);
    expect(source).toContain(PUSH_LOCK_SCREEN_BODY);
    expect(source).not.toMatch(/data\.(title|body|message|address|price)/);
    expect(source).toContain("showNotification(TITLE");
  });
});
