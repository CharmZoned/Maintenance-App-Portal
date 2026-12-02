import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { Building2, ChevronRight } from "lucide-react";
import { SupportContactNotice } from "@/components/patterns/support-contact-notice";
import { useApp } from "@/context";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useViewerScope } from "@/hooks/use-viewer-scope";
import { CollapsibleSection, SectionStatusChip, ShowAllLink } from "@/components/patterns/collapsible-section";
import { CompactKpiGrid } from "@/components/patterns/compact-kpi-grid";
import { UpdatedAgo } from "@/components/patterns/updated-ago";
import { useShellChrome } from "@/components/chrome/shell-chrome-context";
import {
  LandlordDocumentRow,
  downloadLandlordDocument,
  LandlordPortalTitle,
} from "@/components/landlord";
import { PageShell } from "@/components/page-shell";
import { ErrorRetry } from "@/components/patterns";
import { StatusChip } from "@/components/patterns/status-chip";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { billedYearStart, type BilledRow } from "@/lib/billed-spend";
import { listBilledRequests } from "@/lib/data";
import { loadInbox, type InboxConversation } from "@/lib/inbox";
import { officeMessageHref } from "@/lib/messages";
import { supabase } from "@/lib/supabase";
import { cn } from "@/lib/utils";
import type {
  Lease,
  PropertyDocument,
  RentCharge,
  Unit,
  WorkOrder,
} from "@/types";
import {
  ACTIVITY_CAP,
  buildReadyHome,
  currentPeriodFrom,
  firstName,
  greetingTitle,
  portfolioSubtitle,
  type ActivityItemModel,
  type AttentionItem,
  type MaintenanceRowModel,
  type PendingPayment,
  type PropertyCardModel,
  type ReadyHomeModel,
  type RentCardModel,
  type ThreadRowModel,
} from "./landlord-home-model";
import {
  ActivityCard,
  AttentionCard,
  Bone,
  BoneCard,
  go,
  HomeIntro,
  MaintenanceCard,
  MessagesCard,
  PhoneActions,
  PropertiesSection,
  RentCard,
  SupportCard,
} from "./landlord-home-cards";

export {
  buildReadyHome,
  greetingTitle,
  portfolioSubtitle,
  type ActivityItemModel,
  type AttentionItem,
  type MaintenanceRowModel,
  type PropertyCardModel,
  type ReadyHomeModel,
  type RentCardModel,
  type ThreadRowModel,
};

/**
 * Landlord home (Figma "001 - Landlord Pages", LH — Landlord Home).
 *
 * Portfolio edits stay on the staff shell. D1/LP-B1 adds "Report an issue"
 * (navigates to `/maintenance/new`). Shared patterns: intro, property heading,
 * day labels, document rows.
 *
 * TODO(data-gap): no support-contact record and no property photo column.
 * TODO(data-gap): no document-share event for this read-only role, so the
 * success banner (document shared) has nothing live to show.
 * Messages: office thread plus request conversations, read with the shared
 * inbox rule — so this card, the Messages badge and the Messages page show
 * one number.
 */

type Bundle = {
  orders: WorkOrder[] | null;
  /** Requests completed this year, with prices, for the Billed line. */
  billed: BilledRow[] | null;
  charges: RentCharge[] | null;
  leases: Lease[] | null;
  units: Unit[] | null;
  documents: PropertyDocument[] | null;
  pending: PendingPayment[] | null;
  marketed: Map<number, boolean> | null;
  inbox: InboxConversation[] | null;
  userId: string | null;
};

