/**
 * Maintenance workflow v2: client data layer.
 *
 * Implements the frozen Wave 2 RPC contract
 * (docs/plans/maintenance-workflow-v2-rpc-contract.md):
 *
 * - TypeScript types and zod schemas live in `./workflow-schemas`.
 * - Error mapping (§0.2) lives in `./workflow-errors`.
 * - Admin pricing preview helpers (§11) live in `./workflow-pricing`.
 * - This module provides the typed RPC transport, input validation, and
 *   wrappers (re-exporting all schemas, error types, and pricing helpers so
 *   callers can continue importing from `@/lib/maintenance-workflow`).
 *
 * Money in and out is integer cents (`number`), checked with
 * `Number.isSafeInteger`. Rates are integer basis points (2000 = 20.00%).
 */
import type { z } from "zod";
import type { Database } from "../types.supabase";
import { PRICE_LINE_KINDS } from "./pricing";
import { supabase } from "./supabase";
import {
  CLIENT_SCHEMA_CODE,
  inputError,
  isWorkflowError,
  toWorkflowError,
  WorkflowError,
  type PostgrestErrorLike,
} from "./workflow-errors";
import type { WorkflowPriceLine } from "./workflow-pricing";
import {
  adminQueueRowSchema,
  adminRepriceResultSchema,
  adminRespondResultSchema,
  CANCEL_CODES,
  createOfferResultSchema,
  decideChangeOrderResultSchema,
  emptyResultSchema,
  envelopeSchema,
  INFO_PARTIES,
  listOf,
  MANUAL_HOLD_KINDS,
  myOfferRowSchema,
  pendingApprovalRowSchema,
  proposeChangeOrderResultSchema,
  QUEUE_FILTERS,
  requestWorkflowSchema,
  type AdminQueueRow,
  type AdminRepriceResult,
  type AdminRespondResult,
  type CancelCode,
  type CreateOfferResult,
  type DecideChangeOrderResult,
  type InfoParty,
  type ManualHoldKind,
  type MutationEnvelope,
  type MyOfferRow,
  type PendingApprovalRow,
  type ProposeChangeOrderResult,
  type QueueFilter,
  type RequestWorkflow,
} from "./workflow-schemas";

export * from "./workflow-errors";
export * from "./workflow-pricing";
export * from "./workflow-schemas";

// ─────────────────────────────────────────────────────────────────────────────
// RPC transport (checked against Database["public"]["Functions"])
// ─────────────────────────────────────────────────────────────────────────────

type NormalizedPriceLine = {
  kind: string;
  description: string | null;
  amount_cents: number;
  markup_applies?: boolean;
};

type MutationGuardRpcArgs = {
  p_expected_version: number;
  p_idempotency_key: string;
};

type MarkupRpcArgs = {
  p_markup_bps: number | null;
  p_markup_flat_cents: number | null;
};

