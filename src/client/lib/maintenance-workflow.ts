/**
 * Maintenance workflow v2: client data layer.
 *
 * Implements the frozen Wave 2 RPC contract
 * (docs/plans/maintenance-workflow-v2-rpc-contract.md):
 *
 * - TypeScript types and zod schemas for every read RPC shape (§2) and the
 *   mutation envelope (§0.1). Every response is parsed; a mismatch throws a
 *   `WorkflowError` instead of letting a malformed row reach the UI.
 * - One typed wrapper per RPC (§2, §3). camelCase params map to `p_*`; every
 *   argument is sent (null when absent) so PostgREST resolves the overload.
 * - Error mapping per §0.2 into `WorkflowError.kind`, with one automatic retry
 *   of a real serialization failure (`40001`).
 * - `pricingPreviewFromForm`: the admin composer's display model on top of
 *   `computePricePreview` (plan §11).
 *
 * Money in and out is integer cents (`number`), checked with
 * `Number.isSafeInteger`. Rates are integer basis points (2000 = 20.00%).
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
import { formatCents } from "./money";
import {
  computePricePreview,
  DEFAULT_BAND,
  PRICE_LINE_KINDS,
  PriceInputError,
  type MarkupChoice,
  type PriceBand,
  type PriceLineKind,
  type PricePreview,
} from "./pricing";
import { supabase } from "./supabase";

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
// Errors (contract §0.2)
// ─────────────────────────────────────────────────────────────────────────────

export type WorkflowErrorKind =
  | "superseded"
  | "invalid_transition"
  | "needs_approval"
  | "over_emergency_cap"
  | "offer_closed"
  | "not_v2"
  | "feature_off"
  | "forbidden"
  | "not_found"
  | "invalid_input"
  | "serialization"
  | "network"
  | "unknown";

/** The shape of supabase-js `PostgrestError` that the mapping reads. */
export interface PostgrestErrorLike {
  message?: string | null;
  code?: string | null;
  hint?: string | null;
  details?: string | null;
}

/** `code` on a WorkflowError raised by this module rather than the server. */
export const CLIENT_SCHEMA_CODE = "CLIENT_SCHEMA";
export const CLIENT_INPUT_CODE = "CLIENT_INPUT";

const P0001_HINTS: Record<string, WorkflowErrorKind> = {
  SUPERSEDED: "superseded",
  INVALID_TRANSITION: "invalid_transition",
  NEEDS_APPROVAL: "needs_approval",
  OVER_EMERGENCY_CAP: "over_emergency_cap",
  OFFER_CLOSED: "offer_closed",
  NOT_V2: "not_v2",
  FEATURE_OFF: "feature_off",
};

export interface WorkflowErrorInit {
  kind: WorkflowErrorKind;
  message: string;
  code?: string | null;
  hint?: string | null;
  details?: string | null;
  field?: string;
  rpc?: string;
  /** zod issues when the response did not match the contract. */
  issues?: z.ZodIssue[];
  cause?: unknown;
}

export class WorkflowError extends Error {
  readonly kind: WorkflowErrorKind;
  /** SQLSTATE (or PostgREST code), `CLIENT_SCHEMA` / `CLIENT_INPUT` for client-side failures. */
  readonly code: string | null;
  readonly hint: string | null;
  readonly details: string | null;
  /** The input field at fault (`22023` HINT without a leading `p_`, or the client-side check). */
  readonly field?: string;
  /** RPC name, when the error came from a call. */
  readonly rpc?: string;
  readonly issues?: z.ZodIssue[];

  constructor(init: WorkflowErrorInit) {
    super(init.message, init.cause === undefined ? undefined : { cause: init.cause });
    this.name = "WorkflowError";
    this.kind = init.kind;
    this.code = init.code ?? null;
    this.hint = init.hint ?? null;
    this.details = init.details ?? null;
    if (init.field !== undefined) this.field = init.field;
    if (init.rpc !== undefined) this.rpc = init.rpc;
    if (init.issues !== undefined) this.issues = init.issues;
  }

  /** The client should refetch `get_request_workflow` (§0.2 "refetch"). */
  get shouldRefetch(): boolean {
    return this.kind === "superseded" || this.kind === "invalid_transition" || this.kind === "offer_closed";
  }
}

export function isWorkflowError(error: unknown, kind?: WorkflowErrorKind): error is WorkflowError {
  return error instanceof WorkflowError && (kind === undefined || error.kind === kind);
}

/** PostgREST codes for a missing / bad / expired JWT: treat as "not allowed". */
const AUTH_CODES = new Set(["PGRST301", "PGRST302", "PGRST303"]);

