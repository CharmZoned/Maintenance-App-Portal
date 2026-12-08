import { useCallback, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { ErrorRetry } from "@/components/patterns/error-retry";
import {
  describePushCapability,
  installGuidance,
  readBrowserPushState,
  type PushCapability,
} from "@/lib/push-platform";
import {
  disableThisDevice,
  listPushDevices,
  registerNotificationWorker,
  registerThisDevice,
  revokeDevice,
  sendTestNotification,
  testNotificationCooldownRemaining,
  thisDeviceIsSubscribed,
  vapidKeyConfigured,
} from "@/lib/push-subscriptions";
import type { PushDeviceRow } from "@/lib/notification-contract";
import { cn } from "@/lib/utils";

function capabilityCopy(kind: PushCapability): { title: string; body: string } {
  switch (kind) {
    case "unsupported":
      return {
        title: "Device notifications are not available here",
        body: "This browser cannot receive lock-screen notifications. In-app notifications and email (if you enable them) still work.",
      };
    case "install_required":
      return {
        title: "Add Landlord Gopher to your Home Screen first",
        body: "On iPhone and iPad, open Landlord Gopher from the Home Screen icon, then enable device notifications. A regular Safari tab cannot receive them.",
      };
    case "permission_denied":
      return {
        title: "Notifications are blocked on this device",
        body: "Allow Landlord Gopher in your device’s notification settings, then return here. In-app notifications still work.",
      };
    case "enabled":
      return {
        title: "Device notifications are on for this device",
        body: "Lock-screen banners stay generic — they never include names, addresses, or message text.",
      };
    case "ready":
      return {
        title: "Repair this device",
        body: "Permission is on, but this device is not saved to your account yet. Enable it again to receive notifications.",
      };
    default:
      return {
        title: "Enable Device Notifications",
        body: "Notifications appear when the website is in the background or closed, if your device allows them. We never show request details on the lock screen.",
      };
  }
}

export function PhoneNotificationsSetup({ userId }: { userId: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [devices, setDevices] = useState<PushDeviceRow[] | null>(null);
  const [capability, setCapability] = useState<PushCapability>("permission_prompt");
  const [platform, setPlatform] = useState(readBrowserPushState().platform);

  const refresh = useCallback(async () => {
    const browser = readBrowserPushState();
    setPlatform(browser.platform);
    const subscribed = await thisDeviceIsSubscribed(userId);
    setCapability(
      describePushCapability({
        platform: browser.platform,
        standalone: browser.standalone,
        supported: browser.supported,
        permission: browser.permission,
        subscriptionSaved: subscribed,
      }),
    );
    try {
      setDevices(await listPushDevices());
    } catch (err) {
      setDevices([]);
      setError((err as Error).message);
    }
  }, [userId]);

  useEffect(() => {
    void registerNotificationWorker();
    void refresh();
    const onFocus = () => void refresh();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [refresh, userId]);

  async function enable() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await registerThisDevice(userId);
      setNotice("This device will receive notifications for events you have enabled.");
      await refresh();
    } catch (err) {
      setError((err as Error).message);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await disableThisDevice();
      setNotice("This device will no longer receive notifications.");
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeDevice(id: string) {
    setBusy(true);
    setError(null);
    try {
      await revokeDevice(id);
      await refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const wait = testNotificationCooldownRemaining();
      if (wait > 0) {
        setError(`Wait ${Math.ceil(wait / 1000)} seconds before sending another test.`);
        return;
      }
      await sendTestNotification();
      setNotice("Test sent. If nothing appears, check Focus / Do Not Disturb and notification settings.");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const copy = capabilityCopy(capability);
  const guidance = installGuidance(platform);
  const configured = vapidKeyConfigured();
  const canEnable =
    (capability === "permission_prompt" || capability === "ready") && configured && !busy;
  const canDisable = capability === "enabled" && !busy;
  const canTest = capability === "enabled" && !busy;

  return (
    <section className="rounded-md border border-border bg-card p-4">
      <h2 className="lg-section">Device Notifications</h2>
      <p className="mt-1 text-xs text-muted-foreground">{copy.body}</p>
      {!configured ? (
        <p className="mt-3 text-sm text-muted-foreground" role="status">
          This site is not yet set up to send device notifications. In-app notifications still work.
        </p>
      ) : null}

      {capability === "install_required" || platform === "android" ? (
        <div className="mt-3 rounded-md border border-border bg-muted/40 p-3">
          <p className="text-sm font-medium text-foreground">{guidance.title}</p>
          <ol className="mt-2 list-decimal space-y-1 pl-5 text-sm text-muted-foreground">
            {guidance.steps.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
        </div>
      ) : null}

      <p className="mt-3 text-sm font-medium text-foreground">{copy.title}</p>

      <div className="mt-3 flex flex-wrap gap-2">
        {canEnable ? (
          <Button type="button" variant="brand" className="h-11 px-3.5" disabled={busy} onClick={() => void enable()}>
            {busy ? "Saving…" : "Enable Device Notifications"}
          </Button>
        ) : null}
        {canDisable ? (
          <Button type="button" variant="secondary" className="h-11 px-3.5" disabled={busy} onClick={() => void disable()}>
            Disable on This Device
          </Button>
        ) : null}
        {canTest ? (
          <Button type="button" variant="ghost" className="h-11 px-3.5" disabled={busy} onClick={() => void sendTest()}>
            Send Test Notification
          </Button>
        ) : null}
      </div>

      {error ? (
        <div className="mt-3">
          <ErrorRetry message={error} onRetry={() => void refresh()} />
        </div>
      ) : null}
      {notice ? (
        <p className="mt-3 text-sm text-foreground" role="status">
          {notice}
        </p>
      ) : null}

      {devices && devices.length > 0 ? (
        <ul className="mt-4 divide-y divide-border">
          {devices
            .filter((device) => !device.revoked)
            .map((device) => (
              <li key={device.id} className="flex items-center justify-between gap-3 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-sm text-foreground">{device.device_label || "Device"}</p>
                  <p className="text-xs text-muted-foreground">Saved to your account</p>
                </div>
                <button
                  type="button"
                  className={cn("shrink-0 text-sm font-medium text-destructive hover:underline")}
                  disabled={busy}
                  onClick={() => void removeDevice(device.id)}
                >
                  Remove Device
                </button>
              </li>
            ))}
        </ul>
      ) : null}
    </section>
  );
}
