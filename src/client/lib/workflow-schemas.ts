/**
 * Maintenance workflow v2: domain vocabularies, zod response schemas, and
 * inferred TypeScript types (docs/plans/maintenance-workflow-v2-rpc-contract.md §1–§2).
 */
import { z } from "zod";
import type {
  MaintenanceCancelCode,
  MaintenanceHoldKind,
  MaintenancePriceVersionKind,
  MaintenancePriceVersionStatus,
  MaintenanceWorkStage,
  MarkupFlag,
} from "../types.supabase";
import { adminFinanceSchema, myInvoiceSchema, myPayoutSchema } from "./finance";
import { PRICE_LINE_KINDS } from "./pricing";

// ─────────────────────────────────────────────────────────────────────────────
// Code unions
// ─────────────────────────────────────────────────────────────────────────────

export const WORK_STAGES = [
  "submitted",
  "reviewing",
  "authorized",
  "scheduled",
  "in_progress",
  "on_hold",
  "work_completed",
  "closed",
  "cancelled",
] as const;
export type WorkStage = (typeof WORK_STAGES)[number];

export const HOLD_KINDS = ["parts", "access", "change_order", "other"] as const;
export type HoldKind = (typeof HOLD_KINDS)[number];
/** Hold kinds a caller may set with `mr_hold`; `change_order` is set only by the change-order RPCs. */
export const MANUAL_HOLD_KINDS = ["parts", "access", "other"] as const;
export type ManualHoldKind = (typeof MANUAL_HOLD_KINDS)[number];

export const CANCEL_CODES = [
  "tenant_withdrew",
  "duplicate",
  "resolved_without_visit",
  "landlord_declined",
  "other",
] as const;
export type CancelCode = (typeof CANCEL_CODES)[number];

export const VIEWER_ROLES = ["admin", "worker", "landlord", "tenant"] as const;
export type ViewerRole = (typeof VIEWER_ROLES)[number];

/** Contract §1: what the viewer should do next. */
export const MY_ACTIONS = [
  "triage",
  "answer_info",
  "price_and_offer",
  "respond_offer",
  "review_worker_response",
  "approve_price",
  "review_landlord_response",
  "schedule_visit",
  "start_work",
  "complete_work",
  "review_change_order",
  "resolve_hold",
  "resume_work",
  "ratify_emergency",
  "verify_completion",
  "confirm_fix",
] as const;
export type MyAction = (typeof MY_ACTIONS)[number];

/** The only actions a worker can be given (contract §1). */
export const WORKER_ACTIONS = ["answer_info", "respond_offer", "start_work", "complete_work", "resume_work"] as const;
export type WorkerAction = (typeof WORKER_ACTIONS)[number];

/** The only actions a landlord can be given (contract §1). */
export const LANDLORD_ACTIONS = ["answer_info", "approve_price", "ratify_emergency"] as const;
export type LandlordAction = (typeof LANDLORD_ACTIONS)[number];

/** The only actions a tenant can be given (contract §1). */
export const TENANT_ACTIONS = ["answer_info", "confirm_fix"] as const;
export type TenantAction = (typeof TENANT_ACTIONS)[number];

export const WAITING_ON = ["office", "worker", "landlord", "tenant"] as const;
export type WaitingOn = (typeof WAITING_ON)[number];
/** Role-safety rule (§1): a tenant waits only on the office or the worker. */
export const TENANT_WAITING_ON = ["office", "worker"] as const;
export type TenantWaitingOn = (typeof TENANT_WAITING_ON)[number];
/** Role-safety rule (§1): a worker never sees `landlord`. */
export const WORKER_WAITING_ON = ["office"] as const; // contract amendment 1 §6.4: office or null only
export type WorkerWaitingOn = (typeof WORKER_WAITING_ON)[number];

export const INFO_PARTIES = ["tenant", "worker", "landlord"] as const;
export type InfoParty = (typeof INFO_PARTIES)[number];

export const MARKUP_FLAGS = ["in_band", "out_of_band", "above_35", "below_cost"] as const;

