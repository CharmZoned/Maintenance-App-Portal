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
import { buildLandlordPaymentHistoryModel, paymentHistoryScreenState } from "@/lib/landlord-rent";
import { officeMessageHref } from "@/lib/messages";
import type { Lease, Payment, RentCharge } from "@/types";

type ListLeases = (params: { tenant_id: number }) => Promise<Lease[]>;
type ListCharges = (period: string | undefined, opts: { lease_ids: number[] }) => Promise<RentCharge[]>;

export type PaymentHistoryData =
  | { missing: true }
  | {
      missing: false;
      lease: Lease | null;
      charges: RentCharge[];
      paymentsByCharge: Map<number, Payment[]>;
      /** null = the awaiting-verification read failed (KPI shows unknown, not $0). */
      awaiting: PaymentAwaitingVerification[] | null;
      awaitingTruncated: boolean;
    };

/**
 * Loads one tenant's rent history. Lease, charge and payment failures reject (the
 * page shows Try again). A failed awaiting-verification read does not: charges and
 * payments still load and `awaiting` is null.
 */
export async function loadPaymentHistoryData(input: {
  tenantId: number;
  listLeases: ListLeases;
  listCharges: ListCharges;
  listPayments?: (chargeIds: number[]) => Promise<Map<number, Payment[]>>;
  listAwaiting?: () => Promise<PaymentAwaitingVerification[]>;
}): Promise<PaymentHistoryData> {
  const { tenantId } = input;
  const leases = await input.listLeases({ tenant_id: tenantId });
  const active = leases.find((l) => l.status === "active") ?? leases[0] ?? null;
  const leaseIds = [...new Set(leases.map((l) => l.id))];
  if (leaseIds.length === 0) return { missing: true };
  // Scope to this tenant when enrich has tenant_id; otherwise keep lease-scoped charges.
  const charges = (await input.listCharges(undefined, { lease_ids: leaseIds })).filter(
    (c) =>
      leaseIds.includes(c.lease_id) &&
      (c.tenant_id == null ||
        c.tenant_id === tenantId ||
        leases.some((l) => l.id === c.lease_id && l.primary_tenant_id === tenantId)),
  );
  const paymentsByCharge = await (input.listPayments ?? listPaymentsForChargeIds)(charges.map((c) => c.id));
  let awaiting: PaymentAwaitingVerification[] | null;
  let awaitingTruncated = false;
  try {
    const listAwaiting =
      input.listAwaiting ?? (async () => (await import("@/lib/data")).listPaymentsAwaitingVerification());
    const all = await listAwaiting();
    awaitingTruncated = all.length >= PAYMENTS_AWAITING_VERIFICATION_LIMIT;
    awaiting = all.filter((row) => row.tenant_id === tenantId);
  } catch {
    awaiting = null;
  }
  return { missing: false, lease: active, charges, paymentsByCharge, awaiting, awaitingTruncated };
}

/** Error / missing bodies for the history page (split out so the branch order is render-tested). */
export function PaymentHistoryStatus({
  screen,
  onRetry,
  navigate,
}: {
  screen: "error" | "missing";
  onRetry: () => void;
  navigate: (to: string) => void;
}) {
  if (screen === "error") {
    return (
      <StatusBanner
        title="We couldn't load this Tenant Payment History."
        body="Check your connection and try again."
        actions={
          <>
            <Button type="button" variant="secondary" size="touch" onClick={onRetry}>
              Try again
            </Button>
            <Button type="button" variant="secondary" size="touch" onClick={() => navigate(officeMessageHref())}>
              Message the Landlord Gopher Team
            </Button>
          </>
        }
      />
    );
  }
  return (
    <StatusBanner
      title="Tenant Payment History isn't available for this tenant."
      body="They may not have a lease on one of your properties, or rent has not been recorded yet."
      actions={
        <Button type="button" variant="secondary" size="touch" onClick={() => navigate("/rent")}>
          Back to Rent Summary
        </Button>
      }
    />
  );
}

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
        const data = await loadPaymentHistoryData({ tenantId, listLeases, listCharges });
        if (cancelled) return;
        if (data.missing) {
          setMissing(true);
          setCharges([]);
          setLease(null);
          setPaymentsByCharge(new Map());
          setAwaiting([]);
          setAwaitingTruncated(false);
          return;
        }
        setLease(data.lease);
        setCharges(data.charges);
        setPaymentsByCharge(data.paymentsByCharge);
        setAwaiting(data.awaiting);
        setAwaitingTruncated(data.awaitingTruncated);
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

  const screen = paymentHistoryScreenState({ loading, error, missing, hasModel: model != null });

  return (
    <PageShell
      title={
        <LandlordPortalTitle
          crumb={model ? `Landlord Portal / Home / Rent Summary / ${model.tenantName}` : "Landlord Portal / Home / Rent Summary"}
        />
      }
      width="max-w-6xl"
    >
      <Button type="button" variant="ghost" size="touch" className="-ml-2" onClick={() => navigate("/rent")}>
        <ChevronLeft aria-hidden />
        Back to Rent
      </Button>

      {screen === "loading" ? (
        <div className="space-y-4" aria-busy="true" aria-label="Loading Tenant Payment History">
          <div className="h-24 animate-pulse rounded-sm bg-muted" />
          <div className="h-28 animate-pulse rounded-sm bg-muted" />
          <div className="h-64 animate-pulse rounded-sm bg-muted" />
        </div>
      ) : screen !== "ready" || !model ? (
        <PaymentHistoryStatus
          screen={screen === "error" ? "error" : "missing"}
          onRetry={() => setReloadKey((k) => k + 1)}
          navigate={navigate}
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
                  Message the Landlord Gopher Team about {model.tenantName}
                </Button>
                <Button type="button" variant="secondary" size="touch" onClick={() => navigate(officeMessageHref())}>
                  Message the Landlord Gopher Team
                </Button>
              </div>
            }
          />

          <section className={sectionCardClass("gap-4")}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
              {model.kpis.map((kpi, index) => (
                <div key={kpi.label}>
                  <p className="lg-label uppercase text-muted-foreground">{kpi.label}</p>
                  <p className="lg-stat mt-1 text-foreground">{kpi.value}</p>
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
              <h2 className="lg-section text-foreground">Tenant Payment History</h2>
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
