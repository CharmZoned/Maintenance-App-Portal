/**
 * W3 / WS-5: finance (docs/plans/maintenance-workflow-v2-wave3-contract.md §1, §4;
 * plan §5.3, §8.3, §11, §14; decisions #2, #18, #19, #20, #24).
 *
 *   20261204100000_w3_fin_tables      invoices, ledger, payouts, adjustments, the cache, placeholders
 *   20261204100100_w3_fin_recompute   fin_derive / fin_recompute, the cache guard, the close hook
 *   20261204100200_w3_fin_rpcs        fin_issue_invoice … fin_record_adjustment
 *   20261204100300_w3_fin_reads       fin_report, fin_my_*, get_request_workflow finance keys
 *
 * Ledger math, the duplicate guard and replays, the derived status
 * transitions, payouts, reports against seeded data, and who sees what.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import { clientFor, pngFile, resetWorld, signInApp, signOutApp, sql, sqlAs, type World } from "../support/harness";

type Persona = "admin" | "worker" | "worker2" | "worker3" | "tenant" | "tenant2" | "landlord" | "landlord2";
type RpcError = { code: string; hint: string | null; message: string };
type RpcResult = { data: any; error: RpcError | null };
type Envelope = { request_id: number; row_version: number; work_stage: string; result: Record<string, any> };

let world: World;
const clients = {} as Record<Persona, SupabaseClient>;
/** Every response a non-admin got from a finance read, for the leak scan. */
const SEEN: Array<{ p: Persona; fn: string; data: unknown }> = [];

async function setSwitch(on: boolean): Promise<void> {
  await sql(
    `insert into public."Settings" (key, value) values ('maintenance_workflow_v2_enabled', $1)
     on conflict (key) do update set value = excluded.value`,
    [on ? "true" : "false"],
  );
}

async function rpc(p: Persona, fn: string, args: Record<string, unknown> = {}): Promise<RpcResult> {
  const res = (await clients[p].rpc(fn, args)) as RpcResult;
  if (p !== "admin" && !res.error) SEEN.push({ p, fn, data: res.data });
  return res;
}

async function rowVersion(id: number): Promise<number> {
  return Number((await sql<{ v: number }>(`select row_version as v from public."MaintenanceRequests" where id = $1`, [id]))[0].v);
}

async function act(p: Persona, fn: string, requestId: number, args: Record<string, unknown>): Promise<RpcResult> {
  return rpc(p, fn, { ...args, p_expected_version: await rowVersion(requestId), p_idempotency_key: randomUUID() });
}

async function ok(p: Persona, fn: string, requestId: number, args: Record<string, unknown>): Promise<Envelope> {
  const res = await act(p, fn, requestId, args);
  expect(res.error, `${p} ${fn}: ${res.error?.message} (${res.error?.code}/${res.error?.hint})`).toBeNull();
  return res.data as Envelope;
}

/** A finance call that takes only an idempotency key (no row_version). */
async function fin(p: Persona, fn: string, args: Record<string, unknown>, key: string = randomUUID()): Promise<RpcResult> {
  return rpc(p, fn, { ...args, p_idempotency_key: key });
}

async function finOk(fn: string, args: Record<string, unknown>, key?: string): Promise<Envelope> {
  const res = await fin("admin", fn, args, key);
  expect(res.error, `admin ${fn}: ${res.error?.message} (${res.error?.code}/${res.error?.hint})`).toBeNull();
  return res.data as Envelope;
}

async function finRefused(p: Persona, fn: string, args: Record<string, unknown>): Promise<RpcError> {
  const res = await fin(p, fn, args);
  expect(res.error, `${p} ${fn} should be refused`).not.toBeNull();
  return res.error as RpcError;
}

async function newRequest(title: string, unit: "a" | "b" | "other" = "a"): Promise<number> {
  const unitId = unit === "a" ? world.units.a.id : unit === "b" ? world.units.b.id : world.units.other.id;
  const propertyId = unit === "other" ? world.otherProperty.id : world.property.id;
  const tenantId = unit === "b" ? world.tenants.tenant2.id : unit === "a" ? world.tenants.tenant.id : null;
  const [row] = await sql<{ id: string }>(
    `insert into public."MaintenanceRequests"
       (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
     values ($1, $2, $3, $4, 'Details.', 'Plumbing', true) returning id`,
    [unitId, propertyId, tenantId, title],
  );
  return Number(row.id);
}

const LABOR = (cents: number) => [{ kind: "labor", description: "Fix the leak", amount_cents: cents }];
const tomorrow9 = () => {
  const d = new Date(Date.now() + 24 * 3600 * 1000);
  d.setUTCHours(13, 0, 0, 0);
  return d;
};

const latestApproval = async (id: number) =>
  Number((await sql<{ id: string }>(`select id from public."LandlordApprovals" where request_id = $1 order by id desc limit 1`, [id]))[0].id);

type CloseOpts = { staff?: "worker" | "worker2"; landlord?: "landlord" | "landlord2"; cents?: number; bps?: number; override?: number | null };

