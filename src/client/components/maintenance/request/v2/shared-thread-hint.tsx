import { TriangleAlert } from "lucide-react";

/**
 * The shared request thread on a v2 request (contract §2.5, decision #11): everyone on the
 * request reads it, so it is labelled, and money stays out of it — a soft (non-blocking)
 * warning appears as soon as "$" or a digit is typed. Price talk belongs in the private
 * request-linked office threads (office-threads.tsx).
 */
export const SHARED_THREAD_LABEL = "Visible to tenant, owner and technician";

/** "$" or any digit: it might be an amount. */
export function looksLikeMoney(text: string): boolean {
  return /[$\d]/.test(text);
}

export function SharedThreadLabel() {
  return (
    <p className="lg-micro text-muted-foreground" data-testid="shared-thread-label">
      {SHARED_THREAD_LABEL}
    </p>
  );
}

/** Shown only while the draft looks like it holds an amount. Never blocks sending. */
export function SharedThreadMoneyWarning({ text }: { text: string }) {
  if (!looksLikeMoney(text)) return null;
  return (
    <p className="flex items-start gap-1.5 text-xs text-warning" role="status" data-testid="shared-thread-money-warning">
      <TriangleAlert className="mt-px size-3.5 shrink-0" aria-hidden />
      Everyone on this request can read this. Keep prices and amounts to your private office thread.
    </p>
  );
}
