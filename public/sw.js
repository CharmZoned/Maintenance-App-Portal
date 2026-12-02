/* Landlord Gopher Web Push service worker.
 * Keep destination allowlists in sync with src/client/lib/notification-navigation.ts.
 * Lock-screen title/body stay generic — never render payload names, addresses,
 * message excerpts, or prices.
 */
const TITLE = "Landlord Gopher";
const BODY = "You have a maintenance update.";
const THREAD = /^(wo:\d+|office:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const DIGITS = /^\d+$/;
const OFFICE = /^(me|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

function allowlistedDestination(candidate) {
  if (typeof candidate !== "string" || candidate.length === 0) return "/";
  if (/[\0\r\n\t\v\f]/.test(candidate)) return "/";
  let url;
  try {
    url = candidate.startsWith("/") ? new URL(candidate, self.location.origin) : new URL(candidate);
  } catch {
    return "/";
  }
  if (url.origin !== self.location.origin) return "/";
  const path = url.pathname;
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("//")) return "/";
  if (path === "/messages") {
    const thread = url.searchParams.get("thread");
    const request = url.searchParams.get("request");
    const regarding = url.searchParams.get("regarding");
    const office = url.searchParams.get("office");
    const kept = new URLSearchParams();
    if (thread && THREAD.test(thread)) kept.set("thread", thread);
    if (request && DIGITS.test(request)) kept.set("request", request);
    if (regarding && DIGITS.test(regarding)) kept.set("regarding", regarding);
    if (office && OFFICE.test(office)) kept.set("office", office);
    const qs = kept.toString();
    return qs ? `/messages?${qs}` : "/messages";
  }
  if (/^\/maintenance\/\d+$/.test(path)) return path;
  if (
    path === "/" ||
    path === "/home" ||
    path === "/dashboard" ||
    path === "/maintenance" ||
    path === "/account"
  ) {
    return path;
  }
  return "/";
}

function payloadOf(event) {
  if (!event.data) return {};
  try {
    return event.data.json();
  } catch {
    return {};
  }
}

function destAndEvent(data) {
  const nested =
    data && typeof data.data === "object" && data.data !== null ? data.data : {};
  const destCandidate = [data && data.dest, data && data.path, nested.dest, nested.path].find(
    (value) => typeof value === "string" && value.length > 0,
  );
  const eventIdCandidate = [data && data.eventId, nested.eventId].find(
    (value) => typeof value === "string",
  );
  return {
    dest: allowlistedDestination(destCandidate || "/"),
    eventId: typeof eventIdCandidate === "string" ? eventIdCandidate : "",
  };
}

self.addEventListener("install", (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener("activate", (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener("push", (event) => {
  event.waitUntil(
    (async () => {
      const data = payloadOf(event);
      const { dest, eventId } = destAndEvent(data);
      const tag = eventId ? `lg:${eventId}` : "lg:update";
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const visible = windows.some((client) => client.visibilityState === "visible" && client.focused);
      if (visible) {
        for (const client of windows) {
          client.postMessage({ type: "lg:push-refresh", eventId, dest });
        }
        return;
      }
      await self.registration.showNotification(TITLE, {
        body: BODY,
        tag,
        renotify: false,
        data: { dest, eventId },
        icon: "/icons/icon-192.png",
        badge: "/icons/icon-192.png",
      });
    })(),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const dest = allowlistedDestination(event.notification.data && event.notification.data.dest);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        if ("focus" in client) {
          await client.focus();
          if ("navigate" in client) {
            try {
              await client.navigate(dest);
              return;
            } catch {
              /* fall through to openWindow */
            }
          }
          client.postMessage({ type: "lg:open-dest", dest });
          return;
        }
      }
      await self.clients.openWindow(dest);
    })(),
  );
});

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil(
    (async () => {
      const previous = event.oldSubscription;
      let next = event.newSubscription;
      if (!next) {
        try {
          next = await self.registration.pushManager.subscribe(
            previous?.options ?? { userVisibleOnly: true },
          );
        } catch {
          next = null;
        }
      }
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      for (const client of windows) {
        client.postMessage({
          type: "lg:push-subscription-change",
          endpoint: next && next.endpoint ? next.endpoint : null,
        });
      }
    })(),
  );
});
