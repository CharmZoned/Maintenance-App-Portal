/**
 * Pure helpers behind the admin v2 pricing screens: the composer's editable
 * draft (text the admin types) → the typed RPC inputs, the live preview, the
 * worker picker order, version diffs and the "scope carries money" check.
 *
 * Money is integer cents everywhere (`parseMoneyToCents`); rates are integer
 * basis points. Nothing here touches the network.
 */
import type { StaffMember } from "@/lib/data";
import {
  markupArgsFromMode,
  pricingPreviewFromForm,
  type AdminWorkflowView,
  type FlagTone,
  type MarkupMode,
  type PricingDisplay,
  type PricingDisplayError,
  type WorkflowPriceLine,
  type WorkflowPriceVersion,
} from "@/lib/maintenance-workflow";
import { formatCents, parseMoneyToCents } from "@/lib/money";
import { DEFAULT_BAND, DEFAULT_MARKUP_BPS, type PriceBand, type PriceLineKind } from "@/lib/pricing";

// ─────────────────────────────────────────────────────────────────────────────
// Line kinds the composer offers (tax is 0 in the MVP and never typed here)
// ─────────────────────────────────────────────────────────────────────────────

export const EDITABLE_LINE_KINDS = [
  "labor",
  "trip",
  "materials",
  "pass_through",
  "discount",
  "cancellation_fee",
] as const satisfies readonly PriceLineKind[];
export type EditableLineKind = (typeof EDITABLE_LINE_KINDS)[number];

export const LINE_KIND_LABEL: Record<PriceLineKind, string> = {
  labor: "Labor",
  trip: "Trip charge",
  materials: "Materials",
  pass_through: "Pass-through",
  tax: "Tax",
  discount: "Discount",
  cancellation_fee: "Cancellation fee",
};

export function isEditableKind(kind: string): kind is EditableLineKind {
  return (EDITABLE_LINE_KINDS as readonly string[]).includes(kind);
}

// ─────────────────────────────────────────────────────────────────────────────
// Draft
// ─────────────────────────────────────────────────────────────────────────────

export interface LineDraft {
  /** Stable React key. */
  key: string;
  kind: EditableLineKind;
  description: string;
  /** What the admin typed ("200", "$1,234.50"). */
  amount: string;
}

export type MarkupModeKey = "rule" | "percent" | "flat";

export interface PricingDraft {
  lines: LineDraft[];
  markupMode: MarkupModeKey;
  /** Percent text ("20", "16.5") for `percent`. */
  percent: string;
  /** Dollar text for `flat`. */
  flat: string;
  /** Optional landlord price override, dollar text ("" = none). */
  override: string;
}

let lineSeq = 0;
export function newLineKey(): string {
  lineSeq += 1;
  return `line-${lineSeq}`;
}

export function blankLine(kind: EditableLineKind = "labor"): LineDraft {
  return { key: newLineKey(), kind, description: "", amount: "" };
}

export function emptyDraft(): PricingDraft {
  return { lines: [blankLine("labor")], markupMode: "rule", percent: "", flat: "", override: "" };
}

/** Cents → the text an input shows ("200", "240.50"); never a "$". */
export function centsToInput(cents: number): string {
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const rem = abs % 100;
  return `${cents < 0 ? "-" : ""}${whole}${rem ? `.${String(rem).padStart(2, "0")}` : ""}`;
}

/** Basis points → percent text ("2000" → "20", "1650" → "16.5"). */
export function bpsToInput(bps: number): string {
  const whole = Math.floor(bps / 100);
  const frac = bps % 100;
  return frac ? `${whole}.${String(frac).padStart(2, "0").replace(/0$/, "")}` : String(whole);
}

/**
 * Percent text → integer basis points: "20" → 2000, "16.5" → 1650,
 * "16.67" → 1667. Null for blank / bad text, more than two decimals, or
 * outside 0–100%.
 */