/** Triage → offer → accept → approve → schedule → start → complete → close. */
async function closedJob(title: string, opts: CloseOpts = {}): Promise<number> {
  const staff = opts.staff ?? "worker";
  const id = await newRequest(title, opts.landlord === "landlord2" ? "other" : "a");
  await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
  const offer = await ok("admin", "mr_create_offer", id, {
    p_request_id: id, p_staff_id: world.staff[staff].id, p_lines: LABOR(opts.cents ?? 20000),
    p_markup_bps: opts.override != null ? null : (opts.bps ?? 2000), p_markup_flat_cents: null,
    p_landlord_override_cents: opts.override ?? null, p_note: null, p_scope_worker: "Fix it", p_scope_landlord: "Repair",
    p_expires_at: null,
  });
  await ok(staff, "mr_worker_respond", id, { p_offer_id: offer.result.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
  await ok(opts.landlord ?? "landlord", "mr_landlord_decide", id, {
    p_approval_id: await latestApproval(id), p_decision: "approve", p_note: null, p_target_cents: null,
  });
  const start = tomorrow9();
  await ok("admin", "mr_schedule_visit", id, {
    p_request_id: id, p_window_start: start.toISOString(), p_window_end: new Date(start.getTime() + 4 * 3600 * 1000).toISOString(),
  });
  await ok(staff, "mr_start_work", id, { p_request_id: id });
  await signInApp(staff);
  await data.uploadMaintenancePhoto(id, pngFile("done.png"));
  await signOutApp();
  await ok(staff, "mr_mark_work_complete", id, { p_request_id: id, p_notes: "Done and tested.", p_final_lines: null });
  await ok("admin", "mr_verify_and_close", id, { p_request_id: id, p_note: "Checked" });
  return id;
}

type Fin = {
  landlord_billing_status: string;
  worker_payout_status: string;
  settlement_status: string;
  landlord_balance_cents: number | null;
  landlord_paid_cents: number;
  worker_paid_cents: number;
  settled_at: string | null;
};

async function cache(id: number): Promise<Fin | undefined> {
  const [row] = await sql<Fin>(
    `select landlord_billing_status, worker_payout_status, settlement_status,
            landlord_balance_cents::int, landlord_paid_cents::int, worker_paid_cents::int, settled_at
       from public."MaintenanceRequestFinancials" where request_id = $1`,
    [id],
  );
  return row;
}

async function statuses(id: number): Promise<[string, string, string]> {
  const row = await cache(id);
  return [row!.landlord_billing_status, row!.worker_payout_status, row!.settlement_status];
}

async function issue(id: number, due?: string): Promise<{ invoice_id: number; invoice_number: string; total_cents: number }> {
  const env = await ok("admin", "fin_issue_invoice", id, { p_request_id: id, p_due_date: due ?? null });
  return env.result as { invoice_id: number; invoice_number: string; total_cents: number };
}

type TxnArgs = { type: string; cents: number; method?: string | null; reference?: string | null; receivedAt?: string | null; reversesId?: number | null; force?: boolean };
const txnArgs = (invoice: number, t: TxnArgs) => ({
  p_invoice_id: invoice, p_type: t.type, p_amount_cents: t.cents, p_method: t.method === undefined ? "check" : t.method,
  p_received_at: t.receivedAt ?? null, p_reference: t.reference === undefined ? `ref-${randomUUID().slice(0, 8)}` : t.reference,
  p_reverses_id: t.reversesId ?? null, p_force_duplicate: t.force ?? false,
});
async function txn(invoice: number, t: TxnArgs, key?: string): Promise<Envelope> {
  return finOk("fin_record_landlord_txn", txnArgs(invoice, t), key);
}
async function txnRefused(invoice: number, t: TxnArgs): Promise<RpcError> {
  return finRefused("admin", "fin_record_landlord_txn", txnArgs(invoice, t));
}

async function payout(staff: "worker" | "worker2", items: Array<{ request_id: number; amount_cents?: number }>, extra: Record<string, unknown> = {}, key?: string): Promise<RpcResult> {
  return fin("admin", "fin_record_payout", {
    p_staff_id: world.staff[staff].id, p_items: items, p_method: "ach", p_paid_at: null, p_reference: `po-${randomUUID().slice(0, 6)}`,
    p_note: null, ...extra,
  }, key);
}

async function view(p: Persona, id: number): Promise<any> {
  const res = await rpc(p, "get_request_workflow", { p_request_id: id });
  expect(res.error, `${p} view: ${res.error?.message}`).toBeNull();
  return res.data;
}

const utcToday = () => new Date().toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

beforeAll(async () => {
  world = await resetWorld({ trades: true });
  for (const p of ["admin", "worker", "worker2", "worker3", "tenant", "tenant2", "landlord", "landlord2"] as Persona[]) {
    clients[p] = await clientFor(p);
  }
});

beforeEach(async () => {
  await setSwitch(true);
});

afterAll(async () => {
  await setSwitch(false);
});

// ── Close and the derived statuses ─────────────────────────────────

describe("[W3] fin_recompute: derived statuses", () => {
  test("[W3] before close nothing is billable; close makes the worker due and the landlord unbilled, never paid", async () => {
    const id = await newRequest("Not yet closed");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    // No cache row before close; the admin view derives it.
    expect(await cache(id)).toBeUndefined();
    const v = await view("admin", id);
    expect([v.finance.landlord_billing_status, v.finance.worker_payout_status, v.finance.settlement_status])
      .toEqual(["not_billable", "not_due", "open"]);

    const closed = await closedJob("Closed is not paid");
    expect(await statuses(closed)).toEqual(["unbilled", "due", "open"]);
    const row = await cache(closed);
    expect(row!.landlord_paid_cents).toBe(0);
    expect(row!.worker_paid_cents).toBe(0);
    expect(row!.settled_at).toBeNull();
    const [snap] = await sql<{ o: number; f: number; oc: number; fc: number }>(
      `select original_landlord_price_cents::int o, final_landlord_price_cents::int f,
              original_worker_comp_cents::int oc, final_worker_comp_cents::int fc
         from public."MaintenanceRequestFinancials" where request_id = $1`, [closed]);
    expect(snap).toEqual({ o: 24000, f: 24000, oc: 20000, fc: 20000 });
  });

  test("[W3] the cache is written only by the finance RPCs (session flag), whatever the role", async () => {
    const id = await closedJob("Guarded cache");
    await expect(sql(`update public."MaintenanceRequestFinancials" set landlord_billing_status = 'paid' where request_id = $1`, [id]))
      .rejects.toThrow(/written only by the finance RPCs/);
    await expect(sql(`delete from public."MaintenanceRequestFinancials" where request_id = $1`, [id]))
      .rejects.toThrow(/written only by the finance RPCs/);
    await expect(sqlAs("admin", `update public."MaintenanceRequestFinancials" set settlement_status = 'settled' where request_id = $1`, [id]))
      .rejects.toThrow();
    // The flag is cleared after each recompute: later statements in the transaction cannot write.
    await expect(sql(
      `do $$ begin perform private.fin_recompute(${id}); update public."MaintenanceRequestFinancials" set dispute_open = true where request_id = ${id}; end $$`,
    )).rejects.toThrow(/written only by the finance RPCs/);
    // Inside a recompute it can.
    await sql(`select private.fin_recompute($1::bigint)`, [id]);
  });

  test("[W3] full settlement: invoiced → partially paid → paid; payout → settled; payout void reopens it", async () => {
    const id = await closedJob("Settle me");
    const inv = await issue(id);
    expect(await statuses(id)).toEqual(["invoiced", "due", "open"]);
    await txn(inv.invoice_id, { type: "payment", cents: 10000 });
    expect(await statuses(id)).toEqual(["partially_paid", "due", "open"]);
    await txn(inv.invoice_id, { type: "payment", cents: 14000 });
    expect(await statuses(id)).toEqual(["paid", "due", "open"]);
    const po = await payout("worker", [{ request_id: id }]);
    expect(po.error).toBeNull();
    expect(await statuses(id)).toEqual(["paid", "paid", "settled"]);
    const settledAt = (await cache(id))!.settled_at;
    expect(settledAt).not.toBeNull();

    // A later adjustment after payment: adjusted (owed more) / clawback (owed back).
    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "worker", p_amount_cents: 1500, p_reason: "Extra part" });
    expect(await statuses(id)).toEqual(["paid", "adjusted", "open"]);
    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "worker", p_amount_cents: -3000, p_reason: "Overpaid" });
    expect(await statuses(id)).toEqual(["paid", "clawback_pending", "open"]);

    // Voiding the payout makes the job due again.
    await finOk("fin_void_payout", { p_payout_id: po.data.result.payout_id, p_reason: "Wrong account" });
    expect((await statuses(id))[1]).toBe("due");
  });

  test("[W3] a dispute marks the landlord side disputed until resolved; a reopen keeps the invoice's ledger status", async () => {
    const id = await closedJob("Disputed job");
    const inv = await issue(id);
    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "landlord", p_amount_cents: 0, p_reason: "Owner disputes the work", p_kind: "dispute" });
    expect((await statuses(id))[0]).toBe("disputed");
    const again = await act("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "landlord", p_amount_cents: 0, p_reason: "x", p_kind: "dispute" });
    expect(again.error?.hint).toBe("INVALID_TRANSITION");
    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "landlord", p_amount_cents: 0, p_reason: "Agreed", p_kind: "dispute_resolved" });
    expect((await statuses(id))[0]).toBe("invoiced");

    await txn(inv.invoice_id, { type: "payment", cents: 5000 });
    // Admin reopen: the stage leaves closed, the invoice stays, so A/R stays visible.
    await ok("admin", "mr_reopen", id, { p_request_id: id, p_reason: "Leak is back" });
    expect(await statuses(id)).toEqual(["partially_paid", "not_due", "open"]);
  });

  test("[W3] a cancelled job with a fee is billable; without a fee it is not", async () => {
    const fee = await newRequest("Cancelled with fee");
    await ok("admin", "mr_triage", fee, { p_request_id: fee, p_priority: "Normal", p_category: null });
    await ok("admin", "mr_cancel", fee, { p_request_id: fee, p_cancel_code: "other", p_note: "Trip", p_fee_cents: 7500 });
    expect(await statuses(fee)).toEqual(["unbilled", "not_due", "open"]);
    const inv = await issue(fee);
    expect(inv.total_cents).toBe(7500);

    const none = await newRequest("Cancelled, no fee");
    await ok("admin", "mr_cancel", none, { p_request_id: none, p_cancel_code: "duplicate", p_note: null, p_fee_cents: null });
    expect(await statuses(none)).toEqual(["not_billable", "not_due", "open"]);
    const refused = await act("admin", "fin_issue_invoice", none, { p_request_id: none, p_due_date: null });
    expect(refused.error?.hint).toBe("INVALID_TRANSITION");
  });
});