export const OFFER_STATUSES = [
  "open",
  "accepted",
  "countered",
  "declined",
  "info_requested",
  "withdrawn",
  "expired",
  "superseded",
] as const;
export type OfferStatus = (typeof OFFER_STATUSES)[number];

export const APPROVAL_STATUSES = [
  "not_requested",
  "pending",
  "approved",
  "rejected",
  "info_requested",
  "reconsideration_requested",
  "withdrawn",
  "expired",
  "superseded",
  "auto_approved_nte",
  "emergency_pending_ratification",
  "ratified",
  "disputed",
  "grandfathered",
] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

export const APPROVAL_KINDS = ["initial", "change_order", "emergency_ratification"] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];

export const CHANGE_ORDER_STATUSES = ["proposed", "admin_accepted", "rejected", "withdrawn", "applied"] as const;
export type ChangeOrderStatus = (typeof CHANGE_ORDER_STATUSES)[number];

export const OFFER_EVENT_KINDS = [
  "offer",
  "worker_counter",
  "admin_counter",
  "accept",
  "decline",
  "info_request",
  "info_reply",
  "withdraw",
  "expire",
] as const;
export type OfferEventKind = (typeof OFFER_EVENT_KINDS)[number];

export const VISIT_STATUSES = ["planned", "done", "missed", "cancelled"] as const;
export type VisitStatus = (typeof VISIT_STATUSES)[number];

export const PRICE_VERSION_KINDS = [
  "initial",
  "worker_counter",
  "admin_counter",
  "change_order",
  "reconsideration",
  "emergency",
  "final",
  "legacy",
  "warranty",
  "cancellation",
] as const;
export const PRICE_VERSION_STATUSES = ["draft", "proposed", "approved", "superseded", "rejected", "legacy"] as const;

export const QUEUE_FILTERS = ["needs_office", "waiting_worker", "waiting_landlord", "all_open"] as const;
export type QueueFilter = (typeof QUEUE_FILTERS)[number];

// Compile-time: the unions above match the DB row types in types.supabase.ts.
type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const _unionsMatch: [
  Same<WorkStage, MaintenanceWorkStage>,
  Same<HoldKind, MaintenanceHoldKind>,
  Same<CancelCode, MaintenanceCancelCode>,
  Same<(typeof MARKUP_FLAGS)[number], MarkupFlag>,
  Same<(typeof PRICE_VERSION_KINDS)[number], MaintenancePriceVersionKind>,
  Same<(typeof PRICE_VERSION_STATUSES)[number], MaintenancePriceVersionStatus>,
] = [true, true, true, true, true, true];
void _unionsMatch;

// ─────────────────────────────────────────────────────────────────────────────
// zod building blocks
// ─────────────────────────────────────────────────────────────────────────────

/** Integer cents (may be negative: deltas, discounts, implied markup on an override). */
export const centsSchema = z
  .number()
  .refine((n) => Number.isSafeInteger(n), { message: "Expected a safe integer number of cents" });
const bpsSchema = z.number().int();
const idSchema = z.number().int().refine((n) => Number.isSafeInteger(n), { message: "Expected a safe integer id" });
const timestampSchema = z.string();
const nullableTimestamp = timestampSchema.nullable();

const workStageSchema = z.enum(WORK_STAGES);
const holdKindSchema = z.enum(HOLD_KINDS).nullable();
const myActionSchema = z.enum(MY_ACTIONS).nullable();
const waitingOnSchema = z.enum(WAITING_ON).nullable();
const markupFlagSchema = z.enum(MARKUP_FLAGS);

/** A jsonb[] function returns SQL NULL when there are no rows; read that as []. */
export function listOf<T extends z.ZodTypeAny>(item: T) {
  return z
    .array(item)
    .nullable()
    .transform((rows) => rows ?? []);
}

/** `id` under either `id` or the given alias (e.g. `offer_id`): normalised to `id`. */
function withIdAlias<T extends z.ZodRawShape>(alias: string, shape: T) {
  return z.preprocess((value) => {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      const v = value as Record<string, unknown>;
      if (v.id === undefined && v[alias] !== undefined) return { ...v, id: v[alias] };
    }
    return value;
  }, z.object(shape));
}

