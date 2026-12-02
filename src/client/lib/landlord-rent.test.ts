import { describe, expect, it } from "vitest";
import type { PaymentAwaitingVerification } from "@/lib/data";
import type { Lease, Payment, Property, RentCharge, Unit } from "@/types";
import {
  buildLandlordPaymentHistoryModel,
  buildLandlordPropertyRentModel,
  buildLandlordRentRollModel,
  paymentHistoryScreenState,
  rentHistoryHref,
  rentRollHref,
} from "./landlord-rent";

const now = new Date("2026-11-16T12:00:00");

function property(patch: Partial<Property> = {}): Property {
  return {
    id: 1,
    name: "Maple Court",
    type: "multi_family",
    address: "12 Maple St",
    city: "Baltimore",
    state: "MD",
    zip: "21201",
    year_built: null,
    notes: null,
    color: "sky",
    landlord_id: 1,
    created_at: "2026-01-01T00:00:00Z",
    unit_count: 2,
    occupied_count: 2,
    ...patch,
  };
}

function unit(patch: Partial<Unit> = {}): Unit {
  return {
    id: 10,
    property_id: 1,
    name: "1A",
    bedrooms: 2,
    bathrooms: 1,
    sqft: null,
    market_rent: 1450,
    status: "occupied",
    readiness_status: "ready",
    notes: null,
    created_at: "2026-01-01T00:00:00Z",
    active_tenant_name: "Tina Renter",
    ...patch,
  };
}

function charge(patch: Partial<RentCharge> = {}): RentCharge {
  return {
    id: 1,
    lease_id: 7,
    period: "2026-11",
    due_date: "2026-11-01",
    amount: 1450,
    amount_paid: 1450,
    status: "paid",
    notes: null,
    created_at: "2026-11-01T00:00:00Z",
    unit_id: 10,
    unit_name: "1A",
    property_id: 1,
    property_name: "Maple Court",
    tenant_id: 5,
    tenant_first_name: "Tina",
    tenant_last_name: "Renter",
    ...patch,
  };
}

function payment(patch: Partial<Payment> = {}): Payment {
  return {
    id: 100,
    charge_id: 1,
    paid_at: "2026-11-01T15:00:00Z",
    amount: 1450,
    method: "ach",
    reference: "ACH-20481",
    notes: null,
    ...patch,
  };
}

