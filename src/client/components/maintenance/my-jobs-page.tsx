import { useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";
import { withFrom } from "@/lib/back-link";
import { CalendarClock, ChevronRight, KeyRound, MapPin, Wrench } from "lucide-react";
import { useApp } from "@/context";
import { createSingleFlightLoader, queryId, type DeepLinkProps } from "@/lib/deep-link";
import { FEATURES } from "@/lib/feature-flags";
import { PageShell } from "@/components/page-shell";
import { EmptyState, ErrorRetry, PriorityChip, StatusChip } from "@/components/patterns";
import { CollapsibleSection, type SectionStatus } from "@/components/patterns/collapsible-section";
import { CompactKpiGrid, type CompactKpi } from "@/components/patterns/compact-kpi-grid";
import { UpdatedAgo } from "@/components/patterns/updated-ago";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useSectionOpen } from "@/hooks/use-section-open";
import { cn } from "@/lib/utils";
import {
  JOB_SECTIONS,
  jobSectionFor,
  parseWhenDate,
  priorityLevel,
  REQUEST_STATUSES,
  requestDayWord,
  requestNextStep,
  toRequestStatus,
  visitInfo,
  type JobSection,
} from "@/lib/request-status";
import type { WorkOrder } from "@/types";
import {
  RequestListSkeleton,
  RequestListTable,
  RequestSortMenu,
  RequestThumb,
  scheduledDayFor,
  useInProgressSince,
  useRequestThumbnails,
  visitMissed,
  type RequestListItem,
} from "./request-list-row";
import {
  readStoredSort,
  sortRecommended,
  sortRequests,
  writeStoredSort,
  type RequestSort,
} from "./request-list-sort";

/**
 * Maintenance worker home: Figma Worker / U7 My jobs (spec §6, worker column).
 *
 * Sections To handle / Upcoming / Job offers / On hold / Recently completed.
 * "To handle" (formerly "Today") holds today's visits plus overdue, missed,
 * unscheduled and in-progress jobs — everything to deal with now.
 *
 * Desktop (≥768) keeps its layout: each section a card built from the shared
 * RequestListTable (so every section's columns line up).
 *
 * Phone (<768, mobile home redesign): three KPI tiles (To handle with
 * "N missed", Upcoming, On hold) that open and scroll to their section, then
 * independently collapsible sections (To handle open by default, the rest
 * closed; the choice is remembered per account + role, page key "my-jobs"),
 * and a My-jobs-only row (MyJobRow) that gives arrival time, place and
 * permission to enter their own lines and never truncates hold / follow-up
 * info. One tap on a row opens the ONE request page (/maintenance/:id), where the
 * worker has Start work / Put on hold / Mark completed. The old "Edit work
 * order" dialog is no longer used for workers. `?wo=<id>` deep links (calendar,
 * notifications, messages) redirect to the same page.
 */

export interface MyJobsPageProps extends DeepLinkProps {
  /** Push navigation (row tap → request page). */
  navigate?: (to: string) => void;
}

export type JobSortKey = "scheduled" | "title" | "status" | "priority";
export interface JobSort {
  key: JobSortKey;
  dir: "asc" | "desc";
}

const SORT_STORAGE_KEY = "my-jobs.sort.v2";

/** Request page path for a job (numeric id, never the request number). */
export function jobPath(order: Pick<WorkOrder, "id">): string {
  return `/maintenance/${order.id}`;
}

/** A job waiting in the pool: offered, nobody has taken it yet. */
export function isJobOffer(order: Pick<WorkOrder, "status" | "assigned_staff_id">): boolean {
  return order.status === "open" && order.assigned_staff_id == null;
}

/**
 * `Maple Court · Unit 1A · Tina Renter · OK to enter if absent`. An offer
 * leaves the tenant's name out: it is only shared with the worker who takes the job.
 */
export function jobContextLine(order: WorkOrder): string {
  const place = jobPlaceLine(order);
  return [place, order.permission_to_enter ? "OK to enter if absent" : null].filter(Boolean).join(" · ");
}

