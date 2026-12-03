import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { describePushCapability, readBrowserPushState } from "@/lib/push-platform";
import {
  registerNotificationWorker,
  reconcilePushForUser,
  registerThisDevice,
  thisDeviceIsSubscribed,
  vapidKeyConfigured,
} from "@/lib/push-subscriptions";
import { allowlistedDestination } from "@/lib/notification-navigation";
import { announceInboxChanged } from "@/lib/inbox";

const DISMISS_KEY = "lg-push-prompt-dismissed";

/**
 * Session-level notification runtime: service worker, push reconcile, Realtime
 * is owned by NotificationsHost, and a dismissible enable prompt after sign-in.
 */
export function NotificationRuntime({
  userId,
  onNavigate,
}: {
  userId: string;
  onNavigate: (to: string) => void;
}) {
  const [prompt, setPrompt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await registerNotificationWorker();
      await reconcilePushForUser(userId);
      if (cancelled) return;
      const browser = readBrowserPushState();
      const subscribed = await thisDeviceIsSubscribed(userId);
      const capability = describePushCapability({
        platform: browser.platform,
        standalone: browser.standalone,
        supported: browser.supported,
        permission: browser.permission,
        subscriptionSaved: subscribed,
      });
      let dismissed = false;
      try {
        dismissed = localStorage.getItem(DISMISS_KEY) === "1";
      } catch {
        dismissed = false;
      }
      if (
        vapidKeyConfigured() &&
        !dismissed &&
        (capability === "permission_prompt" || capability === "install_required")
      ) {
        setPrompt(true);
      }
    })();

    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: string; dest?: string } | null;
      if (!data || typeof data !== "object") return;
      if (data.type === "lg:push-refresh") {
        announceInboxChanged();
        return;
      }
      if (data.type === "lg:open-dest") {
        const dest = allowlistedDestination(data.dest);
        if (dest) onNavigate(dest);
        announceInboxChanged();
      }
      if (data.type === "lg:push-subscription-change") {
        // force only refreshes an already-bound user; unbound/other-user drops.
        void reconcilePushForUser(userId, { force: true });
      }
    };
    const worker = typeof navigator !== "undefined" ? navigator.serviceWorker : undefined;
    worker?.addEventListener("message", onMessage);
    return () => {
      cancelled = true;
      worker?.removeEventListener("message", onMessage);
    };
  }, [onNavigate, userId]);

  if (!prompt) return null;

  function dismiss() {
    try {
      localStorage.setItem(DISMISS_KEY, "1");
    } catch {
      /* ignore */
    }
    setPrompt(false);
  }

  return (
    <div
      role="region"
      aria-label="Enable Device Notifications"
      className="pointer-events-auto fixed inset-x-4 bottom-4 z-[55] mx-auto flex max-w-[520px] flex-col gap-2 rounded-md border border-border bg-card px-4 py-3 text-sm shadow-float"
    >
      <p className="font-medium text-foreground">Enable Device Notifications?</p>
      <p className="text-xs text-muted-foreground">
        Get a lock-screen notification when the website is closed. Previews stay generic — no names or
        addresses. You can finish setup on Account any time.
      </p>
      {error ? <p className="text-xs text-destructive">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="brand"
          className="h-11 px-3.5"
          disabled={busy}
          onClick={() => {
            const browser = readBrowserPushState();
            if (describePushCapability({
              platform: browser.platform,
              standalone: browser.standalone,
              supported: browser.supported,
              permission: browser.permission,
              subscriptionSaved: false,
            }) === "install_required") {
              onNavigate("/account");
              dismiss();
              return;
            }
            if (!vapidKeyConfigured()) {
              onNavigate("/account");
              dismiss();
              return;
            }
            setBusy(true);
            setError(null);
            void registerThisDevice(userId)
              .then(() => dismiss())
              .catch((err) => setError((err as Error).message))
              .finally(() => setBusy(false));
          }}
        >
          {busy ? "Saving…" : "Enable"}
        </Button>
        <Button type="button" variant="ghost" className="h-11 px-3.5" onClick={() => onNavigate("/account")}>
          How to set up
        </Button>
        <Button type="button" variant="ghost" className="h-11 px-3.5" onClick={dismiss}>
          Not now
        </Button>
      </div>
    </div>
  );
}
