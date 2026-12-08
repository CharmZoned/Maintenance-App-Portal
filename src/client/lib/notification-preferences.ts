import type { AppRole } from "@/types.supabase";
import {
  markNotificationRelationMissing,
  notificationBackend,
  notificationRelationUnavailable,
} from "./notification-backend";
import {
  ACCOUNT_PREF_CHANNELS,
  categoryCopy,
  categoriesForRole,
  eventTypesForCategory,
  isMissingBackend,
  isNotificationChannel,
  isNotificationEventType,
  PREFERENCE_TABLE,
  type AccountPrefChannel,
  type NotificationCategory,
  type NotificationPreferenceRow,
} from "./notification-contract";

export type CategoryPrefState = {
  category: NotificationCategory;
  title: string;
  hint: string;
  email: boolean;
  push: boolean;
};

export type PreferenceLoad =
  | { status: "ready"; rows: NotificationPreferenceRow[]; categories: CategoryPrefState[] }
  | { status: "unavailable"; message: string }
  | { status: "error"; message: string };

function asRows(data: unknown, userId: string): NotificationPreferenceRow[] {
  if (!Array.isArray(data)) return [];
  const rows: NotificationPreferenceRow[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    if (typeof row.event_type !== "string" || !isNotificationEventType(row.event_type)) continue;
    if (typeof row.channel !== "string" || !isNotificationChannel(row.channel)) continue;
    if (typeof row.enabled !== "boolean") continue;
    rows.push({
      user_id: typeof row.user_id === "string" ? row.user_id : userId,
      event_type: row.event_type,
      channel: row.channel,
      enabled: row.enabled,
      updated_at: typeof row.updated_at === "string" ? row.updated_at : undefined,
    });
  }
  return rows;
}

function channelEnabled(
  rows: readonly NotificationPreferenceRow[],
  eventTypes: readonly string[],
  channel: AccountPrefChannel,
): boolean {
  return rows.some((row) => eventTypes.includes(row.event_type) && row.channel === channel && row.enabled);
}

function categoryEnabled(
  rows: readonly NotificationPreferenceRow[],
  category: NotificationCategory,
  channel: AccountPrefChannel,
  role: AppRole,
): boolean {
  if (category === "new_messages") {
    const officeOn = channelEnabled(rows, ["office.message", "chat.office_message"], channel);
    const requestOn = channelEnabled(rows, ["request.message", "chat.request_comment"], channel);
    return officeOn && requestOn;
  }
  const types = eventTypesForCategory(category, role);
  if (types.length === 0) return false;
  return types.every((eventType) => channelEnabled(rows, [eventType], channel));
}

export function categoriesFromRows(
  rows: readonly NotificationPreferenceRow[],
  role: AppRole,
): CategoryPrefState[] {
  return categoriesForRole(role).map((category) => ({
    category,
    title: categoryCopy(category, role).title,
    hint: categoryCopy(category, role).hint,
    email: categoryEnabled(rows, category, "email", role),
    push: categoryEnabled(rows, category, "push", role),
  }));
}

const UNAVAILABLE_PREFS =
  "Notification preferences are not available on this environment yet. In-app notifications still work.";

export async function loadNotificationPreferences(
  userId: string,
  role: AppRole,
): Promise<PreferenceLoad> {
  if (notificationRelationUnavailable(PREFERENCE_TABLE)) {
    return { status: "unavailable", message: UNAVAILABLE_PREFS };
  }
  const { data, error } = await notificationBackend.rpc("list_notification_preferences");
  if (error) {
    if (markNotificationRelationMissing(PREFERENCE_TABLE, error) || isMissingBackend(error)) {
      return { status: "unavailable", message: UNAVAILABLE_PREFS };
    }
    return { status: "error", message: error.message || "Couldn’t load notification preferences." };
  }
  const rows = asRows(data, userId).filter((row) => row.user_id === userId);
  return { status: "ready", rows, categories: categoriesFromRows(rows, role) };
}

export async function saveCategoryPreference(input: {
  userId: string;
  role: AppRole;
  category: NotificationCategory;
  channel: AccountPrefChannel;
  enabled: boolean;
}): Promise<void> {
  if (!(ACCOUNT_PREF_CHANNELS as readonly string[]).includes(input.channel)) {
    throw new Error("Unknown notification channel.");
  }
  const types = eventTypesForCategory(input.category, input.role);
  if (types.length === 0) return;
  if (notificationRelationUnavailable(PREFERENCE_TABLE)) {
    throw new Error("Notification preferences are not available on this environment yet.");
  }
  const { error } = await notificationBackend.rpc("set_notification_preference_category", {
    p_category: input.category,
    p_channel: input.channel,
    p_enabled: input.enabled,
  });
  if (error) {
    if (markNotificationRelationMissing(PREFERENCE_TABLE, error) || isMissingBackend(error)) {
      throw new Error("Notification preferences are not available on this environment yet.");
    }
    throw new Error(error.message || "Couldn’t save notification preferences.");
  }
}
