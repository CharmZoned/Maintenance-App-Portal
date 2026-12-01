import * as React from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import {
  CollapsibleSection,
  type SectionStatus,
} from "@/components/patterns/collapsible-section";
import {
  addDays,
  dayDiff,
  formatWeekdayDayMonth,
  relativeDayHeading,
  relativeDayLabel,
  weekdayShort,
} from "@/lib/admin-dates";
import { cn } from "@/lib/utils";
import type { DashboardCalendarEvent, DashboardCalendarModel } from "./admin-dashboard-model";
import { AgendaEvent } from "./calendar-card";
import {
  dayButtonLabel,
  dayForKey,
  eventCountLabel,
  groupEventsByDay,
  weekDays,
  weekRangeLabel,
  weekStart,
} from "./calendar-month";
import { AdminButton, navProps } from "./dashboard-primitives";

/** How many later events the phone "Coming up" list shows. */
export const PHONE_UPCOMING_LIMIT = 3;

/** "Today", "Tomorrow", else "Thu 3 Dec". */
function shortDayWord(day: string, today: string): string {
  return Math.abs(dayDiff(today, day)) <= 1
    ? relativeDayLabel(day, today)
    : formatWeekdayDayMonth(day);
}

/** Events in day order; the model's within-day order is kept. */
function sortByDay(events: readonly DashboardCalendarEvent[]): DashboardCalendarEvent[] {
  return events
    .map((event, index) => ({ event, index }))
    .sort((a, b) => a.event.day.localeCompare(b.event.day) || a.index - b.index)
    .map(({ event }) => event);
}

/**
 * Closed-header line: today's count and the next event after today —
 * "2 today · Next Thu 3 Dec: Scheduled visit · 8–12". Exported for tests.
 */
export function calendarSummary(events: readonly DashboardCalendarEvent[], today: string): string {
  const todayCount = events.filter((event) => event.day === today).length;
  const next = sortByDay(events).find((event) => event.day > today);
  const first = todayCount === 0 ? "Nothing today" : `${todayCount} today`;
  return next ? `${first} · Next ${shortDayWord(next.day, today)}: ${next.title}` : first;
}

/** Visits whose window passed without the visit, up to today (a missed-work signal). */
export function missedVisitCount(events: readonly DashboardCalendarEvent[], today: string): number {
  return events.filter((event) => event.missed && event.day <= today).length;
}

/**
 * Phone (<768px) Calendar section (mobile home redesign). Collapsible and
 * closed by default; the header says how many events are today and what is
 * next, and keeps a "N missed" chip when a scheduled visit was missed.
 * "Full calendar" sits beside the toggle as its own link.
 *
 * Open, it shows a week strip to pick a day, that day's events, then a short
 * "Coming up" list of the next few events after it — never a week of empty
 * days, and nothing scrolls inside the card.
 */
