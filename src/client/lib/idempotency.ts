/**
 * Idempotency keys: one UUID per user intent (plan §3 rule 5).
 *
 * A double-click, or a retry after a lost response, must send the SAME key so
 * the server replays the stored result instead of acting twice. A new key is
 * minted only when the intent changes: the scope changes (another charge,
 * another request, another action), or the caller resets it after success.
 *
 * The scope is a primitive on purpose. `payment-dialog.tsx` once regenerated
 * its key whenever the parent handed over a new object for the same charge,
 * which turned a retry into a second payment; a string or number scope cannot
 * change identity on a parent refresh.
 */
import { useCallback, useReducer, useRef } from "react";

/** What one intent is about, e.g. `"record-payment:42"` or `"mr_worker_respond:17"`. */
export type IdempotencyScope = string | number | boolean | null | undefined;

/** A fresh RFC 4122 v4 UUID. Uses `crypto.randomUUID` when present, else `crypto.getRandomValues`. */
export function newIdempotencyKey(): string {
  const c = globalThis.crypto;
  if (c && typeof c.randomUUID === "function") return c.randomUUID();
  if (!c || typeof c.getRandomValues !== "function") {
    throw new Error("No secure random source: cannot create an idempotency key.");
  }
  const bytes = c.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Non-React keeper: one key per scope until `reset(scope)`. For services,
 * tests and code outside components.
 */
export interface IdempotencyKeeper {
  /** The key for this scope, minted on first use and then stable. */
  get(scope: IdempotencyScope): string;
  /** Forget the key for one scope (or every scope), so the next `get` mints a new one. */
  reset(scope?: IdempotencyScope): void;
}

export function createIdempotencyKeeper(): IdempotencyKeeper {
  const keys = new Map<IdempotencyScope, string>();
  return {
    get(scope) {
      let key = keys.get(scope);
      if (!key) {
        key = newIdempotencyKey();
        keys.set(scope, key);
      }
      return key;
    },
    reset(...args: [scope?: IdempotencyScope]) {
      if (args.length === 0) keys.clear();
      else keys.delete(args[0]);
    },
  };
}

export interface UseIdempotencyKey {
  /** Stable across re-renders until the scope changes or `reset()` is called. */
  key: string;
  /** Call after the action succeeded (or the user starts a new intent). */
  reset: () => void;
}

/**
 * One idempotency key per user intent. Stable across re-renders and parent
 * refreshes; a new key only when `scope` changes (compared with `Object.is`)
 * or after `reset()`.
 *
 *   const { key, reset } = useIdempotencyKey(`worker-respond:${offerId}`);
 *   await mrWorkerRespond({ ..., idempotencyKey: key });
 *   reset();
 */
export function useIdempotencyKey(scope: IdempotencyScope): UseIdempotencyKey {
  const ref = useRef<{ scope: IdempotencyScope; key: string } | null>(null);
  const [, bump] = useReducer((n: number) => n + 1, 0);
  if (ref.current === null || !Object.is(ref.current.scope, scope)) {
    ref.current = { scope, key: newIdempotencyKey() };
  }
  const reset = useCallback(() => {
    if (ref.current) ref.current = { scope: ref.current.scope, key: newIdempotencyKey() };
    bump();
  }, []);
  return { key: ref.current.key, reset };
}
