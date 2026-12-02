/**
 * W3 independent-review findings (draft PR #135): one regression test per
 * reproduced finding. Each failed before its fix.
 *
 *   M1  overdue reminder / digest quote the outstanding balance, not the total
 *   M2  the derived cache never drifts (lock order) — invariant after random ops
 *       (the racing [CON] tests are in tests/concurrency/w3-finance.test.ts)
 *   M3  credits and write-offs can be reversed, so such an invoice can be voided
 *   m2  a second worker after a reopen + reassignment can be paid; the first never twice
 *   m3  adjusted / clawback_pending resolve through fin_record_payout → settled
 *   m4  counterparties cannot read audit columns (recorded_by, created_by, …)
 *   m5  ar_aging respects p_from and judges "voided" as of p_to
 *   m6  fan-out failures are recorded where an admin can read them
 *   m7  the idempotency hash holds the raw date parameter, not "today"
 *   m8  no email outbox rows while email is dark; the dispatcher re-checks recipients
 *   +   the suspended admin2 gets 42501 on every fin_* mutation
 *
 * Round 2 (review threads on finance-card.tsx and w3_fin_recompute.sql):
 *   r2-A  adjusted / clawback_pending stay payable: Payouts due lists the signed
 *         outstanding, the admin view carries worker_balances, null = outstanding
 *   r2-B  status and settlement cover every worker of the job: a former worker's
 *         balance keeps the job open and can be settled; no second payout item
 *
 * Round 3 (follow-ups):
 *   r3-1  a stale view is refused (BALANCE_CHANGED) instead of flipping a
 *         clawback into a top-up or settling a different figure
 *   r3-2  a payout item is voided only after its worker's top-ups / clawbacks on
 *         the job (HAS_SETTLEMENTS), so no settlement item is left ownerless
 *
 * (m1, the client flag gate, is covered in tests/requirements/w3-flag-off.test.ts,
 * tests/unit/portal-nav.test.ts, src/client/hooks/use-router.test.ts and
 * src/client/components/settings/settings-page.flag.test.ts.)
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import { REPO_ROOT } from "../emulator/db";
import {
  clientFor,
  pngFile,
  resetWorld,
  serviceClient,
  signInApp,
  signOutApp,
  sql,
  sqlAs,
  type World,
} from "../support/harness";

type Persona = "admin" | "admin2" | "worker" | "worker2" | "tenant" | "landlord" | "landlord2";
type RpcError = { code: string; hint: string | null; message: string };
type RpcResult = { data: any; error: RpcError | null };
type Envelope = { request_id: number; row_version: number; work_stage: string; result: Record<string, any> };

let world: World;
const clients = {} as Record<Persona, SupabaseClient>;

async function setSetting(key: string, on: boolean): Promise<void> {
  await sql(
    `insert into public."Settings" (key, value) values ($1, $2)
     on conflict (key) do update set value = excluded.value`,
    [key, on ? "true" : "false"],
  );
}

const rpc = async (p: Persona, fn: string, args: Record<string, unknown> = {}): Promise<RpcResult> =>
  (await clients[p].rpc(fn, args)) as RpcResult;

const rowVersion = async (id: number): Promise<number> =>
  Number((await sql<{ v: number }>(`select row_version as v from public."MaintenanceRequests" where id = $1`, [id]))[0].v);

async function act(p: Persona, fn: string, requestId: number, args: Record<string, unknown>): Promise<RpcResult> {
  return rpc(p, fn, { ...args, p_expected_version: await rowVersion(requestId), p_idempotency_key: randomUUID() });
}

async function ok(p: Persona, fn: string, requestId: number, args: Record<string, unknown>): Promise<Envelope> {
  const res = await act(p, fn, requestId, args);
  expect(res.error, `${p} ${fn}: ${res.error?.message} (${res.error?.code}/${res.error?.hint})`).toBeNull();
  return res.data as Envelope;
}

const fin = (p: Persona, fn: string, args: Record<string, unknown>, key: string = randomUUID()) =>
  rpc(p, fn, { ...args, p_idempotency_key: key });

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

async function newRequest(title: string, unit: "a" | "other" = "a"): Promise<number> {
  const unitId = unit === "a" ? world.units.a.id : world.units.other.id;
  const propertyId = unit === "a" ? world.property.id : world.otherProperty.id;
  const tenantId = unit === "a" ? world.tenants.tenant.id : null;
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

/** Offer → accept → (owner approval if asked) → schedule → start → photo → complete → close. */
async function workToClose(id: number, staff: "worker" | "worker2", cents: number, landlord: "landlord" | "landlord2"): Promise<void> {
  const offer = await ok("admin", "mr_create_offer", id, {
    p_request_id: id, p_staff_id: world.staff[staff].id, p_lines: LABOR(cents), p_markup_bps: 2000,
    p_markup_flat_cents: null, p_landlord_override_cents: null, p_note: null, p_scope_worker: "Fix it",
    p_scope_landlord: "Repair", p_expires_at: null,
  });
  await ok(staff, "mr_worker_respond", id, { p_offer_id: offer.result.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
  const [pending] = await sql<{ id: string }>(
    `select id from public."LandlordApprovals" where request_id = $1 and status = 'pending' order by id desc limit 1`, [id]);
  if (pending) {
    await ok(landlord, "mr_landlord_decide", id, { p_approval_id: Number(pending.id), p_decision: "approve", p_note: null, p_target_cents: null });
  }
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
}

/** A closed job: 20000 comp at 20% → landlord price 24000 ($240). */
async function closedJob(title: string, opts: { staff?: "worker" | "worker2"; landlord?: "landlord" | "landlord2"; cents?: number } = {}): Promise<number> {
  const landlord = opts.landlord ?? "landlord";
  const id = await newRequest(title, landlord === "landlord2" ? "other" : "a");
  await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
  await workToClose(id, opts.staff ?? "worker", opts.cents ?? 20000, landlord);
  return id;
}

async function issue(id: number): Promise<{ invoice_id: number; invoice_number: string; total_cents: number }> {
  const env = await ok("admin", "fin_issue_invoice", id, { p_request_id: id, p_due_date: null });
  return env.result as { invoice_id: number; invoice_number: string; total_cents: number };
}

type TxnArgs = { type: string; cents: number; method?: string | null; reversesId?: number | null; receivedAt?: string | null };
const txnArgs = (invoice: number, t: TxnArgs) => ({
  p_invoice_id: invoice, p_type: t.type, p_amount_cents: t.cents, p_method: t.method === undefined ? "check" : t.method,
  p_received_at: t.receivedAt ?? null, p_reference: `ref-${randomUUID().slice(0, 8)}`,
  p_reverses_id: t.reversesId ?? null, p_force_duplicate: false,
});
const txn = (invoice: number, t: TxnArgs, key?: string) => finOk("fin_record_landlord_txn", txnArgs(invoice, t), key);
const txnRes = (invoice: number, t: TxnArgs) => fin("admin", "fin_record_landlord_txn", txnArgs(invoice, t));

const payout = (staff: "worker" | "worker2", items: Array<{ request_id: number; amount_cents?: number }>, extra: Record<string, unknown> = {}) =>
  fin("admin", "fin_record_payout", {
    p_staff_id: world.staff[staff].id, p_items: items, p_method: "ach", p_paid_at: null,
    p_reference: `po-${randomUUID().slice(0, 6)}`, p_note: null, ...extra,
  });

async function statuses(id: number): Promise<[string, string, string]> {
  const [row] = await sql<{ l: string; w: string; s: string }>(
    `select landlord_billing_status l, worker_payout_status w, settlement_status s
       from public."MaintenanceRequestFinancials" where request_id = $1`, [id]);
  return [row.l, row.w, row.s];
}

/** Requests whose cached row differs from a fresh fin_derive (updated_at aside), or v2 closed jobs with no row. */
async function drift(): Promise<Array<{ request_id: number; why: string }>> {
  return sql<{ request_id: number; why: string }>(
    `select c.request_id::int as request_id, 'mismatch' as why
       from public."MaintenanceRequestFinancials" c
       cross join lateral private.fin_derive(c.request_id) d
      where (to_jsonb(c) - 'updated_at') is distinct from (to_jsonb(d) - 'updated_at')
     union all
     select r.id::int, 'missing'
       from public."MaintenanceRequests" r
      where r.workflow_version = 2 and r.work_stage in ('closed', 'cancelled')
        and not exists (select 1 from public."MaintenanceRequestFinancials" c where c.request_id = r.id)`,
  );
}

const utcToday = () => new Date().toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

beforeAll(async () => {
  world = await resetWorld({ trades: true });
  for (const p of ["admin", "admin2", "worker", "worker2", "tenant", "landlord", "landlord2"] as Persona[]) {
    clients[p] = await clientFor(p);
  }
});

beforeEach(async () => {
  await setSetting("maintenance_workflow_v2_enabled", true);
  await setSetting("notifications_email_enabled", false);
});

afterAll(async () => {
  await setSetting("maintenance_workflow_v2_enabled", false);
  await setSetting("notifications_email_enabled", false);
});

// ── M1 ─────────────────────────────────────────────────────────────
// First in the file: the digest sums every overdue invoice in the database.
describe("[W3] M1 overdue reminders quote the outstanding balance", () => {
  test("[W3] total $240, paid $239: the landlord reminder and the admin digest both say $1.00 outstanding", async () => {
    const id = await closedJob("Overdue partial");
    const inv = await issue(id);
    expect(inv.total_cents).toBe(24000);
    await txn(inv.invoice_id, { type: "payment", cents: 23900 });

    await sql(`select private.run_workflow_sweeps(now() + interval '40 days')`);
    const reminder = await sql<{ body: string }>(
      `select r.body from public."NotificationRecipients" r
         join public."MaintenanceWorkflowEvents" e on e.id = r.event_id
        where e.request_id = $1 and r.kind = 'invoice_overdue' and r.user_id = $2`,
      [id, world.users.landlord.id],
    );
    expect(reminder).toHaveLength(1);
    expect(reminder[0].body).toContain(`${inv.invoice_number}`);
    expect(reminder[0].body).toContain("is past due: $1.00 outstanding");
    expect(reminder[0].body).not.toContain("$240.00");

    const digest = await sql<{ body: string }>(
      `select r.body from public."NotificationRecipients" r where r.kind = 'invoice_overdue_digest' and r.user_id = $1`,
      [world.users.admin.id],
    );
    expect(digest).toHaveLength(1);
    expect(digest[0].body).toContain("$1.00 outstanding");
    expect(digest[0].body).not.toContain("$240.00");
  });
});

// ── M3 ─────────────────────────────────────────────────────────────
describe("[W3] M3 credits and write-offs can be reversed; then the invoice voids", () => {
  test("[W3] credit $5 → void refused → reverse the credit → void succeeds", async () => {
    const id = await closedJob("Reverse a credit");
    const inv = await issue(id);
    const credit = await txn(inv.invoice_id, { type: "credit", cents: 500, method: null });
    const creditId = credit.result.transaction_id as number;
    expect((await finRefused("admin", "fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "Wrong job" })).hint)
      .toBe("HAS_PAYMENTS");

    // Not more than the credit; not a write-off reversing a credit; not a payment reversing anything.
    expect((await txnRes(inv.invoice_id, { type: "credit", cents: 501, method: null, reversesId: creditId })).error?.hint)
      .toBe("EXCEEDS_REVERSIBLE");
    expect((await txnRes(inv.invoice_id, { type: "write_off", cents: 500, method: null, reversesId: creditId })).error?.hint)
      .toBe("p_reverses_id");
    expect((await txnRes(inv.invoice_id, { type: "payment", cents: 500, reversesId: creditId })).error?.hint)
      .toBe("p_reverses_id");

    const rev = await txn(inv.invoice_id, { type: "credit", cents: 500, method: null, reversesId: creditId });
    expect(rev.result.balance_cents).toBe(24000);
    const [row] = await sql<{ amount: number; reverses: number }>(
      `select amount_cents::int amount, reverses_id::int reverses from public."LandlordTransactions" where id = $1`,
      [rev.result.transaction_id]);
    expect(row).toEqual({ amount: -500, reverses: creditId });
    // Reversed at most once in total.
    expect((await txnRes(inv.invoice_id, { type: "credit", cents: 1, method: null, reversesId: creditId })).error?.hint)
      .toBe("EXCEEDS_REVERSIBLE");
    const [ev] = await sql<{ n: number }>(
      `select count(*)::int n from public."MaintenanceWorkflowEvents" where request_id = $1 and event_type = 'credit_reversed'`, [id]);
    expect(ev.n).toBe(1);

    await finOk("fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "Wrong job" });
    expect((await statuses(id))[0]).toBe("unbilled");
    expect(await drift()).toEqual([]);
  });

  test("[W3] write-off → void refused → reverse the write-off (in two parts) → void succeeds", async () => {
    const id = await closedJob("Reverse a write-off");
    const inv = await issue(id);
    const wo = await txn(inv.invoice_id, { type: "write_off", cents: 24000, method: null });
    expect((await statuses(id))[0]).toBe("written_off");
    expect((await finRefused("admin", "fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "Undo" })).hint)
      .toBe("HAS_PAYMENTS");
    const woId = wo.result.transaction_id as number;
    await txn(inv.invoice_id, { type: "write_off", cents: 4000, method: null, reversesId: woId });
    expect((await statuses(id))[0]).toBe("invoiced");
    expect((await txnRes(inv.invoice_id, { type: "write_off", cents: 20001, method: null, reversesId: woId })).error?.hint)
      .toBe("EXCEEDS_REVERSIBLE");
    await txn(inv.invoice_id, { type: "write_off", cents: 20000, method: null, reversesId: woId });
    await finOk("fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "Undo" });
    expect((await statuses(id))[0]).toBe("unbilled");

    // The table backs the RPC up: a reversal must be negative, of the same type, on the same invoice.
    await expect(sql(
      `insert into public."LandlordTransactions" (invoice_id, request_id, type, amount_cents, method, received_at, reverses_id)
       values ($1, $2, 'credit', 100, 'other', now(), $3)`, [inv.invoice_id, id, woId],
    )).rejects.toThrow();
  });

  // PR #135 thread on landlord-txn-dialog.tsx: the admin dialog reverses a
  // credit / write-off with p_reverses_id; these pin what it relies on.
  test("[W3] a plain credit is a new positive row with no reverses_id; it keeps the void refused", async () => {
    const id = await closedJob("Plain credit");
    const inv = await issue(id);
    const credit = await txn(inv.invoice_id, { type: "credit", cents: 1500, method: null });
    expect(credit.result.balance_cents).toBe(22500);
    const [row] = await sql<{ amount: number; reverses: number | null; type: string }>(
      `select amount_cents::int amount, reverses_id::int reverses, type from public."LandlordTransactions" where id = $1`,
      [credit.result.transaction_id]);
    expect(row).toEqual({ amount: 1500, reverses: null, type: "credit" });
    const [ev] = await sql<{ n: number }>(
      `select count(*)::int n from public."MaintenanceWorkflowEvents" where request_id = $1 and event_type = 'credit_recorded'`, [id]);
    expect(ev.n).toBe(1);
    expect((await finRefused("admin", "fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "Wrong job" })).hint)
      .toBe("HAS_PAYMENTS");
  });

  test("[W3] a reversal cannot itself be reversed, nor reverse a credit on another invoice", async () => {
    const id = await closedJob("Reverse a reversal");
    const inv = await issue(id);
    const credit = await txn(inv.invoice_id, { type: "credit", cents: 800, method: null });
    const creditId = credit.result.transaction_id as number;
    const part = await txn(inv.invoice_id, { type: "credit", cents: 300, method: null, reversesId: creditId });
    expect((await txnRes(inv.invoice_id, { type: "credit", cents: 100, method: null, reversesId: part.result.transaction_id })).error?.hint)
      .toBe("p_reverses_id");

    const other = await closedJob("Other invoice");
    const otherInv = await issue(other);
    expect((await txnRes(otherInv.invoice_id, { type: "credit", cents: 100, method: null, reversesId: creditId })).error?.hint)
      .toBe("p_reverses_id");

    // The partial reversal left 500 of the 800: exactly that much more can go.
    expect((await txnRes(inv.invoice_id, { type: "credit", cents: 501, method: null, reversesId: creditId })).error?.hint)
      .toBe("EXCEEDS_REVERSIBLE");
    const rest = await txn(inv.invoice_id, { type: "credit", cents: 500, method: null, reversesId: creditId });
    expect(rest.result.balance_cents).toBe(24000);
    expect(await drift()).toEqual([]);
  });

  test("[W3] payment + credit + write-off: refund, reverse both → void → reissue", async () => {
    const id = await closedJob("Unwind everything");
    const inv = await issue(id);
    const pay = await txn(inv.invoice_id, { type: "payment", cents: 10000 });
    const credit = await txn(inv.invoice_id, { type: "credit", cents: 2000, method: null });
    const wo = await txn(inv.invoice_id, { type: "write_off", cents: 12000, method: null });
    expect(wo.result.balance_cents).toBe(0);

    await txn(inv.invoice_id, { type: "refund", cents: 10000, reversesId: pay.result.transaction_id });
    // Paid cash nets to zero, credits and write-offs do not yet: still refused.
    expect((await finRefused("admin", "fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "Wrong landlord" })).hint)
      .toBe("HAS_PAYMENTS");
    await txn(inv.invoice_id, { type: "credit", cents: 2000, method: null, reversesId: credit.result.transaction_id });
    expect((await finRefused("admin", "fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "Wrong landlord" })).hint)
      .toBe("HAS_PAYMENTS");
    await txn(inv.invoice_id, { type: "write_off", cents: 12000, method: null, reversesId: wo.result.transaction_id });

    const [sums] = await sql<{ paid: number; credited: number; written_off: number }>(
      `select paid_cents::int paid, credited_cents::int credited, written_off_cents::int written_off
         from private.fin_invoice_sums($1)`, [inv.invoice_id]);
    expect(sums).toEqual({ paid: 0, credited: 0, written_off: 0 });
    await finOk("fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "Wrong landlord" });
    expect((await statuses(id))[0]).toBe("unbilled");
    const again = await issue(id);
    expect(again.invoice_id).not.toBe(inv.invoice_id);
    expect(again.total_cents).toBe(24000);
    expect(await drift()).toEqual([]);
  });
});

// ── m2 ─────────────────────────────────────────────────────────────
describe("[W3] m2 payouts are per (request, worker)", () => {
  test("[W3] pay A → reopen → reassign to B → close → B is due → pay B → A can never be paid again", async () => {
    const id = await closedJob("Second worker", { staff: "worker" });
    expect((await payout("worker", [{ request_id: id }])).error).toBeNull();
    expect((await statuses(id))[1]).toBe("paid");

    await ok("admin", "mr_reopen", id, { p_request_id: id, p_reason: "Still leaking" });
    await ok("admin", "mr_reassign", id, { p_request_id: id, p_reason: "Sam is away" });
    await workToClose(id, "worker2", 15000, "landlord");

    // B is due for B's agreed pay, and fin_worker_payout agrees with fin_derive.
    expect((await statuses(id))[1]).toBe("due");
    const [b] = await sql<{ p: any; d: string }>(
      `select private.fin_worker_payout($1, $2) p, (private.fin_derive($1)).worker_payout_status d`, [id, world.staff.worker2.id]);
    expect(b.d).toBe("due");
    expect(b.p).toMatchObject({ status: "due", amount_cents: 15000 });
    const v = (await rpc("worker2", "get_request_workflow", { p_request_id: id })).data;
    expect(v.my_payout).toMatchObject({ status: "due", amount_cents: 15000 });

    const payB = await payout("worker2", [{ request_id: id }]);
    expect(payB.error, payB.error?.message).toBeNull();
    expect(await statuses(id)).toEqual([expect.any(String), "paid", expect.any(String)]);
    const [after] = await sql<{ p: any; a: any }>(
      `select private.fin_worker_payout($1, $2) p, private.fin_worker_payout($1, $3) a`,
      [id, world.staff.worker2.id, world.staff.worker.id]);
    expect(after.p).toMatchObject({ status: "paid", amount_cents: 15000 });
    expect(after.a).toMatchObject({ status: "paid", amount_cents: 20000 });
    const [{ paid }] = await sql<{ paid: number }>(
      `select worker_paid_cents::int paid from public."MaintenanceRequestFinancials" where request_id = $1`, [id]);
    expect(paid).toBe(35000);

    // A is not the job's worker any more, and is never paid twice (the index backs it up).
    const again = await payout("worker", [{ request_id: id }]);
    expect([again.error?.code, again.error?.hint]).toEqual(["22023", "p_items"]);
    await expect(sql(
      `insert into public."WorkerPayoutItems" (payout_id, request_id, staff_id, price_version_id, amount_cents)
       select payout_id, request_id, staff_id, price_version_id, 1 from public."WorkerPayoutItems"
        where request_id = $1 and staff_id = $2`, [id, world.staff.worker.id],
    )).rejects.toThrow(/duplicate key|unique/i);
    // Nor B.
    expect((await payout("worker2", [{ request_id: id }])).error?.hint).toBe("NOT_DUE");
    expect(await drift()).toEqual([]);
  });
});

// ── m3 ─────────────────────────────────────────────────────────────
describe("[W3] m3 adjusted / clawback_pending resolve", () => {
  test("[W3] an adjustment after payment is settled by a payout; a clawback by a clawback item; the request settles", async () => {
    const id = await closedJob("Adjust then settle");
    const inv = await issue(id);
    await txn(inv.invoice_id, { type: "payment", cents: 24000 });
    expect((await payout("worker", [{ request_id: id }])).error).toBeNull();
    expect(await statuses(id)).toEqual(["paid", "paid", "settled"]);

    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "worker", p_amount_cents: 1500, p_reason: "Extra part" });
    expect(await statuses(id)).toEqual(["paid", "adjusted", "open"]);
    // The settlement amount defaults to what is still owed; another amount needs a note.
    expect((await payout("worker", [{ request_id: id, amount_cents: 1000 }])).error?.hint).toBe("p_note");
    const top = await payout("worker", [{ request_id: id }]);
    expect(top.error, top.error?.message).toBeNull();
    expect(top.data.result.total_cents).toBe(1500);
    expect(await statuses(id)).toEqual(["paid", "paid", "settled"]);

    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "worker", p_amount_cents: -3000, p_reason: "Overpaid" });
    expect(await statuses(id)).toEqual(["paid", "clawback_pending", "open"]);
    const back = await payout("worker", [{ request_id: id }], { p_method: "zelle" });
    expect(back.error, back.error?.message).toBeNull();
    expect(back.data.result.total_cents).toBe(-3000);
    expect(await statuses(id)).toEqual(["paid", "paid", "settled"]);
    const items = await sql<{ kind: string; amount: number }>(
      `select kind, amount_cents::int amount from public."WorkerPayoutItems" where request_id = $1 order by id`, [id]);
    expect(items).toEqual([
      { kind: "payout", amount: 20000 },
      { kind: "adjustment", amount: 1500 },
      { kind: "clawback", amount: -3000 },
    ]);
    // Nothing left to pay.
    expect((await payout("worker", [{ request_id: id }])).error?.hint).toBe("NOT_DUE");
    expect(await drift()).toEqual([]);
  });
});

// ── Round 2: worker payouts after an adjustment, and former workers ───
type DueRow = { request_id: number; staff_id: number | null; worker_payout_status: string; amount_cents: number | null };
async function payoutsDue(id: number): Promise<DueRow[]> {
  const res = await rpc("admin", "fin_report", { p_kind: "payouts_due", p_from: null, p_to: null });
  expect(res.error, res.error?.message).toBeNull();
  return ((res.data ?? []) as DueRow[])
    .filter((r) => r.request_id === id)
    .map((r) => ({ request_id: r.request_id, staff_id: r.staff_id, worker_payout_status: r.worker_payout_status, amount_cents: r.amount_cents }));
}
type Balance = { staff_id: number | null; status: string; outstanding_cents: number | null; is_assigned: boolean };
async function balances(id: number): Promise<Balance[]> {
  const v = (await rpc("admin", "get_request_workflow", { p_request_id: id })).data;
  return (v.finance.worker_balances as Array<Balance & { staff_name: string | null }>).map(
    ({ staff_id, status, outstanding_cents, is_assigned }) => ({ staff_id, status, outstanding_cents, is_assigned }));
}

describe("[W3] r2-A an adjusted / clawback_pending job stays payable on the card and in Payouts due", () => {
  test("[W3] pay → worker adjustment → listed with the outstanding amount (signed) → settle with the default → settled", async () => {
    const id = await closedJob("Payable after adjustment");
    const sam = world.staff.worker.id;
    const inv = await issue(id);
    await txn(inv.invoice_id, { type: "payment", cents: 24000 });
    expect(await payoutsDue(id)).toEqual([{ request_id: id, staff_id: sam, worker_payout_status: "due", amount_cents: 20000 }]);
    expect((await payout("worker", [{ request_id: id }])).error).toBeNull();
    expect(await payoutsDue(id)).toEqual([]);

    // + 15.00 owed to the worker: listed for the outstanding, not the agreed pay.
    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "worker", p_amount_cents: 1500, p_reason: "Extra part" });
    expect(await statuses(id)).toEqual(["paid", "adjusted", "open"]);
    expect(await payoutsDue(id)).toEqual([{ request_id: id, staff_id: sam, worker_payout_status: "adjusted", amount_cents: 1500 }]);
    expect(await balances(id)).toEqual([{ staff_id: sam, status: "adjusted", outstanding_cents: 1500, is_assigned: true }]);
    // The client sends null when the typed amount equals that default: null means "the outstanding".
    const top = await payout("worker", [{ request_id: id, amount_cents: null as unknown as number }]);
    expect(top.error, top.error?.message).toBeNull();
    expect(top.data.result.total_cents).toBe(1500);
    expect(await statuses(id)).toEqual(["paid", "paid", "settled"]);
    expect(await payoutsDue(id)).toEqual([]);

    // − 30.00 owed back: listed negative; settled by a clawback item.
    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "worker", p_amount_cents: -3000, p_reason: "Overpaid" });
    expect(await payoutsDue(id)).toEqual([{ request_id: id, staff_id: sam, worker_payout_status: "clawback_pending", amount_cents: -3000 }]);
    expect(await balances(id)).toEqual([{ staff_id: sam, status: "clawback_pending", outstanding_cents: -3000, is_assigned: true }]);
    const back = await payout("worker", [{ request_id: id, amount_cents: 3000 }]);
    expect(back.error, back.error?.message).toBeNull();
    expect(back.data.result.total_cents).toBe(-3000);
    expect(await statuses(id)).toEqual(["paid", "paid", "settled"]);
    expect(await payoutsDue(id)).toEqual([]);
    expect(await drift()).toEqual([]);
  });
});

describe("[W3] r2-B payout status and settlement cover every worker of the job", () => {
  test("[W3] pay A → adjust → reopen → reassign to B → close → pay B: not settled; A's clawback settles it; a second live payout item stays refused", async () => {
    const id = await closedJob("Two workers, one balance", { staff: "worker" });
    const a = world.staff.worker.id;
    const b = world.staff.worker2.id;
    expect((await payout("worker", [{ request_id: id }])).error).toBeNull();
    expect((await statuses(id))[1]).toBe("paid");

    // A was overpaid by $20 (recorded after A's payout, so it is A's).
    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "worker", p_amount_cents: -2000, p_reason: "Part returned" });
    expect((await statuses(id))[1]).toBe("clawback_pending");

    await ok("admin", "mr_reopen", id, { p_request_id: id, p_reason: "Still leaking" });
    await ok("admin", "mr_reassign", id, { p_request_id: id, p_reason: "Sam is away" });
    await workToClose(id, "worker2", 15000, "landlord");
    // The landlord is billed the final price and pays in full, so only the worker side can hold settlement open.
    const inv = await issue(id);
    await txn(inv.invoice_id, { type: "payment", cents: inv.total_cents });
    // B is due; A's balance is still there.
    expect((await statuses(id))[1]).toBe("due");
    expect(await payoutsDue(id)).toEqual([
      { request_id: id, staff_id: a, worker_payout_status: "clawback_pending", amount_cents: -2000 },
      { request_id: id, staff_id: b, worker_payout_status: "due", amount_cents: 15000 },
    ].sort((x, y) => (x.staff_id as number) - (y.staff_id as number)));

    const payB = await payout("worker2", [{ request_id: id }]);
    expect(payB.error, payB.error?.message).toBeNull();
    // Before the fix this read paid / settled: A's balance dropped out with the reassignment.
    expect(await statuses(id)).toEqual(["paid", "clawback_pending", "open"]);
    expect(await balances(id)).toEqual([
      { staff_id: b, status: "paid", outstanding_cents: 0, is_assigned: true },
      { staff_id: a, status: "clawback_pending", outstanding_cents: -2000, is_assigned: false },
    ]);
    expect(await payoutsDue(id)).toEqual([{ request_id: id, staff_id: a, worker_payout_status: "clawback_pending", amount_cents: -2000 }]);

    // The former worker A can settle (a clawback item, not a second payout item).
    const backA = await payout("worker", [{ request_id: id }]);
    expect(backA.error, backA.error?.message).toBeNull();
    expect(backA.data.result.total_cents).toBe(-2000);
    expect(await statuses(id)).toEqual(["paid", "paid", "settled"]);
    expect(await payoutsDue(id)).toEqual([]);

    // A later worker adjustment belongs to the worker paid last (B), never to both.
    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "worker", p_amount_cents: 700, p_reason: "Extra trip" });
    expect(await balances(id)).toEqual([
      { staff_id: b, status: "adjusted", outstanding_cents: 700, is_assigned: true },
      { staff_id: a, status: "paid", outstanding_cents: 0, is_assigned: false },
    ]);
    // A has nothing outstanding: refused as another worker's job.
    const againA = await payout("worker", [{ request_id: id }]);
    expect([againA.error?.code, againA.error?.hint]).toEqual(["22023", "p_items"]);
    const topB = await payout("worker2", [{ request_id: id }]);
    expect(topB.error, topB.error?.message).toBeNull();
    expect(await statuses(id)).toEqual(["paid", "paid", "settled"]);

    const items = await sql<{ staff: number; kind: string; amount: number }>(
      `select staff_id::int staff, kind, amount_cents::int amount from public."WorkerPayoutItems" where request_id = $1 order by id`, [id]);
    expect(items).toEqual([
      { staff: a, kind: "payout", amount: 20000 },
      { staff: b, kind: "payout", amount: 15000 },
      { staff: a, kind: "clawback", amount: -2000 },
      { staff: b, kind: "adjustment", amount: 700 },
    ]);
    // Nobody gets a second live payout item: the RPC says so, and the index backs it up.
    expect((await payout("worker2", [{ request_id: id }])).error?.hint).toBe("NOT_DUE");
    await expect(sql(
      `insert into public."WorkerPayoutItems" (payout_id, request_id, staff_id, price_version_id, amount_cents)
       select payout_id, request_id, staff_id, price_version_id, 1 from public."WorkerPayoutItems"
        where request_id = $1 and staff_id = $2 and kind = 'payout'`, [id, a],
    )).rejects.toThrow(/duplicate key|unique/i);
    expect(await drift()).toEqual([]);
  });

  test("[W3] a former worker with an adjustment owed is paid an adjustment item while the assigned worker is still due", async () => {
    const id = await closedJob("Former worker owed", { staff: "worker" });
    const a = world.staff.worker.id;
    expect((await payout("worker", [{ request_id: id }])).error).toBeNull();
    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "worker", p_amount_cents: 2500, p_reason: "After-hours call" });
    await ok("admin", "mr_reopen", id, { p_request_id: id, p_reason: "Again" });
    await ok("admin", "mr_reassign", id, { p_request_id: id, p_reason: "Other trade" });
    // Reopened: nothing can be recorded until the job is closed again.
    expect((await payout("worker", [{ request_id: id }])).error?.hint).toBe("NOT_DUE");
    await workToClose(id, "worker2", 12000, "landlord");

    const payA = await payout("worker", [{ request_id: id }]);
    expect(payA.error, payA.error?.message).toBeNull();
    expect(payA.data.result.total_cents).toBe(2500);
    expect(await balances(id)).toEqual([
      { staff_id: world.staff.worker2.id, status: "due", outstanding_cents: null, is_assigned: true },
      { staff_id: a, status: "paid", outstanding_cents: 0, is_assigned: false },
    ]);
    expect((await statuses(id))[1]).toBe("due");
    expect(await drift()).toEqual([]);
  });
});

// ── Round 3: stale views and voids ───────────────────────────────────
type Expect = { request_id: number; amount_cents?: number | null; expected_kind?: string; expected_default_cents?: number };
const payoutItemsOf = async (id: number) =>
  sql<{ staff: number; kind: string; amount: number; voided: boolean }>(
    `select staff_id::int staff, kind, amount_cents::int amount, voided from public."WorkerPayoutItems" where request_id = $1 order by id`, [id]);
const payoutIdOf = async (id: number, staff: number, kind: string) =>
  Number((await sql<{ p: string }>(
    `select payout_id p from public."WorkerPayoutItems" where request_id = $1 and staff_id = $2 and kind = $3 and not voided order by id desc limit 1`,
    [id, staff, kind]))[0].p);
const voidPayout = (payoutId: number) => fin("admin", "fin_void_payout", { p_payout_id: payoutId, p_reason: "Bounced" });

describe("[W3] r3-1 a stale view never flips the direction or settles a different figure", () => {
  test("[W3] shown 'collect $30 clawback'; another admin adds +$50 → the default submit is refused (BALANCE_CHANGED); nothing is written", async () => {
    const id = await closedJob("Stale clawback");
    expect((await payout("worker", [{ request_id: id }])).error).toBeNull();
    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "worker", p_amount_cents: -3000, p_reason: "Overpaid" });
    // What the first admin's card showed.
    const shown: Expect = { request_id: id, amount_cents: null, expected_kind: "clawback", expected_default_cents: 3000 };

    // Meanwhile another admin records +$50: the worker is now owed $20.
    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "worker", p_amount_cents: 5000, p_reason: "Missed a day" });
    expect((await statuses(id))[1]).toBe("adjusted");

    const stale = await payout("worker", [shown as never]);
    expect([stale.error?.code, stale.error?.hint]).toEqual(["P0001", "BALANCE_CHANGED"]);
    // Without the guard this wrote an adjustment item paying the worker $20.
    expect(await payoutItemsOf(id)).toEqual([{ staff: world.staff.worker.id, kind: "payout", amount: 20000, voided: false }]);
    expect((await statuses(id))[1]).toBe("adjusted");

    // Same direction, different figure: also refused, also with an explicit amount.
    const figure = await payout("worker", [{ request_id: id, expected_kind: "adjustment", expected_default_cents: 1500 } as never]);
    expect(figure.error?.hint).toBe("BALANCE_CHANGED");
    const typed = await payout("worker", [{ request_id: id, amount_cents: 1500, expected_kind: "adjustment", expected_default_cents: 1500 } as never],
      { p_note: "Partial" });
    expect(typed.error?.hint).toBe("BALANCE_CHANGED");
    // A bad kind is bad input.
    expect((await payout("worker", [{ request_id: id, expected_kind: "refund" } as never])).error?.hint).toBe("p_items");

    // After a reload (the current view), it settles.
    const fresh = await payout("worker", [{ request_id: id, amount_cents: null, expected_kind: "adjustment", expected_default_cents: 2000 } as never]);
    expect(fresh.error, fresh.error?.message).toBeNull();
    expect(fresh.data.result.total_cents).toBe(2000);
    expect((await statuses(id))[1]).toBe("paid");
    expect(await drift()).toEqual([]);
  });

  test("[W3] a due payout carries the agreed pay as its expectation; callers that send none still work", async () => {
    const id = await closedJob("Due with expectation");
    const wrong = await payout("worker", [{ request_id: id, expected_kind: "adjustment", expected_default_cents: 20000 } as never]);
    expect(wrong.error?.hint).toBe("BALANCE_CHANGED");
    const res = await payout("worker", [{ request_id: id, expected_kind: "payout", expected_default_cents: 20000 } as never]);
    expect(res.error, res.error?.message).toBeNull();
    const plain = await closedJob("Due without expectation");
    expect((await payout("worker", [{ request_id: plain }])).error).toBeNull();
  });
});

describe("[W3] r3-2 a payout is voided only after the top-ups / clawbacks it anchors", () => {
  test("[W3] assigned worker: payout with a live top-up → refused (HAS_SETTLEMENTS); void the top-up, then the payout → due again", async () => {
    const id = await closedJob("Void order, assigned");
    const sam = world.staff.worker.id;
    expect((await payout("worker", [{ request_id: id }])).error).toBeNull();
    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "worker", p_amount_cents: 1500, p_reason: "Extra part" });
    expect((await payout("worker", [{ request_id: id }])).error).toBeNull();
    expect((await statuses(id))[1]).toBe("paid");

    const first = await voidPayout(await payoutIdOf(id, sam, "payout"));
    expect([first.error?.code, first.error?.hint]).toEqual(["P0001", "HAS_SETTLEMENTS"]);
    expect((await voidPayout(await payoutIdOf(id, sam, "adjustment"))).error).toBeNull();
    expect((await statuses(id))[1]).toBe("adjusted");
    expect((await voidPayout(await payoutIdOf(id, sam, "payout"))).error).toBeNull();
    expect((await statuses(id))[1]).toBe("due");
    // Nothing live is left over to skew the next payment.
    expect((await payoutItemsOf(id)).filter((i) => !i.voided)).toEqual([]);
    expect(await drift()).toEqual([]);
  });

  test("[W3] former worker: their clawback first, then their payout; afterwards they are off the job and nothing of theirs is live", async () => {
    const id = await closedJob("Void order, former", { staff: "worker" });
    const a = world.staff.worker.id;
    const b = world.staff.worker2.id;
    expect((await payout("worker", [{ request_id: id }])).error).toBeNull();
    await ok("admin", "fin_record_adjustment", id, { p_request_id: id, p_side: "worker", p_amount_cents: -2000, p_reason: "Part returned" });
    await ok("admin", "mr_reopen", id, { p_request_id: id, p_reason: "Again" });
    await ok("admin", "mr_reassign", id, { p_request_id: id, p_reason: "Other trade" });
    await workToClose(id, "worker2", 15000, "landlord");
    expect((await payout("worker2", [{ request_id: id }])).error).toBeNull();
    expect((await payout("worker", [{ request_id: id }])).error).toBeNull(); // A's clawback

    expect((await voidPayout(await payoutIdOf(id, a, "payout"))).error?.hint).toBe("HAS_SETTLEMENTS");
    expect((await voidPayout(await payoutIdOf(id, a, "clawback"))).error).toBeNull();
    expect(await balances(id)).toEqual([
      { staff_id: b, status: "paid", outstanding_cents: 0, is_assigned: true },
      { staff_id: a, status: "clawback_pending", outstanding_cents: -2000, is_assigned: false },
    ]);
    expect((await voidPayout(await payoutIdOf(id, a, "payout"))).error).toBeNull();
    // A is off the job's payout: no live item of A's counts anywhere.
    expect(await balances(id)).toEqual([{ staff_id: b, status: "paid", outstanding_cents: 0, is_assigned: true }]);
    expect((await payoutItemsOf(id)).filter((i) => !i.voided)).toEqual([{ staff: b, kind: "payout", amount: 15000, voided: false }]);
    const [{ paid }] = await sql<{ paid: number }>(
      `select worker_paid_cents::int paid from public."MaintenanceRequestFinancials" where request_id = $1`, [id]);
    expect(paid).toBe(15000);
    expect((await payout("worker", [{ request_id: id }])).error?.hint).toBe("p_items");
    expect(await drift()).toEqual([]);
  });
});

