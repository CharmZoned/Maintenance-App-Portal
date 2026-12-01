import type { PaymentAwaitingVerification } from "@/lib/data";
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
  dueLine: string;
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
  "Rent is read-only here. Landlord Gopher verifies Zelle, check and cash payments.";

export const RENT_ROLL_FOOTNOTE =
  "Awaiting verification means the tenant says they sent it. Landlord Gopher confirms it before it counts as paid. Late is shown in words and a warning badge.";

export const PAYMENT_HISTORY_FOOTNOTE =
  "Read-only. Payments are recorded and verified by Landlord Gopher. Bank and card details are never shown in full.";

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
  awaiting: PaymentAwaitingVerification[];
  period: string;
  currency?: string;
  now?: Date;
}): LandlordPropertyRentModel {
  const now = input.now ?? new Date();
  const currency = input.currency ?? "USD";
  const awaiting = input.awaiting.filter((row) => row.charge?.property_id === input.property.id);
  const charges = input.charges.filter((c) => c.property_id === input.property.id && c.period === input.period);
  const occupied = input.units.filter((u) => u.status === "occupied").length;
  const primaryCharges = primaryChargesByUnit(charges);
  const primaryIds = new Set(primaryCharges.map((c) => c.id));
  const awaitingPrimary = awaiting.filter((row) => primaryIds.has(row.charge_id));
  const summary = summarizeCharges(primaryCharges, awaitingPrimary, currency, now);
  const rows = buildRowsForUnits({
    units: input.units,
    charges: primaryCharges,
    paymentsByCharge: input.paymentsByCharge,
    awaiting: awaitingPrimary,
    currency,
    now,
    includePropertyLabel: false,
  });

  return {
    title: `Rent · ${input.property.name}`,
    periodLabel: formatPeriod(input.period),
    kpis: [
      {
        label: "Expected",
        value: formatMoney(summary.expected, currency),
        caption: occupied === 1 ? "1 occupied unit" : `${occupied} occupied units`,
      },
      {
        label: "Collected",
        value: formatMoney(summary.collected, currency),
        caption:
          summary.expected > 0
            ? `${Math.round((summary.collected / summary.expected) * 100)}% of expected`
            : "No charges this month",
      },
      {
        label: "Outstanding",
        value: formatMoney(summary.outstanding, currency),
        caption: summary.outstandingCaption ?? "None outstanding",
      },
      {
        label: "Awaiting verification",
        value: formatMoney(summary.awaitingTotal, currency),
        caption: summary.awaitingCaption ?? "None awaiting",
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
  awaiting: PaymentAwaitingVerification[];
  period: string;
  propertyFilterId?: number | null;
  statusFilter?: LandlordRentRollFilter;
  currency?: string;
  now?: Date;
}): LandlordRentRollModel {
  const now = input.now ?? new Date();
  const currency = input.currency ?? "USD";
  const propertyId = input.propertyFilterId ?? null;
  const units = propertyId == null ? input.units : input.units.filter((u) => u.property_id === propertyId);
  const charges = input.charges.filter(
    (c) => c.period === input.period && (propertyId == null || c.property_id === propertyId),
  );
  const awaiting = input.awaiting.filter(
    (row) => propertyId == null || row.charge?.property_id === propertyId,
  );
  const propertyById = new Map(input.properties.map((p) => [p.id, p]));
  const occupied = units.filter((u) => u.status === "occupied").length;
  const vacant = units.length - occupied;
  // One charge per unit so KPIs match the table after lease turnover.
  const primaryCharges = primaryChargesByUnit(charges);
  const primaryIds = new Set(primaryCharges.map((c) => c.id));
  const awaitingPrimary = awaiting.filter((row) => primaryIds.has(row.charge_id));
  const summary = summarizeCharges(primaryCharges, awaitingPrimary, currency, now);
  let rows = buildRowsForUnits({
    units,
    charges: primaryCharges,
    paymentsByCharge: input.paymentsByCharge,
    awaiting: awaitingPrimary,
    currency,
    now,
    includePropertyLabel: true,
    propertyById,
  });

  const lateCount = rows.filter((r) => !r.vacant && r.status.label.startsWith("Late")).length;
  const awaitingCount = awaitingPrimary.length;

  const filter = input.statusFilter ?? "all";
  if (filter === "late") {
    rows = rows.filter((r) => !r.vacant && r.status.label.startsWith("Late"));
  } else if (filter === "awaiting") {
    rows = rows.filter((r) => r.chargeId != null && primaryIds.has(r.chargeId) && awaitingPrimary.some((a) => a.charge_id === r.chargeId));
  }

  const occupiedCaption =
    vacant > 0
      ? `${occupied} occupied unit${occupied === 1 ? "" : "s"} · ${vacant} vacant`
      : `${occupied} occupied unit${occupied === 1 ? "" : "s"}`;

  return {
    eyebrow: "Your rent roll",
    title: "Rent",
    description: "Who has paid, how they paid and what is still outstanding. Read-only.",
    periodLabel: formatPeriod(input.period),
    tableTitle: `${formatPeriod(input.period)} · ${plural(units.length, "unit")}`,
    tableHint: "Select a row to see that tenant's payment history.",
    kpis: [
      {
        label: "Expected",
        value: formatMoney(summary.expected, currency),
        caption: occupiedCaption,
      },
      {
        label: "Collected",
        value: formatMoney(summary.collected, currency),
        caption:
          summary.expected > 0
            ? `${Math.round((summary.collected / summary.expected) * 100)}% of expected · Paid ${summary.paidCount}`
            : "No charges this month",
      },
      {
        label: "Outstanding",
        value: formatMoney(summary.outstanding, currency),
        caption: summary.outstandingCaption ?? "None outstanding",
      },
      {
        label: "Awaiting verification",
        value: formatMoney(summary.awaitingTotal, currency),
        caption: summary.awaitingCaption ?? "None awaiting",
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
  if (filter === "late") return rows.filter((r) => !r.vacant && r.status.label.startsWith("Late"));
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
  awaiting: PaymentAwaitingVerification[];
  currency?: string;
  now?: Date;
}): LandlordPaymentHistoryModel {
  const now = input.now ?? new Date();
  const currency = input.currency ?? "USD";
  const period = toIsoDate(now).slice(0, 7);
  const monthCharges = input.charges.filter((c) => c.period === period && c.status !== "waived");
  const outstanding = monthCharges.reduce((sum, c) => sum + Math.max(0, c.amount - c.amount_paid), 0);
  const paidThisMonth = monthCharges.reduce((sum, c) => sum + c.amount_paid, 0);
  const awaitingTotal = input.awaiting.reduce((sum, a) => sum + a.amount, 0);
  const nextDue = nextRentDue(input.charges, input.lease, now);

  const paidUp = outstanding <= 0 && monthCharges.length > 0;
  const balanceBadge: RentStatusChip | null = paidUp
    ? { label: "Paid up", tone: "success" }
    : outstanding > 0
      ? { label: "Balance due", tone: "warning" }
      : null;

  const rows: PaymentHistoryRow[] = [];
  const sorted = input.charges
    .slice()
    .sort((a, b) => (b.period || "").localeCompare(a.period || "") || (b.due_date || "").localeCompare(a.due_date || ""));

  for (const charge of sorted) {
    const payments = (input.paymentsByCharge.get(charge.id) ?? [])
      .slice()
      .sort((a, b) => (b.paid_at || "").localeCompare(a.paid_at || ""));
    if (payments.length === 0) {
      rows.push({
        id: `charge-${charge.id}`,
        periodLabel: `${formatPeriod(charge.period)}\nRent charge`,
        dueLine: shortDay(charge.due_date),
        amountLine: formatMoneyExact(charge.amount, currency),
        paidOnLine: "—",
        howPaid: "—",
        status: chargeStatusChip(charge, now),
      });
      continue;
    }
    for (const payment of payments) {
      rows.push({
        id: `payment-${payment.id}`,
        periodLabel: `${formatPeriod(charge.period)}\nRent payment`,
        dueLine: shortDay(charge.due_date),
        amountLine: formatMoneyExact(payment.amount, currency),
        paidOnLine: weekdayShort(payment.paid_at),
        howPaid: howPaidLine([payment], null),
        status: { label: "Paid", tone: "success" },
      });
    }
  }

  const leaseBits = [
    input.unitLabel ? `Unit ${input.unitLabel}` : null,
    input.propertyName,
    input.lease ? `${formatMoney(input.lease.monthly_rent, currency)}/mo` : null,
    input.lease ? `Lease ${shortDay(input.lease.start_date)} – ${shortDay(input.lease.end_date, true)}` : null,
  ].filter(Boolean);

  return {
    eyebrow: "Payment history · read-only",
    tenantName: input.tenantName,
    leaseLine: leaseBits.join(" · "),
    kpis: [
      {
        label: "Balance",
        value: formatMoneyExact(outstanding, currency),
        caption: "",
      },
      {
        label: "Paid this month",
        value: formatMoneyExact(paidThisMonth, currency),
        caption: `As of ${weekdayLong(toIsoDate(now))} · ${currency}`,
      },
      {
        label: "Awaiting verification",
        value: formatMoneyExact(awaitingTotal, currency),
        caption: "",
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

/** Prefer one non-waived charge per unit so KPIs and rows stay aligned. */
function primaryChargesByUnit(charges: RentCharge[]): RentCharge[] {
  const byUnit = new Map<number, RentCharge>();
  const withoutUnit: RentCharge[] = [];
  for (const charge of charges) {
    if (charge.status === "waived") continue;
    if (charge.unit_id == null) {
      withoutUnit.push(charge);
      continue;
    }
    if (!byUnit.has(charge.unit_id)) byUnit.set(charge.unit_id, charge);
  }
  return [...byUnit.values(), ...withoutUnit];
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
  const byUnit = new Map<number, RentCharge>();
  for (const charge of input.charges) {
    if (charge.unit_id == null || charge.status === "waived") continue;
    if (!byUnit.has(charge.unit_id)) byUnit.set(charge.unit_id, charge);
  }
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

  return units.map((unit) => {
    const charge = byUnit.get(unit.id) ?? null;
    const property = input.propertyById?.get(unit.property_id);
    const propertyLabel = property?.name ?? charge?.property_name ?? null;
    const addressLine = property
      ? [property.address, property.city].filter(Boolean).join(", ") || null
      : null;
    const unitLabel = input.includePropertyLabel && propertyLabel
      ? `${propertyLabel} · ${unit.name}`
      : `Unit ${unit.name}`;

    if (!charge) {
      const vacant = unit.status !== "occupied";
      return {
        id: `unit-${unit.id}`,
        chargeId: null,
        tenantId: null,
        unitLabel,
        propertyLabel,
        addressLine,
        tenantName: vacant ? "Vacant" : unit.active_tenant_name?.trim() || "—",
        dueLine: "—",
        paidLine: "—",
        howPaid: "—",
        status: vacant
          ? { label: "Vacant", tone: "neutral" }
          : { label: "No charge", tone: "neutral" },
        statusDetail: vacant
          ? readinessCaption(unit)
          : "No rent recorded this month",
        vacant,
      };
    }

    const payments = input.paymentsByCharge.get(charge.id) ?? [];
    const pending = awaitingByCharge.get(charge.id) ?? [];
    const who =
      personName(charge.tenant_first_name, charge.tenant_last_name) ||
      unit.active_tenant_name?.trim() ||
      "—";
    const status = chargeStatusChip(charge, input.now);
    const remaining = Math.max(0, charge.amount - charge.amount_paid);
    let statusDetail: string | null = null;
    if (status.label.startsWith("Late") && remaining > 0) {
      statusDetail = `${formatMoney(remaining, input.currency)} outstanding`;
    } else if (charge.status === "paid" || remaining <= 0) {
      const last = latestPayment(payments);
      statusDetail = last ? weekdayShort(last.paid_at) : null;
    }

    let paidLine = formatMoney(charge.amount_paid, input.currency);
    if (pending.length > 0) {
      const pendingSum = pending.reduce((s, p) => s + p.amount, 0);
      paidLine = `${paidLine} (+ ${formatMoney(pendingSum, input.currency)} awaiting verification)`;
    }

    return {
      id: `charge-${charge.id}`,
      chargeId: charge.id,
      tenantId: charge.tenant_id ?? null,
      unitLabel,
      propertyLabel,
      addressLine,
      tenantName: who,
      dueLine: `${formatMoney(charge.amount, input.currency)} · ${shortDay(charge.due_date)}`,
      paidLine,
      howPaid: howPaidLine(payments, pending[0] ?? null),
      status,
      statusDetail,
      vacant: false,
    };
  });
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

  for (const charge of active) {
    expected += charge.amount;
    collected += charge.amount_paid;
    const balance = Math.max(0, charge.amount - charge.amount_paid);
    outstanding += balance;
    if (balance <= 0 || charge.status === "paid") paidCount += 1;
    if (isLate(charge, today) && balance > 0) {
      const days = Math.max(1, daysBetween(charge.due_date, today));
      if (days >= lateDays) {
        lateDays = days;
        lateUnit = charge.unit_name ? `Unit ${charge.unit_name}` : "A unit";
      }
    }
  }

  const awaitingTotal = awaiting.reduce((sum, a) => sum + a.amount, 0);
  let awaitingCaption: string | null = null;
  if (awaiting[0]) {
    const who = personName(awaiting[0].charge?.tenant_first_name, awaiting[0].charge?.tenant_last_name);
    awaitingCaption = [methodLabel(awaiting[0].method), who].filter(Boolean).join(" · ");
  }

  return {
    expected,
    collected,
    outstanding,
    paidCount,
    awaitingTotal,
    outstandingCaption:
      outstanding > 0 && lateUnit
        ? `${lateUnit} · ${plural(lateDays, "day")} late`
        : outstanding > 0
          ? `${formatMoney(outstanding, currency)} still due`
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
    return { label: `Late · ${plural(days, "day")}`, tone: "warning" };
  }
  if (charge.status === "partial" || charge.amount_paid > 0) {
    return { label: "Partial", tone: "warning" };
  }
  return { label: "Due", tone: "info" };
}

function isLate(charge: RentCharge, today: string): boolean {
  if (charge.status === "paid" || charge.status === "waived") return false;
  if (charge.status === "overdue") return true;
  return Boolean(charge.due_date) && charge.due_date < today && charge.amount_paid < charge.amount;
}

function howPaidLine(payments: Payment[], awaiting: PaymentAwaitingVerification | null): string {
  if (awaiting) {
    return `${methodLabel(awaiting.method)} · sent ${weekdayShort(awaiting.reported_at)} · awaiting verification`;
  }
  if (payments.length === 0) return "—";
  const last = latestPayment(payments)!;
  const ref = maskReference(last.reference);
  const bits = [methodPhrase(last.method), ref ? `Ref ${ref}` : null, weekdayShort(last.paid_at)].filter(Boolean);
  if (payments.length === 1) return bits.join(" · ");
  return `${bits.join(" · ")} (+${payments.length - 1} more)`;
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
  if (unit.readiness_status === "ready") return "Ready · not marketed";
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

function formatMoneyExact(n: number, currency: string): string {
  return new Intl.NumberFormat(undefined, { style: "currency", currency, minimumFractionDigits: 2 }).format(n);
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
