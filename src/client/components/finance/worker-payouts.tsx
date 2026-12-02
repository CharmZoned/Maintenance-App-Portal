/**
 * "Your payments" on My jobs (wave 3 contract §1.5): the worker's own payout
 * items from `fin_my_payouts`, read-only, newest first. Hidden when there are
 * none.
 */
import { useResource } from "@/hooks/use-resource";
import { METHOD_LABEL, money, type MyPayoutRow } from "@/lib/finance";
import { formatDate } from "@/lib/utils";
import { useFinanceApi } from "./finance-api-context";
import { MyPayoutChip } from "./finance-ui";

const LIMIT = 10;

export function WorkerPayoutsSection({ onOpen }: { onOpen?: (requestId: number) => void }) {
  const api = useFinanceApi();
  const res = useResource(() => api.myPayouts(), [api], { refetchOnFocus: true });
  const rows = (res.data ?? []).filter((r) => r.status !== "void");
  if (rows.length === 0) return null;
  return <WorkerPayoutsList rows={rows.slice(0, LIMIT)} onOpen={onOpen} />;
}

export function WorkerPayoutsList({ rows, onOpen }: { rows: readonly MyPayoutRow[]; onOpen?: (requestId: number) => void }) {
  return (
    <section aria-labelledby="worker-payouts-title" className="flex flex-col gap-3" data-testid="worker-payouts">
      <h2 id="worker-payouts-title" className="lg-section text-foreground">
        Your payments
      </h2>
      <ul className="divide-y divide-border overflow-hidden rounded-md bg-card shadow-edge">
        {rows.map((row) => (
          <li key={row.item_id}>
            <button
              type="button"
              className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/40"
              onClick={() => onOpen?.(row.request_id)}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium text-foreground">{row.title}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {[row.paid_at ? formatDate(row.paid_at) : null, METHOD_LABEL[row.method], row.reference].filter(Boolean).join(" · ")}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1">
                <span className="text-sm font-medium tabular-nums">{money(row.amount_cents)}</span>
                <MyPayoutChip status={row.status} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
