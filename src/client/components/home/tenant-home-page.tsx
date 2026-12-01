import { useEffect, useMemo, useState } from "react";
import { useApp } from "@/context";
import { Button } from "@/components/ui/button";
import { PageShell } from "@/components/page-shell";
import { ErrorRetry, SkeletonRow, SupportContactNotice } from "@/components/patterns";
import { EMERGENCY_LINE } from "@/components/patterns/support-contact-notice";
import {
  CollapsibleSection,
  ShowAllLink,
  type SectionStatus,
} from "@/components/patterns/collapsible-section";
import { CompactKpiGrid, type CompactKpi } from "@/components/patterns/compact-kpi-grid";
import { StatusChip } from "@/components/patterns/status-chip";
import { UpdatedAgo } from "@/components/patterns/updated-ago";
import { TenantSubmitDialog } from "@/components/maintenance/tenant-submit-dialog";
import { useInboxUnread } from "@/components/messages/use-inbox-unread";
import { useMediaQuery } from "@/hooks/use-media-query";
import { withFrom } from "@/lib/back-link";
import {
  countPropertyDocuments,
  listChargesForTenantLeases,
} from "@/lib/data";
import {
  compareCreatedDesc,
  isOpenRequest,
  requestNextStep,
  toRequestStatus,
  unitPropertyLabel,
} from "@/lib/request-status";
import { SUPPORT_CONTACT } from "@/lib/support-contact";
import { cn, formatDate, formatMoney, toIsoDate } from "@/lib/utils";
import type { RentCharge, TenantHomeContext, WorkOrder } from "@/types";
import illustrativePhoto from "@/assets/tenant-home-illustrative.jpg";

/** Page key for remembered open/closed sections (useSectionOpen). */
const PAGE_KEY = "tenant-home";

/** How many active requests the phone Maintenance card previews. */
export const REQUEST_PREVIEW_LIMIT = 2;

/**
 * Where rent stands. `state` drives tone on phone; the labels are the words
 * shown on the Rent card (unchanged on desktop).
 * - unavailable: no charges on file, or the ledger could not be read — never $0.
 * - paid: charges exist and none is open (a real zero balance).
 */
export type RentState = "unavailable" | "paid" | "open" | "partial" | "past_due";

export type RentSummary = {
  balanceLabel: string;
  dueLabel: string;
  statusLabel: string;
  hasCharges: boolean;
  state: RentState;
};

export const RENT_UNAVAILABLE: RentSummary = {
  balanceLabel: "Balance unavailable",
  dueLabel: "Not available",
  statusLabel: "Not connected",
  hasCharges: false,
  state: "unavailable",
};

export function summarizeRent(charges: RentCharge[], now: Date = new Date()): RentSummary {
  const open = charges.filter((c) => c.status !== "paid" && c.status !== "waived");
  if (open.length === 0) {
    if (charges.length === 0) return RENT_UNAVAILABLE;
    return {
      balanceLabel: formatMoney(0),
      dueLabel: "—",
      statusLabel: "Paid up",
      hasCharges: true,
      state: "paid",
    };
  }

  const today = toIsoDate(now);
  const balance = open.reduce(
    (sum, c) => sum + Math.max(0, (c.amount ?? 0) - (c.amount_paid ?? 0)),
    0,
  );
  const nextDue = [...open]
    .map((c) => c.due_date)
    .filter(Boolean)
    .sort()[0];
  const overdue = open.some((c) => {
    const remaining = (c.amount ?? 0) - (c.amount_paid ?? 0);
    if (remaining <= 0) return false;
    return c.status === "overdue" || (Boolean(c.due_date) && c.due_date < today);
  });
  const partial = open.some((c) => c.status === "partial" || (c.amount_paid ?? 0) > 0);

  return {
    balanceLabel: formatMoney(balance),
    dueLabel: nextDue ? formatDate(nextDue) : "Not available",
    statusLabel: overdue ? "Past due" : partial ? "Partial" : "Open",
    hasCharges: true,
    state: overdue ? "past_due" : partial ? "partial" : "open",
  };
}

