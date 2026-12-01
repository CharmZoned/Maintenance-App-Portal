import { AdminPageShell } from "@/components/chrome/admin-page-shell";
import { CompactKpiGrid, type CompactKpi } from "@/components/patterns/compact-kpi-grid";
import { useMediaQuery } from "@/hooks/use-media-query";
import type {
  AdminDashboardModel,
  AdminDashboardState,
  DashboardEventKind,
  DashboardIntroModel,
  DashboardNoticeModel,
  KpiTile,
} from "./admin-dashboard-model";
import { AttentionCard, PhoneAttentionSection } from "./attention-card";
import { CalendarCard } from "./calendar-card";
import { PhoneCalendarSection } from "./calendar-phone";
import { DashboardIntro } from "./dashboard-intro";
import { DashboardNotice } from "./dashboard-primitives";
import { DashboardEmpty, DashboardError, DashboardLoading } from "./dashboard-states";
import { KpiGrid } from "./kpi-grid";
import { PhoneSnapshotSection, SnapshotCard } from "./side-cards";

/** CollapsibleSection page key: open/closed choices are saved per user + role + this page. */
export const ADMIN_DASHBOARD_PAGE = "admin-dashboard";

/**
 * The four KPIs a phone shows, in this order. Unread messages and Homes live
 * online stay on tablet and desktop only (they have their own rail entries).
 */
export const PHONE_KPI_IDS = ["open-requests", "rent-collected", "occupancy", "approvals"] as const;

/**
 * Phone KPI tiles from the model's tiles: same values, details and links. An
 * unknown value ("—") gets the neutral tone; Open requests turns its detail
 * (which already leads with "N emergency") urgent when there is an emergency.
 */
export function phoneKpiTiles(kpis: KpiTile[]): CompactKpi[] {
  return PHONE_KPI_IDS.flatMap((id) => {
    const tile = kpis.find((k) => k.id === id);
    if (!tile) return [];
    const unknown = tile.value === "—";
    const urgent = id === "open-requests" && (tile.emergencyCount ?? 0) > 0;
    return [
      {
        id: tile.id,
        label: tile.label,
        value: tile.value,
        detail: tile.detail,
        href: tile.href,
        tone: unknown ? "neutral" : urgent ? "urgent" : "default",
        // "—" alone reads as nothing; say it.
        ariaLabel: unknown ? `${tile.label}: not available. ${tile.detail}` : undefined,
      } satisfies CompactKpi,
    ];
  });
}

/**
 * Admin Dashboard layout (Figma "001 - Admin Pages" · AH — Dashboard).
 *
 * Presentational: takes the view state and reports intent through callbacks.
 *
 * - Desktop (≥1280): fits one screen. A one-row intro, KPIs in one row of
 *   six, then three columns that fill the rest of the viewport — Needs your
 *   attention, Calendar (one week) and the tabbed Snapshot — each scrolling
 *   inside itself. On a very short window the row keeps a minimum height and
 *   the page scrolls instead of squashing the cards.
 * - Tablet (768–1279): KPIs three across; attention and calendar stacked
 *   beside the Snapshot card. The page scrolls.
 * - Phone (<768, mobile home redesign): `PhoneDashboard` — a shorter intro
 *   with "Updated X min ago", four compact KPI links, then collapsible
 *   sections: Needs your attention (open by default when it has items),
 *   Calendar and Snapshot (closed by default). Nothing scrolls inside a card.
 */
