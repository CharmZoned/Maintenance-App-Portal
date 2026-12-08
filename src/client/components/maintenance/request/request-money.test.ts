import { describe, expect, it } from "vitest";
import { costLabelFor, formatPrice, landlordBilledLabel } from "./request-money";

describe("request money labels", () => {
  it("formatPrice follows the one money rule: cents only when there are some", () => {
    expect(formatPrice(42)).toBe("$42");
    expect(formatPrice(42.5)).toBe("$42.50");
    expect(formatPrice(240.499)).toBe("$240.50");
    expect(formatPrice(0)).toBe("$0");
  });

  it("costLabelFor shows each viewer only their price", () => {
    const both = { worker_price: 42, landlord_price: 55.5 };
    expect(costLabelFor(both, "both")).toBe("Technician Pay $42 · Landlord Price $55.50");
    expect(costLabelFor(both, "worker")).toBe("$42");
    expect(costLabelFor(both, "landlord")).toBe("$55.50");
    expect(costLabelFor(both, null)).toBeNull();
  });

  it("costLabelFor leaves out parts that are not set", () => {
    expect(costLabelFor({ worker_price: null, landlord_price: 55 }, "both")).toBe("Landlord Price $55");
    expect(costLabelFor({ worker_price: 42, landlord_price: null }, "both")).toBe("Technician Pay $42");
    expect(costLabelFor({ worker_price: null, landlord_price: null }, "both")).toBeNull();
    expect(costLabelFor({ worker_price: null, landlord_price: 55 }, "worker")).toBeNull();
    expect(costLabelFor({ worker_price: 42, landlord_price: null }, "landlord")).toBeNull();
    // A zero price is a price.
    expect(costLabelFor({ worker_price: 0, landlord_price: 0 }, "both")).toBe("Technician Pay $0 · Landlord Price $0");
  });

  it("landlordBilledLabel: only a completed request with a landlord price", () => {
    for (const status of ["open", "scheduled", "in_progress", "on_hold"] as const) {
      expect(landlordBilledLabel({ status, landlord_price: 55 })).toBeNull();
    }
    expect(landlordBilledLabel({ status: "closed", landlord_price: null })).toBeNull();
    expect(landlordBilledLabel({ status: "closed", landlord_price: 55 })).toBe("$55");
    expect(landlordBilledLabel({ status: "closed", landlord_price: 0 })).toBe("$0");
  });
});
