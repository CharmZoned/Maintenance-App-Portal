import { describe, expect, it } from "vitest";
import { isLandlordFiledRequest, tenantReporterLabel } from "./request-reporters";

describe("request-reporters", () => {
  it("keys landlord-filed detection off submitted_by_landlord_id, not tenant_id", () => {
    expect(isLandlordFiledRequest({ submitted_by_landlord_id: 7 })).toBe(true);
    expect(isLandlordFiledRequest({ submitted_by_landlord_id: null })).toBe(false);
    expect(isLandlordFiledRequest({ submitted_by_landlord_id: undefined })).toBe(false);
  });

  it("formats tenant reporter labels for landlord-filed and tenant-filed requests", () => {
    expect(
      tenantReporterLabel(
        { submitted_by_landlord_id: 7, tenant_first_name: "Tina", tenant_last_name: "Renter" },
        "Lena Owner",
      ),
    ).toBe("Lena Owner");

    expect(
      tenantReporterLabel(
        { submitted_by_landlord_id: 7, tenant_first_name: "Tina", tenant_last_name: "Renter" },
        null,
      ),
    ).toBe("Your landlord");

    expect(
      tenantReporterLabel(
        { submitted_by_landlord_id: null, tenant_first_name: "Tina", tenant_last_name: "Renter" },
        "Lena Owner",
      ),
    ).toBe("Tina Renter");

    expect(
      tenantReporterLabel(
        { submitted_by_landlord_id: null, tenant_first_name: null, tenant_last_name: null },
        null,
      ),
    ).toBe("You");
  });
});