describe("landlord rent view models", () => {
  it("builds property rent KPIs and paid/late rows from charges + payments", () => {
    const payments = new Map<number, Payment[]>([
      [1, [payment()]],
      [2, [payment({ id: 101, charge_id: 2, amount: 725, method: "zelle" as Payment["method"], reference: "Zelle Raj", paid_at: "2026-11-13T12:00:00Z" })]],
    ]);
    const awaiting: PaymentAwaitingVerification[] = [
      {
        id: 9,
        charge_id: 2,
        tenant_id: 6,
        amount: 725,
        method: "zelle",
        reported_at: "2026-11-13T18:00:00Z",
        charge: charge({
          id: 2,
          unit_id: 11,
          unit_name: "2B",
          amount_paid: 725,
          status: "overdue",
          tenant_id: 6,
          tenant_first_name: "Tom",
          tenant_last_name: "Lodger",
        }),
      },
    ];
    const model = buildLandlordPropertyRentModel({
      now,
      property: property(),
      units: [unit(), unit({ id: 11, name: "2B", active_tenant_name: "Tom Lodger" })],
      charges: [
        charge(),
        charge({
          id: 2,
          unit_id: 11,
          unit_name: "2B",
          amount_paid: 725,
          status: "overdue",
          tenant_id: 6,
          tenant_first_name: "Tom",
          tenant_last_name: "Lodger",
        }),
      ],
      paymentsByCharge: payments,
      awaiting,
      period: "2026-11",
    });

    expect(model.title).toBe("Rent · Maple Court");
    expect(model.kpis.map((k) => k.label)).toEqual([
      "Expected",
      "Collected",
      "Outstanding",
      "Awaiting verification",
    ]);
    expect(model.kpis[0]?.value).toContain("2,900");
    expect(model.kpis[3]?.value).toContain("725");
    expect(model.rows).toHaveLength(2);
    expect(model.rows[0]?.status.label).toBe("Paid");
    expect(model.rows[0]?.howPaid).toContain("ACH");
    expect(model.rows[1]?.status.label).toMatch(/^Late/);
    expect(model.rows[1]?.howPaid).toContain("Zelle");
    expect(model.rows[1]?.howPaid).toContain("awaiting verification");
    expect(model.rows[1]?.tenantId).toBe(6);
    expect(model.footnote).toContain("read-only");
  });

  it("builds portfolio rent roll rows and hrefs", () => {
    const model = buildLandlordRentRollModel({
      now,
      properties: [property()],
      units: [unit(), unit({ id: 11, name: "2B", status: "vacant", active_tenant_name: null })],
      charges: [charge()],
      paymentsByCharge: new Map([[1, [payment()]]]),
      awaiting: [],
      period: "2026-11",
    });
    expect(model.rows).toHaveLength(2);
    expect(model.rows[0]?.unitLabel).toContain("Maple Court");
    expect(model.rows[1]?.vacant).toBe(true);
    expect(model.lateCount).toBe(0);
    expect(rentRollHref({ propertyId: 1, period: "2026-11" })).toBe("/rent?property=1&period=2026-11");
    expect(rentHistoryHref(5)).toBe("/rent/history/5");
  });

  it("keeps KPI totals aligned with one row per charge after turnover", () => {
    const prior = charge({
      id: 50,
      lease_id: 1,
      unit_id: 10,
      amount: 1400,
      amount_paid: 1400,
      status: "paid",
      tenant_id: 4,
      tenant_first_name: "Prior",
      tenant_last_name: "Tenant",
    });
    const current = charge({
      id: 51,
      lease_id: 2,
      unit_id: 10,
      amount: 1450,
      amount_paid: 0,
      status: "open",
      due_date: "2026-11-01",
      tenant_id: 5,
    });
    const model = buildLandlordRentRollModel({
      now,
      properties: [property()],
      units: [unit()],
      charges: [prior, current],
      paymentsByCharge: new Map([[50, [payment({ id: 200, charge_id: 50, amount: 1400 })]]]),
      awaiting: [],
      period: "2026-11",
    });
    expect(model.rows).toHaveLength(2);
    expect(model.rows.map((r) => r.chargeId).sort()).toEqual([50, 51]);
    expect(model.kpis[0]?.value).toBe("$2,850");
    expect(model.kpis[1]?.value).toBe("$1,400");
  });

  it("scopes awaiting KPI to the selected period and marks load failure as unknown", () => {
    const otherPeriod: PaymentAwaitingVerification = {
      id: 1,
      charge_id: 99,
      tenant_id: 5,
      amount: 900,
      method: "zelle",
      reported_at: "2026-10-02T12:00:00Z",
      charge: charge({ id: 99, period: "2026-10", amount: 900, amount_paid: 0, status: "open" }),
    };
    const scoped = buildLandlordRentRollModel({
      now,
      properties: [property()],
      units: [unit()],
      charges: [charge()],
      paymentsByCharge: new Map(),
      awaiting: [otherPeriod],
      period: "2026-11",
    });
    expect(scoped.kpis[3]?.value).toBe("$0");
    expect(scoped.awaitingCount).toBe(0);

    const unknown = buildLandlordRentRollModel({
      now,
      properties: [property()],
      units: [unit()],
      charges: [charge()],
      paymentsByCharge: new Map(),
      awaiting: null,
      period: "2026-11",
    });
    expect(unknown.kpis[3]?.value).toBe("—");
    expect(unknown.kpis[3]?.caption).toContain("Couldn't load");
  });

  it("builds payment history newest-first from ledger payments", () => {
    const lease: Lease = {
      id: 7,
      unit_id: 10,
      primary_tenant_id: 5,
      start_date: "2026-01-01",
      end_date: "2026-12-31",
      monthly_rent: 1450,
      deposit: 0,
      rent_due_day: 1,
      late_fee: 0,
      status: "active",
      notes: null,
      created_at: "2026-01-01T00:00:00Z",
      tenant_first_name: "Tina",
      tenant_last_name: "Renter",
    };
    const older = charge({ id: 3, period: "2026-10", due_date: "2026-10-01" });
    const model = buildLandlordPaymentHistoryModel({
      now,
      tenantName: "Tina Renter",
      unitLabel: "1A",
      propertyName: "Maple Court",
      lease,
      charges: [charge(), older],
      paymentsByCharge: new Map([
        [1, [payment()]],
        [3, [payment({ id: 102, charge_id: 3, paid_at: "2026-10-02T12:00:00Z", reference: "ACH-20977" })]],
      ]),
      awaiting: [],
    });
    expect(model.tenantName).toBe("Tina Renter");
    expect(model.leaseLine).toContain("Unit 1A");
    expect(model.balanceBadge?.label).toBe("Paid up");
    expect(model.rows).toHaveLength(2);
    expect(model.rows[0]?.periodLabel).toContain("November");
    expect(model.rows[0]?.status.label).toBe("Paid");
    expect(model.rows.some((r) => r.howPaid.includes("ACH"))).toBe(true);
  });

  it("keeps charge-level status for partial payments in history", () => {
    const partial = charge({
      id: 8,
      amount: 1450,
      amount_paid: 725,
      status: "overdue",
      due_date: "2026-11-01",
    });
    const model = buildLandlordPaymentHistoryModel({
      now,
      tenantName: "Tina Renter",
      unitLabel: "1A",
      propertyName: "Maple Court",
      lease: null,
      charges: [partial],
      paymentsByCharge: new Map([
        [8, [payment({ id: 301, charge_id: 8, amount: 725, method: "zelle" as Payment["method"], paid_at: "2026-11-10T12:00:00Z" })]],
      ]),
      awaiting: [],
    });
    expect(model.rows).toHaveLength(1);
    expect(model.rows[0]?.status.label).toMatch(/^Late|^Partial/);
    expect(model.rows[0]?.status.label).not.toBe("Paid");
    expect(model.rows[0]?.amountLine).toContain("left");
    expect(model.balanceBadge?.label).toBe("Balance due");
  });

  it("shows Partial (not Paid) for a part-paid charge that is not yet late", () => {
    const partial = charge({
      id: 9,
      period: "2026-12",
      due_date: "2026-12-01",
      amount: 1450,
      amount_paid: 500,
      status: "partial",
    });
    const history = buildLandlordPaymentHistoryModel({
      now,
      tenantName: "Tina Renter",
      unitLabel: "1A",
      propertyName: "Maple Court",
      lease: null,
      charges: [partial],
      paymentsByCharge: new Map([[9, [payment({ id: 302, charge_id: 9, amount: 500 })]]]),
      awaiting: [],
    });
    expect(history.rows[0]?.status.label).toBe("Partial");
    expect(history.rows[0]?.amountLine).toBe("$500.00 paid · $950.00 left");

    const roll = buildLandlordRentRollModel({
      now,
      properties: [property()],
      units: [unit()],
      charges: [partial],
      paymentsByCharge: new Map([[9, [payment({ id: 302, charge_id: 9, amount: 500 })]]]),
      awaiting: [],
      period: "2026-12",
    });
    expect(roll.rows[0]?.status.label).toBe("Partial");
    expect(roll.kpis[2]?.value).toBe("$950");
  });

  it("shows the recorded payment and the awaiting amount together in How paid", () => {
    const part = charge({ id: 2, amount_paid: 725, status: "overdue" });
    const model = buildLandlordRentRollModel({
      now,
      properties: [property()],
      units: [unit()],
      charges: [part],
      paymentsByCharge: new Map([[2, [payment({ id: 101, charge_id: 2, amount: 725, method: "ach", reference: "ACH-20481" })]]]),
      awaiting: [
        {
          id: 9,
          charge_id: 2,
          tenant_id: 5,
          amount: 725,
          method: "zelle",
          reported_at: "2026-11-13T18:00:00Z",
          charge: part,
        },
      ],
      period: "2026-11",
    });
    const howPaid = model.rows[0]?.howPaid ?? "";
    expect(howPaid).toContain("ACH bank transfer");
    expect(howPaid).toContain("Ref ••0481");
    expect(howPaid).toContain("Zelle · sent");
    expect(howPaid).toContain("awaiting verification");
    // Collected counts only verified money; the pending Zelle is shown, not summed in.
    expect(model.kpis[1]?.value).toBe("$725");
    expect(model.rows[0]?.paidLine).toBe("$725 (+ $725 awaiting verification)");
  });

  it("scopes awaiting to the property filter and flags a truncated queue", () => {
    const other = property({ id: 2, name: "Oak Row" });
    const otherCharge = charge({ id: 40, property_id: 2, property_name: "Oak Row", unit_id: 20, amount_paid: 0, status: "open" });
    const awaiting: PaymentAwaitingVerification[] = [
      { id: 1, charge_id: 1, tenant_id: 5, amount: 300, method: "zelle", reported_at: "2026-11-03T12:00:00Z", charge: charge({ amount_paid: 0, status: "open" }) },
      { id: 2, charge_id: 40, tenant_id: 8, amount: 900, method: "zelle", reported_at: "2026-11-04T12:00:00Z", charge: otherCharge },
    ];
    const base = {
      now,
      properties: [property(), other],
      units: [unit(), unit({ id: 20, property_id: 2, name: "1" })],
      charges: [charge({ amount_paid: 0, status: "open" }), otherCharge],
      paymentsByCharge: new Map<number, Payment[]>(),
      awaiting,
      period: "2026-11",
    };
    const filtered = buildLandlordRentRollModel({ ...base, propertyFilterId: 1 });
    expect(filtered.kpis[3]?.value).toBe("$300");
    expect(filtered.awaitingCount).toBe(1);

    const all = buildLandlordRentRollModel({ ...base, awaitingTruncated: true });
    expect(all.kpis[3]?.value).toBe("$1,200");
    expect(all.kpis[3]?.caption).toContain("truncated at 100");
  });

  it("keeps property-tab row count and Expected in agreement for two charges on one unit", () => {
    const model = buildLandlordPropertyRentModel({
      now,
      property: property(),
      units: [unit()],
      charges: [
        charge({ id: 60, lease_id: 1, amount: 700, amount_paid: 700, tenant_id: 4 }),
        charge({ id: 61, lease_id: 2, amount: 750, amount_paid: 0, status: "open", tenant_id: 5 }),
      ],
      paymentsByCharge: new Map(),
      awaiting: [],
      period: "2026-11",
    });
    expect(model.rows).toHaveLength(2);
    expect(model.rows.every((r) => !r.vacant && r.chargeId != null)).toBe(true);
    expect(model.kpis[0]?.value).toBe("$1,450");
    expect(model.kpis[1]?.value).toBe("$700");
    expect(model.kpis[2]?.value).toBe("$750");
  });

  it("limits history awaiting to the current month and shows unknown when the read failed", () => {
    const old = charge({ id: 3, period: "2026-10", due_date: "2026-10-01", amount_paid: 0, status: "overdue" });
    const base = {
      now,
      tenantName: "Tina Renter",
      unitLabel: "1A",
      propertyName: "Maple Court",
      lease: null,
      charges: [charge(), old],
      paymentsByCharge: new Map<number, Payment[]>(),
    };
    const scoped = buildLandlordPaymentHistoryModel({
      ...base,
      awaiting: [
        { id: 4, charge_id: 3, tenant_id: 5, amount: 1450, method: "zelle", reported_at: "2026-10-05T12:00:00Z", charge: old },
      ],
    });
    expect(scoped.kpis[2]?.value).toBe("$0.00");
    const unknown = buildLandlordPaymentHistoryModel({ ...base, awaiting: null });
    expect(unknown.kpis[2]?.value).toBe("—");
    expect(unknown.kpis[2]?.caption).toBe("Couldn't load");
    // Charges still render when only the awaiting read failed.
    expect(unknown.rows).toHaveLength(2);
  });

  it("orders payment history page branches error before missing", () => {
    expect(paymentHistoryScreenState({ loading: false, error: "offline", missing: false, hasModel: false })).toBe(
      "error",
    );
    expect(paymentHistoryScreenState({ loading: false, error: null, missing: true, hasModel: false })).toBe("missing");
    expect(paymentHistoryScreenState({ loading: false, error: null, missing: false, hasModel: true })).toBe("ready");
  });
});

