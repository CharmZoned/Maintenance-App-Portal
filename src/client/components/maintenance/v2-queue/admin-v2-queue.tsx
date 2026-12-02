/**
 * Admin "Needs action (v2)" queue on the staff maintenance list: one row per
 * v2 request from `admin_workflow_queue(filter)`, with the next-action copy,
 * the markup flag chip and the current landlord price. A row opens the
 * request page.
 *
 * States: Loading (skeleton rows), Error (Retry), Empty per filter.
 */
import { useState } from "react";
import { Inbox, Siren } from "lucide-react";
import { EmptyState, ErrorRetry, ListRow, SkeletonRow } from "@/components/patterns";
import { Badge } from "@/components/ui/badge";
import { useResource } from "@/hooks/use-resource";
import { withFrom } from "@/lib/back-link";
import { workflowApi, type AdminQueueRow, type QueueFilter, type WorkflowApi } from "@/lib/maintenance-workflow";
import { formatActivityStamp, priorityLabel } from "@/lib/request-status";
import { nextActionCopy, stageLabel } from "@/lib/workflow-copy";
import type { WorkOrderPriority } from "@/types";
import { RequestListTab } from "../request-list-row";
import { FlagChip } from "../request/v2/admin/admin-ui";
import { money } from "../request/v2/admin/pricing-draft";

export const QUEUE_FILTER_LABEL: Record<QueueFilter, string> = {
  needs_office: "Needs office",
  waiting_worker: "Waiting on worker",
  waiting_landlord: "Waiting on landlord",
  all_open: "All open",
};

const EMPTY_MESSAGE: Record<QueueFilter, string> = {
  needs_office: "Nothing needs the office right now.",
  waiting_worker: "No requests are waiting on a worker.",
  waiting_landlord: "No requests are waiting on a landlord.",
  all_open: "No open requests on the new workflow yet.",
};

const FILTERS: readonly QueueFilter[] = ["needs_office", "waiting_worker", "waiting_landlord", "all_open"];

/** What the row says next: the admin's next-action copy for the row's codes. */
export function queueRowAction(row: AdminQueueRow): string {
  return nextActionCopy({
    viewer_role: "admin",
    work_stage: row.work_stage,
    my_action: row.my_action,
    waiting_on: row.waiting_on,
    hold_kind: null,
    is_emergency: row.is_emergency,
  }).title;
}

function requestNumber(row: AdminQueueRow): string {
  const n = row.request_number.trim();
  return n ? (n.startsWith("#") ? n : `#${n}`) : `#${row.request_id}`;
}

export function AdminV2Queue({
  api = workflowApi,
  listPath,
  onOpen,
  initialFilter = "needs_office",
}: {
  api?: Pick<WorkflowApi, "adminWorkflowQueue">;
  /** The list URL rows come back to (`?from=`). */
  listPath: string;
  /** In-app navigation for a plain click; the row stays a real link. */
  onOpen?: (href: string) => void;
  initialFilter?: QueueFilter;
}) {
  const [filter, setFilter] = useState<QueueFilter>(initialFilter);
  const res = useResource(() => api.adminWorkflowQueue(filter), [filter]);

  function body() {
    if (res.loading) {
      return (
        <div className="overflow-hidden rounded-md border border-border bg-card" aria-busy="true">
          <SkeletonRow />
          <SkeletonRow />
          <SkeletonRow />
        </div>
      );
    }
    if (res.error) {
      return (
        <ErrorRetry message="We couldn't load the workflow queue. Check your connection and try again." onRetry={() => void res.reload()} />
      );
    }
    const rows = res.data ?? [];
    if (rows.length === 0) {
      return (
        <div className="rounded-md border border-border bg-card">
          {filter === "needs_office" ? (
            <EmptyState icon={<Inbox className="size-5" aria-hidden />} message={EMPTY_MESSAGE[filter]} />
          ) : (
            <EmptyState
              icon={<Inbox className="size-5" aria-hidden />}
              message={EMPTY_MESSAGE[filter]}
              filtered
              clearLabel="Show what needs the office"
              onClear={() => setFilter("needs_office")}
            />
          )}
        </div>
      );
    }
    return (
      <div className="overflow-hidden rounded-md border border-border bg-card" role="list" aria-label="Workflow queue">
        {rows.map((row) => {
          const href = withFrom(`/maintenance/${row.request_id}`, listPath);
          const priority = row.priority ? priorityLabel(row.priority as WorkOrderPriority) : null;
          return (
            <div role="listitem" key={row.request_id}>
              <ListRow
                href={href}
                onClick={onOpen ? () => onOpen(href) : undefined}
                title={row.title}
                context={[requestNumber(row), stageLabel(row.work_stage, "admin"), formatActivityStamp(row.updated_at)]
                  .filter(Boolean)
                  .join(" · ")}
                priority={
                  row.is_emergency ? (
                    <Badge variant="destructive">
                      <Siren className="size-3" aria-hidden />
                      Emergency
                    </Badge>
                  ) : priority === "High" ? (
                    <Badge variant="warning">High</Badge>
                  ) : null
                }
                meta={
                  <span className="flex flex-wrap items-center gap-2 text-sm" data-testid="queue-row-meta">
                    <span className={row.my_action ? "font-medium text-foreground" : "text-muted-foreground"}>{queueRowAction(row)}</span>
                    {row.current_landlord_price_cents !== null ? (
                      <span className="tabular-nums text-muted-foreground">{money(row.current_landlord_price_cents)}</span>
                    ) : null}
                    <FlagChip flag={row.markup_flag} />
                  </span>
                }
              />
            </div>
          );
        })}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="admin-v2-queue">
      <div
        className="-mx-6 -my-1 flex gap-2 overflow-x-auto px-6 py-1 [scrollbar-width:none] md:mx-0 md:my-0 md:flex-wrap md:overflow-visible md:px-0 md:py-0 [&>*]:shrink-0"
        role="group"
        aria-label="Workflow queue filter"
      >
        {FILTERS.map((f) => (
          <RequestListTab key={f} label={QUEUE_FILTER_LABEL[f]} active={filter === f} onClick={() => setFilter(f)} />
        ))}
      </div>
      {body()}
    </div>
  );
}
