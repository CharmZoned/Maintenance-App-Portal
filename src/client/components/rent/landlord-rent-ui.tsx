import { ChevronLeft, ChevronRight } from "lucide-react";
import { ToneBadge, sectionCardClass } from "@/components/landlord";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import type { LandlordRentRow, RentKpi, RentStatusChip } from "@/lib/landlord-rent";

export function RentMonthSwitcher({
  label,
  onPrev,
  onNext,
}: {
  label: string;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <div className="flex items-center gap-1 rounded-sm border border-border bg-card px-1">
      <Button type="button" variant="ghost" size="touch" className="px-3.5" onClick={onPrev} aria-label="Previous month">
        <ChevronLeft aria-hidden />
      </Button>
      <p className="min-w-[9rem] text-center lg-body-medium text-foreground">{label}</p>
      <Button type="button" variant="ghost" size="touch" className="px-3.5" onClick={onNext} aria-label="Next month">
        <ChevronRight aria-hidden />
      </Button>
    </div>
  );
}

export function RentKpiStrip({ kpis }: { kpis: RentKpi[] }) {
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
      {kpis.map((kpi) => (
        <div key={kpi.label} className="rounded-sm border border-border bg-card p-5">
          <p className="lg-label uppercase text-muted-foreground">{kpi.label}</p>
          <p className="lg-stat mt-1.5 text-foreground">{kpi.value}</p>
          {kpi.caption ? <p className="mt-1.5 lg-caption text-muted-foreground">{kpi.caption}</p> : null}
        </div>
      ))}
    </div>
  );
}

export function LandlordRentTable({
  rows,
  onHistory,
  showProperty = false,
}: {
  rows: LandlordRentRow[];
  onHistory: (row: LandlordRentRow) => void;
  showProperty?: boolean;
}) {
  if (rows.length === 0) {
    return (
      <p className="rounded-sm border border-border bg-card p-6 lg-body text-muted-foreground">
        No rent rows for this filter.
      </p>
    );
  }

  return (
    <>
      <div className="hidden overflow-hidden rounded-sm border border-border bg-card md:block">
        <div className="flex gap-4 bg-muted px-5 py-3 lg-label uppercase text-muted-foreground">
          <p className="w-[140px] shrink-0">Unit</p>
          <p className="w-[140px] shrink-0">Tenant</p>
          <p className="w-[130px] shrink-0">Rent</p>
          <p className="w-[110px] shrink-0">Paid</p>
          <p className="min-w-0 flex-1">How paid</p>
          <p className="w-[140px] shrink-0">Status</p>
          <p className="w-[120px] shrink-0" />
        </div>
        <ul>
          {rows.map((row) => (
            <li
              key={row.id}
              className="flex items-center gap-4 border-t border-border px-5 py-4"
            >
              <div className="w-[140px] shrink-0">
                <p className="lg-body-medium text-foreground">{row.unitLabel}</p>
                {showProperty && row.addressLine ? (
                  <p className="lg-caption text-muted-foreground">{row.addressLine}</p>
                ) : null}
              </div>
              <p className="w-[140px] shrink-0 lg-body text-foreground">{row.tenantName}</p>
              <p className="w-[130px] shrink-0 lg-body text-foreground">{row.rentLine}</p>
              <p className="w-[110px] shrink-0 lg-body text-foreground">{row.paidLine}</p>
              <p className="min-w-0 flex-1 lg-body text-foreground">{row.howPaid}</p>
              <div className="w-[140px] shrink-0">
                <StatusBlock chip={row.status} detail={row.statusDetail} />
              </div>
              <div className="w-[120px] shrink-0">
                {row.tenantId != null && !row.vacant ? (
                  <button
                    type="button"
                    className="lg-body-medium text-brand-text hover:underline"
                    onClick={() => onHistory(row)}
                  >
                    View history ›
                  </button>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      </div>

      <ul className="grid grid-cols-1 gap-4 md:hidden">
        {rows.map((row) => (
          <li key={row.id} className={sectionCardClass("gap-3 p-5")}>
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <p className="lg-body-medium text-foreground">{row.unitLabel}</p>
                {row.addressLine ? <p className="lg-caption text-muted-foreground">{row.addressLine}</p> : null}
                <p className="mt-1 lg-body text-foreground">{row.tenantName}</p>
              </div>
              <ToneBadge chip={row.status} />
            </div>
            <dl className="grid grid-cols-2 gap-3">
              <div>
                <dt className="lg-label uppercase text-muted-foreground">Rent</dt>
                <dd className="lg-body text-foreground">{row.rentLine}</dd>
              </div>
              <div>
                <dt className="lg-label uppercase text-muted-foreground">Paid</dt>
                <dd className="lg-body text-foreground">{row.paidLine}</dd>
              </div>
            </dl>
            <p className="lg-caption text-muted-foreground">{row.howPaid}</p>
            {row.statusDetail ? <p className="lg-caption text-muted-foreground">{row.statusDetail}</p> : null}
            {row.tenantId != null && !row.vacant ? (
              <Button type="button" variant="secondary" size="touch" className="w-full" onClick={() => onHistory(row)}>
                View history
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}

function StatusBlock({ chip, detail }: { chip: RentStatusChip; detail: string | null }) {
  return (
    <div className={cn("flex flex-col gap-1")}>
      <ToneBadge chip={chip} />
      {detail ? <p className="lg-caption text-muted-foreground">{detail}</p> : null}
    </div>
  );
}