export function parsePercentToBps(text: string): number | null {
  const t = text.trim().replace(/%$/, "").trim();
  const m = /^(\d{1,3})(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return null;
  const bps = Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0") || "0");
  return bps <= 10000 ? bps : null;
}

/** A draft from a stored version (re-offer, counter, change order): lines, markup and override. */
export function draftFromVersion(version: WorkflowPriceVersion | null | undefined): PricingDraft {
  if (!version) return emptyDraft();
  const lines: LineDraft[] = version.lines
    .filter((l) => isEditableKind(l.kind))
    .map((l) => ({
      key: newLineKey(),
      kind: l.kind as EditableLineKind,
      description: l.description ?? "",
      amount: centsToInput(l.amount_cents),
    }));
  // A version without lines (legacy) still carries its totals.
  if (version.lines.length === 0) {
    if (version.worker_comp_cents > 0) {
      lines.push({ key: newLineKey(), kind: "labor", description: "", amount: centsToInput(version.worker_comp_cents) });
    }
    if (version.materials_cents > 0) {
      lines.push({ key: newLineKey(), kind: "materials", description: "", amount: centsToInput(version.materials_cents) });
    }
  }
  if (lines.length === 0) lines.push(blankLine("labor"));
  const draft: PricingDraft = { lines, markupMode: "rule", percent: "", flat: "", override: "" };
  if (version.markup_source === "custom_flat" && version.markup_cents != null && !version.is_override) {
    draft.markupMode = "flat";
    draft.flat = centsToInput(version.markup_cents);
  } else if (version.markup_source === "override" || version.markup_source.startsWith("custom")) {
    if (version.markup_bps != null) {
      draft.markupMode = "percent";
      draft.percent = bpsToInput(version.markup_bps);
    }
  }
  if (version.is_override && version.landlord_price_cents != null) {
    draft.override = centsToInput(version.landlord_price_cents);
  }
  return draft;
}

export interface ParsedDraft {
  /** Every line that parsed (blank-amount lines left out). */
  lines: WorkflowPriceLine[];
  markup: MarkupMode;
  overrideCents: number | null;
  /** Field → message. Keys: `lines[i]`, `markup`, `override`, `lines`. */
  errors: Record<string, string>;
}

/** The typed inputs for a draft. `ruleBps` is the resolved rule's rate (for the preview only). */
export function parseDraft(draft: PricingDraft, ruleBps: number): ParsedDraft {
  const errors: Record<string, string> = {};
  const lines: WorkflowPriceLine[] = [];
  draft.lines.forEach((line, i) => {
    const text = line.amount.trim();
    if (!text) {
      errors[`lines[${i}]`] = "Enter an amount.";
      return;
    }
    const cents = parseMoneyToCents(text);
    if (cents === null) {
      errors[`lines[${i}]`] = "Enter an amount like 200 or 200.50.";
      return;
    }
    lines.push({ kind: line.kind, description: line.description.trim() || null, amount_cents: cents });
  });
  if (draft.lines.length === 0) errors.lines = "Add at least one cost line.";

  let markup: MarkupMode = { mode: "rule", bps: ruleBps };
  if (draft.markupMode === "percent") {
    const bps = parsePercentToBps(draft.percent);
    if (bps === null) errors.markup = "Enter a markup between 0 and 100%, e.g. 20 or 16.5.";
    else markup = { mode: "percent", bps };
  } else if (draft.markupMode === "flat") {
    const cents = parseMoneyToCents(draft.flat);
    if (cents === null) errors.markup = "Enter a flat markup in dollars, e.g. 40.";
    else markup = { mode: "flat", cents };
  }

  let overrideCents: number | null = null;
  if (draft.override.trim()) {
    overrideCents = parseMoneyToCents(draft.override);
    if (overrideCents === null) errors.override = "Enter the landlord price in dollars, e.g. 240.";
  }
  return { lines, markup, overrideCents, errors };
}

export function hasErrors(errors: Record<string, string>): boolean {
  return Object.keys(errors).length > 0;
}

/** Live preview for a parsed draft; an error when a line or the markup is not usable yet. */
export function previewDraft(
  parsed: ParsedDraft,
  band: PriceBand = DEFAULT_BAND,
): PricingDisplay | PricingDisplayError {
  if (hasErrors(parsed.errors)) {
    return { ok: false, error: "Fix the highlighted amounts to see the price." };
  }
  return pricingPreviewFromForm(parsed.lines, parsed.markup, parsed.overrideCents, band);
}

/** RPC markup args (`markupBps` / `markupFlatCents`, both null for the rule). */
export function markupArgsFor(parsed: ParsedDraft) {
  return markupArgsFromMode(parsed.markup);
}

// ─────────────────────────────────────────────────────────────────────────────
// Rule
// ─────────────────────────────────────────────────────────────────────────────

export function ruleOf(view: Pick<AdminWorkflowView, "markup_rule">): { bps: number; band: PriceBand; source: string } {
  const rule = view.markup_rule;
  if (!rule) return { bps: DEFAULT_MARKUP_BPS, band: DEFAULT_BAND, source: "default" };
  return { bps: rule.bps, band: { minBps: rule.min_bps, maxBps: rule.max_bps }, source: rule.source };
}

// ─────────────────────────────────────────────────────────────────────────────
// Scope text must not carry money to the other side
// ─────────────────────────────────────────────────────────────────────────────

/** True when scope text has a "$" or any digit (an amount could leak to the other side). */
export function scopeMentionsMoney(text: string): boolean {
  return /[$\d]/.test(text);
}

// ─────────────────────────────────────────────────────────────────────────────
// Worker picker
// ─────────────────────────────────────────────────────────────────────────────

export interface WorkerChoices {
  /** Active staff whose trades include the request category. */
  matching: StaffMember[];
  /** Everyone else who is active. */
  others: StaffMember[];
}

function byName(a: StaffMember, b: StaffMember): number {
  const an = `${a.last_name} ${a.first_name}`.toLowerCase();
  const bn = `${b.last_name} ${b.first_name}`.toLowerCase();
  return an < bn ? -1 : an > bn ? 1 : a.id - b.id;
}

/** Active staff, those whose trades match the category first (each group by name). */
export function workerChoices(staff: readonly StaffMember[], category: string | null | undefined): WorkerChoices {
  const active = staff.filter((s) => s.active !== false);
  const cat = (category ?? "").trim().toLowerCase();
  const matches = (s: StaffMember) => Boolean(cat) && (s.services ?? []).some((t) => t.trim().toLowerCase() === cat);
  return {
    matching: active.filter(matches).sort(byName),
    others: active.filter((s) => !matches(s)).sort(byName),
  };
}

export function staffName(s: Pick<StaffMember, "first_name" | "last_name"> | null | undefined): string {
  if (!s) return "";
  return [s.first_name, s.last_name].filter(Boolean).join(" ").trim();
}

// ─────────────────────────────────────────────────────────────────────────────
// Display helpers
// ─────────────────────────────────────────────────────────────────────────────

/** "$240.00" — composer and history figures line up with two decimals. */
export function money(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return "—";
  return formatCents(cents, "USD", { alwaysShowCents: true });
}

/** A legacy snapshot whose request had no worker price: profit figures are meaningless (plan §11). */
export function isCostUnknown(version: WorkflowPriceVersion): boolean {
  const explicit = (version as { cost_known?: boolean | null }).cost_known;
  if (explicit === false) return true;
  if (explicit === true) return false;
  // `cost_known` is not in the client schema yet; a legacy row with no flag is the documented signature.
  return version.kind === "legacy" && version.markup_flag === null;
}

/** Badge variant per flag tone (plan §11): neutral / soft hint / distinct highlight / red. */
export const FLAG_TONE_BADGE: Record<FlagTone, "neutral" | "info" | "warning" | "destructive"> = {
  neutral: "neutral",
  hint: "info",
  highlight: "warning",
  danger: "destructive",
};

/** The fields the history table compares between a version and the one before it. */
export const DIFF_FIELDS = ["worker_comp_cents", "landlord_price_cents", "effective_markup_bps", "margin_bps"] as const;
export type DiffField = (typeof DIFF_FIELDS)[number];

/** Which compared fields changed from `previous` (older) to `version`. */
export function versionDiff(
  version: WorkflowPriceVersion,
  previous: WorkflowPriceVersion | null | undefined,
): Set<DiffField> {
  const changed = new Set<DiffField>();
  if (!previous) return changed;
  for (const field of DIFF_FIELDS) {
    if (version[field] !== previous[field]) changed.add(field);
  }
  return changed;
}

// ─────────────────────────────────────────────────────────────────────────────
// Change orders and final costs
// ─────────────────────────────────────────────────────────────────────────────

/** Material threshold defaults (contract §0.3; the server's Settings decide). */
export const REAPPROVAL_MIN_CENTS = 10000;
export const REAPPROVAL_PCT_BPS = 1000;

/**
 * Whether a new landlord price would need landlord re-approval: more than
 * max($100, 10%) over the last approved price. A preview only; the server
 * decides with its own settings (and a category change is always material).
 */
export function isMaterialIncrease(newPriceCents: number, approvedPriceCents: number | null | undefined): boolean {
  if (approvedPriceCents === null || approvedPriceCents === undefined) return false;
  const pct = Math.floor((approvedPriceCents * REAPPROVAL_PCT_BPS) / 10000);
  const threshold = Math.max(REAPPROVAL_MIN_CENTS, pct);
  return newPriceCents - approvedPriceCents > threshold;
}

function totalByKind(version: WorkflowPriceVersion | null | undefined, kind: PriceLineKind): number {
  if (!version) return 0;
  return version.lines.filter((l) => l.kind === kind).reduce((sum, l) => sum + l.amount_cents, 0);
}

/**
 * The change-order draft: the approved version's lines with the worker delta
 * applied to labor and the materials delta to materials (never below $0).
 */
export function draftForChangeOrder(
  approved: WorkflowPriceVersion | null | undefined,
  workerDeltaCents: number,
  materialsDeltaCents: number,
): PricingDraft {
  const base = draftFromVersion(approved);
  const kept = base.lines.filter((l) => l.kind !== "labor" && l.kind !== "materials");
  const hasLines = Boolean(approved && approved.lines.length > 0);
  const approvedLabor = !approved ? 0 : hasLines ? totalByKind(approved, "labor") : approved.worker_comp_cents;
  const approvedMaterials = !approved ? 0 : hasLines ? totalByKind(approved, "materials") : approved.materials_cents;
  const labor = Math.max(0, approvedLabor + workerDeltaCents);
  const materials = Math.max(0, approvedMaterials + materialsDeltaCents);
  const lines: LineDraft[] = [{ key: newLineKey(), kind: "labor", description: "", amount: centsToInput(labor) }];
  if (materials > 0) lines.push({ key: newLineKey(), kind: "materials", description: "", amount: centsToInput(materials) });
  return { ...base, lines: [...lines, ...kept] };
}

export interface CostComparisonRow {
  kind: PriceLineKind;
  label: string;
  approvedCents: number;
  finalCents: number;
  varianceCents: number;
}

/** Per-kind totals of the approved vs the final version (only kinds either one has). */
export function compareCosts(
  approved: WorkflowPriceVersion | null | undefined,
  final: WorkflowPriceVersion | null | undefined,
): CostComparisonRow[] {
  const kinds: PriceLineKind[] = ["labor", "trip", "materials", "pass_through", "discount", "cancellation_fee", "tax"];
  const rows: CostComparisonRow[] = [];
  for (const kind of kinds) {
    const a = totalByKind(approved, kind);
    const f = totalByKind(final, kind);
    if (a === 0 && f === 0) continue;
    rows.push({ kind, label: LINE_KIND_LABEL[kind], approvedCents: a, finalCents: f, varianceCents: f - a });
  }
  return rows;
}

/** "+$40.00" / "−$12.50" / "$0.00" */
export function signedMoney(cents: number): string {
  if (cents === 0) return money(0);
  return `${cents > 0 ? "+" : "−"}${money(Math.abs(cents))}`;
}