/** Exact Wave 2 RPC names and parameter shapes (contract §2–§3). */
export interface WorkflowRpcArgs {
  get_request_workflow: { p_request_id: number };
  list_my_offers: Record<string, never>;
  list_my_pending_approvals: Record<string, never>;
  admin_workflow_queue: { p_filter: QueueFilter };
  mr_triage: { p_request_id: number; p_priority: string; p_category: string } & MutationGuardRpcArgs;
  mr_request_info: { p_request_id: number; p_from: InfoParty; p_question: string } & MutationGuardRpcArgs;
  mr_provide_info: { p_request_id: number; p_answer: string } & MutationGuardRpcArgs;
  mr_create_offer: {
    p_request_id: number;
    p_staff_id: number;
    p_lines: NormalizedPriceLine[];
    p_landlord_override_cents: number | null;
    p_note: string | null;
    p_scope_worker: string | null;
    p_scope_landlord: string | null;
    p_expires_at: string | null;
  } & MarkupRpcArgs &
    MutationGuardRpcArgs;
  mr_worker_respond: {
    p_offer_id: number;
    p_action: WorkerRespondAction;
    p_counter_cents: number | null;
    p_reason: string | null;
  } & MutationGuardRpcArgs;
  mr_admin_respond: {
    p_offer_id: number;
    p_action: AdminRespondAction;
    p_comp_cents: number | null;
    p_override_cents: number | null;
    p_reason: string | null;
  } & MarkupRpcArgs &
    MutationGuardRpcArgs;
  mr_withdraw_offer: { p_request_id: number; p_reason: string | null } & MutationGuardRpcArgs;
  mr_admin_reprice: {
    p_request_id: number;
    p_override_cents: number | null;
    p_reason: string | null;
  } & MarkupRpcArgs &
    MutationGuardRpcArgs;
  mr_reassign: { p_request_id: number; p_reason: string | null } & MutationGuardRpcArgs;
  mr_landlord_decide: {
    p_approval_id: number;
    p_decision: LandlordDecision;
    p_note: string | null;
    p_target_cents: number | null;
  } & MutationGuardRpcArgs;
  mr_record_verbal_approval: { p_approval_id: number; p_note: string } & MutationGuardRpcArgs;
  mr_declare_emergency: {
    p_request_id: number;
    p_reason: string;
    p_staff_id: number;
    p_lines: NormalizedPriceLine[];
    p_until: string | null;
  } & MutationGuardRpcArgs;
  mr_ratify_emergency: {
    p_approval_id: number;
    p_decision: RatifyDecision;
    p_note: string | null;
  } & MutationGuardRpcArgs;
  mr_schedule_visit: {
    p_request_id: number;
    p_window_start: string;
    p_window_end: string;
  } & MutationGuardRpcArgs;
  mr_start_work: { p_request_id: number } & MutationGuardRpcArgs;
  mr_hold: {
    p_request_id: number;
    p_hold_kind: ManualHoldKind;
    p_note: string | null;
    p_follow_up: string | null;
  } & MutationGuardRpcArgs;
  mr_resume: { p_request_id: number } & MutationGuardRpcArgs;
  mr_propose_change_order: {
    p_request_id: number;
    p_scope_change: string;
    p_worker_delta_cents: number;
    p_materials_delta_cents: number;
    p_reason: string | null;
  } & MutationGuardRpcArgs;
  mr_decide_change_order: {
    p_change_order_id: number;
    p_action: ChangeOrderDecision;
    p_lines: NormalizedPriceLine[] | null;
    p_override_cents: number | null;
    p_reason: string | null;
  } & MarkupRpcArgs &
    MutationGuardRpcArgs;
  mr_mark_work_complete: {
    p_request_id: number;
    p_notes: string;
    p_final_lines: NormalizedPriceLine[] | null;
  } & MutationGuardRpcArgs;
  mr_verify_and_close: { p_request_id: number; p_note: string | null } & MutationGuardRpcArgs;
  mr_reopen: { p_request_id: number; p_reason: string } & MutationGuardRpcArgs;
  mr_cancel: {
    p_request_id: number;
    p_cancel_code: CancelCode;
    p_note: string | null;
    p_fee_cents: number | null;
  } & MutationGuardRpcArgs;
}

export type WorkflowRpcName = keyof WorkflowRpcArgs;
type WorkflowMutationRpcName = {
  [K in WorkflowRpcName]: WorkflowRpcArgs[K] extends MutationGuardRpcArgs ? K : never;
}[WorkflowRpcName];

// Compile-time check: every RPC name and arg shape in WorkflowRpcArgs must exist
// in Database["public"]["Functions"] (types.supabase.ts).
type _AssertWorkflowRpcsInDatabase = {
  [K in WorkflowRpcName]: WorkflowRpcArgs[K] extends Database["public"]["Functions"][K]["Args"] ? true : never;
};
const _assertWorkflowRpcsInDatabase: _AssertWorkflowRpcsInDatabase | undefined = undefined;
void _assertWorkflowRpcsInDatabase;

