import type { AppRole } from "@/types.supabase";
import {
  markNotificationRelationMissing,
  notificationBackend,
  notificationRelationUnavailable,
} from "./notification-backend";
import {
  ACCOUNT_PREF_CHANNELS,
  CATEGORY_COPY,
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

function asRows(data: unknown): NotificationPreferenceRow[] {
  if (!Array.isArray(data)) return [];
  const rows: NotificationPreferenceRow[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    if (typeof row.user_id !== "string") continue;
    if (typeof row.event_type !== "string" || !isNotificationEventType(row.event_type)) continue;
    if (typeof row.channel !== "string" || !isNotificationChannel(row.channel)) continue;
    if (typeof row.enabled !== "boolean") continue;
    rows.push({
      user_id: row.user_id,
      event_type: row.event_type,
      channel: row.channel,
      enabled: row.enabled,
      updated_at: typeof row.updated_at === "string" ? row.updated_at : undefined,
    });
  }
  return rows;
}

function categoryEnabled(
  rows: readonly NotificationPreferenceRow[],
  category: NotificationCategory,
  channel: AccountPrefChannel,
  role: AppRole,
): boolean {
  const types = eventTypesForCategory(category, role);
  if (types.length === 0) return false;
  return types.every((eventType) =>
    rows.some((row) => row.event_type === eventType && row.channel === channel && row.enabled),
  );
}

export function categoriesFromRows(
  rows: readonly NotificationPreferenceRow[],
  role: AppRole,
): CategoryPrefState[] {
  return categoriesForRole(role).map((category) => ({
    category,
    title: CATEGORY_COPY[category].title,
    hint: CATEGORY_COPY[category].hint,
    email: categoryEnabled(rows, category, "email", role),
    push: categoryEnabled(rows, category, "push", role),
  }));
}

const UNAVAILABLE_PREFS =
  "Notification preferences are not available on this environment yet. In-app alerts still work.";

export async function loadNotificationPreferences(
  userId: string,
  role: AppRole,
): Promise<PreferenceLoad> {
  if (notificationRelationUnavailable(PREFERENCE_TABLE)) {
    return { status: "unavailable", message: UNAVAILABLE_PREFS };
  }
  const { data, error } = await notificationBackend
    .from(PREFERENCE_TABLE)
    .select("user_id, event_type, channel, enabled, updated_at");
  if (error) {
    if (markNotificationRelationMissing(PREFERENCE_TABLE, error) || isMissingBackend(error)) {
      return {
        status: "unavailable",
        message: UNAVAILABLE_PREFS,
      };
    }
    return { status: "error", message: error.message || "Couldn’t load notification preferences." };
  }
  const rows = asRows(data).filter((row) => row.user_id === userId);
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
  const rows = types.map((event_type) => ({
    user_id: input.userId,
    event_type,
    channel: input.channel,
    enabled: input.enabled,
  }));
  if (notificationRelationUnavailable(PREFERENCE_TABLE)) {
    throw new Error("Notification preferences are not available on this environment yet.");
  }
  const { error } = await notificationBackend.from(PREFERENCE_TABLE).upsert(rows, {
    onConflict: "user_id,event_type,channel",
  });
  if (error) {
    if (markNotificationRelationMissing(PREFERENCE_TABLE, error) || isMissingBackend(error)) {
      throw new Error("Notification preferences are not available on this environment yet.");
    }
    throw new Error(error.message || "Couldn’t save notification preferences.");
  }
}