// ── M2 (single-connection invariant) ───────────────────────────────
describe("[W3] M2 the cache equals fin_derive after any series of finance operations", () => {
  test("[W3] scheduled-invariant check: 60 random finance operations, then no drift on any request", async () => {
    // mulberry32: deterministic, so a failure reproduces.
    let seed = 0x5eed1234;
    const rand = () => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const pick = <T,>(xs: readonly T[]): T => xs[Math.floor(rand() * xs.length)];
    const ids = [await closedJob("Random A"), await closedJob("Random B"), await closedJob("Random C")];
    for (const id of ids.slice(0, 2)) await issue(id);

    const live = async (id: number) =>
      (await sql<{ id: number }>(`select id::int from public."MaintenanceInvoices" where request_id = $1 and status = 'issued'`, [id]))[0]?.id;
    const ops = ["pay", "refund", "credit", "reverse_credit", "write_off", "reverse_write_off", "adj_worker", "adj_landlord",
      "dispute", "payout", "void_payout", "void_invoice", "issue"] as const;
    let applied = 0;
    for (let i = 0; i < 60; i++) {
      const id = pick(ids);
      const op = pick(ops);
      const inv = await live(id);
      const amount = 100 * (1 + Math.floor(rand() * 60));
      let res: RpcResult | null = null;
      switch (op) {
        case "pay": case "refund": case "credit": case "write_off": {
          const type = op === "pay" ? "payment" : op;
          if (inv) res = await txnRes(inv, { type, cents: amount, method: type === "payment" || type === "refund" ? "check" : null });
          break;
        }
        case "reverse_credit": case "reverse_write_off": {
          const type = op === "reverse_credit" ? "credit" : "write_off";
          const [orig] = await sql<{ id: number }>(
            `select id::int from public."LandlordTransactions" where invoice_id = $1 and type = $2 and reverses_id is null order by id desc limit 1`,
            [inv ?? 0, type]);
          if (orig) res = await txnRes(inv!, { type, cents: Math.min(amount, 100), method: null, reversesId: orig.id });
          break;
        }
        case "adj_worker": case "adj_landlord":
          res = await act("admin", "fin_record_adjustment", id, {
            p_request_id: id, p_side: op === "adj_worker" ? "worker" : "landlord",
            p_amount_cents: rand() < 0.5 ? -amount : amount, p_reason: "Random",
          });
          break;
        case "dispute": {
          const [{ open }] = await sql<{ open: boolean }>(`select (private.fin_derive($1)).dispute_open as open`, [id]);
          res = await act("admin", "fin_record_adjustment", id, {
            p_request_id: id, p_side: "landlord", p_amount_cents: 0, p_reason: "Random", p_kind: open ? "dispute_resolved" : "dispute",
          });
          break;
        }
        case "payout":
          res = await payout("worker", [{ request_id: id }]);
          break;
        case "void_payout": {
          const [po] = await sql<{ id: number }>(
            `select p.id::int from public."WorkerPayouts" p join public."WorkerPayoutItems" i on i.payout_id = p.id
              where i.request_id = $1 and p.status <> 'void' order by p.id desc limit 1`, [id]);
          if (po) res = await fin("admin", "fin_void_payout", { p_payout_id: po.id, p_reason: "Random" });
          break;
        }
        case "void_invoice":
          if (inv) res = await fin("admin", "fin_void_invoice", { p_invoice_id: inv, p_reason: "Random" });
          break;
        case "issue":
          if (!inv) res = await act("admin", "fin_issue_invoice", id, { p_request_id: id, p_due_date: null });
          break;
      }
      if (res && !res.error) applied += 1;
    }
    expect(applied).toBeGreaterThan(15);
    expect(await drift()).toEqual([]);
    const exceptions = (await rpc("admin", "fin_report", { p_kind: "exceptions" })).data as Array<{ kind: string; detail: string }>;
    expect(exceptions.filter((e) => e.kind === "ledger_drift")).toEqual([]);
  });
});

