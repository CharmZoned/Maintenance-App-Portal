/**
 * Money as integer cents (plan §11 "Units"; defect D8).
 *
 * Amounts arrive as dollars (PostgREST returns `numeric` as a JSON number or a
 * string), are converted to integer cents at the edge, summed as integers, and
 * turned back into text only for display. Nothing here accumulates floats.
 *
 * Rounding is half-up at the cent. For negative amounts it is half away from
 * zero, which is what Postgres `round(numeric, 2)` does, so -0.005 becomes -1¢.
 */

/** Decimal text a DB numeric may arrive as: optional sign, digits, optional fraction. No exponent. */
const DECIMAL_RE = /^([+-])?(?:(\d+)(?:\.(\d*))?|\.(\d+))$/;

/** Largest whole-dollar part that still fits in safe-integer cents. */
const MAX_SAFE_DOLLARS = Math.floor(Number.MAX_SAFE_INTEGER / 100);

/**
 * Cents from a whole-dollar digit string and a fraction digit string.
 * Rounds half-up on the third fraction digit; null when the result is not a safe integer.
 */
function centsFromParts(negative: boolean, whole: string, fraction: string): number | null {
  const dollars = Number(whole || "0");
  if (!Number.isSafeInteger(dollars) || dollars > MAX_SAFE_DOLLARS) return null;
  const frac = (fraction + "00").slice(0, 2);
  const roundUp = fraction.length > 2 && fraction[2] >= "5"; // third decimal is 5-9 (digits only, so a string compare is exact)
  const magnitude = dollars * 100 + Number(frac) + (roundUp ? 1 : 0);
  if (!Number.isSafeInteger(magnitude)) return null;
  // `0 - 0` is -0; normalise so a negative zero never shows as "-$0".
  return negative && magnitude !== 0 ? -magnitude : magnitude;
}

/**
 * Integer cents from a stored amount in dollars, exactly.
 *
 * - Strings are parsed as decimal text; numbers via their shortest round-trip
 *   text (`String(240.5)` is "240.5"), so no binary float error leaks in.
 * - More than two decimals round half-up at the cent; only the third decimal
 *   decides: "240.499" → 24050 (9 ≥ 5), "240.494" → 24049, "240.005" → 24001.
 * - null / undefined / "" → null. NaN, ±Infinity, exponent text ("1e3") and
 *   anything else that is not plain decimal → null.
 * - A JS number so small that it prints in exponent form (|n| < 1e-6) is 0¢;
 *   one so large it does (≥ 1e21) is beyond safe-integer cents → null.
 */
export function toCents(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined) return null;
  let text: string;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return null;
    text = String(value);
    if (/e/i.test(text)) return Math.abs(value) < 1 ? 0 : null;
  } else if (typeof value === "string") {
    text = value.trim();
  } else {
    return null;
  }
  const m = DECIMAL_RE.exec(text);
  if (!m) return null;
  const [, sign, whole, fraction, bareFraction] = m;
  return centsFromParts(sign === "-", whole ?? "", fraction ?? bareFraction ?? "");
}

export type ParseMoneyOptions = {
  /** Accept a leading minus ("-5", "-$5", "$-5"). Default false: refunds and credits opt in. */
  allowNegative?: boolean;
};

/** "1234", "1,234", "1,234,567" — commas only as proper thousands groups. */
const USER_WHOLE_RE = /^(?:\d{1,3}(?:,\d{3})+|\d+)$/;

/**
 * Integer cents from what a person typed, e.g. "$1,234.5" → 123450.
 *
 * Accepts surrounding spaces, one leading "$", thousands commas in the right
 * places, and up to two decimals (".5" and "12.5" are fine).
 *
 * Rejects (returns null): blank text, negatives unless `allowNegative`, exponent
 * forms ("1e3"), "Infinity"/"NaN", misplaced commas ("1,20"), a trailing dot,
 * and **more than two decimals**. A person who types "12.345" has made a typo
 * or means something we cannot store; asking them to fix it is safer than
 * silently rounding to 12.35 (stored amounts, by contrast, are rounded by toCents).
 */
