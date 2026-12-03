/**
 * Frontend fixture contract for notification preferences, push devices, and
 * lock-screen copy. Agent A owns the tables/RPCs; this lane talks to them by
 * these names and degrades when they are not deployed yet.
 *
 * Event types and recipient rules come from GitHub PR #136.
 */

export const NOTIFICATION_EVENT_TYPES = [
  "request.created",
  "request.assigned",
  "visit.scheduled",
  "visit.rescheduled",
  "work.started",
  "work.completed",
  "request.released",
  "request.reopened",
  "request.urgent",
  "office.message",
  "request.message",
  "chat.office_message",
  "chat.request_comment",
] as const;

export type NotificationEventType = (typeof NOTIFICATION_EVENT_TYPES)[number];

export const NOTIFICATION_CHANNELS = ["in_app", "email", "push"] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_CATEGORIES = ["request_updates", "new_messages", "new_requests"] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

/** In-app stays on; Account only toggles email and push. */
export const ACCOUNT_PREF_CHANNELS = ["email", "push"] as const;
export type AccountPrefChannel = (typeof ACCOUNT_PREF_CHANNELS)[number];

/** Lock-screen / Web Push copy. Never include names, addresses, messages, or prices. */
export const PUSH_LOCK_SCREEN_TITLE = "Landlord Gopher";
export const PUSH_LOCK_SCREEN_BODY = "You have a new notification.";

export const PREFERENCE_TABLE = "NotificationPreferences";
export const ACTIVITY_TABLE = "NotificationActivity";

export const PUSH_RPC = {
  register: "register_push_subscription",
  revoke: "revoke_push_subscription",
  revokeByEndpoint: "revoke_push_subscription_by_endpoint",
  listDevices: "list_push_devices",
  sendTest: "request_test_notification",
} as const;

export function isNotificationEventType(value: string): value is NotificationEventType {
  return (NOTIFICATION_EVENT_TYPES as readonly string[]).includes(value);
}

export function isNotificationChannel(value: string): value is NotificationChannel {
  return (NOTIFICATION_CHANNELS as readonly string[]).includes(value);
}

/**
 * Account category → event types. Office intake uses `request.created`;
 * owners use `request.urgent` for High/Urgent creation (never intake).
 */
export function eventTypesForCategory(
  category: NotificationCategory,
  role: "admin" | "landlord" | "tenant" | "maintenance",
): readonly NotificationEventType[] {
  switch (category) {
    case "request_updates":
      return [
        "request.assigned",
        "visit.scheduled",
        "visit.rescheduled",
        "work.started",
        "work.completed",
        "request.released",
        "request.reopened",
      ];
    case "new_messages":
      return ["office.message", "request.message", "chat.office_message", "chat.request_comment"];
    case "new_requests":
      if (role === "admin") return ["request.created"];
      if (role === "landlord") return ["request.urgent"];
      return [];
  }
}

export function categoriesForRole(
  role: "admin" | "landlord" | "tenant" | "maintenance",
): readonly NotificationCategory[] {
  if (role === "tenant" || role === "maintenance") return ["request_updates", "new_messages"];
  return ["request_updates", "new_messages", "new_requests"];
}

export const CATEGORY_COPY: Record<NotificationCategory, { title: string; hint: string }> = {
  request_updates: {
    title: "Request Updates",
    hint: "Visits, work started or completed, and other changes to maintenance requests you can already see.",
  },
  new_messages: {
    title: "New Messages",
    hint: "Replies in conversations you can open in Messages.",
  },
  new_requests: {
    title: "New Maintenance Requests",
    hint: "New maintenance requests for the Landlord Gopher Team, or a new High Priority or Emergency request on a property you own.",
  },
};

/**
 * Role-specific wording for a category. Owners' "new requests" switch maps to
 * `request.urgent` (High or Emergency requests on properties they own); stored
 * `Urgent` priority is shown as **Emergency**. The bell keeps showing those
 * items whatever these switches say: they only govern email and phone.
 */
export function categoryCopy(
  category: NotificationCategory,
  role: "admin" | "landlord" | "tenant" | "maintenance",
): { title: string; hint: string } {
  if (category === "new_requests") {
    if (role === "landlord") {
      return {
        title: "High-Priority and Emergency Requests",
        hint: "A new High Priority or Emergency request on any property you own. These always show in Notifications.",
      };
    }
    if (role === "admin") {
      return { title: "New Maintenance Requests", hint: "New maintenance requests submitted to the Landlord Gopher Team." };
    }
  }
  if (category === "request_updates") {
    if (role === "tenant") {
      return { title: "Request and Visit Updates", hint: "Visits scheduled or moved, work started or completed on your maintenance requests." };
    }
    if (role === "maintenance") {
      return {
        title: "Assignments and Visits",
        hint: "Jobs assigned to you, visits scheduled or moved, and other changes to your jobs.",
      };
    }
  }
  return CATEGORY_COPY[category];
}

export type NotificationPreferenceRow = {
  user_id: string;
  event_type: NotificationEventType;
  channel: NotificationChannel;
  enabled: boolean;
  updated_at?: string;
};

export type NotificationActivityRow = {
  event_id: string;
  event_type: NotificationEventType;
  occurred_at: string;
  request_id: number | null;
  conversation_key: string | null;
  headline: string | null;
};

export type PushDeviceRow = {
  id: string;
  device_label: string | null;
  created_at: string;
  updated_at: string | null;
  revoked: boolean;
  endpoint: string | null;
};

/** Postgres / PostgREST when a table or RPC from this contract is not deployed yet. */
export function isMissingBackend(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const code = error.code ?? "";
  const message = error.message ?? "";
  return (
    code === "42P01" ||
    code === "42883" ||
    code === "PGRST202" ||
    code === "PGRST205" ||
    /does not exist|schema cache|could not find the (function|table)/i.test(message)
  );
}

const OPTIONAL_REST_TABLES = [ACTIVITY_TABLE, PREFERENCE_TABLE] as const;
const OPTIONAL_REST_RPCS = [
  ...Object.values(PUSH_RPC),
  "list_my_push_devices",
  "send_test_push_notification",
  "list_notification_preferences",
  "set_notification_preference_category",
] as const;

/**
 * REST paths this lane may 404 while Agent A's schema is not on the environment.
 * Smoke tests ignore those 404s; any other table or status still fails.
 */
export function isOptionalNotificationBackendPath(pathname: string): boolean {
  const path = pathname.replace(/\/+$/, "");
  for (const table of OPTIONAL_REST_TABLES) {
    if (path === `/rest/v1/${table}`) return true;
  }
  for (const rpc of OPTIONAL_REST_RPCS) {
    if (path === `/rest/v1/rpc/${rpc}`) return true;
  }
  return false;
}