/**
 * Phone KPI "Balance due" → the ledger. The detail keeps the payment status
 * and due date in words ("Past due · due Nov 1, 2026"). Loading or unknown
 * rent reads "—", never $0.
 */
export function balanceKpi(rent: RentSummary | null, loading: boolean): CompactKpi {
  const base = { id: "balance", label: "Balance due", href: "/payments/ledger" };
  if (loading || rent == null) {
    return { ...base, value: "—", detail: "Loading…", tone: "neutral", ariaLabel: "Balance due: loading. Open ledger" };
  }
  if (rent.state === "unavailable") {
    return {
      ...base,
      value: "—",
      detail: "Unavailable",
      tone: "neutral",
      ariaLabel: "Balance due: unavailable. Open ledger",
    };
  }
  if (rent.state === "paid") {
    return {
      ...base,
      value: rent.balanceLabel,
      detail: "Paid up",
      tone: "success",
      ariaLabel: `Balance due: ${rent.balanceLabel}, paid up. Open ledger`,
    };
  }
  const due = rent.dueLabel === "Not available" ? "due date not available" : `due ${rent.dueLabel}`;
  const detail = `${rent.statusLabel} · ${due}`;
  return {
    ...base,
    value: rent.balanceLabel,
    detail,
    tone: rent.state === "past_due" ? "urgent" : "default",
    ariaLabel: `Balance due: ${rent.balanceLabel}, ${detail}. Open ledger`,
  };
}

/** Status chip for the Rent header on phone: only when something needs doing. */
export function rentStatus(rent: RentSummary | null): SectionStatus | null {
  if (rent?.state === "past_due") return { tone: "urgent", label: "Past due" };
  return null;
}

/**
 * Phone KPI "Open requests" → the Requests tab. `orders` is the open-only list
 * the page already loads; the detail names the most pressing group.
 */
export function openRequestsKpi(orders: readonly WorkOrder[]): CompactKpi {
  const open = orders.filter(isOpenRequest);
  const count = open.length;
  const base = { id: "requests", label: "Open requests", value: String(count), href: "/maintenance" };
  if (count === 0) {
    return { ...base, detail: "Nothing open", ariaLabel: "Open requests: none. Open Requests" };
  }
  const emergency = open.filter((o) => o.priority === "urgent").length;
  let detail: string;
  let tone: CompactKpi["tone"] = "default";
  if (emergency > 0) {
    detail = `${emergency} emergency`;
    tone = "urgent";
  } else {
    const byStatus = (s: string) => open.filter((o) => toRequestStatus(o) === s).length;
    const groups: [number, string][] = [
      [byStatus("On hold"), "on hold"],
      [byStatus("In progress"), "in progress"],
      [byStatus("Assigned"), "assigned"],
      [byStatus("New"), "not assigned yet"],
    ];
    const first = groups.find(([n]) => n > 0);
    detail = first ? `${first[0]} ${first[1]}` : "View requests";
  }
  return { ...base, detail, tone, ariaLabel: `Open requests: ${count}, ${detail}. Open Requests` };
}

/** Emergency first, then newest — the one or two requests worth a glance. */
export function requestPreviews(
  orders: readonly WorkOrder[],
  limit: number = REQUEST_PREVIEW_LIMIT,
): WorkOrder[] {
  return orders
    .filter(isOpenRequest)
    .sort((a, b) => {
      const ea = a.priority === "urgent" ? 0 : 1;
      const eb = b.priority === "urgent" ? 0 : 1;
      if (ea !== eb) return ea - eb;
      return compareCreatedDesc(a, b);
    })
    .slice(0, limit);
}

/**
 * Messages line from the live unread count — the same source and rule as the
 * Messages tab badge (useInboxUnread). `undefined` (loading or failed) says so;
 * it never reads as zero, and the open-request count is never used here.
 */
export function messagesSummaryText(unread: number | undefined): string {
  if (unread === undefined) return "Unread count unavailable right now.";
  if (unread === 0) return "No unread messages.";
  if (unread === 1) return "1 unread conversation.";
  return `${unread} unread conversations.`;
}

