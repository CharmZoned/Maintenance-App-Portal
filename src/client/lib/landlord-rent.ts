import {
  PAYMENTS_AWAITING_VERIFICATION_LIMIT,
  type PaymentAwaitingVerification,
} from "@/lib/data";
import { centsToDollars, formatCents, sumCents, toCents } from "@/lib/money";
import { daysBetween, formatMoney, formatPeriod, toIsoDate } from "@/lib/utils";
import type { Lease, Payment, Property, RentCharge, Unit } from "@/types";

/**
 * Read-only landlord rent roll / payment history view models (Figma LR, LPD Rent, LRH).
 * Built from live RentCharges + Payments (+ PaymentIntents awaiting verification).
 * No record_payment / Stripe writes.
 */

export type RentTone = "neutral" | "warning" | "info" | "success" | "brand";

export type RentStatusChip = { label: string; tone: RentTone };

export type RentKpi = {
  label: string;
  value: string;
  caption: string;
};

export type LandlordRentRow = {
  id: string;
  chargeId: number | null;
  tenantId: number | null;
  unitLabel: string;
  propertyLabel: string | null;
  addressLine: string | null;
  tenantName: string;
  /** The month's rent, e.g. "$1,200". No due date: the client asked for that column to go (Dec 2026). */
  rentLine: string;
  paidLine: string;
  howPaid: string;
  status: RentStatusChip;
  statusDetail: string | null;
  vacant: boolean;
};

export type LandlordPropertyRentModel = {
  title: string;
  periodLabel: string;
  kpis: RentKpi[];
  rows: LandlordRentRow[];
  footnote: string;
};

export type LandlordRentRollFilter = "all" | "late" | "awaiting";

export type LandlordRentRollModel = {
  eyebrow: string;
  title: string;
  description: string;
  periodLabel: string;
  tableTitle: string;
  tableHint: string;
  kpis: RentKpi[];
  rows: LandlordRentRow[];
  lateCount: number;
  awaitingCount: number;
  footnote: string;
};

export type PaymentHistoryRow = {
  id: string;
  periodLabel: string;
  dueLine: string;
  amountLine: string;
  paidOnLine: string;
  howPaid: string;
  status: RentStatusChip;
};

export type LandlordPaymentHistoryModel = {
  eyebrow: string;
  tenantName: string;
  leaseLine: string;
  kpis: RentKpi[];
  balanceBadge: RentStatusChip | null;
  balanceCaption: string | null;
  rows: PaymentHistoryRow[];
  footnote: string;
};

const SHORT_MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;

export const RENT_READONLY_FOOTNOTE =
  "Rent is read-only here. The Landlord Gopher Team verifies Zelle, check and cash payments.";

export const RENT_ROLL_FOOTNOTE =
  "Awaiting payment verification means the tenant says they sent it. The Landlord Gopher Team confirms it before it counts as paid. Overdue is shown in words and a warning badge.";

export const PAYMENT_HISTORY_FOOTNOTE =
  "Read-only. Payments are recorded and verified by the Landlord Gopher Team. Bank and card details are never shown in full.";

export function rentHistoryHref(tenantId: number): string {
  return `/rent/history/${tenantId}`;
}

export function rentRollHref(opts?: { propertyId?: number; period?: string }): string {
  const params = new URLSearchParams();
  if (opts?.propertyId != null) params.set("property", String(opts.propertyId));
  if (opts?.period) params.set("period", opts.period);
  const q = params.toString();
  return q ? `/rent?${q}` : "/rent";
}