export const visitSchema = z.object({
  visit_no: z.number().int(),
  window_start: timestampSchema,
  window_end: nullableTimestamp,
  status: z.enum(VISIT_STATUSES),
});
export type WorkflowVisit = z.infer<typeof visitSchema>;

// ── Admin pieces ────────────────────────────────────────────────────────────

export const priceLineSchema = z.object({
  id: idSchema.optional(),
  version_id: idSchema.optional(),
  line_no: z.number().int().optional(),
  kind: z.enum(PRICE_LINE_KINDS),
  description: z.string().nullable().optional(),
  amount_cents: centsSchema,
  markup_applies: z.boolean().nullable().optional(),
  receipt_photo_id: idSchema.nullable().optional(),
  created_at: timestampSchema.optional(),
});
export type WorkflowPriceLineRow = z.infer<typeof priceLineSchema>;

export const priceVersionSchema = z.object({
  id: idSchema,
  request_id: idSchema,
  version_no: z.number().int(),
  kind: z.enum(PRICE_VERSION_KINDS),
  status: z.enum(PRICE_VERSION_STATUSES),
  currency: z.string().optional(),
  worker_comp_cents: centsSchema,
  materials_cents: centsSchema,
  pass_through_cents: centsSchema,
  fee_cents: centsSchema,
  discount_cents: centsSchema,
  tax_cents: centsSchema,
  markup_base_cents: centsSchema,
  cost_cents: centsSchema,
  markup_bps: bpsSchema.nullable(),
  markup_source: z.string(),
  markup_cents: centsSchema.nullable(),
  landlord_price_cents: centsSchema.nullable(),
  is_override: z.boolean(),
  override_reason: z.string().nullable().optional(),
  markup_flag: markupFlagSchema.nullable(),
  /** False only on backfilled legacy versions whose worker cost was never recorded (W1); exclude from profit figures. */
  cost_known: z.boolean().optional(),
  band_min_bps: bpsSchema.optional(),
  band_max_bps: bpsSchema.optional(),
  gross_profit_cents: centsSchema.nullable(),
  supersedes_id: idSchema.nullable().optional(),
  landlord_id_snapshot: idSchema.nullable().optional(),
  scope_text_worker: z.string().nullable().optional(),
  scope_text_landlord: z.string().nullable().optional(),
  scope_hash: z.string().nullable().optional(),
  approved_at: nullableTimestamp.optional(),
  created_by: z.string().nullable().optional(),
  created_at: timestampSchema,
  idempotency_key: z.string().nullable().optional(),
  lines: listOf(priceLineSchema),
  margin_bps: bpsSchema.nullable(),
  effective_markup_bps: bpsSchema.nullable(),
});
export type WorkflowPriceVersion = z.infer<typeof priceVersionSchema>;

export const offerEventSchema = z.object({
  id: idSchema.optional(),
  offer_id: idSchema.optional(),
  seq: z.number().int().optional(),
  kind: z.enum(OFFER_EVENT_KINDS),
  actor_role: z.enum(["admin", "maintenance", "worker", "system"]),
  actor_user_id: z.string().nullable().optional(),
  worker_amount_cents: centsSchema.nullable(),
  reason: z.string().nullable(),
  created_at: timestampSchema,
});
export type WorkflowOfferEvent = z.infer<typeof offerEventSchema>;

export const adminOfferSchema = withIdAlias("offer_id", {
  id: idSchema,
  request_id: idSchema.optional(),
  price_version_id: idSchema,
  staff_id: idSchema.nullable(),
  currency: z.string().optional(),
  worker_amount_cents: centsSchema,
  status: z.enum(OFFER_STATUSES),
  expires_at: nullableTimestamp,
  responded_at: nullableTimestamp.optional(),
  response_reason: z.string().nullable().optional(),
  idempotency_key: z.string().nullable().optional(),
  created_by: z.string().nullable().optional(),
  created_at: timestampSchema,
  updated_at: timestampSchema.optional(),
  events: listOf(offerEventSchema),
});
export type WorkflowAdminOffer = z.infer<typeof adminOfferSchema>;

