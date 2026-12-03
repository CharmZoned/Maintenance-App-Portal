import { useEffect, useState } from "react";
import { supabase } from "@/lib/supabase";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ErrorRetry } from "@/components/patterns/error-retry";
import { SuccessNotice } from "@/components/patterns/success-notice";
import { getMyDirectoryPhone, updateMyDirectoryPhone, type DirectoryPhoneKind } from "@/lib/data";
import { FEATURES } from "@/lib/feature-flags";
import { displayNameFromEmail } from "@/lib/portal-nav";
import type { AppRole } from "@/types.supabase";
import { SectionCard } from "./section-card";

export const NAME_MAX = 80;
export const PHONE_MAX = 40;

/** Which directory record holds this role's operational phone, when its write path is available. */
export function directoryPhoneKind(role: AppRole, flags = FEATURES): DirectoryPhoneKind | null {
  if (role === "tenant") return "tenant";
  if (role === "landlord") return "landlord";
  if (role === "maintenance") return flags.staffWorkProfile ? "staff" : null;
  return null;
}

const PHONE_COPY: Record<DirectoryPhoneKind, { label: string; hint: string }> = {
  tenant: {
    label: "Repair contact phone",
    hint: "Maintenance technicians and the Landlord Gopher Team use this number to arrange repairs and visits.",
  },
  landlord: {
    label: "Landlord contact phone",
    hint: "The Landlord Gopher Team uses this number to reach you about your properties.",
  },
  staff: {
    label: "Work phone",
    hint: "The Landlord Gopher Team uses this number to reach you about your jobs.",
  },
};

/** Inline validation for the name field; null when valid. */
export function validateName(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return "Enter your name.";
  if (trimmed.length > NAME_MAX) return `Name must be at most ${NAME_MAX} characters.`;
  return null;
}

