/**
 * @vitest-environment happy-dom
 */
/**
 * /finance (wave 3 contract §1.5): the five tabs load their fin_report kind,
 * totals are summed in cents, the profitability flag filter, and Payouts due
 * opens the payout dialog for one worker's jobs.
 */
import { createElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { agingTotals, filterByFlag, FinancePage, groupPayoutsByWorker, payoutJobFromRow } from "./finance-page";
import { choose, click, envelope, fail, fakeFinance, lastCall, mount, ok, text, type FakeFinance, type Mounted } from "./finance-test-kit";

let fake: FakeFinance;
let m: Mounted | null = null;

const AGING = [
  { landlord_id: 1, landlord_name: "Pat Owner", invoice_count: 2, bucket_0_cents: 10050, bucket_30_cents: 0, bucket_60_cents: 0, bucket_90_cents: 2000, balance_cents: 12050, oldest_due_date: "2026-08-01" },
  { landlord_id: 2, landlord_name: "Birch LLC", invoice_count: 1, bucket_0_cents: 0, bucket_30_cents: 5025, bucket_60_cents: 0, bucket_90_cents: 0, balance_cents: 5025, oldest_due_date: "2026-10-01" },
];
const PAYOUTS = [
  { request_id: 12, request_number: "MR-000012", title: "Leak", staff_id: 4, staff_name: "Sam Fixit", worker_payout_status: "due", amount_cents: 20000, closed_at: "2026-11-30T12:00:00Z", days_since_close: 2, landlord_billing_status: "paid" },
  { request_id: 13, request_number: "MR-000013", title: "Fan", staff_id: 4, staff_name: "Sam Fixit", worker_payout_status: "due", amount_cents: 15000, closed_at: "2026-11-29T12:00:00Z", days_since_close: 3, landlord_billing_status: "unbilled" },
  { request_id: 14, request_number: "MR-000014", title: "Outlet", staff_id: 5, staff_name: "Ada Bell", worker_payout_status: "due", amount_cents: 9000, closed_at: "2026-11-28T12:00:00Z", days_since_close: 4, landlord_billing_status: "invoiced" },
];
const profit = (id: number, flag: string, profitCents: number) => ({
  request_id: id, request_number: `MR-${id}`, title: `Job ${id}`, property_name: "Maple", closed_at: "2026-11-30T12:00:00Z",
  original_worker_comp_cents: 20000, final_worker_comp_cents: 20000, original_landlord_price_cents: 24000, final_landlord_price_cents: 20000 + profitCents,
  cost_cents: 20000, markup_cents: profitCents, markup_bps: 2000, effective_markup_bps: 2000, profit_cents: profitCents, margin_bps: 1667,
  markup_flag: flag, landlord_adjustments_cents: 0, worker_adjustments_cents: 0, net_profit_cents: profitCents,
  landlord_billing_status: "paid", worker_payout_status: "paid",
});
const PROFIT = [profit(1, "in_band", 4000), profit(2, "below_cost", -1000), profit(3, "above_35", 9000)];
const CASH = [
  { method: "check", reference: "CHK-1", transaction_count: 2, payments_cents: 30000, refunds_cents: -5000, net_cents: 25000, first_received_at: "2026-11-01T00:00:00Z", last_received_at: "2026-11-02T00:00:00Z", invoice_numbers: ["LGM-2026-0001"] },
  { method: "ach", reference: null, transaction_count: 1, payments_cents: 1234, refunds_cents: 0, net_cents: 1234, first_received_at: "2026-11-03T00:00:00Z", last_received_at: "2026-11-03T00:00:00Z", invoice_numbers: ["LGM-2026-0002"] },
];
const EXCEPTIONS = [
  { kind: "closed_uninvoiced", request_id: 13, request_number: "MR-000013", title: "Fan", amount_cents: 18000, since: "2026-11-29T12:00:00Z", detail: null },
  { kind: "ledger_drift", request_id: 15, request_number: "MR-000015", title: "Roof", amount_cents: null, since: null, detail: "cache_mismatch" },
];

beforeEach(() => {
  fake = fakeFinance();
  fake.on("fin_report", (args) => {
    switch (args.p_kind) {
      case "ar_aging":
        return ok(AGING);
      case "payouts_due":
        return ok(PAYOUTS);
      case "job_profitability":
        return ok(PROFIT);
      case "cash_in":
        return ok(CASH);
      case "exceptions":
        return ok(EXCEPTIONS);
    }
    return fail({ code: "22023", hint: "p_kind", message: "Unknown report" });
  });
});
afterEach(() => {
  m?.unmount();
  m = null;
});

function tab(name: string) {
  return [...document.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((t) => t.textContent === name)!;
}

describe("FinancePage", () => {
  it("has the five tabs and opens on A/R aging with cents-exact totals", async () => {
    m = await mount(fake, createElement(FinancePage, {}));
    expect([...document.querySelectorAll('[role="tab"]')].map((t) => t.textContent)).toEqual([
      "A/R aging", "Payouts due", "Job profitability", "Cash-in", "Exceptions",
    ]);
    expect(tab("A/R aging").getAttribute("aria-selected")).toBe("true");
    expect(lastCall(fake, "fin_report").args).toMatchObject({ p_kind: "ar_aging", p_from: null });
    expect(document.querySelector('[data-testid="aging-total"]')!.textContent).toBe("$170.75");
    expect(text()).toContain("Pat Owner");
    expect(agingTotals(AGING as never)).toEqual({ bucket0: 10050, bucket30: 5025, bucket60: 0, bucket90: 2000, balance: 17075 });
  });

  it("each tab loads its own report kind with the date range", async () => {
    m = await mount(fake, createElement(FinancePage, {}));
    await click("Cash-in");
    const call = lastCall(fake, "fin_report").args;
    expect(call.p_kind).toBe("cash_in");
    expect(String(call.p_from)).toMatch(/^\d{4}-01-01$/);
    expect(document.querySelector('[data-testid="cash-total"]')!.textContent).toBe("$262.34");
    await click("Exceptions");
    expect(lastCall(fake, "fin_report").args).toMatchObject({ p_kind: "exceptions", p_from: null, p_to: null });
    expect(text()).toContain("Closed, not invoiced");
    expect(text()).toContain("Cached status differs from the ledger");
  });

  it("job profitability filters by markup flag and totals the shown rows", async () => {
    m = await mount(fake, createElement(FinancePage, { initialTab: "job_profitability" }));
    expect(document.querySelectorAll("tbody tr")).toHaveLength(3);
    expect(document.querySelector('[data-testid="profit-total"]')!.textContent).toBe("$120");
    await choose("#finance-flag", "below_cost");
    expect([...document.querySelectorAll<HTMLElement>("tbody tr")].map((r) => r.dataset.flag)).toEqual(["below_cost"]);
    expect(document.querySelector('[data-testid="profit-total"]')!.textContent).toBe("-$10");
    expect(filterByFlag(PROFIT as never, "above_35")).toHaveLength(1);
    await choose("#finance-flag", "out_of_band");
    expect(text()).toContain("No jobs with this flag.");
  });

  it("payouts due groups by worker and records a payout for that worker's jobs", async () => {
    expect(groupPayoutsByWorker(PAYOUTS as never).map((g) => [g.name, g.rows.length])).toEqual([["Ada Bell", 1], ["Sam Fixit", 2]]);
    fake.on("fin_record_payout", () => ok(envelope({ payout_id: 1, total_cents: 35000, request_ids: [12, 13] })));
    m = await mount(fake, createElement(FinancePage, { initialTab: "payouts_due" }));
    expect(text()).toContain("Sam Fixit · $350");
    const sam = document.querySelector('section[aria-label="Sam Fixit"]')!;
    await click("Record payout", sam);
    expect(document.querySelector('[data-testid="payout-dialog"]')).not.toBeNull();
    const before = fake.calls.filter((c) => c.fn === "fin_report").length;
    await click("Record payout", document.querySelector('[data-testid="payout-dialog"]')!);
    expect(lastCall(fake, "fin_record_payout").args).toMatchObject({ p_staff_id: 4, p_items: [{ request_id: 12 }, { request_id: 13 }] });
    // The report reloads after the payout.
    expect(fake.calls.filter((c) => c.fn === "fin_report").length).toBe(before + 1);
  });

  it("payouts due lists a top-up owed and a former worker's clawback with the signed outstanding; the dialog defaults to it", async () => {
    const rows = [
      { ...PAYOUTS[0], worker_payout_status: "adjusted", amount_cents: 1500 },
      { ...PAYOUTS[1], worker_payout_status: "clawback_pending", amount_cents: -3000 },
    ];
    expect(payoutJobFromRow(rows[1] as never)).toEqual({ requestId: 13, label: "#MR-000013 Fan", defaultCents: 3000, kind: "clawback" });
    fake.on("fin_report", () => ok(rows));
    fake.on("fin_record_payout", () => ok(envelope({ payout_id: 2, total_cents: -1500, request_ids: [12, 13] })));
    m = await mount(fake, createElement(FinancePage, { initialTab: "payouts_due" }));
    // Net: $15 owed to Sam, $30 owed back.
    expect(text()).toContain("Sam Fixit · -$15");
    expect([...document.querySelectorAll<HTMLElement>("tbody tr")].map((r) => r.dataset.kind)).toEqual(["adjustment", "clawback"]);
    expect(text()).toContain("Top-up owed");
    expect(text()).toContain("Clawback (owed back)");
    await click("Record payout", document.querySelector('section[aria-label="Sam Fixit"]')!);
    const dialog = document.querySelector('[data-testid="payout-dialog"]')!;
    expect(text(dialog)).toContain("Still owed to the worker $15");
    expect(text(dialog)).toContain("Owed back by the worker $30");
    expect(text(dialog)).toContain("$15 back from the worker");
    expect(document.querySelector<HTMLInputElement>("#fin-payout-amount-13")!.value).toBe("30");
    await click("Record payout", dialog);
    // Both at their default: no amounts sent, so the server settles each outstanding,
    // but only if each is still the kind and figure shown (else BALANCE_CHANGED).
    expect(lastCall(fake, "fin_record_payout").args).toMatchObject({ p_staff_id: 4 });
    expect((lastCall(fake, "fin_record_payout").args as { p_items: object[] }).p_items).toEqual([
      { request_id: 12, expected_kind: "adjustment", expected_default_cents: 1500 },
      { request_id: 13, expected_kind: "clawback", expected_default_cents: 3000 },
    ]);
  });

  it("opens a request from a report row and shows a retry on failure", async () => {
    const navigate = vi.fn();
    m = await mount(fake, createElement(FinancePage, { initialTab: "exceptions", navigate }));
    await click(/#MR-000013 Fan/);
    expect(navigate).toHaveBeenCalledWith("/maintenance/13");
    m.unmount();
    fake.on("fin_report", () => fail({ code: "42501", message: "This account cannot do this" }, 403));
    m = await mount(fake, createElement(FinancePage, {}));
    expect(text()).toContain("couldn't load this report");
  });
});
