import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useMediaQuery } from "@/hooks/use-media-query";
import type { PortalNavItem } from "@/lib/portal-nav";
import { PortalNav } from "./portal-nav";
import { PortalNavDrawer } from "./portal-nav-drawer";
import { ShellChromeProvider, useShellChrome, type ShellChromeValue } from "./shell-chrome-context";

/** Tailwind `md` — the rail shows from here up; below it navigation is the drawer. */
const RAIL_QUERY = "(min-width: 768px)";

/**
 * Tenant, landlord and technician frame: the rail on desktop and, below `md`,
 * a menu button in each page header that opens the same items as a drawer
 * (as the admin workspace does). Gives pages `onOpenMenu` through ShellChrome.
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
  const railVisible = useMediaQuery(RAIL_QUERY);
  const [drawerOpen, setDrawerOpen] = useState(false);

  // The drawer only exists below `md`: growing the window past it closes it.
  useEffect(() => {
    if (railVisible) setDrawerOpen(false);
  }, [railVisible]);

  // The menu button that opened the drawer, so focus can go back to it.
  const openerRef = useRef<HTMLElement | null>(null);
  const openMenu = useCallback(() => {
    openerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setDrawerOpen(true);
  }, []);
  const restoreFocus = useCallback(() => {
    const opener = openerRef.current;
    openerRef.current = null;
    if (opener?.isConnected) opener.focus();
  }, []);

  const navigateFromDrawer = useCallback(
    (href: string) => {
      setDrawerOpen(false);
      onNavigate(href);
    },
    [onNavigate],
  );

  const pageChrome = useMemo<ShellChromeValue | null>(
    () => (chrome ? { ...chrome, onOpenMenu: openMenu, menuCount } : null),
    [chrome, openMenu, menuCount],
  );

  return (
    <>
      <div className="hidden shrink-0 md:flex">
        <PortalNav items={items} active={active} homeHref={homeHref} onNavigate={onNavigate} />
      </div>
      <PortalNavDrawer
        open={drawerOpen && !railVisible}
        onOpenChange={setDrawerOpen}
        onCloseFocus={restoreFocus}
        items={items}
        active={active}
        homeHref={homeHref}
        onNavigate={navigateFromDrawer}
      />
      {pageChrome ? <ShellChromeProvider value={pageChrome}>{children}</ShellChromeProvider> : children}
    </>
  );
}
