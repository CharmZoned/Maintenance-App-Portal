import { describe, expect, it } from "vitest";
import {
  OFFICE_ABOUT_MAX,
  officeDraftFromSearch,
  officeMessageHref,
  officeRegardingFromSearch,
  officeRegardingLabel,
  officeThreadId,
  resolvePortalMessagesLink,
  resolveStaffMessagesDeepLink,
} from "./messages";

describe("officeMessageHref", () => {
  it("opens the own office thread with no draft when there is no context", () => {
    expect(officeMessageHref()).toBe("/messages?office=me");
    expect(officeDraftFromSearch("?office=me")).toBeNull();
  });

  it("joins context parts and drops blanks", () => {
    const href = officeMessageHref({ about: ["Maple Court", null, " Unit 1A ", ""] });
    const search = href.slice(href.indexOf("?"));
    expect(officeDraftFromSearch(search)).toBe("About: Maple Court · Unit 1A\n\n");
  });

  it("caps the about text", () => {
    const href = officeMessageHref({ about: ["x".repeat(500)] });
    const draft = officeDraftFromSearch(href.slice(href.indexOf("?")));
    expect(draft).toBe(`About: ${"x".repeat(OFFICE_ABOUT_MAX)}\n\n`);
  });

  it("ignores about= without office=me", () => {
    expect(officeDraftFromSearch("?about=Maple")).toBeNull();
  });
});

describe("resolveStaffMessagesDeepLink ?office=me", () => {
  it("opens the signed-in user's own office thread", () => {
    expect(
      resolveStaffMessagesDeepLink("?office=me&about=Maple", [], { currentUserId: "u1" }),
    ).toEqual({ kind: "thread", threadId: officeThreadId("u1") });
  });

  it("is a no-op for admins and before the user is known", () => {
    expect(resolveStaffMessagesDeepLink("?office=me", [], { currentUserId: "u1", isAdmin: true })).toEqual({ kind: "none" });
    expect(resolveStaffMessagesDeepLink("?office=me", [], { currentUserId: null })).toEqual({ kind: "none" });
  });

  it("lets an explicit thread win", () => {
    expect(resolveStaffMessagesDeepLink("?office=me&thread=wo:7", [], { currentUserId: "u1" })).toMatchObject({ kind: "request", requestId: 7 });
  });
});

describe("Regarding a request (D6)", () => {
  it("adds regarding=<id> to the office link and reads it back", () => {
    const href = officeMessageHref({ about: ["Maple Court", "MR-001000"], requestId: 42 });
    expect(href).toBe("/messages?office=me&about=Maple+Court+%C2%B7+MR-001000&regarding=42");
    const search = href.slice(href.indexOf("?"));
    expect(officeRegardingFromSearch(search)).toBe(42);
    expect(officeDraftFromSearch(search)).toBe("About: Maple Court · MR-001000\n\n");
  });

  it("ignores a missing, malformed or non-office regarding", () => {
    expect(officeMessageHref({ requestId: null })).toBe("/messages?office=me");
    expect(officeMessageHref({ requestId: -3 })).toBe("/messages?office=me");
    expect(officeRegardingFromSearch("?office=me")).toBeNull();
    expect(officeRegardingFromSearch("?office=me&regarding=abc")).toBeNull();
    expect(officeRegardingFromSearch("?office=me&regarding=0")).toBeNull();
    expect(officeRegardingFromSearch("?regarding=42")).toBeNull();
  });

  it("labels the link with the request number when known", () => {
    expect(officeRegardingLabel("MR-001000")).toBe("Regarding #MR-001000");
    expect(officeRegardingLabel("#MR-001000")).toBe("Regarding #MR-001000");
    expect(officeRegardingLabel(null)).toBe("Regarding a request");
  });

  it("the portal inbox opens the own office thread with the request to link", () => {
    const viewer = { role: "landlord" as const, userId: "u-1" };
    expect(resolvePortalMessagesLink("?office=me&regarding=42", [], viewer)).toEqual({
      kind: "open",
      threadId: officeThreadId("u-1"),
      draft: null,
      regardingRequestId: 42,
    });
  });
});
