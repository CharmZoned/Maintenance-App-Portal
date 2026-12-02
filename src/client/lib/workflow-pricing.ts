/**
 * Maintenance workflow v2: admin pricing composer preview model (plan §11).
 */
import type { MarkupFlag } from "../types.supabase";
import { formatCents } from "./money";
import {
  computePricePreview,
  DEFAULT_BAND,
  PriceInputError,
  type MarkupChoice,
  type PriceBand,
  type PriceLineKind,
  type PricePreview,
} from "./pricing";

/** A price line as `p_lines` takes it (contract §3 `mr_create_offer`). */
export interface WorkflowPriceLine {
  kind: PriceLineKind;
  description?: string | null;
  amount_cents: number;
  markup_applies?: boolean | null;
}

/**
 * How the composer sets markup:
 * - `percent`: a custom rate (sent as `p_markup_bps`);
 * - `flat`: a custom amount (sent as `p_markup_flat_cents`);
 * - `rule`: the resolved rule applies (both sent as NULL); `bps` is the
 *   rule's rate, for the preview only.
 */
export type MarkupMode =
  | { mode: "percent"; bps: number }
  | { mode: "flat"; cents: number }
  | { mode: "rule"; bps: number };

/** The RPC markup args for a composer markup mode. */
export function markupArgsFromMode(mode: MarkupMode): { markupBps: number | null; markupFlatCents: number | null } {
  switch (mode.mode) {
    case "percent":
      return { markupBps: mode.bps, markupFlatCents: null };
    case "flat":
      return { markupBps: null, markupFlatCents: mode.cents };
    case "rule":
      return { markupBps: null, markupFlatCents: null };
  }
}

/** Colour token per markup flag (plan §11: neutral in band, hint outside, highlight above 35%, red below cost). */
export type FlagTone = "neutral" | "hint" | "highlight" | "danger";

export const MARKUP_FLAG_TONE: Record<MarkupFlag, FlagTone> = {
  in_band: "neutral",
  out_of_band: "hint",
  above_35: "highlight",
  below_cost: "danger",
};

export const MARKUP_FLAG_LABEL: Record<MarkupFlag, string> = {
  in_band: "In normal range",
  out_of_band: "Outside normal range",
  above_35: "Above 35%",
  below_cost: "Below cost",
};

/** "20%", "16.67%", "16.5%", "-5%"; `—` for null (zero base / zero price). Exact: integer arithmetic only. */
export function formatBps(bps: number | null): string {
  if (bps === null) return "—";
  const negative = bps < 0;
  const abs = Math.abs(bps);
  const whole = Math.floor(abs / 100);
  const frac = abs % 100;
  const fracText = frac === 0 ? "" : `.${String(frac).padStart(2, "0").replace(/0$/, "")}`;
  return `${negative ? "-" : ""}${whole}${fracText}%`;
}

export interface PricingDisplay {
  ok: true;
  preview: PricePreview;
  priceCents: number;
  /** "$240.00" (always two decimals, for the composer's aligned figures). */
  price: string;
  profitCents: number;
  profit: string;
  workerComp: string;
  cost: string;
  marginBps: number | null;
  /** "16.67%" or "—" */
  margin: string;
  effectiveMarkupBps: number | null;
  /** "20%" or "—" */
  effectiveMarkup: string;
  isOverride: boolean;
  flag: { code: MarkupFlag; tone: FlagTone; label: string };
}

export interface PricingDisplayError {
  ok: false;
  /** A readable message for the composer (the same checks the database makes, 22023). */
  error: string;
}

/**
 * The admin composer's live price model. Never throws on bad input while the
 * admin is typing: invalid lines or markup come back as `{ ok: false, error }`.
 */
export function pricingPreviewFromForm(
  lines: readonly WorkflowPriceLine[],
  markupMode: MarkupMode,
  overrideCents?: number | null,
  band: PriceBand = DEFAULT_BAND,
): PricingDisplay | PricingDisplayError {
  const markup: MarkupChoice = markupMode.mode === "flat" ? { markupFlatCents: markupMode.cents } : { markupBps: markupMode.bps };
  let preview: PricePreview;
  try {
    preview = computePricePreview(lines, markup, overrideCents ?? null, band);
  } catch (error) {
    if (error instanceof PriceInputError || error instanceof RangeError) return { ok: false, error: error.message };
    throw error;
  }
  const money = (cents: number) => formatCents(cents, "USD", { alwaysShowCents: true });
  return {
    ok: true,
    preview,
    priceCents: preview.landlord_price,
    price: money(preview.landlord_price),
    profitCents: preview.gross_profit,
    profit: money(preview.gross_profit),
    workerComp: money(preview.worker_comp),
    cost: money(preview.cost),
    marginBps: preview.margin_bps,
    margin: formatBps(preview.margin_bps),
    effectiveMarkupBps: preview.effective_markup_bps,
    effectiveMarkup: formatBps(preview.effective_markup_bps),
    isOverride: preview.is_override,
    flag: {
      code: preview.markup_flag,
      tone: MARKUP_FLAG_TONE[preview.markup_flag],
      label: MARKUP_FLAG_LABEL[preview.markup_flag],
    },
  };
}