describe("money totals add up in cents (D8)", () => {
  const tenCents = (id: number) =>
    charge({ id, lease_id: id, tenant_id: id, amount: 0.1, amount_paid: 0, status: "open", due_date: "2026-11-20" });

  it("rent roll: 0.10 + 0.20 is $0.30, and cents are not rounded away", () => {
    const model = buildLandlordRentRollModel({
      now,
      properties: [property()],
      units: [unit()],
      charges: [
        charge({ id: 1, amount: 0.1, amount_paid: 0.1, status: "paid", tenant_id: 1 }),
        charge({ id: 2, amount: 0.2, amount_paid: 0.2, status: "paid", tenant_id: 2 }),
        charge({ id: 3, amount: 1450.5, amount_paid: 725.25, status: "partial", due_date: "2026-11-20", tenant_id: 3 }),
      ],
      paymentsByCharge: new Map(),
      awaiting: [
        { id: 1, charge_id: 3, tenant_id: 3, amount: 0.1, method: "zelle", reported_at: "2026-11-10T12:00:00Z", charge: charge({ id: 3 }) },
        { id: 2, charge_id: 3, tenant_id: 3, amount: 0.2, method: "zelle", reported_at: "2026-11-11T12:00:00Z", charge: charge({ id: 3 }) },
      ],
      period: "2026-11",
    });
    expect(model.kpis[0]?.value).toBe("$1,450.80");
    expect(model.kpis[1]?.value).toBe("$725.55");
    expect(model.kpis[2]?.value).toBe("$725.25");
    expect(model.kpis[3]?.value).toBe("$0.30");
  });

  it("rent roll: a thousand ten-cent charges total exactly $100", () => {
    const charges = Array.from({ length: 1000 }, (_, i) => tenCents(1000 + i));
    const model = buildLandlordRentRollModel({
      now,
      properties: [property()],
      units: [unit()],
      charges,
      paymentsByCharge: new Map(),
      awaiting: [],
      period: "2026-11",
    });
    expect(model.kpis[0]?.value).toBe("$100");
    expect(model.kpis[2]?.value).toBe("$100");
  });

  it("payment history: balance and paid this month are exact, large totals included", () => {
    const history = buildLandlordPaymentHistoryModel({
      now,
      tenantName: "Tina Renter",
      unitLabel: "1A",
      propertyName: "Maple Court",
      lease: null,
      charges: [
        charge({ id: 1, amount: 0.3, amount_paid: 0.1, status: "partial", due_date: "2026-11-20" }),
        charge({ id: 2, amount: 0.3, amount_paid: 0.2, status: "partial", due_date: "2026-11-20" }),
        charge({ id: 3, amount: 9_999_999.99, amount_paid: 9_999_999.99, status: "paid" }),
      ],
      paymentsByCharge: new Map(),
      awaiting: [
        { id: 1, charge_id: 1, tenant_id: 5, amount: 0.1, method: "zelle", reported_at: "2026-11-10T12:00:00Z", charge: charge({ id: 1 }) },
        { id: 2, charge_id: 2, tenant_id: 5, amount: 0.2, method: "zelle", reported_at: "2026-11-11T12:00:00Z", charge: charge({ id: 2 }) },
      ],
    });
    expect(history.kpis[0]?.value).toBe("$0.30");
    expect(history.kpis[1]?.value).toBe("$10,000,000.29");
    expect(history.kpis[2]?.value).toBe("$0.30");
  });

  it("status chips and late detection compare balances in cents rather than floats", () => {
    const model = buildLandlordRentRollModel({
      now,
      properties: [property()],
      units: [unit()],
      charges: [
        // 1450.00 - 1449.999 rounds to 0 cents owed -> Paid, not Late.
        charge({ id: 1, amount: 1450, amount_paid: 1449.999, status: "open", due_date: "2026-11-01", tenant_id: 1 }),
        // Overpaid charge marked overdue -> Paid, not Late.
        charge({ id: 2, amount: 1450, amount_paid: 1500, status: "overdue", due_date: "2026-11-01", tenant_id: 2 }),
        // Sub-cent partial noise (< 0.5c) is Due, not Partial.
        charge({ id: 3, amount: 1450, amount_paid: 0.001, status: "open", due_date: "2026-11-25", tenant_id: 3 }),
      ],
      paymentsByCharge: new Map(),
      awaiting: [],
      period: "2026-11",
    });
    expect(model.rows.map((r) => r.status.label)).toEqual(["Paid", "Paid", "Due"]);
  });
});
