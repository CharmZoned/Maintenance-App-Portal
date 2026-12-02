/**
 * Web Push subscription lifecycle for the signed-in account.
 *
 * Permission granted is not enough: success requires an active browser
 * subscription saved for this account. Never treat a local toggle as enabled.
 */
import {
  markNotificationRelationMissing,
  notificationBackend,
  notificationRelationUnavailable,
} from "./notification-backend";
import {
  isMissingBackend,
  PUSH_LOCK_SCREEN_BODY,
  PUSH_LOCK_SCREEN_TITLE,
  PUSH_RPC,
  type PushDeviceRow,
} from "./notification-contract";
import { allowlistedDestination } from "./notification-navigation";

export const SERVICE_WORKER_URL = "/sw.js";
export const SERVICE_WORKER_SCOPE = "/";
const BOUND_ACCOUNT_KEY = "lg-push-bound-user";
const REVOKE_QUEUE_KEY = "lg-push-revoke-queue";
const TEST_SENT_AT_KEY = "lg-push-test-sent-at";
const TEST_COOLDOWN_MS = 60_000;

export type PushSetupState =
  | { kind: "unsupported"; detail: string }
  | { kind: "install_required" }
  | { kind: "permission_not_requested" }
  | { kind: "denied" }
  | { kind: "saving" }
  | { kind: "enabled"; thisDevice: boolean }
  | { kind: "repair_needed"; detail: string }
  | { kind: "missing_backend"; detail: string };

function vapidPublicKey(): string {
  return (import.meta.env.VITE_VAPID_PUBLIC_KEY as string | undefined)?.trim() ?? "";
}

export function vapidKeyConfigured(): boolean {
  return vapidPublicKey().length > 0;
}

function urlBase64ToUint8Array(base64: string): Uint8Array {
  const padding = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + padding).replace(/-/g, "+").replace(/_/g, "/"));
  const output = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
  return output;
}

function boundAccount(): string | null {
  try {
    return sessionStorage.getItem(BOUND_ACCOUNT_KEY);
  } catch {
    return null;
  }
}

function setBoundAccount(userId: string | null): void {
  try {
    if (userId) sessionStorage.setItem(BOUND_ACCOUNT_KEY, userId);
    else sessionStorage.removeItem(BOUND_ACCOUNT_KEY);
  } catch {
    /* ignore quota */
  }
}

function readRevokeQueue(): string[] {
  try {
    const raw = localStorage.getItem(REVOKE_QUEUE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

function writeRevokeQueue(endpoints: string[]): void {
  try {
    if (endpoints.length === 0) localStorage.removeItem(REVOKE_QUEUE_KEY);
    else localStorage.setItem(REVOKE_QUEUE_KEY, JSON.stringify(endpoints));
  } catch {
    /* ignore */
  }
}

function enqueueRevoke(endpoint: string): void {
  const next = new Set(readRevokeQueue());
  next.add(endpoint);
  writeRevokeQueue([...next]);
}

async function pushRpc(name: string, args?: Record<string, unknown>) {
  if (notificationRelationUnavailable(name)) {
    return { data: null, error: { code: "PGRST202", message: "not available" } };
  }
  const result = await notificationBackend.rpc(name, args);
  markNotificationRelationMissing(name, result.error);
  return result;
}

async function revokeEndpoint(endpoint: string): Promise<void> {
  const { error } = await pushRpc(PUSH_RPC.revoke, { p_endpoint: endpoint });
  if (error) {
    if (isMissingBackend(error)) return;
    throw new Error(error.message || "Couldn’t remove this device.");
  }
}

export async function flushRevokeQueue(): Promise<void> {
  const queued = readRevokeQueue();
  if (queued.length === 0) return;
  const kept: string[] = [];
  for (const endpoint of queued) {
    try {
      await revokeEndpoint(endpoint);
    } catch {
      kept.push(endpoint);
    }
  }
  writeRevokeQueue(kept);
}

export async function registerNotificationWorker(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  return navigator.serviceWorker.register(SERVICE_WORKER_URL, { scope: SERVICE_WORKER_SCOPE });
}

async function currentRegistration(): Promise<ServiceWorkerRegistration | null> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) return null;
  const existing = await navigator.serviceWorker.getRegistration(SERVICE_WORKER_SCOPE);
  return existing ?? registerNotificationWorker();
}

async function currentSubscription(): Promise<PushSubscription | null> {
  const registration = await currentRegistration();
  if (!registration?.pushManager) return null;
  return registration.pushManager.getSubscription();
}

function subscriptionKeys(sub: PushSubscription): { endpoint: string; p256dh: string; auth: string } {
  const json = sub.toJSON();
  const endpoint = json.endpoint ?? sub.endpoint;
  const p256dh = json.keys?.p256dh;
  const auth = json.keys?.auth;
  if (!endpoint || !p256dh || !auth) throw new Error("This browser did not return a complete push subscription.");
  return { endpoint, p256dh, auth };
}

export async function listPushDevices(): Promise<PushDeviceRow[]> {
  const { data, error } = await pushRpc(PUSH_RPC.listDevices);
  if (error) {
    if (isMissingBackend(error)) return [];
    throw new Error(error.message || "Couldn’t load devices.");
  }
  if (!Array.isArray(data)) return [];
  return data.flatMap((raw) => {
    if (!raw || typeof raw !== "object") return [];
    const row = raw as Record<string, unknown>;
    if (typeof row.id !== "string") return [];
    return [
      {
        id: row.id,
        device_label: typeof row.device_label === "string" ? row.device_label : null,
        created_at: typeof row.created_at === "string" ? row.created_at : "",
        updated_at: typeof row.updated_at === "string" ? row.updated_at : null,
        revoked: row.revoked === true,
      } satisfies PushDeviceRow,
    ];
  });
}

export async function registerThisDevice(userId: string): Promise<void> {
  const key = vapidPublicKey();
  if (!key) throw new Error("This site is not yet set up to send phone alerts.");
  const registration = await currentRegistration();
  if (!registration?.pushManager) throw new Error("This browser cannot subscribe to phone notifications.");
  const permission = await Notification.requestPermission();
  if (permission !== "granted") throw new Error("Notifications were not allowed on this device.");
  const sub = await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlBase64ToUint8Array(key) as BufferSource,
  });
  const keys = subscriptionKeys(sub);
  const { error } = await pushRpc(PUSH_RPC.register, {
    p_endpoint: keys.endpoint,
    p_p256dh: keys.p256dh,
    p_auth: keys.auth,
    p_user_agent: typeof navigator === "undefined" ? null : navigator.userAgent.slice(0, 240),
    p_device_label: deviceLabel(),
    p_vapid_key_version: key.slice(0, 16),
  });
  if (error) {
    await sub.unsubscribe().catch(() => undefined);
    if (isMissingBackend(error)) {
      throw new Error("Phone notification storage is not available on this environment yet.");
    }
    throw new Error(error.message || "Couldn’t save this device.");
  }
  setBoundAccount(userId);
}

