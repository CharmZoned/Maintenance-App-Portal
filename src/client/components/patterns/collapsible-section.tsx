import { useId, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { cn } from "@/lib/utils";
import { useSectionOpen } from "@/hooks/use-section-open";

export function SectionStatusChip({ children, tone = "neutral" }: {
  children: ReactNode; tone?: "neutral" | "warning" | "danger" | "success";
}) {
  return <span className={cn("inline-flex max-w-full items-center rounded-full px-2 py-0.5 text-xs font-medium",
    tone === "danger" ? "bg-destructive/10 text-destructive" :
    tone === "warning" ? "bg-warning-tint text-warning" :
    tone === "success" ? "bg-success/10 text-success" : "bg-muted text-muted-foreground")}>{children}</span>;
}

export function ShowAllLink({ total, href, onNavigate, onClick, label, className }: {
  href?: string; onNavigate?: (href: string) => void;
  onClick?: () => void; className?: string;
} & ({ total: number; label?: string } | { total?: never; label: string })) {
  const classes = cn("inline-flex min-h-11 items-center rounded-sm px-2 text-sm font-medium text-primary focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className);
  const text = label ?? `Show all ${total}`;
  return href ? <a href={href} className={classes} onClick={e => {
    if (onNavigate && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey && e.button === 0) {
      e.preventDefault(); onNavigate(href);
    }
  }}>{text}</a> : <button type="button" className={classes} onClick={onClick}>{text}</button>;
}

export interface CollapsibleSectionProps {
  sectionId: string;
  title: ReactNode;
  count?: number;
  summary?: ReactNode;
  status?: ReactNode;
  actions?: ReactNode;
  defaultOpen?: boolean;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  /** Short sections can use the same presentation without a disclosure. */
  collapsible?: boolean;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
}

export function CollapsibleSection({ sectionId, title, count, summary, status, actions,
  defaultOpen = false, open: controlledOpen, onOpenChange, collapsible = true,
  children, className, contentClassName }: CollapsibleSectionProps) {
  const generatedId = useId();
  const contentId = `section-content-${generatedId}`;
  const headingId = `section-heading-${generatedId}`;
  // A section that renders open because it can't collapse yet (e.g. an empty
  // queue) must not close by itself once it gains a toggle. Seed it open; a
  // saved choice from an explicit toggle still wins.
  const saved = useSectionOpen(sectionId, collapsible ? defaultOpen : true);
  const open = !collapsible || (controlledOpen ?? saved.open);
  const change = onOpenChange ?? saved.setOpen;
  const heading = <>
    <span className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <span className="lg-section">{title}</span>
      {count !== undefined ? <span className="text-sm tabular-nums text-muted-foreground">{count}</span> : null}
      {status}
    </span>
    {collapsible ? <ChevronDown aria-hidden className={cn("size-5 shrink-0 transition-transform motion-reduce:transition-none", open && "rotate-180")} /> : null}
  </>;
  return <section id={sectionId} aria-labelledby={headingId} className={cn("min-w-0 scroll-mt-4 rounded-lg border border-border bg-card", className)}>
    <div className="flex items-start gap-1 px-3 pt-1">
      <h2 id={headingId} className="min-w-0 flex-1">
        {collapsible ? <button type="button" aria-expanded={open} aria-controls={contentId}
          onClick={() => change(!open)} className="flex min-h-11 w-full items-center gap-2 rounded-sm py-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">{heading}</button>
          : <span className="flex min-h-11 items-center gap-2 py-2">{heading}</span>}
      </h2>
      {actions ? <div className="shrink-0">{actions}</div> : null}
    </div>
    {summary ? <div className="px-3 pb-3 text-xs leading-relaxed text-muted-foreground">{summary}</div> : null}
    {/* Keep tab/selection state mounted while hidden from focus and AT. */}
    <div id={contentId} hidden={!open} className={cn("px-3 pb-3", !open && "hidden", contentClassName)}>{children}</div>
  </section>;
}
