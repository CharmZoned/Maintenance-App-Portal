/**
 * W1 — TS ↔ SQL pricing parity (docs/plans/maintenance-workflow-v2.md §11, §18).
 *
 * src/client/lib/pricing.ts computePricePreview() is the live-preview mirror of
 * private.compute_maintenance_price (latest: 20261202140200_w1_markup_flag_definition.sql). Every
 * case here runs through both; results must be identical, field for field, and
 * an input one side rejects must be rejected by the other (SQLSTATE 22023).
 *
 * ~500 seeded-random cases plus boundaries and the §11 worked examples.
 */
import { beforeAll, describe, expect, test } from "vitest";
import {
  computePricePreview,
  PriceInputError,
  PRICE_LINE_KINDS,
  type MarkupChoice,
  type PriceBand,
  type PriceLineInput,
  type PricePreview,
} from "@/lib/pricing";
import { resetWorld, sql } from "../support/harness";
import { EMULATOR_URL } from "../support/ports";

interface Case {
  name: string;
  lines: PriceLineInput[];
  markup: MarkupChoice;
  override?: number | null;
  band?: PriceBand;
}

/** mulberry32: small, fast, deterministic. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const BOUNDARY_AMOUNTS = [0, 1, 2, 49, 50, 51, 99, 100, 4999, 5000, 5001, 9999, 10000, 33333, 66667, 99999, 1_000_000];
const BOUNDARY_BPS = [0, 1, 999, 1000, 1001, 1250, 1500, 1999, 2000, 2001, 3333, 3499, 3500, 3501, 5000, 9999, 10000];

function randomCases(count: number, seed: number): Case[] {
  const r = rng(seed);
  const pick = <T>(xs: readonly T[]): T => xs[Math.floor(r() * xs.length)];
  const amount = (): number => {
    const roll = r();
    if (roll < 0.35) return pick(BOUNDARY_AMOUNTS);
    if (roll < 0.75) return Math.floor(r() * 100_000);
    if (roll < 0.95) return Math.floor(r() * 10_000_000);
    return Math.floor(r() * 10_000_000_000);
  };
  const cases: Case[] = [];
  for (let i = 0; i < count; i++) {
    const n = Math.floor(r() * 7);
    const lines: PriceLineInput[] = [];
    for (let j = 0; j < n; j++) {
      const kind = r() < 0.55 ? pick(["labor", "trip", "materials"] as const) : pick(PRICE_LINE_KINDS);
      const line: PriceLineInput = { kind, amount_cents: kind === "discount" || kind === "tax" ? Math.floor(amount() / 10) : amount() };
      if ((kind === "labor" || kind === "trip" || kind === "materials") && r() < 0.2) line.markup_applies = r() < 0.5;
      if (r() < 0.1) line.description = `line ${j}`;
      lines.push(line);
    }
    const m = r();
    const markup: MarkupChoice =
      m < 0.55
        ? { markupBps: r() < 0.5 ? pick(BOUNDARY_BPS) : Math.floor(r() * 10001) }
        : m < 0.8
          ? { markupFlatCents: r() < 0.3 ? pick(BOUNDARY_AMOUNTS) : Math.floor(r() * 50_000) }
          : null;
    const override = r() < 0.25 ? (r() < 0.3 ? pick(BOUNDARY_AMOUNTS) : Math.floor(r() * 200_000)) : null;
    let band: PriceBand | undefined;
    if (r() < 0.15) {
      const a = Math.floor(r() * 10001);
      const b = Math.floor(r() * 10001);
      band = { minBps: Math.min(a, b), maxBps: Math.max(a, b) };
    }
    cases.push({ name: `random #${i}`, lines, markup, override, band });
  }
  return cases;
}

const L = (kind: PriceLineInput["kind"], amount_cents: number, extra: Partial<PriceLineInput> = {}): PriceLineInput => ({
  kind,
  amount_cents,
  ...extra,
});

const WORKED: Array<Case & { expect: Partial<PricePreview> }> = [
  {
    name: "20000 @ 2000 → 4000 markup, 24000, margin 1667",
    lines: [L("labor", 20000)],
    markup: { markupBps: 2000 },
    expect: { markup_cents: 4000, landlord_price: 24000, gross_profit: 4000, margin_bps: 1667, markup_flag: "in_band" },
  },
  {
    name: "33333 @ 1500 → 5000 markup",
    lines: [L("labor", 33333)],
    markup: { markupBps: 1500 },
    expect: { markup_cents: 5000, landlord_price: 38333 },
  },
  {
    name: "worker counter $230 @ 20% → 27600",
    lines: [L("labor", 23000)],
    markup: { markupBps: 2000 },
    expect: { landlord_price: 27600, markup_cents: 4600 },
  },
  {
    name: "0 cost",
    lines: [],
    markup: { markupBps: 1500 },
    expect: { cost: 0, landlord_price: 0, margin_bps: null, effective_markup_bps: null },
  },
  {
    name: "below-cost override",
    lines: [L("labor", 20000)],
    markup: { markupBps: 1500 },
    override: 15000,
    expect: { landlord_price: 15000, gross_profit: -5000, markup_flag: "below_cost", is_override: true },
  },
  {
    name: "above_35",
    lines: [L("labor", 20000)],
    markup: { markupBps: 4000 },
    expect: { markup_cents: 8000, markup_flag: "above_35" },
  },
  {
    name: "flat markup",
    lines: [L("labor", 20000)],
    markup: { markupFlatCents: 2500 },
    expect: { markup_cents: 2500, landlord_price: 22500, effective_markup_bps: 1250, markup_flag: "in_band" },
  },
];

const BOUNDARY: Case[] = [
  ...BOUNDARY_BPS.flatMap((bps) =>
    [1, 33333, 66667].map((base) => ({ name: `${base} @ ${bps}`, lines: [L("labor", base)], markup: { markupBps: bps } }) as Case),
  ),
  { name: "half-cent rounding up", lines: [L("labor", 1)], markup: { markupBps: 5000 } },
  { name: "half-cent rounding down", lines: [L("labor", 1)], markup: { markupBps: 4999 } },
  { name: "max amount, 100%", lines: [L("labor", 100_000_000_000)], markup: { markupBps: 0 } },
  { name: "only pass-through", lines: [L("pass_through", 5000)], markup: { markupBps: 2000 } },
  { name: "only pass-through, flat", lines: [L("pass_through", 5000)], markup: { markupFlatCents: 100 } },
  { name: "fee only", lines: [L("cancellation_fee", 4500)], markup: null },
  { name: "tax only", lines: [L("tax", 700)], markup: { markupBps: 1500 } },
  { name: "override equals tax", lines: [L("labor", 100), L("tax", 500)], markup: null, override: 500 },
  { name: "override below tax", lines: [L("labor", 100), L("tax", 500)], markup: null, override: 200 },
  { name: "override zero", lines: [L("labor", 100)], markup: { markupBps: 1500 }, override: 0 },
  { name: "discount equals price", lines: [L("labor", 1000), L("discount", 1150)], markup: { markupBps: 1500 } },
  { name: "discount below cost", lines: [L("labor", 1000), L("discount", 200)], markup: { markupBps: 1500 } },
  { name: "materials not marked up", lines: [L("materials", 1000, { markup_applies: false }), L("labor", 1)], markup: { markupBps: 2000 } },
  { name: "labor not marked up", lines: [L("labor", 1000, { markup_applies: false })], markup: { markupFlatCents: 50 } },
  { name: "legacy: worker only", lines: [L("labor", 20000)], markup: null },
  { name: "legacy: landlord only", lines: [], markup: null, override: 9999 },
  { name: "narrow band", lines: [L("labor", 10000)], markup: { markupBps: 1500 }, band: { minBps: 1500, maxBps: 1500 } },
  { name: "zero base, 0%", lines: [], markup: { markupBps: 0 } },
  { name: "zero base, flat 0", lines: [], markup: { markupFlatCents: 0 } },
  { name: "zero base, flat 1", lines: [L("pass_through", 100)], markup: { markupFlatCents: 1 } },
  { name: "zero base, fee above override margin", lines: [L("pass_through", 100), L("cancellation_fee", 500)], markup: null, override: 550 },
  { name: "15% with a 14% discount", lines: [L("labor", 10000), L("discount", 1400)], markup: { markupBps: 1500 } },
  { name: "override with a fee", lines: [L("labor", 10000), L("cancellation_fee", 4500)], markup: null, override: 15000 },
  { name: "exactly 35%", lines: [L("labor", 10000)], markup: { markupBps: 3500 } },
  { name: "35.01%", lines: [L("labor", 10000)], markup: { markupBps: 3501 } },
  { name: "band 0..0", lines: [L("labor", 10000)], markup: { markupFlatCents: 0 }, band: { minBps: 0, maxBps: 0 } },
];

const INVALID: Case[] = [
  { name: "unknown kind", lines: [{ kind: "bribe", amount_cents: 1 } as unknown as PriceLineInput], markup: null },
  { name: "negative", lines: [L("labor", -1)], markup: null },
  { name: "fraction", lines: [L("labor", 0.5)], markup: null },
  { name: "string amount", lines: [{ kind: "labor", amount_cents: "5" } as unknown as PriceLineInput], markup: null },
  { name: "missing amount", lines: [{ kind: "labor" } as unknown as PriceLineInput], markup: null },
  { name: "missing kind", lines: [{ amount_cents: 5 } as unknown as PriceLineInput], markup: null },
  { name: "line not an object", lines: [5 as unknown as PriceLineInput], markup: null },
  { name: "applies not boolean", lines: [{ kind: "labor", amount_cents: 5, markup_applies: "yes" } as unknown as PriceLineInput], markup: null },
  { name: "marked-up pass-through", lines: [L("pass_through", 5, { markup_applies: true })], markup: null },
  { name: "marked-up fee", lines: [L("cancellation_fee", 5, { markup_applies: true })], markup: null },
  { name: "amount over max", lines: [L("labor", 100_000_000_001)], markup: null },
  { name: "total over max", lines: [L("labor", 60_000_000_000), L("trip", 60_000_000_000)], markup: null },
  { name: "price over max", lines: [L("labor", 100_000_000_000)], markup: { markupBps: 1 } },
  { name: "bps over 10000", lines: [L("labor", 5)], markup: { markupBps: 10001 } },
  { name: "bps negative", lines: [L("labor", 5)], markup: { markupBps: -1 } },
  { name: "flat negative", lines: [L("labor", 5)], markup: { markupFlatCents: -1 } },
  { name: "override negative", lines: [L("labor", 5)], markup: null, override: -1 },
  { name: "override over max", lines: [L("labor", 5)], markup: null, override: 100_000_000_001 },
  { name: "discount above price", lines: [L("labor", 1000), L("discount", 1151)], markup: { markupBps: 1500 } },
  {
    name: "percentage and flat markup together",
    lines: [L("labor", 5)],
    markup: { markupBps: 1500, markupFlatCents: 100 } as unknown as MarkupChoice,
  },
  { name: "inverted band", lines: [L("labor", 5)], markup: null, band: { minBps: 2000, maxBps: 1000 } },
  { name: "band over 10000", lines: [L("labor", 5)], markup: null, band: { minBps: 0, maxBps: 10001 } },
];

const DEFAULT_BAND: PriceBand = { minBps: 1000, maxBps: 2000 };

function sqlArgs(c: Case) {
  const band = c.band ?? DEFAULT_BAND;
  return {
    lines: c.lines,
    bps: c.markup && "markupBps" in c.markup ? c.markup.markupBps : null,
    flat: c.markup && "markupFlatCents" in c.markup ? c.markup.markupFlatCents : null,
    override: c.override ?? null,
    min: band.minBps,
    max: band.maxBps,
  };
}

/** Every valid case in one round trip. */
async function sqlBatch(cases: Case[]): Promise<PricePreview[]> {
  const rows = await sql<{ ord: number; r: PricePreview }>(
    `select c.ord, private.compute_maintenance_price(
              c.value -> 'lines',
              (c.value ->> 'bps')::int,
              (c.value ->> 'flat')::bigint,
              (c.value ->> 'override')::bigint,
              (c.value ->> 'min')::int,
              (c.value ->> 'max')::int) as r
       from jsonb_array_elements($1::jsonb) with ordinality as c(value, ord)
      order by c.ord`,
    [JSON.stringify(cases.map(sqlArgs))],
  );
  return rows.map((row) => row.r);
}

