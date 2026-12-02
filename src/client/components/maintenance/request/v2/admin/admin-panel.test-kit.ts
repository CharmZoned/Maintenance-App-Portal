/**
 * Test kit for the admin v2 panel tests (happy-dom): fixtures, a fake RPC
 * client behind the real `createWorkflowApi` (so input checks, envelope
 * parsing and error mapping are the real ones), and DOM helpers.
 * Not a test file itself (no `.test.ts` suffix).
 */
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { vi } from "vitest";
import type { StaffMember } from "@/lib/data";
import {
  createWorkflowApi,
  type AdminWorkflowView,
  type PostgrestErrorLike,
  type RpcResponse,
  type WorkflowAdminApproval,
  type WorkflowAdminChangeOrder,
  type WorkflowAdminOffer,
  type WorkflowPriceVersion,
} from "@/lib/maintenance-workflow";
import type { WorkOrder } from "@/types";
import { WorkflowApiContext } from "./admin-action";
import { AdminWorkflowPanel } from "./admin-workflow-panel";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// ── Fixtures ────────────────────────────────────────────────────────────────

export function order(partial: Partial<WorkOrder> = {}): WorkOrder {
  return {
    id: 12,
    title: "Kitchen faucet leaking",
    property_id: 1,
    unit_id: 1,
    tenant_id: 1,
    vendor_id: null,
    description: "Drips constantly.",
    category: "Plumbing",
    priority: "high",
    status: "open",
    permission_to_enter: true,
    assigned_staff_id: null,
    request_number: "MR-001000",
    scheduled_at: null,
    completed_at: null,
    worker_price: null,
    landlord_price: null,
    notes: null,
    created_at: "2026-11-30T14:00:00.000Z",
    property_name: "Maple Court",
    unit_name: "1A",
    ...partial,
  };
}

export const staff: StaffMember[] = [
  { id: 4, first_name: "Sam", last_name: "Fixit", email: "sam@x.test", job_title: null, gets_request_alerts: false, services: ["Plumbing"], active: true },
  { id: 5, first_name: "Ada", last_name: "Bell", email: "ada@x.test", job_title: null, gets_request_alerts: false, services: ["Electrical"], active: true },
  { id: 6, first_name: "Old", last_name: "Hand", email: "old@x.test", job_title: null, gets_request_alerts: false, services: ["Plumbing"], active: false },
];

export function version(partial: Partial<WorkflowPriceVersion> = {}): WorkflowPriceVersion {
  return {
    id: 31,
    request_id: 12,
    version_no: 1,
    kind: "initial",
    status: "proposed",
    currency: "USD",
    worker_comp_cents: 20000,
    materials_cents: 0,
    pass_through_cents: 0,
    fee_cents: 0,
    discount_cents: 0,
    tax_cents: 0,
    markup_base_cents: 20000,
    cost_cents: 20000,
    markup_bps: 2000,
    markup_source: "custom",
    markup_cents: 4000,
    landlord_price_cents: 24000,
    is_override: false,
    markup_flag: "in_band",
    gross_profit_cents: 4000,
    created_at: "2026-11-30T15:00:00.000Z",
    lines: [{ kind: "labor", description: null, amount_cents: 20000 }],
    margin_bps: 1667,
    effective_markup_bps: 2000,
    scope_text_worker: "Replace the cartridge",
    scope_text_landlord: "Repair kitchen faucet",
    ...partial,
  };
}

export function offer(partial: Partial<WorkflowAdminOffer> = {}): WorkflowAdminOffer {
  return {
    id: 41,
    price_version_id: 31,
    staff_id: 4,
    worker_amount_cents: 20000,
    status: "open",
    expires_at: null,
    created_at: "2026-11-30T15:00:00.000Z",
    events: [],
    ...partial,
  };
}

export function approval(partial: Partial<WorkflowAdminApproval> = {}): WorkflowAdminApproval {
  return {
    id: 51,
    price_version_id: 31,
    landlord_price_cents: 24000,
    status: "pending",
    expires_at: null,
    created_at: "2026-11-30T16:00:00.000Z",
    ...partial,
  };
}

export function changeOrder(partial: Partial<WorkflowAdminChangeOrder> = {}): WorkflowAdminChangeOrder {
  return {
    id: 61,
    scope_change: "Replace the shut-off valve too",
    worker_delta_cents: 5000,
    materials_delta_cents: 3000,
    reason: "Valve is seized",
    status: "proposed",
    requested_by_role: "worker",
    created_at: "2026-12-01T10:00:00.000Z",
    ...partial,
  };
}