/** Next step beside the chip. The worker is always the assignee, so no name. */
export function jobNextStep(order: WorkOrder): string | undefined {
  return requestNextStep(order, { omitAssignee: true });
}

/** Scheduled day for the date column ("Today", "Tue 17 Nov"), or "" (never for an unaccepted offer). */
export function jobScheduledLabel(order: WorkOrder): string {
  return scheduledDayFor(order);
}

/**
 * Phone row, place line: `Maple Court · Unit 1A · Tina Renter`. Same words as
 * jobContextLine minus permission to enter, which gets its own line
 * (jobEntryLine) so it can never be cut off with the address.
 */
export function jobPlaceLine(order: WorkOrder): string {
  const parts: string[] = [];
  if (order.property_name?.trim()) parts.push(order.property_name.trim());
  if (order.unit_name?.trim()) parts.push(`Unit ${order.unit_name.trim()}`);
  else if (order.property_name?.trim()) parts.push("Common area");
  const tenant = isJobOffer(order)
    ? ""
    : [order.tenant_first_name, order.tenant_last_name].filter(Boolean).join(" ").trim();
  if (tenant) parts.push(tenant);
  return parts.join(" · ");
}

/** Phone row, entry line. Same words as the request page's "Permission to enter". */
export function jobEntryLine(order: Pick<WorkOrder, "permission_to_enter">): string {
  return order.permission_to_enter ? "OK to enter if absent" : "Arrange a time with the tenant";
}

/** Stable CollapsibleSection / KPI id for a group: "To handle" → "to-handle". */
export function jobSectionId(label: JobSection): string {
  return label.toLowerCase().replace(/\s+/g, "-");
}

/**
 * Missed visits: To handle jobs whose visit window (or, without a window, the
 * visit day) is over while nobody has started the work — the same rule the
 * rows use for "(missed)" (visitMissed → visitInfo().missed). In-progress,
 * on-hold and completed jobs are never missed, and an unscheduled job has no
 * visit to miss. Not a new definition: it is what the page already marks.
 */
export function missedJobCount(toHandle: readonly WorkOrder[], now: Date): number {
  return toHandle.filter((o) => visitMissed(o, now)).length;
}

/** The earliest Upcoming visit, for the "nothing to handle" message and the closed Upcoming header. */
export function nextVisit(
  upcoming: readonly WorkOrder[],
  now: Date,
): { order: WorkOrder; label: string } | null {
  let best: { order: WorkOrder; label: string; at: number } | null = null;
  for (const order of upcoming) {
    const info = visitInfo(order, now);
    if (!info) continue;
    const at = info.start.getTime();
    if (!best || at < best.at || (at === best.at && order.id < best.order.id)) {
      best = { order, label: info.label, at };
    }
  }
  return best ? { order: best.order, label: best.label } : null;
}

const PRIORITY_RANK: Record<WorkOrder["priority"], number> = { urgent: 0, high: 1, normal: 2, low: 3 };

function timeOf(iso: string | null | undefined): number | null {
  if (!iso) return null;
  return parseWhenDate(iso)?.getTime() ?? null;
}

/** Sort rows within a section. Unscheduled jobs sort after scheduled ones either way. */
export function sortJobs(orders: readonly WorkOrder[], sort: JobSort): WorkOrder[] {
  const sign = sort.dir === "asc" ? 1 : -1;
  return [...orders].sort((a, b) => {
    let diff = 0;
    switch (sort.key) {
      case "scheduled": {
        const ta = timeOf(a.scheduled_at);
        const tb = timeOf(b.scheduled_at);
        if (ta == null && tb != null) return 1;
        if (tb == null && ta != null) return -1;
        diff = (ta ?? 0) - (tb ?? 0);
        break;
      }
      case "title":
        diff = a.title.localeCompare(b.title, undefined, { sensitivity: "base" });
        break;
      case "status":
        diff = REQUEST_STATUSES.indexOf(toRequestStatus(a)) - REQUEST_STATUSES.indexOf(toRequestStatus(b));
        break;
      case "priority":
        diff = PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority];
        break;
    }
    if (diff !== 0) return diff * sign;
    return a.id - b.id;
  });
}

