/**
 * Test helpers shared by the v2 panel tests (happy-dom). Not imported by app code.
 */
import { act, type ReactElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import type {
  LandlordWorkflowView,
  TenantWorkflowView,
  WorkerWorkflowView,
} from "@/lib/maintenance-workflow";
import type { WorkOrder } from "@/types";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

/** Monday 30 Nov 2026, 10:00 local. */
export const NOW = new Date(2026, 10, 30, 10, 0, 0);

export function at(daysFromNow: number, hour: number, minute = 0): string {
  return new Date(2026, 10, 30 + daysFromNow, hour, minute).toISOString();
}

export function workOrder(partial: Partial<WorkOrder> = {}): WorkOrder {
  return {
    id: 10,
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
    created_at: "2026-11-28T14:12:00.000Z",
    property_name: "Maple Court",
    unit_name: "1A",
    ...partial,
  };
}

const common = {
  request_id: 10,
  workflow_version: 2 as const,
  row_version: 7,
  hold_kind: null,
  is_emergency: false,
  visit: null,
};

export function workerView(partial: Partial<WorkerWorkflowView> = {}): WorkerWorkflowView {
  return {
    ...common,
    viewer_role: "worker",
    work_stage: "reviewing",
    my_action: "respond_offer",
    waiting_on: null,
    my_offer: {
      offer_id: 55,
      status: "open",
      worker_amount_cents: 12000,
      expires_at: at(0, 15),
      scope_text: "Replace the faucet cartridge.",
      events: [{ kind: "offer", worker_amount_cents: 12000, reason: null, actor_role: "admin", created_at: at(0, 9) }],
    },
    my_change_orders: [],
    authorized: false,
    ...partial,
  };
}

export function landlordView(partial: Partial<LandlordWorkflowView> = {}): LandlordWorkflowView {
  return {
    ...common,
    viewer_role: "landlord",
    work_stage: "reviewing",
    my_action: "approve_price",
    waiting_on: null,
    my_approval: {
      approval_id: 77,
      status: "pending",
      kind: "initial",
      landlord_price_cents: 24000,
      previous_approved_cents: null,
      scope_text: "Replace the kitchen faucet cartridge.",
      expires_at: at(1, 16),
    },
    approved_price_cents: null,
    ...partial,
  };
}

export function tenantView(partial: Partial<TenantWorkflowView> = {}): TenantWorkflowView {
  return {
    ...common,
    viewer_role: "tenant",
    work_stage: "reviewing",
    my_action: null,
    waiting_on: "office",
    ...partial,
  };
}

export function envelope(stage = "reviewing") {
  return { request_id: 10, row_version: 8, work_stage: stage, result: {} } as never;
}

// ── DOM driving ────────────────────────────────────────────────────

let root: Root | null = null;
let host: HTMLDivElement | null = null;

export async function settle() {
  for (let i = 0; i < 4; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

export async function render(el: ReactElement): Promise<HTMLDivElement> {
  if (!host) {
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
  }
  await act(async () => root!.render(el));
  await settle();
  return host;
}

export function cleanup() {
  if (root) act(() => root!.unmount());
  root = null;
  host?.remove();
  host = null;
  document.body.innerHTML = "";
}

/** Everything on screen: the page plus open dialogs (portals). */
export function markup(): string {
  return document.body.innerHTML;
}

export function text(): string {
  return document.body.textContent ?? "";
}

export function buttons(): string[] {
  return [...document.querySelectorAll("button")].map((b) => b.textContent?.trim() ?? "");
}

export function findButton(name: string | RegExp): HTMLButtonElement {
  const match = [...document.querySelectorAll("button")].find((el) => {
    const t = el.textContent?.trim() ?? "";
    return typeof name === "string" ? t === name || el.getAttribute("aria-label") === name : name.test(t);
  });
  if (!match) throw new Error(`button "${String(name)}" missing; have: ${buttons().join(" | ")}`);
  return match;
}

export function hasButton(name: string | RegExp): boolean {
  try {
    findButton(name);
    return true;
  } catch {
    return false;
  }
}

export async function press(el: HTMLElement) {
  await act(async () => {
    el.click();
  });
  await settle();
}

export async function click(name: string | RegExp) {
  const button = findButton(name);
  await act(async () => {
    button.click();
  });
  await settle();
}

/** The input / textarea whose <label> reads `label` (an "(optional)" suffix is ignored). */
export function field(label: string): HTMLInputElement | HTMLTextAreaElement {
  const el = [...document.querySelectorAll("label")].find(
    (l) => (l.textContent ?? "").replace("(optional)", "").trim() === label,
  );
  const id = el?.getAttribute("for");
  const input = id ? document.getElementById(id) : null;
  if (!input) throw new Error(`field "${label}" missing`);
  return input as HTMLInputElement;
}

export async function type(target: string | HTMLInputElement | HTMLTextAreaElement, value: string) {
  const el = typeof target === "string" ? field(target) : target;
  const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el) as object, "value")?.set;
  await act(async () => {
    setter?.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

/** Every "$…" figure on screen, e.g. ["$120", "$150.50"]. */
export function dollarFigures(source = text()): string[] {
  return [...source.matchAll(/-?\$[\d,]+(?:\.\d{2})?/g)].map((m) => m[0]);
}
