import type { ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { PageShell } from "@/components/page-shell";
import { NotificationPreferencesCard } from "@/components/account/notification-preferences-card";
import { PhoneNotificationsSetup } from "@/components/account/phone-notifications-setup";
import { useMediaQuery } from "@/hooks/use-media-query";
import {
  ACCOUNT_SECTION_LABELS,
  accountSectionFromSearch,
  accountSectionSearch,
  accountSectionsForRole,
  type AccountSection,
} from "@/lib/account-sections";
import { FEATURES } from "@/lib/feature-flags";
import { roleLabel } from "@/lib/portal-nav";
import { cn } from "@/lib/utils";
import type { AppRole } from "@/types.supabase";
import { AccountProfileSection } from "./account-profile-section";
import {
  HelpSection,
  LandlordPropertiesSection,
  TenantHomeSection,
  WorkProfileSection,
} from "./account-role-sections";
import { AccountSecuritySection } from "./account-security-section";

type NavigateFn = (to: string, opts?: { replace?: boolean; search?: string }) => void;

/**
 * Account settings (docs/settings-implementation-plan.md, Figma Settings
 * screens). Every role gets the same shared sections plus one of its own.
 * Each section has a bookmarkable `/account?section=<id>` URL.
 *
 * Phones: an entry list, then one full-width section with a back link.
 * Desktop: the same sections in a left rail beside the open section.
 * Each section loads its own data, so one failing does not blank the screen.
 */
export function AccountPage({
  userId,
  email,
  role,
  search = "",
  navigate,
  onSignOut,
}: {
  userId: string;
  email: string;
  role: AppRole;
  search?: string;
  navigate: NavigateFn;
  onSignOut: () => void;
}) {
  const isDesktop = useMediaQuery("(min-width: 768px)");
  const sections = accountSectionsForRole(role, FEATURES);
  const requested = accountSectionFromSearch(search, role, FEATURES);
  const active: AccountSection | null = requested ?? (isDesktop ? "profile" : null);

  const openSection = (section: AccountSection) => navigate("/account", { search: accountSectionSearch(section) });
  const go = (href: string) => navigate(href);

  let body: ReactNode = null;
  switch (active) {
    case "profile":
      body = <AccountProfileSection email={email} role={role} />;
      break;
    case "home":
      body = <TenantHomeSection navigate={go} />;
      break;
    case "properties":
      body = <LandlordPropertiesSection navigate={go} />;
      break;
    case "work":
      body = <WorkProfileSection navigate={go} />;
      break;
    case "notifications":
      body = (
        <div className="flex flex-col gap-4">
          <NotificationPreferencesCard userId={userId} role={role} />
          <PhoneNotificationsSetup userId={userId} />
        </div>
      );
      break;
    case "security":
      body = <AccountSecuritySection email={email} />;
      break;
    case "help":
      body = <HelpSection role={role} navigate={go} />;
      break;
    default:
      body = null;
  }

  return (
    <PageShell title="Account Settings" meta={`${roleLabel(role)} · ${email}`} section="Account Settings">
      <div className="md:grid md:grid-cols-[220px_minmax(0,1fr)] md:items-start md:gap-6">
        <nav
          aria-label="Account settings sections"
          className={cn("flex flex-col gap-1", active ? "max-md:hidden" : undefined)}
        >
          <ul className="flex flex-col divide-y divide-border rounded-md border border-border bg-card md:divide-y-0 md:border-0 md:bg-transparent">
            {sections.map((section) => {
              const current = section === active;
              return (
                <li key={section}>
                  <button
                    type="button"
                    aria-current={current ? "page" : undefined}
                    onClick={() => openSection(section)}
                    className={cn(
                      "flex min-h-11 w-full items-center justify-between gap-2 px-4 py-3 text-left text-sm md:rounded-sm md:px-3 md:py-2",
                      current
                        ? "font-semibold text-foreground md:bg-accent"
                        : "text-foreground hover:bg-accent",
                    )}
                  >
                    <span>{ACCOUNT_SECTION_LABELS[section]}</span>
                    <ChevronRight className="size-4 text-muted-foreground md:hidden" aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
          {role === "admin" ? (
            <button
              type="button"
              onClick={() => navigate("/settings")}
              className="mt-2 flex min-h-11 w-full items-center justify-between gap-2 rounded-md border border-border bg-card px-4 py-3 text-left text-sm hover:bg-accent md:rounded-sm md:border-0 md:bg-transparent md:px-3 md:py-2"
            >
              <span className="flex flex-col">
                <span>Office Settings</span>
                <span className="text-xs text-muted-foreground">Rent defaults and office contact</span>
              </span>
              <ChevronRight className="size-4 text-muted-foreground" aria-hidden />
            </button>
          ) : null}
          <button
            type="button"
            onClick={onSignOut}
            className="mt-2 min-h-11 w-full rounded-md border border-border bg-card px-4 py-3 text-left text-sm font-medium text-destructive hover:bg-destructive-tint md:rounded-sm md:border-0 md:bg-transparent md:px-3 md:py-2"
          >
            Sign out
          </button>
        </nav>

        {active ? (
          <div className="min-w-0">
            <button
              type="button"
              onClick={() => navigate("/account", { search: "" })}
              className="mb-3 inline-flex min-h-11 items-center gap-1 text-sm font-medium text-brand-text md:hidden"
            >
              <ChevronLeft className="size-4" aria-hidden />
              Account Settings
            </button>
            {/* key: switching sections remounts, so each loads its own data fresh. */}
            <div key={active}>{body}</div>
          </div>
        ) : null}
      </div>
    </PageShell>
  );
}
