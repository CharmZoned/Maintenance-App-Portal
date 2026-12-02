/**
 * Live price preview for the admin offer composer (plan §11).
 *
 * This mirrors `private.compute_maintenance_price` as last defined in
 * supabase/migrations/20261202110200_w1_markup_flag_definition.sql (which replaced the
 * first version in 20261202100100_w1_pricing_fn.sql: one effective markup,
 * markup_cents − discount, for every mode) exactly: same inputs,
 * same validation, same integer arithmetic, same output fields (snake_case, as
 * the `preview_maintenance_price` RPC returns them). It is for preview only —
 * every stored price is computed by the database. A parity test
 * (tests/requirements/w1-pricing-parity.test.ts) runs hundreds of cases through
 * both and requires identical results.
 *
 * Units: integer cents and basis points (2000 = 20.00%). Never floats.
 *
 *   worker_comp    = Σ labor + trip
 *   cost           = worker_comp + materials + pass_through
 *   markup_base    = Σ lines with markup_applies (labor/trip/materials only)
 *   markup_cents   = (markup_base × bps + 5000) / 10000 (one half-up rounding)
 *                    | the flat amount | 0
 *   landlord_price = cost + markup + fee − discount + tax, or the override
 *                    (then markup_cents is the markup the override implies)
 *   gross_profit   = landlord_price − tax − cost
 *   margin_bps     = gross_profit / (landlord_price − tax), half away from zero
 *   effective_markup_cents = markup_cents − discount (fees and tax are not markup)
 *   effective_markup_bps   = effective_markup_cents / markup_base, half away from zero
 *   markup_flag    below_cost (gross_profit < 0) | above_35 (rate > 3500) |
 *                  in_band (band_min ≤ rate ≤ band_max) | out_of_band; on a zero
 *                  base: 0 → in_band, > 0 → above_35, < 0 → below_cost
 */
import type { MarkupFlag } from "../types.supabase";
import { applyMarkupBps, sumCents } from "./money";

export type { MarkupFlag };

export const PRICE_LINE_KINDS = [
  "labor",
  "trip",
  "materials",
  "pass_through",
  "tax",
  "discount",
  "cancellation_fee",
] as const;

export type PriceLineKind = (typeof PRICE_LINE_KINDS)[number];

/** Kinds that may carry markup (default: marked up). The rest never are. */
const MARKUP_KINDS: ReadonlySet<string> = new Set(["labor", "trip", "materials"]);

export interface PriceLineInput {
  kind: PriceLineKind;
  amount_cents: number;
  /** Defaults to true for labor/trip/materials; must be false (or absent) for the other kinds. */
  markup_applies?: boolean | null;
  description?: string | null;
}

/** A percentage in basis points, a flat amount in cents, or none (legacy snapshots). */
export type MarkupChoice = { markupBps: number } | { markupFlatCents: number } | null;

export interface PriceBand {
  minBps: number;
  maxBps: number;
}

/** The owner's normal band (decision 2026-12-01): 10–20%. */
export const DEFAULT_BAND: PriceBand = { minBps: 1000, maxBps: 2000 };
/** Default markup when no rule says otherwise: 15%. */
export const DEFAULT_MARKUP_BPS = 1500;
/** Above this rate the admin UI highlights the price (35%). */
export const HIGH_MARKUP_BPS = 3500;
/** Largest amount, total or price the pricing function accepts: $1,000,000,000.00. */
export const MAX_PRICE_CENTS = 100_000_000_000;
export const MAX_PRICE_LINES = 200;

export interface PricePreview {
  worker_comp: number;
  materials: number;
  pass_through: number;
  fee: number;
  discount: number;
  tax: number;
  cost: number;
  markup_base: number;
  markup_cents: number;
  landlord_price: number;
  gross_profit: number;
  /** NULL when landlord_price − tax is 0. */
  margin_bps: number | null;
  /** markup_cents − discount: what the landlord pays over cost (fees and tax are not markup). */
  effective_markup_cents: number;
  /** effective_markup_cents / markup_base in bps (half away from zero); NULL when the base is 0. */
  effective_markup_bps: number | null;
  is_override: boolean;
  markup_flag: MarkupFlag;
}

/** Bad input; the database raises SQLSTATE 22023 for the same cases. */
export class PriceInputError extends RangeError {
  readonly code = "22023";
  constructor(message: string) {
    super(message);
    this.name = "PriceInputError";
  }
}

function fail(message: string): never {
  throw new PriceInputError(message);
}

function isWholeCents(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= max;
}

/** n / d rounded half away from zero, exactly (BigInt; n·10000 can pass 2^53). */
function ratioBps(numerator: number, denominator: number): number {
  let num = BigInt(numerator) * 10000n;
  let den = BigInt(denominator);
  if (den < 0n) {
    num = -num;
    den = -den;
  }
  const abs = num < 0n ? -num : num;
  const q = (2n * abs + den) / (2n * den);
  return Number(num < 0n ? -q : q);
}