/**
 * Group into the My jobs sections, in display order; empty sections are dropped.
 * Without self-claim (FEATURES.workerSelfClaim off: admins assign at launch)
 * there is no Job offers section: pool jobs are left out entirely.
 */
export function groupJobsWith(
  orders: readonly WorkOrder[],
  sortSection: (items: readonly WorkOrder[]) => WorkOrder[],
  now: Date,
  opts: { offers?: boolean } = {},
): { label: JobSection; items: WorkOrder[] }[] {
  const offers = opts.offers ?? FEATURES.workerSelfClaim;
  const groups = new Map<JobSection, WorkOrder[]>(JOB_SECTIONS.map((label) => [label, []]));
  for (const o of orders) {
    const section = jobSectionFor(o, now);
    if (section === "Job offers" && !offers) continue;
    groups.get(section)!.push(o);
  }
  // Only the five most recently completed jobs (by completion, not creation).
  groups.set(
    "Recently completed",
    [...groups.get("Recently completed")!]
      .sort((a, b) => (timeOf(b.completed_at ?? b.created_at) ?? 0) - (timeOf(a.completed_at ?? a.created_at) ?? 0))
      .slice(0, 5),
  );
  return JOB_SECTIONS.map((label) => ({ label, items: sortSection(groups.get(label)!) })).filter(
    (g) => g.items.length > 0,
  );
}

export function groupJobs(
  orders: readonly WorkOrder[],
  sort: JobSort,
  now: Date,
  opts: { offers?: boolean } = {},
): { label: JobSection; items: WorkOrder[] }[] {
  return groupJobsWith(orders, (items) => sortJobs(items, sort), now, opts);
}

// ── Loading ────────────────────────────────────────────────────────

function JobsLoading() {
  return (
    <div className="flex flex-col gap-3" aria-busy="true" aria-label="Loading jobs">
      <div className="h-[22px] w-24 rounded-xs bg-muted" />
      <RequestListSkeleton />
    </div>
  );
}

// ── Phone pieces (mobile home redesign) ────────────────────────────

const PHONE_QUERY = "(max-width: 767px)";
/** CollapsibleSection page key: open/closed choices are remembered per account + role + this page. */
const MY_JOBS_PAGE = "my-jobs";

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
    : false;
}

/**
 * One job on a phone. The whole row is ONE link to the request page (no
 * accordion inside). Each fact a technician acts on has its own line, and
 * every line wraps instead of truncating:
 *   arrival (day · window, "(missed)" in the warning colour)
 *   title
 *   place (property · unit · tenant)
 *   permission to enter
 *   status chip + next step (hold reason, follow-up day, started, …)
 */
