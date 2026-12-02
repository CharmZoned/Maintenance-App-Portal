import { useEffect, useId, useState } from "react";
import { ListRow, NextActionChip } from "@/components/patterns";
import { isV2Workflow, workflowApi, type TenantWorkflowView } from "@/lib/maintenance-workflow";
import { nextActionCopy, stageLabel } from "@/lib/workflow-copy";
import type { WorkOrder } from "@/types";

/**
 * Tenant Requests, maintenance workflow v2: the stage label and the
 * who-acts-next chip for each open v2 request, and for completed work the
 * tenant has not confirmed yet ("Is it fixed?").
 *
 * There is no tenant list RPC with the workflow codes, and WorkOrder does
 * not carry `workflow_version`, so this reads `get_request_workflow` per
 * request and keeps the v2 answers; v1 requests stay as they are in the
 * shared table. Copy is the role-safe tenant copy (no money, no owner).
 *
 * Fan-out is bounded: open requests first, then at most
 * MAX_TRACKED_COMPLETED legacy-"closed" requests with no fix answer that
 * closed in the last COMPLETED_WINDOW_DAYS (a v2 `work_completed` request is
 * legacy "Closed"); MAX_TRACKED calls in all. Of the completed ones only
 * those still in `work_completed` are shown.
 */

export const MAX_TRACKED = 25;
export const MAX_TRACKED_COMPLETED = 10;
export const COMPLETED_WINDOW_DAYS = 30;

/** Requests worth a workflow read: open ones, then recent unconfirmed completed ones. */
export function trackedRequestIds(orders: readonly WorkOrder[], now: number): { ids: number[]; completed: Set<number> } {
  const open = orders.filter((o) => o.status !== "closed").map((o) => o.id);
  const windowMs = COMPLETED_WINDOW_DAYS * 24 * 3600 * 1000;
  const completed = orders
    .filter((o) => {
      if (o.status !== "closed" || o.tenant_fix_response != null) return false;
      // No completion time on the row: keep it (the server says whether it is still work_completed).
      if (!o.completed_at) return true;
      const at = Date.parse(o.completed_at);
      return !Number.isFinite(at) || now - at <= windowMs;
    })
    .map((o) => o.id)
    .slice(0, MAX_TRACKED_COMPLETED);
  const ids = [...open, ...completed].slice(0, MAX_TRACKED);
  return { ids, completed: new Set(completed.filter((id) => ids.includes(id))) };
}

/** The ids `useTenantWorkflows` reads, in order (open first, then unconfirmed completed ones). */
export function trackedOrderIds(orders: readonly WorkOrder[], now = Date.now()): number[] {
  return trackedRequestIds(orders, now).ids;
}

/** v2 tenant views by request id (FEATURES.maintenanceV2 only). */
export function useTenantWorkflows(orders: readonly WorkOrder[], enabled: boolean): ReadonlyMap<number, TenantWorkflowView> {
  const { ids, completed } = trackedRequestIds(orders, Date.now());
  const key = ids.join(",");
  const [views, setViews] = useState<ReadonlyMap<number, TenantWorkflowView>>(new Map());
  useEffect(() => {
    if (!enabled || ids.length === 0) {
      setViews(new Map());
      return;
    }
    let cancelled = false;
    void Promise.all(
      ids.map((id) =>
        workflowApi.getRequestWorkflow(id).then(
          (view) =>
            isV2Workflow(view) &&
            view.viewer_role === "tenant" &&
            view.work_stage !== "closed" &&
            view.work_stage !== "cancelled" &&
            // A completed request stays on the list only while the fix is unconfirmed.
            (!completed.has(id) || view.work_stage === "work_completed")
              ? ([id, view] as const)
              : null,
          () => null,
        ),
      ),
    ).then((pairs) => {
      if (cancelled) return;
      setViews(new Map(pairs.filter((p): p is readonly [number, TenantWorkflowView] => p !== null)));
    });
    return () => {
      cancelled = true;
    };
    // `key` stands for `ids` (and `completed`, derived from the same orders).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, key]);
  return views;
}

export interface TenantProgressItem {
  order: WorkOrder;
  view: TenantWorkflowView;
}

/** Requests the tenant must act on first, then the newest. */
export function sortProgress(items: readonly TenantProgressItem[]): TenantProgressItem[] {
  return [...items].sort((a, b) => {
    const aa = nextActionCopy(a.view).tone === "act" ? 0 : 1;
    const bb = nextActionCopy(b.view).tone === "act" ? 0 : 1;
    return aa - bb || Date.parse(b.order.created_at) - Date.parse(a.order.created_at) || b.order.id - a.order.id;
  });
}

export function TenantRequestProgress({
  items,
  onOpen,
  hrefFor,
}: {
  items: readonly TenantProgressItem[];
  onOpen: (order: WorkOrder) => void;
  hrefFor: (order: WorkOrder) => string;
}) {
  const headingId = useId();
  if (items.length === 0) return null;
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <h2 id={headingId} className="lg-subsection text-foreground">
        What's happening
      </h2>
      <ul aria-label="What's happening" className="overflow-hidden rounded-md border border-border bg-card">
        {sortProgress(items).map(({ order, view }) => {
          const copy = nextActionCopy(view);
          const stage = stageLabel(view.work_stage, "tenant");
          const number = order.request_number?.trim() ? `#${order.request_number.trim().replace(/^#/, "")}` : null;
          const context = [number, stage].filter(Boolean).join(" · ");
          return (
            <li key={order.id}>
              <ListRow
                href={hrefFor(order)}
                onClick={() => onOpen(order)}
                ariaLabel={[order.title, context, copy.title].join(", ")}
                title={order.title}
                context={context}
                meta={<NextActionChip tone={copy.tone} label={copy.title} title={copy.detail} />}
              />
            </li>
          );
        })}
      </ul>
    </section>
  );
}
