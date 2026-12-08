import { useEffect, useMemo, useState } from "react";
import { ChevronLeft } from "lucide-react";
import { useApp } from "@/context";
import {
  LandlordPageIntro,
  LandlordPortalTitle,
  StatusBanner,
  sectionCardClass,
} from "@/components/landlord";
import { PageShell } from "@/components/page-shell";
import { Button } from "@/components/ui/button";
import { listPaymentsForChargeIds } from "@/components/payments/load-tenant-payments";
import { PAYMENTS_AWAITING_VERIFICATION_LIMIT, type PaymentAwaitingVerification } from "@/lib/data";
import { queryId, queryPeriod } from "@/lib/deep-link";
import {
  buildLandlordRentRollModel,
  rentHistoryHref,
  type LandlordRentRollFilter,
} from "@/lib/landlord-rent";
import { officeMessageHref } from "@/lib/messages";
import { addMonths, cn, currentPeriod } from "@/lib/utils";
import type { RentCharge, Unit } from "@/types";
import { LandlordRentTable, RentKpiStrip, RentMonthSwitcher } from "./landlord-rent-ui";

export function LandlordRentRollPage({
  search = "",
  navigate,
}: {
  search?: string;
  navigate: (to: string) => void;
}) {
  const { properties, listUnits, listCharges, listLeases, settings, setError } = useApp();
  const [period, setPeriod] = useState(() => queryPeriod(search) ?? currentPeriod());
  const [propertyFilter, setPropertyFilter] = useState<number | null>(() => queryId(search, "property"));
  const [statusFilter, setStatusFilter] = useState<LandlordRentRollFilter>("all");
  const [units, setUnits] = useState<Unit[]>([]);
  const [charges, setCharges] = useState<RentCharge[]>([]);
  const [paymentsByCharge, setPaymentsByCharge] = useState<Map<number, import("@/types").Payment[]>>(
    () => new Map(),
  );
  const [awaiting, setAwaiting] = useState<PaymentAwaitingVerification[] | null>([]);
  const [awaitingTruncated, setAwaitingTruncated] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const propertyKey = properties.map((p) => p.id).join(",");

  useEffect(() => {
    const fromQuery = queryPeriod(search);
    const property = queryId(search, "property");
    if (fromQuery) setPeriod(fromQuery);
    if (property != null) setPropertyFilter(property);
  }, [search]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        // One portfolio units read (not per-property). Ended leases still needed for past months.
        const nextUnits = await listUnits();
        const leases = await listLeases({
          unit_ids: nextUnits.map((u) => u.id),
        });
        const leaseIds = leases.map((l) => l.id);
        const nextCharges = await listCharges(period, { lease_ids: leaseIds });
        const payments = await listPaymentsForChargeIds(nextCharges.map((c) => c.id));
        let nextAwaiting: PaymentAwaitingVerification[] | null = [];
        let truncated = false;
        try {
          const data = await import("@/lib/data");
          nextAwaiting = await data.listPaymentsAwaitingVerification();
          truncated = nextAwaiting.length >= PAYMENTS_AWAITING_VERIFICATION_LIMIT;
        } catch {
          nextAwaiting = null;
        }
        if (cancelled) return;
        setUnits(nextUnits);
        setCharges(nextCharges);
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
  }, [period, reloadKey, propertyKey, properties, listUnits, listCharges, listLeases, setError]);

  const model = useMemo(
    () =>
      buildLandlordRentRollModel({
        properties,
        units,
        charges,
        paymentsByCharge,
        awaiting,
        awaitingTruncated,
        period,
        propertyFilterId: propertyFilter,
        statusFilter,
        currency: settings.currency,
      }),
    [properties, units, charges, paymentsByCharge, awaiting, awaitingTruncated, period, propertyFilter, statusFilter, settings.currency],
  );

  return (
    <PageShell
      title={<LandlordPortalTitle crumb="Landlord Portal / Home / Rent Summary" />}
      width="max-w-6xl"
    >
      <Button type="button" variant="ghost" size="touch" className="-ml-2" onClick={() => navigate("/home")}>
        <ChevronLeft aria-hidden />
        Back to Home
      </Button>

      <LandlordPageIntro
        eyebrow={model.eyebrow}
        title={model.title}
        description={model.description}
        action={
          <Button type="button" variant="secondary" size="touch" onClick={() => navigate(officeMessageHref())}>
            Message the Landlord Gopher Team
          </Button>
        }
      />

      {loading ? (
        <div className="space-y-4" aria-busy="true" aria-label="Loading Rent Summary">
          <div className="h-12 animate-pulse rounded-sm bg-muted" />
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            <div className="h-28 animate-pulse rounded-sm bg-muted" />
            <div className="h-28 animate-pulse rounded-sm bg-muted" />
            <div className="h-28 animate-pulse rounded-sm bg-muted" />
            <div className="h-28 animate-pulse rounded-sm bg-muted" />
          </div>
          <div className="h-64 animate-pulse rounded-sm bg-muted" />
        </div>
      ) : error ? (
        <StatusBanner
          title="We couldn't load the Rent Summary."
          body="Check your connection and try again. If this keeps happening, message the Landlord Gopher Team."
          actions={
            <>
              <Button type="button" variant="secondary" size="touch" onClick={() => setReloadKey((k) => k + 1)}>
                Try again
              </Button>
              <Button type="button" variant="secondary" size="touch" onClick={() => navigate(officeMessageHref())}>
                Message the Landlord Gopher Team
              </Button>
            </>
          }
        />
      ) : (
        <div className="space-y-6">
          <div className="flex flex-col gap-3 lg:flex-row lg:flex-wrap lg:items-center">
            <RentMonthSwitcher
              label={model.periodLabel}
              onPrev={() => setPeriod((p) => addMonths(p, -1))}
              onNext={() => setPeriod((p) => addMonths(p, 1))}
            />
            <label className="flex min-w-[220px] flex-col gap-1">
              <span className="sr-only">Property</span>
              <select
                className="h-11 rounded-sm border border-border bg-card px-3 lg-body text-foreground"
                value={propertyFilter == null ? "" : String(propertyFilter)}
                onChange={(e) => setPropertyFilter(e.target.value ? Number(e.target.value) : null)}
                aria-label="Property filter"
              >
                <option value="">Property: All properties</option>
                {properties.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex flex-wrap gap-2" role="tablist" aria-label="Rent status filter">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "late", label: model.lateCount ? `Overdue · ${model.lateCount}` : "Overdue" },
                  {
                    id: "awaiting",
                    label: model.awaitingCount
                      ? `Awaiting Payment Verification · ${model.awaitingCount}`
                      : "Awaiting Payment Verification",
                  },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={statusFilter === tab.id}
                  className={cn(
                    "h-11 rounded-sm px-4 lg-body-medium",
                    statusFilter === tab.id
                      ? "bg-brand-tint text-brand-text"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                  onClick={() => setStatusFilter(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <RentKpiStrip kpis={model.kpis} />

          <section className="space-y-3">
            <div className="flex flex-col gap-1 sm:flex-row sm:items-baseline sm:justify-between">
              <h2 className="lg-section text-foreground">{model.tableTitle}</h2>
              <p className="lg-caption text-muted-foreground">{model.tableHint}</p>
            </div>
            {model.rows.length === 0 && units.length === 0 ? (
              <p className={sectionCardClass("lg-body text-muted-foreground")}>
                No properties are linked to your account yet.
              </p>
            ) : (
              <LandlordRentTable
                rows={model.rows}
                showProperty
                onHistory={(row) => {
                  if (row.tenantId != null) navigate(rentHistoryHref(row.tenantId));
                }}
              />
            )}
            <p className="lg-caption text-muted-foreground">{model.footnote}</p>
          </section>
        </div>
      )}
    </PageShell>
  );
}