/** Kind for a supabase-js error (contract §0.2). `status` is the HTTP status when known (0 = no response). */
export function workflowErrorKind(error: PostgrestErrorLike, status?: number): WorkflowErrorKind {
  const code = (error.code ?? "").trim();
  const hint = (error.hint ?? "").trim().toUpperCase();
  switch (code) {
    case "P0001":
      return P0001_HINTS[hint] ?? "unknown";
    case "42501":
      return "forbidden";
    case "P0002":
      return "not_found";
    case "22023":
      return "invalid_input";
    case "40001":
      return "serialization";
  }
  if (AUTH_CODES.has(code)) return "forbidden";
  if (code === "" && (status === 0 || /^(FetchError|TypeError|AbortError|TimeoutError)\b/.test(error.message ?? ""))) {
    return "network";
  }
  return "unknown";
}

function fieldFromHint(hint: string | null | undefined): string | undefined {
  const h = (hint ?? "").trim();
  if (!h) return undefined;
  return h.startsWith("p_") ? h.slice(2) : h;
}

/** A `WorkflowError` from a supabase-js `PostgrestError` (or anything with code / hint / message). */
export function toWorkflowError(error: PostgrestErrorLike, opts: { rpc?: string; status?: number } = {}): WorkflowError {
  const kind = workflowErrorKind(error, opts.status);
  return new WorkflowError({
    kind,
    message: error.message?.trim() || "The request failed.",
    code: error.code ?? null,
    hint: error.hint ?? null,
    details: error.details ?? null,
    field: kind === "invalid_input" ? fieldFromHint(error.hint) : undefined,
    rpc: opts.rpc,
    cause: error,
  });
}

function inputError(field: string, message: string, rpc?: string): WorkflowError {
  return new WorkflowError({ kind: "invalid_input", message, code: CLIENT_INPUT_CODE, field, rpc });
}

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
function listOf<T extends z.ZodTypeAny>(item: T) {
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
});

export const workerWorkflowSchema = z.object({
  ...commonV2,
  viewer_role: z.literal("worker"),
  waiting_on: z.enum(WORKER_WAITING_ON).nullable(),
  my_offer: myOfferSchema.nullable(),
  my_change_orders: listOf(myChangeOrderSchema),
  authorized: z.boolean(),
});

