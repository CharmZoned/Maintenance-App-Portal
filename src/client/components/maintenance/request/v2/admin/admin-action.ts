/**
 * Running one admin workflow mutation: busy state, one idempotency key per
 * intent, the request's `row_version` as the guard, and every `WorkflowError`
 * kind turned into something the admin can act on (contract §0.2).
 *
 * - superseded / invalid transition: "Someone else changed this request —
 *   reload", and the panel refetches (`onStale`).
 * - offer closed: the expired state, and a refetch.
 * - forbidden, feature off, needs approval, over the emergency cap: a message.
 * - invalid input: mapped to the field the server (or the client check) named.
 */
import { createContext, useCallback, useContext, useRef, useState } from "react";
import { useIdempotencyKey } from "@/lib/idempotency";
import {
  isWorkflowError,
  workflowApi,
  type AdminWorkflowView,
  type MutationGuard,
  type WorkflowApi,
  type WorkflowErrorKind,
} from "@/lib/maintenance-workflow";
import type { StaffMember } from "@/lib/data";
import type { WorkOrder } from "@/types";

/** The RPC wrappers the admin screens call. Tests provide a fake-client instance. */
export const WorkflowApiContext = createContext<WorkflowApi>(workflowApi);

export function useWorkflowApi(): WorkflowApi {
  return useContext(WorkflowApiContext);
}

/** Copy for the superseded state (plan §7). */
export const SUPERSEDED_MESSAGE = "Someone else changed this request — reload";
export const EXPIRED_MESSAGE = "This offer is no longer open: it expired, was withdrawn or was taken. Reload to see the latest.";

export interface ActionFailure {
  kind: WorkflowErrorKind | "error";
  message: string;
  /** The input at fault (`lines[0].amount_cents`, `counterCents`, …), when known. */
  field?: string;
  /** The panel should refetch the workflow view. */
  stale: boolean;
}

/** A readable failure for any thrown value. Messages never carry amounts (server rule). */
export function describeFailure(error: unknown): ActionFailure {
  if (!isWorkflowError(error)) {
    return { kind: "error", message: "Something went wrong. Check your connection and try again.", stale: false };
  }
  switch (error.kind) {
    case "superseded":
    case "invalid_transition":
      return { kind: error.kind, message: SUPERSEDED_MESSAGE, stale: true };
    case "offer_closed":
      return { kind: error.kind, message: EXPIRED_MESSAGE, stale: true };
    case "forbidden":
      return { kind: error.kind, message: "You're not allowed to do this.", stale: false };
    case "not_found":
      return { kind: error.kind, message: "This request is no longer available.", stale: false };
    case "needs_approval":
      return {
        kind: error.kind,
        message: "This needs landlord approval first: a material price increase is waiting for the landlord.",
        stale: false,
      };
    case "over_emergency_cap":
      return {
        kind: error.kind,
        message: "The landlord price is over the emergency cap. Lower the amounts, or price it as a normal offer.",
        field: "lines",
        stale: false,
      };
    case "feature_off":
      return { kind: error.kind, message: "The new maintenance workflow is switched off right now.", stale: false };
    case "not_v2":
      return { kind: error.kind, message: "This request uses the older workflow. Reload the page.", stale: true };
    case "invalid_input":
      return { kind: error.kind, message: error.message || "Check the highlighted field.", field: error.field, stale: false };
    case "network":
      return { kind: error.kind, message: "We couldn't reach the server. Check your connection and try again.", stale: false };
    default:
      return { kind: error.kind, message: "Something went wrong. Try again.", stale: false };
  }
}

/** The failure's message when it is about `field` (or one of its sub-fields), else undefined. */
export function fieldError(failure: ActionFailure | null, ...fields: string[]): string | undefined {
  if (!failure?.field) return undefined;
  // Client checks name fields in camelCase (`staffId`), the server's HINT in snake_case (`staff_id`).
  const norm = (s: string) => s.replace(/_/g, "").toLowerCase();
  const field = norm(failure.field);
  return fields.some((f) => {
    const want = norm(f);
    return field === want || field.startsWith(`${want}[`) || field.startsWith(`${want}.`);
  })
    ? failure.message
    : undefined;
}

/** What every admin section receives from the panel. */
export interface AdminPanelContext {
  requestId: number;
  order: WorkOrder;
  view: AdminWorkflowView;
  staff: readonly StaffMember[];
  staffLoading: boolean;
  api: WorkflowApi;
  /** Show the success banner. */
  notifySuccess: (message: string) => void;
  /** A mutation found the request stale: show the superseded / expired state and refetch. */
  notifyStale: (failure: ActionFailure) => void;
  onChanged: () => void | Promise<void>;
}

export interface AdminAction {
  busy: boolean;
  failure: ActionFailure | null;
  clearFailure: () => void;
  /**
   * Runs `call` with the guard. On success: resets the key, shows `success`,
   * refetches, and resolves true. On failure: records it and resolves false.
   */
  run: (call: (guard: MutationGuard) => Promise<unknown>, success: string) => Promise<boolean>;
}

/**
 * One user intent. The key is scoped to the action, the request and its
 * `row_version`, so a retry of the same intent replays (same key) while a
 * newer version of the request starts a new intent.
 */
export function useAdminAction(ctx: AdminPanelContext, scope: string): AdminAction {
  const { key, reset } = useIdempotencyKey(`${scope}:${ctx.requestId}:${ctx.view.row_version}`);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<ActionFailure | null>(null);
  const inFlight = useRef(false);
  const latest = useRef(ctx);
  latest.current = ctx;

  const run = useCallback(
    async (call: (guard: MutationGuard) => Promise<unknown>, success: string) => {
      if (inFlight.current) return false;
      inFlight.current = true;
      setBusy(true);
      setFailure(null);
      try {
        await call({ expectedVersion: latest.current.view.row_version, idempotencyKey: key });
        reset();
        latest.current.notifySuccess(success);
        await latest.current.onChanged();
        return true;
      } catch (error) {
        const f = describeFailure(error);
        setFailure(f);
        if (f.stale) latest.current.notifyStale(f);
        return false;
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [key, reset],
  );

  const clearFailure = useCallback(() => setFailure(null), []);
  return { busy, failure, clearFailure, run };
}