export const adminApprovalSchema = withIdAlias("approval_id", {
  id: idSchema,
  request_id: idSchema.optional(),
  price_version_id: idSchema,
  landlord_id: idSchema.optional(),
  currency: z.string().optional(),
  landlord_price_cents: centsSchema,
  scope_text: z.string().nullable().optional(),
  status: z.enum(APPROVAL_STATUSES),
  kind: z.enum(APPROVAL_KINDS).optional(),
  requested_at: nullableTimestamp.optional(),
  responded_by: z.string().nullable().optional(),
  responded_at: nullableTimestamp.optional(),
  response_note: z.string().nullable().optional(),
  reconsider_target_cents: centsSchema.nullable().optional(),
  expires_at: nullableTimestamp,
  idempotency_key: z.string().nullable().optional(),
  created_by: z.string().nullable().optional(),
  created_at: timestampSchema,
});
export type WorkflowAdminApproval = z.infer<typeof adminApprovalSchema>;

export const adminChangeOrderSchema = withIdAlias("change_order_id", {
  id: idSchema,
  request_id: idSchema.optional(),
  seq: z.number().int().optional(),
  staff_id: idSchema.nullable().optional(),
  requested_by_role: z.enum(["admin", "maintenance", "worker"]).optional(),
  requested_by: z.string().nullable().optional(),
  scope_change: z.string(),
  currency: z.string().optional(),
  worker_delta_cents: centsSchema,
  materials_delta_cents: centsSchema,
  reason: z.string().nullable(),
  is_material: z.boolean().nullable().optional(),
  status: z.enum(CHANGE_ORDER_STATUSES),
  resulting_price_version_id: idSchema.nullable().optional(),
  decided_by: z.string().nullable().optional(),
  decided_at: nullableTimestamp.optional(),
  created_at: timestampSchema,
});
export type WorkflowAdminChangeOrder = z.infer<typeof adminChangeOrderSchema>;

export const workflowEventSchema = z.object({
  id: idSchema,
  request_id: idSchema.nullable().optional(),
  event_type: z.string(),
  axis: z.enum(["operational", "approval", "financial"]).optional(),
  from_state: z.string().nullable().optional(),
  to_state: z.string().nullable().optional(),
  entity: z.string().nullable().optional(),
  entity_id: idSchema.nullable().optional(),
  actor_user_id: z.string().nullable().optional(),
  actor_role: z.string().nullable().optional(),
  payload: z.unknown().optional(),
  reason: z.string().nullable().optional(),
  dedupe_key: z.string().nullable().optional(),
  txid: z.number().optional(),
  created_at: timestampSchema,
});
export type WorkflowEvent = z.infer<typeof workflowEventSchema>;

export const markupRuleSchema = z.object({
  bps: bpsSchema,
  min_bps: bpsSchema,
  max_bps: bpsSchema,
  source: z.string(),
});
export type WorkflowMarkupRule = z.infer<typeof markupRuleSchema>;

// ── Worker / landlord pieces ────────────────────────────────────────────────

export const myOfferSchema = z.object({
  offer_id: idSchema,
  status: z.enum(OFFER_STATUSES),
  worker_amount_cents: centsSchema,
  expires_at: nullableTimestamp,
  scope_text: z.string().nullable(),
  events: listOf(
    z.object({
      kind: z.enum(OFFER_EVENT_KINDS),
      worker_amount_cents: centsSchema.nullable(),
      reason: z.string().nullable(),
      actor_role: z.enum(["admin", "maintenance", "worker", "system"]),
      created_at: timestampSchema,
    }),
  ),
});
export type WorkflowMyOffer = z.infer<typeof myOfferSchema>;

export const myChangeOrderSchema = z.object({
  id: idSchema,
  status: z.enum(CHANGE_ORDER_STATUSES),
  scope_change: z.string(),
  worker_delta_cents: centsSchema,
  materials_delta_cents: centsSchema,
  reason: z.string().nullable(),
});
export type WorkflowMyChangeOrder = z.infer<typeof myChangeOrderSchema>;

