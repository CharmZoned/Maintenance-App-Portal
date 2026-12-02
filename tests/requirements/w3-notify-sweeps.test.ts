/**
 * W3 / WS-6 sweeps (contract §2.3; plan §12; decision #8): private.run_workflow_sweeps(p_now)
 * — reminders at 50% and T-2h, offer / approval expiry with notifications, expired
 * emergencies to the office, and the guarded invoice step. Every step is idempotent (dedupe
 * keys on MaintenanceWorkflowEvents). Migration 20261204200400_w3_notify_sweeps; the pg_cron
 * schedule (20261204200600) is a no-op here (no pg_cron), so the tests call the sweep directly.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { sql } from "../support/harness";
import {
  approvalId,
  expectRecipients,
  kit,
  LABOR,
  money,
  newRequest,
  notesFor,
  offer,
  ok,
  rpc,
  rowVersion,
  setSwitch,
  setupKit,
} from "./w3-notify-kit";

beforeAll(async () => {
  await setupKit();
});

beforeEach(async () => {
  await setSwitch(true);
});

afterAll(async () => {
  await setSwitch(false);
});

const H = 3600 * 1000;
const later = (ms: number) => new Date(Date.now() + ms).toISOString();

async function sweep(at: string | null = null): Promise<Record<string, unknown>> {
  const [row] = await sql<{ r: Record<string, unknown> }>(`select private.run_workflow_sweeps(coalesce($1::timestamptz, now())) as r`, [at]);
  return row.r;
}

async function eventKeys(requestId: number): Promise<string[]> {
  const rows = await sql<{ k: string }>(
    `select dedupe_key as k from public."MaintenanceWorkflowEvents" where request_id = $1 and dedupe_key is not null order by id`,
    [requestId],
  );
  return rows.map((r) => r.k);
}

const ids: Record<string, number> = {};

describe("[R6] sweeps: reminders", () => {
  test("an offer is reminded at 50% and at T-2h, once each", async () => {
    const id = (ids.offer = await newRequest("Sweep offer tap"));
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    const o = await offer(id, kit.world.staff.worker.id, 17000);
    await sql(`update public."MaintenanceJobOffers" set expires_at = now() + interval '10 hours' where id = $1`, [o.offer_id]);

    await sweep();
    expect(await eventKeys(id)).toEqual([]);

    await sweep(later(5.5 * H));
    expect(await eventKeys(id)).toEqual([`remind:offer:${o.offer_id}:50`]);
    const rows = await expectRecipients(id, "offer_reminder", { worker: "offer_reminder" });
    expect(rows[0].body).toContain(money(17000));
    expect(rows[0].body).toMatch(/halfway/);

    await sweep(later(5.6 * H));
    await sweep(later(6 * H));
    expect(await eventKeys(id)).toEqual([`remind:offer:${o.offer_id}:50`]);

    await sweep(later(8.5 * H));
    await sweep(later(8.6 * H));
    expect(await eventKeys(id)).toEqual([`remind:offer:${o.offer_id}:50`, `remind:offer:${o.offer_id}:t2h`]);
    expect((await notesFor(id, "offer_reminder"))[0].body).toMatch(/about 2 hours/);
    const total = await sql<{ n: number }>(
      `select count(*)::int as n from public."NotificationRecipients" r join public."MaintenanceWorkflowEvents" e on e.id = r.event_id
        where e.request_id = $1 and e.event_type = 'offer_reminder'`, [id]);
    expect(total[0].n).toBe(2);
  });

  test("a short (urgent) window gets only the T-2h reminder", async () => {
    const id = (ids.urgent = await newRequest("Sweep urgent tap", { priority: "Urgent" }));
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Urgent", p_category: null });
    const o = await offer(id, kit.world.staff.worker2.id, 16000);
    const [row] = await sql<{ hours: number }>(
      `select round(extract(epoch from expires_at - created_at) / 3600)::int as hours from public."MaintenanceJobOffers" where id = $1`, [o.offer_id]);
    expect(row.hours).toBe(4);
    await sweep(later(2.5 * H));
    expect(await eventKeys(id)).toEqual([`remind:offer:${o.offer_id}:t2h`]);
    await expectRecipients(id, "offer_reminder", { worker2: "offer_reminder" });
  });

  test("an owner approval is reminded with the landlord price only", async () => {
    const id = (ids.approval = await newRequest("Sweep approval tap"));
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    const o = await offer(id, kit.world.staff.worker3.id, 15000);
    await ok("worker3", "mr_worker_respond", id, { p_offer_id: o.offer_id, p_action: "accept", p_counter_cents: null, p_reason: null });
    const approval = await approvalId(id);
    await sql(`update public."LandlordApprovals" set expires_at = now() + interval '10 hours' where id = $1`, [approval]);
    await sweep(later(5.5 * H));
    await sweep(later(5.5 * H));
    expect(await eventKeys(id)).toEqual([`remind:approval:${approval}:50`]);
    const rows = await expectRecipients(id, "approval_reminder", { landlord: "approval_reminder" });
    expect(rows[0].body).toContain(money(18000));
    expect(rows[0].body).not.toContain(money(15000));
  });
});

describe("[R6] sweeps: expiry", () => {
  test("an expired offer becomes 'expired', the office and the worker hear it, and the office is asked to re-offer", async () => {
    // (The urgent offer above already expired in the +5.5h sweep; use a fresh one.)
    const id = await newRequest("Sweep expiring offer");
    await ok("admin", "mr_triage", id, { p_request_id: id, p_priority: "Normal", p_category: null });
    const offerId = (await offer(id, kit.world.staff.worker2.id, 16500)).offer_id;
    await sql(`update public."MaintenanceJobOffers" set expires_at = now() - interval '1 minute' where id = $1`, [offerId]);
    const version = await rowVersion(id);
    const result = await sweep();
    expect(result.offers_expired).toBeGreaterThanOrEqual(1);
    const [row] = await sql<{ status: string }>(`select status from public."MaintenanceJobOffers" where id = $1`, [offerId]);
    expect(row.status).toBe("expired");
    const events = await sql<{ kind: string; actor_role: string }>(
      `select kind, actor_role from public."MaintenanceOfferEvents" where offer_id = $1 order by seq`, [offerId]);
    expect(events.at(-1)).toEqual({ kind: "expire", actor_role: "system" });
    await expectRecipients(id, "offer_expired", { admin: "offer_expired", worker2: "offer_expired" });
    // The request row itself is untouched; the office's next action follows.
    expect(await rowVersion(id)).toBe(version);
    const admin = (await rpc("admin", "get_request_workflow", { p_request_id: id })).data;
    expect(admin.my_action).toBe("price_and_offer");
    const queue = (await rpc("admin", "admin_workflow_queue", { p_filter: "needs_office" })).data as Array<{ request_id: number }>;
    expect(queue.map((q) => q.request_id)).toContain(id);

    const before = await eventKeys(id);
    await sweep();
    expect(await eventKeys(id)).toEqual(before);
    expect(before).toContain(`expire:offer:${offerId}`);
  });

  test("an expired approval becomes 'expired'; the owner can no longer act on it; office and owner hear it", async () => {
    const id = ids.approval;
    const approval = await approvalId(id);
    await sql(`update public."LandlordApprovals" set expires_at = now() - interval '1 minute' where id = $1`, [approval]);
    await sweep();
    await sweep();
    const [row] = await sql<{ status: string }>(`select status from public."LandlordApprovals" where id = $1`, [approval]);
    expect(row.status).toBe("expired");
    await expectRecipients(id, "approval_expired", { admin: "approval_expired", landlord: "approval_expired" });
    expect((await eventKeys(id)).filter((k) => k.startsWith("expire:"))).toEqual([`expire:approval:${approval}`]);
    const late = await rpc("landlord", "mr_landlord_decide", {
      p_approval_id: approval, p_decision: "approve", p_note: null, p_target_cents: null,
      p_expected_version: await rowVersion(id), p_idempotency_key: crypto.randomUUID(),
    });
    expect(late.error?.hint).toBe("SUPERSEDED");
    const admin = (await rpc("admin", "get_request_workflow", { p_request_id: id })).data;
    expect(admin.my_action).toBe("review_landlord_response");
  });

  test("an emergency past emergency_until with no approved price is escalated to the office, once", async () => {
    const id = await newRequest("Sweep emergency");
    await ok("admin", "mr_declare_emergency", id, {
      p_request_id: id, p_reason: "Make safe", p_staff_id: kit.world.staff.worker.id, p_lines: LABOR(10000),
      p_until: new Date(Date.now() + 2500).toISOString(),
    });
    await sweep();
    expect((await eventKeys(id)).filter((k) => k.startsWith("expire:emergency"))).toEqual([]);
    await new Promise((r) => setTimeout(r, 3000));
    await sweep();
    await sweep();
    expect((await eventKeys(id)).filter((k) => k.startsWith("expire:emergency"))).toHaveLength(1);
    const rows = await expectRecipients(id, "emergency_expired", { admin: "emergency_expired" });
    expect(rows[0].title).toMatch(/^Priority:/);
  });
});

describe("[R6] sweeps: unpaid invoices (guarded until WS-5's tables exist)", () => {
  test("without MaintenanceInvoices the step is skipped", async () => {
    const [t] = await sql<{ t: string | null }>(`select to_regclass('public."MaintenanceInvoices"')::text as t`);
    expect(t.t).toBeNull();
    expect((await sweep()).invoices).toBe("skipped");
  });

  test("with an invoice table of the assumed shape, owners get a reminder once and admins one digest a day", async () => {
    const id = await newRequest("Sweep invoice");
    await sql(`create table public."MaintenanceInvoices" (
      id bigint primary key, request_id bigint, landlord_id bigint, invoice_number text,
      total_cents bigint, due_date date, status text)`);
    try {
      await sql(
        `insert into public."MaintenanceInvoices" values
           (901, $1, $2, 'LGM-2026-0901', 24000, current_date - 3, 'issued'),
           (902, $1, $2, 'LGM-2026-0902', 5000, current_date + 3, 'issued'),
           (903, $1, $2, 'LGM-2026-0903', 7000, current_date - 9, 'void')`,
        [id, kit.world.landlord.id],
      );
      const r1 = await sweep();
      expect(r1).toMatchObject({ invoices: "checked", overdue_invoices: 1, invoice_reminders: 1 });
      const r2 = await sweep();
      expect(r2).toMatchObject({ invoices: "checked", invoice_reminders: 0 });
      const rows = await expectRecipients(id, "invoice_overdue", { landlord: "invoice_overdue" });
      expect(rows[0].body).toContain("LGM-2026-0901");
      expect(rows[0].body).toContain(money(24000));
      const digest = await sql<{ n: number; kind: string; href: string }>(
        `select count(*)::int as n, min(r.kind) as kind, min(r.href) as href
           from public."NotificationRecipients" r join public."MaintenanceWorkflowEvents" e on e.id = r.event_id
          where e.event_type = 'invoice_overdue_digest'`);
      expect(digest[0]).toEqual({ n: 1, kind: "invoice_overdue_digest", href: "/finance" });
    } finally {
      await sql(`drop table public."MaintenanceInvoices"`);
    }

    // A table WS-5 shaped differently is skipped, not an error.
    await sql(`create table public."MaintenanceInvoices" (id bigint primary key, note text)`);
    try {
      expect((await sweep()).invoices).toBe("skipped");
    } finally {
      await sql(`drop table public."MaintenanceInvoices"`);
    }
  });
});
