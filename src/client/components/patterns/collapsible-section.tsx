import * as React from "react";
import { ChevronDown } from "lucide-react";
import { useSectionOpen } from "@/hooks/use-section-open";
import { cn } from "@/lib/utils";

/**
 * Collapsible home-screen section (mobile home redesign — shared pattern).
 *
 * Anatomy (header is always visible, open or closed):
 *   [ Title (count)            status chip  ⌄ ]  [ action link ]
 *   [ summary line — the one thing to know without opening ]
 *
 * - The whole title area is ONE <button> inside the <h2>, with aria-expanded
 *   and aria-controls, a ≥44px target and a visible focus ring. It only
 *   toggles; it never navigates.
 * - `action` (e.g. "Open full calendar", "View all") renders beside the
 *   toggle, never inside it, so expand/collapse and navigation are separate
 *   targets.
 * - Closed content is rendered with `hidden`, so it leaves the tab order and
 *   the accessibility tree. No height animation; only the chevron turns, and
 *   only when the reader allows motion.
 * - Open state is remembered per account + role + page (useSectionOpen).
 *   `defaultOpen` applies until the person toggles; it is read once on mount.
 * - `collapsible={false}` renders the same card with a plain heading and the
 *   content always shown — use it for desktop so desktop layouts keep their
 *   current behavior.
 *
 * Keep urgent/missed-work signals in `status` (and the `summary`) so they
 * stay visible while the section is closed. Unknown data must say so
 * ("Rent unavailable"), never read as zero or all clear.
 */
export type SectionStatusTone = "urgent" | "warning" | "info" | "success" | "neutral";

export type SectionStatus = { tone: SectionStatusTone; label: string };

const STATUS_TONES: Record<SectionStatusTone, string> = {
  urgent: "bg-destructive-tint text-destructive",
  warning: "bg-warning-tint text-warning",
  info: "bg-info-tint text-info",
  success: "bg-success-tint text-success",
  neutral: "bg-muted text-muted-foreground",
};

export function SectionStatusChip({ status, className }: { status: SectionStatus; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium leading-[1.125rem]",
        STATUS_TONES[status.tone],
        className,
      )}
    >
      {status.label}
    </span>
  );
}

