import { useEffect, useMemo, useState } from "react";
import { useApp } from "@/context";
import { Button } from "@/components/ui/button";
import { PageShell } from "@/components/page-shell";
import { ErrorRetry, SkeletonRow, SupportContactNotice } from "@/components/patterns";
import { CollapsibleSection, SectionStatusChip, ShowAllLink } from "@/components/patterns/collapsible-section";
import { CompactKpiGrid } from "@/components/patterns/compact-kpi-grid";
import { UpdatedAgo } from "@/components/patterns/updated-ago";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useViewerScope } from "@/hooks/use-viewer-scope";
import { EMERGENCY_LINE } from "@/components/patterns/support-contact-notice";
import { TenantSubmitDialog } from "@/components/maintenance/tenant-submit-dialog";
import { withFrom } from "@/lib/back-link";
import {
  countPropertyDocuments,
  listChargesForTenantLeases,
} from "@/lib/data";
import { isOpenRequest, unitPropertyLabel, toRequestStatus, requestNextStep } from "@/lib/request-status";
import { useSupportContact } from "@/hooks/use-support-contact";
import { cn, formatDate, formatMoney, toIsoDate } from "@/lib/utils";
import type { RentCharge, TenantHomeContext, WorkOrder } from "@/types";
import illustrativePhoto from "@/assets/tenant-home-illustrative.jpg";

type RentSummary = {
  balanceLabel: string;
  dueLabel: string;
  statusLabel: string;
  hasCharges: boolean;
};

const RENT_UNAVAILABLE: RentSummary = {
  balanceLabel: "Balance unavailable",
  dueLabel: "Not available",
  statusLabel: "Not connected",
  hasCharges: false,
};

function summarizeRent(charges: RentCharge[]): RentSummary {
  const open = charges.filter((c) => c.status !== "paid" && c.status !== "waived");
  if (open.length === 0) {
    if (charges.length === 0) return RENT_UNAVAILABLE;
    return {
      balanceLabel: formatMoney(0),
      dueLabel: "—",
      statusLabel: "Paid",
      hasCharges: true,
    };
  }

  const today = toIsoDate(new Date());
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
    statusLabel: overdue ? "Overdue" : partial ? "Partially Paid" : "Unpaid",
    hasCharges: true,
  };
}

/**
 * Tenant Home — Figma triad Mobile `2024:1576` · Tablet `2024:1509` · Desktop `2017:2`.
 * Live: unit/property/address, open WO count, documents summary, rent from scoped RentCharges.
 * Mocked with TODO(data-gap): messages inbox, support contact, property manager, pay processors.
 */