/** Short form for a closed section header. */
function messagesShort(unread: number | undefined): string {
  if (unread === undefined) return "Unread count unavailable";
  if (unread === 0) return "No unread messages";
  return `${unread} unread`;
}

/**
 * Tenant Home — Figma triad Mobile `2024:1576` · Tablet `2024:1509` · Desktop `2017:2`.
 * Live: unit/property/address, open WO count, documents summary, rent from scoped
 * RentCharges, unread messages (the Messages tab badge source).
 * Mocked with TODO(data-gap): support contact, property manager, pay processors.
 *
 * Phone (<768px, mobile home redesign): greeting + "Updated" time, two KPI
 * tiles (Balance due, Open requests), Request maintenance / View ledger, then
 * Rent & payments and Maintenance as plain open cards (short). Only Updates &
 * documents, Your home and Support collapse (closed by default); the Support
 * header keeps the urgent-help line visible while closed. Tablet and desktop
 * keep the original layout.
 */
export function TenantHomePage({ navigate }: { navigate: (to: string) => void }) {
  const { getTenantHomeContext, listWorkOrders, setError } = useApp();
  const isPhone = useMediaQuery("(max-width: 767px)");
  const unread = useInboxUnread({ enabled: true, role: "tenant" });
  const [home, setHome] = useState<TenantHomeContext | null>(null);
  const [orders, setOrders] = useState<WorkOrder[]>([]);
  const [docCount, setDocCount] = useState(0);
  const [rent, setRent] = useState<RentSummary | null>(null);
  const [rentLoading, setRentLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  /** When Home's own data last loaded successfully ("Updated X min ago"). */
  const [loadedAt, setLoadedAt] = useState<Date | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLoadError(null);
      setRent(null);
      setRentLoading(false);
      try {
        const [ctx, woList] = await Promise.all([
          getTenantHomeContext(),
          listWorkOrders({ open_only: true, skip_staff_notes: true }),
        ]);
        if (cancelled) return;
        setHome(ctx);
        setOrders(woList);

        if (ctx?.property_id == null) {
          setDocCount(0);
        } else {
          const count = await countPropertyDocuments(ctx.property_id);
          if (!cancelled) setDocCount(count);
        }
        if (!cancelled) setLoadedAt(new Date());

        // Rent is loaded separately so a ledger failure does not blank Home.
        if (ctx?.tenant_id != null) {
          if (!cancelled) setRentLoading(true);
          void (async () => {
            try {
              const charges = await listChargesForTenantLeases(ctx.tenant_id);
              if (!cancelled) setRent(summarizeRent(charges));
            } catch {
              if (!cancelled) setRent(RENT_UNAVAILABLE);
            } finally {
              if (!cancelled) setRentLoading(false);
            }
          })();
        } else if (!cancelled) {
          setRent(RENT_UNAVAILABLE);
          setRentLoading(false);
        }
      } catch (err) {
        if (!cancelled) {
          const message = (err as Error).message;
          setLoadError(message);
          setError(message);
          setRentLoading(false);
        }
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [getTenantHomeContext, listWorkOrders, setError, reloadKey]);

  const placeLabel = useMemo(
    () => unitPropertyLabel(home?.unit_label, home?.property_name),
    [home],
  );
  const propertyName = home?.property_name?.trim() || "Your home";
  const unitLabel = home?.unit_label?.trim() || null;
  const openCount = useMemo(() => orders.filter(isOpenRequest).length, [orders]);
  const hasUnit = home?.unit_id != null;

  // Live unread conversations — the same hook and rule as the Messages tab badge.
  const messagesSummary = messagesSummaryText(unread);

  // TODO(data-gap): No dedicated support-contact field — mock until Settings/staff proposal.
  // TODO(data-gap): Property manager not in home context join — unwired, not blank contact fields.
  const propertyManagerLabel = "Manager contact is not available in the portal yet.";

  const addressLabel = home?.property_address?.trim() || "Address not provided";

  const welcomeSub =
    hasUnit && home?.property_name
      ? undefined
      : "Your portal for rent, requests, and documents.";

  const maintenanceLabel =
    openCount === 0
      ? "No open requests"
      : openCount === 1
        ? "1 open request"
        : `${openCount} open requests`;

  const documentsSummary =
    docCount === 0
      ? "No documents shared for this property yet."
      : docCount === 1
        ? "1 document shared for this property."
        : `${docCount} documents shared for this property.`;

  const desktopContent = (
    <div className="space-y-6">
      <header className="space-y-1">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Your space, at a glance
        </p>
        <h2 className="text-2xl font-semibold leading-8 tracking-[-0.01em] text-foreground md:text-[2.125rem] md:leading-[2.625rem]">
          Welcome home.
        </h2>
        <p className="text-sm leading-[1.375rem] text-muted-foreground">
          <span className="lg:hidden">
            {welcomeSub ?? `Life at ${propertyName}, made simple.`}
          </span>
          <span className="hidden lg:inline">
            {welcomeSub ?? `Everything you need for life at ${propertyName}.`}
          </span>
        </p>
      </header>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(16rem,22rem)] lg:items-start">
        <div className="space-y-6">
          <PropertyCard
            propertyName={propertyName}
            unitLabel={unitLabel}
            addressLabel={addressLabel}
            propertyManagerLabel={propertyManagerLabel}
          />

          <div className="grid gap-6 md:grid-cols-2 lg:hidden">
            <RentCard
              rent={rent}
              loading={rentLoading}
              onPay={() => navigate("/payments")}
              onLedger={() => navigate("/payments/ledger")}
            />
            <MaintenanceCard
              label={maintenanceLabel}
              onRequest={() => setSubmitOpen(true)}
              stretch
            />
          </div>

          <div className="lg:hidden">
            <SupportCard />
          </div>

          <UpdatesCard
            messagesSummary={messagesSummary}
            documentsSummary={documentsSummary}
            onMessages={() => navigate("/messages")}
            onDocuments={() => navigate("/documents")}
          />

          <p className="hidden text-xs leading-[1.125rem] text-muted-foreground lg:block">
            Your unit. Your conversations. Your documents.
          </p>
        </div>

        <aside className="hidden space-y-6 lg:block">
          <RentCard
            rent={rent}
            loading={rentLoading}
            onPay={() => navigate("/payments")}
            onLedger={() => navigate("/payments/ledger")}
          />
          <MaintenanceCard
            label={maintenanceLabel}
            onRequest={() => setSubmitOpen(true)}
          />
          <SupportCard />
        </aside>
      </div>
    </div>
  );

  return (
    <PageShell title="Home" meta={hasUnit ? placeLabel : "No unit linked"} width="max-w-6xl">
      {loading ? (
        <div className="space-y-3" aria-busy="true" aria-label="Loading home">
          <SkeletonRow />
          <SkeletonRow />
          <SkeletonRow />
          <SkeletonRow />
        </div>
      ) : loadError ? (
        <ErrorRetry message={loadError} onRetry={() => setReloadKey((k) => k + 1)} />
      ) : !hasUnit ? (
        <div className="rounded-lg border border-warning/30 bg-warning-tint px-4 py-4">
          <p className="text-sm font-semibold text-warning">No unit linked yet</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Ask your property manager to link your account to a unit. You can still open
            Documents once a property is available.
          </p>
        </div>
      ) : isPhone ? (
        <PhoneHome
          navigate={navigate}
          loadedAt={loadedAt}
          rent={rent}
          rentLoading={rentLoading}
          orders={orders}
          openCount={openCount}
          unread={unread}
          docCount={docCount}
          documentsSummary={documentsSummary}
          messagesSummary={messagesSummary}
          propertyName={propertyName}
          unitLabel={unitLabel}
          addressLabel={addressLabel}
          propertyManagerLabel={propertyManagerLabel}
          onRequest={() => setSubmitOpen(true)}
        />
      ) : (
        desktopContent
      )}

      <TenantSubmitDialog
        open={submitOpen}
        onOpenChange={setSubmitOpen}
        onSaved={() => {
          setSubmitOpen(false);
          setReloadKey((k) => k + 1);
        }}
      />
    </PageShell>
  );
}

