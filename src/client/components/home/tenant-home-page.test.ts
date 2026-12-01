import { describe, expect, it } from "vitest";
import {
  RENT_UNAVAILABLE,
  balanceKpi,
  messagesSummaryText,
  openRequestsKpi,
  rentStatus,
  requestPreviews,
  summarizeRent,
} from "@/components/home/tenant-home-page";
import type { RentCharge, WorkOrder } from "@/types";

function order(partial: Partial<WorkOrder> = {}): WorkOrder {
  return {
    id: 1,
    title: "Kitchen faucet dripping",
    property_id: 1,
    unit_id: 1,
    tenant_id: 1,
    vendor_id: null,
    description: null,
    category: "Plumbing",
    priority: "normal",
    status: "open",
    permission_to_enter: true,
    assigned_staff_id: null,
    scheduled_at: null,
    completed_at: null,
    worker_price: null,
    landlord_price: null,
    notes: null,
    created_at: "2026-11-20T10:00:00Z",
    ...partial,
  } as WorkOrder;
}

function charge(partial: Partial<RentCharge> = {}): RentCharge {
  return {
    id: 1,
    amount: 1500,
    amount_paid: 0,
    due_date: "2026-12-01",
    status: "pending",
    ...partial,
  } as RentCharge;
}

const NOW = new Date("2026-12-01T12:00:00");

describe("tenant home — rent summary and Balance due tile", () => {
  it("never shows unknown rent as $0", () => {
    expect(summarizeRent([], NOW)).toEqual(RENT_UNAVAILABLE);
    const tile = balanceKpi(RENT_UNAVAILABLE, false);
    expect(tile.value).toBe("—");
    expect(tile.detail).toBe("Unavailable");
    expect(tile.href).toBe("/payments/ledger");
  });

  it("shows a loading tile as a dash, not zero", () => {
    expect(balanceKpi(null, true)).toMatchObject({ value: "—", detail: "Loading…" });
    expect(balanceKpi(null, false).value).toBe("—");
  });

  it("writes out status and due date, urgent when past due", () => {
    const past = summarizeRent([charge({ due_date: "2026-11-01" })], NOW);
    expect(past.state).toBe("past_due");
    const tile = balanceKpi(past, false);
    expect(tile.value).toBe(past.balanceLabel);
    expect(tile.detail).toMatch(/^Past due · due /);
    expect(tile.tone).toBe("urgent");
    expect(rentStatus(past)).toEqual({ tone: "urgent", label: "Past due" });

    const open = summarizeRent([charge({ due_date: "2026-12-15" })], NOW);
    expect(open.state).toBe("open");
    expect(balanceKpi(open, false).detail).toMatch(/^Open · due /);
    expect(balanceKpi(open, false).tone).toBe("default");
    expect(rentStatus(open)).toBeNull();
  });

  it("a real zero balance reads Paid up", () => {
    const paid = summarizeRent([charge({ status: "paid", amount_paid: 1500 })], NOW);
    expect(paid.state).toBe("paid");
    expect(balanceKpi(paid, false)).toMatchObject({ detail: "Paid up", tone: "success" });
  });
});

describe("tenant home — Open requests tile and previews", () => {
  it("counts open requests and names emergencies", () => {
    const list = [
      order({ id: 1 }),
      order({ id: 2, priority: "urgent", status: "in_progress" }),
      order({ id: 3, status: "closed" }),
    ];
    const tile = openRequestsKpi(list);
    expect(tile.value).toBe("2");
    expect(tile.detail).toBe("1 emergency");
    expect(tile.tone).toBe("urgent");
    expect(tile.href).toBe("/maintenance");
  });

  it("zero open requests is a real zero (the list loaded)", () => {
    expect(openRequestsKpi([])).toMatchObject({ value: "0", detail: "Nothing open" });
  });

  it("previews at most two active requests, emergency first then newest", () => {
    const list = [
      order({ id: 1, created_at: "2026-11-01T10:00:00Z" }),
      order({ id: 2, created_at: "2026-11-25T10:00:00Z" }),
      order({ id: 3, created_at: "2026-10-01T10:00:00Z", priority: "urgent" }),
      order({ id: 4, created_at: "2026-11-30T10:00:00Z", status: "closed" }),
    ];
    expect(requestPreviews(list).map((o) => o.id)).toEqual([3, 2]);
    // The true total stays with the caller (Show all N), not the preview length.
    expect(openRequestsKpi(list).value).toBe("3");
  });
});

describe("tenant home — messages preview", () => {
  it("uses the unread count, never zero when unknown", () => {
    expect(messagesSummaryText(undefined)).toMatch(/unavailable/i);
    expect(messagesSummaryText(0)).toBe("No unread messages.");
    expect(messagesSummaryText(1)).toBe("1 unread conversation.");
    expect(messagesSummaryText(4)).toBe("4 unread conversations.");
  });
});
