import { useId } from "react";
import { ErrorRetry, ListRow, NextActionChip, PriorityChip } from "@/components/patterns";
import { timeLeft } from "@/components/patterns/next-action-banner";
import { useResource } from "@/hooks/use-resource";
import { workflowApi, type MyOfferRow, type OfferStatus } from "@/lib/maintenance-workflow";
import { workOrderPriorityFromDb } from "@/lib/mappers";
import { priorityLevel } from "@/lib/request-status";
import type { NextActionTone } from "@/components/patterns/next-action-banner";
import { money } from "./workflow-ui";

/**
 * My jobs → "Offers for you" (plan §7 worker row; contract `list_my_offers`):
 * open offers first (soonest expiry first), then the ones closed in the last
 * 14 days. A row: title, area (property and city, never the tenant), "You'd
 * earn $X", priority and expiry. The badge counts the open ones.
 */

export interface OfferRowModel {
  offerId: number;
  requestId: number;
  title: string;
  context: string;
  earn: string;
  open: boolean;
  chip: { tone: NextActionTone; label: string };
  priority: ReturnType<typeof priorityLevel>;
}

const CLOSED_LABEL: Record<Exclude<OfferStatus, "open">, { tone: NextActionTone; label: string }> = {
  accepted: { tone: "done", label: "Accepted" },
  countered: { tone: "wait", label: "Countered · waiting for the office" },
  info_requested: { tone: "wait", label: "Question sent" },
  declined: { tone: "wait", label: "Declined" },
  withdrawn: { tone: "warn", label: "Withdrawn" },
  expired: { tone: "warn", label: "Expired" },
  superseded: { tone: "warn", label: "Updated by the office" },
};

export function offerRowModel(row: MyOfferRow, now: Date): OfferRowModel {
  const pastDue = row.expires_at != null && Date.parse(row.expires_at) <= now.getTime();
  const open = row.status === "open" && !pastDue;
  const left = timeLeft(row.expires_at, now);
  const chip = open
    ? { tone: "act" as const, label: left ? `Expires in ${left}` : "Respond" }
    : row.status === "open"
      ? CLOSED_LABEL.expired
      : CLOSED_LABEL[row.status];
  return {
    offerId: row.offer_id,
    requestId: row.request_id,
    title: row.title,
    context: [row.request_number ? `#${row.request_number.replace(/^#/, "")}` : null, row.area_label, row.category]
      .filter(Boolean)
      .join(" · "),
    earn: `You'd earn ${money(row.worker_amount_cents)}`,
    open,
    chip,
    priority: priorityLevel(workOrderPriorityFromDb(row.priority)),
  };
}

/** Open first by soonest expiry; then closed, newest expiry first. */
export function sortOfferRows(rows: readonly MyOfferRow[], now: Date): OfferRowModel[] {
  const models = rows.map((row) => ({ row, model: offerRowModel(row, now) }));
  const t = (iso: string | null) => (iso ? Date.parse(iso) : Number.POSITIVE_INFINITY);
  return models
    .sort((a, b) => {
      if (a.model.open !== b.model.open) return a.model.open ? -1 : 1;
      const diff = a.model.open ? t(a.row.expires_at) - t(b.row.expires_at) : t(b.row.expires_at) - t(a.row.expires_at);
      return diff || a.row.offer_id - b.row.offer_id;
    })
    .map((x) => x.model);
}

export function OffersForYou({
  onOpen,
  hrefFor,
  now,
}: {
  onOpen: (requestId: number) => void;
  hrefFor: (requestId: number) => string;
  now?: Date;
}) {
  const headingId = useId();
  const offers = useResource(() => workflowApi.listMyOffers(), []);
  const clock = now ?? new Date();
  const rows = offers.data ? sortOfferRows(offers.data, clock) : [];
  const openCount = rows.filter((r) => r.open).length;

  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="flex items-center gap-2 text-[15px] font-semibold leading-[22px] text-foreground">
        Offers for you
        {openCount > 0 ? (
          <span
            className="inline-flex min-w-5 items-center justify-center rounded-full bg-brand px-1.5 text-xs font-semibold leading-5 text-on-brand"
            aria-label={`${openCount} open`}
          >
            {openCount}
          </span>
        ) : null}
      </h2>
      <div className="overflow-hidden rounded-md border border-border bg-card">
        {offers.loading && !offers.data ? (
          <div aria-busy="true" aria-label="Loading offers" className="flex flex-col gap-2 px-4 py-4">
            <div className="h-3 w-48 max-w-full rounded-xs bg-muted" />
            <div className="h-2.5 w-32 max-w-[70%] rounded-xs bg-muted" />
          </div>
        ) : offers.error && !offers.data ? (
          <ErrorRetry
            className="py-6"
            message="We couldn't load your offers. Check your connection and try again."
            onRetry={() => void offers.reload()}
          />
        ) : rows.length === 0 ? (
          <p className="px-4 py-4 text-sm leading-5 text-muted-foreground">No offers right now. New ones show up here.</p>
        ) : (
          <ul aria-label="Offers for you">
            {rows.map((row) => (
              <li key={row.offerId}>
                <ListRow
                  href={hrefFor(row.requestId)}
                  onClick={() => onOpen(row.requestId)}
                  ariaLabel={[row.title, row.context, row.earn, row.priority ? `${row.priority} priority` : null, row.chip.label]
                    .filter(Boolean)
                    .join(", ")}
                  title={row.title}
                  context={row.context}
                  meta={
                    <>
                      <span className="text-sm font-medium leading-5 text-foreground">{row.earn}</span>
                      <span className="flex flex-wrap items-center gap-2">
                        {row.priority ? <PriorityChip level={row.priority} /> : null}
                        <NextActionChip tone={row.chip.tone} label={row.chip.label} />
                      </span>
                    </>
                  }
                />
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
