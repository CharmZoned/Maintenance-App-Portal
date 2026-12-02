/**
 * This browser's push device id must be the uuid register_push_subscription
 * returns, and removing a device may turn this browser off only when that
 * stored id is the removed row. Regression for PR 141 review r4771945797.
 */
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { notificationBackend, resetNotificationBackendAvailability } from "@/lib/notification-backend";
import { reconcilePushForUser, registerThisDevice, revokeDevice } from "@/lib/push-subscriptions";

const USER = "user-1";
const THIS_ENDPOINT = "https://push.example/this-browser";
const THIS_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "22222222-2222-4222-8222-222222222222";
const BINDING_KEY = "lg-push-binding";

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear: () => map.clear(),
    getItem: (k) => map.get(k) ?? null,
    key: (i) => [...map.keys()][i] ?? null,
    removeItem: (k) => void map.delete(k),
    setItem: (k, v) => void map.set(k, String(v)),
  };
}

let subscribed: boolean;
let unsubscribe: ReturnType<typeof vi.fn>;
let registerResult: unknown;
let rpcCalls: { name: string; args: unknown }[];

function fakeSubscription(): PushSubscription {
  return {
    endpoint: THIS_ENDPOINT,
    toJSON: () => ({ endpoint: THIS_ENDPOINT, keys: { p256dh: "p256dh-key", auth: "auth-key" } }),
    unsubscribe,
  } as unknown as PushSubscription;
}

/**
 * The server lists a newer device belonging to the same account, without
 * endpoints (metadata only). Any "newest row" or list-derived guess picks it.
 */
const listedDevices = [
  { id: THIS_ID, device_label: "Android", created_at: "2026-12-01T10:00:00Z", revoked: false },
  { id: OTHER_ID, device_label: "iPad", created_at: "2026-12-02T10:00:00Z", revoked: false },
];

beforeEach(() => {
  resetNotificationBackendAvailability();
  subscribed = true;
  registerResult = THIS_ID;
  rpcCalls = [];
  unsubscribe = vi.fn(async () => {
    subscribed = false;
    return true;
  });
  const pushManager = {
    getSubscription: vi.fn(async () => (subscribed ? fakeSubscription() : null)),
    subscribe: vi.fn(async () => {
      subscribed = true;
      return fakeSubscription();
    }),
  };
  const registration = { pushManager };
  vi.stubGlobal("localStorage", memoryStorage());
  vi.stubGlobal("sessionStorage", memoryStorage());
  vi.stubGlobal("navigator", {
    userAgent: "Mozilla/5.0 (Linux; Android 14)",
    serviceWorker: {
      getRegistration: vi.fn(async () => registration),
      register: vi.fn(async () => registration),
    },
  });
  vi.stubGlobal("Notification", { permission: "granted", requestPermission: vi.fn(async () => "granted") });
  vi.stubEnv("VITE_VAPID_PUBLIC_KEY", "BAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA");
  vi.spyOn(notificationBackend, "rpc").mockImplementation(((name: string, args?: unknown) => {
    rpcCalls.push({ name, args });
    if (name === "register_push_subscription") return Promise.resolve({ data: registerResult, error: null });
    if (name === "list_my_push_devices") return Promise.resolve({ data: listedDevices, error: null });
    return Promise.resolve({ data: null, error: null });
  }) as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function storedDeviceId(): string | null | undefined {
  const raw = localStorage.getItem(BINDING_KEY);
  return raw ? (JSON.parse(raw) as { deviceId: string | null }).deviceId : undefined;
}

describe("push device binding", () => {
  test("stores the uuid register_push_subscription returned, not a listed row", async () => {
    await registerThisDevice(USER);
    expect(storedDeviceId()).toBe(THIS_ID);
  });

  test("reconcile also stores the RPC-returned uuid", async () => {
    await reconcilePushForUser(USER, { force: true });
    expect(storedDeviceId()).toBe(THIS_ID);
  });

  test("removing another device keeps this browser subscribed", async () => {
    await registerThisDevice(USER);
    await revokeDevice(OTHER_ID);
    expect(rpcCalls).toContainEqual({ name: "revoke_push_subscription", args: { p_id: OTHER_ID } });
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(storedDeviceId()).toBe(THIS_ID);
  });

  test("removing this device unsubscribes this browser and clears its binding", async () => {
    await registerThisDevice(USER);
    await revokeDevice(THIS_ID);
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(storedDeviceId()).toBeUndefined();
  });

  test("with no stored id, removing a device never assumes it is this browser", async () => {
    registerResult = null;
    await registerThisDevice(USER);
    expect(storedDeviceId()).toBeNull();
    await revokeDevice(OTHER_ID);
    await revokeDevice(THIS_ID);
    expect(unsubscribe).not.toHaveBeenCalled();
    expect(localStorage.getItem(BINDING_KEY)).not.toBeNull();
  });
});
