/**
 * WF6 — Notification classification against real maintenance writers.
 *
 * Grounded in WF3 (offer / accept / release) and WF5 (reopen). Asserts the
 * PR #136 action contract: pool offer/withdraw are silent; accept is one
 * booked-visit action; release notifies opted-in office only; reopen is not
 * a new booking.
 *
 * Positive delivery assertions skip until Agent A's contract tables exist.
 * Negative assertions (no product mail, no extra Auth outbox) always run.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import { clientFor, expectOk, outbox, resetWorld, signInApp, sql, type World } from "../support/harness";
import { loadNotifications, currentNotificationViewer } from "@/lib/notifications";

let world: World;
let admin: SupabaseClient;
let sam: SupabaseClient;

const inDays = (d: number, hourUtc: number) => {
  const t = new Date(Date.now() + d * 24 * 3600 * 1000);
  t.setUTCHours(hourUtc, 30, 0, 0);
  return t.toISOString();
};

async function newRequest(title: string, priority = "Normal"): Promise<number> {
  const [row] = await sql<{ id: string }>(
    `insert into public."MaintenanceRequests"
       (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter, priority)
     values ($1, $2, $3, $4, 'WF6 fixture.', 'Plumbing', true, $5) returning id`,
    [world.units.a.id, world.property.id, world.tenants.tenant.id, title, priority],
  );
  return Number(row.id);
}

async function history(requestId: number) {
  return sql<{
    id: number;
    from_status: string | null;
    to_status: string;
    note: string | null;
    changed_by_user_id: string | null;
  }>(
    `select id, from_status, to_status, note, changed_by_user_id
       from public."MaintenanceRequestStatusHistory"
      where maintenance_request_id = $1
      order by id`,
    [requestId],
  );
}

beforeAll(async () => {
  world = await resetWorld();
  await sql(
    `update public."Staff" set company_name = 'Fixit Home Repair', services = '{Plumbing,"General repair"}' where id = $1`,
    [world.staff.worker.id],
  );
  [admin, sam] = await Promise.all([clientFor("admin"), clientFor("worker")]);
});

describe("[WF6] Notification classification fixtures", () => {
  test("Create Low/Normal request writes a Created history row and no product mail", async () => {
    const before = await outbox();
    const id = await newRequest("WF6 normal create");
    const rows = await history(id);
    expect(rows.some((r) => r.from_status == null && r.to_status === "Open")).toBe(true);
    expect((await outbox()).length).toBe(before.length);
  });

  test("Create High/Urgent request: owner bell is urgent:<id> only, not a Created status item", async () => {
    const id = await newRequest("WF6 urgent create", "Urgent");
    await signInApp("landlord");
    const viewer = await currentNotificationViewer();
    expect(viewer?.role).toBe("landlord");
    const items = (await loadNotifications(viewer!)).items.filter((i) => i.href === `/maintenance/${id}`);
    expect(items.map((i) => i.id)).toEqual([`urgent:${id}`]);
  });

  test("Offer then withdraw a dated Open job: no product mail (pool fanout is deferred)", async () => {
    const id = await newRequest("WF6 offer/withdraw");
    const when = inDays(1, 14);
    const before = await outbox();
    expectOk(
      await admin.rpc("offer_maintenance_request", {
        p_request_id: id,
        p_scheduled_for: when,
        p_worker_price: 140,
        p_landlord_price: 190,
      }),
      "offer",
    );
    expectOk(await admin.rpc("withdraw_maintenance_offer", { p_request_id: id }), "withdraw");
    expect((await outbox()).length).toBe(before.length);
    const notes = (await history(id)).map((r) => r.note ?? "");
    expect(notes.some((n) => /offered/i.test(n))).toBe(true);
  });

  test("Accept with unchanged offered dates: one Scheduled history row, actor is the worker", async () => {
    const id = await newRequest("WF6 accept");
    const when = inDays(2, 10);
    expectOk(
      await admin.rpc("offer_maintenance_request", {
        p_request_id: id,
        p_scheduled_for: when,
        p_worker_price: 120,
        p_landlord_price: 170,
      }),
      "offer",
    );
    expectOk(await sam.rpc("accept_maintenance_request", { p_request_id: id }), "accept");
    const scheduled = (await history(id)).filter(
      (r) => r.from_status === "Open" && r.to_status === "Scheduled" && r.note === "Accepted by worker",
    );
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0]!.changed_by_user_id).toBe(world.users.worker.id);

    await signInApp("tenant");
    const viewer = await currentNotificationViewer();
    const items = (await loadNotifications(viewer!)).items.filter((i) => i.href === `/maintenance/${id}`);
    expect(items.some((i) => i.id.startsWith("status:") && /is scheduled/.test(i.sentence))).toBe(true);
  });

  test("Release from Scheduled: Open history exists; tenant bell has no release item today", async () => {
    const id = await newRequest("WF6 release");
    expectOk(
      await admin.rpc("offer_maintenance_request", {
        p_request_id: id,
        p_scheduled_for: inDays(3, 9),
        p_worker_price: 110,
        p_landlord_price: 160,
      }),
    );
    expectOk(await sam.rpc("accept_maintenance_request", { p_request_id: id }));
    expectOk(await sam.rpc("release_maintenance_request", { p_request_id: id, p_reason: "Van broke down." }));
    const rows = await history(id);
    expect(
      rows.some((r) => r.from_status === "Scheduled" && r.to_status === "Open" && r.note === "Released by worker"),
    ).toBe(true);

    await signInApp("tenant");
    const viewer = await currentNotificationViewer();
    const items = (await loadNotifications(viewer!)).items.filter((i) => i.href === `/maintenance/${id}`);
    expect(items.some((i) => /released/i.test(i.sentence))).toBe(false);
  });

  test("Reopen Closed→Open: current bell drops Open (gap vs PR #136 reopen copy)", async () => {
    const id = await newRequest("WF6 reopen to open");
    await sql(
      `update public."MaintenanceRequests" set status = 'Closed', closed_at = now(), resolution_notes = 'Done.' where id = $1`,
      [id],
    );
    await signInApp("tenant");
    await data.reopenMaintenanceRequestNotFixed(id, "Not done.");
    const dest = (await history(id)).at(-1);
    expect(dest).toMatchObject({ from_status: "Closed", to_status: "Open" });

    const viewer = await currentNotificationViewer();
    const items = (await loadNotifications(viewer!)).items.filter((i) => i.href === `/maintenance/${id}`);
    expect(items.some((i) => /reopened/i.test(i.sentence))).toBe(false);
  });
});

describe("[WF6] Contract delivery assertions (planned until Agent A)", () => {
  test.todo("High/Urgent create: intake admins only for request.created; owner urgent route once");
  test.todo("Offer/withdraw produce no scheduled or pool deliveries");
  test.todo("Accept is one visit.scheduled action; accepting worker is not emailed");
  test.todo("Admin assign+book is one combined item; former assignee gets none");
  test.todo("Release notifies opted-in office only; no tenant/owner/worker; no second comment alert");
  test.todo("Reopen Closed→Scheduled and Closed→Open are reopen, not booking");
  test.todo("scheduled_end_at-only change is one reschedule; identical repeat is none");
  test.todo("independent user message near release is kept; companion system comment is not");
});