function deviceLabel(): string {
  if (typeof navigator === "undefined") return "This device";
  const ua = navigator.userAgent;
  if (/iPhone/i.test(ua)) return "iPhone";
  if (/iPad/i.test(ua)) return "iPad";
  if (/Android/i.test(ua)) return "Android";
  if (/Macintosh/i.test(ua)) return "Mac";
  if (/Windows/i.test(ua)) return "Windows";
  return "This browser";
}

export async function disableThisDevice(): Promise<void> {
  const sub = await currentSubscription();
  const endpoint = sub?.endpoint;
  if (endpoint) {
    try {
      await revokeEndpoint(endpoint);
    } catch (err) {
      enqueueRevoke(endpoint);
      throw err;
    }
  }
  if (sub) await sub.unsubscribe().catch(() => undefined);
  setBoundAccount(null);
}

export async function revokeDevice(id: string): Promise<void> {
  const { error } = await pushRpc(PUSH_RPC.revoke, { p_id: id });
  if (error) {
    if (isMissingBackend(error)) throw new Error("Phone notification storage is not available on this environment yet.");
    throw new Error(error.message || "Couldn’t remove that device.");
  }
}

export async function cleanupPushOnLogout(): Promise<void> {
  const sub = await currentSubscription();
  if (sub?.endpoint) {
    try {
      await revokeEndpoint(sub.endpoint);
    } catch {
      enqueueRevoke(sub.endpoint);
    }
    await sub.unsubscribe().catch(() => undefined);
  }
  setBoundAccount(null);
}

export async function reconcilePushForUser(userId: string): Promise<void> {
  await flushRevokeQueue();
  const previous = boundAccount();
  if (previous && previous !== userId) {
    await cleanupPushOnLogout();
    return;
  }
  const permission = typeof Notification === "undefined" ? "denied" : Notification.permission;
  if (permission !== "granted") {
    if (previous === userId) setBoundAccount(userId);
    return;
  }
  const sub = await currentSubscription();
  if (!sub) {
    if (previous === userId) setBoundAccount(null);
    return;
  }
  if (previous === userId) return;
  try {
    const keys = subscriptionKeys(sub);
    const { error } = await pushRpc(PUSH_RPC.register, {
      p_endpoint: keys.endpoint,
      p_p256dh: keys.p256dh,
      p_auth: keys.auth,
      p_user_agent: typeof navigator === "undefined" ? null : navigator.userAgent.slice(0, 240),
      p_device_label: deviceLabel(),
      p_vapid_key_version: vapidPublicKey().slice(0, 16) || null,
    });
    if (error) {
      if (!isMissingBackend(error)) throw new Error(error.message);
      return;
    }
    setBoundAccount(userId);
  } catch {
    /* keep local subscription; Account repair state will show */
  }
}

export function testNotificationCooldownRemaining(now = Date.now()): number {
  try {
    const raw = sessionStorage.getItem(TEST_SENT_AT_KEY);
    const sent = raw ? Number(raw) : 0;
    if (!Number.isFinite(sent)) return 0;
    return Math.max(0, TEST_COOLDOWN_MS - (now - sent));
  } catch {
    return 0;
  }
}

export async function sendTestNotification(): Promise<void> {
  const wait = testNotificationCooldownRemaining();
  if (wait > 0) {
    throw new Error(`Wait ${Math.ceil(wait / 1000)} seconds before sending another test.`);
  }
  const { error } = await pushRpc(PUSH_RPC.sendTest);
  try {
    sessionStorage.setItem(TEST_SENT_AT_KEY, String(Date.now()));
  } catch {
    /* ignore */
  }
  if (error) {
    if (isMissingBackend(error)) {
      const registration = await currentRegistration();
      await registration?.showNotification(PUSH_LOCK_SCREEN_TITLE, {
        body: PUSH_LOCK_SCREEN_BODY,
        tag: "lg:test",
        data: { dest: "/", eventId: "test" },
      });
      return;
    }
    throw new Error(error.message || "Couldn’t send a test notification.");
  }
}

export async function thisDeviceIsSubscribed(): Promise<boolean> {
  const sub = await currentSubscription();
  return Boolean(sub?.endpoint);
}

export function openNotificationDestination(raw: string | null | undefined): string {
  return allowlistedDestination(raw) ?? "/";
}