export type CollapsibleSectionProps = {
  /** Stable page key for remembering state, e.g. "admin-dashboard". */
  page: string;
  /** Stable section key within the page, e.g. "attention". */
  sectionId: string;
  title: string;
  /** Shown as a pill after the title. Pass the TRUE total, not a preview length. */
  count?: number | null;
  /** One short line under the title; stays visible when closed. */
  summary?: React.ReactNode;
  /** Urgent / missed-work / overdue chip; stays visible when closed. */
  status?: SectionStatus | null;
  /** Separate navigation control (link/button) to the right of the header. */
  action?: React.ReactNode;
  /** Initial state until the person toggles. Read once, on mount. */
  defaultOpen: boolean;
  /** false → a plain, always-open section (desktop). Default true. */
  collapsible?: boolean;
  /** Called after the person toggles (e.g. to scroll into view). */
  onOpenChange?: (open: boolean) => void;
  /** Controlled open state (e.g. a KPI tile opens it). Pair with onOpenChange. */
  open?: boolean;
  /** Heading level for the title. Default 2. */
  headingLevel?: 2 | 3;
  className?: string;
  bodyClassName?: string;
  children: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLElement>, "title" | "children">;

export const CollapsibleSection = React.forwardRef<HTMLElement, CollapsibleSectionProps>(
  function CollapsibleSection(
    {
      page,
      sectionId,
      title,
      count,
      summary,
      status,
      action,
      defaultOpen,
      collapsible = true,
      onOpenChange,
      open: controlledOpen,
      headingLevel = 2,
      className,
      bodyClassName,
      children,
      ...rest
    },
    ref,
  ) {
    const [storedOpen, setStoredOpen] = useSectionOpen(page, sectionId, defaultOpen);
    const open = !collapsible ? true : (controlledOpen ?? storedOpen);
    const headingId = React.useId();
    const panelId = React.useId();
    const Heading = headingLevel === 3 ? "h3" : "h2";

    const toggle = () => {
      const next = !open;
      setStoredOpen(next);
      onOpenChange?.(next);
    };

    const titleRow = (
      <span className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="lg-section break-words text-foreground">{title}</span>
        {typeof count === "number" ? (
          <span
            className="inline-flex min-w-6 items-center justify-center rounded-full bg-muted px-1.5 text-xs font-medium leading-5 text-muted-foreground"
            aria-label={`${count} ${count === 1 ? "item" : "items"}`}
          >
            {count}
          </span>
        ) : null}
        {status ? <SectionStatusChip status={status} /> : null}
      </span>
    );

    return (
      <section
        ref={ref}
        aria-labelledby={headingId}
        data-section={sectionId}
        data-open={open ? "true" : "false"}
        className={cn("flex min-w-0 flex-col rounded-lg border border-border bg-card", className)}
        {...rest}
      >
        <div className="flex min-w-0 items-start gap-2 px-4 pt-3 pb-3">
          <Heading id={headingId} className="min-w-0 flex-1">
            {collapsible ? (
              <button
                type="button"
                aria-expanded={open}
                aria-controls={panelId}
                onClick={toggle}
                className={cn(
                  "-mx-2 -my-1 flex min-h-11 w-[calc(100%+1rem)] min-w-0 items-center gap-2 rounded-sm px-2 py-1 text-left",
                  "transition-colors duration-150 hover:bg-muted/60",
                  "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                )}
              >
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  {titleRow}
                  {summary ? (
                    <span className="lg-caption block break-words font-normal text-muted-foreground">
                      {summary}
                    </span>
                  ) : null}
                </span>
                <ChevronDown
                  aria-hidden
                  size={20}
                  strokeWidth={2}
                  absoluteStrokeWidth
                  className={cn(
                    "shrink-0 text-muted-foreground motion-safe:transition-transform motion-safe:duration-150",
                    open && "rotate-180",
                  )}
                />
              </button>
            ) : (
              <span className="flex min-w-0 flex-col gap-0.5 py-1">
                {titleRow}
                {summary ? (
                  <span className="lg-caption block break-words font-normal text-muted-foreground">
                    {summary}
                  </span>
                ) : null}
              </span>
            )}
          </Heading>
          {action ? <div className="flex min-h-11 shrink-0 items-center">{action}</div> : null}
        </div>
        <div
          id={panelId}
          hidden={!open}
          className={cn("flex min-w-0 flex-col gap-3 px-4 pb-4", bodyClassName)}
        >
          {children}
        </div>
      </section>
    );
  },
);

/**
 * "Show all N" — the end-of-preview control for a truncated list. `total` is
 * the true total, so a capped preview never reads as the whole list.
 * Renders a real link when `href` is given (router-handled on plain click),
 * otherwise a button.
 */
export function ShowAllLink({
  total,
  label,
  href,
  onNavigate,
  onClick,
  className,
}: {
  total: number;
  /** Override the visible text; default "Show all {total}". */
  label?: string;
  href?: string;
  onNavigate?: (href: string) => void;
  onClick?: () => void;
  className?: string;
}) {
  const text = label ?? `Show all ${total}`;
  const cls = cn(
    "inline-flex min-h-11 items-center self-start rounded-sm px-1 text-sm font-medium text-brand-text underline-offset-4",
    "hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
    className,
  );
  if (href) {
    return (
      <a
        href={href}
        className={cls}
        onClick={(event) => {
          if (!onNavigate || event.defaultPrevented || event.button !== 0) return;
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          onNavigate(href);
        }}
      >
        {text}
      </a>
    );
  }
  return (
    <button type="button" onClick={onClick} className={cls}>
      {text}
    </button>
  );
}
