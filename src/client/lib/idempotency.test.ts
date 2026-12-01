// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createIdempotencyKeeper, newIdempotencyKey, useIdempotencyKey, type UseIdempotencyKey } from "./idempotency";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe("newIdempotencyKey", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("returns a v4 UUID, different each time", () => {
    const a = newIdempotencyKey();
    expect(a).toMatch(UUID_V4);
    expect(newIdempotencyKey()).not.toBe(a);
  });

  it("falls back to getRandomValues when randomUUID is missing", () => {
    const real = globalThis.crypto;
    vi.stubGlobal("crypto", { getRandomValues: (b: Uint8Array) => real.getRandomValues(b) });
    expect(newIdempotencyKey()).toMatch(UUID_V4);
  });

  it("throws without a secure random source", () => {
    vi.stubGlobal("crypto", undefined);
    expect(() => newIdempotencyKey()).toThrow(/secure random/);
  });
});

describe("createIdempotencyKeeper", () => {
  it("keeps one key per scope until reset", () => {
    const keeper = createIdempotencyKeeper();
    const a = keeper.get("pay:1");
    expect(keeper.get("pay:1")).toBe(a);
    expect(keeper.get("pay:2")).not.toBe(a);
    keeper.reset("pay:1");
    expect(keeper.get("pay:1")).not.toBe(a);
  });

  it("reset() with no scope forgets every key", () => {
    const keeper = createIdempotencyKeeper();
    const a = keeper.get(1);
    const b = keeper.get(2);
    keeper.reset();
    expect(keeper.get(1)).not.toBe(a);
    expect(keeper.get(2)).not.toBe(b);
  });

  it("reset(undefined) forgets only the undefined scope", () => {
    const keeper = createIdempotencyKeeper();
    const a = keeper.get(1);
    const u = keeper.get(undefined);
    keeper.reset(undefined);
    expect(keeper.get(1)).toBe(a);
    expect(keeper.get(undefined)).not.toBe(u);
  });
});

describe("useIdempotencyKey", () => {
  let root: Root | null = null;
  let host: HTMLElement | null = null;

  afterEach(() => {
    act(() => root?.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  /** Renders a parent that hands a fresh object to the child on every refresh (the payment-dialog bug). */
  function mount(initialScope: string) {
    const seen: UseIdempotencyKey[] = [];
    let setScope!: (s: string) => void;
    let refreshParent!: () => void;

    function Child({ charge }: { charge: { id: string } }) {
      const result = useIdempotencyKey(`record-payment:${charge.id}`);
      seen.push(result);
      return null;
    }
    function Parent() {
      const [scope, set] = useState(initialScope);
      const [, bump] = useState(0);
      setScope = set;
      refreshParent = () => bump((n) => n + 1);
      // A new object identity on every render, same charge.
      return createElement(Child, { charge: { id: scope } });
    }

    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    act(() => root!.render(createElement(Parent)));
    return {
      latest: () => seen[seen.length - 1],
      renders: () => seen.length,
      setScope: (s: string) => act(() => setScope(s)),
      refreshParent: () => act(() => refreshParent()),
    };
  }

  it("is stable across re-renders and parent refreshes (new prop identity, same scope)", () => {
    const h = mount("42");
    const first = h.latest().key;
    expect(first).toMatch(UUID_V4);
    h.refreshParent();
    h.refreshParent();
    expect(h.renders()).toBeGreaterThanOrEqual(3);
    expect(h.latest().key).toBe(first);
  });

  it("reset() mints a new key and re-renders", () => {
    const h = mount("42");
    const first = h.latest().key;
    const before = h.renders();
    act(() => h.latest().reset());
    expect(h.renders()).toBeGreaterThan(before);
    const second = h.latest().key;
    expect(second).not.toBe(first);
    h.refreshParent();
    expect(h.latest().key).toBe(second);
  });

  it("a new scope (another intent) gets a new key", () => {
    const h = mount("42");
    const first = h.latest().key;
    h.setScope("43");
    expect(h.latest().key).not.toBe(first);
  });

  it("reset is a stable callback", () => {
    const h = mount("42");
    const reset = h.latest().reset;
    h.refreshParent();
    expect(h.latest().reset).toBe(reset);
  });
});