export function TenantHomePage({ navigate }: { navigate: (to: string) => void }) {
  const isPhone = useMediaQuery("(max-width: 767px)");
  const { unreadMessages } = useViewerScope();
  const { getTenantHomeContext, listWorkOrders, setError } = useApp();
  const [home, setHome] = useState<TenantHomeContext | null>(null);
  const [orders, setOrders] = useState<WorkOrder[]>([]);
  const [docCount, setDocCount] = useState(0);
  const [rent, setRent] = useState<RentSummary | null>(null);
  const [rentLoading, setRentLoading] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitOpen, setSubmitOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);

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

        // "Updated" covers the whole Home, rent included: stamp only once the
        // ledger has loaded (or when there is no lease to load). After a
        // ledger failure the last full load's time stays.
        // Rent is loaded separately so a ledger failure does not blank Home.
        if (ctx?.tenant_id != null) {
          if (!cancelled) setRentLoading(true);
          void (async () => {
            try {
              const charges = await listChargesForTenantLeases(ctx.tenant_id);
              if (!cancelled) {
                setRent(summarizeRent(charges));
                setUpdatedAt(Date.now());
              }
            } catch {
              if (!cancelled) setRent(RENT_UNAVAILABLE);
            } finally {
              if (!cancelled) setRentLoading(false);
            }
          })();
        } else if (!cancelled) {
          setRent(RENT_UNAVAILABLE);
          setRentLoading(false);
          setUpdatedAt(Date.now());
        }

        // The document count needs only ctx, like the rent read, so it runs alongside it.
        // Home's reads are then two steps deep (context, then count + rent), not three.
        if (ctx?.property_id == null) {
          setDocCount(0);
        } else {
          const count = await countPropertyDocuments(ctx.property_id);
          if (!cancelled) setDocCount(count);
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

  // The same live source as the shell's Messages badge. Never infer unread from requests.
  const messagesSummary = unreadMessages === undefined ? "Message count unavailable"
    : unreadMessages === 0 ? "No unread conversations" : `${unreadMessages} unread conversation${unreadMessages === 1 ? "" : "s"}`;

  // TODO(data-gap): No dedicated support-contact field — mock until Settings/staff proposal.
  // TODO(data-gap): Property manager not in home context join — unwired, not blank contact fields.
  const propertyManagerLabel = "Contact details are not available in the portal yet.";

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

  return (
    <PageShell title="Home" meta={hasUnit ? placeLabel : "No unit linked"} width="max-w-6xl" compactMobile>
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
            Ask the Landlord Gopher Team to link your account to a unit. You can still open
            Documents once a property is available.
          </p>
        </div>
      ) : isPhone ? (
        <TenantMobileHome propertyName={propertyName} unitLabel={unitLabel} addressLabel={addressLabel}
          propertyManagerLabel={propertyManagerLabel} rent={rent} rentLoading={rentLoading}
          orders={orders} openCount={openCount} docCount={docCount} updatedAt={updatedAt}
          unreadMessages={unreadMessages} messagesSummary={messagesSummary} documentsSummary={documentsSummary}
          onRequest={() => setSubmitOpen(true)} navigate={navigate} />
      ) : (
        <div className="space-y-6">
          <header className="space-y-1">
            <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              Your space, at a glance
            </p>
            <h2 className="lg-title text-foreground">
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

function TenantMobileHome({ propertyName, unitLabel, addressLabel, propertyManagerLabel,
  rent, rentLoading, orders, openCount, docCount, updatedAt, unreadMessages,
  messagesSummary, documentsSummary, onRequest, navigate }: {
  propertyName: string; unitLabel: string | null; addressLabel: string; propertyManagerLabel: string;
  rent: RentSummary | null; rentLoading: boolean; orders: WorkOrder[]; openCount: number;
  docCount: number; updatedAt: number | null; unreadMessages: number | undefined;
  messagesSummary: string; documentsSummary: string; onRequest: () => void; navigate: (href: string) => void;
}) {
  const officePhone = useSupportContact().officePhone;
  const summary = rent ?? RENT_UNAVAILABLE;
  const active = [...orders].filter(isOpenRequest).sort((a, b) => {
    const priority = { urgent: 4, high: 3, normal: 2, low: 1 };
    return (priority[b.priority] ?? 0) - (priority[a.priority] ?? 0) || b.created_at.localeCompare(a.created_at);
  }).slice(0, 2);
  return <div className="space-y-4">
    <header className="space-y-1">
      <h2 className="lg-title">Welcome home.</h2>
      <UpdatedAgo updatedAt={updatedAt} />
    </header>
    <PropertyCard propertyName={propertyName} unitLabel={unitLabel} addressLabel={addressLabel} propertyManagerLabel={propertyManagerLabel} />
    <CompactKpiGrid label="Your home at a glance" onNavigate={navigate} tiles={[
      { id: "balance", label: "Outstanding Rent", value: rentLoading ? "…" : summary.hasCharges ? summary.balanceLabel : "Unavailable",
        detail: rentLoading ? "Loading rent" : summary.hasCharges ? `${summary.statusLabel} · Due ${summary.dueLabel}` : "Rent not connected",
        href: "/payments/ledger", tone: summary.statusLabel === "Overdue" ? "danger" : "default" },
      { id: "requests", label: "Open Requests", value: openCount, detail: openCount ? "Track your repairs" : "All caught up", href: "/maintenance" },
    ]} />
    <div className="grid grid-cols-[1.25fr_1fr] gap-2">
      <Button variant="brand" className="min-h-11 whitespace-normal px-2" onClick={onRequest}>Request Maintenance</Button>
      <Button variant="secondary" className="min-h-11 whitespace-normal px-2" onClick={() => navigate("/payments/ledger")}>View Payment Ledger</Button>
    </div>
    <RentCard rent={rent} loading={rentLoading} onPay={() => navigate("/payments")} onLedger={() => navigate("/payments/ledger")} compact />
    <section aria-labelledby="tenant-maintenance-heading" className="rounded-lg border border-border bg-card p-3">
      <div className="flex items-center justify-between gap-2">
        <h2 id="tenant-maintenance-heading" className="lg-section">Maintenance</h2>
        <span className="text-xs text-muted-foreground">{openCount} open</span>
      </div>
      {active.length ? <ul className="divide-y divide-border">
        {active.map(order => {
          const href = withFrom(`/maintenance/${order.id}`);
          return <li key={order.id}>
            <a href={href} onClick={e => {
              if (e.defaultPrevented || e.button !== 0) return;
              if (!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey) { e.preventDefault(); navigate(href); }
            }} className="flex min-h-11 flex-col gap-1 rounded-sm py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="break-words text-sm font-medium">{order.title}</span>
              <span className="text-xs text-muted-foreground">{[toRequestStatus(order), requestNextStep(order)].filter(Boolean).join(" · ")}</span>
            </a>
          </li>;
        })}
      </ul> : <p className="py-3 text-sm text-muted-foreground">No open requests. We’re here when you need a repair.</p>}
      {openCount > 2 ? <ShowAllLink total={openCount} href="/maintenance" onNavigate={navigate} /> : null}
    </section>
    <CollapsibleSection sectionId="tenant-messages" title="Messages" summary={messagesSummary}
      status={unreadMessages ? <SectionStatusChip>{unreadMessages} unread</SectionStatusChip> : undefined}>
      <Button variant="secondary" className="min-h-11 w-full" onClick={() => navigate("/messages")}>Open messages</Button>
    </CollapsibleSection>
    <CollapsibleSection sectionId="tenant-documents" title="Documents" summary={`${docCount} shared document${docCount === 1 ? "" : "s"}`}>
      <p className="mb-3 text-sm text-muted-foreground">{documentsSummary}</p>
      <Button variant="secondary" className="min-h-11 w-full" onClick={() => navigate("/documents")}>Open documents</Button>
    </CollapsibleSection>
    <CollapsibleSection sectionId="tenant-support" title="Support"
      summary="Urgent Maintenance Help: call the Landlord Gopher Team, don't wait for a portal reply. Immediate danger? Call emergency services first."
      actions={officePhone.configured && officePhone.href ? (
        <a
          href={officePhone.href}
          className="inline-flex min-h-11 items-center rounded-sm px-1 text-sm font-medium text-brand-text underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Call the Landlord Gopher Team
        </a>
      ) : null}>
      <SupportContactNotice variant="list" />
      <p className="mt-3 text-xs text-muted-foreground">{EMERGENCY_LINE} For an urgent repair, call rather than waiting for a portal reply.</p>
    </CollapsibleSection>
  </div>;
}

function PropertyCard({
  propertyName,
  unitLabel,
  addressLabel,
  propertyManagerLabel,
}: {
  propertyName: string;
  unitLabel: string | null;
  addressLabel: string;
  propertyManagerLabel: string;
}) {
  return (
    <section className="overflow-hidden rounded-lg border border-border bg-card">
      <div className="relative aspect-[1376/768] max-h-60 w-full overflow-hidden bg-muted md:max-h-[14.75rem]">
        <img src={illustrativePhoto} alt="" className="size-full object-cover" />
        <div className="absolute bottom-3 left-3 rounded-sm bg-card px-2.5 py-1.5">
          <p className="text-xs leading-[1.125rem] text-foreground">
            Illustrative photo · actual photo needed
          </p>
        </div>
      </div>
      <div className="space-y-3 px-5 py-5">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          Your home
        </p>
        <div className="flex flex-wrap items-start justify-between gap-2">
          <h3 className="lg-title text-foreground">{propertyName}</h3>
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
              Landlord Gopher Team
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
  compact = false,
}: {
  rent: RentSummary | null;
  loading: boolean;
  onPay: () => void;
  onLedger: () => void;
  compact?: boolean;
}) {
  const summary = rent ?? RENT_UNAVAILABLE;
  return (
    <section
      className={cn("flex flex-col rounded-lg border border-border bg-card", compact ? "p-3" : "px-5 py-5")}
      aria-busy={loading || undefined}
      aria-label={loading ? "Loading rent summary" : undefined}
    >
      <h3 className="lg-section text-foreground">
        Rent &amp; Payments
      </h3>
      {loading ? (
        <div className="mt-3 space-y-3">
          <SkeletonRow />
          <SkeletonRow />
        </div>
      ) : (
        <>
          <p className="lg-stat mt-2 text-foreground">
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
        <Button variant="brand" className={cn("h-11 min-h-11 flex-1", compact && "h-auto min-w-0 whitespace-normal px-2 py-2")} onClick={onPay}>
          Preview Rent Payment
        </Button>
        <Button variant="secondary" className={cn("h-11 min-h-11 flex-1", compact && "h-auto min-w-0 whitespace-normal px-2 py-2")} onClick={onLedger}>
          View Payment Ledger
        </Button>
      </div>
      <p className="mt-3 text-xs leading-[1.125rem] text-muted-foreground">
        Preview only · No money is sent from the portal.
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
      <h3 className="lg-section text-foreground">Maintenance</h3>
      <p className="mt-2 text-sm leading-[1.375rem] text-muted-foreground">{label}</p>
      <div className={cn("mt-4", stretch && "md:mt-auto")}>
        <Button variant="brand" className="h-11 min-h-11 w-full" onClick={onRequest}>
          Request Maintenance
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
      <h3 className="lg-section text-foreground">
        Your latest updates
      </h3>
      <div className="mt-4 space-y-4">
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
    </section>
  );
}

function SupportCard() {
  return (
    <section className="rounded-lg border border-border bg-muted px-5 py-5">
      <h3 className="lg-section text-foreground">
        A little help, when you need it.
      </h3>
      <div className="mt-4 space-y-1">
        <p className="text-sm font-medium leading-[1.375rem] text-foreground">
          Landlord Gopher Team
        </p>
        <SupportContactNotice variant="list" />
        <p className="pt-2 text-sm leading-[1.375rem] text-muted-foreground">
          {EMERGENCY_LINE} For an urgent repair, call rather than waiting for a portal reply.
        </p>
      </div>
    </section>
  );
}