export function buildLandlordPropertyRentModel(input: {
  property: Property;
  units: Unit[];
  charges: RentCharge[];
  paymentsByCharge: Map<number, Payment[]>;
  /** null = awaiting list failed to load (KPI shows unknown, not $0). */
  awaiting: PaymentAwaitingVerification[] | null;
  period: string;
  currency?: string;
  now?: Date;
  /** True when the awaiting API returned a full page (queue may be truncated). */
  awaitingTruncated?: boolean;
}): LandlordPropertyRentModel {
  const now = input.now ?? new Date();
  const currency = input.currency ?? "USD";
  const charges = input.charges.filter((c) => c.property_id === input.property.id && c.period === input.period);
  const awaiting =
    input.awaiting == null
      ? null
      : input.awaiting.filter(
          (row) => row.charge?.property_id === input.property.id && row.charge?.period === input.period,
        );
  const occupied = input.units.filter((u) => u.status === "occupied").length;
  const summary = summarizeCharges(charges, awaiting ?? [], currency, now);
  const rows = buildRowsForUnits({
    units: input.units,
    charges,
    paymentsByCharge: input.paymentsByCharge,
    awaiting: awaiting ?? [],
    currency,
    now,
    includePropertyLabel: false,
  });
  const awaitingKpi = awaitingKpiFields({
    known: input.awaiting != null,
    total: summary.awaitingTotal,
    caption: summary.awaitingCaption,
    truncated: Boolean(input.awaitingTruncated),
    currency,
  });

  return {
    title: `Rent Summary · ${input.property.name}`,
    periodLabel: formatPeriod(input.period),
    kpis: [
      {
        label: "Expected Rent",
        value: formatMoney(summary.expected, currency),
        caption: occupied === 1 ? "1 occupied unit" : `${occupied} occupied units`,
      },
      {
        label: "Rent Collected",
        value: formatMoney(summary.collected, currency),
        caption:
          summary.expected > 0
            ? `${Math.round((summary.collected / summary.expected) * 100)}% of expected`
            : "No charges this month",
      },
      {
        label: "Outstanding Rent",
        value: formatMoney(summary.outstanding, currency),
        caption: summary.outstandingCaption ?? "None outstanding",
      },
      {
        label: "Awaiting Payment Verification",
        value: awaitingKpi.value,
        caption: awaitingKpi.caption,
      },
    ],
    rows,
    footnote: RENT_READONLY_FOOTNOTE,
  };
}

export function buildLandlordRentRollModel(input: {
  properties: Property[];
  units: Unit[];
  charges: RentCharge[];
  paymentsByCharge: Map<number, Payment[]>;
  /** null = awaiting list failed to load (KPI shows unknown, not $0). */
  awaiting: PaymentAwaitingVerification[] | null;
  period: string;
  propertyFilterId?: number | null;
  statusFilter?: LandlordRentRollFilter;
  currency?: string;
  now?: Date;
  awaitingTruncated?: boolean;
}): LandlordRentRollModel {
  const now = input.now ?? new Date();
  const currency = input.currency ?? "USD";
  const propertyId = input.propertyFilterId ?? null;
  const units = propertyId == null ? input.units : input.units.filter((u) => u.property_id === propertyId);
  const charges = input.charges.filter(
    (c) => c.period === input.period && (propertyId == null || c.property_id === propertyId),
  );
  const awaiting =
    input.awaiting == null
      ? null
      : input.awaiting.filter(
          (row) =>
            row.charge?.period === input.period &&
            (propertyId == null || row.charge?.property_id === propertyId),
        );
  const propertyById = new Map(input.properties.map((p) => [p.id, p]));
  const occupied = units.filter((u) => u.status === "occupied").length;
  const vacant = units.length - occupied;
  const summary = summarizeCharges(charges, awaiting ?? [], currency, now);
  let rows = buildRowsForUnits({
    units,
    charges,
    paymentsByCharge: input.paymentsByCharge,
    awaiting: awaiting ?? [],
    currency,
    now,
    includePropertyLabel: true,
    propertyById,
  });

  const lateCount = rows.filter((r) => !r.vacant && r.status.label.startsWith("Overdue")).length;
  const awaitingCount = awaiting?.length ?? 0;
  const awaitingChargeIds = new Set((awaiting ?? []).map((a) => a.charge_id));

  const filter = input.statusFilter ?? "all";
  if (filter === "late") {
    rows = rows.filter((r) => !r.vacant && r.status.label.startsWith("Overdue"));
  } else if (filter === "awaiting") {
    rows = rows.filter((r) => r.chargeId != null && awaitingChargeIds.has(r.chargeId));
  }

  const occupiedCaption =
    vacant > 0
      ? `${occupied} occupied unit${occupied === 1 ? "" : "s"} · ${vacant} vacant`
      : `${occupied} occupied unit${occupied === 1 ? "" : "s"}`;
  const awaitingKpi = awaitingKpiFields({
    known: input.awaiting != null,
    total: summary.awaitingTotal,
    caption: summary.awaitingCaption,
    truncated: Boolean(input.awaitingTruncated),
    currency,
  });

  return {
    eyebrow: "Your rent summary",
    title: "Rent Summary",
    description: "Who has paid, how they paid and what is still outstanding. Read-only.",
    periodLabel: formatPeriod(input.period),
    tableTitle: `${formatPeriod(input.period)} · ${plural(units.length, "unit")}`,
    tableHint: "Select a row to open Tenant Payment History.",
    kpis: [
      {
        label: "Expected Rent",
        value: formatMoney(summary.expected, currency),
        caption: occupiedCaption,
      },
      {
        label: "Rent Collected",
        value: formatMoney(summary.collected, currency),
        caption:
          summary.expected > 0
            ? `${Math.round((summary.collected / summary.expected) * 100)}% of expected · Paid ${summary.paidCount}`
            : "No charges this month",
      },
      {
        label: "Outstanding Rent",
        value: formatMoney(summary.outstanding, currency),
        caption: summary.outstandingCaption ?? "None outstanding",
      },
      {
        label: "Awaiting Payment Verification",
        value: awaitingKpi.value,
        caption: awaitingKpi.caption,
      },
    ],
    rows,
    lateCount,
    awaitingCount,
    footnote: RENT_ROLL_FOOTNOTE,
  };
}

