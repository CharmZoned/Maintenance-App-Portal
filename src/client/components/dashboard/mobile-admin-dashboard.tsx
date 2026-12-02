import { useId, useState } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { CompactKpiGrid } from "@/components/patterns/compact-kpi-grid";
import { CollapsibleSection, SectionStatusChip, ShowAllLink } from "@/components/patterns/collapsible-section";
import { addDays, formatWeekdayDayMonth } from "@/lib/admin-dates";
import type { AdminDashboardModel, AttentionModel, DashboardCalendarModel } from "./admin-dashboard-model";
import { AttentionAction } from "./attention-card";
import { AgendaEvent } from "./calendar-card";
import { SnapshotCard } from "./side-cards";
import { navProps } from "./dashboard-primitives";

type Nav = { onNavigate: (href: string) => void };
const PHONE_KPIS = new Set(["open-requests", "rent-collected", "occupancy", "approvals"]);

/** Mobile composition only. Desktop keeps its six tiles and three-column workspace. */
export function MobileAdminDashboard({ model, onNavigate }: { model: AdminDashboardModel } & Nav) {
  return <>
    <CompactKpiGrid label="Portfolio KPIs" tiles={model.kpis.filter(tile => PHONE_KPIS.has(tile.id))} onNavigate={onNavigate} />
    <MobileAttention attention={model.attention} onNavigate={onNavigate} />
    <MobileCalendar calendar={model.calendar} onNavigate={onNavigate} />
    <CollapsibleSection sectionId="admin-snapshot" title="Snapshot" summary={[model.rent.progress?.label ?? model.rent.headline, model.messages.summaryLine].filter(Boolean).join(" · ")}>
      <SnapshotCard mobile rent={model.rent} maintenance={model.maintenance} messages={model.messages} activity={model.activity} onNavigate={onNavigate} />
    </CollapsibleSection>
  </>;
}

function MobileAttention({ attention, onNavigate }: { attention: AttentionModel } & Nav) {
  const [showAll, setShowAll] = useState(false);
  const items = attention.allItems ?? attention.items;
  const total = attention.total ?? items.length;
  const unavailable = attention.unavailableSources ?? [];
  const emergencyCount = attention.emergencyCount ?? 0;
  return <CollapsibleSection sectionId="admin-attention" title="Needs your attention" count={total}
    defaultOpen={total > 0} collapsible={total > 0}
    status={emergencyCount > 0 ? <SectionStatusChip tone="danger">{emergencyCount} emergency</SectionStatusChip> : unavailable.length ? <SectionStatusChip tone="warning">Some data unavailable</SectionStatusChip> : undefined}
    summary={unavailable.length ? `Couldn’t check ${unavailable.join(", ")}.` : total > 0 ? "Highest priority first" : "Nothing needs your attention."}>
    {total > 0 ? <>
      <ol className="divide-y divide-border">
        {(showAll ? items : items.slice(0, 3)).map(item => <AttentionAction key={item.id} item={item} onNavigate={onNavigate} mobile />)}
      </ol>
      {items.length > 3 ? <ShowAllLink total={total} label={showAll ? "Show fewer" : undefined} onClick={() => setShowAll(!showAll)} /> : null}
    </> : <p className="text-sm text-muted-foreground">{attention.clearedLine ?? "No action items in the data available."}</p>}
  </CollapsibleSection>;
}

