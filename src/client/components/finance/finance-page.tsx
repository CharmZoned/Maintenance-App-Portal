/**
 * /finance (admin rail, lazy-loaded; wave 3 contract §1.5): the maintenance
 * finance reports from `fin_report`.
 *
 *   A/R aging          open balances per landlord, 0 / 30 / 60 / 90+ days past due, as of a date
 *   Payouts due        closed jobs with a worker payment to record, grouped by worker, with "Record payout":
 *                      the job's pay (assigned worker due), or what is still outstanding after
 *                      an adjustment for any worker of the job, a former one too (a top-up
 *                      owed to them, or a clawback owed back, shown negative)
 *   Job profitability  original vs final comp and price, markup, profit, margin, flag (filterable);
 *                      jobs with an unknown cost are left out by the server
 *   Cash-in            payments and refunds received, by method and reference
 *   Exceptions         closed but not invoiced, payout pending after payment, negative margin, drift
 *
 * Totals are summed in integer cents (money.ts). Each tab loads when it is
 * opened and on a date change.
 */
import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { PageShell } from "@/components/page-shell";
import { Button } from "@/components/ui/button";
import { ErrorRetry } from "@/components/patterns";
import {
  bpsPercent,
  EXCEPTION_LABEL,
  METHOD_LABEL,
  money,
  payoutKindFor,
  REPORT_KINDS,
  REPORT_LABEL,
  type ArAgingRow,
  type PayoutItemKind,
  type CashInRow,
  type ExceptionRow,
  type PayoutDueRow,
  type ProfitabilityRow,
  type ReportKind,
  type ReportRow,
} from "@/lib/finance";
import { MARKUP_FLAG_LABEL } from "@/lib/maintenance-workflow";
import type { MarkupFlag } from "@/lib/pricing";
import { sumCents } from "@/lib/money";
import { cn, formatDate } from "@/lib/utils";
import { useFinanceApi } from "./finance-api-context";
import { BillingChip, NativeSelect, PlainField, todayIso } from "./finance-ui";
import { PayoutDialog, type PayoutJob } from "./payout-dialog";

type Load<T> = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; rows: T[] };

/** Which tabs use the date range (A/R aging uses only the end date, as "as of"). */
const RANGE_TABS: readonly ReportKind[] = ["payouts_due", "job_profitability", "cash_in"];

export function yearStartIso(now: Date = new Date()): string {
  return `${now.getFullYear()}-01-01`;
}

export function FinancePage({ navigate, initialTab = "ar_aging" }: { navigate?: (to: string) => void; initialTab?: ReportKind }) {
  const [tab, setTab] = useState<ReportKind>(initialTab);
  const [from, setFrom] = useState(yearStartIso());
  const [to, setTo] = useState(todayIso());
  return (
    <PageShell title="Finance" meta="Maintenance invoices, payments and payouts">
      <div className="flex flex-col gap-4">
        <div role="tablist" aria-label="Finance reports" className="flex gap-1 overflow-x-auto">
          {REPORT_KINDS.map((kind) => (
            <button
              key={kind}
              type="button"
              role="tab"
              id={`finance-tab-${kind}`}
              aria-selected={tab === kind}
              aria-controls={`finance-panel-${kind}`}
              onClick={() => setTab(kind)}
              className={cn(
                "h-11 shrink-0 rounded-sm px-3 text-sm font-medium md:h-8",
                tab === kind ? "bg-brand-tint text-brand-text" : "text-muted-foreground hover:bg-muted",
              )}
            >
              {REPORT_LABEL[kind]}
            </button>
          ))}
        </div>
        {tab === "exceptions" ? null : (
          <div className="grid grid-cols-2 gap-3 sm:max-w-md">
            {RANGE_TABS.includes(tab) ? (
              <PlainField id="finance-from" label="From" type="date" value={from} onChange={setFrom} />
            ) : null}
            <PlainField id="finance-to" label={tab === "ar_aging" ? "As of" : "To"} type="date" value={to} onChange={setTo} />
          </div>
        )}
        <div role="tabpanel" id={`finance-panel-${tab}`} aria-labelledby={`finance-tab-${tab}`}>
          <ReportPanel
            key={tab}
            kind={tab}
            from={RANGE_TABS.includes(tab) ? from || null : null}
            to={tab === "exceptions" ? null : to || null}
            onOpen={(requestId) => navigate?.(`/maintenance/${requestId}`)}
          />
        </div>
      </div>
    </PageShell>
  );
}

