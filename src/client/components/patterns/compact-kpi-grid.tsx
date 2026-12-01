import * as React from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Compact KPI tiles for mobile home screens (mobile home redesign — shared).
 *
 * Every tile is ONE control, and the corner icon says what it does:
 * - `href`     → a link to another page; shows → (ChevronRight).
 * - `onSelect` → stays on this page (opens/scrolls to a section); shows ⌄.
 * Tiles are never accordions themselves.
 *
 * Unknown data must not look like zero: pass `value: "—"` with a detail such
 * as "Unavailable" (and `tone: "neutral"`), never `0`.
 *
 * Target height ≈ 76–88px at default text size; labels and values wrap
 * rather than truncate, so large text grows the tile instead of hiding it.
 */
export type CompactKpiTone = "default" | "urgent" | "warning" | "success" | "neutral";

export type CompactKpi = {
  id: string;
  label: string;
  value: string;
  /** Short context line, e.g. "2 emergency", "of $12,400 due". */
  detail?: string;
  /** Colors the detail line only — restrained status color. */
  tone?: CompactKpiTone;
  href?: string;
  onSelect?: () => void;
  /** Full accessible name when label + value + detail is not enough. */
  ariaLabel?: string;
};

const DETAIL_TONE: Record<CompactKpiTone, string> = {
  default: "text-muted-foreground",
  neutral: "text-muted-foreground",
  urgent: "text-destructive font-medium",
  warning: "text-warning font-medium",
  success: "text-success",
};

const TILE =
  "relative flex h-full min-h-[4.75rem] min-w-0 flex-col gap-0.5 rounded-lg border border-border bg-card py-2.5 pl-3 text-left " +
  "transition-colors duration-150 hover:border-ring hover:bg-brand-tint " +
  "focus-visible:outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/40";

export function CompactKpiGrid({
  tiles,
  onNavigate,
  columns = 2,
  label = "Key numbers",
  className,
}: {
  tiles: CompactKpi[];
  /** Router navigation for `href` tiles (plain clicks). */
  onNavigate?: (href: string) => void;
  /** Tiles per row on a phone. 2 (default) or 3. */
  columns?: 2 | 3;
  /** Accessible name for the list. */
  label?: string;
  className?: string;
}) {
  return (
    <ul
      aria-label={label}
      className={cn("grid gap-2", columns === 3 ? "grid-cols-3" : "grid-cols-2", className)}
    >
      {tiles.map((tile) => (
        <li key={tile.id} className="min-w-0">
          <KpiTileControl tile={tile} onNavigate={onNavigate} narrow={columns === 3} />
        </li>
      ))}
    </ul>
  );
}

function KpiTileControl({
  tile,
  onNavigate,
  narrow,
}: {
  tile: CompactKpi;
  onNavigate?: (href: string) => void;
  /** Three across: the icon moves to the bottom corner so labels keep the full width. */
  narrow: boolean;
}) {
  const Icon = tile.href ? ChevronRight : ChevronDown;
  const tileClass = cn(TILE, narrow ? "pr-3 pb-6" : "pr-7");
  const body = (
    <>
      <span className="text-xs font-medium leading-[1.125rem] break-words text-muted-foreground">
        {tile.label}
      </span>
      <span className="text-xl font-semibold leading-7 break-words text-foreground tabular-nums">
        {tile.value}
      </span>
      {tile.detail ? (
        <span className={cn("text-xs leading-[1.125rem] break-words", DETAIL_TONE[tile.tone ?? "default"])}>
          {tile.detail}
        </span>
      ) : null}
      <Icon
        aria-hidden
        size={16}
        strokeWidth={2}
        absoluteStrokeWidth
        className={cn("absolute right-2.5 text-muted-foreground", narrow ? "bottom-2" : "top-3")}
      />
    </>
  );

  if (tile.href) {
    const href = tile.href;
    return (
      <a
        href={href}
        aria-label={tile.ariaLabel}
        className={tileClass}
        onClick={(event) => {
          if (!onNavigate || event.defaultPrevented || event.button !== 0) return;
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onNavigate(href);
        }}
      >
        {body}
      </a>
    );
  }
  if (tile.onSelect) {
    return (
      <button type="button" aria-label={tile.ariaLabel} className={cn(tileClass, "w-full")} onClick={tile.onSelect}>
        {body}
      </button>
    );
  }
  return <div className={cn(tileClass, "hover:border-border hover:bg-card")}>{body}</div>;
}