/**
 * Phone layout (<768px). The page band above already names the unit and
 * property ("Unit 1A · Maple Court"), so the greeting stays one line plus the
 * "Updated" time. `-mx-2` turns PageShell's 24px padding into the 16px
 * mobile gutter.
 */
function PhoneHome({
  navigate,
  loadedAt,
  rent,
  rentLoading,
  orders,
  openCount,
  unread,
  docCount,
  documentsSummary,
  messagesSummary,
  propertyName,
  unitLabel,
  addressLabel,
  propertyManagerLabel,
  onRequest,
}: {
  navigate: (to: string) => void;
  loadedAt: Date | null;
  rent: RentSummary | null;
  rentLoading: boolean;
  orders: WorkOrder[];
  openCount: number;
  unread: number | undefined;
  docCount: number;
  documentsSummary: string;
  messagesSummary: string;
  propertyName: string;
  unitLabel: string | null;
  addressLabel: string;
  propertyManagerLabel: string;
  onRequest: () => void;
}) {
  const tiles = [balanceKpi(rent, rentLoading), openRequestsKpi(orders)];
  const previews = requestPreviews(orders);
  const emergencyCount = orders.filter((o) => isOpenRequest(o) && o.priority === "urgent").length;
  const docsShort =
    docCount === 0 ? "No documents yet" : docCount === 1 ? "1 document" : `${docCount} documents`;
  const officePhone = SUPPORT_CONTACT.officePhone;

  return (
    <div className="-mx-2 flex flex-col gap-4">
      <header className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
        <h2 className="text-xl font-semibold leading-7 tracking-[-0.01em] text-foreground">
          Welcome home.
        </h2>
        <UpdatedAgo at={loadedAt} />
      </header>

      <CompactKpiGrid tiles={tiles} onNavigate={navigate} label="Your home at a glance" />

      <div className="grid grid-cols-2 gap-2">
        {/* Labels wrap at 320px and large text rather than overflow. */}
        <Button
          variant="brand"
          className="h-auto min-h-11 min-w-0 whitespace-normal px-3 py-2 text-center leading-[1.125rem]"
          onClick={onRequest}
        >
          Request maintenance
        </Button>
        <Button
          variant="secondary"
          className="h-auto min-h-11 min-w-0 whitespace-normal px-3 py-2 text-center leading-[1.125rem]"
          onClick={() => navigate("/payments/ledger")}
        >
          View ledger
        </Button>
      </div>

      <CollapsibleSection
        page={PAGE_KEY}
        sectionId="rent"
        title="Rent & payments"
        status={rentStatus(rent)}
        defaultOpen
        collapsible={false}
        aria-busy={rentLoading || undefined}
      >
        <RentDetails rent={rent} loading={rentLoading} />
        <Button
          variant="secondary"
          className="h-11 min-h-11 w-full"
          onClick={() => navigate("/payments")}
        >
          Pay rent · preview
        </Button>
        <p className="text-xs leading-[1.125rem] text-muted-foreground">
          Demo view · no live payments. Online payment is not available yet.
        </p>
      </CollapsibleSection>

      <CollapsibleSection
        page={PAGE_KEY}
        sectionId="maintenance"
        title="Maintenance"
        count={openCount}
        status={
          emergencyCount > 0 ? { tone: "urgent", label: `${emergencyCount} emergency` } : null
        }
        defaultOpen
        collapsible={false}
      >
        {previews.length === 0 ? (
          <p className="text-sm leading-[1.375rem] text-muted-foreground">
            No open requests. Use Request maintenance if something needs fixing.
          </p>
        ) : (
          <ul className="flex flex-col divide-y divide-border" aria-label="Active requests">
            {previews.map((o) => (
              <li key={o.id} className="py-1 first:pt-0 last:pb-0">
                <RequestPreviewLink order={o} navigate={navigate} />
              </li>
            ))}
          </ul>
        )}
        {openCount > previews.length ? (
          <ShowAllLink
            total={openCount}
            label={`Show all ${openCount} open requests`}
            href="/maintenance"
            onNavigate={navigate}
          />
        ) : null}
      </CollapsibleSection>

      <CollapsibleSection
        page={PAGE_KEY}
        sectionId="updates"
        title="Updates & documents"
        summary={
          unread && unread > 0 ? `Messages · ${docsShort}` : `${messagesShort(unread)} · ${docsShort}`
        }
        status={unread && unread > 0 ? { tone: "info", label: `${unread} unread` } : null}
        defaultOpen={false}
      >
        <UpdatesRows
          messagesSummary={messagesSummary}
          documentsSummary={documentsSummary}
          onMessages={() => navigate("/messages")}
          onDocuments={() => navigate("/documents")}
        />
      </CollapsibleSection>

      <CollapsibleSection
        page={PAGE_KEY}
        sectionId="your-home"
        title="Your home"
        summary={addressLabel}
        defaultOpen={false}
      >
        <PropertyCard
          embedded
          propertyName={propertyName}
          unitLabel={unitLabel}
          addressLabel={addressLabel}
          propertyManagerLabel={propertyManagerLabel}
        />
      </CollapsibleSection>

      <CollapsibleSection
        page={PAGE_KEY}
        sectionId="support"
        title="Support"
        summary="Urgent repair? Call the office, don't wait for a portal reply. Immediate danger? Call emergency services first."
        action={
          officePhone.configured && officePhone.href ? (
            <a
              href={officePhone.href}
              className="inline-flex min-h-11 items-center rounded-sm px-1 text-sm font-medium text-brand-text underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              Call office
            </a>
          ) : null
        }
        defaultOpen={false}
      >
        <SupportBody />
      </CollapsibleSection>
    </div>
  );
}

