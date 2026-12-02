/**
 * PR #136: email links and push taps must keep `/messages?thread=...`
 * through login. Today `safeInternalPath()` returns pathname only, so a nested
 * `redirect=` of that URL would drop the thread. This file locks current
 * behavior and names the destination contract Agent B must satisfy.
 */
import { describe, expect, test } from "vitest";
import { resolvePostLoginPath, safeInternalPath } from "@/lib/safe-redirect";

const ORIGIN = "https://portal.example.com";
const THREAD = "/messages?thread=wo%3A5";
const REQUEST = "/maintenance/42";

describe("notification destinations vs safeInternalPath (staging baseline)", () => {
  test("request deep links survive as a pathname", () => {
    expect(safeInternalPath(REQUEST, ORIGIN)).toBe(REQUEST);
    expect(resolvePostLoginPath({ redirect: REQUEST, origin: ORIGIN })).toBe(REQUEST);
  });

  test("thread query is stripped from redirect= targets today", () => {
    expect(safeInternalPath(THREAD, ORIGIN)).toBe("/messages");
    expect(safeInternalPath(`${ORIGIN}${THREAD}`, ORIGIN)).toBe("/messages");
    expect(resolvePostLoginPath({ redirect: THREAD, origin: ORIGIN })).toBe("/messages");
  });

  test("external and credentialed tap targets stay rejected", () => {
    expect(safeInternalPath("https://evil.com/messages?thread=wo%3A5", ORIGIN)).toBeNull();
    expect(safeInternalPath("javascript:alert(1)", ORIGIN)).toBeNull();
  });
});

describe("PR #136 notification tap routing still to implement", () => {
  test.todo("login redirect keeps /messages?thread=... (allowlist search, do not nest redirect URLs)");
  test.todo("push tap focuses an existing window or opens the authorized destination after sign-in");
  test.todo("receiving or dismissing a push does not mark the in-app row read");
});
