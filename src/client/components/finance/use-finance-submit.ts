/**
 * One finance mutation from a dialog (the rent PaymentDialog pattern):
 *
 * - the idempotency key is scoped to the open dialog, the entity id and the
 *   fields that identify the entry, so a double-click or a retry after a lost
 *   response replays the same key, while editing a field or reopening the
 *   dialog starts a new intent;
 * - a server rejection rolled back and stored nothing, so it mints a fresh key
 *   (the next attempt cannot collide); a network failure keeps the key;
 * - POSSIBLE_DUPLICATE is surfaced as `duplicate` so the dialog can offer
 *   "Record anyway" (resubmit with the force flag).
 */
import { useCallback, useRef, useState } from "react";
import { useIdempotencyKey } from "@/lib/idempotency";
import { describeFinanceFailure, keepKeyAfter, type FinanceFailure } from "@/lib/finance";

export interface FinanceSubmit {
  busy: boolean;
  failure: FinanceFailure | null;
  /** The duplicate warning is showing. */
  duplicate: boolean;
  clear: () => void;
  /** Runs `call(key)`; resolves true on success. */
  run: (call: (idempotencyKey: string) => Promise<unknown>) => Promise<boolean>;
}

export function useFinanceSubmit(scope: string): FinanceSubmit {
  const { key, reset } = useIdempotencyKey(scope);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<FinanceFailure | null>(null);
  const inFlight = useRef(false);

  const run = useCallback(
    async (call: (idempotencyKey: string) => Promise<unknown>) => {
      if (inFlight.current) return false;
      inFlight.current = true;
      setBusy(true);
      setFailure(null);
      try {
        await call(key);
        reset();
        return true;
      } catch (error) {
        if (!keepKeyAfter(error)) reset();
        setFailure(describeFinanceFailure(error));
        return false;
      } finally {
        inFlight.current = false;
        setBusy(false);
      }
    },
    [key, reset],
  );

  const clear = useCallback(() => setFailure(null), []);
  return { busy, failure, duplicate: failure?.duplicate === true, clear, run };
}