// ── m4 ─────────────────────────────────────────────────────────────
describe("[W3] m4 counterparties never read audit columns", () => {
  test("[W3] landlord: no recorded_by / idempotency_key / issued_by; worker: no created_by / idempotency_key (REST and SQL); admin keeps them", async () => {
    const id = await closedJob("Audit columns");
    const inv = await issue(id);
    await txn(inv.invoice_id, { type: "payment", cents: 1000 });
    expect((await payout("worker", [{ request_id: id }])).error).toBeNull();

    for (const cols of ["recorded_by", "idempotency_key", "*"]) {
      const res = await clients.landlord.from("LandlordTransactions").select(cols).eq("invoice_id", inv.invoice_id);
      expect(res.error, `landlord LandlordTransactions.${cols}`).not.toBeNull();
    }
    for (const cols of ["issued_by", "voided_by", "idempotency_key"]) {
      expect((await clients.landlord.from("MaintenanceInvoices").select(cols)).error, `landlord MaintenanceInvoices.${cols}`).not.toBeNull();
    }
    for (const cols of ["created_by", "idempotency_key", "*"]) {
      expect((await clients.worker.from("WorkerPayouts").select(cols)).error, `worker WorkerPayouts.${cols}`).not.toBeNull();
    }
    // The business columns still read.
    const ledger = await clients.landlord.from("LandlordTransactions").select("id, amount_cents, method").eq("invoice_id", inv.invoice_id);
    expect(ledger.error).toBeNull();
    expect(ledger.data).toHaveLength(1);
    const own = await clients.worker.from("WorkerPayouts").select("id, total_cents, paid_at");
    expect(own.error).toBeNull();
    expect(own.data!.length).toBeGreaterThan(0);

    await expect(sqlAs("landlord", `select recorded_by from public."LandlordTransactions"`)).rejects.toMatchObject({ code: "42501" });
    await expect(sqlAs("landlord", `select idempotency_key from public."LandlordTransactions"`)).rejects.toMatchObject({ code: "42501" });
    await expect(sqlAs("worker", `select created_by from public."WorkerPayouts"`)).rejects.toMatchObject({ code: "42501" });
    await expect(sqlAs("worker", `select idempotency_key from public."WorkerPayouts"`)).rejects.toMatchObject({ code: "42501" });
    expect(await sqlAs("landlord", `select count(*)::int n from public."LandlordTransactions" where invoice_id = $1`, [inv.invoice_id]))
      .toEqual([{ n: 1 }]);

    // Admin: the whole rows, through the finance view.
    const admin = (await rpc("admin", "get_request_workflow", { p_request_id: id })).data;
    expect(admin.finance.transactions[0].recorded_by).toBe(world.users.admin.id);
    expect(admin.finance.transactions[0].idempotency_key).toBeTruthy();
    expect((await clients.admin.from("LandlordTransactions").select("id, amount_cents").eq("invoice_id", inv.invoice_id)).data)
      .toHaveLength(1);
  });

  test("[W3] the client never reads the finance tables directly (only the fin_* RPCs)", () => {
    const files: string[] = [];
    const walk = (dir: string) => {
      for (const name of readdirSync(dir)) {
        const p = join(dir, name);
        if (statSync(p).isDirectory()) walk(p);
        else if (/\.(ts|tsx)$/.test(name) && !/\.test\.tsx?$/.test(name) && name !== "types.supabase.ts") files.push(p);
      }
    };
    walk(join(REPO_ROOT, "src", "client"));
    const direct = files.filter((f) =>
      /from\(\s*["'](LandlordTransactions|WorkerPayouts|WorkerPayoutItems|MaintenanceInvoices)["']/.test(readFileSync(f, "utf8")));
    expect(direct).toEqual([]);
  });
});

// ── m5 ─────────────────────────────────────────────────────────────
describe("[W3] m5 ar_aging: p_from, and voided as of p_to", () => {
  test("[W3] an invoice issued before p_from is left out; one voided after p_to still counts at p_to", async () => {
    // landlord2's property only, so this landlord's row holds just these invoices.
    const early = await closedJob("Aging early", { landlord: "landlord2" });
    const voided = await closedJob("Aging voided later", { landlord: "landlord2" });
    const invEarly = await issue(early);
    const invVoided = await issue(voided);
    await sql(`update public."MaintenanceInvoices" set issued_at = now() - interval '20 days' where id = $1`, [invEarly.invoice_id]);
    await sql(`update public."MaintenanceInvoices" set issued_at = now() - interval '10 days' where id = $1`, [invVoided.invoice_id]);
    await finOk("fin_void_invoice", { p_invoice_id: invVoided.invoice_id, p_reason: "Raised in error" });

    const row = async (from: string | null, to: string | null) => {
      const res = await rpc("admin", "fin_report", { p_kind: "ar_aging", p_from: from, p_to: to });
      expect(res.error).toBeNull();
      return (res.data as Array<any>).find((r) => r.landlord_id === world.otherLandlord.id);
    };
    const today = utcToday();
    // As of 5 days ago: both were issued and the void had not happened yet.
    expect(await row(null, addDays(today, -5))).toMatchObject({ invoice_count: 2, balance_cents: 48000 });
    // Today the voided one is gone.
    expect(await row(null, today)).toMatchObject({ invoice_count: 1, balance_cents: 24000 });
    // p_from after the early invoice's issue date leaves it out.
    expect(await row(addDays(today, -15), addDays(today, -5))).toMatchObject({ invoice_count: 1, balance_cents: 24000 });
    expect(await row(addDays(today, -15), today)).toBeUndefined();
  });
});

// ── m6 ─────────────────────────────────────────────────────────────
describe("[W3] m6 fan-out failures are recorded for the office", () => {
  test("[W3] a failing fan-out keeps the finance action, logs the failure, and only an approved admin can list it", async () => {
    const id = await closedJob("Fan-out failure");
    const [{ def }] = await sql<{ def: string }>(
      `select pg_get_functiondef('private.notification_text(text, text, jsonb)'::regprocedure) as def`);
    await sql(`create or replace function private.notification_text(p_kind text, p_audience text, p_payload jsonb)
               returns jsonb language plpgsql set search_path to '' as $f$
               begin raise exception 'forced notification failure'; end $f$`);
    let inv: { invoice_id: number };
    try {
      inv = await issue(id); // invoice_issued → the owner → notification_text raises
    } finally {
      await sql(def);
    }
    // The action committed (no rollback); no notification for it.
    const [{ n }] = await sql<{ n: number }>(
      `select count(*)::int n from public."MaintenanceInvoices" where id = $1 and status = 'issued'`, [inv!.invoice_id]);
    expect(n).toBe(1);
    const [event] = await sql<{ id: number }>(
      `select id::int from public."MaintenanceWorkflowEvents" where request_id = $1 and event_type = 'invoice_issued'`, [id]);
    expect((await sql(`select 1 from public."NotificationRecipients" where event_id = $1`, [event.id]))).toEqual([]);

    const list = await rpc("admin", "admin_list_notification_failures", { p_limit: 10 });
    expect(list.error).toBeNull();
    expect(list.data[0]).toMatchObject({
      event_id: event.id, request_id: id, source: "fanout_workflow_event", message: "forced notification failure",
    });
    for (const p of ["admin2", "landlord", "worker", "tenant"] as Persona[]) {
      expect((await rpc(p, "admin_list_notification_failures", {})).error?.code, p).toBe("42501");
    }
    await expect(sqlAs("admin", `select * from private.notification_failures`)).rejects.toThrow();
  });
});

// ── m7 ─────────────────────────────────────────────────────────────
describe("[W3] m7 the idempotency hash holds the raw date parameter", () => {
  test("[W3] received_at / paid_at NULL are hashed as NULL (not today's date); the stored row still gets now()", async () => {
    const id = await closedJob("Hash dates");
    const inv = await issue(id);
    const key = randomUUID();
    const first = await txn(inv.invoice_id, { type: "payment", cents: 1000, receivedAt: null }, key);
    const [ev] = await sql<{ args: Record<string, unknown>; received: string }>(
      `select e.payload -> 'args' as args, t.received_at::text as received
         from public."MaintenanceWorkflowEvents" e
         join public."LandlordTransactions" t on t.id = $2
        where e.request_id = $1 and e.event_type = 'payment_recorded'`, [id, first.result.transaction_id]);
    expect(ev.args).toHaveProperty("received_at", null);
    expect(ev.args).not.toHaveProperty("received_on");
    expect(ev.received).toBeTruthy();
    const [stored] = await sql<{ same: boolean }>(
      `select request_hash = private.idem_request_hash($2::jsonb) as same from private.rpc_idempotency where key = $1`,
      [key, JSON.stringify(ev.args)]);
    expect(stored.same).toBe(true);

    const po = await payout("worker", [{ request_id: id }]);
    expect(po.error).toBeNull();
    const [pev] = await sql<{ args: Record<string, unknown> }>(
      `select payload -> 'args' as args from public."MaintenanceWorkflowEvents" where request_id = $1 and event_type = 'payout_recorded'`, [id]);
    expect(pev.args).toHaveProperty("paid_at", null);
    expect(pev.args).not.toHaveProperty("paid_on");
  });
});

// ── m8 ─────────────────────────────────────────────────────────────
describe("[W3] m8 email outbox while dark", () => {
  const deliveriesFor = (eventId: number) =>
    sql<{ id: number; status: string; last_error: string | null; user_id: string }>(
      `select d.id::int, d.status, d.last_error, r.user_id from public."NotificationDeliveries" d
         join public."NotificationRecipients" r on r.id = d.recipient_id where r.event_id = $1 order by d.id`, [eventId]);
  const lastEvent = async (id: number, type: string) =>
    (await sql<{ id: number }>(
      `select max(id)::int id from public."MaintenanceWorkflowEvents" where request_id = $1 and event_type = $2`, [id, type]))[0].id;

  test("[W3] notifications_email_enabled defaults to off: the bell row is written, no delivery row", async () => {
    await sql(`delete from public."Settings" where key = 'notifications_email_enabled'`);
    const id = await closedJob("Email dark");
    const inv = await issue(id);
    const ev = await lastEvent(id, "invoice_issued");
    expect(await sql(`select 1 from public."NotificationRecipients" where event_id = $1`, [ev])).toHaveLength(1);
    expect(await deliveriesFor(ev)).toEqual([]);

    await setSetting("notifications_email_enabled", true);
    await txn(inv.invoice_id, { type: "payment", cents: 1000 });
    const pay = await lastEvent(id, "payment_recorded");
    expect((await deliveriesFor(pay)).map((d) => d.status)).toEqual(["pending"]);
  });

  test("[W3] the dispatcher re-checks: a suspended recipient is skipped, and so is everything while email is off", async () => {
    await setSetting("notifications_email_enabled", true);
    const svc = serviceClient();
    // Drain whatever is pending so the claims below see only this test's rows.
    await sql(`update public."NotificationDeliveries" set status = 'skipped' where status = 'pending'`);

    const id = await closedJob("Dispatcher recheck");
    const inv = await issue(id);
    const issued = await lastEvent(id, "invoice_issued");
    await txn(inv.invoice_id, { type: "payment", cents: 1000 });
    const paid = await lastEvent(id, "payment_recorded");
    const [toLandlord] = await deliveriesFor(issued);
    const [toLandlord2] = await deliveriesFor(paid);
    expect(toLandlord.user_id).toBe(world.users.landlord.id);

    // The landlord is suspended before the dispatcher runs.
    await sql(`update public.user_roles set account_status = 'suspended' where user_id = $1`, [world.users.landlord.id]);
    try {
      const claim = await svc.rpc("notification_claim_deliveries", { p_limit: 100, p_lease_seconds: 300 });
      expect(claim.error).toBeNull();
      const claimed = (claim.data as Array<{ delivery_id: number }>).map((c) => c.delivery_id);
      expect(claimed).not.toContain(toLandlord.id);
      expect(claimed).not.toContain(toLandlord2.id);
      expect((await deliveriesFor(issued))[0]).toMatchObject({ status: "skipped", last_error: "recipient_not_approved" });
    } finally {
      await sql(`update public.user_roles set account_status = 'approved' where user_id = $1`, [world.users.landlord.id]);
    }

    // Email switched off with rows still pending: nothing is handed out; they are skipped.
    await txn(inv.invoice_id, { type: "payment", cents: 1000 });
    const second = await lastEvent(id, "payment_recorded");
    expect((await deliveriesFor(second)).map((d) => d.status)).toEqual(["pending"]);
    await setSetting("notifications_email_enabled", false);
    const off = await svc.rpc("notification_claim_deliveries", { p_limit: 100, p_lease_seconds: 300 });
    expect(off.data).toEqual([]);
    expect((await deliveriesFor(second))[0]).toMatchObject({ status: "skipped", last_error: "email_disabled" });
  });
});

// ── admin2 (suspended) ─────────────────────────────────────────────
describe("[W3] a suspended admin cannot touch finance", () => {
  test("[W3] admin2 (suspended) gets 42501 on every fin_* mutation and read", async () => {
    const id = await closedJob("Suspended admin");
    const inv = await issue(id);
    const t = await txn(inv.invoice_id, { type: "payment", cents: 1000 });
    const po = await payout("worker", [{ request_id: id }]);
    expect(po.error).toBeNull();
    const v = await rowVersion(id);
    const calls: Array<[string, Record<string, unknown>]> = [
      ["fin_issue_invoice", { p_request_id: id, p_due_date: null, p_expected_version: v }],
      ["fin_void_invoice", { p_invoice_id: inv.invoice_id, p_reason: "x" }],
      ["fin_record_landlord_txn", txnArgs(inv.invoice_id, { type: "refund", cents: 1, reversesId: t.result.transaction_id })],
      ["fin_record_payout", { p_staff_id: world.staff.worker.id, p_items: [{ request_id: id }], p_method: "ach", p_paid_at: null, p_reference: null, p_note: null }],
      ["fin_void_payout", { p_payout_id: po.data.result.payout_id, p_reason: "x" }],
      ["fin_record_adjustment", { p_request_id: id, p_side: "worker", p_amount_cents: 1, p_reason: "x", p_expected_version: v }],
    ];
    for (const [fn, args] of calls) {
      const res = await fin("admin2", fn, args);
      expect(res.error?.code, `admin2 ${fn}: ${res.error?.message}`).toBe("42501");
    }
    for (const [fn, args] of [
      ["fin_report", { p_kind: "ar_aging" }],
      ["fin_my_billed", { p_year: new Date().getFullYear() }],
      ["admin_list_markup_rules", {}],
    ] as Array<[string, Record<string, unknown>]>) {
      expect((await rpc("admin2", fn, args)).error?.code, `admin2 ${fn}`).toBe("42501");
    }
    // Nothing changed.
    const [{ n }] = await sql<{ n: number }>(`select count(*)::int n from public."LandlordTransactions" where invoice_id = $1`, [inv.invoice_id]);
    expect(n).toBe(1);
  });
});
