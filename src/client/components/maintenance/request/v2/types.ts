/**
 * Shared props for the v2 workflow cards on the request page.
 *
 * Contract between WS-4b agents: the role-switching `WorkflowSlot`
 * (request/v2/workflow-slot.tsx) renders one panel per viewer role and passes
 * these props. Panels call `onChanged()` after any successful mutation; the
 * container then refetches both the request and its workflow view.
 */
import type {
  AdminWorkflowView,
  LandlordWorkflowView,
  TenantWorkflowView,
  WorkerWorkflowView,
} from "@/lib/maintenance-workflow";
import type { WorkOrder } from "@/types";

export interface V2PanelProps<V> {
  requestId: number;
  order: WorkOrder;
  view: V;
  /** Refetch the request + workflow view after a successful mutation. */
  onChanged: () => void | Promise<void>;
}

export type AdminPanelProps = V2PanelProps<AdminWorkflowView>;
export type WorkerPanelProps = V2PanelProps<WorkerWorkflowView>;
export type LandlordPanelProps = V2PanelProps<LandlordWorkflowView>;
export type TenantPanelProps = V2PanelProps<TenantWorkflowView>;