export function filterRentRollRows(
  rows: LandlordRentRow[],
  filter: LandlordRentRollFilter,
  awaitingChargeIds: Set<number>,
): LandlordRentRow[] {
  if (filter === "late") return rows.filter((r) => !r.vacant && r.status.label.startsWith("Overdue"));
  if (filter === "awaiting") return rows.filter((r) => r.chargeId != null && awaitingChargeIds.has(r.chargeId));
  return rows;
}

export function buildLandlordPaymentHistoryModel(input: {
  tenantName: string;
  unitLabel: string | null;
  propertyName: string | null;
  lease: Lease | null;
  charges: RentCharge[];
  paymentsByCharge: Map<number, Payment[]>;
  /** null = awaiting list failed to load. */
  awaiting: PaymentAwaitingVerification[] | null;
  currency?: string;
  now?: Date;
  awaitingTruncated?: boolean;
}): LandlordPaymentHistoryModel {
  const now = input.now ?? new Date();
  const currency = input.currency ?? "USD";
  const period = toIsoDate(now).slice(0, 7);
  const monthCharges = input.charges.filter((c) => c.period === period && c.status !== "waived");
  // Sums in integer cents (D8); dollars again only for display.
  const outstanding = centsToDollars(sumCents(monthCharges.map(balanceCents)));
  const paidThisMonth = centsToDollars(sumCents(monthCharges.map((c) => cents(c.amount_paid))));
  const awaiting =
    input.awaiting == null
      ? null
      : input.awaiting.filter((row) => row.charge?.period === period || monthCharges.some((c) => c.id === row.charge_id));
  const awaitingTotal = sumDollars((awaiting ?? []).map((a) => a.amount));
  const nextDue = nextRentDue(input.charges, input.lease, now);

  const paidUp = outstanding <= 0 && monthCharges.length > 0;
  const balanceBadge: RentStatusChip | null = paidUp
    ? { label: "Paid", tone: "success" }
    : outstanding > 0
      ? { label: "Balance due", tone: "warning" }
      : null;

  const awaitingByCharge = new Map<number, PaymentAwaitingVerification>();
  for (const row of awaiting ?? []) {
    if (!awaitingByCharge.has(row.charge_id)) awaitingByCharge.set(row.charge_id, row);
  }

  const rows: PaymentHistoryRow[] = [];
  const sorted = input.charges
    .slice()
    .sort((a, b) => (b.period || "").localeCompare(a.period || "") || (b.due_date || "").localeCompare(a.due_date || ""));

  for (const charge of sorted) {
    const payments = (input.paymentsByCharge.get(charge.id) ?? [])
      .slice()
      .sort((a, b) => (b.paid_at || "").localeCompare(a.paid_at || ""));
    const pending = awaitingByCharge.get(charge.id) ?? null;
    const remaining = centsToDollars(balanceCents(charge));
    const paidAmount = charge.amount_paid;
    const amountLine =
      payments.length === 0 && !pending
        ? formatMoneyExact(charge.amount, currency)
        : remaining > 0
          ? `${formatMoneyExact(paidAmount, currency)} paid · ${formatMoneyExact(remaining, currency)} left`
          : formatMoneyExact(paidAmount > 0 ? paidAmount : charge.amount, currency);
    const last = latestPayment(payments);
    rows.push({
      id: `charge-${charge.id}`,
      periodLabel: `${formatPeriod(charge.period)}\nRent charge`,
      dueLine: shortDay(charge.due_date),
      amountLine,
      paidOnLine: last ? weekdayShort(last.paid_at) : "—",
      howPaid: howPaidLine(payments, pending),
      status: chargeStatusChip(charge, now),
    });
  }

  const leaseBits = [
    input.unitLabel ? `Unit ${input.unitLabel}` : null,
    input.propertyName,
    input.lease ? `${formatMoney(input.lease.monthly_rent, currency)}/mo` : null,
    input.lease ? `Lease ${shortDay(input.lease.start_date)} – ${shortDay(input.lease.end_date, true)}` : null,
  ].filter(Boolean);
  const awaitingKpi = awaitingKpiFields({
    known: input.awaiting != null,
    total: awaitingTotal,
    caption: null,
    truncated: Boolean(input.awaitingTruncated),
    currency,
    exact: true,
  });

  return {
    eyebrow: "Tenant Payment History · read-only",
    tenantName: input.tenantName,
    leaseLine: leaseBits.join(" · "),
    kpis: [
      {
        label: "Outstanding Rent",
        value: formatMoneyExact(outstanding, currency),
        caption: "",
      },
      {
        label: "Paid this month",
        value: formatMoneyExact(paidThisMonth, currency),
        caption: `As of ${weekdayLong(toIsoDate(now))} · ${currency}`,
      },
      {
        label: "Awaiting Payment Verification",
        value: awaitingKpi.value,
        caption: awaitingKpi.caption,
      },
      {
        label: "Next rent due",
        value: nextDue ? shortDay(nextDue, true) : "—",
        caption: "",
      },
    ],
    balanceBadge,
    balanceCaption: paidUp ? `${formatPeriod(period).split(" ")[0]} paid in full` : null,
    rows,
    footnote: PAYMENT_HISTORY_FOOTNOTE,
  };
}

