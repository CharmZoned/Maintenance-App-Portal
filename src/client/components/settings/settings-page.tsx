import { useEffect, useState } from "react";
import { useApp } from "@/context";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ErrorRetry } from "@/components/patterns/error-retry";
import { SuccessNotice } from "@/components/patterns/success-notice";
import { PageShell } from "@/components/page-shell";
import { refreshSupportContact } from "@/hooks/use-support-contact";
import { getOfficeContact, updateOfficeContact } from "@/lib/data";

/**
 * Office settings (admin only; docs/settings-implementation-plan.md › Admin).
 * Portfolio-wide configuration: rent defaults for new leases, the office
 * contact every support surface shows, and links to People for vendors, the
 * team and approvals. Personal settings live in Account settings.
 */
export function SettingsPage({ navigate }: { navigate?: (href: string) => void }) {
  return (
    <PageShell title="Office Settings" meta="Rent defaults, office contact and people">
      <div className="grid gap-4 lg:grid-cols-2">
        <RentDefaultsCard />
        <OfficeContactCard />
      </div>
      <PeopleLinksCard navigate={navigate} />
    </PageShell>
  );
}

// ── Rent defaults ──────────────────────────────────────────────────

/** Inline validation for the due day; null when valid. */
export function validateDueDay(raw: string): string | null {
  const value = raw.trim();
  if (!/^\d+$/.test(value)) return "Enter a whole number from 1 to 31.";
  const n = Number(value);
  return n >= 1 && n <= 31 ? null : "Enter a whole number from 1 to 31.";
}

/** Inline validation for the late fee; null when valid. */
export function validateLateFee(raw: string): string | null {
  const value = raw.trim();
  if (!/^\d+(\.\d{1,2})?$/.test(value)) return "Enter an amount of 0 or more, with up to two decimals.";
  return null;
}

function RentDefaultsCard() {
  const app = useApp();
  const [dueDay, setDueDay] = useState(String(app.settings.default_rent_due_day));
  const [lateFee, setLateFee] = useState(app.settings.late_fee_amount.toFixed(2));
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    setDueDay(String(app.settings.default_rent_due_day));
    setLateFee(app.settings.late_fee_amount.toFixed(2));
  }, [app.settings]);

  const dueDayError = validateDueDay(dueDay);
  const lateFeeError = validateLateFee(lateFee);

  async function save(e?: React.FormEvent) {
    e?.preventDefault();
    setTouched(true);
    setError(null);
    setSaved(false);
    if (dueDayError || lateFeeError) return;
    setSaving(true);
    try {
      await app.updateRentDefaults({
        defaultRentDueDay: Number(dueDay.trim()),
        lateFeeAmount: Number(lateFee.trim()),
      });
      setSaved(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card className="p-6">
      <form onSubmit={save} noValidate>
        <h2 className="mb-1 text-sm font-semibold">Rent defaults</h2>
        <p className="mb-4 text-xs text-muted-foreground">
          Copied into each new lease, where they can be changed. Existing leases keep their own values.
        </p>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <Label htmlFor="s-day">Rent due day</Label>
            <Input
              id="s-day"
              type="number"
              inputMode="numeric"
              min={1}
              max={31}
              step={1}
              value={dueDay}
              onChange={(e) => setDueDay(e.target.value)}
              onBlur={() => setTouched(true)}
              aria-invalid={touched && dueDayError ? true : undefined}
              aria-describedby={touched && dueDayError ? "s-day-error" : undefined}
            />
            {touched && dueDayError ? (
              <p id="s-day-error" className="mt-1 text-xs text-destructive">
                {dueDayError}
              </p>
            ) : null}
          </div>
          <div>
            <Label htmlFor="s-late">Late fee</Label>
            <Input
              id="s-late"
              type="number"
              inputMode="decimal"
              min={0}
              step={0.01}
              value={lateFee}
              onChange={(e) => setLateFee(e.target.value)}
              onBlur={() => setTouched(true)}
              aria-invalid={touched && lateFeeError ? true : undefined}
              aria-describedby={touched && lateFeeError ? "s-late-error" : undefined}
            />
            {touched && lateFeeError ? (
              <p id="s-late-error" className="mt-1 text-xs text-destructive">
                {lateFeeError}
              </p>
            ) : null}
          </div>
        </div>
        <div className="mt-3 flex flex-col gap-0.5" data-testid="settings-currency">
          <p className="text-xs text-muted-foreground">Currency</p>
          <p className="text-sm font-medium">{app.settings.currency}</p>
          <p className="text-xs text-muted-foreground">Used to show balances. It can't be changed here.</p>
        </div>
        {error ? (
          <div role="alert" className="mt-3 flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span>Rent defaults didn't save: {error}</span>
            <Button type="button" variant="secondary" size="sm" onClick={() => void save()} disabled={saving}>
              Try again
            </Button>
          </div>
        ) : null}
        {saved ? <SuccessNotice className="mt-3" message="Rent defaults saved." /> : null}
        <div className="mt-4">
          <Button type="submit" disabled={saving}>
            {saving ? "Saving…" : "Save rent defaults"}
          </Button>
        </div>
      </form>
    </Card>
  );
}

// ── Office contact ─────────────────────────────────────────────────

/** Inline validation for an optional phone line; null when valid. */
export function validateOfficePhone(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (value.length > 40) return "Phone must be at most 40 characters.";
  if (value.replace(/\D/g, "").length < 3) return "Enter a phone number.";
  return null;
}

/** Inline validation for the optional office email; matches the database check. */
export function validateOfficeEmail(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (value.length > 254) return "Email must be at most 254 characters.";
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value) ? null : "Enter an email address, like office@example.com.";
}

