import { useEffect, useMemo, useState } from "react";
import { withFrom } from "@/lib/back-link";
import { ChevronRight, Wrench } from "lucide-react";
import { useApp } from "@/context";
import { createSingleFlightLoader, queryId, type DeepLinkProps } from "@/lib/deep-link";
import { FEATURES } from "@/lib/feature-flags";
import { WorkerPayoutsSection } from "@/components/finance/worker-payouts";
import { PageShell } from "@/components/page-shell";
import { EmptyState, ErrorRetry, PriorityChip, StatusChip } from "@/components/patterns";
import { CollapsibleSection, SectionStatusChip, ShowAllLink } from "@/components/patterns/collapsible-section";
import { CompactKpiGrid } from "@/components/patterns/compact-kpi-grid";
import { UpdatedAgo } from "@/components/patterns/updated-ago";
import { useSectionOpen } from "@/hooks/use-section-open";
import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import {
  priorityLevel,
  visitInfo,
  JOB_SECTIONS,
  jobSectionFor,
  parseWhenDate,
  REQUEST_STATUSES,
  requestNextStep,
  toRequestStatus,
  type JobSection,
} from "@/lib/request-status";
import type { WorkOrder } from "@/types";
import {
  RequestThumb,
  useInProgressSince,
  RequestListSkeleton,
  RequestListTable,
  RequestSortMenu,
  scheduledDayFor,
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
import { OffersForYou } from "./request/v2/offers-for-you";

/**
 * Maintenance worker home: Figma Worker / U7 My jobs (spec §6, worker column).
 *
 * Sections To handle / Upcoming / Job offers / On hold / Recently completed, each a
 * card built from the shared RequestListTable (so every section's columns line
 * up). One tap on a row opens the ONE request page (/maintenance/:id), where the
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
  const parts: string[] = [];
  if (order.property_name?.trim()) parts.push(order.property_name.trim());
  if (order.unit_name?.trim()) parts.push(`Unit ${order.unit_name.trim()}`);
  else if (order.property_name?.trim()) parts.push("Common area");
  const tenant = isJobOffer(order)
    ? ""
    : [order.tenant_first_name, order.tenant_last_name].filter(Boolean).join(" ").trim();
  if (tenant) parts.push(tenant);
  if (order.permission_to_enter) parts.push("OK to enter if absent");
  return parts.join(" · ");
}

/** Next step beside the chip. The worker is always the assignee, so no name. */
export function jobNextStep(order: WorkOrder): string | undefined {
  return requestNextStep(order, { omitAssignee: true });
}

/** Scheduled day for the date column ("Today", "Tue 17 Nov"), or "" (never for an unaccepted offer). */
export function jobScheduledLabel(order: WorkOrder): string {
  return scheduledDayFor(order);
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
  opts: { offers?: boolean; completedLimit?: number } = {},
): { label: JobSection; items: WorkOrder[] }[] {
  const offers = opts.offers ?? FEATURES.workerSelfClaim;
  const groups = new Map<JobSection, WorkOrder[]>(JOB_SECTIONS.map((label) => [label, []]));
  for (const o of orders) {
    const section = jobSectionFor(o, now);
    if (section === "Job offers" && !offers) continue;
    groups.get(section)!.push(o);
  }
  // Desktop keeps five recent completions; phone requests the full set for true counts.
  groups.set(
    "Recently completed",
    [...groups.get("Recently completed")!]
      .sort((a, b) => (timeOf(b.completed_at ?? b.created_at) ?? 0) - (timeOf(a.completed_at ?? a.created_at) ?? 0))
      .slice(0, opts.completedLimit ?? 5),
  );
  return JOB_SECTIONS.map((label) => ({ label, items: sortSection(groups.get(label)!) })).filter(
    (g) => g.items.length > 0,
  );
}

export function groupJobs(
  orders: readonly WorkOrder[],
  sort: JobSort,
  now: Date,
  opts: { offers?: boolean; completedLimit?: number } = {},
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

// ── Page ───────────────────────────────────────────────────────────

export function MyJobsPage({ search = "", replace, navigate }: MyJobsPageProps = {}) {
  const isPhone = useMediaQuery("(max-width: 767px)");
  const app = useApp();
  const [orders, setOrders] = useState<WorkOrder[]>([]);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [listError, setListError] = useState(false);
  const [sort, setSortState] = useState<RequestSort | null>(() => readStoredSort(SORT_STORAGE_KEY));

  const listWorkOrders = app.listWorkOrders;
  const flight = useMemo(() => createSingleFlightLoader(() => listWorkOrders()), [listWorkOrders]);

  async function load() {
    setLoading(true);
    setListError(false);
    try {
      setOrders(await flight.load());
      setUpdatedAt(Date.now());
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
          setUpdatedAt(Date.now());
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

  function openJob(order: Pick<WorkOrder, "id">) {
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
  const thumbnails = useRequestThumbnails(useMemo(() => isPhone ? [] : shown.map((o) => o.id), [shown, isPhone]));

  const offers = FEATURES.workerSelfClaim;
  const counted = offers ? orders : orders.filter((o) => jobSectionFor(o, now) !== "Job offers");
  const openCount = counted.filter((o) => o.status !== "closed").length;
  const todayItems = sections.find((s) => s.label === "To handle")?.items ?? [];
  const todayCount = todayItems.length;
  // Earlier-day and earlier-today visits nobody started sit under To handle, so
  // the count says how many of them are missed (each row says "(missed)").
  const missedCount = todayItems.filter((o) => visitMissed(o, now)).length;
  const mineOpen = counted.filter((o) => o.status !== "closed" && jobSectionFor(o, now) !== "Job offers").length;
  const meta =
    loading || listError
      ? undefined
      : openCount === 0
        ? "No open jobs"
        : todayCount > 0
          ? [`${todayCount} to handle`, missedCount > 0 ? `${missedCount} missed` : null].filter(Boolean).join(" · ")
          : mineOpen > 0
            ? `${mineOpen} open`
            : `${openCount} on offer`;

  // The phone home (#119) and the desktop sections; with v2 on, "Offers for you" sits above both.
  const legacy = (
    <>
      {!loading && !listError && isPhone ? (
        <MobileJobs orders={orders} now={now} updatedAt={updatedAt} sort={sort} onSortChange={setSort} onOpen={openJob} />
      ) : null}
      {loading ? (
        <JobsLoading />
      ) : listError ? (
        <ErrorRetry
          message="We couldn't load the requests. Check your connection and try again."
          onRetry={() => void load()}
        />
      ) : isPhone ? null : shown.length === 0 ? (
        <div className="hidden rounded-md border border-border bg-card md:block">
          <EmptyState icon={<Wrench className="size-5" aria-hidden />} message="No jobs assigned right now." />
        </div>
      ) : (
        <div className="hidden w-full flex-col gap-6 md:flex">
          <div className="flex justify-end">
            <RequestSortMenu sort={sort} onSortChange={setSort} className="h-11 md:h-8" />
          </div>
          {sections.map((section) => {
            const headingId = `my-jobs-${section.label.toLowerCase().replace(/\s+/g, "-")}`;
            const items: RequestListItem[] = section.items.map((order) => ({
              order,
              context: jobContextLine(order),
              assigneeName: null,
            }));
            return (
              <section key={section.label} aria-labelledby={headingId} className="flex flex-col gap-3">
                <h2 id={headingId} className="lg-section text-foreground">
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
                  hrefFor={(order) => withFrom(jobPath(order))}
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
    </>
  );

  return (
    <PageShell title="My jobs" meta={meta} compactMobile>
      {FEATURES.maintenanceV2 ? (
        // Maintenance workflow v2: offers sit above the legacy sections, which are unchanged.
        <div className="flex w-full flex-col gap-6">
          <OffersForYou
            onOpen={(requestId) => openJob({ id: requestId })}
            hrefFor={(requestId) => withFrom(jobPath({ id: requestId }))}
          />
          {legacy}
          {/* W3: own payouts, read-only (hidden when there are none). */}
          <WorkerPayoutsSection onOpen={(requestId) => openJob({ id: requestId })} />
        </div>
      ) : (
        legacy
      )}
    </PageShell>
  );
}

/** Earliest pending visit, including today and the one in progress; paused/completed work and offers are not visits to attend. */
export function nextPendingJob(orders: readonly WorkOrder[], now: Date): WorkOrder | undefined {
  return orders.filter(order => {
    if (isJobOffer(order) || (order.status !== "scheduled" && order.status !== "open" && order.status !== "in_progress")) return false;
    const visit = visitInfo(order, now);
    return visit !== null && !visit.missed;
  }).sort((a, b) => (timeOf(a.scheduled_at) ?? Infinity) - (timeOf(b.scheduled_at) ?? Infinity))[0];
}

/** Phone home keeps the counts separate from the three-row list previews. */
function MobileJobs({ orders, now, updatedAt, sort, onSortChange, onOpen }: {
  orders: WorkOrder[];
  now: Date;
  updatedAt: number | null;
  sort: RequestSort | null;
  onSortChange: (sort: RequestSort | null) => void;
  onOpen: (order: WorkOrder) => void;
}) {
  const handle = useSectionOpen("jobs-to-handle", true);
  const upcoming = useSectionOpen("jobs-upcoming", false);
  const held = useSectionOpen("jobs-on-hold", false);
  const offers = useSectionOpen("jobs-offers", false);
  const completed = useSectionOpen("jobs-completed", false);
  const states: Record<JobSection, { id: string; open: boolean; setOpen: (open: boolean) => void }> = {
    "To handle": { id: "jobs-to-handle", ...handle },
    Upcoming: { id: "jobs-upcoming", ...upcoming },
    "On hold": { id: "jobs-on-hold", ...held },
    "Job offers": { id: "jobs-offers", ...offers },
    "Recently completed": { id: "jobs-completed", ...completed },
  };
  const groups = groupJobsWith(orders, items => sort
    ? sortRequests(items, sort)
    : sortRecommended(items, "scheduled"), now, { completedLimit: Infinity }).map(group => group.label === "Recently completed" && !sort
      ? { ...group, items: [...group.items].sort((a, b) => (timeOf(b.completed_at ?? b.created_at) ?? 0) - (timeOf(a.completed_at ?? a.created_at) ?? 0)) }
      : group);
  const itemsFor = (label: JobSection) => groups.find(group => group.label === label)?.items ?? [];
  const toHandle = itemsFor("To handle");
  const missed = toHandle.filter(order => visitMissed(order, now)).length;
  const future = itemsFor("Upcoming");
  const next = nextPendingJob(orders, now);
  const nextSummary = next ? `Next visit: ${scheduledDayFor(next, now)}` : "No upcoming visits scheduled.";
  const nextUpcoming = nextPendingJob(future, now);
  const upcomingSummary = nextUpcoming ? `Next visit: ${scheduledDayFor(nextUpcoming, now)}` : "No upcoming visits scheduled.";
  const focusGroup = (label: JobSection) => {
    const state = states[label];
    state.setOpen(true);
    requestAnimationFrame(() => document.getElementById(state.id)?.scrollIntoView({ block: "start", behavior: "instant" }));
  };
  const labels: JobSection[] = JOB_SECTIONS.filter(label =>
    label === "To handle" || label === "Upcoming" || label === "On hold" || itemsFor(label).length > 0,
  );
  return <div className="space-y-3 md:hidden">
    <UpdatedAgo updatedAt={updatedAt} />
    <CompactKpiGrid columns={3} label="My jobs at a glance" tiles={[
      { id: "to-handle", label: "To handle", value: toHandle.length, detail: missed ? `${missed} missed` : undefined, tone: missed ? "danger" : "default", onSelect: () => focusGroup("To handle") },
      { id: "upcoming", label: "Upcoming", value: future.length, onSelect: () => focusGroup("Upcoming") },
      { id: "on-hold", label: "On hold", value: itemsFor("On hold").length, onSelect: () => focusGroup("On hold") },
    ]} />
    <div className="flex min-w-0 items-center justify-between gap-2">
      <p className="min-w-0 text-xs leading-4 text-muted-foreground">{nextSummary}</p>
      <RequestSortMenu sort={sort} onSortChange={onSortChange} className="h-11 shrink-0" />
    </div>
    {labels.map(label => <MobileJobSection key={label} label={label} items={itemsFor(label)}
      now={now} sectionId={states[label].id} open={states[label].open} onOpenChange={states[label].setOpen}
      onOpen={onOpen} summary={label === "Upcoming" ? upcomingSummary : undefined} />)}
  </div>;
}

function MobileJobSection({ label, items, now, sectionId, open, onOpenChange, onOpen, summary }: {
  label: JobSection;
  items: WorkOrder[];
  now: Date;
  sectionId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onOpen: (order: WorkOrder) => void;
  summary?: string;
}) {
  const [showAll, setShowAll] = useState(false);
  const visible = showAll ? items : items.slice(0, 3);
  const thumbnails = useRequestThumbnails(open ? visible.map(order => order.id) : []);
  const started = useInProgressSince(open ? visible : []);
  const missed = items.filter(order => visitMissed(order, now)).length;
  const emergency = items.filter(order => order.priority === "urgent" && order.status !== "closed").length;
  const empty = label === "To handle" ? "No jobs to handle right now."
    : label === "Upcoming" ? "No upcoming visits scheduled." : "No jobs on hold.";
  return <CollapsibleSection sectionId={sectionId} title={label} count={items.length}
    open={open} onOpenChange={onOpenChange} defaultOpen={label === "To handle"}
    summary={summary ?? (items.length === 0 ? empty : label === "On hold" ? "Waiting on a part, update or follow-up." : undefined)}
    status={<>{missed > 0 ? <SectionStatusChip tone="danger">{missed} missed</SectionStatusChip> : null}
      {emergency > 0 ? <SectionStatusChip tone="danger">{emergency} {emergency === 1 ? "emergency" : "emergencies"}</SectionStatusChip> : null}</>}
    contentClassName="px-0 pb-0">
    {items.length === 0 ? <p className="px-3 pb-3 text-sm text-muted-foreground">{label === "To handle" ? "Check Upcoming for your next visit." : empty}</p> : <>
      {label === "Job offers" ? <p className="px-3 pb-2 text-sm text-muted-foreground">Open an offer to review it.</p> : null}
      <ul className="divide-y divide-border" aria-label={`${label} jobs`}>
        {visible.map(order => {
          const status = toRequestStatus(order);
          const priority = priorityLevel(order.priority);
          const when = jobScheduledLabel(order);
          const nextStep = requestNextStep(order, { omitAssignee: true, startedAt: started.get(order.id), now });
          const place = [order.property_name, order.unit_name ? `Unit ${order.unit_name}` : order.property_name ? "Common area" : null].filter(Boolean).join(" · ") || "Location not provided";
          const tenant = isJobOffer(order) ? "" : [order.tenant_first_name, order.tenant_last_name].filter(Boolean).join(" ");
          return <li key={order.id}>
            <a href={withFrom(jobPath(order))} onClick={event => {
              if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
              event.preventDefault(); onOpen(order);
            }} className="block rounded-sm px-3 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring hover:bg-muted/40">
              <p className={cn("mb-1 text-xs font-medium leading-4", visitMissed(order, now) ? "text-destructive" : "text-muted-foreground")}>
                {when ? `Visit: ${when}` : "Visit not scheduled"}
              </p>
              <div className="flex items-start gap-2">
                {thumbnails.get(order.id) ? <RequestThumb url={thumbnails.get(order.id)} /> : null}
                <p className="lg-subsection min-w-0 flex-1 break-words">{order.title}</p>
                <ChevronRight className="mt-1 size-4 shrink-0 text-muted-foreground" aria-hidden />
              </div>
              <p className="mt-1 break-words text-sm leading-5">{place}</p>
              {tenant ? <p className="break-words text-xs leading-4 text-muted-foreground">{tenant}</p> : null}
              <p className="mt-1 break-words text-xs leading-4 text-muted-foreground">{order.permission_to_enter ? "OK to enter if absent" : "Permission to enter if absent not granted"}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2"><StatusChip status={status} />{priority ? <PriorityChip level={priority} /> : null}</div>
              {nextStep && nextStep !== when && nextStep !== "Not scheduled yet" ? <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-5 text-muted-foreground">{nextStep}</p> : null}
            </a>
          </li>;
        })}
      </ul>
      {!showAll && items.length > 3 ? <div className="border-t border-border px-2"><ShowAllLink total={items.length} onClick={() => setShowAll(true)} /></div> : null}
    </>}
  </CollapsibleSection>;
}
