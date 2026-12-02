/**
 * The landlord's Invoices list (wave 3 contract §1.5): their own maintenance
 * invoices from `fin_my_invoices`, open ones first, each linking to its
 * request. Hidden when there are none.
 */
import { useResource } from "@/hooks/use-resource";
import { money, type MyInvoiceRow } from "@/lib/finance";
import { sumCents } from "@/lib/money";
import { formatDate } from "@/lib/utils";
import { useFinanceApi } from "./finance-api-context";
import { InvoiceChip } from "./finance-ui";

export function LandlordInvoicesSection({ onOpen }: { onOpen?: (requestId: number) => void }) {
  const api = useFinanceApi();
  const res = useResource(() => api.myInvoices(), [api], { refetchOnFocus: true });
  const rows = res.data ?? [];
  if (rows.length === 0) return null;
  return <LandlordInvoicesList rows={rows} onOpen={onOpen} />;
}

export function LandlordInvoicesList({ rows, onOpen }: { rows: readonly MyInvoiceRow[]; onOpen?: (requestId: number) => void }) {
  const open = rows.filter((r) => r.status !== "void" && r.balance_cents > 0);
  const owed = sumCents(open.map((r) => r.balance_cents));
  return (
    <section aria-labelledby="landlord-invoices-title" className="flex flex-col gap-3" data-testid="landlord-invoices">
      <div className="flex items-baseline justify-between gap-2">
        <h2 id="landlord-invoices-title" className="lg-section text-foreground">
          Invoices
        </h2>
        <p className="text-sm text-muted-foreground">
          {open.length === 0 ? "Nothing owed" : `${money(owed)} owed on ${open.length === 1 ? "1 invoice" : `${open.length} invoices`}`}
        </p>
      </div>
      <ul className="divide-y divide-border overflow-hidden rounded-md bg-card shadow-edge">
        {rows.map((row) => (
          <li key={row.invoice_id}>
            <button
              type="button"
              className="flex w-full items-center gap-3 px-4 py-3 text-left hover:bg-muted/40"
              onClick={() => onOpen?.(row.request_id)}
            >
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium text-foreground">
                  {row.invoice_number} · {row.title}
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {[row.property_name, row.unit_name].filter(Boolean).join(" · ")}
                  {row.due_date && row.status !== "void" && row.balance_cents > 0 ? ` · Due ${formatDate(row.due_date)}` : ""}
                </span>
              </span>
              <span className="flex shrink-0 flex-col items-end gap-1">
                <span className="text-sm font-medium tabular-nums">{money(row.total_cents)}</span>
                <InvoiceChip status={row.status} />
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