function OfficeContactCard() {
  const [load, setLoad] = useState<"loading" | "ready" | "error">("loading");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [officePhone, setOfficePhone] = useState("");
  const [officeEmail, setOfficeEmail] = useState("");
  const [afterHoursPhone, setAfterHoursPhone] = useState("");
  const [touched, setTouched] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function reload() {
    setLoad("loading");
    setLoadError(null);
    try {
      const row = await getOfficeContact();
      setOfficePhone(row?.office_phone ?? "");
      setOfficeEmail(row?.office_email ?? "");
      setAfterHoursPhone(row?.after_hours_phone ?? "");
      setLoad("ready");
    } catch (err) {
      setLoadError((err as Error).message);
      setLoad("error");
    }
  }

  useEffect(() => {
    void reload();
  }, []);

  const phoneError = validateOfficePhone(officePhone);
  const emailError = validateOfficeEmail(officeEmail);
  const afterHoursError = validateOfficePhone(afterHoursPhone);

  async function save(e?: React.FormEvent) {
    e?.preventDefault();
    setTouched(true);
    setError(null);
    setSaved(false);
    if (phoneError || emailError || afterHoursError) return;
    setSaving(true);
    try {
      const row = await updateOfficeContact({ officePhone, officeEmail, afterHoursPhone });
      // Show what was stored (trimmed), and refresh every support surface.
      setOfficePhone(row.office_phone ?? "");
      setOfficeEmail(row.office_email ?? "");
      setAfterHoursPhone(row.after_hours_phone ?? "");
      void refreshSupportContact();
      setSaved(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  const fields: Array<{
    id: string;
    label: string;
    value: string;
    set: (v: string) => void;
    error: string | null;
    type: "tel" | "email";
  }> = [
    { id: "oc-phone", label: "Office phone", value: officePhone, set: setOfficePhone, error: phoneError, type: "tel" },
    { id: "oc-email", label: "Office email", value: officeEmail, set: setOfficeEmail, error: emailError, type: "email" },
    {
      id: "oc-after",
      label: "After-hours phone",
      value: afterHoursPhone,
      set: setAfterHoursPhone,
      error: afterHoursError,
      type: "tel",
    },
  ];

  return (
    <Card className="p-6">
      <h2 className="mb-1 text-sm font-semibold">Office contact</h2>
      <p className="mb-4 text-xs text-muted-foreground">
        Shown to tenants and landlords as the Landlord Gopher Team contact for help and urgent repairs. A blank line uses the site's default, if one is
        set.
      </p>
      {load === "loading" ? (
        <p className="text-sm text-muted-foreground">Loading office contact…</p>
      ) : load === "error" ? (
        <ErrorRetry message={loadError ?? undefined} onRetry={() => void reload()} className="py-4" />
      ) : (
        <form onSubmit={save} noValidate className="flex flex-col gap-3">
          {fields.map((f) => (
            <div key={f.id}>
              <Label htmlFor={f.id}>{f.label}</Label>
              <Input
                id={f.id}
                type={f.type}
                inputMode={f.type === "tel" ? "tel" : "email"}
                autoComplete="off"
                maxLength={f.type === "email" ? 254 : 40}
                value={f.value}
                onChange={(e) => f.set(e.target.value)}
                onBlur={() => setTouched(true)}
                aria-invalid={touched && f.error ? true : undefined}
                aria-describedby={touched && f.error ? `${f.id}-error` : undefined}
              />
              {touched && f.error ? (
                <p id={`${f.id}-error`} className="mt-1 text-xs text-destructive">
                  {f.error}
                </p>
              ) : null}
            </div>
          ))}
          {error ? (
            <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
              <span>Office contact didn't save: {error}</span>
              <Button type="button" variant="secondary" size="sm" onClick={() => void save()} disabled={saving}>
                Try again
              </Button>
            </div>
          ) : null}
          {saved ? <SuccessNotice message="Office contact saved." /> : null}
          <div>
            <Button type="submit" disabled={saving}>
              {saving ? "Saving…" : "Save office contact"}
            </Button>
          </div>
        </form>
      )}
    </Card>
  );
}

// ── People ─────────────────────────────────────────────────────────

function PeopleLinksCard({ navigate }: { navigate?: (href: string) => void }) {
  const links = [
    { label: "Vendors", detail: "Create and edit vendors", href: "/people?tab=vendors" },
    { label: "Landlord Gopher Team Directory", detail: "Team members, trades and alerts", href: "/people?tab=team" },
    { label: "Account Approvals", detail: "New sign-ups waiting for review", href: "/people?tab=approvals" },
  ];
  return (
    <Card className="p-6">
      <h2 className="mb-1 text-sm font-semibold">People</h2>
      <p className="mb-4 text-xs text-muted-foreground">Vendors, the Landlord Gopher Team Directory and account approvals are managed in People.</p>
      <div className="grid gap-2 sm:grid-cols-3">
        {links.map((link) => (
          <a
            key={link.href}
            href={link.href}
            onClick={(e) => {
              if (!navigate || e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
              e.preventDefault();
              navigate(link.href);
            }}
            className="flex min-h-11 flex-col rounded-sm border border-border px-3 py-2.5 hover:bg-accent"
          >
            <span className="text-sm font-medium text-foreground">{link.label}</span>
            <span className="text-xs text-muted-foreground">{link.detail}</span>
          </a>
        ))}
      </div>
    </Card>
  );
}
