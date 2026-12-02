import { useCallback, useEffect, useRef, useState } from "react";
import { useIdempotencyKey } from "@/lib/idempotency";
import { isWorkflowError, type ViewerRole, type WorkflowError } from "@/lib/maintenance-workflow";

/**
 * One v2 mutation intent on the request page (plan §3 rule 5, contract §0).
 *
 * - One idempotency key per intent: `scope` names the RPC, the object acted
 *   on, the action and the `row_version` it was read at. A double click or a
 *   retry after a lost response re-sends the SAME key; a refetch (new
 *   row_version) or a success starts a new intent.
 * - After a definitive server answer (anything but a network failure) the key
 *   is reset too, so a corrected form is a new intent rather than "the same
 *   key with a different payload" (22023).
 * - `superseded` / `invalid_transition` / `offer_closed` (§0.2 "refetch")
 *   reload the request and say so in the panel.
 * - Messages never carry amounts (§0.2: server messages do not either).
 */
export type WorkflowNoticeKind = "superseded" | "expired" | "refreshed" | "error";

export interface WorkflowActionState {
  busy: boolean;
  /** What went wrong, in words for this role; null when nothing did. */
  error: string | null;
  /** The kind of message: a stale-state notice reads as a warning, not an error. */
  errorKind: WorkflowNoticeKind | null;
  /** The field the server or the client check blamed (22023), when known. */
  field: string | null;
  /** The current key (exposed for tests and for callers that log it). */
  idempotencyKey: string;
  /**
   * Runs the mutation with this intent's key. Resolves true on success (after
   * `onChanged` has refetched), false on a failure (the message is in `error`).
   */
  run: (fn: (idempotencyKey: string) => Promise<unknown>) => Promise<boolean>;
  clearError: () => void;
}

const FIELD_WORDS: Record<string, string> = {
  counterCents: "the amount",
  counter_cents: "the amount",
  targetCents: "the amount",
  target_cents: "the amount",
  reason: "the reason",
  note: "the note",
  notes: "the notes",
  answer: "your answer",
  scopeChange: "the change",
  scope_change: "the change",
  workerDeltaCents: "the extra labor",
  worker_delta_cents: "the extra labor",
  materialsDeltaCents: "the extra materials",
  materials_delta_cents: "the extra materials",
  followUp: "the follow-up date",
  follow_up: "the follow-up date",
  finalLines: "the final cost lines",
  final_lines: "the final cost lines",
};

/** A role-safe sentence for a failed v2 mutation. Never repeats server text (it could name a party). */
export function workflowErrorMessage(error: unknown, role: ViewerRole): { message: string; kind: WorkflowNoticeKind } {
  if (!isWorkflowError(error)) {
    return { message: "Something went wrong. Try again.", kind: "error" };
  }
  const e: WorkflowError = error;
  switch (e.kind) {
    case "superseded":
      return {
        message:
          role === "worker"
            ? "The office updated this job. We've loaded the latest version: check it before you respond."
            : "This request changed since you opened it. We've loaded the latest version.",
        kind: "superseded",
      };
    case "offer_closed":
      return { message: "This offer is no longer open. We've loaded the latest version.", kind: "expired" };
    case "invalid_transition":
      return { message: "That step isn't available any more. We've refreshed the request.", kind: "refreshed" };
    case "needs_approval":
      return {
        message:
          role === "worker" || role === "tenant"
            ? "The office hasn't given the go-ahead for this yet."
            : "This needs an approved price first.",
        kind: "error",
      };
    case "feature_off":
      return { message: "This action is switched off right now. Contact the office.", kind: "error" };
    case "forbidden":
      return { message: "You aren't allowed to do that on this request.", kind: "error" };
    case "not_found":
      return { message: "This request isn't available any more.", kind: "error" };
    case "invalid_input": {
      const what = e.field ? FIELD_WORDS[e.field] : undefined;
      return { message: what ? `Check ${what} and try again.` : "Check the form and try again.", kind: "error" };
    }
    case "network":
      return { message: "We couldn't reach the server. Check your connection and try again.", kind: "error" };
    case "over_emergency_cap":
    case "not_v2":
    case "serialization":
    case "unknown":
      return { message: "Something went wrong. Try again.", kind: "error" };
  }
}

export function useWorkflowAction(
  scope: string,
  role: ViewerRole,
  onChanged: () => void | Promise<void>,
): WorkflowActionState {
  const { key, reset } = useIdempotencyKey(scope);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorKind, setErrorKind] = useState<WorkflowNoticeKind | null>(null);
  const [field, setField] = useState<string | null>(null);
  const busyRef = useRef(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(
    async (fn: (idempotencyKey: string) => Promise<unknown>) => {
      // A second click while the first is in flight is the same intent: ignore it.
      if (busyRef.current) return false;
      busyRef.current = true;
      setBusy(true);
      setError(null);
      setErrorKind(null);
      setField(null);
      try {
        await fn(key);
        reset();
        await onChanged();
        return true;
      } catch (e) {
        const { message, kind } = workflowErrorMessage(e, role);
        if (!isWorkflowError(e, "network")) reset();
        if (mounted.current) {
          setError(message);
          setErrorKind(kind);
          setField(isWorkflowError(e) ? (e.field ?? null) : null);
        }
        if (isWorkflowError(e) && e.shouldRefetch) {
          try {
            await onChanged();
          } catch {
            /* the container reports its own reload failure */
          }
        }
        return false;
      } finally {
        busyRef.current = false;
        if (mounted.current) setBusy(false);
      }
    },
    [key, reset, onChanged, role],
  );

  const clearError = useCallback(() => {
    setError(null);
    setErrorKind(null);
    setField(null);
  }, []);

  return { busy, error, errorKind, field, idempotencyKey: key, run, clearError };
}
