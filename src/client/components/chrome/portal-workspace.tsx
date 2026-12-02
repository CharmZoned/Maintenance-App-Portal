import { useMemo, type ReactNode } from "react";
import { landlordMobileActiveItem, navItemsForAudience, type PortalNavItem } from "@/lib/portal-nav";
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
  path = "",
  search = "",
  homeHref,
  onNavigate,
  menuCount,
  children,
}: {
  items: PortalNavItem[];
  active: string;
  path?: string;
  search?: string;
  homeHref: string;
  onNavigate: (href: string) => void;
  /** Unread conversations, for the dot on the menu button. */
  menuCount?: number;
  children: ReactNode;
}) {
  const chrome = useShellChrome();
  const pageChrome = useMemo<ShellChromeValue | null>(
    () => {
      if (!chrome) return null;
      const isLandlord = chrome.role === "landlord";
      // Preserve live counts, and keep the desktop rail's items unchanged.
      const menuItems = isLandlord ? navItemsForAudience("landlord", { mobile: true })
        .map(item => items.find(existing => existing.id === item.id) ?? item) : items;
      const menuActive = isLandlord ? landlordMobileActiveItem(active, path, search) : active;
      return { ...chrome, portalMenu: { items: menuItems, active: menuActive, onNavigate, count: menuCount } };
    },
    [chrome, items, active, path, search, onNavigate, menuCount],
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
