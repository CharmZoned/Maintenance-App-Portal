import { describe, expect, it } from "vitest";
import {
  openRequestsLabel,
  requestRowContext,
  splitRequests,
  unitPagePath,
} from "./property-requests";

describe("unitPagePath", () => {
  it("follows the §4 route contract", () => {
    expect(unitPagePath(3, 12)).toBe("/properties/3/units/12");
  });
});

describe("splitRequests", () => {
  it("puts open requests first and completed ones under past, newest first", () => {
    const rows = [
      { id: 1, status: "closed" as const, created_at: "2026-11-01T10:00:00Z" },
      { id: 2, status: "open" as const, created_at: "2026-11-02T10:00:00Z" },
      { id: 3, status: "on_hold" as const, created_at: "2026-11-05T10:00:00Z" },
      { id: 4, status: "closed" as const, created_at: "2026-11-04T10:00:00Z" },
    ];
    const { open, past } = splitRequests(rows);
    expect(open.map((r) => r.id)).toEqual([3, 2]);
    expect(past.map((r) => r.id)).toEqual([4, 1]);
  });
});

describe("requestRowContext", () => {
  const base = {
    unit_id: 4,
    unit_name: "1A",
    created_at: "2026-11-13",
    completed_at: null,
  };

  it("names the unit or the common area on the property page", () => {
    expect(requestRowContext({ ...base, status: "open" })).toMatch(/^Unit 1A · Reported /);
    expect(requestRowContext({ ...base, unit_id: null, unit_name: null, status: "open" })).toMatch(
      /^Shared Area · Reported /,
    );
  });

  it("drops the place on the unit page", () => {
    expect(requestRowContext({ ...base, status: "open" }, { showPlace: false })).toMatch(/^Reported /);
  });

  it("says when a completed job was fixed", () => {
    expect(
      requestRowContext({ ...base, status: "closed", completed_at: "2026-11-14" }, { showPlace: false }),
    ).toMatch(/^Fixed /);
  });
});