/**
 * One active request on the phone Maintenance card: title, request number,
 * status chip with next step. The whole row is one link to the request page
 * (`?from=/home`, so its back link returns here).
 */
function RequestPreviewLink({
  order,
  navigate,
}: {
  order: WorkOrder;
  navigate: (to: string) => void;
}) {
  const href = withFrom(`/maintenance/${order.id}`);
  const number = order.request_number?.trim();
  const context = [
    number ? (number.startsWith("#") ? number : `#${number}`) : null,
    order.category || null,
    order.priority === "urgent" ? "Emergency" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <a
      href={href}
      onClick={(event) => {
        if (event.defaultPrevented || event.button !== 0) return;
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        navigate(href);
      }}
      className="-mx-2 flex min-h-11 min-w-0 flex-col gap-1 rounded-sm px-2 py-2 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <span className="lg-body-medium break-words text-foreground">{order.title}</span>
      {context ? (
        <span
          className={cn(
            "lg-caption text-muted-foreground",
            order.priority === "urgent" && "text-destructive",
          )}
        >
          {context}
        </span>
      ) : null}
      <StatusChip status={toRequestStatus(order)} nextStep={requestNextStep(order)} />
    </a>
  );
}

/** Balance + due date + payment status, in words (shared by phone and desktop). */
function RentDetails({ rent, loading }: { rent: RentSummary | null; loading: boolean }) {
  const summary = rent ?? RENT_UNAVAILABLE;
  if (loading) {
    return (
      <div className="space-y-3" aria-label="Loading rent summary">
        <SkeletonRow />
        <SkeletonRow />
      </div>
    );
  }
  return (
    <div>
      <p className="text-2xl font-semibold leading-8 text-foreground">{summary.balanceLabel}</p>
      <dl className="mt-2 space-y-1">
        <div className="flex justify-between gap-3 text-sm leading-[1.375rem]">
          <dt className="text-muted-foreground">Due date</dt>
          <dd className="font-medium text-foreground">{summary.dueLabel}</dd>
        </div>
        <div className="flex justify-between gap-3 text-sm leading-[1.375rem]">
          <dt className="text-muted-foreground">Payment status</dt>
          <dd
            className={cn(
              "font-medium text-foreground",
              summary.state === "past_due" && "text-destructive",
            )}
          >
            {summary.hasCharges ? summary.statusLabel : "Not connected"}
          </dd>
        </div>
      </dl>
    </div>
  );
}

