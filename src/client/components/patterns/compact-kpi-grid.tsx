import type { ReactNode } from "react";
import { ArrowRight, ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";

export interface CompactKpi {
  id: string;
  label: string;
  value: ReactNode;
  detail?: ReactNode;
  href?: string;
  onSelect?: () => void;
  tone?: "default" | "danger" | "warning";
}

export function CompactKpiGrid({ tiles, onNavigate, label = "At a glance", columns = 2 }: {
  tiles: CompactKpi[]; onNavigate?: (href: string) => void; label?: string; columns?: 2 | 3;
}) {
  // Cap normal layouts at the requested column count; large text can reflow
  // into fewer columns rather than splitting every label into fragments.
  return <ul data-compact-kpis aria-label={label} className={cn("grid gap-2", columns === 3
    ? "grid-cols-[repeat(auto-fit,minmax(min(100%,max(4.75rem,calc((100%_-_1rem)/3))),1fr))]"
    : "grid-cols-[repeat(auto-fit,minmax(min(100%,max(8rem,calc((100%_-_0.5rem)/2))),1fr))]")}>
    {tiles.map(tile => {
      const classes = "relative flex h-full min-h-20 min-w-0 flex-col rounded-lg border border-border bg-card p-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";
      const body = <>
        <span className="break-words pr-4 text-xs font-medium leading-4 text-muted-foreground">{tile.label}</span>
        {tile.href ? <ArrowRight aria-hidden className="absolute right-2 top-2.5 size-3.5 text-muted-foreground" /> : tile.onSelect ? <ChevronDown aria-hidden className="absolute right-2 top-2.5 size-3.5 text-muted-foreground" /> : null}
        <span className="break-words text-xl font-semibold leading-7 tabular-nums tracking-tight">{tile.value}</span>
        {tile.detail ? <span className={cn("break-words text-xs leading-4", tile.tone === "danger" ? "text-destructive" : tile.tone === "warning" ? "text-warning" : "text-muted-foreground")}>{tile.detail}</span> : null}
      </>;
      return <li key={tile.id} className="min-w-0">{tile.href ? <a href={tile.href} className={classes} onClick={e => {
        if (onNavigate && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
          e.preventDefault(); onNavigate(tile.href!);
        }
      }}>{body}</a> : tile.onSelect ? <button type="button" onClick={tile.onSelect} className={cn(classes, "w-full")}>{body}</button> : <div className={classes}>{body}</div>}</li>;
    })}
  </ul>;
}