/** Inline validation for a phone field; blank is allowed (clears the number). */
export function validatePhone(value: string): string | null {
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.length > PHONE_MAX) return `Phone must be at most ${PHONE_MAX} characters.`;
  if (!/^[0-9+().\-\s#*xXextEXT,]+$/.test(trimmed)) return "Use digits, spaces and + ( ) - only.";
  if (trimmed.replace(/\D/g, "").length < 7) return "Enter a full phone number.";
  return null;
}

/**
 * One-time prefill: offer the old Auth `user_metadata.phone` only when the
 * directory phone is empty, the metadata phone is set, and the user has not
 * already confirmed or dismissed it (`phone_prefilled_at`).
 */
export function phonePrefill(
  directoryPhone: string | null,
  meta: Record<string, unknown> | null | undefined,
): string | null {
  if (directoryPhone?.trim()) return null;
  const legacy = typeof meta?.phone === "string" ? meta.phone.trim() : "";
  if (!legacy) return null;
  if (meta?.phone_prefilled_at) return null;
  return legacy;
}

type PhoneLoad =
  | { status: "loading" }
  | { status: "error"; message: string }
  | { status: "ready"; saved: string };

export function AccountProfileSection({ email, role }: { email: string; role: AppRole }) {
  const phoneKind = directoryPhoneKind(role);

  const [nameLoading, setNameLoading] = useState(true);
  const [nameLoadError, setNameLoadError] = useState<string | null>(null);
  const [savedName, setSavedName] = useState(() => displayNameFromEmail(email));
  const [name, setName] = useState(savedName);
  const [meta, setMeta] = useState<Record<string, unknown>>({});

  const [phoneLoad, setPhoneLoad] = useState<PhoneLoad>({ status: "loading" });
  const [phone, setPhone] = useState("");
  const [prefill, setPrefill] = useState<string | null>(null);

  const [touched, setTouched] = useState<{ name?: boolean; phone?: boolean }>({});
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);

  async function loadName() {
    setNameLoading(true);
    setNameLoadError(null);
    try {
      const { data, error } = await supabase.auth.getUser();
      if (error) throw error;
      const userMeta = (data.user?.user_metadata ?? {}) as Record<string, unknown>;
      const full = typeof userMeta.full_name === "string" ? userMeta.full_name.trim() : "";
      const next = full || displayNameFromEmail(data.user?.email ?? email);
      setMeta(userMeta);
      setSavedName(next);
      setName(next);
      return userMeta;
    } catch (err) {
      setNameLoadError((err as Error).message);
      return null;
    } finally {
      setNameLoading(false);
    }
  }

  async function loadPhone(userMeta: Record<string, unknown> | null) {
    if (!phoneKind) return;
    setPhoneLoad({ status: "loading" });
    try {
      const stored = (await getMyDirectoryPhone(phoneKind)) ?? "";
      setPhoneLoad({ status: "ready", saved: stored });
      const offer = phonePrefill(stored, userMeta);
      setPrefill(offer);
      setPhone(offer ?? stored);
    } catch (err) {
      setPhoneLoad({ status: "error", message: (err as Error).message });
    }
  }

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const userMeta = await loadName();
      if (!cancelled) await loadPhone(userMeta);
    })();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [email, phoneKind]);

  const nameError = validateName(name);
  const phoneError = phoneKind && phoneLoad.status === "ready" ? validatePhone(phone) : null;

  /** Mark the one-time prefill as handled, keeping full_name in the same update. */
  async function markPrefillHandled(fullName: string) {
    if (meta.phone_prefilled_at) return;
    const at = new Date().toISOString();
    const { error } = await supabase.auth.updateUser({ data: { full_name: fullName, phone_prefilled_at: at } });
    if (!error) setMeta((m) => ({ ...m, phone_prefilled_at: at }));
  }

  async function dismissPrefill() {
    setPrefill(null);
    setPhone(phoneLoad.status === "ready" ? phoneLoad.saved : "");
    await markPrefillHandled(savedName);
  }

  async function save(e?: React.FormEvent) {
    e?.preventDefault();
    setTouched({ name: true, phone: true });
    setSaved(null);
    setSaveError(null);
    if (nameError || phoneError) return;
    setBusy(true);
    const trimmedName = name.trim();
    const nameChanged = trimmedName !== savedName;
    try {
      if (nameChanged) {
        // Only full_name goes to Auth metadata; the phone lives on the directory record.
        const { error } = await supabase.auth.updateUser({ data: { full_name: trimmedName } });
        if (error) throw new Error(`Your name didn't save: ${error.message}`);
        setSavedName(trimmedName);
        setName(trimmedName);
      }
      if (phoneKind && phoneLoad.status === "ready" && phone.trim() !== phoneLoad.saved) {
        let stored: string | null;
        try {
          stored = await updateMyDirectoryPhone(phoneKind, phone);
        } catch (err) {
          const lead = nameChanged ? "Your name saved, but your phone didn't" : "Your phone didn't save";
          throw new Error(`${lead}: ${(err as Error).message}`);
        }
        // Show what the database stored, not what was typed.
        setPhoneLoad({ status: "ready", saved: stored ?? "" });
        setPhone(stored ?? "");
        setPrefill(null);
        await markPrefillHandled(trimmedName);
      }
      setSaved("Profile saved.");
    } catch (err) {
      setSaveError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (nameLoading) {
    return (
      <SectionCard title="Profile">
        <p className="text-sm text-muted-foreground">Loading profile…</p>
      </SectionCard>
    );
  }
  if (nameLoadError) {
    return (
      <SectionCard title="Profile">
        <ErrorRetry message={nameLoadError} onRetry={() => void loadName().then(loadPhone)} />
      </SectionCard>
    );
  }

  const phoneCopy = phoneKind ? PHONE_COPY[phoneKind] : null;
  const showNameError = touched.name && nameError;
  const showPhoneError = touched.phone && phoneError;

  return (
    <SectionCard title="Profile">
      <form onSubmit={save} noValidate className="flex flex-col gap-4">
        <div className="flex flex-col gap-1.5">
          <label htmlFor="acct-name" className="text-xs font-medium text-muted-foreground">
            Name
          </label>
          <Input
            id="acct-name"
            className="h-11"
            value={name}
            onChange={(e) => setName(e.target.value)}
            onBlur={() => setTouched((t) => ({ ...t, name: true }))}
            maxLength={NAME_MAX}
            autoComplete="name"
            aria-invalid={showNameError ? true : undefined}
            aria-describedby={showNameError ? "acct-name-error" : undefined}
            required
          />
          {showNameError ? (
            <p id="acct-name-error" className="text-xs text-destructive">
              {nameError}
            </p>
          ) : null}
        </div>

        <div className="flex flex-col gap-0.5">
          <p className="text-xs text-muted-foreground">Sign-in email</p>
          <p className="text-sm font-medium [overflow-wrap:anywhere]">{email}</p>
          <p className="text-xs text-muted-foreground">To change it, message the Landlord Gopher Team.</p>
        </div>

        {phoneKind && phoneCopy ? (
          <div className="flex flex-col gap-1.5" data-testid="account-directory-phone">
            <label htmlFor="acct-phone" className="text-xs font-medium text-muted-foreground">
              {phoneCopy.label}
            </label>
            {phoneLoad.status === "loading" ? (
              <p className="text-sm text-muted-foreground">Loading phone…</p>
            ) : phoneLoad.status === "error" ? (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
                <span>We couldn't load your phone: {phoneLoad.message}</span>
                <Button type="button" variant="secondary" size="sm" onClick={() => void loadPhone(meta)}>
                  Retry
                </Button>
              </div>
            ) : (
              <>
                <Input
                  id="acct-phone"
                  className="h-11"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  onBlur={() => setTouched((t) => ({ ...t, phone: true }))}
                  inputMode="tel"
                  autoComplete="tel"
                  maxLength={PHONE_MAX}
                  aria-invalid={showPhoneError ? true : undefined}
                  aria-describedby={showPhoneError ? "acct-phone-error acct-phone-hint" : "acct-phone-hint"}
                />
                {showPhoneError ? (
                  <p id="acct-phone-error" className="text-xs text-destructive">
                    {phoneError}
                  </p>
                ) : null}
                <p id="acct-phone-hint" className="text-xs text-muted-foreground">
                  {phoneCopy.hint}
                </p>
                {prefill ? (
                  <div
                    role="note"
                    className="flex flex-col gap-2 rounded-sm border border-border bg-warning-tint px-3 py-2 text-xs text-foreground"
                  >
                    <p>
                      We copied this number from your earlier profile. Check it, then save to confirm it, or
                      dismiss it.
                    </p>
                    <div>
                      <Button type="button" variant="secondary" size="sm" onClick={() => void dismissPrefill()}>
                        Dismiss
                      </Button>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </div>
        ) : role === "maintenance" ? (
          <p className="text-xs text-muted-foreground">The Landlord Gopher Team keeps your work phone up to date for now.</p>
        ) : null}

        {saveError ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
            <span>{saveError}</span>
            <Button type="button" variant="secondary" size="sm" onClick={() => void save()} disabled={busy}>
              Try again
            </Button>
          </div>
        ) : null}
        {saved ? <SuccessNotice message={saved} /> : null}
        <div>
          <Button type="submit" variant="brand" className="h-11 w-full px-3.5 md:h-9 md:w-auto" disabled={busy}>
            {busy ? "Saving…" : prefill ? "Confirm and save" : "Save profile"}
          </Button>
        </div>
      </form>
    </SectionCard>
  );
}
