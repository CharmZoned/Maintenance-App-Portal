/**
 * Office and after-hours contact shown to people who need help outside the
 * portal: tenants waiting for account approval, tenants filing an urgent
 * request, and owners on their home page (audit UX-02).
 *
 * Approved accounts read the office's own values from the `OfficeContact`
 * singleton (Office settings › Office contact). Each line falls back, field by
 * field, to the build-time env value below when the row, that field, or the
 * read is missing — pending, rejected and suspended users always see the env
 * values. When neither is set, the line renders an explicit "to be confirmed"
 * placeholder rather than disappearing.
 *
 *   VITE_SUPPORT_OFFICE_PHONE       e.g. "(555) 010-2000"
 *   VITE_SUPPORT_OFFICE_EMAIL       e.g. "office@example.com"
 *   VITE_SUPPORT_AFTER_HOURS_PHONE  e.g. "(555) 010-2999"
 */

export type SupportLine = {
  /** Visible label, e.g. "Office phone". */
  label: string;
  /** The confirmed value, or the placeholder text when not configured. */
  value: string;
  /** `tel:` / `mailto:` link when configured; null for placeholders. */
  href: string | null;
  configured: boolean;
};

export type SupportContact = {
  officePhone: SupportLine;
  officeEmail: SupportLine;
  afterHoursPhone: SupportLine;
  /** True only when every line has a confirmed value. */
  configured: boolean;
};

export type SupportContactEnv = {
  VITE_SUPPORT_OFFICE_PHONE?: string;
  VITE_SUPPORT_OFFICE_EMAIL?: string;
  VITE_SUPPORT_AFTER_HOURS_PHONE?: string;
};

export const SUPPORT_PLACEHOLDER = "To be confirmed";

function telHref(phone: string): string | null {
  const digits = phone.replace(/[^\d+]/g, "");
  return digits.replace(/\D/g, "").length >= 3 ? `tel:${digits}` : null;
}

function line(
  label: string,
  raw: string | undefined,
  toHref: (value: string) => string | null,
): SupportLine {
  const value = raw?.trim();
  if (!value) return { label, value: SUPPORT_PLACEHOLDER, href: null, configured: false };
  return { label, value, href: toHref(value), configured: true };
}

export function resolveSupportContact(env: SupportContactEnv): SupportContact {
  const officePhone = line("Office phone", env.VITE_SUPPORT_OFFICE_PHONE, telHref);
  const officeEmail = line("Office email", env.VITE_SUPPORT_OFFICE_EMAIL, (v) =>
    v.includes("@") ? `mailto:${v}` : null,
  );
  const afterHoursPhone = line("After-hours line", env.VITE_SUPPORT_AFTER_HOURS_PHONE, telHref);
  return {
    officePhone,
    officeEmail,
    afterHoursPhone,
    configured: officePhone.configured && officeEmail.configured && afterHoursPhone.configured,
  };
}

export const SUPPORT_CONTACT: SupportContact = resolveSupportContact(import.meta.env);

/** The `OfficeContact` columns the support lines read. */
export type OfficeContactValues = {
  office_phone?: string | null;
  office_email?: string | null;
  after_hours_phone?: string | null;
};

/**
 * Support contact from the office row, falling back field by field to the
 * matching `VITE_SUPPORT_*` value when the row or a field is missing or blank.
 */
export function resolveOfficeSupportContact(
  office: OfficeContactValues | null | undefined,
  env: SupportContactEnv,
): SupportContact {
  const pick = (value: string | null | undefined, fallback: string | undefined) =>
    value?.trim() ? value : fallback;
  return resolveSupportContact({
    VITE_SUPPORT_OFFICE_PHONE: pick(office?.office_phone, env.VITE_SUPPORT_OFFICE_PHONE),
    VITE_SUPPORT_OFFICE_EMAIL: pick(office?.office_email, env.VITE_SUPPORT_OFFICE_EMAIL),
    VITE_SUPPORT_AFTER_HOURS_PHONE: pick(office?.after_hours_phone, env.VITE_SUPPORT_AFTER_HOURS_PHONE),
  });
}
