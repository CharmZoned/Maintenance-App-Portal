/**
 * A stored price version's figures in the same shape as the live preview
 * (worker gets / landlord price / gross profit, markup and margin labelled
 * separately, flag chip), and the lookups the sections share.
 */
import {
  formatBps,
  MARKUP_FLAG_LABEL,
  MARKUP_FLAG_TONE,
  type AdminWorkflowView,
  type PricingDisplay,
  type WorkflowAdminOffer,
  type WorkflowPriceVersion,
} from "@/lib/maintenance-workflow";
import { money } from "./pricing-draft";

/** A stored version as a preview model (so it renders through `PricingPreview`). */
export function displayFromVersion(v: WorkflowPriceVersion): PricingDisplay | null {
  if (v.landlord_price_cents === null || v.gross_profit_cents === null || v.markup_flag === null) return null;
  const markupCents = v.markup_cents ?? 0;
  const preview = {
    worker_comp: v.worker_comp_cents,
    materials: v.materials_cents,
    pass_through: v.pass_through_cents,
    fee: v.fee_cents,
    discount: v.discount_cents,
    tax: v.tax_cents,
    cost: v.cost_cents,
    markup_base: v.markup_base_cents,
    markup_cents: markupCents,
    landlord_price: v.landlord_price_cents,
    gross_profit: v.gross_profit_cents,
    margin_bps: v.margin_bps,
    effective_markup_cents: markupCents - v.discount_cents,
    effective_markup_bps: v.effective_markup_bps,
    is_override: v.is_override,
    markup_flag: v.markup_flag,
  };
  return {
    ok: true,
    preview,
    priceCents: v.landlord_price_cents,
    price: money(v.landlord_price_cents),
    profitCents: v.gross_profit_cents,
    profit: money(v.gross_profit_cents),
    workerComp: money(v.worker_comp_cents),
    cost: money(v.cost_cents),
    marginBps: v.margin_bps,
    margin: formatBps(v.margin_bps),
    effectiveMarkupBps: v.effective_markup_bps,
    effectiveMarkup: formatBps(v.effective_markup_bps),
    isOverride: v.is_override,
    flag: { code: v.markup_flag, tone: MARKUP_FLAG_TONE[v.markup_flag], label: MARKUP_FLAG_LABEL[v.markup_flag] },
  };
}

export function versionById(view: Pick<AdminWorkflowView, "versions">, id: number | null | undefined) {
  if (id === null || id === undefined) return null;
  return view.versions.find((v) => v.id === id) ?? null;
}

function newestFirst<T extends { id: number; created_at: string }>(rows: readonly T[]): T[] {
  return [...rows].sort((a, b) => {
    const at = Date.parse(a.created_at);
    const bt = Date.parse(b.created_at);
    if (!Number.isNaN(at) && !Number.isNaN(bt) && at !== bt) return bt - at;
    return b.id - a.id;
  });
}

/** The newest offer, optionally only with one of `statuses`. */
export function latestOffer(
  view: Pick<AdminWorkflowView, "offers">,
  statuses?: readonly WorkflowAdminOffer["status"][],
): WorkflowAdminOffer | null {
  const rows = newestFirst(view.offers);
  return (statuses ? rows.find((o) => statuses.includes(o.status)) : rows[0]) ?? null;
}

export function latestApproval<S extends AdminWorkflowView["approvals"][number]["status"]>(
  view: Pick<AdminWorkflowView, "approvals">,
  statuses: readonly S[],
) {
  return newestFirst(view.approvals).find((a) => (statuses as readonly string[]).includes(a.status)) ?? null;
}

/** The newest offer event of a kind (counter amount, decline reason, the worker's question). */
export function lastEvent(offer: WorkflowAdminOffer | null, kind: WorkflowAdminOffer["events"][number]["kind"]) {
  if (!offer) return null;
  const events = offer.events.filter((e) => e.kind === kind);
  return events.length ? events[events.length - 1] : null;
}

/** The current version, else the newest one. */
export function currentVersion(view: Pick<AdminWorkflowView, "versions" | "current_version_id">) {
  return versionById(view, view.current_version_id) ?? view.versions[0] ?? null;
}