export function LandlordHomePage({ navigate }: { navigate: (to: string) => void }) {
  const {
    properties,
    loading: portfolioLoading,
    error: portfolioError,
    listWorkOrders,
    listCharges,
    listLeases,
    listPropertyDocuments,
    getPropertyDocumentDownloadUrl,
    setError,
    refreshLookups,
    canCreateWorkOrders,
  } = useApp();
  const chrome = useShellChrome();
  const [bundle, setBundle] = useState<Bundle | null>(null);
  const [bundleLoading, setBundleLoading] = useState(true);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);

  const propertyKey = properties.map((property) => property.id).join(",");
  const now = useMemo(() => new Date(), [propertyKey, reloadKey, portfolioLoading]);
  const name = firstName(chrome?.displayName, chrome?.email ?? "");

  useEffect(() => {
    if (portfolioLoading) return;
    if (properties.length === 0) {
      setBundle(null);
      setBundleLoading(false);
      return;
    }
    let cancelled = false;
    setBundleLoading(true);
    (async () => {
      const period = currentPeriodFrom(now);
      // Open requests cover counts, attention, maintenance, and messages.
      // A short closed slice is enough for recent completions in activity.
      // Ended leases and the full unit graph are not used by these cards.
      const {
        data: { session },
      } = await supabase.auth.getSession();
      const userId = session?.user.id ?? null;
      // Billed spend needs every request completed this year, with its price.
      const [openOrders, recentClosed, billed, charges, leases, documents, pending, inbox] = await Promise.all([
        listWorkOrders({ open_only: true, skip_staff_notes: true }).then(
          (rows) => rows,
          () => null,
        ),
        listWorkOrders({ status: "closed", limit: ACTIVITY_CAP, skip_staff_notes: true }).then(
          (rows) => rows,
          () => null,
        ),
        listBilledRequests(billedYearStart(now)).then(
          (rows) => rows,
          () => null,
        ),
        listCharges(period).then(
          (rows) => rows,
          () => null,
        ),
        listLeases({ status: "active" }).then(
          (rows) => rows,
          () => null,
        ),
        listPropertyDocuments().then(
          (rows) => rows,
          () => null,
        ),
        loadPendingPayments(),
        loadInbox({ role: "landlord", userId }).then(
          (rows) => rows,
          () => null,
        ),
      ]);
      if (cancelled) return;
      setBundle({
        inbox,
        userId,
        orders: openOrders == null ? null : [...openOrders, ...(recentClosed ?? [])],
        billed,
        charges,
        leases,
        units: null,
        documents,
        pending,
        marketed: null,
      });
      // "Updated" means the numbers on screen are fresh. Only stamp a load in
      // which every read succeeded; after a partial failure the last full
      // load's time stays (or nothing shows), and each card says what failed.
      const reads = [openOrders, recentClosed, billed, charges, leases, documents, pending, inbox];
      if (reads.every((read) => read != null)) {
        setUpdatedAt(Date.now());
      }
      setBundleLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [
    portfolioLoading,
    propertyKey,
    reloadKey,
    now,
    properties.length,
    listWorkOrders,
    listCharges,
    listLeases,
    listPropertyDocuments,
  ]);

  const retry = () => {
    void refreshLookups();
    setReloadKey((key) => key + 1);
  };

  const download = async (documentId: number) => {
    const doc = bundle?.documents?.find((row) => row.id === documentId);
    if (!doc) return;
    try {
      setDownloadingId(doc.id);
      await downloadLandlordDocument(doc, getPropertyDocumentDownloadUrl);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDownloadingId(null);
    }
  };

  const greeting = greetingTitle(now, name);
  const onMessage = () => navigate(officeMessageHref());
  const canReport = canCreateWorkOrders && properties.length > 0;
  const onReport = canReport ? () => navigate("/maintenance/new") : undefined;
  const unitCount = properties.reduce((sum, property) => sum + (property.unit_count ?? 0), 0);

  let body: ReactNode;
  if (portfolioLoading) {
    body = <LoadingHome greeting={greeting} onMessage={onMessage} />;
  } else if (portfolioError && properties.length === 0) {
    body = (
      <ErrorHome
        greeting={greeting}
        subtitle={portfolioSubtitle("error", { properties: 0, units: 0 }, now)}
        onRetry={retry}
        onMessage={onMessage}
      />
    );
  } else if (properties.length === 0) {
    body = (
      <EmptyHome
        greeting={greeting}
        subtitle={portfolioSubtitle("empty", { properties: 0, units: 0 }, now)}
        onMessage={onMessage}
      />
    );
  } else if (bundle == null || bundleLoading) {
    body = (
      <LoadingHome
        greeting={greeting}
        subtitle={portfolioSubtitle("ready", { properties: properties.length, units: unitCount }, now)}
        onMessage={onMessage}
        onReport={onReport}
      />
    );
  } else {
    const model = buildReadyHome({
      now,
      name,
      properties,
      orders: bundle.orders,
      billed: bundle.billed,
      charges: bundle.charges,
      leases: bundle.leases,
      units: bundle.units,
      documents: bundle.documents,
      pending: bundle.pending,
      marketed: bundle.marketed,
      inbox: bundle.inbox,
      userId: bundle.userId,
    });
    body = (
      <ReadyHome
        model={model}
        updatedAt={updatedAt}
        navigate={navigate}
        onDownload={(id) => void download(id)}
        downloadingId={downloadingId}
        onRetry={retry}
        onReport={onReport}
        onMessage={onMessage}
      />
    );
  }

  return (
    <PageShell
      title={<LandlordPortalTitle crumb="Landlord portal / Home" />}
      width="max-w-none"
      titleIsPageHeading={false}
      compactMobile
    >
      {body}
    </PageShell>
  );
}

function LoadingHome({
  greeting,
  subtitle,
  onMessage,
  onReport,
}: {
  greeting: string;
  subtitle?: string;
  onMessage: () => void;
  onReport?: () => void;
}) {
  return (
    <div role="status" aria-busy="true" aria-label="Loading home" className="flex flex-col gap-6">
      <span className="sr-only">Loading home</span>
      <div>
        <HomeIntro greeting={greeting} subtitle={subtitle} onMessage={onMessage} onReport={onReport} />
        {subtitle ? null : <Bone className="mt-2 h-3.5 w-60" />}
      </div>
      <div aria-hidden className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {Array.from({ length: 4 }, (_, index) => (
          <div key={index} className="h-[124px] rounded-lg border border-border bg-card p-5 md:h-[132px]">
            <Bone className="h-3 w-20" />
            <Bone className="mt-3 h-8 w-14" />
            <Bone className="mt-3 h-2.5 w-28" />
          </div>
        ))}
      </div>
      <div aria-hidden className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <BoneCard rows={5} />
        <BoneCard rows={3} />
        <BoneCard rows={2} />
      </div>
    </div>
  );
}

function ErrorHome({
  greeting,
  subtitle,
  onRetry,
  onMessage,
}: {
  greeting: string;
  subtitle: string;
  onRetry: () => void;
  onMessage: () => void;
}) {
  return (
    <div className="flex flex-col gap-6">
      <HomeIntro greeting={greeting} subtitle={subtitle} onMessage={onMessage} />
      <div className="flex justify-center py-10">
        <ErrorRetry
          className="w-full max-w-[32.5rem]"
          message="We couldn't load your portfolio. Check your connection and try again. If it keeps happening, message Landlord Gopher."
          onRetry={onRetry}
        />
      </div>
    </div>
  );
}

function EmptyHome({
  greeting,
  subtitle,
  onMessage,
}: {
  greeting: string;
  subtitle: string;
  onMessage: () => void;
}) {
  return (
    <div className="flex flex-col gap-6">
      <HomeIntro greeting={greeting} subtitle={subtitle} onMessage={onMessage} />
      <section className="flex flex-col items-center px-4 py-8 text-center">
        <span className="flex size-14 items-center justify-center rounded-md bg-muted text-foreground">
          <Building2 className="size-7" strokeWidth={2} aria-hidden />
        </span>
        <h2 className="mt-4 lg-section text-foreground">No properties are linked to your account yet.</h2>
        <p className="mt-2 max-w-3xl lg-body text-muted-foreground">
          Landlord Gopher links your properties once your management agreement is set up. Message us and
          we&apos;ll get you connected.
        </p>
        <Button type="button" variant="brand" size="touch" className="mt-4 hidden md:inline-flex" onClick={onMessage}>
          Message Landlord Gopher
        </Button>
      </section>
    </div>
  );
}

export function ReadyHome({
  model,
  updatedAt = null,
  navigate,
  onDownload,
  downloadingId,
  onRetry,
  onReport,
  onMessage,
}: {
  model: ReadyHomeModel;
  updatedAt?: number | null;
  navigate: (to: string) => void;
  onDownload: (documentId: number) => void;
  downloadingId: number | null;
  onRetry: () => void;
  onReport?: () => void;
  onMessage?: () => void;
}) {
  const message = onMessage ?? (() => navigate(officeMessageHref()));
  const isPhone = useMediaQuery("(max-width: 767px)");
  if (isPhone) {
    return (
      <MobileReadyHome
        model={model}
        updatedAt={updatedAt}
        navigate={navigate}
        onDownload={onDownload}
        downloadingId={downloadingId}
        onRetry={onRetry}
        onReport={onReport}
        onMessage={message}
      />
    );
  }
  return (
    <div className="flex flex-col gap-6">
      <HomeIntro greeting={model.greeting} subtitle={model.subtitle} onMessage={message} onReport={onReport} />
      <ul aria-label="Portfolio" className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {model.kpis.map((tile) => (
          <li key={tile.id} className="min-w-0">
            <a
              {...go(navigate, tile.href)}
              className="flex h-full min-h-[124px] flex-col gap-1 rounded-lg border border-border bg-card px-4 py-5 transition-colors hover:border-ring focus-visible:border-ring md:min-h-[132px] md:px-6"
            >
              <span className="lg-body-medium text-muted-foreground">{tile.label}</span>
              <span className="lg-display text-foreground">{tile.value}</span>
              <span className="lg-caption text-muted-foreground">{tile.detail}</span>
            </a>
          </li>
        ))}
      </ul>

      <div className="grid grid-cols-1 gap-6 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_23rem] xl:items-start">
        <div className="contents xl:flex xl:min-w-0 xl:flex-col xl:gap-6">
          <AttentionCard
            className="order-1 md:col-span-2 xl:order-none"
            items={model.attention}
            total={model.attentionAll.length}
            partial={model.attentionPartial}
            navigate={navigate}
            onDownload={onDownload}
            downloadingId={downloadingId}
          />
          <PropertiesSection
            className="order-3 md:order-4 md:col-span-2 xl:order-none"
            properties={model.properties}
            navigate={navigate}
          />
          <ActivityCard
            className="order-6 md:order-7 md:col-span-2 xl:order-none"
            activity={model.activity}
            navigate={navigate}
            onRetry={onRetry}
          />
        </div>
        <div className="contents xl:flex xl:min-w-0 xl:flex-col xl:gap-6">
          <RentCard className="order-2 xl:order-none" rent={model.rent} onRetry={onRetry} navigate={navigate} />
          <MaintenanceCard
            className="order-4 md:order-3 xl:order-none"
            maintenance={model.maintenance}
            navigate={navigate}
            onRetry={onRetry}
          />
          <MessagesCard
            className="order-5 xl:order-none"
            messages={model.messages}
            navigate={navigate}
            onRetry={onRetry}
          />
          <SupportCard className="order-7 md:order-6 xl:order-none" onMessage={() => navigate(officeMessageHref())} />
        </div>
      </div>
    </div>
  );
}

/** Phone composition keeps the owner's first decision above the fold. */
export function MobileReadyHome({
  model,
  updatedAt,
  navigate,
  onDownload,
  downloadingId,
  onRetry,
  onReport,
  onMessage,
}: {
  model: ReadyHomeModel;
  updatedAt: number | null;
  navigate: (to: string) => void;
  onDownload: (id: number) => void;
  downloadingId: number | null;
  onRetry: () => void;
  onReport?: () => void;
  onMessage: () => void;
}) {
  const { unreadMessages } = useViewerScope();
  const [showAllAttention, setShowAllAttention] = useState(false);
  const attention = showAllAttention ? model.attentionAll : model.attentionAll.slice(0, 3);
  const occupancy = model.kpis.find((tile) => tile.id === "occupancy")!;
  const requests = model.kpis.find((tile) => tile.id === "requests")!;
  const retry = <Button type="button" variant="secondary" size="touch" onClick={onRetry}>Retry</Button>;
  const unavailable = (name: string) => <div className="space-y-2"><p className="text-sm text-muted-foreground">{name} couldn&apos;t be loaded.</p>{retry}</div>;
  const activity = model.activity.days.flatMap((day) => day.items);
  return <div className="space-y-3">
    <header className="space-y-1">
      <h1 className="text-xl font-semibold leading-7">{model.greeting}</h1>
      <p className="text-xs text-muted-foreground">{model.subtitle}</p>
      <UpdatedAgo updatedAt={updatedAt} />
    </header>
    <CompactKpiGrid label="Portfolio" onNavigate={navigate} tiles={[
      { id: "rent", label: "Rent collected", value: model.rent.unavailable ? "—" : `${model.rent.percent}%`, detail: model.rent.unavailable ? "Unavailable" : "This month", href: "/rent" },
      { ...occupancy, detail: occupancy.detail },
      { ...requests, detail: model.maintenance.unavailable ? "Unavailable" : model.maintenance.countLine },
      { id: "messages", label: "Unread messages", value: unreadMessages ?? "—", detail: unreadMessages === undefined ? "Unavailable" : "From your inbox", href: "/messages" },
    ]} />
    <PhoneActions onMessage={onMessage} onReport={onReport} />

    <CollapsibleSection sectionId="owner-attention" title="Needs your attention"
      count={model.attentionPartial ? undefined : model.attentionAll.length}
      defaultOpen={model.attentionAll.length > 0}
      status={model.attentionUrgent > 0 ? <SectionStatusChip tone="danger">{model.attentionUrgent} urgent</SectionStatusChip> : model.attentionPartial ? <SectionStatusChip tone="warning">Partial data</SectionStatusChip> : undefined}
      summary={model.attentionPartial ? `${model.attentionAll.length} known items · Some information couldn't be loaded` : model.attentionAll.length ? "Ranked by urgency" : "Nothing needs you right now"}>
      <ul className="divide-y divide-border">
        {attention.map(item => <li key={item.id}>
          {item.kind === "document" ? <LandlordDocumentRow className="border-0 bg-transparent px-0 py-3 shadow-none" model={item.model}
            onDownload={() => onDownload(item.documentId)} downloading={downloadingId === item.documentId} /> :
            <a {...go(navigate, item.href)} className="flex min-h-11 items-start gap-2 rounded-sm py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
              <span className="min-w-0 flex-1"><span className="block break-words text-sm font-medium">{item.title}</span><span className="mt-1 block text-xs text-muted-foreground">{item.context}</span></span>
              <ChevronRight aria-hidden className="mt-0.5 size-4 shrink-0" />
            </a>}
        </li>)}
      </ul>
      {model.attentionAll.length > 3 ? <ShowAllLink total={model.attentionAll.length} onClick={() => setShowAllAttention(value => !value)} label={showAllAttention ? "Show fewer" : undefined} /> : null}
      {model.attentionPartial ? retry : null}
    </CollapsibleSection>

    <CollapsibleSection sectionId="owner-rent" title={model.rent.title}
      summary={model.rent.unavailable ? "Rent totals unavailable" : `${model.rent.percent}% collected · ${model.rent.caption}`}
      status={model.rent.unavailable ? <SectionStatusChip tone="warning">Unavailable</SectionStatusChip> : undefined}>
      {model.rent.unavailable ? unavailable("Rent totals") : <div className="space-y-3">
        <p className="text-sm font-medium">{model.rent.headline}</p>
        <div role="progressbar" aria-label="Rent collected" aria-valuenow={model.rent.percent} aria-valuemin={0} aria-valuemax={100} className="h-2 overflow-hidden rounded-xs bg-muted"><div className="h-full bg-success-solid" style={{ width: `${model.rent.percent}%` }} /></div>
        <div className="flex flex-wrap gap-2">{model.rent.badges.map(badge => <Badge key={badge.label} variant={badge.tone === "neutral" ? "neutral" : badge.tone}>{badge.label}</Badge>)}</div>
        {model.rent.pendingLine ? <p className="text-xs text-muted-foreground">{model.rent.pendingLine}</p> : null}
        <ShowAllLink total={0} label="View rent roll" href="/rent" onNavigate={navigate} />
      </div>}
    </CollapsibleSection>

    <CollapsibleSection sectionId="owner-maintenance" title="Maintenance"
      summary={model.maintenance.unavailable ? "Requests unavailable" : model.maintenance.countLine}
      status={model.maintenance.unavailable ? <SectionStatusChip tone="warning">Unavailable</SectionStatusChip> : undefined}>
      {model.maintenance.unavailable ? unavailable("Maintenance") : <>
        <p className="text-xs text-muted-foreground">{model.maintenance.billedLine ?? "Billed amounts couldn't be loaded."}</p>
        {model.maintenance.rows.length ? <ul className="divide-y divide-border">{model.maintenance.rows.map(row => <li key={row.id}>
          <a {...go(navigate, row.href)} className="block min-h-11 rounded-sm py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><span className="block break-words text-sm font-medium">{row.title}</span><StatusChip className="mt-1" status={row.status} nextStep={row.nextStep} /></a>
        </li>)}</ul> : <p className="py-2 text-sm">No open requests.</p>}
        <ShowAllLink total={Number(requests.value)} href="/maintenance" onNavigate={navigate} />
      </>}
    </CollapsibleSection>

    <CollapsibleSection sectionId="owner-messages" title="Messages"
      summary={unreadMessages === undefined ? "Unread count unavailable" : unreadMessages ? `${unreadMessages} unread conversations` : "No unread conversations"}
      status={unreadMessages === undefined || model.messages.unavailable ? <SectionStatusChip tone="warning">Unavailable</SectionStatusChip> : unreadMessages > 0 ? <SectionStatusChip>{unreadMessages} unread</SectionStatusChip> : undefined}>
      {model.messages.unavailable ? unavailable("Messages") : model.messages.threads.length ? <ul className="divide-y divide-border">{model.messages.threads.map(thread => <li key={thread.id}>
        <a {...go(navigate, thread.href)} className="block min-h-11 rounded-sm py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><span className={cn("block break-words text-sm", thread.unread && "font-semibold")}>{thread.name}</span><span className="mt-1 block break-words text-xs text-muted-foreground">{thread.preview}</span><span className="block text-xs text-muted-foreground">{thread.time}{thread.unread ? " · Unread" : ""}</span></a>
      </li>)}</ul> : <p className="text-sm">No conversations yet.</p>}
      <ShowAllLink total={0} label="Open messages" href="/messages" onNavigate={navigate} />
    </CollapsibleSection>

    <CollapsibleSection sectionId="owner-properties" title="Your properties" count={model.properties.length}
      summary={model.subtitle.split(" · ").slice(0, 2).join(" · ")}>
      <ul className="divide-y divide-border">{model.properties.slice(0, 3).map(property => <li key={property.id}><a {...go(navigate, property.href)} className="block min-h-11 rounded-sm py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><span className="block text-sm font-medium">{property.name}</span><span className="block text-xs text-muted-foreground">{property.phoneMeta}</span></a></li>)}</ul>
      <ShowAllLink total={model.properties.length} label={`View all ${model.properties.length}`} href="/properties" onNavigate={navigate} />
    </CollapsibleSection>

    <CollapsibleSection sectionId="owner-activity" title="Recent activity"
      summary={model.activity.unavailable ? "Activity unavailable" : activity[0]?.event ?? "Nothing new across your properties"}>
      {model.activity.unavailable ? unavailable("Recent activity") : <ul className="divide-y divide-border">{activity.map(item => <li key={item.id} className="py-2">
        {item.href ? <a {...go(navigate, item.href)} className="block min-h-11 rounded-sm py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"><span className="block text-sm">{item.event}</span><span className="block text-xs text-muted-foreground">{item.meta}</span></a> : <><p className="text-sm">{item.event}</p><p className="text-xs text-muted-foreground">{item.meta}</p></>}
      </li>)}</ul>}
    </CollapsibleSection>

    <CollapsibleSection sectionId="owner-support" title="Support" summary="Contact Landlord Gopher">
      <SupportContactNotice variant="list" />
      <Button type="button" variant="secondary" size="touch" className="mt-3 w-full" onClick={onMessage}>Message office</Button>
    </CollapsibleSection>
  </div>;
}

async function loadPendingPayments(): Promise<PendingPayment[] | null> {
  try {
    const data = await import("@/lib/data");
    return await data.listPaymentsAwaitingVerification().then(
      (rows) =>
        rows.map((row) => ({
          amount: row.amount,
          method: row.method,
          propertyId: row.charge?.property_id ?? null,
        })),
      () => null,
    );
  } catch {
    return null;
  }
}