function useReport<K extends ReportKind>(kind: K, from: string | null, to: string | null) {
  const api = useFinanceApi();
  const [state, setState] = useState<Load<ReportRow<K>>>({ status: "loading" });
  const [nonce, setNonce] = useState(0);
  useEffect(() => {
    let cancelled = false;
    setState({ status: "loading" });
    api.report(kind, from, to).then(
      (rows) => {
        if (!cancelled) setState({ status: "ready", rows });
      },
      () => {
        if (!cancelled) setState({ status: "error", message: "We couldn't load this report. Try again." });
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, kind, from, to, nonce]);
  const reload = useCallback(() => setNonce((n) => n + 1), []);
  return { state, reload };
}

function ReportPanel({
  kind,
  from,
  to,
  onOpen,
}: {
  kind: ReportKind;
  from: string | null;
  to: string | null;
  onOpen: (requestId: number) => void;
}) {
  const { state, reload } = useReport(kind, from, to);
  if (state.status === "loading") {
    return (
      <p className="text-sm text-muted-foreground" role="status">
        Loading {REPORT_LABEL[kind].toLowerCase()}…
      </p>
    );
  }
  if (state.status === "error") return <ErrorRetry message={state.message} onRetry={reload} />;
  switch (kind) {
    case "ar_aging":
      return <ArAgingTable rows={state.rows as ArAgingRow[]} />;
    case "payouts_due":
      return <PayoutsDueTable rows={state.rows as PayoutDueRow[]} onOpen={onOpen} onPaid={reload} />;
    case "job_profitability":
      return <ProfitabilityTable rows={state.rows as ProfitabilityRow[]} onOpen={onOpen} />;
    case "cash_in":
      return <CashInTable rows={state.rows as CashInRow[]} />;
    case "exceptions":
      return <ExceptionsTable rows={state.rows as ExceptionRow[]} onOpen={onOpen} />;
  }
}

// ── Table frame ────────────────────────────────────────────────────

function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-md bg-card px-4 py-6 text-center text-sm text-muted-foreground shadow-edge">{children}</p>;
}

function Table({ label, head, children, foot }: { label: string; head: string[]; children: ReactNode; foot?: ReactNode }) {
  return (
    <div className="overflow-x-auto rounded-md bg-card shadow-edge">
      <table className="w-full min-w-[40rem] text-sm" aria-label={label}>
        <thead>
          <tr className="border-b border-border text-left text-xs text-muted-foreground">
            {head.map((h, i) => (
              <th key={h} scope="col" className={cn("px-3 py-2 font-medium", i > 0 && "text-right")}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-border">{children}</tbody>
        {foot ? <tfoot className="border-t border-border font-medium">{foot}</tfoot> : null}
      </table>
    </div>
  );
}

const NUM = "px-3 py-2 text-right tabular-nums";

function RequestCell({ number, title, onOpen, id }: { number: string | null; title: string; id: number; onOpen: (id: number) => void }) {
  return (
    <td className="px-3 py-2">
      <button type="button" className="text-left text-foreground underline-offset-2 hover:underline" onClick={() => onOpen(id)}>
        {number ? `#${number} ` : ""}
        {title}
      </button>
    </td>
  );
}

// ── A/R aging ──────────────────────────────────────────────────────

export function agingTotals(rows: readonly ArAgingRow[]) {
  return {
    bucket0: sumCents(rows.map((r) => r.bucket_0_cents)),
    bucket30: sumCents(rows.map((r) => r.bucket_30_cents)),
    bucket60: sumCents(rows.map((r) => r.bucket_60_cents)),
    bucket90: sumCents(rows.map((r) => r.bucket_90_cents)),
    balance: sumCents(rows.map((r) => r.balance_cents)),
  };
}

function ArAgingTable({ rows }: { rows: ArAgingRow[] }) {
  if (rows.length === 0) return <Empty>No money is owed on maintenance invoices.</Empty>;
  const t = agingTotals(rows);
  return (
    <Table
      label="A/R aging"
      head={["Landlord", "Invoices", "0–29 days", "30–59", "60–89", "90+", "Balance"]}
      foot={
        <tr>
          <td className="px-3 py-2">Total</td>
          <td className={NUM}>{rows.reduce((n, r) => n + r.invoice_count, 0)}</td>
          <td className={NUM}>{money(t.bucket0)}</td>
          <td className={NUM}>{money(t.bucket30)}</td>
          <td className={NUM}>{money(t.bucket60)}</td>
          <td className={NUM}>{money(t.bucket90)}</td>
          <td className={NUM} data-testid="aging-total">
            {money(t.balance)}
          </td>
        </tr>
      }
    >
      {rows.map((r) => (
        <tr key={r.landlord_id}>
          <td className="px-3 py-2">{r.landlord_name}</td>
          <td className={NUM}>{r.invoice_count}</td>
          <td className={NUM}>{money(r.bucket_0_cents)}</td>
          <td className={NUM}>{money(r.bucket_30_cents)}</td>
          <td className={NUM}>{money(r.bucket_60_cents)}</td>
          <td className={cn(NUM, r.bucket_90_cents > 0 && "text-destructive")}>{money(r.bucket_90_cents)}</td>
          <td className={NUM}>{money(r.balance_cents)}</td>
        </tr>
      ))}
    </Table>
  );
}

// ── Payouts due ────────────────────────────────────────────────────

export function groupPayoutsByWorker(rows: readonly PayoutDueRow[]) {
  const groups = new Map<number, { staffId: number; name: string; rows: PayoutDueRow[] }>();
  for (const row of rows) {
    if (row.staff_id == null) continue;
    const g = groups.get(row.staff_id) ?? { staffId: row.staff_id, name: row.staff_name || "Worker", rows: [] };
    g.rows.push(row);
    groups.set(row.staff_id, g);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

const DUE_KIND_LABEL: Record<PayoutItemKind, string> = {
  payout: "Job pay",
  adjustment: "Top-up owed",
  clawback: "Clawback (owed back)",
};

/**
 * A Payouts due row as a payout dialog job. The row's amount is signed (a
 * clawback is negative); the dialog takes the positive default the server
 * records for no amount (the agreed pay, or the outstanding balance) and the
 * direction from the worker's status.
 */
export function payoutJobFromRow(row: PayoutDueRow): PayoutJob {
  return {
    requestId: row.request_id,
    label: `${row.request_number ? `#${row.request_number} ` : ""}${row.title}`,
    defaultCents: row.amount_cents == null ? null : Math.abs(row.amount_cents),
    kind: payoutKindFor(row.worker_payout_status) ?? "payout",
  };
}

function PayoutsDueTable({ rows, onOpen, onPaid }: { rows: PayoutDueRow[]; onOpen: (id: number) => void; onPaid: () => void }) {
  const [paying, setPaying] = useState<{ staffId: number; name: string; jobs: PayoutJob[] } | null>(null);
  const groups = useMemo(() => groupPayoutsByWorker(rows), [rows]);
  if (rows.length === 0) return <Empty>No payouts are due.</Empty>;
  return (
    <div className="flex flex-col gap-4">
      {groups.map((g) => {
        const total = sumCents(g.rows.map((r) => r.amount_cents ?? 0));
        return (
          <section key={g.staffId} aria-label={g.name} className="flex flex-col gap-2">
            <div className="flex items-center justify-between gap-2">
              <h3 className="lg-subsection">
                {g.name} <span className="font-normal text-muted-foreground">· {money(total)}</span>
              </h3>
              <Button
                size="sm"
                variant="secondary"
                onClick={() =>
                  setPaying({
                    staffId: g.staffId,
                    name: g.name,
                    jobs: g.rows.map(payoutJobFromRow),
                  })
                }
              >
                Record payout
              </Button>
            </div>
            <Table label={`Payouts due to ${g.name}`} head={["Job", "For", "Closed", "Days", "Landlord", "Amount"]}>
              {g.rows.map((r) => (
                <tr key={r.request_id} data-kind={payoutKindFor(r.worker_payout_status) ?? undefined}>
                  <RequestCell number={r.request_number} title={r.title} id={r.request_id} onOpen={onOpen} />
                  <td className="px-3 py-2 text-right">{DUE_KIND_LABEL[payoutKindFor(r.worker_payout_status) ?? "payout"]}</td>
                  <td className={NUM}>{r.closed_at ? formatDate(r.closed_at) : "—"}</td>
                  <td className={NUM}>{r.days_since_close ?? "—"}</td>
                  <td className="px-3 py-2 text-right">
                    <BillingChip status={r.landlord_billing_status} />
                  </td>
                  <td className={NUM}>{money(r.amount_cents)}</td>
                </tr>
              ))}
            </Table>
          </section>
        );
      })}
      {paying ? (
        <PayoutDialog
          open
          onOpenChange={(open) => {
            if (!open) setPaying(null);
          }}
          staffId={paying.staffId}
          workerName={paying.name}
          jobs={paying.jobs}
          onSaved={onPaid}
        />
      ) : null}
    </div>
  );
}

// ── Job profitability ──────────────────────────────────────────────

export type FlagFilter = "all" | MarkupFlag;

export function filterByFlag(rows: readonly ProfitabilityRow[], flag: FlagFilter): ProfitabilityRow[] {
  return flag === "all" ? rows.slice() : rows.filter((r) => r.markup_flag === flag);
}

function ProfitabilityTable({ rows, onOpen }: { rows: ProfitabilityRow[]; onOpen: (id: number) => void }) {
  const [flag, setFlag] = useState<FlagFilter>("all");
  const shown = filterByFlag(rows, flag);
  const profit = sumCents(shown.map((r) => r.profit_cents));
  const revenue = sumCents(shown.map((r) => r.final_landlord_price_cents));
  return (
    <div className="flex flex-col gap-3">
      <div className="sm:max-w-xs">
        <NativeSelect id="finance-flag" label="Markup flag" value={flag} onChange={(v) => setFlag(v as FlagFilter)}>
          <option value="all">All jobs</option>
          {(["in_band", "out_of_band", "above_35", "below_cost"] as const).map((f) => (
            <option key={f} value={f}>
              {MARKUP_FLAG_LABEL[f]}
            </option>
          ))}
        </NativeSelect>
      </div>
      {shown.length === 0 ? (
        <Empty>{rows.length === 0 ? "No closed jobs in this period." : "No jobs with this flag."}</Empty>
      ) : (
        <Table
          label="Job profitability"
          head={["Job", "Worker (orig → final)", "Price (orig → final)", "Markup", "Profit", "Margin", "Flag"]}
          foot={
            <tr>
              <td className="px-3 py-2">Total · {shown.length} jobs</td>
              <td className={NUM} />
              <td className={NUM}>{money(revenue)}</td>
              <td className={NUM} />
              <td className={NUM} data-testid="profit-total">
                {money(profit)}
              </td>
              <td className={NUM} />
              <td className={NUM} />
            </tr>
          }
        >
          {shown.map((r) => (
            <tr key={r.request_id} data-flag={r.markup_flag ?? undefined}>
              <RequestCell number={r.request_number} title={r.title} id={r.request_id} onOpen={onOpen} />
              <td className={NUM}>
                {money(r.original_worker_comp_cents)} → {money(r.final_worker_comp_cents)}
              </td>
              <td className={NUM}>
                {money(r.original_landlord_price_cents)} → {money(r.final_landlord_price_cents)}
              </td>
              <td className={NUM}>
                {money(r.markup_cents)} · {bpsPercent(r.effective_markup_bps)}
              </td>
              <td className={cn(NUM, r.profit_cents < 0 && "text-destructive")}>{money(r.profit_cents)}</td>
              <td className={NUM}>{bpsPercent(r.margin_bps)}</td>
              <td className="px-3 py-2 text-right text-xs">{r.markup_flag ? MARKUP_FLAG_LABEL[r.markup_flag] : "—"}</td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}

// ── Cash-in ────────────────────────────────────────────────────────

function CashInTable({ rows }: { rows: CashInRow[] }) {
  if (rows.length === 0) return <Empty>No payments received in this period.</Empty>;
  const net = sumCents(rows.map((r) => r.net_cents));
  return (
    <Table
      label="Cash-in"
      head={["Method", "Reference", "Entries", "Payments", "Refunds", "Net"]}
      foot={
        <tr>
          <td className="px-3 py-2">Total</td>
          <td />
          <td className={NUM}>{rows.reduce((n, r) => n + r.transaction_count, 0)}</td>
          <td className={NUM}>{money(sumCents(rows.map((r) => r.payments_cents)))}</td>
          <td className={NUM}>{money(sumCents(rows.map((r) => r.refunds_cents)))}</td>
          <td className={NUM} data-testid="cash-total">
            {money(net)}
          </td>
        </tr>
      }
    >
      {rows.map((r, i) => (
        <tr key={`${r.method}:${r.reference}:${i}`}>
          <td className="px-3 py-2">{r.method ? METHOD_LABEL[r.method] : "—"}</td>
          <td className="px-3 py-2 text-right">{r.reference ?? "—"}</td>
          <td className={NUM}>{r.transaction_count}</td>
          <td className={NUM}>{money(r.payments_cents)}</td>
          <td className={NUM}>{money(r.refunds_cents)}</td>
          <td className={NUM}>{money(r.net_cents)}</td>
        </tr>
      ))}
    </Table>
  );
}

// ── Exceptions ─────────────────────────────────────────────────────

const DRIFT_DETAIL: Record<string, string> = {
  cache_missing: "No finance record",
  cache_mismatch: "Cached status differs from the ledger",
  invoice_total_mismatch: "Invoice total differs from the final price",
};

function exceptionDetail(row: ExceptionRow): string {
  if (row.kind === "ledger_drift") return DRIFT_DETAIL[row.detail ?? ""] ?? "Ledger drift";
  if (row.kind === "payout_pending" && row.detail) return `Worker: ${row.detail === "due" ? "payout due" : row.detail}`;
  if (row.kind === "negative_margin" && row.detail && row.detail in MARKUP_FLAG_LABEL) {
    return MARKUP_FLAG_LABEL[row.detail as MarkupFlag];
  }
  return "";
}

function ExceptionsTable({ rows, onOpen }: { rows: ExceptionRow[]; onOpen: (id: number) => void }) {
  if (rows.length === 0) return <Empty>No exceptions. Every closed job is invoiced and paid out on time.</Empty>;
  return (
    <Table label="Exceptions" head={["Job", "Exception", "Detail", "Since", "Amount"]}>
      {rows.map((r, i) => (
        <tr key={`${r.kind}:${r.request_id}:${i}`} data-kind={r.kind}>
          <RequestCell number={r.request_number} title={r.title} id={r.request_id} onOpen={onOpen} />
          <td className="px-3 py-2 text-right">{EXCEPTION_LABEL[r.kind]}</td>
          <td className="px-3 py-2 text-right text-muted-foreground">{exceptionDetail(r)}</td>
          <td className={NUM}>{r.since ? formatDate(r.since) : "—"}</td>
          <td className={cn(NUM, (r.amount_cents ?? 0) < 0 && "text-destructive")}>{money(r.amount_cents)}</td>
        </tr>
      ))}
    </Table>
  );
}