/** Selected-day events and a short upcoming list share the page's scrolling. */
function MobileCalendar({ calendar, onNavigate }: { calendar: DashboardCalendarModel } & Nav) {
  const [selectedDay, setSelectedDay] = useState(calendar.today);
  const [shownToday, setShownToday] = useState(calendar.today);
  // Past midnight the dashboard moves "today" forward. Follow it when the
  // person was looking at today; keep a day they picked themselves.
  if (shownToday !== calendar.today) {
    setShownToday(calendar.today);
    if (selectedDay === shownToday) setSelectedDay(calendar.today);
  }
  const dateId = useId();
  const events = [...calendar.events].sort((a, b) => a.day.localeCompare(b.day));
  const todayEvents = events.filter(event => event.day === calendar.today);
  const dayEvents = events.filter(event => event.day === selectedDay);
  const upcoming = events.filter(event => event.day > selectedDay);
  const next = events.find(event => event.day > calendar.today);
  const unavailable = calendar.unavailableSources ?? [];
  const summary = `${todayEvents.length} ${unavailable.length ? "known " : ""}events today${next ? ` · Next day: ${next.title} · ${formatWeekdayDayMonth(next.day)}` : " · No later events in loaded data"}`;
  return <CollapsibleSection sectionId="admin-calendar" title="Calendar" contentClassName="@container"
    status={<>{(calendar.missedCount ?? 0) > 0 ? <SectionStatusChip tone="danger">{calendar.missedCount} missed visits</SectionStatusChip> : null}{unavailable.length > 0 ? <SectionStatusChip tone="warning">Some data unavailable</SectionStatusChip> : null}</>}
    actions={<a {...navProps(calendar.href, onNavigate)} className="inline-flex min-h-11 items-center rounded-sm px-2 text-sm font-medium text-primary focus-visible:ring-2 focus-visible:ring-ring" aria-label="Open full calendar">Open<span className="sr-only"> full calendar</span></a>}
    summary={unavailable.length ? `${summary} · Couldn’t check ${unavailable.join(", ")}.` : summary}>
    <div className="mb-3 grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-end gap-3 @max-[16rem]:grid-cols-2">
      <button type="button" aria-label="Previous day" onClick={() => setSelectedDay(addDays(selectedDay, -1))} className="flex size-11 shrink-0 items-center justify-center rounded-sm border border-border focus-visible:ring-2 focus-visible:ring-ring"><ChevronLeft aria-hidden size={20} /></button>
      <div className="w-full min-w-0 max-w-[12rem] justify-self-center @max-[16rem]:col-span-2 @max-[16rem]:row-start-1">
        <label htmlFor={dateId} className="text-xs text-muted-foreground">Selected day</label>
        <input id={dateId} type="date" value={selectedDay} onChange={event => { if (/^\d{4}-\d{2}-\d{2}$/.test(event.target.value)) setSelectedDay(event.target.value); }} className="block min-h-11 w-full min-w-0 max-w-full rounded-sm border border-border bg-card px-2 text-sm focus-visible:ring-2 focus-visible:ring-ring" />
      </div>
      <button type="button" aria-label="Next day" onClick={() => setSelectedDay(addDays(selectedDay, 1))} className="flex size-11 shrink-0 items-center justify-center justify-self-end rounded-sm border border-border focus-visible:ring-2 focus-visible:ring-ring"><ChevronRight aria-hidden size={20} /></button>
    </div>
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-sm font-semibold">{formatWeekdayDayMonth(selectedDay)}</h3>
      <button type="button" onClick={() => setSelectedDay(calendar.today)} className="min-h-11 rounded-sm px-3 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring">Today</button>
    </div>
    {dayEvents.length ? <ul className="divide-y divide-border">{dayEvents.slice(0, 3).map(event => <AgendaEvent key={event.id} event={event} onNavigate={onNavigate} />)}</ul> : <p className="py-2 text-sm text-muted-foreground">No events for this day in loaded data.</p>}
    {dayEvents.length > 3 ? <ShowAllLink total={dayEvents.length} href={calendar.href} onNavigate={onNavigate} label={`View all ${dayEvents.length} events in calendar`} /> : null}
    {upcoming.length ? <div className="mt-3 border-t border-border pt-3"><h3 className="text-sm font-semibold">Coming up</h3><ul className="divide-y divide-border">{upcoming.slice(0, 2).map(event => <li key={event.id} className="py-2"><p className="text-xs text-muted-foreground">{formatWeekdayDayMonth(event.day)}</p><ul><AgendaEvent event={event} onNavigate={onNavigate} /></ul></li>)}</ul></div> : null}
    {upcoming.length > 2 ? <ShowAllLink total={upcoming.length} href={calendar.href} onNavigate={onNavigate} label={`View all ${upcoming.length} upcoming events`} /> : null}
  </CollapsibleSection>;
}
