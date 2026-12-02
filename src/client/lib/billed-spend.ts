import { centsToDollars, sumCents, toCents } from "@/lib/money";
import { formatMoney } from "@/lib/utils";
import type { WorkOrder } from "@/types";

/**
 * What an owner has been billed for maintenance: the one figure Home, the
 * property page and the Maintenance page all show (audit N2).
 *
 * Decision #24 ("billed" means invoiced; wave 3 contract §1.4):
 * - v2 requests: issued (non-void) maintenance invoices from `fin_my_billed`,
 *   dated by when the invoice was issued. A closed v2 job that is not invoiced
 *   yet is not billed.
 * - v1 requests keep the legacy rule: `landlord_price`
 *   (MaintenanceRequestLandlordPrices) on completed requests, dated by when
 *   they were completed. A price on an open request is a quote, not a bill, so
 *   it is left out; so is a request with no price. (v2 requests never have a
 *   legacy price row; an order that also has an invoice counts once, by its
 *   invoice.)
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

type BilledOrder = Pick<WorkOrder, "status" | "landlord_price" | "completed_at"> & { id?: number };

/** An issued v2 invoice (`fin_my_billed`, lib/finance `BilledInvoice`). */
export type BilledInvoiceInput = {
  request_id: number;
  property_id?: number | null;
  total_cents: number;
  issued_at: string;
};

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
export function billedSpendSummary(
  orders: readonly BilledOrder[],
  now: Date,
  invoices: readonly BilledInvoiceInput[] = [],
): BilledSpendSummary {
  const today = localDayKey(now);
  const yearNum = now.getFullYear();
  const monthNum = now.getMonth();
  let month = 0;
  let year = 0;
  let pricedThisYear = 0;
  const add = (cents: number, when: Date | null) => {
    if (!when || localDayKey(when) > today || when.getFullYear() !== yearNum) return;
    pricedThisYear += 1;
    year = sumCents([year, cents]);
    if (when.getMonth() === monthNum) month = sumCents([month, cents]);
  };
  const invoiced = new Set(invoices.map((invoice) => invoice.request_id));
  for (const order of orders) {
    if (order.id != null && invoiced.has(order.id)) continue;
    const cents = billedCents(order);
    if (cents == null) continue;
    add(cents, parseWhen(order.completed_at));
  }
  for (const invoice of invoices) {
    if (!Number.isSafeInteger(invoice.total_cents)) continue;
    add(invoice.total_cents, parseWhen(invoice.issued_at));
  }
  return { month: centsToDollars(month), year: centsToDollars(year), pricedThisYear };
}

/** Sums in integer cents (D8), so 0.1 + 0.2 is 0.3 and many small bills never drift. */
export function billedSpend(
  orders: readonly BilledOrder[],
  now: Date,
  invoices: readonly BilledInvoiceInput[] = [],
): BilledSpend {
  const { month, year } = billedSpendSummary(orders, now, invoices);
  return { month, year };
}

/** The invoices of one property (or all of them for "all"). */
export function invoicesForProperty(
  invoices: readonly BilledInvoiceInput[],
  propertyId: number | "all",
): BilledInvoiceInput[] {
  return propertyId === "all" ? invoices.slice() : invoices.filter((invoice) => invoice.property_id === propertyId);
}

/** Invoiced amount per request (cents), for showing what a v2 job was billed. */
export function invoicedCentsByRequest(invoices: readonly BilledInvoiceInput[] | null | undefined): Map<number, number> {
  const out = new Map<number, number>();
  for (const invoice of invoices ?? []) out.set(invoice.request_id, invoice.total_cents);
  return out;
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
