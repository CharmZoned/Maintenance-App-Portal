import { useEffect, useState } from "react";
import { Menu } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useMediaQuery } from "@/hooks/use-media-query";
import type { PortalNavItem } from "@/lib/portal-nav";
import { cn } from "@/lib/utils";

/**
 * Phone navigation for the tenant, landlord and technician portals: a menu
 * button in the page header that drops down a menu sized to the role's pages
 * (3–5 items), not a full-height panel. Escape and tapping outside close it,
 * and focus goes back to the button (Radix dropdown menu).
 *
 * The menu is portaled and modal, so hiding the button at `md` is not enough:
 * once the desktop rail shows (e.g. a phone rotated to landscape) the menu is
 * closed, or it would keep trapping focus and blocking the page.
 */
const RAIL_QUERY = "(min-width: 768px)";

export function PortalNavMenu({
  items,
  active,
  onNavigate,
  count,
  className,
}: {
  items: PortalNavItem[];
  active: string;
  onNavigate: (href: string) => void;
  /** Unread conversations: a dot on the button and part of its name. */
  count?: number;
  className?: string;
}) {
  // Controlled: the item links call preventDefault (client-side routing), which
  // makes Radix skip its own select-and-close, so close the menu ourselves.
  const [open, setOpen] = useState(false);
  const railVisible = useMediaQuery(RAIL_QUERY);
  useEffect(() => {
    if (railVisible) setOpen(false);
  }, [railVisible]);
  return (
    <DropdownMenu open={open && !railVisible} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={
            count
              ? `Open navigation menu, ${count} unread conversation${count === 1 ? "" : "s"}`
              : "Open navigation menu"
          }
          className={cn(
            "relative -mr-1 flex size-11 shrink-0 items-center justify-center rounded-sm text-foreground transition-colors duration-150 hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-muted",
            className,
          )}
        >
          <Menu aria-hidden size={22} strokeWidth={2} absoluteStrokeWidth />
          {count ? (
            <span aria-hidden className="absolute right-2 top-2 size-2.5 rounded-full bg-brand ring-2 ring-background" />
          ) : null}
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        aria-label="Navigation"
        // The button is hidden once the rail shows; don't send focus to it.
        onCloseAutoFocus={(event) => {
          if (railVisible) event.preventDefault();
        }}
        className="min-w-[12rem] max-w-[calc(100vw-2rem)] p-1"
      >
        {items.map((item) => {
          const isActive = item.id === active;
          const showCount = typeof item.count === "number" && item.count > 0;
          return (
            <DropdownMenuItem key={item.id} asChild>
              <a
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                  event.preventDefault();
                  setOpen(false);
                  onNavigate(item.href);
                }}
                className={cn(
                  "min-h-11 justify-between gap-6 px-3 text-sm font-medium text-foreground",
                  isActive && "bg-muted",
                )}
              >
                <span className="truncate">{item.label}</span>
                {showCount ? (
                  <span className="inline-flex min-w-[1.25rem] items-center justify-center rounded-full bg-brand px-1.5 py-px text-[0.6875rem] font-medium text-on-brand">
                    {item.count}
                  </span>
                ) : null}
              </a>
            </DropdownMenuItem>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
