import { describe, expect, it } from "vitest";
import {
  COMMON_AREA,
  landlordRequestAudienceNote,
  landlordRequestUnitId,
} from "./landlord-submit-dialog";

describe("landlordRequestUnitId", () => {
  it("files a common-area request only when Common area is chosen", () => {
    expect(landlordRequestUnitId(COMMON_AREA, null)).toBeNull();
  });

  it("files on the chosen unit", () => {
    expect(landlordRequestUnitId("12", { id: 12 })).toBe(12);
  });

  it("never turns an empty choice into a common-area request", () => {
    expect(landlordRequestUnitId("", null)).toBeUndefined();
  });

  it("never turns a unit that didn't load, or belongs to another property, into a common-area request", () => {
    expect(landlordRequestUnitId("12", null)).toBeUndefined();
    expect(landlordRequestUnitId("12", { id: 13 })).toBeUndefined();
  });
});

describe("landlordRequestAudienceNote", () => {
  it("says who will see the request for each choice", () => {
    expect(landlordRequestAudienceNote({ name: "1A" })).toBe("The tenant of Unit 1A will see this request.");
    expect(landlordRequestAudienceNote(COMMON_AREA)).toBe("Tenants won’t see common-area requests.");
    expect(landlordRequestAudienceNote(null)).toMatch(/^Choose the unit, or Common area/);
  });
});