export const myApprovalSchema = z.object({
  approval_id: idSchema,
  status: z.enum(APPROVAL_STATUSES),
  kind: z.enum(APPROVAL_KINDS),
  landlord_price_cents: centsSchema,
  previous_approved_cents: centsSchema.nullable(),
  scope_text: z.string().nullable(),
  expires_at: nullableTimestamp,
});
export type WorkflowMyApproval = z.infer<typeof myApprovalSchema>;

// ── get_request_workflow ────────────────────────────────────────────────────

const commonV2 = {
  request_id: idSchema,
  workflow_version: z.literal(2),
  work_stage: workStageSchema,
  row_version: z.number().int(),
  my_action: myActionSchema,
  waiting_on: waitingOnSchema,
  hold_kind: holdKindSchema,
  is_emergency: z.boolean(),
  visit: visitSchema.nullable(),
};

export const adminWorkflowSchema = z.object({
  ...commonV2,
  viewer_role: z.literal("admin"),
  current_version_id: idSchema.nullable(),
  approved_version_id: idSchema.nullable(),
  info_requested_from: z.enum(INFO_PARTIES).nullable(),
  emergency: z
    .object({ version_id: idSchema, until: nullableTimestamp, reason: z.string().nullable() })
    .nullable(),
  versions: listOf(priceVersionSchema),
  offers: listOf(adminOfferSchema),
  approvals: listOf(adminApprovalSchema),
  change_orders: listOf(adminChangeOrderSchema),
  events: listOf(workflowEventSchema),
  markup_rule: markupRuleSchema.nullable(),
  /** W3 (wave 3 contract §1.3): the finance cache row plus invoice, transactions, payout items. */
  finance: adminFinanceSchema.nullable().optional(),
});

export const workerWorkflowSchema = z.object({
  ...commonV2,
  viewer_role: z.literal("worker"),
  my_action: z.enum(WORKER_ACTIONS).nullable(),
  waiting_on: z.enum(WORKER_WAITING_ON).nullable(),
  my_offer: myOfferSchema.nullable(),
  my_change_orders: listOf(myChangeOrderSchema),
  authorized: z.boolean(),
  /**
   * Amendment 2: the assigned worker's own comp on the price the job runs on
   * (approved, else the emergency version); null when not assigned or cancelled.
   * "You'll earn" reads this so it follows every approved change.
   */
  my_comp_cents: centsSchema.nullable().optional(),
  /** W3 (wave 3 contract §1.3): own payout only — {amount_cents, status, paid_at}. */
  my_payout: myPayoutSchema.nullable().optional(),
});

export const landlordWorkflowSchema = z.object({
  ...commonV2,
  viewer_role: z.literal("landlord"),
  my_action: z.enum(LANDLORD_ACTIONS).nullable(),
  my_approval: myApprovalSchema.nullable(),
  approved_price_cents: centsSchema.nullable(),
  /** W3 (wave 3 contract §1.3): own invoice only — never the worker comp. */
  my_invoice: myInvoiceSchema.nullable().optional(),
});

/** Role-safe: no money keys survive parsing, and `waiting_on` is never `landlord`. */
export const tenantWorkflowSchema = z.object({
  ...commonV2,
  viewer_role: z.literal("tenant"),
  my_action: z.enum(TENANT_ACTIONS).nullable(),
  waiting_on: z.enum(TENANT_WAITING_ON).nullable(),
});

export const workflowV1Schema = z.object({
  request_id: idSchema,
  workflow_version: z.literal(1),
});

export const workflowV2Schema = z.discriminatedUnion("viewer_role", [
  adminWorkflowSchema,
  workerWorkflowSchema,
  landlordWorkflowSchema,
  tenantWorkflowSchema,
]);

export const requestWorkflowSchema = z.union([workflowV1Schema, workflowV2Schema]);

