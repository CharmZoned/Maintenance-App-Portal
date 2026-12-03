import { useEffect, useState } from "react";
import type { AppRole } from "@/types.supabase";
import { ErrorRetry } from "@/components/patterns/error-retry";
import { SuccessNotice } from "@/components/patterns/success-notice";
import {
  loadNotificationPreferences,
  saveCategoryPreference,
  type CategoryPrefState,
} from "@/lib/notification-preferences";
import type { AccountPrefChannel, NotificationCategory } from "@/lib/notification-contract";
import { cn } from "@/lib/utils";

function ToggleRow({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2.5">
      <span className="text-sm text-foreground">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        disabled={disabled}
        onClick={() => onChange(!checked)}
        className={cn(
          "relative h-[26px] w-11 shrink-0 rounded-full transition-colors",
          checked ? "bg-brand" : "bg-border",
          disabled && "opacity-50",
        )}
      >
        <span
          className={cn(
            "absolute top-[3px] size-5 rounded-full bg-white shadow transition-transform",
            checked ? "left-[22px]" : "left-[3px]",
          )}
        />
      </button>
    </div>
  );
}

export function NotificationPreferencesCard({
  userId,
  role,
}: {
  userId: string;
  role: AppRole;
}) {
  const [loading, setLoading] = useState(true);
  const [categories, setCategories] = useState<CategoryPrefState[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [savingKey, setSavingKey] = useState<string | null>(null);

  async function reload() {
    setLoading(true);
    setError(null);
    const result = await loadNotificationPreferences(userId, role);
    if (result.status === "ready") {
      setCategories(result.categories);
      setUnavailable(null);
    } else if (result.status === "unavailable") {
      setCategories([]);
      setUnavailable(result.message);
    } else {
      setError(result.message);
    }
    setLoading(false);
  }

  useEffect(() => {
    void reload();
  }, [userId, role]);

  async function toggle(category: NotificationCategory, channel: AccountPrefChannel, enabled: boolean) {
    const key = `${category}:${channel}`;
    setSavingKey(key);
    setError(null);
    setSaved(false);
    const previous = categories;
    setCategories((rows) =>
      rows.map((row) => (row.category === category ? { ...row, [channel]: enabled } : row)),
    );
    try {
      await saveCategoryPreference({ userId, role, category, channel, enabled });
      setSaved(true);
    } catch (err) {
      setCategories(previous);
      setError((err as Error).message);
    } finally {
      setSavingKey(null);
    }
  }

  return (
    <section className="rounded-md border border-border bg-card p-4">
      <h2 className="lg-section">Notification preferences</h2>
      <p className="mb-2 text-xs text-muted-foreground">
        These settings save to your account and apply on every device. In-app notifications stay on.
        Email and device notifications stay off until you turn them on. Turning a channel on does not send old
        events.
      </p>
      {loading ? (
        <p className="text-sm text-muted-foreground">Loading preferences…</p>
      ) : unavailable ? (
        <p className="text-sm text-muted-foreground" role="status">
          {unavailable}
        </p>
      ) : error && categories.length === 0 ? (
        <ErrorRetry message={error} onRetry={() => void reload()} />
      ) : (
        <div className="divide-y divide-border">
          {categories.map((row) => (
            <div key={row.category} className="py-2">
              <p className="text-sm font-medium text-foreground">{row.title}</p>
              <p className="text-xs text-muted-foreground">{row.hint}</p>
              <ToggleRow
                label="Email"
                checked={row.email}
                disabled={savingKey === `${row.category}:email`}
                onChange={(next) => void toggle(row.category, "email", next)}
              />
              <ToggleRow
                label="Device Notifications"
                checked={row.push}
                disabled={savingKey === `${row.category}:push`}
                onChange={(next) => void toggle(row.category, "push", next)}
              />
            </div>
          ))}
        </div>
      )}
      {error && categories.length > 0 ? <p className="mt-2 text-sm text-destructive">{error}</p> : null}
      {saved ? <SuccessNotice message="Preferences saved." /> : null}
    </section>
  );
}