export function parseMoneyToCents(input: string, opts: ParseMoneyOptions = {}): number | null {
  let text = input.trim();
  let negative = false;
  if (text.startsWith("-")) {
    negative = true;
    text = text.slice(1);
  }
  if (text.startsWith("$")) text = text.slice(1);
  if (!negative && text.startsWith("-")) {
    negative = true;
    text = text.slice(1);
  }
  if (negative && !opts.allowNegative) return null;

  const dot = text.indexOf(".");
  const whole = dot === -1 ? text : text.slice(0, dot);
  const fraction = dot === -1 ? "" : text.slice(dot + 1);
  if (dot !== -1 && !/^\d{1,2}$/.test(fraction)) return null;
  if (whole === "") {
    if (fraction === "") return null;
  } else if (!USER_WHOLE_RE.test(whole)) {
    return null;
  }
  return centsFromParts(negative, whole.replace(/,/g, ""), fraction);
}

function assertCents(value: number, what: string): void {
  if (!Number.isSafeInteger(value)) throw new RangeError(`${what} must be a safe integer number of cents, got ${value}`);
}

/** Sum integer cents. Throws on a non-integer input or a total outside safe-integer range. */
export function sumCents(values: Iterable<number>): number {
  let total = 0;
  for (const v of values) {
    assertCents(v, "sumCents value");
    total += v;
    assertCents(total, "sumCents total");
  }
  return total;
}

/** Dollars (as a JS number, for display or existing number-typed fields) from integer cents. */
export function centsToDollars(cents: number): number {
  assertCents(cents, "cents");
  return cents / 100;
}

export type FormatCentsOptions = {
  /**
   * Always print two decimals ("$1,200.00"). Only for ledger-style tables where
   * a column of amounts must line up; everywhere else leave it off so the app
   * follows the one display rule (see formatMoney in utils.ts).
   */
  alwaysShowCents?: boolean;
};

/**
 * "$240" for a whole-dollar amount, "$240.50" otherwise (or always two decimals
 * with `alwaysShowCents`). Formats the exact decimal text, so even amounts near
 * the safe-integer limit never pick up float error.
 */
export function formatCents(cents: number, currency = "USD", opts: FormatCentsOptions = {}): string {
  assertCents(cents, "cents");
  const negative = cents < 0;
  const abs = Math.abs(cents);
  const dollars = Math.floor(abs / 100);
  const rem = abs % 100;
  const showCents = opts.alwaysShowCents || rem !== 0;
  const digits = showCents ? 2 : 0;
  const decimal = `${negative ? "-" : ""}${dollars}.${String(rem).padStart(2, "0")}` as `${number}`;
  return new Intl.NumberFormat(undefined, {
    style: "currency",
    currency,
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  }).format(decimal);
}

/**
 * Markup in cents: `(base × bps + 5000) / 10000` with integer division, i.e.
 * round half-up, ONE rounding step (plan §11). 20000¢ at 2000 bps → 4000¢;
 * 33333¢ at 1500 bps → 5000¢ (4999.95 rounds up).
 *
 * Both inputs must be non-negative safe integers, and so must base × bps.
 * Exported for the pricing preview (`computePricePreview`, plan §11).
 */
export function applyMarkupBps(baseCents: number, bps: number): number {
  if (!Number.isSafeInteger(baseCents) || baseCents < 0) {
    throw new RangeError(`baseCents must be a non-negative safe integer, got ${baseCents}`);
  }
  if (!Number.isSafeInteger(bps) || bps < 0) {
    throw new RangeError(`bps must be a non-negative safe integer, got ${bps}`);
  }
  const product = baseCents * bps + 5000;
  if (!Number.isSafeInteger(product)) {
    throw new RangeError(`baseCents × bps is too large to compute exactly (${baseCents} × ${bps})`);
  }
  // Exact integer division: `%` on safe integers is exact, a float quotient is not.
  return (product - (product % 10000)) / 10000;
}
