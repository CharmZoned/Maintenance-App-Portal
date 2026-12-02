import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
import { allowlistedDestination, allowlistedSearch } from "@/lib/notification-navigation";
import {
  eventTypesForCategory,
  isOptionalNotificationBackendPath,
  PUSH_LOCK_SCREEN_BODY,
  PUSH_LOCK_SCREEN_TITLE,
} from "@/lib/notification-contract";
import {
  markNotificationRelationMissing,
  notificationRelationUnavailable,
  resetNotificationBackendAvailability,
} from "@/lib/notification-backend";
import { categoriesFromRows } from "@/lib/notification-preferences";
import { describePushCapability, detectPushPlatform, installGuidance } from "@/lib/push-platform";
import { deviceIdForEndpoint, shouldUnsubscribeThisBrowser } from "@/lib/push-subscriptions";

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
        supported: false,
        permission: "unsupported",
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

describe("optional notification backend paths", () => {
  test("matches Agent A tables and RPCs only", () => {
    expect(isOptionalNotificationBackendPath("/rest/v1/NotificationActivity")).toBe(true);
    expect(isOptionalNotificationBackendPath("/rest/v1/NotificationPreferences")).toBe(true);
    expect(isOptionalNotificationBackendPath("/rest/v1/rpc/list_my_push_devices")).toBe(true);
    expect(isOptionalNotificationBackendPath("/rest/v1/rpc/list_push_devices")).toBe(true);
    expect(isOptionalNotificationBackendPath("/rest/v1/rpc/register_push_subscription")).toBe(true);
    expect(isOptionalNotificationBackendPath("/rest/v1/MaintenanceRequests")).toBe(false);
    expect(isOptionalNotificationBackendPath("/rest/v1/NotificationReads")).toBe(false);
    expect(isOptionalNotificationBackendPath("/rest/v1/rpc/record_payment")).toBe(false);
  });

  test("caches a missing-schema error so the next load does not 404 again", () => {
    resetNotificationBackendAvailability();
    expect(notificationRelationUnavailable("NotificationActivity")).toBe(false);
    expect(
      markNotificationRelationMissing("NotificationActivity", {
        code: "PGRST205",
        message: "Could not find the table 'public.NotificationActivity' in the schema cache",
      }),
    ).toBe(true);
    expect(notificationRelationUnavailable("NotificationActivity")).toBe(true);
    expect(markNotificationRelationMissing("NotificationActivity", { code: "42501", message: "permission denied" })).toBe(
      false,
    );
    resetNotificationBackendAvailability();
    expect(notificationRelationUnavailable("NotificationActivity")).toBe(false);
  });
});

describe("preference defaults", () => {
  test("landlord request updates do not share rows with new requests", () => {
    const updates = eventTypesForCategory("request_updates", "landlord");
    const created = eventTypesForCategory("new_requests", "landlord");
    expect(updates).not.toContain("request.urgent");
    expect(created).toEqual(["request.urgent"]);
    expect(updates.some((type) => created.includes(type))).toBe(false);
  });

  test("missing server rows are off, never locally defaulted on", () => {
    const rows = categoriesFromRows([], "tenant");
    expect(rows.every((row) => !row.email && !row.push)).toBe(true);
    expect(rows.map((row) => row.category)).toEqual(["request_updates", "new_messages"]);
  });
});

describe("account phone copy", () => {
  test("does not use ‘not configured’, which smoke treats as a missing-env notice", () => {
    const setup = readFileSync(resolve("src/client/components/account/phone-notifications-setup.tsx"), "utf8");
    const push = readFileSync(resolve("src/client/lib/push-subscriptions.ts"), "utf8");
    expect(setup).not.toMatch(/not configured/i);
    expect(push).not.toMatch(/not configured on this site/i);
  });
});

describe("push binding isolation", () => {
  test("force refresh registers only when lg-push-binding is this userId", () => {
    const push = readFileSync(resolve("src/client/lib/push-subscriptions.ts"), "utf8");
    const runtime = readFileSync(resolve("src/client/components/messages/notification-runtime.tsx"), "utf8");
    expect(push).toContain("if (!binding || binding.userId !== userId)");
    expect(push).toContain("dropBrowserSubscription");
    expect(push).not.toMatch(/if \(!binding && !opts\?\.force\)/);
    expect(runtime).toContain('data.type === "lg:push-subscription-change"');
    expect(runtime).toContain("reconcilePushForUser(userId, { force: true })");
  });

  test("register stores the returned uuid and Remove only unsubscribes on endpoint match", () => {
    const push = readFileSync(resolve("src/client/lib/push-subscriptions.ts"), "utf8");
    const setup = readFileSync(resolve("src/client/components/account/phone-notifications-setup.tsx"), "utf8");
    expect(push).toContain("registeredDeviceId(data)");
    expect(push).toContain("p_subscription_id");
    expect(push).toContain("shouldUnsubscribeThisBrowser");
    expect(push).not.toMatch(/newest device|created_at\.localeCompare/);
    expect(setup).toContain("removeDevice(device.id, device.endpoint)");
  });
});

describe("push device identity", () => {
  const devices = [
    {
      id: "other",
      device_label: "iPad",
      created_at: "2026-12-02T15:00:00Z",
      updated_at: null,
      revoked: false,
      endpoint: "https://push.example/other",
    },
    {
      id: "this",
      device_label: "This browser",
      created_at: "2026-12-02T16:00:00Z",
      updated_at: null,
      revoked: false,
      endpoint: "https://push.example/this",
    },
  ];

  test("binds deviceId only from a matching endpoint, never the newest row", () => {
    expect(deviceIdForEndpoint(devices, "https://push.example/this")).toBe("this");
    expect(deviceIdForEndpoint(devices.map((d) => ({ ...d, endpoint: null })), "https://push.example/this")).toBeNull();
    expect(deviceIdForEndpoint([], "https://push.example/this")).toBeNull();
  });

  test("unsubscribes this browser only when the removed row's endpoint is this one", () => {
    expect(
      shouldUnsubscribeThisBrowser({
        localEndpoint: "https://push.example/this",
        rowEndpoint: "https://push.example/other",
      }),
    ).toBe(false);
    expect(
      shouldUnsubscribeThisBrowser({
        localEndpoint: "https://push.example/this",
        rowEndpoint: "https://push.example/this",
      }),
    ).toBe(true);
    expect(
      shouldUnsubscribeThisBrowser({
        localEndpoint: "https://push.example/this",
        rowEndpoint: null,
      }),
    ).toBe(false);
  });
});

describe("service worker lock-screen copy", () => {
  test("keeps generic title and body and never interpolates payload fields into them", () => {
    const source = readFileSync(resolve("public/sw.js"), "utf8");
    expect(source).toContain(PUSH_LOCK_SCREEN_TITLE);
    expect(source).toContain(PUSH_LOCK_SCREEN_BODY);
    expect(source).not.toMatch(/data\.(title|body|message|address|price)/);
    expect(source).toContain("showNotification(TITLE");
    expect(source).toContain("pushManager.subscribe");
  });

  test("reads dest and eventId from top-level or nested data so taps are not stuck on /", () => {
    const source = readFileSync(resolve("public/sw.js"), "utf8");
    expect(source).toContain("function destAndEvent");
    expect(source).toContain("nested.dest");
    expect(source).toContain("nested.path");
    expect(source).toContain("nested.eventId");
  });
});
