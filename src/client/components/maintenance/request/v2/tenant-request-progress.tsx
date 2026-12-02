import { useEffect, useId, useState } from "react";
import { ListRow, NextActionChip } from "@/components/patterns";
import { isV2Workflow, workflowApi, type TenantWorkflowView } from "@/lib/maintenance-workflow";
import { nextActionCopy, stageLabel } from "@/lib/workflow-copy";
import type { WorkOrder } from "@/types";

/**
 * Tenant Requests, maintenance workflow v2: the stage label and the
 * who-acts-next chip for each open v2 request.
 *
 * There is no tenant list RPC with the workflow codes, and WorkOrder does
 * not carry `workflow_version`, so this reads `get_request_workflow` per open
 * request (capped) and keeps the v2 answers; v1 requests stay as they are in
 * the shared table. Copy is the role-safe tenant copy (no money, no owner).
 */

export const MAX_TRACKED = 25;

/**
 * Candidate ids to inspect for v2 workflow state: open requests plus completed
 * (legacy `closed`) requests that have not yet been confirmed, capped at MAX_TRACKED.
 */
export function trackedOrderIds(orders: readonly WorkOrder[]): number[] {
  return orders
    .filter((o) => o.status !== "closed" || o.tenant_fix_response == null)
    .map((o) => o.id)
    .slice(0, MAX_TRACKED);
}

/**
 * v2 tenant views by request id, for open requests and `work_completed`
 * requests awaiting tenant confirmation (FEATURES.maintenanceV2 only).
 */
export function useTenantWorkflows(orders: readonly WorkOrder[], enabled: boolean): ReadonlyMap<number, TenantWorkflowView> {
  const ids = trackedOrderIds(orders);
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
            view.work_stage !== "cancelled"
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
    // `key` stands for `ids`.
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
