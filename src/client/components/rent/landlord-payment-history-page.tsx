import { useEffect, useMemo, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { useApp } from "@/context";
import {
  LandlordPageIntro,
  LandlordPortalTitle,
  StatusBanner,
  ToneBadge,
  sectionCardClass,
} from "@/components/landlord";
import { PageShell } from "@/components/page-shell";
import { Button } from "@/components/ui/button";
import { listPaymentsForChargeIds } from "@/components/payments/load-tenant-payments";
import { PAYMENTS_AWAITING_VERIFICATION_LIMIT, type PaymentAwaitingVerification } from "@/lib/data";
import { buildLandlordPaymentHistoryModel } from "@/lib/landlord-rent";
import { officeMessageHref } from "@/lib/messages";
import type { Lease, Payment, RentCharge } from "@/types";
export function LandlordPaymentHistoryPage({
  tenantId,
  navigate,
}: {
  tenantId: number;
  navigate: (to: string) => void;
}) {
  const { listCharges, listLeases, settings, setError } = useApp();
  const [charges, setCharges] = useState<RentCharge[]>([]);
  const [lease, setLease] = useState<Lease | null>(null);
  const [paymentsByCharge, setPaymentsByCharge] = useState<Map<number, Payment[]>>(() => new Map());
  const [awaiting, setAwaiting] = useState<PaymentAwaitingVerification[] | null>([]);
  const [awaitingTruncated, setAwaitingTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [missing, setMissing] = useState(false);
  const [error, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setMissing(false);
      setLoadError(null);
      try {
        const leases = await listLeases({ tenant_id: tenantId });
        const active = leases.find((l) => l.status === "active") ?? leases[0] ?? null;
        const leaseIds = [...new Set(leases.map((l) => l.id))];
        if (leaseIds.length === 0) {
          if (!cancelled) {
            setMissing(true);
            setCharges([]);
            setLease(null);
            setPaymentsByCharge(new Map());
            setAwaiting([]);
            setAwaitingTruncated(false);
          }
          return;
        }
        const nextCharges = (await listCharges(undefined, { lease_ids: leaseIds })).filter(
          (c) => c.tenant_id === tenantId || c.lease_id === active?.id || leaseIds.includes(c.lease_id),
        );
        // Scope to this tenant when enrich has tenant_id; otherwise keep lease-scoped charges.
        const scoped = nextCharges.filter(
          (c) => c.tenant_id == null || c.tenant_id === tenantId || leases.some((l) => l.id === c.lease_id && l.primary_tenant_id === tenantId),
        );
        const payments = await listPaymentsForChargeIds(scoped.map((c) => c.id));
        let nextAwaiting: PaymentAwaitingVerification[] | null = [];
        let truncated = false;
        try {
          const data = await import("@/lib/data");
          const all = await data.listPaymentsAwaitingVerification();
          truncated = all.length >= PAYMENTS_AWAITING_VERIFICATION_LIMIT;
          nextAwaiting = all.filter((row) => row.tenant_id === tenantId);
        } catch {
          nextAwaiting = null;
        }
        if (cancelled) return;
        setLease(active);
        setCharges(scoped);
        setPaymentsByCharge(payments);
        setAwaiting(nextAwaiting);
        setAwaitingTruncated(truncated);
      } catch (err) {
        if (cancelled) return;
        const message = (err as Error).message;
        setLoadError(message);
        setError(message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [tenantId, reloadKey, listCharges, listLeases, setError]);

  const tenantName = useMemo(() => {
    const fromCharge = charges.find((c) => c.tenant_id === tenantId);
    if (fromCharge) {
      return [fromCharge.tenant_first_name, fromCharge.tenant_last_name].filter(Boolean).join(" ") || "Tenant";
    }
    if (lease) {
      return [lease.tenant_first_name, lease.tenant_last_name].filter(Boolean).join(" ") || "Tenant";
    }
    return "Tenant";
  }, [charges, lease, tenantId]);

  const model = useMemo(() => {
    if (missing || (!loading && charges.length === 0 && !lease)) return null;
    const sample = charges[0];
    return buildLandlordPaymentHistoryModel({
      tenantName,
      unitLabel: sample?.unit_name ?? lease?.unit_name ?? null,
      propertyName: sample?.property_name ?? lease?.property_name ?? null,
      lease,
      charges,
      paymentsByCharge,
      awaiting,
      awaitingTruncated,
      currency: settings.currency,
    });
  }, [missing, loading, charges, lease, tenantName, paymentsByCharge, awaiting, awaitingTruncated, settings.currency]);

  return (
    <PageShell
      title={
        <LandlordPortalTitle
          crumb={model ? `Landlord portal / Home / Rent / ${model.tenantName}` : "Landlord portal / Home / Rent"}
        />
      }
      width="max-w-6xl"
    >
      <Button type="button" variant="ghost" size="touch" className="-ml-2" onClick={() => navigate("/rent")}>
        <ChevronLeft aria-hidden />
        Back to Rent
      </Button>

      {loading ? (
        <div className="space-y-4" aria-busy="true" aria-label="Loading payment history">
          <div className="h-24 animate-pulse rounded-sm bg-muted" />
          <div className="h-28 animate-pulse rounded-sm bg-muted" />
          <div className="h-64 animate-pulse rounded-sm bg-muted" />
        </div>
      ) : error ? (
        <StatusBanner
          title="We couldn't load this payment history."
          body="Check your connection and try again."
          actions={
            <>
              <Button type="button" variant="secondary" size="touch" onClick={() => setReloadKey((k) => k + 1)}>
                Try again
              </Button>
              <Button type="button" variant="secondary" size="touch" onClick={() => navigate(officeMessageHref())}>
                Message Landlord Gopher
              </Button>
            </>
          }
        />
      ) : missing || !model ? (
        <StatusBanner
          title="Payment history isn't available for this tenant."
          body="They may not have a lease on one of your properties, or rent has not been recorded yet."
          actions={
            <Button type="button" variant="secondary" size="touch" onClick={() => navigate("/rent")}>
              Back to rent roll
            </Button>
          }
        />
      ) : (
        <div className="space-y-6">
          <LandlordPageIntro
            eyebrow={model.eyebrow}
            title={model.tenantName}
            description={model.leaseLine}
            action={
              <div className="flex flex-col gap-2 sm:flex-row">
                <Button
                  type="button"
                  size="touch"
                  onClick={() =>
                    navigate(
                      officeMessageHref({
                        about: [model.tenantName, model.leaseLine],
                      }),
                    )
                  }
                >
                  Message the office about {model.tenantName}
                </Button>
                <Button type="button" variant="secondary" size="touch" onClick={() => navigate(officeMessageHref())}>
                  Message Landlord Gopher
                </Button>
              </div>
            }
          />

          <section className={sectionCardClass("gap-4")}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {model.kpis.map((kpi, index) => (
                <div key={kpi.label}>
                  <p className="lg-label uppercase text-muted-foreground">{kpi.label}</p>
                  <p className="mt-1 lg-heading text-foreground">{kpi.value}</p>
                  {index === 0 && model.balanceBadge ? (
                    <div className="mt-2 flex flex-wrap items-center gap-2">
                      <ToneBadge chip={model.balanceBadge} />
                      {model.balanceCaption ? (
                        <p className="lg-caption text-muted-foreground">{model.balanceCaption}</p>
                      ) : null}
                    </div>
                  ) : kpi.caption ? (
                    <p className="mt-1.5 lg-caption text-muted-foreground">{kpi.caption}</p>
                  ) : null}
                </div>
              ))}
            </div>
          </section>

          <section className="space-y-3">
            <div className="flex items-baseline justify-between gap-3">
              <h2 className="lg-section text-foreground">Payment history</h2>
              <p className="lg-caption text-muted-foreground">Newest first · read-only</p>
            </div>

            <div className="hidden overflow-hidden rounded-sm border border-border bg-card md:block">
              <div className="flex gap-4 bg-muted px-5 py-3 lg-label uppercase text-muted-foreground">
                <p className="min-w-0 flex-1">Period</p>
                <p className="w-[100px] shrink-0">Due</p>
                <p className="w-[110px] shrink-0">Amount</p>
                <p className="w-[110px] shrink-0">Paid on</p>
                <p className="min-w-0 flex-[1.2]">How paid</p>
                <p className="w-[100px] shrink-0">Status</p>
              </div>
              <ul>
                {model.rows.map((row) => (
                  <li key={row.id} className="flex items-center gap-4 border-t border-border px-5 py-4">
                    <p className="min-w-0 flex-1 whitespace-pre-line lg-body-medium text-foreground">{row.periodLabel}</p>
                    <p className="w-[100px] shrink-0 lg-body text-foreground">{row.dueLine}</p>
                    <p className="w-[110px] shrink-0 lg-body text-foreground">{row.amountLine}</p>
                    <p className="w-[110px] shrink-0 lg-body text-foreground">{row.paidOnLine}</p>
                    <p className="min-w-0 flex-[1.2] lg-body text-foreground">{row.howPaid}</p>
                    <div className="w-[100px] shrink-0">
                      <ToneBadge chip={row.status} />
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            <ul className="grid grid-cols-1 gap-3 md:hidden">
              {model.rows.map((row) => (
                <li key={row.id} className={sectionCardClass("gap-2 p-5")}>
                  <div className="flex items-start justify-between gap-3">
                    <p className="whitespace-pre-line lg-body-medium text-foreground">{row.periodLabel}</p>
                    <ToneBadge chip={row.status} />
                  </div>
                  <p className="lg-body text-foreground">{row.amountLine}</p>
                  <p className="lg-caption text-muted-foreground">
                    Due {row.dueLine} · Paid {row.paidOnLine}
                  </p>
                  <p className="lg-caption text-muted-foreground">{row.howPaid}</p>
                </li>
              ))}
            </ul>

            {model.rows.length === 0 ? (
              <p className="rounded-sm border border-border bg-card p-6 lg-body text-muted-foreground">
                No payments recorded yet for this tenant.
              </p>
            ) : null}

            <p className="lg-caption text-muted-foreground">{model.footnote}</p>
          </section>
        </div>
      )}
    </PageShell>
  );
}