function PropertyCard({
  propertyName,
  unitLabel,
  addressLabel,
  propertyManagerLabel,
  embedded = false,
}: {
  propertyName: string;
  unitLabel: string | null;
  addressLabel: string;
  propertyManagerLabel: string;
  /** Inside the phone "Your home" section: no outer card, no eyebrow. */
  embedded?: boolean;
}) {
  return (
    <section
      className={cn(
        "overflow-hidden",
        embedded ? "rounded-md" : "rounded-lg border border-border bg-card",
      )}
    >
      <div
        className={cn(
          "relative aspect-[1376/768] max-h-60 w-full overflow-hidden bg-muted md:max-h-[14.75rem]",
          embedded && "rounded-md",
        )}
      >
        <img src={illustrativePhoto} alt="" className="size-full object-cover" />
        <div className="absolute bottom-3 left-3 rounded-sm bg-card px-2.5 py-1.5">
          <p className="text-xs leading-[1.125rem] text-foreground">
            Illustrative photo · actual photo needed
          </p>
        </div>
      </div>
      <div className={cn("space-y-3", embedded ? "pt-4" : "px-5 py-5")}>
        {embedded ? null : (
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
            Your home
          </p>
        )}
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h3
            className={cn(
              "font-semibold text-foreground",
              embedded ? "text-lg leading-[1.625rem]" : "text-2xl leading-8",
            )}
          >
            {propertyName}
          </h3>
          {unitLabel ? (
            <span className="inline-flex h-7 items-center rounded-sm bg-muted px-2.5 text-xs text-foreground">
              {unitLabel.startsWith("Unit") ? unitLabel : `Unit ${unitLabel}`}
            </span>
          ) : null}
        </div>
        <p className="text-sm leading-[1.375rem] text-muted-foreground">{addressLabel}</p>
        <div className="border-t border-border pt-4">
          <div className="flex flex-col gap-1 md:flex-row md:items-baseline md:justify-between md:gap-4">
            <p className="text-sm font-medium leading-[1.375rem] text-foreground">
              Property manager
            </p>
            <p className="text-sm leading-[1.375rem] text-muted-foreground md:text-right">
              {propertyManagerLabel}
            </p>
          </div>
        </div>
      </div>
    </section>
  );
}