// ── Invoices and the ledger ────────────────────────────────────────

describe("[W3] invoices and the landlord ledger", () => {
  test("[W3] issue: closed only, total = final approved landlord price, LGM-<yyyy>-<seq>, net 15, one live invoice", async () => {
    const open = await newRequest("Still open");
    const early = await act("admin", "fin_issue_invoice", open, { p_request_id: open, p_due_date: null });
    expect(early.error?.hint).toBe("INVALID_TRANSITION");

    const id = await closedJob("Invoice me", { cents: 33333, bps: 1500 });
    const inv = await issue(id);
    expect(inv.total_cents).toBe(38333); // $333.33 at 15% → 5000¢ markup (plan §11 rounding check)
    expect(inv.invoice_number).toMatch(new RegExp(`^LGM-${new Date().getUTCFullYear()}-\\d{4,}$`));
    const [row] = await sql<{ due: string; status: string }>(
      `select due_date::text as due, status from public."MaintenanceInvoices" where id = $1`, [inv.invoice_id]);
    expect(row).toEqual({ due: addDays(utcToday(), 15), status: "issued" });

    const twice = await act("admin", "fin_issue_invoice", id, { p_request_id: id, p_due_date: null });
    expect(twice.error?.hint).toBe("INVOICE_EXISTS");
    const past = await closedJob("Past due date");
    const bad = await act("admin", "fin_issue_invoice", past, { p_request_id: past, p_due_date: addDays(utcToday(), -3) });
    expect([bad.error?.code, bad.error?.hint]).toEqual(["22023", "p_due_date"]);
    // Stale row_version.
    const stale = await rpc("admin", "fin_issue_invoice", { p_request_id: past, p_due_date: null, p_expected_version: 0, p_idempotency_key: randomUUID() });
    expect(stale.error?.hint).toBe("SUPERSEDED");

    // Numbers keep counting.
    const next = await issue(past, addDays(utcToday(), 30));
    expect(Number(next.invoice_number.split("-")[2])).toBe(Number(inv.invoice_number.split("-")[2]) + 1);
    // Finance does not move row_version (the request row is tenant-readable).
    const v = await rowVersion(past);
    await txn(next.invoice_id, { type: "payment", cents: 100 });
    expect(await rowVersion(past)).toBe(v);
  });

  test("[W3] ledger math: partial, overpayment refused, refund, credit, credit balance", async () => {
    const id = await closedJob("Ledger math");
    const inv = await issue(id); // 24000
    let env = await txn(inv.invoice_id, { type: "payment", cents: 10000 });
    expect(env.result).toMatchObject({ landlord_billing_status: "partially_paid", balance_cents: 14000 });
    const over = await txnRefused(inv.invoice_id, { type: "payment", cents: 14001 });
    expect([over.code, over.hint]).toEqual(["P0001", "OVERPAYMENT"]);
    expect(over.message).not.toMatch(/\d/);
    env = await txn(inv.invoice_id, { type: "payment", cents: 14000 });
    expect(env.result).toMatchObject({ landlord_billing_status: "paid", balance_cents: 0 });

    const tooMuch = await txnRefused(inv.invoice_id, { type: "refund", cents: 24001 });
    expect(tooMuch.hint).toBe("REFUND_EXCEEDS_PAID");
    env = await txn(inv.invoice_id, { type: "refund", cents: 4000 });
    expect(env.result).toMatchObject({ landlord_billing_status: "partially_paid", balance_cents: 4000 });
    env = await txn(inv.invoice_id, { type: "credit", cents: 4000, method: null });
    expect(env.result).toMatchObject({ landlord_billing_status: "paid", balance_cents: 0 });
    env = await txn(inv.invoice_id, { type: "credit", cents: 1000, method: null });
    expect(env.result).toMatchObject({ landlord_billing_status: "credit_balance", balance_cents: -1000 });

    const rows = await sql<{ type: string; amount_cents: number }>(
      `select type, amount_cents::int from public."LandlordTransactions" where invoice_id = $1 order by id`, [inv.invoice_id]);
    expect(rows.map((r) => [r.type, r.amount_cents])).toEqual([
      ["payment", 10000], ["payment", 14000], ["refund", -4000], ["credit", 4000], ["credit", 1000],
    ]);
    // Append-only, for every role.
    await expect(sql(`update public."LandlordTransactions" set amount_cents = 1 where invoice_id = $1`, [inv.invoice_id])).rejects.toThrow(/append-only/);
    await expect(sql(`delete from public."LandlordTransactions" where invoice_id = $1`, [inv.invoice_id])).rejects.toThrow(/append-only/);
  });

  test("[W3] refund reversing a payment: at most that payment; write-off clears the balance", async () => {
    const id = await closedJob("Refund and write off");
    const inv = await issue(id);
    const first = await txn(inv.invoice_id, { type: "payment", cents: 6000 });
    await txn(inv.invoice_id, { type: "payment", cents: 8000 });
    const over = await txnRefused(inv.invoice_id, { type: "refund", cents: 6001, reversesId: first.result.transaction_id });
    expect(over.hint).toBe("REFUND_EXCEEDS_PAID");
    await txn(inv.invoice_id, { type: "refund", cents: 6000, reversesId: first.result.transaction_id });
    const again = await txnRefused(inv.invoice_id, { type: "refund", cents: 1, reversesId: first.result.transaction_id });
    expect(again.hint).toBe("REFUND_EXCEEDS_PAID");
    const wrongType = await txnRefused(inv.invoice_id, { type: "payment", cents: 1, reversesId: first.result.transaction_id });
    expect([wrongType.code, wrongType.hint]).toEqual(["22023", "p_reverses_id"]);

    // paid 8000 of 24000: write off 16001 is too much, 16000 clears it.
    expect((await txnRefused(inv.invoice_id, { type: "write_off", cents: 16001, method: null })).hint).toBe("EXCEEDS_BALANCE");
    const env = await txn(inv.invoice_id, { type: "write_off", cents: 16000, method: null });
    expect(env.result).toMatchObject({ landlord_billing_status: "written_off", balance_cents: 0 });
    expect((await txnRefused(inv.invoice_id, { type: "write_off", cents: 1, method: null })).hint).toBe("EXCEEDS_BALANCE");
    expect((await txnRefused(inv.invoice_id, { type: "payment", cents: 1 })).hint).toBe("OVERPAYMENT");
  });

  test("[W3] void: refused while money is recorded; after a full refund it voids, the job is unbilled, and a new number is issued", async () => {
    const id = await closedJob("Void me");
    const inv = await issue(id);
    await txn(inv.invoice_id, { type: "payment", cents: 5000 });
    const blocked = await finRefused("admin", "fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "Wrong price" });
    expect(blocked.hint).toBe("HAS_PAYMENTS");
    await txn(inv.invoice_id, { type: "refund", cents: 5000 });
    const noReason = await finRefused("admin", "fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "  " });
    expect([noReason.code, noReason.hint]).toEqual(["22023", "p_reason"]);
    const env = await finOk("fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "Wrong price" });
    expect(env.result).toMatchObject({ invoice_id: inv.invoice_id, landlord_billing_status: "unbilled" });
    expect((await finRefused("admin", "fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "again" })).hint).toBe("INVALID_TRANSITION");
    expect((await txnRefused(inv.invoice_id, { type: "payment", cents: 1 })).hint).toBe("INVALID_TRANSITION");
    // Immutable except the move to void.
    await expect(sql(`update public."MaintenanceInvoices" set total_cents = 1 where id = $1`, [inv.invoice_id])).rejects.toThrow(/cannot be edited/);
    await expect(sql(`update public."MaintenanceInvoices" set status = 'issued', voided_at = null where id = $1`, [inv.invoice_id])).rejects.toThrow();
    const again = await issue(id);
    expect(again.invoice_number).not.toBe(inv.invoice_number);
    // The void reason is admin-only (event), not on the landlord-readable invoice.
    const [ev] = await sql<{ reason: string }>(
      `select reason from public."MaintenanceWorkflowEvents" where request_id = $1 and event_type = 'invoice_voided'`, [id]);
    expect(ev.reason).toBe("Wrong price");
  });

  test("[W3] input checks: type, amount, method, future dates", async () => {
    const id = await closedJob("Input checks");
    const inv = await issue(id);
    const cases: Array<[TxnArgs, string]> = [
      [{ type: "chargeback", cents: 100 }, "p_type"],
      [{ type: "payment", cents: 0 }, "p_amount_cents"],
      [{ type: "payment", cents: -5 }, "p_amount_cents"],
      [{ type: "payment", cents: 100, method: null }, "p_method"],
      [{ type: "payment", cents: 100, method: "bitcoin" }, "p_method"],
      [{ type: "payment", cents: 100, receivedAt: new Date(Date.now() + 5 * 86400000).toISOString() }, "p_received_at"],
    ];
    for (const [args, hint] of cases) {
      const e = await txnRefused(inv.invoice_id, args);
      expect([e.code, e.hint], JSON.stringify(args)).toEqual(["22023", hint]);
    }
    const missing = await finRefused("admin", "fin_record_landlord_txn", txnArgs(999999, { type: "payment", cents: 100 }));
    expect(missing.code).toBe("P0002");
    const noKey = await rpc("admin", "fin_record_landlord_txn", { ...txnArgs(inv.invoice_id, { type: "payment", cents: 100 }), p_idempotency_key: null });
    expect([noKey.error?.code, noKey.error?.hint]).toEqual(["22023", "p_idempotency_key"]);
  });
});

// ── Duplicate guard and replays ────────────────────────────────────

describe("[W3] duplicate guard and replays", () => {
  test("[W3] same method, reference and amount within 7 days is a soft POSSIBLE_DUPLICATE; record anyway works", async () => {
    const a = await closedJob("Dup A");
    const b = await closedJob("Dup B");
    const invA = await issue(a);
    const invB = await issue(b);
    await txn(invA.invoice_id, { type: "payment", cents: 5000, reference: "CHK-1001" });
    // Same landlord, other invoice, same check: flagged.
    const dup = await txnRefused(invB.invoice_id, { type: "payment", cents: 5000, reference: "CHK-1001" });
    expect([dup.code, dup.hint]).toEqual(["22023", "POSSIBLE_DUPLICATE"]);
    expect(dup.message).not.toMatch(/\d{3}/);
    // A different amount or reference is not a duplicate.
    await txn(invB.invoice_id, { type: "payment", cents: 4999, reference: "CHK-1001" });
    await txn(invB.invoice_id, { type: "payment", cents: 5000, reference: "CHK-1002" });
    // Record anyway.
    const forced = await txn(invB.invoice_id, { type: "payment", cents: 5000, reference: "CHK-1001", force: true });
    expect(forced.result.landlord_billing_status).toBe("partially_paid");
    const [ev] = await sql<{ forced: boolean }>(
      `select (payload ->> 'forced_duplicate')::boolean as forced from public."MaintenanceWorkflowEvents"
        where entity = 'landlord_transaction' and entity_id = $1`, [forced.result.transaction_id]);
    expect(ev.forced).toBe(true);
    // An old matching row (more than 7 days ago) does not trigger the guard.
    await sql(`alter table public."LandlordTransactions" disable trigger landlord_txn_append_only`);
    await sql(`update public."LandlordTransactions" set created_at = now() - interval '8 days' where reference = 'CHK-1002'`);
    await sql(`alter table public."LandlordTransactions" enable trigger landlord_txn_append_only`);
    await txn(invA.invoice_id, { type: "payment", cents: 5000, reference: "CHK-1002" });
  });

  test("[W3] a replay with the same key returns the same envelope and records once; a changed payload is refused", async () => {
    const id = await closedJob("Replay");
    const inv = await issue(id);
    const key = randomUUID();
    const args = { type: "payment", cents: 7000, reference: "ACH-77" };
    const first = await txn(inv.invoice_id, args, key);
    const second = await txn(inv.invoice_id, args, key);
    expect(second).toEqual(first);
    // "Record anyway" after a lost response replays too (the flag is not part of the identity).
    const third = await txn(inv.invoice_id, { ...args, force: true }, key);
    expect(third).toEqual(first);
    const [{ n }] = await sql<{ n: number }>(`select count(*)::int n from public."LandlordTransactions" where invoice_id = $1`, [inv.invoice_id]);
    expect(n).toBe(1);
    const [{ e }] = await sql<{ e: number }>(
      `select count(*)::int e from public."MaintenanceWorkflowEvents" where request_id = $1 and event_type = 'payment_recorded'`, [id]);
    expect(e).toBe(1);
    const changed = await fin("admin", "fin_record_landlord_txn", txnArgs(inv.invoice_id, { ...args, cents: 7001 }), key);
    expect([changed.error?.code, changed.error?.hint]).toEqual(["22023", "IDEMPOTENCY_KEY_REUSED"]);

    // Issue and payout replays too.
    const other = await closedJob("Replay issue");
    const issueKey = randomUUID();
    const v = await rowVersion(other);
    const i1 = await rpc("admin", "fin_issue_invoice", { p_request_id: other, p_due_date: null, p_expected_version: v, p_idempotency_key: issueKey });
    const i2 = await rpc("admin", "fin_issue_invoice", { p_request_id: other, p_due_date: null, p_expected_version: v, p_idempotency_key: issueKey });
    expect(i2.data).toEqual(i1.data);
    const payKey = randomUUID();
    const p1 = await payout("worker", [{ request_id: other }], { p_reference: "PO-1" }, payKey);
    const p2 = await payout("worker", [{ request_id: other }], { p_reference: "PO-1" }, payKey);
    expect(p1.error).toBeNull();
    expect(p2.data).toEqual(p1.data);
    const [{ items }] = await sql<{ items: number }>(`select count(*)::int items from public."WorkerPayoutItems" where request_id = $1`, [other]);
    expect(items).toBe(1);
  });
});

// ── Payouts ────────────────────────────────────────────────────────

describe("[W3] worker payouts", () => {
  test("[W3] a batch payout: default amounts, one item and one event per job, then the jobs are paid", async () => {
    const a = await closedJob("Batch A", { cents: 20000 });
    const b = await closedJob("Batch B", { cents: 15000 });
    const res = await payout("worker", [{ request_id: b }, { request_id: a }]);
    expect(res.error).toBeNull();
    expect(res.data.result).toMatchObject({ total_cents: 35000, request_ids: [a, b].sort((x, y) => x - y) });
    for (const id of [a, b]) {
      expect((await statuses(id))[1]).toBe("paid");
      const [{ n }] = await sql<{ n: number }>(
        `select count(*)::int n from public."MaintenanceWorkflowEvents" where request_id = $1 and event_type = 'payout_recorded'`, [id]);
      expect(n).toBe(1);
    }
    // Paying a job twice is refused (and the partial index backs it up).
    const twice = await payout("worker", [{ request_id: a }]);
    expect(twice.error?.hint).toBe("NOT_DUE");
    await expect(sql(
      `insert into public."WorkerPayoutItems" (payout_id, request_id, staff_id, price_version_id, amount_cents)
       select payout_id, request_id, staff_id, price_version_id, 1 from public."WorkerPayoutItems" where request_id = $1`, [a],
    )).rejects.toThrow(/duplicate key|unique/i);
  });

  test("[W3] payout rules: closed only, the job's own worker, a different amount needs a note", async () => {
    const open = await newRequest("Payout too early");
    expect((await payout("worker", [{ request_id: open }])).error?.hint).toBe("NOT_DUE");
    const id = await closedJob("Payout rules");
    const wrong = await payout("worker2", [{ request_id: id }]);
    expect([wrong.error?.code, wrong.error?.hint]).toEqual(["22023", "p_items"]);
    const noNote = await payout("worker", [{ request_id: id, amount_cents: 18000 }]);
    expect([noNote.error?.code, noNote.error?.hint]).toEqual(["22023", "p_note"]);
    const dupItems = await payout("worker", [{ request_id: id }, { request_id: id }]);
    expect(dupItems.error?.hint).toBe("p_items");
    const empty = await payout("worker", []);
    expect(empty.error?.hint).toBe("p_items");
    const withNote = await payout("worker", [{ request_id: id, amount_cents: 18000 }], { p_note: "Two hours less than quoted" });
    expect(withNote.error).toBeNull();
    const [item] = await sql<{ amount: number }>(`select amount_cents::int amount from public."WorkerPayoutItems" where request_id = $1`, [id]);
    expect(item.amount).toBe(18000);
    // The note is admin-only (event reason), never on a worker-readable row.
    const [ev] = await sql<{ reason: string }>(
      `select reason from public."MaintenanceWorkflowEvents" where request_id = $1 and event_type = 'payout_recorded'`, [id]);
    expect(ev.reason).toBe("Two hours less than quoted");
  });
});

// ── Visibility ─────────────────────────────────────────────────────

describe("[W3] who sees invoices and payouts", () => {
  test("[W3] the owning landlord sees their invoice; landlord2 and the tenant see nothing", async () => {
    const id = await closedJob("Visible to owner");
    const inv = await issue(id);
    await txn(inv.invoice_id, { type: "payment", cents: 9000, reference: "OWN-1" });

    const l = await view("landlord", id);
    expect(l.my_invoice).toEqual({
      invoice_number: inv.invoice_number, total_cents: 24000, paid_cents: 9000, balance_cents: 15000,
      status: "partially_paid", due_date: addDays(utcToday(), 15),
    });
    expect(l).not.toHaveProperty("finance");
    expect(l).not.toHaveProperty("my_payout");
    const mine = await rpc("landlord", "fin_my_invoices");
    expect(mine.error).toBeNull();
    expect(mine.data.find((r: any) => r.invoice_id === inv.invoice_id)).toMatchObject({
      request_id: id, total_cents: 24000, paid_cents: 9000, balance_cents: 15000, status: "partially_paid",
    });
    const tableRows = await clients.landlord.from("MaintenanceInvoices").select("id, total_cents").eq("id", inv.invoice_id);
    expect(tableRows.data).toHaveLength(1);
    const ledger = await clients.landlord.from("LandlordTransactions").select("amount_cents, reference").eq("invoice_id", inv.invoice_id);
    expect(ledger.data).toEqual([{ amount_cents: 9000, reference: "OWN-1" }]);
    for (const t of ["FinancialAdjustments", "MaintenanceRequestFinancials", "WorkerPayouts", "WorkerPayoutItems", "StaffPayoutAccounts", "ProcessorFees"]) {
      const res = await clients.landlord.from(t).select("*");
      expect(res.data ?? [], `landlord reads ${t}`).toEqual([]);
    }

    // landlord2: no request, no invoice, no ledger.
    expect((await rpc("landlord2", "get_request_workflow", { p_request_id: id })).error?.code).toBe("P0002");
    expect((await rpc("landlord2", "fin_my_invoices")).data).toEqual([]);
    for (const t of ["MaintenanceInvoices", "LandlordTransactions"]) {
      expect((await clients.landlord2.from(t).select("*")).data ?? [], `landlord2 reads ${t}`).toEqual([]);
    }

    // The tenant: no finance keys, no rows, no RPCs.
    const t = await view("tenant", id);
    for (const k of ["finance", "my_invoice", "my_payout"]) expect(t).not.toHaveProperty(k);
    for (const tbl of ["MaintenanceInvoices", "LandlordTransactions", "WorkerPayouts", "WorkerPayoutItems", "FinancialAdjustments", "MaintenanceRequestFinancials"]) {
      expect((await clients.tenant.from(tbl).select("*")).data ?? [], `tenant reads ${tbl}`).toEqual([]);
    }
    for (const fn of ["fin_my_invoices", "fin_my_payouts"]) expect((await rpc("tenant", fn)).error?.code).toBe("42501");
    expect((await rpc("tenant", "fin_my_billed", { p_year: 2026 })).error?.code).toBe("42501");
    expect((await rpc("tenant", "fin_report", { p_kind: "ar_aging" })).error?.code).toBe("42501");
  });

  test("[W3] the worker sees their own payout; other workers see nothing", async () => {
    const id = await closedJob("Visible to worker");
    // Closed, unpaid: due, own pay.
    expect((await view("worker", id)).my_payout).toEqual({ amount_cents: 20000, status: "due", paid_at: null });
    const res = await payout("worker", [{ request_id: id }], { p_reference: "ACH-W1" });
    const w = await view("worker", id);
    expect(w.my_payout).toMatchObject({ amount_cents: 20000, status: "paid" });
    expect(w.my_payout.paid_at).toBeTruthy();
    for (const k of ["finance", "my_invoice"]) expect(w).not.toHaveProperty(k);
    const mine = await rpc("worker", "fin_my_payouts");
    expect(mine.data.find((r: any) => r.request_id === id)).toMatchObject({
      payout_id: res.data.result.payout_id, amount_cents: 20000, status: "paid", reference: "ACH-W1",
    });
    expect((await clients.worker.from("WorkerPayouts").select("id").eq("id", res.data.result.payout_id)).data).toHaveLength(1);
    expect((await clients.worker.from("MaintenanceInvoices").select("*")).data ?? []).toEqual([]);

    for (const other of ["worker2", "worker3"] as const) {
      expect((await rpc(other, "get_request_workflow", { p_request_id: id })).error?.code).toBe("P0002");
      expect((await rpc(other, "fin_my_payouts")).data).toEqual([]);
      for (const t of ["WorkerPayouts", "WorkerPayoutItems"]) {
        expect((await clients[other].from(t).select("*")).data ?? [], `${other} reads ${t}`).toEqual([]);
      }
    }
    expect((await rpc("worker", "fin_my_invoices")).error?.code).toBe("42501");
    expect((await rpc("landlord", "fin_my_payouts")).error?.code).toBe("42501");
  });

  test("[W3] admin view: finance has the cache row plus invoice, transactions, payout items and adjustments", async () => {
    const id = await closedJob("Admin finance view");
    const inv = await issue(id);
    await txn(inv.invoice_id, { type: "payment", cents: 24000 });
    await payout("worker", [{ request_id: id }]);
    const v = await view("admin", id);
    expect(v.finance).toMatchObject({
      request_id: id, landlord_billing_status: "paid", worker_payout_status: "paid", settlement_status: "settled",
      invoiced_cents: 24000, landlord_paid_cents: 24000, landlord_balance_cents: 0, worker_paid_cents: 20000,
    });
    expect(v.finance.invoice).toMatchObject({ id: inv.invoice_id, invoice_number: inv.invoice_number, balance_cents: 0, ledger_status: "paid" });
    expect(v.finance.invoices).toHaveLength(1);
    expect(v.finance.transactions).toHaveLength(1);
    expect(v.finance.payout_items).toHaveLength(1);
    expect(v.finance.adjustments).toEqual([]);
  });

  test("[W3] finance events carry request_id and the payload keys the WS-6 fan-out reads", async () => {
    const id = await closedJob("Event payloads");
    const inv = await issue(id);
    await txn(inv.invoice_id, { type: "payment", cents: 5000 });
    await payout("worker", [{ request_id: id }]);
    const events = await sql<{ event_type: string; axis: string; payload: any }>(
      `select event_type, axis, payload from public."MaintenanceWorkflowEvents"
        where request_id = $1 and axis = 'financial' order by id`, [id]);
    const by = (t: string) => events.find((e) => e.event_type === t)!.payload;
    expect(by("invoice_issued")).toMatchObject({ landlord_id: world.landlord.id, invoice_number: inv.invoice_number, total_cents: 24000 });
    expect(by("payment_recorded")).toMatchObject({ landlord_id: world.landlord.id, amount_cents: 5000 });
    expect(by("payout_recorded")).toMatchObject({ staff_id: world.staff.worker.id, amount_cents: 20000 });
  });

  test("[W3] leak scan: landlords see only their own invoice amounts, workers only their own pay, tenants no money", async () => {
    // Read everything as every party once more.
    const ids = (await sql<{ id: number }>(`select id::int from public."MaintenanceRequests" where workflow_version = 2 order by id`)).map((r) => r.id);
    for (const p of ["worker", "worker2", "worker3", "tenant", "tenant2", "landlord", "landlord2"] as Persona[]) {
      for (const id of ids) await rpc(p, "get_request_workflow", { p_request_id: id });
      if (p.startsWith("worker")) await rpc(p, "fin_my_payouts");
      if (p.startsWith("landlord")) {
        await rpc(p, "fin_my_invoices");
        await rpc(p, "fin_my_billed", { p_year: new Date().getUTCFullYear() });
      }
    }
    const landlordOf: Record<string, number> = { landlord: world.landlord.id, landlord2: world.otherLandlord.id };
    const staffOf: Record<string, number> = { worker: world.staff.worker.id, worker2: world.staff.worker2.id, worker3: world.staff.worker3.id };
    const nums = async (q: string, params: unknown[]) => new Set((await sql<{ n: number | string }>(q, params)).map((r) => Number(r.n)));
    const landlordAllowed: Record<string, Set<number>> = {};
    for (const [p, l] of Object.entries(landlordOf)) {
      landlordAllowed[p] = await nums(
        `select total_cents n from public."MaintenanceInvoices" where landlord_id = $1
         union select abs(t.amount_cents) from public."LandlordTransactions" t join public."MaintenanceInvoices" i on i.id = t.invoice_id where i.landlord_id = $1
         union select (s).paid_cents from public."MaintenanceInvoices" i, lateral (select private.fin_invoice_sums(i.id) s) x where i.landlord_id = $1
         union select (s).balance_cents from public."MaintenanceInvoices" i, lateral (select private.fin_invoice_sums(i.id) s) x where i.landlord_id = $1
         union select landlord_price_cents from public."LandlordApprovals" where landlord_id = $1
         union select v.landlord_price_cents from public."MaintenancePriceVersions" v
           join public."MaintenanceRequests" r on r.id = v.request_id
           left join public."Units" u on u.id = r.unit_id
           join public."Properties" pr on pr.id = coalesce(r.property_id, u.property_id)
          where v.approved_at is not null and pr.landlord_id = $1`,
        [l],
      );
    }
    const workerAllowed: Record<string, Set<number>> = {};
    for (const [p, s] of Object.entries(staffOf)) {
      workerAllowed[p] = await nums(
        `select item.amount_cents n from public."WorkerPayoutItems" item join public."WorkerPayouts" po on po.id = item.payout_id where po.staff_id = $1
         union select worker_amount_cents from public."MaintenanceJobOffers" where staff_id = $1
         union select v.worker_comp_cents from public."MaintenancePriceVersions" v
           join public."MaintenanceRequests" r on r.id = v.request_id where r.assigned_staff_id = $1 and v.approved_at is not null`,
        [s],
      );
    }

    const pairs = (value: unknown, path = ""): Array<{ key: string; value: unknown }> => {
      if (Array.isArray(value)) return value.flatMap((v, i) => pairs(v, `${path}[${i}]`));
      if (value && typeof value === "object") {
        return Object.entries(value as Record<string, unknown>).flatMap(([k, v]) =>
          v && typeof v === "object" ? pairs(v, k) : [{ key: k, value: v }],
        );
      }
      return [];
    };
    const problems: string[] = [];
    const finSeen = SEEN.filter((s) => s.fn.startsWith("fin_") || s.fn === "get_request_workflow");
    expect(finSeen.length).toBeGreaterThan(50);
    for (const { p, fn, data } of finSeen) {
      for (const { key, value } of pairs(data)) {
        const where = `${p} ${fn} ${key}=${JSON.stringify(value)}`;
        if (p.startsWith("tenant")) {
          if (/cents|price|amount|markup|margin|profit|bps|cost|comp|invoice|payout|balance|paid/i.test(key)) problems.push(where);
        } else if (p.startsWith("worker")) {
          if (/markup|margin|profit|landlord|price|bps|cost|invoice|balance/i.test(key)) problems.push(where);
          if (/cents/.test(key) && value !== null && !workerAllowed[p].has(Number(value))) problems.push(`${where} (not their own)`);
        } else if (p.startsWith("landlord")) {
          if (/worker|markup|margin|profit|cost|comp|bps|payout/i.test(key)) problems.push(where);
          if (/cents/.test(key) && value !== null && !landlordAllowed[p].has(Number(value))) problems.push(`${where} (not theirs)`);
        }
      }
    }
    expect(problems).toEqual([]);
  });
});

// ── Authorization and the switch ───────────────────────────────────

describe("[W3] admin only, and the v2 switch", () => {
  test("[W3] every finance mutation and the report refuse non-admins (42501)", async () => {
    const id = await closedJob("Admins only");
    const inv = await issue(id);
    for (const p of ["worker", "landlord", "tenant"] as Persona[]) {
      expect((await act(p, "fin_issue_invoice", id, { p_request_id: id, p_due_date: null })).error?.code, `${p} issue`).toBe("42501");
      expect((await fin(p, "fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "x" })).error?.code).toBe("42501");
      expect((await fin(p, "fin_record_landlord_txn", txnArgs(inv.invoice_id, { type: "payment", cents: 1 }))).error?.code).toBe("42501");
      expect((await fin(p, "fin_record_payout", { p_staff_id: world.staff.worker.id, p_items: [{ request_id: id }], p_method: "ach", p_paid_at: null, p_reference: null, p_note: null })).error?.code).toBe("42501");
      expect((await fin(p, "fin_void_payout", { p_payout_id: 1, p_reason: "x" })).error?.code).toBe("42501");
      expect((await act(p, "fin_record_adjustment", id, { p_request_id: id, p_side: "landlord", p_amount_cents: 1, p_reason: "x" })).error?.code).toBe("42501");
      expect((await rpc(p, "fin_report", { p_kind: "exceptions" })).error?.code).toBe("42501");
    }
    // anon cannot even call them.
    const anon = await sqlAs("anon", `select has_function_privilege('anon', 'public.fin_report(text, date, date)', 'execute') as can`);
    expect(anon[0]).toEqual({ can: false });
  });

  test("[W3] with the switch off, finance mutations say FEATURE_OFF; reads keep working", async () => {
    const id = await closedJob("Switch off");
    const inv = await issue(id);
    await setSwitch(false);
    expect((await fin("admin", "fin_record_landlord_txn", txnArgs(inv.invoice_id, { type: "payment", cents: 1 }))).error?.hint).toBe("FEATURE_OFF");
    expect((await rpc("admin", "fin_report", { p_kind: "ar_aging" })).error).toBeNull();
    expect((await rpc("landlord", "fin_my_invoices")).error).toBeNull();
    await setSwitch(true);
  });

  test("[W3] v1 requests are NOT_V2 for invoicing", async () => {
    await setSwitch(false);
    const v1 = await newRequest("A v1 request");
    await setSwitch(true);
    const [r] = await sql<{ v: number }>(`select workflow_version v from public."MaintenanceRequests" where id = $1`, [v1]);
    expect(r.v).toBe(1);
    const res = await act("admin", "fin_issue_invoice", v1, { p_request_id: v1, p_due_date: null });
    expect(res.error?.hint).toBe("NOT_V2");
  });
});

// ── Reports ────────────────────────────────────────────────────────

describe("[W3] fin_report against seeded data", () => {
  let base: { profit: number; aged: number; cheap: number; dueOnly: number; paidLate: number; drift: number };

  beforeAll(async () => {
    world = await resetWorld({ trades: true });
    for (const p of Object.keys(clients) as Persona[]) clients[p] = await clientFor(p);
    await setSwitch(true);
    // A: invoiced, partly paid by check; worker paid. 20000 comp, 20% → 24000.
    const profit = await closedJob("Report A");
    // B: invoiced (net 15 → ages), unpaid. 10000 comp at 15% → 11500.
    const aged = await closedJob("Report B", { cents: 10000, bps: 1500 });
    // C: below cost (landlord price override 9000 on 10000 comp), uninvoiced.
    const cheap = await closedJob("Report C", { cents: 10000, override: 9000 });
    // D: landlord2's job, paid in full more than 7 days ago, payout still due.
    const paidLate = await closedJob("Report D", { landlord: "landlord2", staff: "worker2", cents: 5000, bps: 1000 });
    // E: worker due, uninvoiced.
    const dueOnly = await closedJob("Report E", { cents: 8000, bps: 1000 });
    // F: drift (a ledger row planted behind the RPCs' back).
    const drift = await closedJob("Report F", { cents: 1000, bps: 1000 });

    const invA = await issue(profit);
    await txn(invA.invoice_id, { type: "payment", cents: 10000, method: "check", reference: "CHK-500" });
    await txn(invA.invoice_id, { type: "payment", cents: 4000, method: "ach", reference: null });
    await payout("worker", [{ request_id: profit }]);
    await issue(aged);
    const invD = await issue(paidLate);
    await txn(invD.invoice_id, { type: "payment", cents: 5500, method: "zelle", reference: "Z-9", receivedAt: new Date(Date.now() - 10 * 86400000).toISOString() });
    const invF = await issue(drift);
    await sql(
      `insert into public."LandlordTransactions" (invoice_id, request_id, type, amount_cents, method, received_at)
       values ($1, $2, 'payment', 100, 'cash', now())`, [invF.invoice_id, drift]);
    base = { profit, aged, cheap, dueOnly, paidLate, drift };
  });

  const report = async (kind: string, from: string | null = null, to: string | null = null) => {
    const res = await rpc("admin", "fin_report", { p_kind: kind, p_from: from, p_to: to });
    expect(res.error, `${kind}: ${res.error?.message}`).toBeNull();
    return res.data as any[];
  };

  test("[W3] ar_aging: open balances per landlord in 0/30/60/90+ buckets as of a date", async () => {
    const today = await report("ar_aging");
    const mine = today.find((r) => r.landlord_id === world.landlord.id);
    // A: 24000 − 14000 = 10000; B: 11500; F: 1100 − 100 (planted) = 1000. All due in 15 days.
    expect(mine).toMatchObject({ invoice_count: 3, bucket_0_cents: 22500, bucket_30_cents: 0, bucket_60_cents: 0, bucket_90_cents: 0, balance_cents: 22500 });
    // landlord2 paid in full: not listed.
    expect(today.find((r) => r.landlord_id === world.otherLandlord.id)).toBeUndefined();
    // As of 50 days from now: 35 days late → the 30 bucket.
    const later = await report("ar_aging", null, addDays(utcToday(), 50));
    expect(later.find((r) => r.landlord_id === world.landlord.id)).toMatchObject({ bucket_0_cents: 0, bucket_30_cents: 22500 });
    const muchLater = await report("ar_aging", null, addDays(utcToday(), 120));
    expect(muchLater.find((r) => r.landlord_id === world.landlord.id)).toMatchObject({ bucket_90_cents: 22500 });
  });

  test("[W3] payouts_due lists closed jobs whose worker is still due, with the agreed pay", async () => {
    const rows = await report("payouts_due");
    const byId = new Map(rows.map((r) => [r.request_id, r]));
    expect(byId.has(base.profit)).toBe(false);
    expect(byId.get(base.aged)).toMatchObject({ amount_cents: 10000, staff_id: world.staff.worker.id });
    expect(byId.get(base.paidLate)).toMatchObject({ amount_cents: 5000, staff_id: world.staff.worker2.id, landlord_billing_status: "paid" });
    expect(byId.get(base.dueOnly)).toMatchObject({ amount_cents: 8000, landlord_billing_status: "unbilled" });
    // Date window: nothing closed yesterday.
    const y = addDays(utcToday(), -1);
    expect(await report("payouts_due", y, y)).toEqual([]);
  });

  test("[W3] job_profitability: comp, price, markup, profit, margin and flag per job; cost_known = false left out", async () => {
    const rows = await report("job_profitability");
    const byId = new Map(rows.map((r) => [r.request_id, r]));
    expect(byId.get(base.profit)).toMatchObject({
      original_worker_comp_cents: 20000, final_worker_comp_cents: 20000,
      original_landlord_price_cents: 24000, final_landlord_price_cents: 24000,
      markup_cents: 4000, markup_bps: 2000, profit_cents: 4000, margin_bps: 1667, markup_flag: "in_band", net_profit_cents: 4000,
    });
    expect(byId.get(base.cheap)).toMatchObject({ final_landlord_price_cents: 9000, profit_cents: -1000, markup_flag: "below_cost" });
    // Flag filter (client side) works off markup_flag.
    expect(rows.filter((r) => r.markup_flag === "below_cost").map((r) => r.request_id)).toEqual([base.cheap]);

    // A legacy snapshot with an unknown cost never appears.
    await setSwitch(false);
    const legacy = await newRequest("Legacy unknown cost");
    await setSwitch(true);
    const again = await report("job_profitability");
    expect(again.find((r) => r.request_id === legacy)).toBeUndefined();
    expect(again).toHaveLength(rows.length);
  });

  test("[W3] cash_in groups payments and refunds by method and reference in the window", async () => {
    const rows = await report("cash_in", addDays(utcToday(), -30), utcToday());
    const find = (m: string, ref: string | null) => rows.find((r) => r.method === m && r.reference === ref);
    expect(find("check", "CHK-500")).toMatchObject({ transaction_count: 1, payments_cents: 10000, net_cents: 10000 });
    expect(find("ach", null)).toMatchObject({ payments_cents: 4000 });
    expect(find("zelle", "Z-9")).toMatchObject({ payments_cents: 5500 });
    const recent = await report("cash_in", addDays(utcToday(), -2), utcToday());
    expect(recent.find((r) => r.method === "zelle")).toBeUndefined();
  });

  test("[W3] exceptions: closed but uninvoiced, payout pending after payment, negative margin, ledger drift", async () => {
    const rows = await report("exceptions");
    const kinds = (id: number) => rows.filter((r) => r.request_id === id).map((r) => r.kind).sort();
    expect(kinds(base.cheap)).toEqual(["closed_uninvoiced", "negative_margin"]);
    expect(kinds(base.dueOnly)).toEqual(["closed_uninvoiced"]);
    expect(kinds(base.paidLate)).toEqual(["payout_pending"]);
    expect(kinds(base.drift)).toEqual(["ledger_drift"]);
    expect(rows.find((r) => r.request_id === base.drift)).toMatchObject({ detail: "cache_mismatch" });
    expect(kinds(base.profit)).toEqual([]);
    expect(kinds(base.aged)).toEqual([]);
    // A recompute (any finance RPC) heals the drift.
    await ok("admin", "fin_record_adjustment", base.drift, { p_request_id: base.drift, p_side: "landlord", p_amount_cents: 1, p_reason: "Heal" });
    expect((await report("exceptions")).filter((r) => r.request_id === base.drift)).toEqual([]);
    const bad = await rpc("admin", "fin_report", { p_kind: "everything" });
    expect([bad.error?.code, bad.error?.hint]).toEqual(["22023", "p_kind"]);
  });

  test("[W3] fin_my_billed: the owner's issued invoices this year; admin sees all", async () => {
    const year = new Date().getUTCFullYear();
    const mine = (await rpc("landlord", "fin_my_billed", { p_year: year })).data as any[];
    expect(mine.map((r) => r.total_cents).sort((a, b) => a - b)).toEqual([1100, 11500, 24000]);
    expect(mine.every((r) => r.property_id === world.property.id)).toBe(true);
    const theirs = (await rpc("landlord2", "fin_my_billed", { p_year: year })).data as any[];
    expect(theirs.map((r) => r.total_cents)).toEqual([5500]);
    const all = (await rpc("admin", "fin_my_billed", { p_year: year })).data as any[];
    expect(all).toHaveLength(4);
    expect((await rpc("landlord", "fin_my_billed", { p_year: year - 5 })).data).toEqual([]);
  });
});

describe("[W3] finance × notifications integration (merged Wave 3)", () => {

  const landlordRows = async (requestId: number, kind: string) =>
    sql<{ title: string; body: string }>(
      `select r.title, r.body
         from public."NotificationRecipients" r
         join public.user_roles ur on ur.user_id = r.user_id and ur.role = 'landlord'
         left join public."MaintenanceWorkflowEvents" e on e.id = r.event_id
        where e.request_id = $1 and r.kind = $2`,
      [requestId, kind],
    );
  const sweep = (at: string) => sql(`select private.run_workflow_sweeps($1::timestamptz)`, [at]);

  test("[W3] issuing an invoice notifies the owning landlord with their amount only; overdue reminders stop once paid", async () => {
    const paid = await closedJob("Integration paid");
    const unpaid = await closedJob("Integration unpaid");
    const inv1 = await issue(paid);
    const inv2 = await issue(unpaid);

    const issued = await landlordRows(paid, "invoice_issued");
    expect(issued.length).toBe(1);
    // The landlord's text may show the invoice total but never the worker's pay.
    const [{ worker_comp_cents }] = await sql<{ worker_comp_cents: string }>(
      `select v.worker_comp_cents::text from public."MaintenancePriceVersions" v
         join public."MaintenanceInvoices" i on i.price_version_id = v.id where i.id = $1`,
      [inv1.invoice_id],
    );
    const workerDollars = (Number(worker_comp_cents) / 100).toFixed(2);
    expect(`${issued[0].title} ${issued[0].body}`).not.toContain(workerDollars);

    await txn(inv1.invoice_id, { type: "payment", cents: inv1.total_cents });

    // Well past the net-15 due date: only the unpaid invoice is chased.
    const later = new Date(Date.now() + 40 * 86_400_000).toISOString();
    await sweep(later);
    expect(await landlordRows(unpaid, "invoice_overdue")).toHaveLength(1);
    expect(await landlordRows(paid, "invoice_overdue")).toHaveLength(0);
    expect(inv2.invoice_id).toBeGreaterThan(0);

    const [overdue] = await landlordRows(unpaid, "invoice_overdue");
    expect(overdue.body).toContain(inv2.invoice_number);

    // Admins get one digest for the day.
    const digest = await sql<{ n: number; href: string }>(
      `select count(*)::int as n, min(r.href) as href
         from public."NotificationRecipients" r join public."MaintenanceWorkflowEvents" e on e.id = r.event_id
        where e.event_type = 'invoice_overdue_digest'`);
    expect(digest[0].n).toBeGreaterThanOrEqual(1);
    expect(digest[0].href).toBe("/finance");

    // Re-running the sweep is a no-op (dedupe keys): no second reminder, no second digest.
    await sweep(later);
    expect(await landlordRows(unpaid, "invoice_overdue")).toHaveLength(1);
    const again = await sql<{ n: number }>(
      `select count(*)::int as n from public."NotificationRecipients" r
         join public."MaintenanceWorkflowEvents" e on e.id = r.event_id where e.event_type = 'invoice_overdue_digest'`);
    expect(again[0].n).toBe(digest[0].n);
  });
});
