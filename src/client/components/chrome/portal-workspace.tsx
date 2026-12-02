import { useMemo, type ReactNode } from "react";
import type { PortalNavItem } from "@/lib/portal-nav";
import { PortalNav } from "./portal-nav";
import { ShellChromeProvider, useShellChrome, type ShellChromeValue } from "./shell-chrome-context";

/**
 * Tenant, landlord and technician frame: the rail on desktop and, below `md`,
 * a menu button in each page header that drops down the same items
 * (PortalNavMenu, rendered by PageShell from `portalMenu`).
 */
export function PortalWorkspace({
  items,
  active,
  homeHref,
  onNavigate,
  menuCount,
  children,
}: {
  items: PortalNavItem[];
  active: string;
  homeHref: string;
  onNavigate: (href: string) => void;
  /** Unread conversations, for the dot on the menu button. */
  menuCount?: number;
  children: ReactNode;
}) {
  const chrome = useShellChrome();
  const pageChrome = useMemo<ShellChromeValue | null>(
    () => (chrome ? { ...chrome, portalMenu: { items, active, onNavigate, count: menuCount } } : null),
    [chrome, items, active, onNavigate, menuCount],
  );

  return (
    <>
      <div className="hidden shrink-0 md:flex">
        <PortalNav items={items} active={active} homeHref={homeHref} onNavigate={onNavigate} />
      </div>
      {pageChrome ? <ShellChromeProvider value={pageChrome}>{children}</ShellChromeProvider> : children}
    </>
  );
}