export type AdminWorkflowView = z.infer<typeof adminWorkflowSchema>;
export type WorkerWorkflowView = z.infer<typeof workerWorkflowSchema>;
export type LandlordWorkflowView = z.infer<typeof landlordWorkflowSchema>;
export type TenantWorkflowView = z.infer<typeof tenantWorkflowSchema>;
/** v1 short form: the client keeps the legacy UI. */
export type RequestWorkflowV1 = z.infer<typeof workflowV1Schema>;
export type RequestWorkflowV2 = AdminWorkflowView | WorkerWorkflowView | LandlordWorkflowView | TenantWorkflowView;
export type RequestWorkflow = RequestWorkflowV1 | RequestWorkflowV2;

export function isV2Workflow(view: RequestWorkflow): view is RequestWorkflowV2 {
  return view.workflow_version === 2;
}

// ── Lists ───────────────────────────────────────────────────────────────────

export const myOfferRowSchema = z.object({
  offer_id: idSchema,
  request_id: idSchema,
  request_number: z.string(),
  title: z.string(),
  category: z.string().nullable(),
  area_label: z.string().nullable(),
  worker_amount_cents: centsSchema,
  status: z.enum(OFFER_STATUSES),
  expires_at: nullableTimestamp,
  priority: z.string().nullable(),
});
export type MyOfferRow = z.infer<typeof myOfferRowSchema>;

export const pendingApprovalRowSchema = z.object({
  approval_id: idSchema,
  request_id: idSchema,
  request_number: z.string(),
  title: z.string(),
  property_name: z.string().nullable(),
  unit_name: z.string().nullable(),
  landlord_price_cents: centsSchema,
  kind: z.enum(APPROVAL_KINDS),
  expires_at: nullableTimestamp,
  previous_approved_cents: centsSchema.nullable(),
});
export type PendingApprovalRow = z.infer<typeof pendingApprovalRowSchema>;

export const adminQueueRowSchema = z.object({
  request_id: idSchema,
  request_number: z.string(),
  title: z.string(),
  work_stage: workStageSchema,
  my_action: myActionSchema,
  waiting_on: waitingOnSchema,
  priority: z.string().nullable(),
  is_emergency: z.boolean(),
  current_landlord_price_cents: centsSchema.nullable(),
  markup_flag: markupFlagSchema.nullable(),
  updated_at: timestampSchema,
});
export type AdminQueueRow = z.infer<typeof adminQueueRowSchema>;

// ── Mutation envelope (§0.1) ────────────────────────────────────────────────

export const emptyResultSchema = z
  .record(z.string(), z.unknown())
  .nullish()
  .transform((r) => r ?? {});

export function envelopeSchema<R extends z.ZodTypeAny>(result: R) {
  return z.object({
    request_id: idSchema,
    row_version: z.number().int(),
    work_stage: workStageSchema,
    result,
  });
}

export const mutationEnvelopeSchema = envelopeSchema(emptyResultSchema);
export type MutationEnvelope<R = Record<string, unknown>> = {
  request_id: number;
  row_version: number;
  work_stage: WorkStage;
  result: R;
};

export const createOfferResultSchema = z.object({ version_id: idSchema, offer_id: idSchema });
export const adminRespondResultSchema = z
  .object({ version_id: idSchema.nullable().optional() })
  .nullish()
  .transform((r) => r ?? {});
export const adminRepriceResultSchema = z.object({ version_id: idSchema, approval_id: idSchema });
export const proposeChangeOrderResultSchema = z.object({ change_order_id: idSchema });
export const decideChangeOrderResultSchema = z.object({
  version_id: idSchema.nullable().optional(),
  material: z.boolean(),
});

export type CreateOfferResult = z.infer<typeof createOfferResultSchema>;
export type AdminRespondResult = z.infer<typeof adminRespondResultSchema>;
export type AdminRepriceResult = z.infer<typeof adminRepriceResultSchema>;
export type ProposeChangeOrderResult = z.infer<typeof proposeChangeOrderResultSchema>;
export type DecideChangeOrderResult = z.infer<typeof decideChangeOrderResultSchema>;