export function AdminDashboardView({
  intro,
  state,
  notice,
  updatedAt,
  canCreateRequest,
  onNavigate,
  onNewRequest,
  onQuickAdd,
  onRetry,
  onAddProperty,
  preview,
}: {
  intro: DashboardIntroModel;
  state: AdminDashboardState;
  notice?: DashboardNoticeModel | null;
  /** When the data last loaded successfully ("Updated X min ago", phone only). */
  updatedAt?: Date | null;
  canCreateRequest: boolean;
  onNavigate: (href: string) => void;
  onNewRequest: () => void;
  onQuickAdd: (actionId: string) => void;
  onRetry: () => void;
  onAddProperty: () => void;
  /** Preview/testing only — force interactive pieces into a given state. */
  preview?: {
    quickAddOpen?: boolean;
    calendarHiddenKinds?: DashboardEventKind[];
    calendarSelectedDay?: string;
  };
}) {
  const isPhone = useMediaQuery("(max-width: 767px)");

  return (
    <AdminPageShell section="Dashboard">
      <div
        className="flex flex-col gap-6 xl:h-full xl:gap-4"
        data-dashboard-state={state.status}
      >
        <DashboardIntro
          intro={intro}
          canCreateRequest={canCreateRequest}
          onNewRequest={onNewRequest}
          onQuickAdd={onQuickAdd}
          defaultQuickAddOpen={preview?.quickAddOpen}
          compact={isPhone}
          updatedAt={state.status === "ready" ? updatedAt : null}
        />

        {notice ? <DashboardNotice tone={notice.tone}>{notice.message}</DashboardNotice> : null}

        {state.status === "loading" ? <DashboardLoading /> : null}

        {state.status === "error" ? (
          <DashboardError
            message={state.message}
            lastAttemptLine={state.lastAttemptLine}
            onRetry={onRetry}
          />
        ) : null}

        {state.status === "empty" ? (
          <DashboardEmpty
            statsLines={state.statsLines}
            contactLines={state.contactLines}
            onAddProperty={onAddProperty}
          />
        ) : null}

        {state.status === "ready" && isPhone ? (
          <PhoneDashboard
            model={state.model}
            onNavigate={onNavigate}
            calendarSelectedDay={preview?.calendarSelectedDay}
          />
        ) : null}

        {state.status === "ready" && !isPhone ? (
          <>
            <KpiGrid tiles={state.model.kpis} onNavigate={onNavigate} />

            <div className="grid grid-cols-1 items-start gap-6 md:grid-cols-2 xl:min-h-[30rem] xl:flex-1 xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,19rem)] 2xl:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,22rem)] xl:items-stretch xl:gap-4">
              <div className="flex min-w-0 flex-col gap-6 xl:contents">
                <AttentionCard
                  attention={state.model.attention}
                  onNavigate={onNavigate}
                  fill
                />
                <CalendarCard
                  calendar={state.model.calendar}
                  onNavigate={onNavigate}
                  fill
                  defaultHiddenKinds={preview?.calendarHiddenKinds}
                  defaultSelectedDay={preview?.calendarSelectedDay}
                />
              </div>

              <SnapshotCard
                rent={state.model.rent}
                maintenance={state.model.maintenance}
                messages={state.model.messages}
                activity={state.model.activity}
                onNavigate={onNavigate}
                fill
              />
            </div>
          </>
        ) : null}
      </div>
    </AdminPageShell>
  );
}

/** Phone layout of the ready dashboard (see the component comment above). */
function PhoneDashboard({
  model,
  onNavigate,
  calendarSelectedDay,
}: {
  model: AdminDashboardModel;
  onNavigate: (href: string) => void;
  calendarSelectedDay?: string;
}) {
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <CompactKpiGrid
        tiles={phoneKpiTiles(model.kpis)}
        onNavigate={onNavigate}
        label="Portfolio KPIs"
      />
      <PhoneAttentionSection
        page={ADMIN_DASHBOARD_PAGE}
        attention={model.attention}
        onNavigate={onNavigate}
      />
      <PhoneCalendarSection
        page={ADMIN_DASHBOARD_PAGE}
        calendar={model.calendar}
        onNavigate={onNavigate}
        defaultSelectedDay={calendarSelectedDay}
      />
      <PhoneSnapshotSection
        page={ADMIN_DASHBOARD_PAGE}
        rent={model.rent}
        maintenance={model.maintenance}
        messages={model.messages}
        activity={model.activity}
        onNavigate={onNavigate}
      />
    </div>
  );
}
