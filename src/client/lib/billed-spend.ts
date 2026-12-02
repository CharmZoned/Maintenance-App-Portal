import { centsToDollars, sumCents, toCents } from "@/lib/money";
import { formatMoney } from "@/lib/utils";
import type { WorkOrder } from "@/types";

/**
 * What an owner has been billed for maintenance: the one figure Home, the
 * property page and the Maintenance page all show (audit N2).
 *
 * Source: `landlord_price` (MaintenanceRequestLandlordPrices), the same amount
 * the request page shows the owner. Only completed requests count, dated by
 * when they were completed. A price on an open request is a quote, not a bill,
 * so it is left out; so is a request with no price.
 */
export type BilledSpend = {
  month: number;
  year: number;
};

export type BilledSpendSummary = BilledSpend & {
  /** Number of closed, priced requests completed in `now`'s year (through today). */
  pricedThisYear: number;
};

export const BILLED_LABEL = "Billed";

type BilledOrder = Pick<WorkOrder, "status" | "landlord_price" | "completed_at">;

/** What a billed-spend read returns: just enough to sum and to scope by property. */
export type BilledRow = BilledOrder & Pick<WorkOrder, "id" | "property_id" | "created_at">;

/** The billed amount in integer cents, or null when the order is not a bill. */
function billedCents(order: BilledOrder): number | null {
  if (order.status !== "closed") return null;
  // PostgREST may hand `numeric` back as a string; toCents reads either exactly.
  return toCents(order.landlord_price as number | string | null);
}

export function billedAmount(order: BilledOrder): number | null {
  const cents = billedCents(order);
  return cents == null ? null : centsToDollars(cents);
}

/**
 * Sums closed, priced requests in integer cents (D8) using only a real
 * `completed_at` date on or before `now`'s local calendar day.
 */
export function billedSpendSummary(orders: readonly BilledOrder[], now: Date): BilledSpendSummary {
  const today = localDayKey(now);
  const yearNum = now.getFullYear();
  const monthNum = now.getMonth();
  let month = 0;
  let year = 0;
  let pricedThisYear = 0;
  for (const order of orders) {
    const cents = billedCents(order);
    if (cents == null) continue;
    const when = parseWhen(order.completed_at);
    if (!when || localDayKey(when) > today || when.getFullYear() !== yearNum) continue;
    pricedThisYear += 1;
    year = sumCents([year, cents]);
    if (when.getMonth() === monthNum) month = sumCents([month, cents]);
  }
  return { month: centsToDollars(month), year: centsToDollars(year), pricedThisYear };
}

/** Sums in integer cents (D8), so 0.1 + 0.2 is 0.3 and many small bills never drift. */
export function billedSpend(orders: readonly BilledOrder[], now: Date): BilledSpend {
  const { month, year } = billedSpendSummary(orders, now);
  return { month, year };
}

function localDayKey(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function parseWhen(iso: string | null | undefined): Date | null {
  if (!iso) return null;
  // A bare date is a calendar day in local time, not UTC midnight.
  const when = /^\d{4}-\d{2}-\d{2}$/.test(iso) ? new Date(`${iso}T00:00:00`) : new Date(iso);
  return Number.isNaN(when.getTime()) ? null : when;
}

export type BilledSpendText = {
  /** "$120 this month" */
  month: string;
  /** "$120" */
  monthAmount: string;
  /** "$120 this year" */
  year: string;
  /** "$120" */
  yearAmount: string;
  /** "$120 this month · $120 this year" */
  both: string;
  /** "Billed: $120 this month · $120 this year" */
  line: string;
};

export function billedSpendText(spend: BilledSpend, currency?: string): BilledSpendText {
  const monthAmount = formatMoney(spend.month, currency);
  const yearAmount = formatMoney(spend.year, currency);
  const month = `${monthAmount} this month`;
  const year = `${yearAmount} this year`;
  const both = `${month} · ${year}`;
  return { month, monthAmount, year, yearAmount, both, line: `${BILLED_LABEL}: ${both}` };
}

/** Start of the current year as an ISO instant, for loading this year's completed requests. */
export function billedYearStart(now: Date): string {
  return new Date(now.getFullYear(), 0, 1).toISOString();
}
