import * as React from "react";
import {
  CollapsibleSection,
  ShowAllLink,
  type SectionStatus,
} from "@/components/patterns/collapsible-section";
import { cn } from "@/lib/utils";
import type { AttentionItem, AttentionModel } from "./admin-dashboard-model";
import {
  AdminButton,
  AdminIcon,
  DashboardCard,
  DashboardNotice,
  navProps,
} from "./dashboard-primitives";

/**
 * "Needs your attention" card (Figma AH — Dashboard · Main column).
 *
 * A ranked list of the things only the office can resolve; each entry is an
 * "Attention action": the row opens the record, the button beside it starts
 * the one action that resolves it. With no items the card shows the
 * "All clear" state instead.
 *
 * The button sits beside the row at every width (compact, so it fits a phone
 * column too). From `xl` the card fills its grid cell and the list scrolls
 * inside it.
 */
export function AttentionCard({
  attention,
  onNavigate,
  className,
  fill,
}: {
  attention: AttentionModel;
  onNavigate: (href: string) => void;
  className?: string;
  /** Fill the grid cell from `xl` and scroll the list inside (see DashboardCard). */
  fill?: boolean;
}) {
  if (attention.items.length === 0) {
    // Figma "All clear" frame: heading only (no summary line), the notice,
    // what was checked (worded by the data layer, so it only claims what the
    // portal knows) and the "Resolved today" caption.
    return (
      <DashboardCard title="Needs your attention" className={className} fill={fill}>
        <DashboardNotice tone="success">All clear · Nothing needs your attention.</DashboardNotice>
        {attention.clearedLine ? (
          <p className="lg-body text-foreground">{attention.clearedLine}</p>
        ) : null}
        {attention.resolvedLine ? (
          <p className="lg-caption text-muted-foreground">{attention.resolvedLine}</p>
        ) : null}
      </DashboardCard>
    );
  }

  return (
    <DashboardCard
      title="Needs your attention"
      summary={attention.summaryLine}
      className={className}
      fill={fill}
    >
      <ol className="flex flex-col divide-y divide-border">
        {attention.items.map((item) => (
          <AttentionAction key={item.id} item={item} onNavigate={onNavigate} />
        ))}
      </ol>
    </DashboardCard>
  );
}

/** How many attention items the phone section previews before "Show all N". */
export const PHONE_ATTENTION_PREVIEW = 3;

/**
 * Phone (<768px) "Needs your attention" (mobile home redesign): a collapsible
 * section, open by default when there is something to do.
 *
 * - Closed header keeps the title, the TRUE total and an "N emergency" chip.
 * - Open: the top three in urgency order, then "Show all N". There is no
 *   full-list page for these items, so "Show all" expands the list in place
 *   (and "Show fewer" folds it back); focus moves to the first newly shown
 *   item so keyboard users don't land past the list.
 * - All clear: a short plain card (not collapsible) with the same notice and
 *   wording as desktop.
 */