function RentCard({
  rent,
  loading,
  onPay,
  onLedger,
}: {
  rent: RentSummary | null;
  loading: boolean;
  onPay: () => void;
  onLedger: () => void;
}) {
  const summary = rent ?? RENT_UNAVAILABLE;
  return (
    <section
      className="flex flex-col rounded-lg border border-border bg-card px-5 py-5"
      aria-busy={loading || undefined}
      aria-label={loading ? "Loading rent summary" : undefined}
    >
      <h3 className="text-lg font-semibold leading-[1.625rem] text-foreground">
        Rent &amp; payments
      </h3>
      {loading ? (
        <div className="mt-3 space-y-3">
          <SkeletonRow />
          <SkeletonRow />
        </div>
      ) : (
        <>
          <p className="mt-2 text-2xl font-semibold leading-8 text-foreground">
            {summary.balanceLabel}
          </p>
          <dl className="mt-3 space-y-1">
            <div className="flex justify-between gap-3 text-sm leading-[1.375rem]">
              <dt className="text-muted-foreground">Due date</dt>
              <dd className="font-medium text-foreground">{summary.dueLabel}</dd>
            </div>
            <div className="flex justify-between gap-3 text-sm leading-[1.375rem]">
              <dt className="text-muted-foreground">Payment status</dt>
              <dd className="font-medium text-foreground">
                {/* TODO(data-gap): No Stripe/Plaid/Zelle processors — ledger status when charges exist. */}
                {summary.hasCharges ? summary.statusLabel : "Not connected"}
              </dd>
            </div>
          </dl>
        </>
      )}
      <div className="mt-4 flex gap-2">
        <Button variant="brand" className="h-11 min-h-11 flex-1" onClick={onPay}>
          Pay rent · preview
        </Button>
        <Button variant="secondary" className="h-11 min-h-11 flex-1" onClick={onLedger}>
          View ledger
        </Button>
      </div>
      <p className="mt-3 text-xs leading-[1.125rem] text-muted-foreground">
        Demo views · no live payments.
      </p>
    </section>
  );
}

