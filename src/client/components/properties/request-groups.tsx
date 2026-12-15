import { useMediaQuery } from "@/hooks/use-media-query";
import { cn } from "@/lib/utils";
import { ListRow, PriorityChip, StatusChip } from "@/components/patterns";
import { priorityLevel, requestNextStep, toRequestStatus } from "@/lib/request-status";
import type { WorkOrder } from "@/types";
import { requestRowContext, splitRequests } from "./property-requests";

/**
 * Active and completed requests for a property or a unit, with the shared
 * status and priority words (LG-F). Each row opens `/maintenance/:id`.
 * Completed rows are visibly quieter (muted background and text) so active
 * work stands out (client review, Dec 2026).
 */
export function RequestGroups({
  orders,
  showPlace,
  navigate,
  emptyText,
}: {
  orders: readonly WorkOrder[];
  /** Show "Unit 1A" / "Shared Area" on each row (property page). */
  showPlace: boolean;
  navigate: (to: string) => void;
  emptyText: string;
}) {
  const { open, past } = splitRequests(orders);

  if (orders.length === 0) {
    return (
      <p className="rounded-md border border-border bg-card px-6 py-8 text-center text-sm text-muted-foreground">
        {emptyText}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <RequestGroup
        title="Active"
        orders={open}
        showPlace={showPlace}
        navigate={navigate}
        emptyText="No active requests right now."
      />
      {past.length > 0 ? (
        <RequestGroup title="Completed" orders={past} showPlace={showPlace} navigate={navigate} completed />
      ) : null}
    </div>
  );
}

function RequestGroup({
  title,
  orders,
  showPlace,
  navigate,
  emptyText,
  completed = false,
}: {
  title: string;
  orders: WorkOrder[];
  showPlace: boolean;
  navigate: (to: string) => void;
  emptyText?: string;
  /** Closed requests: muted rows under a quieter heading. */
  completed?: boolean;
}) {
  const isPhone = useMediaQuery("(max-width: 639px)");

  return (
    <div className="flex flex-col gap-2" data-request-group={completed ? "completed" : "active"}>
      <h3 className={cn("text-sm font-semibold", completed ? "text-muted-foreground" : "text-foreground")}>
        {title} <span className="font-normal text-muted-foreground">({orders.length})</span>
      </h3>
      {orders.length === 0 ? (
        <p className="text-sm text-muted-foreground">{emptyText}</p>
      ) : (
        <div className="overflow-hidden rounded-md border border-border bg-card [&>*:last-child]:border-b-0">
          {orders.map((w) => {
            const priority = priorityLevel(w.priority);
            const next = requestNextStep(w);
            const context = requestRowContext(w, { showPlace });
            return (
              <ListRow
                key={w.id}
                className={completed ? "bg-muted/50 text-muted-foreground" : undefined}
                title={completed ? <span className="text-muted-foreground">{w.title}</span> : w.title}
                context={
                  next && isPhone ? (
                    <>
                      <span className="block truncate">{context}</span>
                      <span className="mt-1 block whitespace-normal">{next}</span>
                    </>
                  ) : (
                    context
                  )
                }
                priority={priority ? <PriorityChip level={priority} /> : null}
                status={
                  <StatusChip
                    status={toRequestStatus(w)}
                    nextStep={next && !isPhone ? next : undefined}
                  />
                }
                onClick={() => navigate(`/maintenance/${w.id}`)}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}
