/**
 * Account settings sections (docs/settings-implementation-plan.md › Shared
 * account). Each section has a bookmarkable URL, `/account?section=<id>`.
 * Only these ids survive sign-in redirects (see `allowlistedSearch`), and a
 * section that does not belong to the viewer's role falls back to the default.
 */
import type { FeatureFlags } from "./feature-flags";
import type { AppRole } from "../types.supabase";

export const ACCOUNT_SECTIONS = [
  "profile",
  "home",
  "properties",
  "work",
  "notifications",
  "security",
  "help",
] as const;

export type AccountSection = (typeof ACCOUNT_SECTIONS)[number];

export const ACCOUNT_SECTION_LABELS: Record<AccountSection, string> = {
  profile: "Profile",
  home: "My home",
  properties: "My properties",
  work: "Work profile",
  notifications: "Notifications",
  security: "Password & sign-in",
  help: "Help & support",
};

export function isAccountSection(value: string | null | undefined): value is AccountSection {
  return value != null && (ACCOUNT_SECTIONS as readonly string[]).includes(value);
}

/**
 * The sections a role sees, in rail / entry-list order. Maintenance gets
 * Work profile only with VITE_FEATURE_STAFF_WORK_PROFILE on: it reads
 * `Staff.services`, which production lacks until the staff schema release.
 * Callers pass `FEATURES`; this module stays free of `import.meta.env` because
 * Node-side test helpers import it through notification-navigation.
 */
export function accountSectionsForRole(
  role: AppRole,
  flags: Pick<FeatureFlags, "staffWorkProfile">,
): AccountSection[] {
  const roleSection: AccountSection[] =
    role === "tenant"
      ? ["home"]
      : role === "landlord"
        ? ["properties"]
        : role === "maintenance" && flags.staffWorkProfile
          ? ["work"]
          : [];
  return ["profile", ...roleSection, "notifications", "security", "help"];
}

/**
 * The section named in `search` when the role has it, otherwise null (the
 * mobile entry list, or the default section on desktop).
 */
export function accountSectionFromSearch(
  search: string,
  role: AppRole,
  flags: Pick<FeatureFlags, "staffWorkProfile">,
): AccountSection | null {
  const raw = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search).get("section");
  if (!isAccountSection(raw)) return null;
  return accountSectionsForRole(role, flags).includes(raw) ? raw : null;
}

export function accountSectionSearch(section: AccountSection): string {
  return `?section=${section}`;
}

export function accountSectionHref(section: AccountSection): string {
  return `/account${accountSectionSearch(section)}`;
}