function MyJobRow({
  order,
  href,
  onOpen,
  thumbnailUrl,
  startedAt,
  now,
}: {
  order: WorkOrder;
  href: string;
  onOpen: (order: WorkOrder) => void;
  thumbnailUrl: string | null;
  startedAt: string | null;
  now: Date;
}) {
  const status = toRequestStatus(order);
  const level = priorityLevel(order.priority);
  const visit = scheduledDayFor(order, now);
  const missed = visitMissed(order, now);
  const arrival = visit || "Not scheduled yet";
  const place = jobPlaceLine(order);
  const entry = jobEntryLine(order);
  // An Assigned row's next step is the same visit as the arrival line: say it once.
  const rawStep = requestNextStep(order, { omitAssignee: true, startedAt, now });
  const step = rawStep && rawStep !== visit && rawStep !== arrival ? rawStep : undefined;
  const ariaLabel = [
    order.title,
    visit ? `Visit ${visit}` : "Not scheduled yet",
    place || null,
    entry,
    level ? `${level} priority` : null,
    status,
    step,
  ]
    .filter(Boolean)
    .join(", ");

  const click = (e: MouseEvent<HTMLAnchorElement>) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    e.preventDefault();
    onOpen(order);
  };

  return (
    <a
      href={href}
      onClick={click}
      aria-label={ariaLabel}
      className={cn(
        "flex w-full min-w-0 items-start gap-3 px-4 py-3 text-left transition-colors",
        "hover:bg-muted/60 focus-visible:bg-muted/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-inset focus-visible:ring-ring/40",
      )}
    >
      <RequestThumb url={thumbnailUrl} size="md" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <span
          className={cn(
            "flex min-w-0 items-start gap-1.5 text-sm font-medium leading-5",
            missed ? "text-warning" : visit ? "text-foreground" : "text-muted-foreground",
          )}
        >
          <CalendarClock aria-hidden className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
          <span className="min-w-0 break-words">{arrival}</span>
        </span>
        <span className="break-words text-[15px] font-semibold leading-[22px] text-foreground">{order.title}</span>
        {place ? (
          <span className="flex min-w-0 items-start gap-1.5 text-sm leading-5 text-muted-foreground">
            <MapPin aria-hidden className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
            <span className="min-w-0 break-words">{place}</span>
          </span>
        ) : null}
        <span className="flex min-w-0 items-start gap-1.5 text-sm leading-5 text-muted-foreground">
          <KeyRound aria-hidden className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} />
          <span className="min-w-0 break-words">{entry}</span>
        </span>
        <span className="mt-0.5 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
          {level ? <PriorityChip level={level} /> : null}
          <StatusChip status={status} />
          {step ? (
            <span
              className={cn(
                "min-w-0 basis-full break-words text-sm leading-5 text-muted-foreground",
                // Completed notes can run long; everything else (hold reason,
                // follow-up day) is shown in full.
                status === "Completed" && "line-clamp-2",
              )}
            >
              {step}
            </span>
          ) : null}
        </span>
      </div>
      <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
    </a>
  );
}

/**
 * Body of an empty To handle group. Its header already says "Nothing to
 * handle right now"; this adds the next visit (earliest Upcoming), so a tech
 * with a clear day is never left guessing.
 */
function NothingToHandle({
  next,
  hrefFor,
  onOpen,
}: {
  next: { order: WorkOrder; label: string } | null;
  hrefFor: (order: WorkOrder) => string;
  onOpen: (order: WorkOrder) => void;
}) {
  return (
    <div className="flex flex-col gap-1 border-t border-border px-4 py-3">
      {next ? (
        <p className="lg-body text-muted-foreground">
          Next visit:{" "}
          <a
            href={hrefFor(next.order)}
            onClick={(e) => {
              if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
              e.preventDefault();
              onOpen(next.order);
            }}
            className="rounded-sm font-medium text-brand-text underline underline-offset-4 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
          >
            {next.label}: {next.order.title}
          </a>
          {jobPlaceLine(next.order) ? <>, {jobPlaceLine(next.order)}</> : null}.
        </p>
      ) : (
        <p className="lg-body text-muted-foreground">No visits are scheduled yet.</p>
      )}
    </div>
  );
}

/**
 * A collapsible My jobs group (phone). Holds its own remembered open state
 * (useSectionOpen, same key CollapsibleSection uses) so a KPI tile can open
 * it: `reveal` with this section's id opens it (and remembers that, like a
 * header tap) and scrolls it into view — instantly when the reader prefers
 * reduced motion — then moves focus to the header button.
 */