export function PhoneAttentionSection({
  attention,
  onNavigate,
  page,
}: {
  attention: AttentionModel;
  onNavigate: (href: string) => void;
  /** CollapsibleSection page key, e.g. "admin-dashboard". */
  page: string;
}) {
  const [expanded, setExpanded] = React.useState(false);
  const listRef = React.useRef<HTMLOListElement>(null);
  const moreRef = React.useRef<HTMLDivElement>(null);
  /** After expanding: focus the first newly shown item; after folding: the "Show all" button. */
  const pendingFocus = React.useRef<"first-new" | "show-all" | null>(null);

  const all = React.useMemo(
    () => [...attention.items, ...(attention.moreItems ?? [])],
    [attention.items, attention.moreItems],
  );
  const total = Math.max(attention.total ?? 0, all.length);
  const emergencies = attention.emergencyCount ?? 0;
  const status: SectionStatus | null =
    emergencies > 0 ? { tone: "urgent", label: `${emergencies} emergency` } : null;

  React.useEffect(() => {
    const target = pendingFocus.current;
    if (!target) return;
    pendingFocus.current = null;
    if (target === "first-new") {
      listRef.current
        ?.querySelectorAll<HTMLAnchorElement>(":scope > li > a:first-child")
        [PHONE_ATTENTION_PREVIEW]?.focus();
    } else {
      moreRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    }
  }, [expanded]);

  if (all.length === 0) {
    return (
      <CollapsibleSection
        page={page}
        sectionId="attention"
        title="Needs your attention"
        defaultOpen
        collapsible={false}
      >
        <DashboardNotice tone="success">All clear · Nothing needs your attention.</DashboardNotice>
        {attention.clearedLine ? (
          <p className="lg-body text-foreground">{attention.clearedLine}</p>
        ) : null}
        {attention.resolvedLine ? (
          <p className="lg-caption text-muted-foreground">{attention.resolvedLine}</p>
        ) : null}
      </CollapsibleSection>
    );
  }

  const shown = expanded ? all : all.slice(0, PHONE_ATTENTION_PREVIEW);
  const truncated = total > PHONE_ATTENTION_PREVIEW;

  return (
    <CollapsibleSection
      page={page}
      sectionId="attention"
      title="Needs your attention"
      count={total}
      summary="Ranked by urgency · Only your office can resolve these"
      status={status}
      defaultOpen
      bodyClassName="gap-1"
    >
      <ol ref={listRef} className="flex flex-col divide-y divide-border">
        {shown.map((item) => (
          <AttentionAction key={item.id} item={item} onNavigate={onNavigate} stacked />
        ))}
      </ol>
      {truncated ? (
        <div ref={moreRef} className="flex min-w-0 flex-col">
          {/* The model holds every ranked item, but say so if it ever does not. */}
          {expanded && all.length < total ? (
            <p className="lg-caption text-muted-foreground">
              Showing {all.length} of {total}.
            </p>
          ) : null}
          {expanded ? (
            <ShowAllLink
              total={total}
              label="Show fewer"
              onClick={() => {
                pendingFocus.current = "show-all";
                setExpanded(false);
              }}
            />
          ) : (
            <ShowAllLink
              total={total}
              onClick={() => {
                pendingFocus.current = "first-new";
                setExpanded(true);
              }}
            />
          )}
        </div>
      ) : null}
    </CollapsibleSection>
  );
}

/** Figma "Priority N" → "Attention action": LH / Attention item row + its action button. */
function AttentionAction({
  item,
  onNavigate,
  stacked = false,
}: {
  item: AttentionItem;
  onNavigate: (href: string) => void;
  /**
   * Phone: the action button goes under the text (lined up with it) instead
   * of beside it, so a long title keeps the row's width, and the button is a
   * full 44px target.
   */
  stacked?: boolean;
}) {
  const titleId = React.useId();
  const contextId = React.useId();

  return (
    <li
      className={cn(
        "flex min-w-0 gap-2",
        stacked ? "flex-col items-stretch gap-1 pt-1 pb-3" : "items-center py-1",
      )}
    >
      <a
        {...navProps(item.href, onNavigate)}
        aria-labelledby={titleId}
        aria-describedby={contextId}
        className={cn(
          "flex min-h-14 min-w-0 flex-1 items-center gap-3 rounded-sm px-2 py-2",
          "transition-colors duration-150 hover:bg-muted active:bg-muted",
        )}
      >
        <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-warning-tint text-foreground">
          {/* 2px stroke at 16px, as drawn (Lucide's 2 is relative to its 24px grid). */}
          <AdminIcon name={item.icon} size={16} />
        </span>
        <span className="flex min-w-0 flex-1 flex-col">
          <span id={titleId} className="lg-body-medium break-words text-foreground">
            {item.title}
          </span>
          <span id={contextId} className="lg-caption break-words text-muted-foreground">
            {item.context}
          </span>
        </span>
      </a>
      <AdminButton
        asChild
        className={cn("shrink-0 px-3", stacked ? "ml-[3.25rem] h-11 self-start" : "h-9")}
      >
        <a
          {...navProps(item.actionHref ?? item.href, onNavigate)}
          aria-label={`${item.actionLabel} — ${item.title}`}
        >
          {item.actionLabel}
        </a>
      </AdminButton>
    </li>
  );
}