export interface RpcResponse {
  data: unknown;
  error: PostgrestErrorLike | null;
  /** HTTP status; supabase-js sets 0 when no response arrived. */
  status?: number;
}

/** The slice of the supabase client the wrappers use (so tests can pass a fake). */
export interface RpcClient {
  rpc<K extends WorkflowRpcName>(fn: K, args?: WorkflowRpcArgs[K]): PromiseLike<RpcResponse>;
}

async function callOnce<K extends WorkflowRpcName>(
  client: RpcClient,
  fn: K,
  args: WorkflowRpcArgs[K],
): Promise<unknown> {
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
async function callRpc<K extends WorkflowRpcName>(
  client: RpcClient,
  fn: K,
  args: WorkflowRpcArgs[K],
): Promise<unknown> {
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
  opts: { allowNegative?: boolean; required: true },
): number;
function checkCents(
  value: number | null | undefined,
  field: Field,
  rpc: string,
  opts?: { allowNegative?: boolean; required?: boolean },
): number | null;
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

function checkText(value: string | null | undefined, field: Field, rpc: string, required: true): string;
function checkText(value: string | null | undefined, field: Field, rpc: string, required?: false): string | null;
function checkText(value: string | null | undefined, field: Field, rpc: string, required: boolean): string | null;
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

function guardArgs(guard: MutationGuard, rpc: string): MutationGuardRpcArgs {
  if (!Number.isSafeInteger(guard.expectedVersion) || guard.expectedVersion < 0) {
    throw inputError("expectedVersion", "expectedVersion must be a whole number.", rpc);
  }
  if (typeof guard.idempotencyKey !== "string" || !UUID_RE.test(guard.idempotencyKey)) {
    throw inputError("idempotencyKey", "idempotencyKey must be a UUID.", rpc);
  }
  return { p_expected_version: guard.expectedVersion, p_idempotency_key: guard.idempotencyKey };
}

function checkLines(
  lines: readonly WorkflowPriceLine[] | null | undefined,
  field: Field,
  rpc: string,
  required: true,
): NormalizedPriceLine[];
function checkLines(
  lines: readonly WorkflowPriceLine[] | null | undefined,
  field: Field,
  rpc: string,
  required: boolean,
): NormalizedPriceLine[] | null;
function checkLines(
  lines: readonly WorkflowPriceLine[] | null | undefined,
  field: Field,
  rpc: string,
  required: boolean,
): NormalizedPriceLine[] | null {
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
    const out: NormalizedPriceLine = {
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

function markupArgs(input: MarkupArgs, rpc: string): MarkupRpcArgs {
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
/** Amendment 2: re-price the landlord side only (same worker comp, no new offer). */
export interface AdminRepriceParams extends MutationGuard, MarkupArgs {
  requestId: number;
  /** Landlord price override, e.g. the landlord's reconsideration target. */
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
  async function mutate<K extends WorkflowMutationRpcName, S extends z.ZodTypeAny>(
    rpc: K,
    args: Omit<WorkflowRpcArgs[K], keyof MutationGuardRpcArgs>,
    guard: MutationGuard,
    result: S,
  ): Promise<MutationEnvelope<z.output<S>>> {
    const full = { ...args, ...guardArgs(guard, rpc) } as WorkflowRpcArgs[K];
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

    async mrAdminReprice(p: AdminRepriceParams): Promise<MutationEnvelope<AdminRepriceResult>> {
      const rpc = "mr_admin_reprice";
      return mutate(
        rpc,
        {
          p_request_id: checkId(p.requestId, "requestId", rpc),
          ...markupArgs(p, rpc),
          p_override_cents: checkCents(p.overrideCents, "overrideCents", rpc),
          p_reason: checkText(p.reason, "reason", rpc),
        },
        p,
        adminRepriceResultSchema,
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

/** Bound to the app's typed supabase client (no `as unknown` cast). */
export const workflowApi: WorkflowApi = createWorkflowApi(supabase);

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
  mrAdminReprice,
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