/** UI branch order for the payment history page (error before missing). */
export function paymentHistoryScreenState(input: {
  loading: boolean;
  error: string | null;
  missing: boolean;
  hasModel: boolean;
}): "loading" | "error" | "missing" | "ready" {
  if (input.loading) return "loading";
  if (input.error) return "error";
  if (input.missing || !input.hasModel) return "missing";
  return "ready";
}

function buildRowsForUnits(input: {
  units: Unit[];
  charges: RentCharge[];
  paymentsByCharge: Map<number, Payment[]>;
  awaiting: PaymentAwaitingVerification[];
  currency: string;
  now: Date;
  includePropertyLabel: boolean;
  propertyById?: Map<number, Property>;
}): LandlordRentRow[] {
  const awaitingByCharge = new Map<number, PaymentAwaitingVerification[]>();
  for (const row of input.awaiting) {
    const list = awaitingByCharge.get(row.charge_id) ?? [];
    list.push(row);
    awaitingByCharge.set(row.charge_id, list);
  }

  const units = input.units.slice().sort((a, b) => {
    const pa = (input.propertyById?.get(a.property_id)?.name || "").localeCompare(
      input.propertyById?.get(b.property_id)?.name || "",
    );
    if (pa !== 0) return pa;
    return a.name.localeCompare(b.name) || a.id - b.id;
  });
  const unitById = new Map(units.map((u) => [u.id, u]));

  const chargeRows: LandlordRentRow[] = input.charges
    .filter((charge) => charge.status !== "waived")
    .slice()
    .sort((a, b) => {
      const ua = unitById.get(a.unit_id ?? -1);
      const ub = unitById.get(b.unit_id ?? -1);
      const pa = (input.propertyById?.get(ua?.property_id ?? a.property_id ?? -1)?.name || a.property_name || "").localeCompare(
        input.propertyById?.get(ub?.property_id ?? b.property_id ?? -1)?.name || b.property_name || "",
      );
      if (pa !== 0) return pa;
      const na = (ua?.name || a.unit_name || "").localeCompare(ub?.name || b.unit_name || "");
      if (na !== 0) return na;
      return a.id - b.id;
    })
    .map((charge) => {
      const unit = charge.unit_id != null ? unitById.get(charge.unit_id) : undefined;
      const property = unit ? input.propertyById?.get(unit.property_id) : undefined;
      const propertyLabel = property?.name ?? charge.property_name ?? null;
      const addressLine = property
        ? [property.address, property.city].filter(Boolean).join(", ") || null
        : null;
      const unitName = unit?.name ?? charge.unit_name ?? "—";
      const unitLabel = input.includePropertyLabel && propertyLabel
        ? `${propertyLabel} · ${unitName}`
        : `Unit ${unitName}`;
      const payments = input.paymentsByCharge.get(charge.id) ?? [];
      const pending = awaitingByCharge.get(charge.id) ?? [];
      const who =
        personName(charge.tenant_first_name, charge.tenant_last_name) ||
        unit?.active_tenant_name?.trim() ||
        "—";
      const status = chargeStatusChip(charge, input.now);
      const remaining = centsToDollars(balanceCents(charge));
      let statusDetail: string | null = null;
      if (status.label.startsWith("Overdue") && remaining > 0) {
        statusDetail = `${formatMoney(remaining, input.currency)} outstanding`;
      } else if (charge.status === "paid" || remaining <= 0) {
        const last = latestPayment(payments);
        statusDetail = last ? weekdayShort(last.paid_at) : null;
      }

      let paidLine = formatMoney(charge.amount_paid, input.currency);
      if (pending.length > 0) {
        const pendingSum = sumDollars(pending.map((p) => p.amount));
        paidLine = `${paidLine} (+ ${formatMoney(pendingSum, input.currency)} awaiting payment verification)`;
      }

      return {
        id: `charge-${charge.id}`,
        chargeId: charge.id,
        tenantId: charge.tenant_id ?? null,
        unitLabel,
        propertyLabel,
        addressLine,
        tenantName: who,
        rentLine: formatMoney(charge.amount, input.currency),
        paidLine,
        howPaid: howPaidLine(payments, pending[0] ?? null),
        status,
        statusDetail,
        vacant: false,
      };
    });

  const chargedUnitIds = new Set(
    input.charges.filter((c) => c.unit_id != null && c.status !== "waived").map((c) => c.unit_id as number),
  );

  const emptyUnitRows: LandlordRentRow[] = units
    .filter((unit) => !chargedUnitIds.has(unit.id))
    .map((unit) => {
      const property = input.propertyById?.get(unit.property_id);
      const propertyLabel = property?.name ?? null;
      const addressLine = property
        ? [property.address, property.city].filter(Boolean).join(", ") || null
        : null;
      const unitLabel = input.includePropertyLabel && propertyLabel
        ? `${propertyLabel} · ${unit.name}`
        : `Unit ${unit.name}`;
      const vacant = unit.status !== "occupied";
      return {
        id: `unit-${unit.id}`,
        chargeId: null,
        tenantId: null,
        unitLabel,
        propertyLabel,
        addressLine,
        tenantName: vacant ? "Vacant" : unit.active_tenant_name?.trim() || "—",
        rentLine: "—",
        paidLine: "—",
        howPaid: "—",
        status: vacant
          ? { label: "Vacant", tone: "neutral" }
          : { label: "No charge", tone: "neutral" },
        statusDetail: vacant ? readinessCaption(unit) : "No rent recorded this month",
        vacant,
      };
    });

  return [...chargeRows, ...emptyUnitRows];
}