export function PhoneCalendarSection({
  calendar,
  onNavigate,
  page,
  defaultSelectedDay,
}: {
  calendar: DashboardCalendarModel;
  onNavigate: (href: string) => void;
  /** CollapsibleSection page key, e.g. "admin-dashboard". */
  page: string;
  /** Preview/testing only: initially selected day (`YYYY-MM-DD`). */
  defaultSelectedDay?: string;
}) {
  const { today, events } = calendar;
  const [selectedDay, setSelectedDay] = React.useState(defaultSelectedDay ?? today);
  const stripRef = React.useRef<HTMLDivElement>(null);
  const pendingFocusDay = React.useRef<string | null>(null);
  const weekLabelId = React.useId();

  const sorted = React.useMemo(() => sortByDay(events), [events]);
  const byDay = React.useMemo(() => groupEventsByDay(sorted), [sorted]);
  const days = React.useMemo(() => weekDays(selectedDay), [selectedDay]);

  const dayEvents = byDay.get(selectedDay) ?? [];
  // A short list; "Full calendar" holds the rest.
  const upcomingShown = sorted
    .filter((event) => event.day > selectedDay)
    .slice(0, PHONE_UPCOMING_LIMIT);

  const missed = missedVisitCount(events, today);
  const status: SectionStatus | null =
    missed > 0 ? { tone: "warning", label: `${missed} missed` } : null;

  // Arrow keys move the selection; focus follows once the day's button exists.
  React.useEffect(() => {
    const day = pendingFocusDay.current;
    if (!day) return;
    pendingFocusDay.current = null;
    stripRef.current?.querySelector<HTMLButtonElement>(`[data-day="${day}"]`)?.focus();
  });

  const onDayKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>, day: string) => {
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    const target = dayForKey(day, event.key);
    if (!target) return;
    event.preventDefault();
    setSelectedDay(target);
    pendingFocusDay.current = target;
  };

  /** Same weekday in the previous/next week (Monday when landing back on this week is not today). */
  const stepWeek = (delta: number) => {
    const target = addDays(weekStart(selectedDay), delta * 7);
    setSelectedDay(weekDays(target).includes(today) ? today : target);
  };

  const weekEventCount = days.reduce((sum, day) => sum + (byDay.get(day)?.length ?? 0), 0);

  return (
    <CollapsibleSection
      page={page}
      sectionId="calendar"
      title="Calendar"
      summary={calendarSummary(events, today)}
      status={status}
      defaultOpen={false}
      action={
        <a
          {...navProps(calendar.href, onNavigate)}
          aria-label="Open full calendar"
          className="inline-flex min-h-11 items-center rounded-sm px-1 text-sm font-medium text-brand-text underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
        >
          Full calendar
        </a>
      }
      bodyClassName="gap-3"
    >
      {/* Week and steppers */}
      <div className="flex min-w-0 items-center gap-2">
        <p
          id={weekLabelId}
          aria-live="polite"
          aria-atomic="true"
          className="flex min-w-0 flex-1 flex-col"
        >
          <span className="lg-body-medium break-words text-foreground">{weekRangeLabel(selectedDay)}</span>
          <span className="lg-caption text-muted-foreground">{eventCountLabel(weekEventCount)}</span>
        </p>
        <StepButton label="Previous week" onClick={() => stepWeek(-1)}>
          <ChevronLeft aria-hidden size={18} strokeWidth={2.5} absoluteStrokeWidth />
        </StepButton>
        <StepButton label="Next week" onClick={() => stepWeek(1)}>
          <ChevronRight aria-hidden size={18} strokeWidth={2.5} absoluteStrokeWidth />
        </StepButton>
        {selectedDay !== today ? (
          <AdminButton type="button" className="px-3" onClick={() => setSelectedDay(today)}>
            Today
          </AdminButton>
        ) : null}
      </div>

      {/* Week strip: one tab stop (the selected day); arrows move it. */}
      <div ref={stripRef} role="group" aria-labelledby={weekLabelId} className="grid grid-cols-7 gap-1">
        {days.map((day) => {
          const count = byDay.get(day)?.length ?? 0;
          const isToday = day === today;
          const isSelected = day === selectedDay;
          return (
            <button
              key={day}
              type="button"
              data-day={day}
              tabIndex={isSelected ? 0 : -1}
              aria-label={dayButtonLabel(day, count)}
              aria-pressed={isSelected}
              aria-current={isToday ? "date" : undefined}
              onClick={() => setSelectedDay(day)}
              onKeyDown={(event) => onDayKeyDown(event, day)}
              className={cn(
                "flex min-h-14 min-w-0 flex-col items-center justify-center gap-0.5 rounded-sm text-foreground transition-colors duration-150",
                "focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50",
                isToday && "border-2 border-ring",
                isSelected ? "bg-brand-tint" : "hover:bg-muted",
              )}
            >
              <span aria-hidden className="lg-label text-muted-foreground">
                {weekdayShort(day).slice(0, 1)}
              </span>
              <span aria-hidden className="lg-body-medium">
                {Number(day.slice(8))}
              </span>
              <span
                aria-hidden
                className={cn("size-1 rounded-full", count > 0 ? "bg-foreground" : "bg-transparent")}
              />
            </button>
          );
        })}
      </div>

      {/* The selected day */}
      <div className="flex min-w-0 flex-col border-t border-border pt-3">
        <h3 className="lg-label uppercase text-foreground">{relativeDayHeading(selectedDay, today)}</h3>
        {dayEvents.length > 0 ? (
          <ul className="flex flex-col">
            {dayEvents.map((event) => (
              <AgendaEvent key={event.id} event={event} onNavigate={onNavigate} />
            ))}
          </ul>
        ) : (
          <p className="lg-caption pt-1 text-muted-foreground">Nothing scheduled.</p>
        )}
      </div>

      {/* Coming up: the next few events after the selected day */}
      <div className="flex min-w-0 flex-col border-t border-border pt-3">
        <h3 className="lg-label uppercase text-muted-foreground">Coming up</h3>
        {upcomingShown.length > 0 ? (
          <ul className="flex flex-col">
            {upcomingShown.map((event) => (
              <AgendaEvent
                key={event.id}
                event={event}
                onNavigate={onNavigate}
                dayLabel={shortDayWord(event.day, today)}
              />
            ))}
          </ul>
        ) : (
          <p className="lg-caption pt-1 text-muted-foreground">Nothing else on the calendar yet.</p>
        )}
      </div>
    </CollapsibleSection>
  );
}

/** 44px bordered chevron button (the desktop card's is 36px). */
function StepButton({
  label,
  onClick,
  children,
}: {
  label: string;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={onClick}
      className="inline-flex size-11 shrink-0 items-center justify-center rounded-sm border border-border bg-card text-foreground transition-colors duration-150 hover:bg-muted focus-visible:outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      {children}
    </button>
  );
}
