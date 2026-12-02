// @vitest-environment happy-dom
import { act, createElement, type DependencyList } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEFAULT_STALE_MS, useResource, type ResourceState, type UseResourceOptions } from "./use-resource";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A loader whose answers arrive after `ms` of fake time, in call order. */
function delayed<T>(answers: { value?: T; error?: unknown; ms: number }[]) {
  let call = 0;
  return vi.fn(() => {
    const a = answers[Math.min(call, answers.length - 1)];
    call += 1;
    return new Promise<T>((resolve, reject) => {
      setTimeout(() => (a.error !== undefined ? reject(a.error) : resolve(a.value as T)), a.ms);
    });
  });
}

let root: Root | null = null;
let host: HTMLElement | null = null;

function setVisibility(state: "visible" | "hidden") {
  Object.defineProperty(document, "visibilityState", { configurable: true, get: () => state });
}

beforeEach(() => {
  vi.useFakeTimers();
  setVisibility("visible");
});

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
  vi.useRealTimers();
});

function mount<T>(loader: () => Promise<T>, deps: DependencyList, options?: UseResourceOptions) {
  const states: ResourceState<T>[] = [];
  let props = { loader, deps, options };
  function Probe(p: typeof props) {
    states.push(useResource(p.loader, p.deps, p.options));
    return null;
  }
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() => root!.render(createElement(Probe, props)));
  return {
    get state() {
      return states[states.length - 1];
    },
    rerender(next: Partial<typeof props>) {
      props = { ...props, ...next };
      act(() => root!.render(createElement(Probe, props)));
    },
  };
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function fire(target: EventTarget, type: string) {
  await act(async () => {
    target.dispatchEvent(new Event(type));
  });
}