function summarizeCharges(
  charges: RentCharge[],
  awaiting: PaymentAwaitingVerification[],
  currency: string,
  now: Date,
) {
  const active = charges.filter((c) => c.status !== "waived");
  let expected = 0;
  let collected = 0;
  let outstanding = 0;
  let paidCount = 0;
  let lateUnit: string | null = null;
  let lateDays = 0;
  const today = toIsoDate(now);

  // Accumulate integer cents (D8); converted back to dollars in the return.
  for (const charge of active) {
    expected = sumCents([expected, cents(charge.amount)]);
    collected = sumCents([collected, cents(charge.amount_paid)]);
    const balance = balanceCents(charge);
    outstanding = sumCents([outstanding, balance]);
    if (balance <= 0 || charge.status === "paid") paidCount += 1;
    if (isLate(charge, today) && balance > 0) {
      const days = Math.max(1, daysBetween(charge.due_date, today));
      if (days >= lateDays) {
        lateDays = days;
        lateUnit = charge.unit_name ? `Unit ${charge.unit_name}` : "A unit";
      }
    }
  }

  const awaitingTotal = sumDollars(awaiting.map((a) => a.amount));
  let awaitingCaption: string | null = null;
  if (awaiting[0]) {
    const who = personName(awaiting[0].charge?.tenant_first_name, awaiting[0].charge?.tenant_last_name);
    awaitingCaption = [methodLabel(awaiting[0].method), who].filter(Boolean).join(" · ");
  }

  return {
    expected: centsToDollars(expected),
    collected: centsToDollars(collected),
    outstanding: centsToDollars(outstanding),
    paidCount,
    awaitingTotal,
    outstandingCaption:
      outstanding > 0 && lateUnit
        ? `${lateUnit} · ${plural(lateDays, "day")} overdue`
        : outstanding > 0
          ? `${formatCents(outstanding, currency)} still due`
          : null,
    awaitingCaption,
  };
}

