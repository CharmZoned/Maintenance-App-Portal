import { useId } from "react";
import { ArrowRight, CircleAlert, CircleCheck, Clock, Hand } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/**
 * "Who acts next" (plan §7 shared pattern `NextActionBanner`; contract §1).
 *
 *   [Your turn]  A repair price needs your approval            [Review price]
 *                Approve, reject, ask a question or …
 *                Respond by Tue 4 pm
 *
 * - An actor chip, one sentence (`title`), an optional detail line, an
 *   optional deadline and at most ONE call to action.
 * - Tone: `act` (brand, the viewer must act), `wait` (muted, someone else is
 *   on it), `warn` (warning: expired / replaced) and `done` (success).
 * - `role="status"`, so a change after a refetch is announced politely. The
 *   CTA is a real button with a 44px target.
 *
 * Copy comes from `nextActionCopy()` (lib/workflow-copy.ts), which is the
 * role-safe source: this component never decides what a role may read.
 */
export type NextActionTone = "act" | "wait" | "warn" | "done";

export interface NextActionCta {
  label: string;
  onClick: () => void;
  disabled?: boolean;
}

export interface NextActionBannerProps {
  tone: NextActionTone;
  title: string;
  detail?: string;
  /**
   * ISO timestamp the viewer should act by ("Respond by Tue 4 pm"). Ignored
   * when it does not parse. Formatted in the viewer's local time.
   */
  deadline?: string | null;
  /** Word(s) before the deadline. Default "Respond by". */
  deadlineLabel?: string;
  /** Actor chip text. Default per tone: Your turn / Waiting / Heads up / Done. */
  actor?: string;
  cta?: NextActionCta | null;
  className?: string;
  /** "Now" for the deadline wording (tests). */
  now?: Date;
}

export const DEFAULT_ACTOR: Record<NextActionTone, string> = {
  act: "Your turn",
  wait: "Waiting",
  warn: "Heads up",
  done: "Done",
};

const TONE_FRAME: Record<NextActionTone, string> = {
  act: "border-brand/40 bg-brand-tint",
  wait: "border-border bg-muted",
  warn: "border-warning/40 bg-warning-tint",
  done: "border-success/30 bg-success-tint",
};

const TONE_CHIP: Record<NextActionTone, string> = {
  act: "bg-brand text-on-brand",
  wait: "bg-card text-muted-foreground shadow-edge",
  warn: "bg-card text-warning shadow-edge",
  done: "bg-card text-success shadow-edge",
};

const TONE_ICON = { act: Hand, wait: Clock, warn: CircleAlert, done: CircleCheck } as const;

function sameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();
}

/** "4 pm", "4:30 pm". */
function clock(d: Date): string {
  const h = d.getHours();
  const m = d.getMinutes();
  return `${h % 12 === 0 ? 12 : h % 12}${m ? `:${String(m).padStart(2, "0")}` : ""} ${h < 12 ? "am" : "pm"}`;
}

/**
 * When something is due, short: "today 4 pm", "tomorrow 9 am", "Tue 4 pm"
 * (within the coming week), "Tue 1 Dec 4 pm" (later), with the year when it
 * is not this year. Past times read the same way. "" for an unparsable value.
 */
export function formatDeadline(iso: string | null | undefined, now: Date = new Date()): string {
  if (!iso) return "";
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return "";
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
  if (sameDay(at, now)) return `today ${clock(at)}`;
  if (sameDay(at, tomorrow)) return `tomorrow ${clock(at)}`;
  const weekday = at.toLocaleDateString("en-US", { weekday: "short" });
  const days = (at.getTime() - now.getTime()) / 86_400_000;
  if (days > 0 && days < 6) return `${weekday} ${clock(at)}`;
  const day = `${weekday} ${at.getDate()} ${at.toLocaleDateString("en-US", { month: "short" })}`;
  return `${at.getFullYear() === now.getFullYear() ? day : `${day} ${at.getFullYear()}`} ${clock(at)}`;
}

/**
 * Time left until `iso`, coarse: "2 days", "5 h 20 min", "12 min", "less
 * than a minute"; null once it has passed (or for an unparsable value).
 */
export function timeLeft(iso: string | null | undefined, now: Date = new Date()): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (Number.isNaN(at)) return null;
  const ms = at - now.getTime();
  if (ms <= 0) return null;
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  const hours = Math.floor(minutes / 60);
  if (hours >= 48) return `${Math.floor(hours / 24)} days`;
  if (hours >= 1) return minutes % 60 ? `${hours} h ${minutes % 60} min` : `${hours} h`;
  return `${minutes} min`;
}

export function NextActionBanner({
  tone,
  title,
  detail,
  deadline,
  deadlineLabel = "Respond by",
  actor,
  cta,
  className,
  now,
}: NextActionBannerProps) {
  const titleId = useId();
  const due = formatDeadline(deadline, now);
  const Icon = TONE_ICON[tone];
  return (
    <section
      role="status"
      aria-labelledby={titleId}
      data-tone={tone}
      className={cn(
        "flex flex-col gap-3 rounded-md border px-4 py-3 md:flex-row md:items-center md:gap-4 md:px-5",
        TONE_FRAME[tone],
        className,
      )}
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <span
          className={cn(
            "mt-px inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium",
            TONE_CHIP[tone],
          )}
        >
          <Icon className="size-3.5" aria-hidden />
          {actor ?? DEFAULT_ACTOR[tone]}
        </span>
        <div className="min-w-0 flex-1">
          <p id={titleId} className="text-[15px] font-semibold leading-[22px] text-foreground">
            {title}
          </p>
          {detail ? <p className="text-sm leading-5 text-muted-foreground">{detail}</p> : null}
          {due ? (
            <p className={cn("mt-0.5 text-sm font-medium leading-5", tone === "act" ? "text-brand-text" : "text-foreground")}>
              {deadlineLabel} {due}
            </p>
          ) : null}
        </div>
      </div>
      {cta ? (
        <Button
          type="button"
          variant={tone === "act" ? "default" : "secondary"}
          size="touch"
          className="w-full md:w-auto"
          disabled={cta.disabled}
          onClick={cta.onClick}
        >
          {cta.label}
          <ArrowRight aria-hidden />
        </Button>
      ) : null}
    </section>
  );
}

/**
 * The same signal, compact, for list rows: a tone dot and the title. No CTA
 * (the row itself opens the request). `title` is the full sentence for
 * screen readers when `label` shortens it.
 */
export function NextActionChip({
  tone,
  label,
  title,
  className,
}: {
  tone: NextActionTone;
  label: string;
  title?: string;
  className?: string;
}) {
  return (
    <span
      data-tone={tone}
      title={title}
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium",
        tone === "act"
          ? "bg-brand-tint text-brand-text"
          : tone === "warn"
            ? "bg-warning-tint text-warning"
            : tone === "done"
              ? "bg-success-tint text-success"
              : "bg-muted text-muted-foreground",
      )}
    >
      <span
        aria-hidden
        className={cn(
          "size-1.5 shrink-0 rounded-full",
          tone === "act" ? "bg-brand" : tone === "warn" ? "bg-warning" : tone === "done" ? "bg-success" : "bg-muted-foreground",
        )}
      />
      <span className={cn("truncate", className)}>{label}</span>
    </span>
  );
}