function MyJobsGroup({
  sectionId,
  reveal,
  defaultOpen,
  ...props
}: {
  sectionId: string;
  reveal: { id: string; seq: number } | null;
  defaultOpen: boolean;
  title: string;
  count: number;
  summary?: string;
  status?: SectionStatus | null;
  children: ReactNode;
}) {
  const [open, setOpen] = useSectionOpen(MY_JOBS_PAGE, sectionId, defaultOpen);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!reveal || reveal.id !== sectionId) return;
    setOpen(true);
    const frame = window.requestAnimationFrame(() => {
      const el = ref.current;
      if (!el) return;
      el.scrollIntoView({ behavior: prefersReducedMotion() ? "auto" : "smooth", block: "start" });
      el.querySelector<HTMLElement>("button[aria-expanded]")?.focus({ preventScroll: true });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [reveal, sectionId, setOpen]);
  return (
    <CollapsibleSection
      ref={ref}
      page={MY_JOBS_PAGE}
      sectionId={sectionId}
      defaultOpen={defaultOpen}
      open={open}
      onOpenChange={setOpen}
      className="scroll-mt-4"
      bodyClassName="gap-0 px-0 pb-0"
      {...props}
    />
  );
}

const NO_ORDERS: readonly WorkOrder[] = [];

// ── Page ───────────────────────────────────────────────────────────