function chargeStatusChip(charge: RentCharge, now: Date): RentStatusChip {
  const today = toIsoDate(now);
  if (charge.status === "waived") return { label: "Waived", tone: "neutral" };
  if (charge.status === "paid" || charge.amount_paid >= charge.amount) {
    return { label: "Paid", tone: "success" };
  }
  if (isLate(charge, today)) {
    const days = Math.max(1, daysBetween(charge.due_date, today));
    return { label: `Overdue · ${plural(days, "day")}`, tone: "warning" };
  }
  if (charge.status === "partial" || charge.amount_paid > 0) {
    return { label: "Partially Paid", tone: "warning" };
  }
  return { label: "Unpaid", tone: "info" };
}

function isLate(charge: RentCharge, today: string): boolean {
  if (charge.status === "paid" || charge.status === "waived") return false;
  if (charge.status === "overdue") return true;
  return Boolean(charge.due_date) && charge.due_date < today && charge.amount_paid < charge.amount;
}

function howPaidLine(payments: Payment[], awaiting: PaymentAwaitingVerification | null): string {
  const parts: string[] = [];
  if (payments.length > 0) {
    const last = latestPayment(payments)!;
    const ref = maskReference(last.reference);
    const bits = [methodPhrase(last.method), ref ? `Ref ${ref}` : null, weekdayShort(last.paid_at)].filter(Boolean);
    parts.push(payments.length === 1 ? bits.join(" · ") : `${bits.join(" · ")} (+${payments.length - 1} more)`);
  }
  if (awaiting) {
    parts.push(
      `${methodLabel(awaiting.method)} · sent ${weekdayShort(awaiting.reported_at)} · awaiting payment verification`,
    );
  }
  return parts.length ? parts.join(" · ") : "—";
}

function awaitingKpiFields(input: {
  known: boolean;
  total: number;
  caption: string | null;
  truncated: boolean;
  currency: string;
  exact?: boolean;
}): { value: string; caption: string } {
  if (!input.known) {
    return { value: "—", caption: "Couldn't load" };
  }
  const value = input.exact
    ? formatMoneyExact(input.total, input.currency)
    : formatMoney(input.total, input.currency);
  if (input.truncated) {
    return {
      value,
      caption: input.caption
        ? `${input.caption} · queue truncated at ${PAYMENTS_AWAITING_VERIFICATION_LIMIT}`
        : `Queue truncated at ${PAYMENTS_AWAITING_VERIFICATION_LIMIT}`,
    };
  }
  return { value, caption: input.caption ?? "None awaiting" };
}

