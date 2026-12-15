import { describe, expect, it } from "vitest";
import {
  CALENDAR_KIND_LABEL,
  buildCalendarEvents,
  buildMonthGrid,
  groupEventsByDay,
  toCalendarDay,
} from "./calendar-events";
import { toIsoDate } from "./utils";
import type { Application, WorkOrder } from "@/types";

function wo(partial: Partial<WorkOrder> & Pick<WorkOrder, "id" | "title">): WorkOrder {
  return {
    property_id: 1,
    unit_id: 1,
    tenant_id: null,
    vendor_id: null,
    description: null,
    category: "Plumbing",
    priority: "normal",
    status: "scheduled",
    permission_to_enter: false,
    scheduled_at: null,
    completed_at: null,
    worker_price: null,
    landlord_price: null,
    notes: null,
    created_at: "2026-01-01T00:00:00Z",
    ...partial,
  };
}

describe("toCalendarDay", () => {
  it("maps timestamptz to the local calendar day", () => {
    const iso = "2026-11-15T12:00:00.000Z";
    expect(toCalendarDay(iso)).toBe(toIsoDate(new Date(iso)));
  });
  it("passes through date-only strings", () => {
    expect(toCalendarDay("2026-11-01")).toBe("2026-11-01");
  });
  it("rejects impossible date-only values", () => {
    expect(toCalendarDay("2026-02-31")).toBeNull();
  });
  it("returns null for empty", () => {
    expect(toCalendarDay(null)).toBeNull();
    expect(toCalendarDay(undefined)).toBeNull();
  });
});

describe("buildCalendarEvents", () => {
  it("aggregates visits, follow-ups and optional application dates", () => {
    const events = buildCalendarEvents({
      workOrders: [
        wo({
          id: 1,
          title: "Leak",
          scheduled_at: "2026-11-10T12:00:00.000Z",
          next_follow_up_date: "2026-11-20",
          property_name: "Oak",
          unit_name: "1A",
        }),
      ],
      applications: [
        {
          id: 4,
          unit_id: 1,
          first_name: "Grace",
          last_name: "Hopper",
          email: null,
          phone: null,
          monthly_income: null,
          employer: null,
          desired_move_in: "2026-11-28",
          status: "new",
          notes: null,
          created_at: "2026-11-01T00:00:00Z",
          property_name: "Oak",
          unit_name: "2B",
        } satisfies Application,
      ],
    });

    expect(events.map((e) => e.kind).sort()).toEqual([
      "application_move_in",
      "wo_follow_up",
      "wo_scheduled",
    ]);
    expect(events.find((e) => e.kind === "wo_scheduled")?.href).toBe("/maintenance/1");
    expect(events.find((e) => e.kind === "application_move_in")?.href).toBe("/applications?app=4");
  });

  it("never shows rent due or lease start/end (client review, Dec 2026)", () => {
    const kinds = buildCalendarEvents({ workOrders: [], applications: [] }).map((e) => e.kind as string);
    expect(kinds).toEqual([]);
    expect(Object.keys(CALENDAR_KIND_LABEL).sort()).toEqual(["application_move_in", "wo_follow_up", "wo_scheduled"]);
  });
});

describe("buildMonthGrid / groupEventsByDay", () => {
  it("pads November 2026 (Sunday start)", () => {
    // Nov 1 2026 is Sunday → no leading pad
    const grid = buildMonthGrid(2026, 10);
    expect(grid[0]).toBe(1);
    expect(grid.filter((d) => d != null)).toHaveLength(30);
    expect(grid.length % 7).toBe(0);
  });

  it("groups only events in the viewed month", () => {
    const events = buildCalendarEvents({
      workOrders: [
        wo({ id: 1, title: "A", scheduled_at: "2026-11-10" }),
        wo({ id: 2, title: "B", scheduled_at: "2026-12-01" }),
      ],
    });
    const byDay = groupEventsByDay(events, 2026, 10);
    expect(byDay.get("2026-11-10")).toHaveLength(1);
    expect(byDay.has("2026-12-01")).toBe(false);
  });
});