export function MyJobsPage({ search = "", replace, navigate }: MyJobsPageProps = {}) {
  const app = useApp();
  const isPhone = useMediaQuery(PHONE_QUERY);
  const [orders, setOrders] = useState<WorkOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState(false);
  /** When the list last loaded successfully (UpdatedAgo). */
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);
  const [sort, setSortState] = useState<RequestSort | null>(() => readStoredSort(SORT_STORAGE_KEY));
  const [reveal, setReveal] = useState<{ id: string; seq: number } | null>(null);

  const listWorkOrders = app.listWorkOrders;
  const flight = useMemo(() => createSingleFlightLoader(() => listWorkOrders()), [listWorkOrders]);

  async function load() {
    setLoading(true);
    setListError(false);
    try {
      setOrders(await flight.load());
      setLoadedAt(new Date());
    } catch {
      setOrders([]);
      setListError(true);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setListError(false);
      try {
        const list = await flight.load();
        if (!cancelled) {
          setOrders(list);
          setLoadedAt(new Date());
        }
      } catch {
        if (!cancelled) {
          setOrders([]);
          setListError(true);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [flight]);

  // `?wo=<id>` (calendar, notifications, messages): go straight to the request
  // page. Replace, so Back does not bounce through the redirect again. The page
  // itself shows "isn't available" for a job the worker cannot read.
  const deepLinkId = queryId(search, "wo");
  useEffect(() => {
    if (deepLinkId == null) return;
    const to = jobPath({ id: deepLinkId });
    if (replace) replace(to);
    else navigate?.(to);
  }, [deepLinkId, replace, navigate]);

  function openJob(order: WorkOrder) {
    const to = withFrom(jobPath(order));
    if (navigate) navigate(to);
    else replace?.(to);
  }

  function setSort(next: RequestSort | null) {
    setSortState(next);
    writeStoredSort(SORT_STORAGE_KEY, next);
  }

  const now = useMemo(() => new Date(), [orders]);
  const sections = useMemo(
    () =>
      groupJobsWith(
        orders,
        // Recommended: by scheduled date within each section (spec §6.1).
        (items) => (sort ? sortRequests(items, sort) : sortRecommended(items, "scheduled")),
        now,
      ),
    [orders, sort, now],
  );
  const shown = useMemo(() => sections.flatMap((s) => s.items), [sections]);
  const thumbnails = useRequestThumbnails(useMemo(() => shown.map((o) => o.id), [shown]));
  // Phone rows only ("Started today"); the desktop table asks for its own.
  const startedAt = useInProgressSince(isPhone ? shown : NO_ORDERS);

  const offers = FEATURES.workerSelfClaim;
  const counted = offers ? orders : orders.filter((o) => jobSectionFor(o, now) !== "Job offers");
  const openCount = counted.filter((o) => o.status !== "closed").length;
  const itemsOf = (label: JobSection) => sections.find((s) => s.label === label)?.items ?? [];
  const toHandleItems = itemsOf("To handle");
  const upcomingItems = itemsOf("Upcoming");
  const onHoldItems = itemsOf("On hold");
  const toHandleCount = toHandleItems.length;
  // Earlier-day and earlier-today visits nobody started sit under To handle,
  // so the count says how many of them are missed (each row says "(missed)").
  const missedCount = missedJobCount(toHandleItems, now);
  const mineOpen = counted.filter((o) => o.status !== "closed" && jobSectionFor(o, now) !== "Job offers").length;
  const summaryText =
    loading || listError
      ? undefined
      : openCount === 0
        ? "No open jobs"
        : toHandleCount > 0
          ? [`${toHandleCount} to handle`, missedCount > 0 ? `${missedCount} missed` : null].filter(Boolean).join(" · ")
          : mineOpen > 0
            ? `${mineOpen} open`
            : `${openCount} on offer`;
  // Phone: the counts live in the KPI tiles right below, so the title line
  // only says how fresh they are. Desktop keeps its summary, plus freshness.
  const updated = loading || listError ? null : loadedAt;
  const meta = isPhone ? (
    updated ? <UpdatedAgo at={updated} /> : undefined
  ) : summaryText ? (
    <>
      {summaryText}
      {updated ? (
        <>
          {" · "}
          <UpdatedAgo at={updated} className="text-sm" />
        </>
      ) : null}
    </>
  ) : undefined;

  const hrefFor = (order: WorkOrder) => withFrom(jobPath(order));
  const next = nextVisit(upcomingItems, now);

  // Phone: To handle always shows (with "Nothing to handle" + the next visit
  // when it is empty); other empty groups are left out, as on desktop.
  const phoneSections: { label: JobSection; items: WorkOrder[] }[] =
    toHandleCount > 0 ? sections : [{ label: "To handle", items: [] }, ...sections];

  const revealSection = (label: JobSection) =>
    setReveal((prev) => ({ id: jobSectionId(label), seq: (prev?.seq ?? 0) + 1 }));
  const tileFor = (label: JobSection, id: string, count: number, extra: Partial<CompactKpi> = {}): CompactKpi => {
    const reachable = phoneSections.some((s) => s.label === label);
    return {
      id,
      label,
      value: String(count),
      onSelect: reachable ? () => revealSection(label) : undefined,
      ...extra,
    };
  };
  const tiles: CompactKpi[] = [
    tileFor("To handle", "to-handle", toHandleCount, {
      detail: missedCount > 0 ? `${missedCount} missed` : undefined,
      tone: missedCount > 0 ? "urgent" : undefined,
      ariaLabel: `To handle: ${toHandleCount}${missedCount > 0 ? `, ${missedCount} missed` : ""}. Show jobs to handle`,
    }),
    tileFor("Upcoming", "upcoming", upcomingItems.length, {
      ariaLabel: `Upcoming: ${upcomingItems.length}${upcomingItems.length > 0 ? ". Show upcoming jobs" : ""}`,
    }),
    tileFor("On hold", "on-hold", onHoldItems.length, {
      ariaLabel: `On hold: ${onHoldItems.length}${onHoldItems.length > 0 ? ". Show jobs on hold" : ""}`,
    }),
  ];

  /** Closed-header summary + status chip for a phone group (visible while closed). */
  function groupHeader(label: JobSection, items: readonly WorkOrder[]): { summary?: string; status?: SectionStatus | null } {
    switch (label) {
      case "To handle": {
        if (items.length === 0) return { summary: "Nothing to handle right now" };
        const working = items.filter((o) => o.status === "in_progress").length;
        const emergency = items.filter((o) => o.priority === "urgent").length;
        const parts = [
          emergency > 0 ? `${emergency} emergency` : null,
          working > 0 ? `${working} in progress` : null,
        ].filter(Boolean);
        return {
          summary: parts.length > 0 ? parts.join(" · ") : undefined,
          status: missedCount > 0 ? { tone: "urgent", label: `${missedCount} missed` } : null,
        };
      }
      case "Upcoming":
        return { summary: next ? `Next visit ${next.label}` : undefined };
      case "On hold": {
        const followUps = items
          .map((o) => o.next_follow_up_date)
          .filter((d): d is string => Boolean(d))
          .map((d) => ({ d, t: parseWhenDate(d)?.getTime() ?? Number.POSITIVE_INFINITY }))
          .sort((a, b) => a.t - b.t);
        return { summary: followUps[0] ? `Next follow-up ${requestDayWord(followUps[0].d, now)}` : undefined };
      }
      default:
        return {};
    }
  }

  return (
    <PageShell title="My jobs" meta={meta}>
      {loading ? (
        <JobsLoading />
      ) : listError ? (
        <ErrorRetry
          message="We couldn't load the requests. Check your connection and try again."
          onRetry={() => void load()}
        />
      ) : shown.length === 0 ? (
        <div className="rounded-md border border-border bg-card">
          <EmptyState icon={<Wrench className="size-5" aria-hidden />} message="No jobs assigned right now." />
        </div>
      ) : isPhone ? (
        // `-mx-2` turns PageShell's 24px padding into the 16px phone gutter
        // used by every mobile home screen (landlord and tenant do the same).
        <div className="-mx-2 flex min-w-0 flex-col gap-4">
          <CompactKpiGrid tiles={tiles} columns={3} label="My jobs at a glance" />
          <div className="flex justify-end">
            <RequestSortMenu sort={sort} onSortChange={setSort} className="h-11" />
          </div>
          {phoneSections.map((section) => {
            const id = jobSectionId(section.label);
            const header = groupHeader(section.label, section.items);
            return (
              <MyJobsGroup
                key={section.label}
                sectionId={id}
                reveal={reveal}
                // To handle is open until the person closes it; the rest
                // (Upcoming, Job offers, On hold, Recently completed) start closed.
                defaultOpen={section.label === "To handle"}
                title={section.label}
                count={section.items.length}
                summary={header.summary}
                status={header.status}
              >
                {section.label === "Job offers" ? (
                  <p className="px-4 pb-3 text-sm leading-5 text-muted-foreground">
                    Offered to workers whose trades match the job. Open one to accept it.
                  </p>
                ) : null}
                {section.label === "To handle" && section.items.length === 0 ? (
                  <NothingToHandle next={next} hrefFor={hrefFor} onOpen={openJob} />
                ) : (
                  <ul aria-label={`${section.label} jobs`} className="divide-y divide-border border-t border-border">
                    {section.items.map((order) => (
                      <li key={order.id}>
                        <MyJobRow
                          order={order}
                          href={hrefFor(order)}
                          onOpen={openJob}
                          thumbnailUrl={thumbnails.get(order.id) ?? null}
                          startedAt={startedAt.get(order.id) ?? null}
                          now={now}
                        />
                      </li>
                    ))}
                  </ul>
                )}
              </MyJobsGroup>
            );
          })}
        </div>
      ) : (
        <div className="flex w-full flex-col gap-6">
          <div className="flex justify-end">
            <RequestSortMenu sort={sort} onSortChange={setSort} className="h-11 md:h-8" />
          </div>
          {sections.map((section) => {
            const headingId = `my-jobs-${jobSectionId(section.label)}`;
            const items: RequestListItem[] = section.items.map((order) => ({
              order,
              context: jobContextLine(order),
              assigneeName: null,
            }));
            return (
              <section key={section.label} aria-labelledby={headingId} className="flex flex-col gap-3">
                <h2 id={headingId} className="text-[15px] font-semibold leading-[22px] text-foreground">
                  {section.label} <span className="font-normal text-muted-foreground">· {section.items.length}</span>
                </h2>
                {section.label === "Job offers" ? (
                  <p className="-mt-1.5 text-sm leading-5 text-muted-foreground">
                    Offered to workers whose trades match the job. Open one to accept it.
                  </p>
                ) : null}
                <RequestListTable
                  items={items}
                  onOpen={openJob}
                  hrefFor={hrefFor}
                  thumbnails={thumbnails}
                  showAssignee={false}
                  dateColumn="scheduled"
                  sort={sort}
                  onSortChange={setSort}
                  ariaLabel={`${section.label} jobs`}
                />
              </section>
            );
          })}
        </div>
      )}
    </PageShell>
  );
}