export function view(partial: Partial<AdminWorkflowView> = {}): AdminWorkflowView {
  return {
    request_id: 12,
    workflow_version: 2,
    work_stage: "reviewing",
    row_version: 7,
    viewer_role: "admin",
    my_action: "price_and_offer",
    waiting_on: "office",
    hold_kind: null,
    is_emergency: false,
    visit: null,
    current_version_id: null,
    approved_version_id: null,
    info_requested_from: null,
    emergency: null,
    versions: [],
    offers: [],
    approvals: [],
    change_orders: [],
    events: [],
    markup_rule: { bps: 1500, min_bps: 1000, max_bps: 2000, source: "default" },
    ...partial,
  };
}

// ── Fake RPC client ─────────────────────────────────────────────────────────

export type Reply = RpcResponse | ((args: Record<string, unknown>) => RpcResponse);

export interface FakeServer {
  calls: { fn: string; args: Record<string, unknown> }[];
  /** Replies per RPC name, used in order; the last one repeats. */
  replies: Map<string, Reply[]>;
  reply(fn: string, ...replies: Reply[]): void;
  api: ReturnType<typeof createWorkflowApi>;
}

export const ok = (result: unknown = {}, rowVersion = 8, stage = "reviewing"): RpcResponse => ({
  data: { request_id: 12, row_version: rowVersion, work_stage: stage, result },
  error: null,
  status: 200,
});
export const okData = (data: unknown): RpcResponse => ({ data, error: null, status: 200 });
export const fail = (error: PostgrestErrorLike): RpcResponse => ({ data: null, error, status: 400 });
export const SUPERSEDED = fail({ code: "P0001", hint: "SUPERSEDED", message: "stale" });

export function fakeServer(): FakeServer {
  const server: FakeServer = {
    calls: [],
    replies: new Map(),
    reply(fn, ...replies) {
      server.replies.set(fn, replies);
    },
    api: undefined as never,
  };
  server.api = createWorkflowApi({
    rpc: async (fn: string, args: Record<string, unknown> = {}) => {
      server.calls.push({ fn, args });
      const queue = server.replies.get(fn);
      if (!queue || queue.length === 0) return ok();
      const next = queue.length > 1 ? queue.shift()! : queue[0];
      return typeof next === "function" ? next(args) : next;
    },
  });
  return server;
}

// ── DOM ─────────────────────────────────────────────────────────────────────

export interface Mounted {
  host: HTMLDivElement;
  root: Root;
  onChanged: ReturnType<typeof vi.fn>;
  rerender: (v: AdminWorkflowView, o?: WorkOrder) => Promise<void>;
  unmount: () => void;
}

export async function settle() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

export async function mountPanel(server: FakeServer, v: AdminWorkflowView, o: WorkOrder = order()): Promise<Mounted> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  const onChanged = vi.fn(async () => undefined);
  const render = (vv: AdminWorkflowView, oo: WorkOrder) =>
    createElement(
      WorkflowApiContext.Provider,
      { value: server.api },
      createElement(AdminWorkflowPanel, { requestId: 12, order: oo, view: vv, onChanged, staff }),
    );
  await act(async () => root.render(render(v, o)));
  await settle();
  return {
    host,
    root,
    onChanged,
    async rerender(vv, oo = o) {
      await act(async () => root.render(render(vv, oo)));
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

export function dialogNode(): HTMLElement {
  const node = document.querySelector<HTMLElement>('[role="dialog"], [role="alertdialog"]');
  if (!node) throw new Error("no open dialog");
  return node;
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

/** Click the radio inside a ChoiceGroup by its visible label. */
export async function pickChoice(label: string) {
  const radio = [...document.querySelectorAll<HTMLInputElement>('input[type="radio"]')].find((r) =>
    r.closest("label")?.textContent?.includes(label),
  );
  if (!radio) throw new Error(`choice "${label}" missing`);
  await act(async () => {
    radio.click();
  });
}

export function figure(prefix: string, name: "worker" | "price" | "profit" | "rates"): string {
  const el = document.querySelector(`[data-testid="${prefix}-preview"] [data-figure="${name}"]`);
  if (!el) throw new Error(`figure ${prefix}/${name} missing`);
  return el.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

export function flagTone(prefix: string): string | null {
  return document.querySelector(`[data-testid="${prefix}-preview"] [data-tone]`)?.getAttribute("data-tone") ?? null;
}

export function lastCall(server: FakeServer, fn?: string) {
  const calls = fn ? server.calls.filter((c) => c.fn === fn) : server.calls;
  return calls[calls.length - 1];
}