/** One case alone: the error SQLSTATE, or null when SQL accepted it. */
async function sqlErrorCode(c: Case): Promise<string | null> {
  const a = sqlArgs(c);
  const res = await fetch(`${EMULATOR_URL}/__emulator/sql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      query: `select private.compute_maintenance_price($1::jsonb, $2::int, $3::bigint, $4::bigint, $5::int, $6::int) as r`,
      params: [JSON.stringify(a.lines), a.bps, a.flat, a.override, a.min, a.max],
    }),
  });
  const body = (await res.json()) as { code?: string | null };
  return res.ok ? null : (body.code ?? "unknown");
}

function ts(c: Case): PricePreview | PriceInputError {
  try {
    return computePricePreview(c.lines, c.markup, c.override, c.band ?? DEFAULT_BAND);
  } catch (err) {
    if (err instanceof PriceInputError) return err;
    throw err;
  }
}

beforeAll(async () => {
  await resetWorld();
});

describe("[W1] pricing parity: src/client/lib/pricing.ts ≡ private.compute_maintenance_price", () => {
  test("[W1] the §11 worked examples give the documented numbers in both", async () => {
    const results = await sqlBatch(WORKED);
    WORKED.forEach((c, i) => {
      const local = ts(c);
      expect(local, c.name).not.toBeInstanceOf(PriceInputError);
      expect(results[i], c.name).toEqual(local);
      expect(results[i], c.name).toMatchObject(c.expect);
    });
  });

  test("[W1] boundary cases agree exactly", async () => {
    const valid = BOUNDARY.filter((c) => !(ts(c) instanceof PriceInputError));
    expect(valid.length, "every boundary case is valid input").toBe(BOUNDARY.length);
    const results = await sqlBatch(valid);
    valid.forEach((c, i) => expect(results[i], c.name).toEqual(ts(c)));
  });

  test("[W1] 500 seeded-random cases agree exactly", async () => {
    const cases = randomCases(500, 20261202);
    const valid = cases.filter((c) => !(ts(c) instanceof PriceInputError));
    const invalid = cases.filter((c) => ts(c) instanceof PriceInputError);
    // The generator is tuned so most cases are valid; the rest are checked below.
    expect(valid.length).toBeGreaterThan(400);
    const results = await sqlBatch(valid);
    valid.forEach((c, i) => expect(results[i], c.name).toEqual(ts(c)));
    for (const c of invalid) expect(await sqlErrorCode(c), c.name).toBe("22023");
    // Every flag shows up in the sample, so the comparison covers each branch.
    const flags = new Set(valid.map((c) => (ts(c) as PricePreview).markup_flag));
    expect([...flags].sort()).toEqual(["above_35", "below_cost", "in_band", "out_of_band"]);
  });

  test("[W1] invalid input is refused by both (TS PriceInputError, SQL 22023)", async () => {
    for (const c of INVALID) {
      expect(ts(c), c.name).toBeInstanceOf(PriceInputError);
      expect(await sqlErrorCode(c), c.name).toBe("22023");
    }
  });
});