describe("useResource", () => {
  it("loads on mount: loading → data", async () => {
    const loader = delayed([{ value: "one", ms: 100 }]);
    const h = mount(loader, [1]);
    expect(h.state).toMatchObject({ data: null, loading: true, refreshing: false, error: null });
    await advance(100);
    expect(h.state).toMatchObject({ data: "one", loading: false, error: null });
    expect(loader).toHaveBeenCalledTimes(1);
  });

  it("drops a slow stale response when a newer load finishes first (sequence guard)", async () => {
    const loader = delayed([
      { value: "slow-first", ms: 500 },
      { value: "fast-second", ms: 50 },
    ]);
    const h = mount(loader, [1]);
    await act(async () => {
      void h.state.reload();
    });
    await advance(50);
    expect(h.state.data).toBe("fast-second");
    await advance(500);
    expect(h.state.data).toBe("fast-second");
    expect(h.state.loading).toBe(false);
  });

  it("a deps change reloads, resets data and ignores the old request's answer", async () => {
    const byId: Record<number, number> = { 1: 300, 2: 50 };
    let id = 1;
    const loader = vi.fn(() => {
      const mine = id;
      return new Promise<string>((resolve) => setTimeout(() => resolve(`request-${mine}`), byId[mine]));
    });
    const h = mount(loader, [id]);
    id = 2;
    h.rerender({ deps: [id] });
    expect(h.state.data).toBeNull();
    await advance(50);
    expect(h.state.data).toBe("request-2");
    await advance(300);
    expect(h.state.data).toBe("request-2");
    expect(loader).toHaveBeenCalledTimes(2);
  });

  it("keepPreviousData keeps the old data while the new deps load", async () => {
    let id = 1;
    const loader = vi.fn(() => {
      const mine = id;
      return new Promise<string>((resolve) => setTimeout(() => resolve(`request-${mine}`), 100));
    });
    const h = mount(loader, [id], { keepPreviousData: true });
    await advance(100);
    id = 2;
    h.rerender({ deps: [id], options: { keepPreviousData: true } });
    expect(h.state).toMatchObject({ data: "request-1", loading: true });
    await advance(100);
    expect(h.state.data).toBe("request-2");
  });

  it("reload({ silent: true }) keeps data and sets refreshing, not loading", async () => {
    const loader = delayed([
      { value: "one", ms: 10 },
      { value: "two", ms: 100 },
    ]);
    const h = mount(loader, [1]);
    await advance(10);
    await act(async () => {
      void h.state.reload({ silent: true });
    });
    expect(h.state).toMatchObject({ data: "one", loading: false, refreshing: true });
    await advance(100);
    expect(h.state).toMatchObject({ data: "two", refreshing: false });
  });

  it("a failed load sets error; a failed silent reload keeps the data", async () => {
    const boom = new Error("boom");
    const loader = delayed<string>([
      { error: boom, ms: 10 },
      { value: "ok", ms: 10 },
      { error: "string failure", ms: 10 },
    ]);
    const h = mount(loader, [1]);
    await advance(10);
    expect(h.state).toMatchObject({ data: null, error: boom, loading: false });
    await act(async () => {
      void h.state.reload();
    });
    expect(h.state.error).toBeNull();
    await advance(10);
    expect(h.state).toMatchObject({ data: "ok", error: null });
    await act(async () => {
      void h.state.reload({ silent: true });
    });
    await advance(10);
    expect(h.state.data).toBe("ok");
    expect(h.state.error).toBeInstanceOf(Error);
    expect(h.state.error?.message).toBe("string failure");
  });

  it("reload resolves after the load settles", async () => {
    const loader = delayed([{ value: 1, ms: 20 }]);
    const h = mount(loader, []);
    await advance(20);
    let done = false;
    await act(async () => {
      void h.state.reload().then(() => {
        done = true;
      });
    });
    expect(done).toBe(false);
    await advance(20);
    expect(done).toBe(true);
  });

  it("setData replaces the data locally", async () => {
    const loader = delayed([{ value: { n: 1 }, ms: 10 }]);
    const h = mount(loader, []);
    await advance(10);
    await act(async () => h.state.setData((d) => (d ? { n: d.n + 1 } : d)));
    expect(h.state.data).toEqual({ n: 2 });
  });

  describe("focus / visibility refetch", () => {
    it("refetches silently on window focus once the data is stale", async () => {
      const loader = delayed([
        { value: "one", ms: 10 },
        { value: "two", ms: 10 },
      ]);
      const h = mount(loader, [], { staleMs: 1000 });
      await advance(10);
      await fire(window, "focus");
      expect(loader).toHaveBeenCalledTimes(1); // still fresh
      await advance(1000);
      await fire(window, "focus");
      expect(loader).toHaveBeenCalledTimes(2);
      expect(h.state).toMatchObject({ data: "one", refreshing: true, loading: false });
      await advance(10);
      expect(h.state).toMatchObject({ data: "two", refreshing: false });
    });

    it("refetches when the tab becomes visible, not when it is hidden", async () => {
      const loader = delayed([{ value: "x", ms: 10 }]);
      mount(loader, [], { staleMs: 0 });
      await advance(10);
      setVisibility("hidden");
      await fire(document, "visibilitychange");
      expect(loader).toHaveBeenCalledTimes(1);
      setVisibility("visible");
      await fire(document, "visibilitychange");
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it("does not stack a refetch on top of a load in flight", async () => {
      const loader = delayed([{ value: "x", ms: 100 }]);
      mount(loader, [], { staleMs: 0 });
      await fire(window, "focus");
      await fire(document, "visibilitychange");
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it("can be switched off per event", async () => {
      const loader = delayed([{ value: "x", ms: 10 }]);
      mount(loader, [], { staleMs: 0, refetchOnFocus: false, refetchOnVisible: false });
      await advance(10);
      await fire(window, "focus");
      await fire(document, "visibilitychange");
      expect(loader).toHaveBeenCalledTimes(1);
    });

    it("retries after an error on focus (no successful load to be fresh)", async () => {
      const loader = delayed<string>([
        { error: new Error("offline"), ms: 10 },
        { value: "back", ms: 10 },
      ]);
      const h = mount(loader, [], { staleMs: 60_000 });
      await advance(10);
      expect(h.state.error?.message).toBe("offline");
      await fire(window, "focus");
      await advance(10);
      expect(h.state).toMatchObject({ data: "back", error: null });
    });

    it("defaults staleMs to 30 s", async () => {
      expect(DEFAULT_STALE_MS).toBe(30_000);
      const loader = delayed([{ value: "x", ms: 0 }]);
      mount(loader, []);
      await advance(0);
      await advance(29_999);
      await fire(window, "focus");
      expect(loader).toHaveBeenCalledTimes(1);
      await advance(1);
      await fire(window, "focus");
      expect(loader).toHaveBeenCalledTimes(2);
    });

    it("removes its listeners on unmount", async () => {
      const loader = delayed([{ value: "x", ms: 10 }]);
      mount(loader, [], { staleMs: 0 });
      await advance(10);
      act(() => root?.unmount());
      root = null;
      await fire(window, "focus");
      expect(loader).toHaveBeenCalledTimes(1);
    });
  });

  it("enabled: false loads nothing; enabling loads", async () => {
    const loader = delayed([{ value: "x", ms: 10 }]);
    const h = mount(loader, [], { enabled: false });
    expect(h.state.loading).toBe(false);
    await advance(10);
    await fire(window, "focus");
    await act(async () => {
      await h.state.reload();
    });
    expect(loader).not.toHaveBeenCalled();
    h.rerender({ options: { enabled: true } });
    expect(h.state.loading).toBe(true);
    await advance(10);
    expect(h.state.data).toBe("x");
  });

  it("an answer arriving after unmount is dropped without warnings", async () => {
    const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const loader = delayed([{ value: "late", ms: 100 }]);
    mount(loader, []);
    act(() => root?.unmount());
    root = null;
    await advance(100);
    expect(errors).not.toHaveBeenCalled();
    errors.mockRestore();
  });

  it("uses the latest loader without re-running on loader identity change", async () => {
    const first = delayed([{ value: "first", ms: 10 }]);
    const second = delayed([{ value: "second", ms: 10 }]);
    const h = mount<string>(first, [1]);
    await advance(10);
    h.rerender({ loader: second });
    expect(second).not.toHaveBeenCalled();
    await act(async () => {
      void h.state.reload();
    });
    await advance(10);
    expect(h.state.data).toBe("second");
  });
});