export function computePricePreview(
  lines: readonly PriceLineInput[],
  markup: MarkupChoice,
  overrideCents?: number | null,
  band: PriceBand = DEFAULT_BAND,
): PricePreview {
  if (!Array.isArray(lines)) fail("Price lines must be a JSON array");
  if (lines.length > MAX_PRICE_LINES) fail(`A price has at most ${MAX_PRICE_LINES} lines`);

  const bps = markup && "markupBps" in markup ? (markup.markupBps ?? null) : null;
  const flat = markup && "markupFlatCents" in markup ? (markup.markupFlatCents ?? null) : null;
  if (bps != null && flat != null) fail("Give a markup percentage or a flat markup, not both");
  if (bps != null && !(Number.isInteger(bps) && bps >= 0 && bps <= 10000)) {
    fail("Markup must be between 0% and 100% (0 to 10000 basis points)");
  }
  if (flat != null && !isWholeCents(flat, MAX_PRICE_CENTS)) {
    fail("A flat markup must be between $0 and $1,000,000,000");
  }
  const override = overrideCents ?? null;
  if (override != null && !isWholeCents(override, MAX_PRICE_CENTS)) {
    fail("A landlord price must be between $0 and $1,000,000,000");
  }
  if (
    !Number.isInteger(band.minBps) ||
    !Number.isInteger(band.maxBps) ||
    band.minBps < 0 ||
    band.maxBps > 10000 ||
    band.minBps > band.maxBps
  ) {
    fail("The markup band must satisfy 0 <= min <= max <= 10000 basis points");
  }

  const sums: Record<"worker" | "materials" | "pass" | "fee" | "discount" | "tax" | "base", number[]> = {
    worker: [],
    materials: [],
    pass: [],
    fee: [],
    discount: [],
    tax: [],
    base: [],
  };

  for (const line of lines as readonly unknown[]) {
    if (typeof line !== "object" || line === null || Array.isArray(line)) fail("Each price line must be an object");
    const { kind, amount_cents: amount, markup_applies: appliesRaw } = line as Record<string, unknown>;
    if (typeof kind !== "string") fail("Each price line needs a kind");
    if (typeof amount !== "number" || !Number.isFinite(amount)) fail("Each price line needs amount_cents as a number");
    if (!Number.isInteger(amount)) fail("amount_cents must be a whole number of cents");
    if (amount < 0 || amount > MAX_PRICE_CENTS) fail("amount_cents must be between 0 and 100000000000");
    if (appliesRaw != null && typeof appliesRaw !== "boolean") fail("markup_applies must be true or false");
    let applies = appliesRaw ?? null;

    switch (kind) {
      case "labor":
      case "trip":
        sums.worker.push(amount);
        break;
      case "materials":
        sums.materials.push(amount);
        break;
      case "pass_through":
      case "tax":
      case "discount":
      case "cancellation_fee":
        if (applies) fail(`A ${kind} line is never marked up`);
        applies = false;
        if (kind === "pass_through") sums.pass.push(amount);
        else if (kind === "tax") sums.tax.push(amount);
        else if (kind === "discount") sums.discount.push(amount);
        else sums.fee.push(amount);
        break;
      default:
        fail(`Unknown price line kind: ${kind}`);
    }
    if (applies ?? MARKUP_KINDS.has(kind)) sums.base.push(amount);
  }

  // ≤ 200 lines of ≤ 1e11 each: every sum stays far inside safe integers.
  const worker_comp = sumCents(sums.worker);
  const materials = sumCents(sums.materials);
  const pass_through = sumCents(sums.pass);
  const fee = sumCents(sums.fee);
  const discount = sumCents(sums.discount);
  const tax = sumCents(sums.tax);
  const markup_base = sumCents(sums.base);
  const cost = worker_comp + materials + pass_through;
  if (cost > MAX_PRICE_CENTS || fee > MAX_PRICE_CENTS || discount > MAX_PRICE_CENTS || tax > MAX_PRICE_CENTS) {
    fail("A price total is over $1,000,000,000");
  }

  let markup_cents = bps != null ? applyMarkupBps(markup_base, bps) : (flat ?? 0);
  let landlord_price: number;
  if (override != null) {
    landlord_price = override;
    markup_cents = landlord_price - tax - cost - fee + discount;
  } else {
    landlord_price = cost + markup_cents + fee - discount + tax;
    if (landlord_price < 0) fail("The discount is larger than the price");
    if (landlord_price > MAX_PRICE_CENTS) fail("The landlord price is over $1,000,000,000");
  }

  const gross_profit = landlord_price - tax - cost;
  const marginDen = landlord_price - tax;
  const margin_bps = marginDen === 0 ? null : ratioBps(gross_profit, marginDen);
  // One definition for every mode: the markup the landlord pays over cost,
  // less any discount. Fees and tax are not markup.
  const effective_markup_cents = markup_cents - discount;
  const effective_markup_bps = markup_base === 0 ? null : ratioBps(effective_markup_cents, markup_base);

  let markup_flag: MarkupFlag;
  if (gross_profit < 0) {
    markup_flag = "below_cost";
  } else if (effective_markup_bps === null) {
    markup_flag = effective_markup_cents > 0 ? "above_35" : effective_markup_cents < 0 ? "below_cost" : "in_band";
  } else if (effective_markup_bps > HIGH_MARKUP_BPS) {
    markup_flag = "above_35";
  } else if (effective_markup_bps >= band.minBps && effective_markup_bps <= band.maxBps) {
    markup_flag = "in_band";
  } else {
    markup_flag = "out_of_band";
  }

  return {
    worker_comp,
    materials,
    pass_through,
    fee,
    discount,
    tax,
    cost,
    markup_base,
    markup_cents,
    landlord_price,
    gross_profit,
    margin_bps,
    effective_markup_cents,
    effective_markup_bps,
    is_override: override != null,
    markup_flag,
  };
}