export const landlordWorkflowSchema = z.object({
  ...commonV2,
  viewer_role: z.literal("landlord"),
  my_approval: myApprovalSchema.nullable(),
  approved_price_cents: centsSchema.nullable(),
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

const emptyResultSchema = z
  .record(z.string(), z.unknown())
  .nullish()
  .transform((r) => r ?? {});

function envelopeSchema<R extends z.ZodTypeAny>(result: R) {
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
export const proposeChangeOrderResultSchema = z.object({ change_order_id: idSchema });
export const decideChangeOrderResultSchema = z.object({
  version_id: idSchema.nullable().optional(),
  material: z.boolean(),
});

export type CreateOfferResult = z.infer<typeof createOfferResultSchema>;
export type AdminRespondResult = z.infer<typeof adminRespondResultSchema>;
export type ProposeChangeOrderResult = z.infer<typeof proposeChangeOrderResultSchema>;
export type DecideChangeOrderResult = z.infer<typeof decideChangeOrderResultSchema>;

// ─────────────────────────────────────────────────────────────────────────────
// RPC transport
// ─────────────────────────────────────────────────────────────────────────────

export interface RpcResponse {
  data: unknown;
  error: PostgrestErrorLike | null;
  /** HTTP status; supabase-js sets 0 when no response arrived. */
  status?: number;
}

/** The slice of the supabase client the wrappers use (so tests can pass a fake). */
export interface RpcClient {
  rpc(fn: string, args?: Record<string, unknown>): PromiseLike<RpcResponse>;
}

async function callOnce(client: RpcClient, fn: string, args: Record<string, unknown>): Promise<unknown> {
  let res: RpcResponse;
  try {
    res = await client.rpc(fn, args);
  } catch (cause) {
    throw new WorkflowError({
      kind: "network",
      message: cause instanceof Error ? cause.message : "Network request failed.",
      rpc: fn,
      cause,
    });
  }
  if (res.error) throw toWorkflowError(res.error, { rpc: fn, status: res.status });
  return res.data;
}

/**
 * Calls an RPC; a real serialization failure (`40001`) is retried once, with
 * the same arguments (and so the same idempotency key: a replay is safe).
 */
async function callRpc(client: RpcClient, fn: string, args: Record<string, unknown>): Promise<unknown> {
  try {
    return await callOnce(client, fn, args);
  } catch (error) {
    if (isWorkflowError(error, "serialization")) return callOnce(client, fn, args);
    throw error;
  }
}

function parseWith<S extends z.ZodTypeAny>(schema: S, data: unknown, rpc: string): z.output<S> {
  const parsed = schema.safeParse(data);
  if (parsed.success) return parsed.data;
  throw new WorkflowError({
    kind: "unknown",
    code: CLIENT_SCHEMA_CODE,
    message: `Unexpected response from ${rpc}.`,
    rpc,
    issues: parsed.error.issues,
    cause: parsed.error,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Input validation
// ─────────────────────────────────────────────────────────────────────────────

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Every mutation's last two arguments (§0). */
export interface MutationGuard {
  /** The request's `row_version` as last read. */
  expectedVersion: number;
  /** One UUID per user intent (see `useIdempotencyKey`). */
  idempotencyKey: string;
}

type Field = string;

function checkId(value: number, field: Field, rpc: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) throw inputError(field, `${field} must be a positive whole number.`, rpc);
  return value;
}

function checkCents(
  value: number | null | undefined,
  field: Field,
  rpc: string,
  opts: { allowNegative?: boolean; required?: boolean } = {},
): number | null {
  if (value === null || value === undefined) {
    if (opts.required) throw inputError(field, `${field} is required.`, rpc);
    return null;
  }
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw inputError(field, `${field} must be a whole number of cents.`, rpc);
  }
  if (!opts.allowNegative && value < 0) throw inputError(field, `${field} cannot be negative.`, rpc);
  return value;
}

function checkBps(value: number | null | undefined, field: Field, rpc: string): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isSafeInteger(value) || value < 0 || value > 10000) {
    throw inputError(field, `${field} must be between 0 and 10000 basis points.`, rpc);
  }
  return value;
}

function checkOneOf<T extends string>(value: T, allowed: readonly T[], field: Field, rpc: string): T {
  if (!allowed.includes(value)) throw inputError(field, `${field} must be one of ${allowed.join(", ")}.`, rpc);
  return value;
}

function checkText(value: string | null | undefined, field: Field, rpc: string, required = false): string | null {
  const text = typeof value === "string" ? value.trim() : "";
  if (!text) {
    if (required) throw inputError(field, `${field} is required.`, rpc);
    return null;
  }
  return text;
}

function checkTime(value: string | Date | null | undefined, field: Field, rpc: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw inputError(field, `${field} must be a valid date and time.`, rpc);
  return value instanceof Date ? value.toISOString() : value;
}

function checkDate(value: string | null | undefined, field: Field, rpc: string): string | null {
  if (value === null || value === undefined || value === "") return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(Date.parse(`${value}T00:00:00Z`))) {
    throw inputError(field, `${field} must be a date (YYYY-MM-DD).`, rpc);
  }
  return value;
}

function guardArgs(guard: MutationGuard, rpc: string) {
  if (!Number.isSafeInteger(guard.expectedVersion) || guard.expectedVersion < 0) {
    throw inputError("expectedVersion", "expectedVersion must be a whole number.", rpc);
  }
  if (typeof guard.idempotencyKey !== "string" || !UUID_RE.test(guard.idempotencyKey)) {
    throw inputError("idempotencyKey", "idempotencyKey must be a UUID.", rpc);
  }
  return { p_expected_version: guard.expectedVersion, p_idempotency_key: guard.idempotencyKey };
}

/** A price line as `p_lines` takes it (contract §3 `mr_create_offer`). */
export interface WorkflowPriceLine {
  kind: PriceLineKind;
  description?: string | null;
  amount_cents: number;
  markup_applies?: boolean | null;
}

function checkLines(lines: readonly WorkflowPriceLine[] | null | undefined, field: Field, rpc: string, required: boolean) {
  if (lines === null || lines === undefined) {
    if (required) throw inputError(field, `${field} is required.`, rpc);
    return null;
  }
  if (!Array.isArray(lines)) throw inputError(field, `${field} must be a list of price lines.`, rpc);
  return lines.map((line, i) => {
    const at = `${field}[${i}]`;
    if (!line || typeof line !== "object") throw inputError(at, `${at} must be a price line.`, rpc);
    checkOneOf(line.kind, PRICE_LINE_KINDS, `${at}.kind`, rpc);
    const amount = checkCents(line.amount_cents, `${at}.amount_cents`, rpc, { required: true });
    const out: Record<string, unknown> = {
      kind: line.kind,
      description: line.description?.trim() || null,
      amount_cents: amount,
    };
    if (line.markup_applies !== undefined && line.markup_applies !== null) {
      if (typeof line.markup_applies !== "boolean") {
        throw inputError(`${at}.markup_applies`, `${at}.markup_applies must be true or false.`, rpc);
      }
      out.markup_applies = line.markup_applies;
    }
    return out;
  });
}

/** Percent markup, flat markup, or neither (the resolved rule applies). At most one. */
export interface MarkupArgs {
  markupBps?: number | null;
  markupFlatCents?: number | null;
}

function markupArgs(input: MarkupArgs, rpc: string) {
  const bps = checkBps(input.markupBps, "markupBps", rpc);
  const flat = checkCents(input.markupFlatCents, "markupFlatCents", rpc);
  if (bps !== null && flat !== null) {
    throw inputError("markup", "Give a markup percentage or a flat markup, not both.", rpc);
  }
  return { p_markup_bps: bps, p_markup_flat_cents: flat };
}

// ─────────────────────────────────────────────────────────────────────────────
// Wrapper params
// ─────────────────────────────────────────────────────────────────────────────

export type WorkerRespondAction = "accept" | "counter" | "decline" | "ask";
export type AdminRespondAction = "accept_counter" | "counter" | "reject_counter";
export type LandlordDecision = "approve" | "reject" | "ask" | "reconsider";
export type RatifyDecision = "ratify" | "dispute";
export type ChangeOrderDecision = "accept" | "reject";

export const WORKER_RESPOND_ACTIONS: readonly WorkerRespondAction[] = ["accept", "counter", "decline", "ask"];
export const ADMIN_RESPOND_ACTIONS: readonly AdminRespondAction[] = ["accept_counter", "counter", "reject_counter"];
export const LANDLORD_DECISIONS: readonly LandlordDecision[] = ["approve", "reject", "ask", "reconsider"];
export const RATIFY_DECISIONS: readonly RatifyDecision[] = ["ratify", "dispute"];
export const CHANGE_ORDER_DECISIONS: readonly ChangeOrderDecision[] = ["accept", "reject"];

type TimeInput = string | Date;

export interface TriageParams extends MutationGuard {
  requestId: number;
  priority: string;
  category: string;
}
export interface RequestInfoParams extends MutationGuard {
  requestId: number;
  from: InfoParty;
  question: string;
}
export interface ProvideInfoParams extends MutationGuard {
  requestId: number;
  answer: string;
}
export interface CreateOfferParams extends MutationGuard, MarkupArgs {
  requestId: number;
  /** Target worker (not identity). */
  staffId: number;
  lines: readonly WorkflowPriceLine[];
  landlordOverrideCents?: number | null;
  note?: string | null;
  scopeWorker?: string | null;
  scopeLandlord?: string | null;
  /** Defaults on the server from the TTL settings. */
  expiresAt?: TimeInput | null;
}
export interface WorkerRespondParams extends MutationGuard {
  offerId: number;
  action: WorkerRespondAction;
  counterCents?: number | null;
  reason?: string | null;
}
export interface AdminRespondParams extends MutationGuard, MarkupArgs {
  offerId: number;
  action: AdminRespondAction;
  compCents?: number | null;
  overrideCents?: number | null;
  reason?: string | null;
}
export interface WithdrawOfferParams extends MutationGuard {
  requestId: number;
  reason?: string | null;
}
export interface ReassignParams extends MutationGuard {
  requestId: number;
  reason?: string | null;
}
export interface LandlordDecideParams extends MutationGuard {
  approvalId: number;
  decision: LandlordDecision;
  note?: string | null;
  targetCents?: number | null;
}
export interface RecordVerbalApprovalParams extends MutationGuard {
  approvalId: number;
  note: string;
}
export interface DeclareEmergencyParams extends MutationGuard {
  requestId: number;
  reason: string;
  staffId: number;
  lines: readonly WorkflowPriceLine[];
  until?: TimeInput | null;
}
export interface RatifyEmergencyParams extends MutationGuard {
  approvalId: number;
  decision: RatifyDecision;
  note?: string | null;
}
export interface ScheduleVisitParams extends MutationGuard {
  requestId: number;
  windowStart: TimeInput;
  windowEnd: TimeInput;
}
export interface RequestOnlyParams extends MutationGuard {
  requestId: number;
}
export interface HoldParams extends MutationGuard {
  requestId: number;
  holdKind: ManualHoldKind;
  note?: string | null;
  /** YYYY-MM-DD */
  followUp?: string | null;
}
export interface ProposeChangeOrderParams extends MutationGuard {
  requestId: number;
  scopeChange: string;
  workerDeltaCents: number;
  materialsDeltaCents: number;
  reason?: string | null;
}
export interface DecideChangeOrderParams extends MutationGuard, MarkupArgs {
  changeOrderId: number;
  action: ChangeOrderDecision;
  lines?: readonly WorkflowPriceLine[] | null;
  overrideCents?: number | null;
  reason?: string | null;
}
export interface MarkWorkCompleteParams extends MutationGuard {
  requestId: number;
  notes: string;
  finalLines?: readonly WorkflowPriceLine[] | null;
}
export interface VerifyAndCloseParams extends MutationGuard {
  requestId: number;
  note?: string | null;
}
export interface ReopenParams extends MutationGuard {
  requestId: number;
  reason: string;
}
export interface CancelParams extends MutationGuard {
  requestId: number;
  cancelCode: CancelCode;
  note?: string | null;
  feeCents?: number | null;
}

// ─────────────────────────────────────────────────────────────────────────────
// Wrappers
// ─────────────────────────────────────────────────────────────────────────────

/** All RPC wrappers bound to one client. The module's named exports use the app's supabase client. */
export function createWorkflowApi(client: RpcClient) {
  async function mutate<S extends z.ZodTypeAny>(
    rpc: string,
    args: Record<string, unknown>,
    guard: MutationGuard,
    result: S,
  ): Promise<MutationEnvelope<z.output<S>>> {
    const full = { ...args, ...guardArgs(guard, rpc) };
    const data = await callRpc(client, rpc, full);
    return parseWith(envelopeSchema(result), data, rpc) as MutationEnvelope<z.output<S>>;
  }

  return {
    // ── Reads (§2) ──
    async getRequestWorkflow(requestId: number): Promise<RequestWorkflow> {
      const rpc = "get_request_workflow";
      const data = await callRpc(client, rpc, { p_request_id: checkId(requestId, "requestId", rpc) });
      return parseWith(requestWorkflowSchema, data, rpc);
    },

    async listMyOffers(): Promise<MyOfferRow[]> {
      const rpc = "list_my_offers";
      return parseWith(listOf(myOfferRowSchema), await callRpc(client, rpc, {}), rpc);
    },

    async listMyPendingApprovals(): Promise<PendingApprovalRow[]> {
      const rpc = "list_my_pending_approvals";
      return parseWith(listOf(pendingApprovalRowSchema), await callRpc(client, rpc, {}), rpc);
    },

    async adminWorkflowQueue(filter: QueueFilter = "needs_office"): Promise<AdminQueueRow[]> {
      const rpc = "admin_workflow_queue";
      const data = await callRpc(client, rpc, { p_filter: checkOneOf(filter, QUEUE_FILTERS, "filter", rpc) });
      return parseWith(listOf(adminQueueRowSchema), data, rpc);
    },

    // ── Mutations (§3) ──
    async mrTriage(p: TriageParams): Promise<MutationEnvelope> {
      const rpc = "mr_triage";
      return mutate(
        rpc,
        {
          p_request_id: checkId(p.requestId, "requestId", rpc),
          p_priority: checkText(p.priority, "priority", rpc, true),
          p_category: checkText(p.category, "category", rpc, true),
        },
        p,
        emptyResultSchema,
      );
    },

    async mrRequestInfo(p: RequestInfoParams): Promise<MutationEnvelope> {
      const rpc = "mr_request_info";
      return mutate(
        rpc,
        {
          p_request_id: checkId(p.requestId, "requestId", rpc),
          p_from: checkOneOf(p.from, INFO_PARTIES, "from", rpc),
          p_question: checkText(p.question, "question", rpc, true),
        },
        p,
        emptyResultSchema,
      );
    },

    async mrProvideInfo(p: ProvideInfoParams): Promise<MutationEnvelope> {
      const rpc = "mr_provide_info";
      return mutate(
        rpc,
        {
          p_request_id: checkId(p.requestId, "requestId", rpc),
          p_answer: checkText(p.answer, "answer", rpc, true),
        },
        p,
        emptyResultSchema,
      );
    },

    async mrCreateOffer(p: CreateOfferParams): Promise<MutationEnvelope<CreateOfferResult>> {
      const rpc = "mr_create_offer";
      return mutate(
        rpc,
        {
          p_request_id: checkId(p.requestId, "requestId", rpc),
          p_staff_id: checkId(p.staffId, "staffId", rpc),
          p_lines: checkLines(p.lines, "lines", rpc, true),
          ...markupArgs(p, rpc),
          p_landlord_override_cents: checkCents(p.landlordOverrideCents, "landlordOverrideCents", rpc),
          p_note: checkText(p.note, "note", rpc),
          p_scope_worker: checkText(p.scopeWorker, "scopeWorker", rpc),
          p_scope_landlord: checkText(p.scopeLandlord, "scopeLandlord", rpc),
          p_expires_at: checkTime(p.expiresAt, "expiresAt", rpc),
        },
        p,
        createOfferResultSchema,
      );
    },

    async mrWorkerRespond(p: WorkerRespondParams): Promise<MutationEnvelope> {
      const rpc = "mr_worker_respond";
      const action = checkOneOf(p.action, WORKER_RESPOND_ACTIONS, "action", rpc);
      const counter = checkCents(p.counterCents, "counterCents", rpc, { required: action === "counter" });
      const reason = checkText(p.reason, "reason", rpc, action === "counter" || action === "ask");
      return mutate(
        rpc,
        {
          p_offer_id: checkId(p.offerId, "offerId", rpc),
          p_action: action,
          p_counter_cents: action === "counter" ? counter : null,
          p_reason: reason,
        },
        p,
        emptyResultSchema,
      );
    },

    async mrAdminRespond(p: AdminRespondParams): Promise<MutationEnvelope<AdminRespondResult>> {
      const rpc = "mr_admin_respond";
      return mutate(
        rpc,
        {
          p_offer_id: checkId(p.offerId, "offerId", rpc),
          p_action: checkOneOf(p.action, ADMIN_RESPOND_ACTIONS, "action", rpc),
          p_comp_cents: checkCents(p.compCents, "compCents", rpc, { required: p.action === "counter" }),
          ...markupArgs(p, rpc),
          p_override_cents: checkCents(p.overrideCents, "overrideCents", rpc),
          p_reason: checkText(p.reason, "reason", rpc),
        },
        p,
        adminRespondResultSchema,
      );
    },

    async mrWithdrawOffer(p: WithdrawOfferParams): Promise<MutationEnvelope> {
      const rpc = "mr_withdraw_offer";
      return mutate(
        rpc,
        { p_request_id: checkId(p.requestId, "requestId", rpc), p_reason: checkText(p.reason, "reason", rpc) },
        p,
        emptyResultSchema,
      );
    },

    async mrReassign(p: ReassignParams): Promise<MutationEnvelope> {
      const rpc = "mr_reassign";
      return mutate(
        rpc,
        { p_request_id: checkId(p.requestId, "requestId", rpc), p_reason: checkText(p.reason, "reason", rpc) },
        p,
        emptyResultSchema,
      );
    },

    async mrLandlordDecide(p: LandlordDecideParams): Promise<MutationEnvelope> {
      const rpc = "mr_landlord_decide";
      const decision = checkOneOf(p.decision, LANDLORD_DECISIONS, "decision", rpc);
      const reconsider = decision === "reconsider";
      const target = checkCents(p.targetCents, "targetCents", rpc, { required: reconsider });
      return mutate(
        rpc,
        {
          p_approval_id: checkId(p.approvalId, "approvalId", rpc),
          p_decision: decision,
          p_note: checkText(p.note, "note", rpc, reconsider || decision === "ask"),
          p_target_cents: reconsider ? target : null,
        },
        p,
        emptyResultSchema,
      );
    },

    async mrRecordVerbalApproval(p: RecordVerbalApprovalParams): Promise<MutationEnvelope> {
      const rpc = "mr_record_verbal_approval";
      return mutate(
        rpc,
        { p_approval_id: checkId(p.approvalId, "approvalId", rpc), p_note: checkText(p.note, "note", rpc, true) },
        p,
        emptyResultSchema,
      );
    },

    async mrDeclareEmergency(p: DeclareEmergencyParams): Promise<MutationEnvelope> {
      const rpc = "mr_declare_emergency";
      return mutate(
        rpc,
        {
          p_request_id: checkId(p.requestId, "requestId", rpc),
          p_reason: checkText(p.reason, "reason", rpc, true),
          p_staff_id: checkId(p.staffId, "staffId", rpc),
          p_lines: checkLines(p.lines, "lines", rpc, true),
          p_until: checkTime(p.until, "until", rpc),
        },
        p,
        emptyResultSchema,
      );
    },

    async mrRatifyEmergency(p: RatifyEmergencyParams): Promise<MutationEnvelope> {
      const rpc = "mr_ratify_emergency";
      return mutate(
        rpc,
        {
          p_approval_id: checkId(p.approvalId, "approvalId", rpc),
          p_decision: checkOneOf(p.decision, RATIFY_DECISIONS, "decision", rpc),
          p_note: checkText(p.note, "note", rpc),
        },
        p,
        emptyResultSchema,
      );
    },

    async mrScheduleVisit(p: ScheduleVisitParams): Promise<MutationEnvelope> {
      const rpc = "mr_schedule_visit";
      const start = checkTime(p.windowStart, "windowStart", rpc);
      const end = checkTime(p.windowEnd, "windowEnd", rpc);
      if (start === null) throw inputError("windowStart", "windowStart is required.", rpc);
      if (end === null) throw inputError("windowEnd", "windowEnd is required.", rpc);
      if (Date.parse(end) <= Date.parse(start)) throw inputError("windowEnd", "The visit must end after it starts.", rpc);
      return mutate(
        rpc,
        { p_request_id: checkId(p.requestId, "requestId", rpc), p_window_start: start, p_window_end: end },
        p,
        emptyResultSchema,
      );
    },

    async mrStartWork(p: RequestOnlyParams): Promise<MutationEnvelope> {
      const rpc = "mr_start_work";
      return mutate(rpc, { p_request_id: checkId(p.requestId, "requestId", rpc) }, p, emptyResultSchema);
    },

    async mrHold(p: HoldParams): Promise<MutationEnvelope> {
      const rpc = "mr_hold";
      return mutate(
        rpc,
        {
          p_request_id: checkId(p.requestId, "requestId", rpc),
          p_hold_kind: checkOneOf(p.holdKind, MANUAL_HOLD_KINDS, "holdKind", rpc),
          p_note: checkText(p.note, "note", rpc),
          p_follow_up: checkDate(p.followUp, "followUp", rpc),
        },
        p,
        emptyResultSchema,
      );
    },

    async mrResume(p: RequestOnlyParams): Promise<MutationEnvelope> {
      const rpc = "mr_resume";
      return mutate(rpc, { p_request_id: checkId(p.requestId, "requestId", rpc) }, p, emptyResultSchema);
    },

    async mrProposeChangeOrder(p: ProposeChangeOrderParams): Promise<MutationEnvelope<ProposeChangeOrderResult>> {
      const rpc = "mr_propose_change_order";
      return mutate(
        rpc,
        {
          p_request_id: checkId(p.requestId, "requestId", rpc),
          p_scope_change: checkText(p.scopeChange, "scopeChange", rpc, true),
          p_worker_delta_cents: checkCents(p.workerDeltaCents, "workerDeltaCents", rpc, {
            required: true,
            allowNegative: true,
          }),
          p_materials_delta_cents: checkCents(p.materialsDeltaCents, "materialsDeltaCents", rpc, {
            required: true,
            allowNegative: true,
          }),
          p_reason: checkText(p.reason, "reason", rpc),
        },
        p,
        proposeChangeOrderResultSchema,
      );
    },

    /** `result.material` is present on accept; a rejection may return an empty result. */
    async mrDecideChangeOrder(
      p: DecideChangeOrderParams,
    ): Promise<MutationEnvelope<DecideChangeOrderResult | Partial<DecideChangeOrderResult>>> {
      const rpc = "mr_decide_change_order";
      const action = checkOneOf(p.action, CHANGE_ORDER_DECISIONS, "action", rpc);
      return mutate(
        rpc,
        {
          p_change_order_id: checkId(p.changeOrderId, "changeOrderId", rpc),
          p_action: action,
          p_lines: checkLines(p.lines, "lines", rpc, action === "accept"),
          ...markupArgs(p, rpc),
          p_override_cents: checkCents(p.overrideCents, "overrideCents", rpc),
          p_reason: checkText(p.reason, "reason", rpc),
        },
        p,
        // A rejection has no version and nothing material to report.
        action === "accept" ? decideChangeOrderResultSchema : decideChangeOrderResultSchema.partial(),
      );
    },

    async mrMarkWorkComplete(p: MarkWorkCompleteParams): Promise<MutationEnvelope> {
      const rpc = "mr_mark_work_complete";
      return mutate(
        rpc,
        {
          p_request_id: checkId(p.requestId, "requestId", rpc),
          p_notes: checkText(p.notes, "notes", rpc, true),
          p_final_lines: checkLines(p.finalLines, "finalLines", rpc, false),
        },
        p,
        emptyResultSchema,
      );
    },

    async mrVerifyAndClose(p: VerifyAndCloseParams): Promise<MutationEnvelope> {
      const rpc = "mr_verify_and_close";
      return mutate(
        rpc,
        { p_request_id: checkId(p.requestId, "requestId", rpc), p_note: checkText(p.note, "note", rpc) },
        p,
        emptyResultSchema,
      );
    },

    async mrReopen(p: ReopenParams): Promise<MutationEnvelope> {
      const rpc = "mr_reopen";
      return mutate(
        rpc,
        { p_request_id: checkId(p.requestId, "requestId", rpc), p_reason: checkText(p.reason, "reason", rpc, true) },
        p,
        emptyResultSchema,
      );
    },

    async mrCancel(p: CancelParams): Promise<MutationEnvelope> {
      const rpc = "mr_cancel";
      return mutate(
        rpc,
        {
          p_request_id: checkId(p.requestId, "requestId", rpc),
          p_cancel_code: checkOneOf(p.cancelCode, CANCEL_CODES, "cancelCode", rpc),
          p_note: checkText(p.note, "note", rpc),
          p_fee_cents: checkCents(p.feeCents, "feeCents", rpc),
        },
        p,
        emptyResultSchema,
      );
    },
  };
}

export type WorkflowApi = ReturnType<typeof createWorkflowApi>;

/** Bound to the app's supabase client. The RPCs are not in `types.supabase.ts` yet, hence the cast. */
export const workflowApi: WorkflowApi = createWorkflowApi(supabase as unknown as RpcClient);

export const {
  getRequestWorkflow,
  listMyOffers,
  listMyPendingApprovals,
  adminWorkflowQueue,
  mrTriage,
  mrRequestInfo,
  mrProvideInfo,
  mrCreateOffer,
  mrWorkerRespond,
  mrAdminRespond,
  mrWithdrawOffer,
  mrReassign,
  mrLandlordDecide,
  mrRecordVerbalApproval,
  mrDeclareEmergency,
  mrRatifyEmergency,
  mrScheduleVisit,
  mrStartWork,
  mrHold,
  mrResume,
  mrProposeChangeOrder,
  mrDecideChangeOrder,
  mrMarkWorkComplete,
  mrVerifyAndClose,
  mrReopen,
  mrCancel,
} = workflowApi;

// ─────────────────────────────────────────────────────────────────────────────
// Pricing preview for the admin composer (plan §11)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * How the composer sets markup:
 * - `percent`: a custom rate (sent as `p_markup_bps`);
 * - `flat`: a custom amount (sent as `p_markup_flat_cents`);
 * - `rule`: the resolved rule applies (both sent as NULL); `bps` is the
 *   rule's rate, for the preview only.
 */
export type MarkupMode =
  | { mode: "percent"; bps: number }
  | { mode: "flat"; cents: number }
  | { mode: "rule"; bps: number };

/** The RPC markup args for a composer markup mode. */
export function markupArgsFromMode(mode: MarkupMode): { markupBps: number | null; markupFlatCents: number | null } {
  switch (mode.mode) {
    case "percent":
      return { markupBps: mode.bps, markupFlatCents: null };
    case "flat":
      return { markupBps: null, markupFlatCents: mode.cents };
    case "rule":
      return { markupBps: null, markupFlatCents: null };
  }
}

/** Colour token per markup flag (plan §11: neutral in band, hint outside, highlight above 35%, red below cost). */
export type FlagTone = "neutral" | "hint" | "highlight" | "danger";

export const MARKUP_FLAG_TONE: Record<MarkupFlag, FlagTone> = {
  in_band: "neutral",
  out_of_band: "hint",
  above_35: "highlight",
  below_cost: "danger",
};

export const MARKUP_FLAG_LABEL: Record<MarkupFlag, string> = {
  in_band: "In normal range",
  out_of_band: "Outside normal range",
  above_35: "Above 35%",
  below_cost: "Below cost",
};

/** "20%", "16.67%", "16.5%", "-5%"; `—` for null (zero base / zero price). Exact: integer arithmetic only. */
export function formatBps(bps: number | null): string {
  if (bps === null) return "—";
  const negative = bps < 0;
  const abs = Math.abs(bps);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const fracText = frac === 0 ? "" : `.${String(frac).padStart(2, "0").replace(/0$/, "")}`;
  return `${negative ? "-" : ""}${whole}${fracText}%`;
}

export interface PricingDisplay {
  ok: true;
  preview: PricePreview;
  priceCents: number;
  /** "$240.00" (always two decimals, for the composer's aligned figures). */
  price: string;
  profitCents: number;
  profit: string;
  workerComp: string;
  cost: string;
  marginBps: number | null;
  /** "16.67%" or "—" */
  margin: string;
  effectiveMarkupBps: number | null;
  /** "20%" or "—" */
  effectiveMarkup: string;
  isOverride: boolean;
  flag: { code: MarkupFlag; tone: FlagTone; label: string };
}

export interface PricingDisplayError {
  ok: false;
  /** A readable message for the composer (the same checks the database makes, 22023). */
  error: string;
}

/**
 * The admin composer's live price model. Never throws on bad input while the
 * admin is typing: invalid lines or markup come back as `{ ok: false, error }`.
 */
export function pricingPreviewFromForm(
  lines: readonly WorkflowPriceLine[],
  markupMode: MarkupMode,
  overrideCents?: number | null,
  band: PriceBand = DEFAULT_BAND,
): PricingDisplay | PricingDisplayError {
  const markup: MarkupChoice = markupMode.mode === "flat" ? { markupFlatCents: markupMode.cents } : { markupBps: markupMode.bps };
  let preview: PricePreview;
  try {
    preview = computePricePreview(lines, markup, overrideCents ?? null, band);
  } catch (error) {
    if (error instanceof PriceInputError || error instanceof RangeError) return { ok: false, error: error.message };
    throw error;
  }
  const money = (cents: number) => formatCents(cents, "USD", { alwaysShowCents: true });
  return {
    ok: true,
    preview,
    priceCents: preview.landlord_price,
    price: money(preview.landlord_price),
    profitCents: preview.gross_profit,
    profit: money(preview.gross_profit),
    workerComp: money(preview.worker_comp),
    cost: money(preview.cost),
    marginBps: preview.margin_bps,
    margin: formatBps(preview.margin_bps),
    effectiveMarkupBps: preview.effective_markup_bps,
    effectiveMarkup: formatBps(preview.effective_markup_bps),
    isOverride: preview.is_override,
    flag: {
      code: preview.markup_flag,
      tone: MARKUP_FLAG_TONE[preview.markup_flag],
      label: MARKUP_FLAG_LABEL[preview.markup_flag],
    },
  };
}
