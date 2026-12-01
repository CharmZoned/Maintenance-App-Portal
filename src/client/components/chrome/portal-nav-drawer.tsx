import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type { PortalNavItem } from "@/lib/portal-nav";
import { PortalNav } from "./portal-nav";

/**
 * Phone navigation for the tenant, landlord and technician portals: the
 * desktop rail as a modal sheet from the left, opened from the menu button in
 * the page header (the same pattern as the admin drawer). Focus is trapped,
 * Escape and the scrim close it, and focus goes back to the menu button.
 */
export function PortalNavDrawer({
  open,
  onOpenChange,
  onCloseFocus,
  items,
  active,
  homeHref,
  onNavigate,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Called once the drawer has closed, to put focus back on the menu button. */
  onCloseFocus?: () => void;
  items: PortalNavItem[];
  active: string;
  homeHref: string;
  /** Navigates; the caller closes the drawer. */
  onNavigate: (href: string) => void;
}) {
  return (
    <DialogPrimitive.Root open={open} onOpenChange={onOpenChange}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-foreground/30 transition-opacity duration-200 starting:opacity-0 motion-reduce:transition-none" />
        <DialogPrimitive.Content
          aria-describedby={undefined}
          onCloseAutoFocus={(event) => {
            event.preventDefault();
            onCloseFocus?.();
          }}
          className="fixed bottom-0 left-0 top-[var(--staging-ribbon-offset,0px)] z-50 flex w-72 max-w-[calc(100vw-2.5rem)] shadow-float transition-transform duration-200 ease-out starting:-translate-x-full motion-reduce:transition-none"
        >
          <DialogPrimitive.Title className="sr-only">Navigation</DialogPrimitive.Title>
          {/* First in the DOM so it takes focus on open; drawn in the brand row. */}
          <DialogPrimitive.Close
            aria-label="Close navigation"
            className="absolute right-2 top-1.5 z-10 flex size-11 items-center justify-center rounded-sm text-foreground transition-colors duration-150 hover:bg-sidebar-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <X aria-hidden size={20} strokeWidth={2} absoluteStrokeWidth />
          </DialogPrimitive.Close>
          <PortalNav
            stacked
            items={items}
            active={active}
            homeHref={homeHref}
            onNavigate={onNavigate}
            className="h-full w-full border-b-0 border-r"
          />
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