function MaintenanceCard({
  label,
  onRequest,
  stretch = false,
}: {
  label: string;
  onRequest: () => void;
  stretch?: boolean;
}) {
  return (
    <section
      className={cn(
        "flex flex-col rounded-lg border border-border bg-card px-5 py-5",
        stretch && "md:min-h-[15.375rem]",
      )}
    >
      <h3 className="text-lg font-semibold leading-[1.625rem] text-foreground">Maintenance</h3>
      <p className="mt-2 text-sm leading-[1.375rem] text-muted-foreground">{label}</p>
      <div className={cn("mt-4", stretch && "md:mt-auto")}>
        <Button variant="brand" className="h-11 min-h-11 w-full" onClick={onRequest}>
          Request maintenance
        </Button>
      </div>
    </section>
  );
}

function UpdatesCard({
  messagesSummary,
  documentsSummary,
  onMessages,
  onDocuments,
}: {
  messagesSummary: string;
  documentsSummary: string;
  onMessages: () => void;
  onDocuments: () => void;
}) {
  return (
    <section className="rounded-lg border border-border bg-card px-5 py-5">
      <h3 className="text-lg font-semibold leading-[1.625rem] text-foreground">
        Your latest updates
      </h3>
      <UpdatesRows
        className="mt-4"
        messagesSummary={messagesSummary}
        documentsSummary={documentsSummary}
        onMessages={onMessages}
        onDocuments={onDocuments}
      />
    </section>
  );
}

/** Messages + Lease & documents rows (desktop card and phone section). */
function UpdatesRows({
  messagesSummary,
  documentsSummary,
  onMessages,
  onDocuments,
  className,
}: {
  messagesSummary: string;
  documentsSummary: string;
  onMessages: () => void;
  onDocuments: () => void;
  className?: string;
}) {
  return (
    <div className={cn("space-y-4", className)}>
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium leading-[1.375rem] text-foreground">Messages</p>
          <p className="text-sm leading-[1.375rem] text-muted-foreground">{messagesSummary}</p>
        </div>
        <Button
          variant="secondary"
          className="h-11 min-h-11 w-full shrink-0 md:w-[10.75rem]"
          onClick={onMessages}
        >
          Open messages
        </Button>
      </div>
      <div className="border-t border-border" />
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium leading-[1.375rem] text-foreground">
            Lease &amp; documents
          </p>
          <p className="text-sm leading-[1.375rem] text-muted-foreground">{documentsSummary}</p>
        </div>
        <Button
          variant="secondary"
          className="h-11 min-h-11 w-full shrink-0 md:w-[10.75rem]"
          onClick={onDocuments}
        >
          Open documents
        </Button>
      </div>
    </div>
  );
}

function SupportCard() {
  return (
    <section className="rounded-lg border border-border bg-muted px-5 py-5">
      <h3 className="text-lg font-semibold leading-[1.625rem] text-foreground">
        A little help, when you need it.
      </h3>
      <SupportBody className="mt-4" />
    </section>
  );
}

/** Support contact lines + the emergency sentence (desktop card and phone section). */
function SupportBody({ className }: { className?: string }) {
  return (
    <div className={cn("space-y-1", className)}>
      <p className="text-sm font-medium leading-[1.375rem] text-foreground">
        Landlord Gopher support
      </p>
      <SupportContactNotice variant="list" />
      <p className="pt-2 text-sm leading-[1.375rem] text-muted-foreground">
        {EMERGENCY_LINE} For an urgent repair, call rather than waiting for a portal reply.
      </p>
    </div>
  );
}
