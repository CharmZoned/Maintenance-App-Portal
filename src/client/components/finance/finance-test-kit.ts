/**
 * Test kit for the finance component tests (happy-dom): a fake RPC client
 * behind the real `createFinanceApi` (so input checks, parsing and error
 * mapping are the real ones), a mount helper, and DOM helpers.
 * Not a test file itself (no `.test.ts` suffix).
 */
import { act, createElement, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createFinanceApi, type FinanceApi, type FinanceRpcResponse } from "@/lib/finance";
import type { PostgrestErrorLike } from "@/lib/workflow-errors";
import { FinanceApiContext } from "./finance-api-context";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export type Handler = (args: Record<string, unknown>) => FinanceRpcResponse | Promise<FinanceRpcResponse>;

export interface FakeFinance {
  api: FinanceApi;
  calls: Array<{ fn: string; args: Record<string, unknown> }>;
  on: (fn: string, handler: Handler) => void;
}

export const ok = (data: unknown): FinanceRpcResponse => ({ data, error: null, status: 200 });
export const fail = (error: PostgrestErrorLike, status = 400): FinanceRpcResponse => ({ data: null, error, status });

export function envelope(result: Record<string, unknown>, requestId = 12) {
  return { request_id: requestId, row_version: 9, work_stage: "closed", result };
}

export function fakeFinance(): FakeFinance {
  const handlers = new Map<string, Handler>();
  const calls: FakeFinance["calls"] = [];
  const client = {
    rpc(fn: string, args?: Record<string, unknown>) {
      calls.push({ fn, args: args ?? {} });
      const handler = handlers.get(fn);
      if (!handler) return Promise.resolve(fail({ code: "PGRST202", message: `no handler for ${fn}` }, 404));
      return Promise.resolve(handler(args ?? {}));
    },
  };
  return {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    api: createFinanceApi(client as any),
    calls,
    on: (fn, handler) => handlers.set(fn, handler),
  };
}

export async function settle() {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

export interface Mounted {
  host: HTMLDivElement;
  root: Root;
  rerender: (el: ReactElement) => Promise<void>;
  unmount: () => void;
}

export async function mount(fake: FakeFinance, el: ReactElement): Promise<Mounted> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const wrap = (e: ReactElement) => createElement(FinanceApiContext.Provider, { value: fake.api }, e);
  await act(async () => root.render(wrap(el)));
  await settle();
  return {
    host,
    root,
    async rerender(e) {
      await act(async () => root.render(wrap(e)));
      await settle();
    },
    unmount() {
      act(() => root.unmount());
      host.remove();
      document.body.innerHTML = "";
    },
  };
}

export function text(scope: ParentNode = document.body): string {
  return (scope as HTMLElement).textContent?.replace(/\s+/g, " ") ?? "";
}

export function button(name: string | RegExp, scope: ParentNode = document): HTMLButtonElement {
  const all = [...scope.querySelectorAll("button")];
  const match = all.find((el) => {
    const label = el.textContent?.trim() ?? "";
    const aria = el.getAttribute("aria-label") ?? "";
    return typeof name === "string" ? label === name || aria === name : name.test(label) || name.test(aria);
  });
  if (!match) throw new Error(`button "${String(name)}" missing; have: ${all.map((b) => b.textContent?.trim()).join(" | ")}`);
  return match;
}

export function hasButton(name: string, scope: ParentNode = document): boolean {
  return [...scope.querySelectorAll("button")].some((el) => el.textContent?.trim() === name);
}

export async function click(name: string | RegExp, scope?: ParentNode) {
  const b = button(name, scope);
  await act(async () => {
    b.click();
  });
  await settle();
}

export async function type(selector: string, value: string) {
  const el = document.querySelector<HTMLInputElement | HTMLTextAreaElement>(selector);
  if (!el) throw new Error(`field ${selector} missing`);
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, "value")?.set;
  await act(async () => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

export async function choose(selector: string, value: string) {
  const el = document.querySelector<HTMLSelectElement>(selector);
  if (!el) throw new Error(`select ${selector} missing`);
  await act(async () => {
    el.value = value;
    el.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

export function lastCall(fake: FakeFinance, fn: string) {
  const calls = fake.calls.filter((c) => c.fn === fn);
  return calls[calls.length - 1];
}

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