function latestPayment(payments: Payment[]): Payment | null {
  if (payments.length === 0) return null;
  return payments.slice().sort((a, b) => (b.paid_at || "").localeCompare(a.paid_at || ""))[0] ?? null;
}

function methodLabel(method: string | null | undefined): string {
  switch ((method || "").toLowerCase()) {
    case "zelle":
      return "Zelle";
    case "ach":
      return "ACH";
    case "cash":
      return "Cash";
    case "check":
      return "Check";
    case "credit":
    case "card":
      return "Card";
    default:
      return method?.trim() || "Other";
  }
}

function methodPhrase(method: string | null | undefined): string {
  switch ((method || "").toLowerCase()) {
    case "ach":
      return "ACH bank transfer";
    case "zelle":
      return "Zelle";
    case "credit":
    case "card":
      return "Card";
    case "check":
      return "Check";
    case "cash":
      return "Cash";
    default:
      return methodLabel(method);
  }
}

function maskReference(ref: string | null | undefined): string | null {
  const trimmed = ref?.trim();
  if (!trimmed) return null;
  if (trimmed.length <= 4) return `••${trimmed}`;
  return `••${trimmed.slice(-4)}`;
}

function personName(first?: string | null, last?: string | null): string {
  return [first, last].filter(Boolean).join(" ").trim();
}

function plural(n: number, noun: string): string {
  return n === 1 ? `1 ${noun}` : `${n} ${noun}s`;
}

function readinessCaption(unit: Unit): string {
  if (unit.readiness_status === "ready") return "Ready for Move-In · not marketed";
  if (unit.readiness_status === "turnover_in_progress") return "Turnover in progress";
  if (unit.readiness_status === "turnover_needed") return "Turnover needed";
  return "Vacant";
}

function shortDay(iso: string | null | undefined, withYear = false): string {
  if (!iso) return "—";
  const d = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  const base = `${d.getDate()} ${SHORT_MONTHS[d.getMonth()]}`;
  return withYear ? `${base} ${d.getFullYear()}` : base;
}

function weekdayShort(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso.length <= 10 ? `${iso}T00:00:00` : iso);
  if (Number.isNaN(d.getTime())) return iso;
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${SHORT_MONTHS[d.getMonth()]}`;
}

function weekdayLong(iso: string): string {
  const d = new Date(`${iso}T00:00:00`);
  if (Number.isNaN(d.getTime())) return iso;
  return `${WEEKDAYS[d.getDay()]} ${d.getDate()} ${SHORT_MONTHS[d.getMonth()]} ${d.getFullYear()}`;
}

/**
 * Payment history is a ledger: its amounts always show two decimals so the
 * column lines up ("$1,200.00"). The one sanctioned exception to formatMoney's
 * whole-dollar rule (see utils.ts); amounts are still rounded to the cent first.
 */
function formatMoneyExact(n: number, currency: string): string {
  const c = toCents(n);
  return c === null ? "—" : formatCents(c, currency, { alwaysShowCents: true });
}

/** A stored dollar amount as integer cents; a missing or unreadable amount counts as 0. */
function cents(n: number | string | null | undefined): number {
  return toCents(n) ?? 0;
}

/** What is still owed on a charge, in cents (never negative). */
function balanceCents(charge: Pick<RentCharge, "amount" | "amount_paid">): number {
  return Math.max(0, cents(charge.amount) - cents(charge.amount_paid));
}

/** Sum dollar amounts exactly (via integer cents) and return dollars. */
function sumDollars(amounts: readonly (number | string | null | undefined)[]): number {
  return centsToDollars(sumCents(amounts.map(cents)));
}

function nextRentDue(charges: RentCharge[], lease: Lease | null, now: Date): string | null {
  const today = toIsoDate(now);
  const future = charges
    .filter((c) => c.status !== "waived" && c.due_date >= today && c.amount_paid < c.amount)
    .sort((a, b) => a.due_date.localeCompare(b.due_date));
  if (future[0]) return future[0].due_date;
  if (!lease || lease.status !== "active") return null;
  const [y, m] = today.split("-").map(Number);
  const nextMonth = m === 12 ? 1 : m + 1;
  const nextYear = m === 12 ? y + 1 : y;
  const day = Math.min(lease.rent_due_day || 1, 28);
  return `${nextYear}-${String(nextMonth).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
