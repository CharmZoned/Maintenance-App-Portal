/**
 * PR #136: email links and push taps keep `/messages?thread=...` through login.
 */
import { describe, expect, test } from "vitest";
import { resolvePostLoginPath, safeInternalDestination, safeInternalPath } from "@/lib/safe-redirect";

const ORIGIN = "https://portal.example.com";
const THREAD = "/messages?thread=wo%3A5";
const REQUEST = "/maintenance/42";

describe("notification destinations vs login redirect", () => {
  test("request deep links survive as a pathname", () => {
    expect(safeInternalPath(REQUEST, ORIGIN)).toBe(REQUEST);
    expect(resolvePostLoginPath({ redirect: REQUEST, origin: ORIGIN })).toBe(REQUEST);
  });

  test("login redirect keeps allowlisted /messages?thread=...", () => {
    expect(safeInternalPath(THREAD, ORIGIN)).toBe("/messages");
    expect(safeInternalDestination(THREAD, ORIGIN)).toBe(THREAD);
    expect(safeInternalDestination(`${ORIGIN}${THREAD}`, ORIGIN)).toBe(THREAD);
    expect(resolvePostLoginPath({ redirect: THREAD, origin: ORIGIN })).toBe(THREAD);
  });

  test("external and credentialed tap targets stay rejected", () => {
    expect(safeInternalPath("https://evil.com/messages?thread=wo%3A5", ORIGIN)).toBeNull();
    expect(safeInternalPath("javascript:alert(1)", ORIGIN)).toBeNull();
  });
});
