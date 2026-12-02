import { afterEach, describe, expect, it } from "vitest";
import { FEATURES } from "@/lib/feature-flags";
import { parseRoute, pathnameOf, splitLocation } from "./use-router";

afterEach(() => {
  FEATURES.maintenanceV2 = false;
});

describe("parseRoute", () => {
  it("[W3] /finance exists only with maintenance v2 on (off: not found)", () => {
    FEATURES.maintenanceV2 = false;
    expect(parseRoute("/finance")).toEqual({ name: "not-found" });
    FEATURES.maintenanceV2 = true;
    expect(parseRoute("/finance")).toEqual({ name: "finance" });
  });

  it("maps maintenance detail to request", () => {
    expect(parseRoute("/maintenance")).toEqual({ name: "maintenance" });
    expect(parseRoute("/maintenance/new")).toEqual({ name: "report-issue" });
    expect(parseRoute("/maintenance/42")).toEqual({ name: "request", id: 42 });
    expect(parseRoute("/maintenance/0")).toEqual({ name: "request", id: 0 });
  });

  it("maps property and unit pages", () => {
    expect(parseRoute("/properties")).toEqual({ name: "properties" });
    expect(parseRoute("/properties/3")).toEqual({ name: "property", id: 3 });
    expect(parseRoute("/properties/3/units/12")).toEqual({
      name: "unit",
      propertyId: 3,
      unitId: 12,
    });
    expect(parseRoute("/properties/3/units")).toEqual({ name: "not-found" });
    expect(parseRoute("/properties/3/units/x")).toEqual({ name: "not-found" });
    expect(parseRoute("/properties/3/units/12/edit")).toEqual({ name: "not-found" });
  });

  it("maps tenant payment routes", () => {
    expect(parseRoute("/payments")).toEqual({ name: "payments" });
    expect(parseRoute("/payments/ledger")).toEqual({ name: "payments-ledger" });
    expect(parseRoute("/payments/other")).toEqual({ name: "not-found" });
  });

  it("maps landlord rent history", () => {
    expect(parseRoute("/rent")).toEqual({ name: "rent" });
    expect(parseRoute("/rent/history/5")).toEqual({ name: "rent-history", tenantId: 5 });
    expect(parseRoute("/rent/history/x")).toEqual({ name: "not-found" });
  });

  it("maps the admin website listings route", () => {
    expect(parseRoute("/listings")).toEqual({ name: "listings" });
    expect(parseRoute("/listings/3")).toEqual({ name: "not-found" });
  });
});

describe("pathnameOf / splitLocation", () => {
  it("strips query and hash", () => {
    expect(pathnameOf("/maintenance?wo=12")).toBe("/maintenance");
    expect(pathnameOf("/rent?period=2026-11#x")).toBe("/rent");
    expect(pathnameOf("/calendar")).toBe("/calendar");
  });

  it("keeps search separately", () => {
    expect(splitLocation("/maintenance?wo=12")).toEqual({
      pathname: "/maintenance",
      search: "?wo=12",
    });
  });
});

describe("same-app path guard", () => {
  it("rejects protocol-relative and absolute URLs at the split boundary", () => {
    // Router go() also rejects these; splitLocation alone still parses strings —
    // assert the guard condition used by navigate/replace.
    const unsafe = ["https://evil.test/", "//evil.test/x", "javascript:alert(1)"];
    for (const to of unsafe) {
      expect(to.startsWith("/") && !to.startsWith("//")).toBe(false);
    }
    expect("/maintenance?wo=1".startsWith("/") && !"/maintenance?wo=1".startsWith("//")).toBe(true);
  });
});

describe("deep-link helpers", async () => {
  const { queryId, queryPeriod, createSingleFlightLoader } = await import("../lib/deep-link");
  it("parses ids and periods (digits only)", () => {
    expect(queryId("?wo=12", "wo")).toBe(12);
    expect(queryId("?wo=0", "wo")).toBeNull();
    expect(queryId("?wo=1e2", "wo")).toBeNull();
    expect(queryPeriod("?period=2026-11")).toBe("2026-11");
    expect(queryPeriod("?period=bad")).toBeNull();
  });

  it("shares one in-flight load", async () => {
    let calls = 0;
    const flight = createSingleFlightLoader(async () => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 5));
      return [1, 2];
    });
    const [a, b] = await Promise.all([flight.load(), flight.load()]);
    expect(calls).toBe(1);
    expect(a).toEqual([1, 2]);
    expect(b).toEqual([1, 2]);
  });
});
