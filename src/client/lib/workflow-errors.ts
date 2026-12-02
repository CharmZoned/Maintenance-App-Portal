/**
 * Maintenance workflow v2: error types and Postgres/PostgREST error mapping
 * (docs/plans/maintenance-workflow-v2-rpc-contract.md §0.2).
 */
import type { z } from "zod";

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

export function inputError(field: string, message: string, rpc?: string): WorkflowError {
  return new WorkflowError({ kind: "invalid_input", message, code: CLIENT_INPUT_CODE, field, rpc });
}
