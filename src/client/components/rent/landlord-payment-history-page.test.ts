import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { PaymentAwaitingVerification } from "@/lib/data";
import { paymentHistoryScreenState } from "@/lib/landlord-rent";
import type { Lease, Payment, RentCharge } from "@/types";
import { PaymentHistoryStatus, loadPaymentHistoryData } from "./landlord-payment-history-page";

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
};

const charge: RentCharge = {
  id: 1,
  lease_id: 7,
  period: "2026-11",
  due_date: "2026-11-01",
  amount: 1450,
  amount_paid: 0,
  status: "open",
  notes: null,
  created_at: "2026-11-01T00:00:00Z",
  tenant_id: 5,
};

const noPayments = async () => new Map<number, Payment[]>();

describe("landlord payment history page", () => {
  it("rejects (so the page shows Try again) when listCharges fails", async () => {
    const load = loadPaymentHistoryData({
      tenantId: 5,
      listLeases: async () => [lease],
      listCharges: vi.fn().mockRejectedValue(new Error("network down")),
      listPayments: noPayments,
      listAwaiting: async () => [],
    });
    await expect(load).rejects.toThrow("network down");

    // The page derives its branch from the same helper: error wins over "missing".
    const screen = paymentHistoryScreenState({ loading: false, error: "network down", missing: false, hasModel: false });
    expect(screen).toBe("error");
    const html = renderToStaticMarkup(
      createElement(PaymentHistoryStatus, { screen: "error", onRetry: () => {}, navigate: () => {} }),
    );
    expect(html).toContain("Try again");
    expect(html).toContain("We couldn&#x27;t load this Tenant Payment History.");
    expect(html).not.toContain("isn&#x27;t available");
  });

  it("keeps charges and marks awaiting unknown when only the awaiting read fails", async () => {
    const data = await loadPaymentHistoryData({
      tenantId: 5,
      listLeases: async () => [lease],
      listCharges: async () => [charge],
      listPayments: noPayments,
      listAwaiting: async () => {
        throw new Error("forbidden");
      },
    });
    expect(data.missing).toBe(false);
    if (data.missing) return;
    expect(data.charges.map((c) => c.id)).toEqual([1]);
    expect(data.awaiting).toBeNull();
  });

  it("filters awaiting to the tenant and flags a full page as truncated", async () => {
    const rows: PaymentAwaitingVerification[] = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      charge_id: 1,
      tenant_id: i === 0 ? 5 : 6,
      amount: 10,
      method: "zelle",
      reported_at: "2026-11-02T12:00:00Z",
      charge,
    }));
    const data = await loadPaymentHistoryData({
      tenantId: 5,
      listLeases: async () => [lease],
      listCharges: async () => [charge],
      listPayments: noPayments,
      listAwaiting: async () => rows,
    });
    if (data.missing) throw new Error("expected data");
    expect(data.awaiting).toHaveLength(1);
    expect(data.awaitingTruncated).toBe(true);
  });

  it("reports missing when the tenant has no lease", async () => {
    const listCharges = vi.fn();
    const data = await loadPaymentHistoryData({ tenantId: 5, listLeases: async () => [], listCharges });
    expect(data).toEqual({ missing: true });
    expect(listCharges).not.toHaveBeenCalled();
  });
});
