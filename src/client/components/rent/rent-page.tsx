import { useEffect, useMemo, useState } from "react";
import { ChevronLeft, ChevronRight, Receipt, Sparkles } from "lucide-react";
import { useApp } from "@/context";
import { queryId, queryPeriod, type DeepLinkProps } from "@/lib/deep-link";
import { feedbackForGenerateCharges } from "@/lib/generate-charges-feedback";
import { centsToDollars, sumCents, toCents } from "@/lib/money";
import { addMonths, cn, currentPeriod, formatDate, formatMoney, formatPeriod } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PaymentDialog } from "./payment-dialog";
import { AwaitingVerificationSection, verifiedNotice, type VerificationFocus } from "./zelle-verification";
import type { ChargeStatus, RentCharge } from "@/types";
import type { ReportedZellePayment } from "@/lib/zelle-payments";
import { PageShell } from "@/components/page-shell";
import { chargeStatusLabel } from "@/components/payments/payments-model";

const STATUS_TONE: Record<ChargeStatus, string> = {
  open: "bg-info-tint text-info",
  partial: "bg-warning-tint text-warning",
  paid: "bg-success-tint text-success",
  overdue: "bg-destructive-tint text-destructive",
  waived: "bg-muted text-muted-foreground",
};

export function RentPage({ search = "", replace }: DeepLinkProps = {}) {
  const app = useApp();
  const [period, setPeriod] = useState<string>(() => queryPeriod(search) ?? currentPeriod());
  const [charges, setCharges] = useState<RentCharge[]>([]);
  const [loading, setLoading] = useState(true);
  const [paymentTarget, setPaymentTarget] = useState<RentCharge | null>(null);
  const [generating, setGenerating] = useState(false);
  /** What a deep link pointed at in "Awaiting verification" (`?verify=<intentId>` or `?period=`). */
  const [verifyFocus, setVerifyFocus] = useState<VerificationFocus | null>(null);
  const [verificationRefresh, setVerificationRefresh] = useState(0);

  useEffect(() => {
    const fromQuery = queryPeriod(search);
    const verify = queryId(search, "verify");
    if (!fromQuery && verify == null) return;
    if (fromQuery) setPeriod(fromQuery);
    setVerifyFocus({ intentId: verify, period: fromQuery });
    replace?.("/rent");
  }, [search, replace]);

  /** Period stepper: a manual move ends whatever the deep link was pointing at. */
  function stepPeriod(next: string | ((current: string) => string)) {
    setVerifyFocus(null);
    setPeriod(next);
  }

  const listCharges = app.listCharges;
  const setError = app.setError;

  /** @returns true when the period list refreshed; false when listCharges failed (sets ErrorBanner). */
  async function load(): Promise<boolean> {
    try {
      setLoading(true);
      const list = await listCharges(period);
      setCharges(list);
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoading(true);
        const list = await listCharges(period);
        if (cancelled) return;
        setCharges(list);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [period, listCharges, setError]);

  async function generate() {
    setGenerating(true);
    try {
      const res = await app.generateCharges(period);
      const reloaded = await load();
      const feedback = feedbackForGenerateCharges(
        {
          created: res.created,
          periodLabel: formatPeriod(period),
          activeLeases: res.activeLeases,
        },
        null,
      );
      if (!reloaded) {
        // Keep/enrich the load error — do not wipe it with a green success toast.
        app.setNotice(null);
        if (res.created > 0) {
          const noun = res.created === 1 ? "charge" : "charges";
          app.setError(
            `Created ${res.created} ${noun}, but the list failed to refresh.`,
          );
        }
        return;
      }
      if (feedback.kind === "notice") {
        app.setError(null);
        app.setNotice(feedback.message);
      } else {
        app.setNotice(null);
        app.setError(feedback.message);
      }
    } catch (err) {
      const feedback = feedbackForGenerateCharges(null, err);
      app.setNotice(null);
      app.setError(feedback.message);
    } finally {
      setGenerating(false);
    }
  }

  /** `?verify=<id>` without a period: show the month the payment belongs to. */
  function showPeriodOf(payment: ReportedZellePayment) {
    const chargePeriod = payment.charge?.period;
    if (verifyFocus?.period == null && chargePeriod) setPeriod(chargePeriod);
  }

  /** A reported Zelle payment was confirmed: refresh the table and totals, then say so. */
  async function afterVerified(payment: ReportedZellePayment) {
    setVerifyFocus(null);
    const reloaded = await load();
    if (!reloaded) {
      // Keep the load error — do not cover it with a green success notice.
      app.setNotice(null);
      app.setError(`${verifiedNotice(payment, app.settings.currency)} The list failed to refresh.`);
      return;
    }
    app.setError(null);
    app.setNotice(verifiedNotice(payment, app.settings.currency));
  }

  const totals = useMemo(() => rentLedgerTotals(charges, new Date().toISOString().slice(0, 10)), [charges]);

  return (
    <PageShell
      title="Rent Management"
      meta="Charges and payments per period"
      actions={
        <>
          {/* The period stepper is view state, so it sits left of the one ink
              action and names its current value rather than saying "Period". */}
          <div className="inline-flex items-center rounded-full bg-muted p-[0.1875rem]">
            <Button variant="ghost" size="icon" onClick={() => stepPeriod((p) => addMonths(p, -1))} aria-label="Previous month">
              <ChevronLeft className="h-4 w-4" />
            </Button>
            <button
              type="button"
              onClick={() => stepPeriod(currentPeriod())}
              className={cn(
                "rounded-sm px-3 py-1 text-sm font-medium transition-colors duration-150",
                period === currentPeriod()
                  ? "bg-card text-foreground shadow-raised"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {formatPeriod(period)}
            </button>
            <Button variant="ghost" size="icon" onClick={() => stepPeriod((p) => addMonths(p, 1))} aria-label="Next month">
              <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
          {app.canMutatePortfolio && charges.length > 0 ? (
            <Button onClick={generate} disabled={generating}>
              <Sparkles className="h-4 w-4" /> Generate charges
            </Button>
          ) : null}
        </>
      }
    >
        <section className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <Stat label="Rent Charged" value={formatMoney(totals.charged, app.settings.currency)} />
          <Stat label="Rent Collected" value={formatMoney(totals.collected, app.settings.currency)} tone="positive" />
          <Stat
            label="Ledger Balance"
            value={formatMoney(totals.outstanding, app.settings.currency)}
            tone={totals.outstanding > 0 ? "warn" : "default"}
          />
          <Stat
            label="Overdue Rent"
            value={formatMoney(totals.overdue, app.settings.currency)}
            tone={totals.overdue > 0 ? "danger" : "default"}
          />
        </section>

        <AwaitingVerificationSection
          currency={app.settings.currency}
          canVerify={app.canMutatePortfolio}
          focus={verifyFocus}
          refreshKey={verificationRefresh}
          onLocated={showPeriodOf}
          onVerified={(payment) => void afterVerified(payment)}
        />

        {loading ? (
          <Card className="divide-y divide-border overflow-hidden" role="status" aria-label="Loading rent charges">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="flex h-11 items-center gap-4 px-3" aria-hidden>
                <div className="h-2.5 w-32 animate-pulse rounded-full bg-muted" />
                <div className="h-2.5 w-24 animate-pulse rounded-full bg-muted" />
                <div className="ml-auto h-2.5 w-16 animate-pulse rounded-full bg-muted" />
              </div>
            ))}
          </Card>
        ) : charges.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-20 text-center">
            <Receipt className="size-7 text-faint" aria-hidden />
            <p className="font-medium">No rent charges for {formatPeriod(period)}</p>
            <p className="max-w-sm text-sm leading-relaxed text-muted-foreground">
              Generate charges from active leases for this month.
            </p>
            {app.canMutatePortfolio && (
              <Button className="mt-2" onClick={generate} disabled={generating}>
                <Sparkles className="size-4" /> Generate charges
              </Button>
            )}
          </div>
        ) : (
          <Card className="overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Property · Unit</TableHead>
                  <TableHead>Tenant</TableHead>
                  <TableHead>Due</TableHead>
                  <TableHead className="text-right">Charged</TableHead>
                  <TableHead className="text-right">Paid</TableHead>
                  <TableHead className="text-right">Charge Balance</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {charges.map((c) => {
                  const balance = Math.max(0, (c.amount ?? 0) - (c.amount_paid ?? 0));
                  return (
                    <TableRow key={c.id}>
                      <TableCell>
                        <div className="text-sm">
                          <span className="text-muted-foreground">{c.property_name}</span>
                          <span className="px-1 text-muted-foreground/40">·</span>
                          <span className="font-medium">{c.unit_name}</span>
                        </div>
                      </TableCell>
                      <TableCell>
                        {c.tenant_first_name ? (
                          <span className="text-sm">{c.tenant_first_name} {c.tenant_last_name}</span>
                        ) : (
                          <span className="text-xs text-muted-foreground">—</span>
                        )}
                      </TableCell>
                      <TableCell className="text-sm text-muted-foreground">{formatDate(c.due_date)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatMoney(c.amount, app.settings.currency)}</TableCell>
                      <TableCell className="text-right tabular-nums">{formatMoney(c.amount_paid, app.settings.currency)}</TableCell>
                      <TableCell className={cn("text-right tabular-nums font-medium", balance > 0 && "text-warning", c.status === "overdue" && "text-destructive")}>
                        {formatMoney(balance, app.settings.currency)}
                      </TableCell>
                      <TableCell>
                        <span className={cn("lg-micro inline-flex items-center rounded-full border px-2 py-0.5", STATUS_TONE[c.status])}>
                          {chargeStatusLabel(c.status)}
                        </span>
                      </TableCell>
                      <TableCell>
                        {app.canMutatePortfolio && c.status !== "paid" && c.status !== "waived" && (
                          <Button size="sm" variant="outline" onClick={() => setPaymentTarget(c)}>
                            Record payment
                          </Button>
                        )}
                        {(c.status === "paid" || c.amount_paid > 0) && (
                          <Button size="sm" variant="ghost" onClick={() => setPaymentTarget(c)}>
                            View
                          </Button>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        )}

      <PaymentDialog
        open={paymentTarget !== null}
        onOpenChange={(o) => { if (!o) setPaymentTarget(null); }}
        charge={paymentTarget}
        onSaved={() => {
          void load();
          // A payment recorded by hand changes what a waiting Zelle report would settle against.
          setVerificationRefresh((n) => n + 1);
        }}
      />
    </PageShell>
  );
}

function Stat({
  label, value, tone = "default",
}: {
  label: string;
  value: string;
  tone?: "default" | "positive" | "warn" | "danger";
}) {
  return (
    <Card className="p-4">
      <div className="stat-label">{label}</div>
      <div className={cn(
        "lg-stat mt-1 tabular-nums",
        tone === "positive" && "text-success",
        tone === "warn" && "text-warning",
        tone === "danger" && "text-destructive",
      )}>
        {value}
      </div>
    </Card>
  );
}

export type RentLedgerTotals = { charged: number; collected: number; outstanding: number; overdue: number };

/**
 * The ledger's four totals, in dollars. Summed in integer cents (D8) so many
 * charges never drift (0.1 + 0.2 is 0.3). `today` is "YYYY-MM-DD".
 */
export function rentLedgerTotals(
  charges: readonly Pick<RentCharge, "amount" | "amount_paid" | "status" | "due_date">[],
  today: string,
): RentLedgerTotals {
  const cents = (n: number | null | undefined) => toCents(n) ?? 0;
  const charged = sumCents(charges.map((c) => cents(c.amount)));
  const collected = sumCents(charges.map((c) => cents(c.amount_paid)));
  const overdue = sumCents(
    charges
      .filter(
        (c) =>
          c.status === "overdue" ||
          (c.status !== "paid" && c.status !== "waived" && c.due_date < today && c.amount_paid < c.amount),
      )
      .map((c) => cents(c.amount) - cents(c.amount_paid)),
  );
  return {
    charged: centsToDollars(charged),
    collected: centsToDollars(collected),
    outstanding: centsToDollars(Math.max(0, charged - collected)),
    overdue: centsToDollars(overdue),
  };
}
