/**
 * R6 — Notification capture, preferences, and Agent C worker RPCs (PR #136 / #140).
 *
 * Does not enable live email/push. Does not edit Agent D's r6-notifications.test.ts.
 */
import { beforeEach, describe, expect, test } from "vitest";
import {
  anonClient,
  clientFor,
  expectDenied,
  expectOk,
  resetWorld,
  serviceClient,
  sql,
  sqlAs,
  type World,
} from "../support/harness";

let world: World;

beforeEach(async () => {
  world = await resetWorld();
});

describe("[R6] notification schema and worker RPCs", () => {
  test("email and push channel modes default off; C's live flags are not enabled", async () => {
    const modes = await sql<{ email_mode: string; push_mode: string }>(
      `select
         coalesce((select mode from private.notification_channel_config where channel = 'email'), 'off') as email_mode,
         coalesce((select mode from private.notification_channel_config where channel = 'push'), 'off') as push_mode`,
    );
    expect(modes).toEqual([{ email_mode: "off", push_mode: "off" }]);
    const [controls] = await sql<{ present: boolean }>(
      `select to_regclass('private.notification_delivery_controls') is not null as present`,
    );
    if (controls.present) {
      const flags = await sql<{ email_live: boolean; push_live: boolean }>(
        `select email_live, push_live from private.notification_delivery_controls where id is true`,
      );
      expect(flags).toEqual([{ email_live: false, push_live: false }]);
    }
  });

  test("missing preference rows are disabled", async () => {
    const tenant = await clientFor("tenant");
    const rows = expectOk(
      await tenant.rpc("list_notification_preferences"),
    ) as { event_type: string; channel: string; enabled: boolean }[];
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.enabled === false)).toBe(true);
  });

  test("anon and authenticated cannot execute worker claim/ack RPCs", async () => {
    const names = [
      "public.notification_claim_deliveries(text, integer, integer, integer)",
      "public.notification_recheck_delivery(uuid, uuid, uuid)",
      "public.notification_ack_delivery(uuid, uuid, text, text, text, text, text, integer)",
      "public.notification_retry_delivery(uuid, uuid, timestamptz, text, integer, text, integer)",
      "public.notification_recover_expired_leases()",
      "public.notification_revoke_push_subscription(uuid, text)",
      "public.notification_record_provider_event(text, text, text, jsonb, text)",
    ];
    const privs = await sql<{ name: string; anon: boolean; auth: boolean }>(
      `select t.name,
              has_function_privilege('anon', t.name, 'EXECUTE') as anon,
              has_function_privilege('authenticated', t.name, 'EXECUTE') as auth
         from unnest($1::text[]) as t(name)`,
      [names],
    );
    expect(privs.every((p) => p.anon === false && p.auth === false), JSON.stringify(privs)).toBe(true);

    await expect(
      sqlAs("anon", `select * from public.notification_recover_expired_leases()`, [], { rollback: true }),
    ).rejects.toThrow();
    await expect(
      sqlAs("tenant", `select * from public.notification_recover_expired_leases()`, [], { rollback: true }),
    ).rejects.toThrow();
  });

  test("an office message fans out one email row, claim/recheck/ack match Agent C's contract", async () => {
    await sql(
      `insert into public."NotificationPreferences" (user_id, event_type, channel, enabled)
       values ($1, 'chat.office_message', 'email', true)`,
      [world.users.tenant.id],
    );
    await sql(
      `insert into public."OfficeMessages" (thread_user_id, author_user_id, author_role, body)
       values ($1, $2, 'admin', 'Hello from the office.')`,
      [world.users.tenant.id, world.users.admin.id],
    );

    const events = await sql<{ id: string; event_type: string }>(
      `select id::text, event_type from private.notification_events where event_type = 'office.message'`,
    );
    expect(events).toHaveLength(1);

    const deliveries = await sql<{ id: string; channel: string; status: string }>(
      `select id::text, channel, status from private.notification_deliveries where event_id = $1`,
      [events[0].id],
    );
    expect(deliveries).toEqual([{ id: expect.any(String), channel: "email", status: "pending" }]);

    const recovered = expectOk(await serviceClient().rpc("notification_recover_expired_leases"));
    expect(recovered).toBe(0);

    const claimed = expectOk(
      await serviceClient().rpc("notification_claim_deliveries", {
        p_worker_id: "dispatch-test",
        p_limit: 25,
        p_lease_seconds: 45,
      }),
    ) as {
      delivery_id: string;
      target_id: string | null;
      event_type: string;
      channel: string;
      recipient_user_id: string;
      destination_path: string;
      idempotency_key: string;
      conversation_key: string | null;
      attempt_count: number;
    }[];
    expect(claimed).toHaveLength(1);
    expect(claimed[0]).toMatchObject({
      event_type: "office.message",
      channel: "email",
      recipient_user_id: world.users.tenant.id,
      target_id: null,
      destination_path: `/messages?thread=office:${world.users.tenant.id}`,
      conversation_key: `office:${world.users.tenant.id}`,
      attempt_count: 1,
    });
    expect(claimed[0].idempotency_key).toMatch(/^lg:/);

    const recheck = expectOk(
      await serviceClient().rpc("notification_recheck_delivery", {
        p_delivery_id: claimed[0].delivery_id,
        p_target_id: null,
        p_recipient_user_id: world.users.tenant.id,
      }),
    ) as {
      authorized: boolean;
      preference_enabled: boolean;
      account_approved: boolean;
      conversation_read: boolean;
      suppression_reason: string | null;
    };
    expect(recheck).toMatchObject({
      authorized: true,
      preference_enabled: true,
      account_approved: true,
      conversation_read: false,
      suppression_reason: null,
    });

    expectOk(
      await serviceClient().rpc("notification_ack_delivery", {
        p_delivery_id: claimed[0].delivery_id,
        p_target_id: null,
        p_worker_id: "dispatch-test",
        p_outcome: "captured",
        p_provider_id: null,
        p_error: null,
        p_mode: "capture",
        p_attempts: claimed[0].attempt_count,
      }),
    );
    const [after] = await sql<{ status: string }>(
      `select status from private.notification_deliveries where id = $1`,
      [claimed[0].delivery_id],
    );
    expect(after.status).toBe("captured");
  });

  test("deliveries are unique on (event, recipient, channel) and retry/recover work", async () => {
    await sql(
      `insert into public."NotificationPreferences" (user_id, event_type, channel, enabled)
       values ($1, 'chat.office_message', 'email', true)`,
      [world.users.tenant.id],
    );
    await sql(
      `insert into public."OfficeMessages" (thread_user_id, author_user_id, author_role, body)
       values ($1, $2, 'admin', 'Second hello.')`,
      [world.users.tenant.id, world.users.admin.id],
    );
    const [row] = await sql<{ id: string; event_id: string; recipient_user_id: string }>(
      `select d.id::text, d.event_id::text, d.recipient_user_id::text
         from private.notification_deliveries d
         join private.notification_events e on e.id = d.event_id
        where e.event_type = 'office.message' and d.channel = 'email'`,
    );
    await expect(
      sql(
        `insert into private.notification_deliveries
           (event_id, recipient_user_id, channel, presentation, preference_event_type, provider_idempotency_key)
         values ($1, $2, 'email', 'default', 'chat.office_message', 'dup-key')`,
        [row.event_id, row.recipient_user_id],
      ),
    ).rejects.toThrow(/duplicate|unique/i);

    const claimed = expectOk(
      await serviceClient().rpc("notification_claim_deliveries", {
        p_worker_id: "lease-test",
        p_limit: 10,
        p_lease_seconds: 45,
      }),
    ) as { delivery_id: string }[];
    expect(claimed[0].delivery_id).toBe(row.id);

    expectOk(
      await serviceClient().rpc("notification_retry_delivery", {
        p_delivery_id: row.id,
        p_target_id: null,
        p_next_attempt_at: new Date(Date.now() + 60_000).toISOString(),
        p_error: "429",
        p_retry_after_seconds: 60,
        p_worker_id: "lease-test",
        p_attempts: 1,
      }),
    );
    const [retried] = await sql<{ status: string; last_error: string | null }>(
      `select status, last_error from private.notification_deliveries where id = $1`,
      [row.id],
    );
    expect(retried).toMatchObject({ status: "pending", last_error: "429" });

    await sql(
      `update private.notification_deliveries
          set status = 'claimed', lease_expires_at = now() - interval '1 second', claimed_by = 'stale'
        where id = $1`,
      [row.id],
    );
    const recovered = expectOk(await serviceClient().rpc("notification_recover_expired_leases")) as number;
    expect(recovered).toBeGreaterThanOrEqual(1);
    const [open] = await sql<{ status: string; claimed_by: string | null }>(
      `select status, claimed_by from private.notification_deliveries where id = $1`,
      [row.id],
    );
    expect(open).toMatchObject({ status: "pending", claimed_by: null });
  });

  test("provider webhook RPC is idempotent; push revoke retires the device", async () => {
    const first = expectOk(
      await serviceClient().rpc("notification_record_provider_event", {
        p_provider: "resend",
        p_provider_id: "msg_1",
        p_type: "email.delivered",
        p_payload: { type: "email.delivered", email_id: "msg_1" },
      }),
    );
    const second = expectOk(
      await serviceClient().rpc("notification_record_provider_event", {
        p_provider: "resend",
        p_provider_id: "msg_1",
        p_type: "email.delivered",
        p_payload: { type: "email.delivered", email_id: "msg_1" },
      }),
    );
    expect(second).toBe(first);
    const [count] = await sql<{ n: number }>(
      `select count(*)::int as n from private.notification_provider_events where provider_id = 'msg_1'`,
    );
    expect(count.n).toBe(1);

    const tenant = await clientFor("tenant");
    const subId = expectOk(
      await tenant.rpc("register_push_subscription", {
        p_endpoint: "https://fcm.googleapis.com/fcm/send/test-device-endpoint",
        p_p256dh: "dGVzdC1wMjU2ZGgtYmFzZTY0",
        p_auth: "dGVzdC1hdXRo",
        p_vapid_key_version: "v1",
        p_device_label: "test phone",
      }),
    ) as string;
    expectOk(
      await serviceClient().rpc("notification_revoke_push_subscription", {
        p_subscription_id: subId,
        p_reason: "gone",
      }),
    );
    const [sub] = await sql<{ revoked_at: string | null; revoked_reason: string | null }>(
      `select revoked_at::text, revoked_reason from private.push_subscriptions where id = $1`,
      [subId],
    );
    expect(sub.revoked_at).not.toBeNull();
    expect(sub.revoked_reason).toBe("gone");
  });

  test("activity rows are recipient-scoped; clients cannot insert", async () => {
    const tenant = await clientFor("tenant");
    expectDenied(
      await tenant.from("NotificationActivity").insert({
        event_id: "00000000-0000-0000-0000-000000000001",
        recipient_user_id: world.users.tenant.id,
        event_type: "request.assigned",
        in_app_key: "event:00000000-0000-0000-0000-000000000001",
        href: "/maintenance/1",
      }),
      "clients must not insert NotificationActivity",
    );
  });

  test("anon cannot read preferences or activity", async () => {
    const anon = anonClient();
    expectDenied(await anon.from("NotificationPreferences").select("*"));
    expectDenied(await anon.from("NotificationActivity").select("*"));
  });

  test("work.started fans out to the property landlord when they opted in", async () => {
    await sql(
      `insert into public."NotificationPreferences" (user_id, event_type, channel, enabled)
       values ($1, 'work.started', 'email', true)`,
      [world.users.landlord.id],
    );
    const [req] = await sql<{ id: string }>(
      `insert into public."MaintenanceRequests"
         (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter, priority, status)
       values ($1, $2, $3, 'Work started landlord fanout', 'Fixture.', 'Plumbing', true, 'Normal', 'Open')
       returning id`,
      [world.units.a.id, world.property.id, world.tenants.tenant.id],
    );
    await sql(
      `update public."MaintenanceRequests" set assigned_staff_id = $2 where id = $1`,
      [req.id, world.staff.worker.id],
    );
    await sql(
      `update public."MaintenanceRequests"
          set started_at = now(), status = 'In Progress'
        where id = $1`,
      [req.id],
    );
    const recips = await sql<{ recipient_user_id: string }>(
      `select d.recipient_user_id::text
         from private.notification_deliveries d
         join private.notification_events e on e.id = d.event_id
        where e.event_type = 'work.started'
          and e.request_id = $1
          and d.channel = 'email'`,
      [req.id],
    );
    expect(recips.map((r) => r.recipient_user_id)).toContain(world.users.landlord.id);
  });

  test("C live flags stay false in get_delivery_controls while A's mode is off", async () => {
    await sql(
      `update private.notification_delivery_controls set email_live = true, push_live = true where id is true`,
    );
    const [controls] = await sql<{ controls: { email_live: boolean; push_live: boolean } }>(
      `select public.notification_get_delivery_controls() as controls`,
    );
    expect(controls.controls).toMatchObject({ email_live: false, push_live: false });
    await sql(
      `update private.notification_delivery_controls set email_live = false, push_live = false where id is true`,
    );
  });

  test("reassign without a status change uses a unique source_key so the new assignee is notified", async () => {
    await sql(
      `insert into public."NotificationPreferences" (user_id, event_type, channel, enabled)
       values ($1, 'visit.scheduled', 'email', true)`,
      [world.users.worker2.id],
    );
    const [req] = await sql<{ id: string }>(
      `insert into public."MaintenanceRequests"
         (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter, priority, status)
       values ($1, $2, $3, 'Reassign notify', 'Fixture.', 'Plumbing', true, 'Normal', 'Open')
       returning id`,
      [world.units.a.id, world.property.id, world.tenants.tenant.id],
    );
    await sql(
      `update public."MaintenanceRequests"
          set assigned_staff_id = $2,
              scheduled_for = now() + interval '1 day',
              scheduled_end_at = now() + interval '1 day 1 hour',
              status = 'Scheduled'
        where id = $1`,
      [req.id, world.staff.worker.id],
    );
    const first = await sql<{ source_key: string }>(
      `select source_key from private.notification_events where request_id = $1`,
      [req.id],
    );
    expect(first.some((e) => e.source_key.startsWith("history:"))).toBe(true);
    await sql(
      `update public."MaintenanceRequests" set assigned_staff_id = $2 where id = $1`,
      [req.id, world.staff.worker2.id],
    );
    const events = await sql<{ source_key: string; event_type: string }>(
      `select source_key, event_type from private.notification_events where request_id = $1`,
      [req.id],
    );
    expect(events.length).toBeGreaterThan(first.length);
    expect(events.filter((e) => e.event_type === "visit.scheduled").map((e) => e.source_key)).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/^history:/),
        expect.stringMatching(/^update:/),
      ]),
    );
    const recips = await sql<{ recipient_user_id: string }>(
      `select d.recipient_user_id::text
         from private.notification_deliveries d
         join private.notification_events e on e.id = d.event_id
        where e.request_id = $1
          and e.event_type = 'visit.scheduled'
          and d.channel = 'email'`,
      [req.id],
    );
    expect(recips.map((r) => r.recipient_user_id)).toContain(world.users.worker2.id);
  });

  test("reassigning back to a previous worker emits a new event instead of reusing the source_key", async () => {
    await sql(
      `insert into public."NotificationPreferences" (user_id, event_type, channel, enabled)
       values ($1, 'visit.scheduled', 'email', true), ($2, 'visit.scheduled', 'email', true)`,
      [world.users.worker.id, world.users.worker2.id],
    );
    const [req] = await sql<{ id: string }>(
      `insert into public."MaintenanceRequests"
         (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter, priority, status)
       values ($1, $2, $3, 'Reassign round trip', 'Fixture.', 'Plumbing', true, 'Normal', 'Open')
       returning id`,
      [world.units.a.id, world.property.id, world.tenants.tenant.id],
    );
    await sql(
      `update public."MaintenanceRequests"
          set assigned_staff_id = $2,
              scheduled_for = now() + interval '1 day',
              scheduled_end_at = now() + interval '1 day 1 hour',
              status = 'Scheduled'
        where id = $1`,
      [req.id, world.staff.worker.id],
    );
    await sql(
      `update public."MaintenanceRequests" set assigned_staff_id = $2 where id = $1`,
      [req.id, world.staff.worker2.id],
    );
    await sql(
      `update public."MaintenanceRequests" set assigned_staff_id = $2 where id = $1`,
      [req.id, world.staff.worker.id],
    );
    await sql(
      `update public."MaintenanceRequests" set assigned_staff_id = $2 where id = $1`,
      [req.id, world.staff.worker2.id],
    );
    const events = await sql<{ source_key: string; event_type: string }>(
      `select source_key, event_type from private.notification_events where request_id = $1`,
      [req.id],
    );
    const updates = events.filter((e) => e.event_type === "visit.scheduled" && e.source_key.startsWith("update:"));
    expect(updates).toHaveLength(3);
    expect(new Set(updates.map((e) => e.source_key)).size).toBe(3);
    const recips = await sql<{ recipient_user_id: string; n: number }>(
      `select d.recipient_user_id::text, count(*)::int as n
         from private.notification_deliveries d
         join private.notification_events e on e.id = d.event_id
        where e.request_id = $1
          and e.event_type = 'visit.scheduled'
          and e.source_key like 'update:%'
          and d.channel = 'email'
        group by d.recipient_user_id`,
      [req.id],
    );
    const forPat = recips.find((r) => r.recipient_user_id === world.users.worker2.id);
    expect(forPat?.n).toBe(2);
  });

  test("Pat→Sam→Pat→Sam swaps inside one transaction still notify every new assignee", async () => {
    await sql(
      `insert into public."NotificationPreferences" (user_id, event_type, channel, enabled)
       values ($1, 'visit.scheduled', 'email', true), ($2, 'visit.scheduled', 'email', true)`,
      [world.users.worker.id, world.users.worker2.id],
    );
    const [req] = await sql<{ id: string }>(
      `insert into public."MaintenanceRequests"
         (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter, priority, status)
       values ($1, $2, $3, 'Same-txn swap', 'Fixture.', 'Plumbing', true, 'Normal', 'Open')
       returning id`,
      [world.units.a.id, world.property.id, world.tenants.tenant.id],
    );
    await sql(
      `update public."MaintenanceRequests"
          set assigned_staff_id = $2,
              scheduled_for = now() + interval '1 day',
              scheduled_end_at = now() + interval '1 day 1 hour',
              status = 'Scheduled'
        where id = $1`,
      [req.id, world.staff.worker.id],
    );
    const lit = (v: unknown) => `'${String(v).replace(/'/g, "''")}'`;
    const reqId = lit(req.id);
    const pat = lit(world.staff.worker.id);
    const sam = lit(world.staff.worker2.id);
    // One DO block = one transaction, so txid_current() is the same for all three updates.
    await sql(
      `do $$
       begin
         update public."MaintenanceRequests" set assigned_staff_id = ${sam} where id = ${reqId};
         update public."MaintenanceRequests" set assigned_staff_id = ${pat} where id = ${reqId};
         update public."MaintenanceRequests" set assigned_staff_id = ${sam} where id = ${reqId};
       end
       $$`,
    );
    const updates = await sql<{ source_key: string }>(
      `select source_key from private.notification_events
        where request_id = $1 and event_type = 'visit.scheduled' and source_key like 'update:%'`,
      [req.id],
    );
    expect(updates).toHaveLength(3);
    expect(new Set(updates.map((e) => e.source_key)).size).toBe(3);
    const recips = await sql<{ recipient_user_id: string; n: number }>(
      `select d.recipient_user_id::text, count(*)::int as n
         from private.notification_deliveries d
         join private.notification_events e on e.id = d.event_id
        where e.request_id = $1
          and e.event_type = 'visit.scheduled'
          and e.source_key like 'update:%'
          and d.channel = 'email'
        group by d.recipient_user_id`,
      [req.id],
    );
    expect(recips.find((r) => r.recipient_user_id === world.users.worker2.id)?.n).toBe(2);
  });

  test("rescheduling A→B→A→B inside one transaction emits a reschedule event for each change", async () => {
    const [req] = await sql<{ id: string }>(
      `insert into public."MaintenanceRequests"
         (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter, priority, status,
          assigned_staff_id, scheduled_for, scheduled_end_at)
       values ($1, $2, $3, 'Same-txn reschedule', 'Fixture.', 'Plumbing', true, 'Normal', 'Scheduled',
               $4, '2030-01-01T09:00:00Z', '2030-01-01T10:00:00Z')
       returning id`,
      [world.units.a.id, world.property.id, world.tenants.tenant.id, world.staff.worker.id],
    );
    const reqId = `'${String(req.id).replace(/'/g, "''")}'`;
    await sql(
      `do $$
       begin
         update public."MaintenanceRequests"
            set scheduled_for = '2030-01-02T09:00:00Z', scheduled_end_at = '2030-01-02T10:00:00Z' where id = ${reqId};
         update public."MaintenanceRequests"
            set scheduled_for = '2030-01-01T09:00:00Z', scheduled_end_at = '2030-01-01T10:00:00Z' where id = ${reqId};
         update public."MaintenanceRequests"
            set scheduled_for = '2030-01-02T09:00:00Z', scheduled_end_at = '2030-01-02T10:00:00Z' where id = ${reqId};
       end
       $$`,
    );
    const rows = await sql<{ source_key: string }>(
      `select source_key from private.notification_events
        where request_id = $1 and source_key like 'reschedule:%'`,
      [req.id],
    );
    expect(rows).toHaveLength(3);
    expect(new Set(rows.map((r) => r.source_key)).size).toBe(3);
  });

  test("stale ack/retry no-op when claimed_by or attempts do not match", async () => {
    await sql(
      `insert into public."NotificationPreferences" (user_id, event_type, channel, enabled)
       values ($1, 'chat.office_message', 'email', true)`,
      [world.users.tenant.id],
    );
    await sql(
      `insert into public."OfficeMessages" (thread_user_id, author_user_id, author_role, body)
       values ($1, $2, 'admin', 'Stale lease check.')`,
      [world.users.tenant.id, world.users.admin.id],
    );
    const claimed = expectOk(
      await serviceClient().rpc("notification_claim_deliveries", {
        p_worker_id: "owner-worker",
        p_limit: 25,
        p_lease_seconds: 45,
      }),
    ) as { delivery_id: string; attempt_count: number }[];
    expect(claimed).toHaveLength(1);
    expectOk(
      await serviceClient().rpc("notification_ack_delivery", {
        p_delivery_id: claimed[0].delivery_id,
        p_target_id: null,
        p_worker_id: "stale-worker",
        p_outcome: "accepted",
        p_attempts: claimed[0].attempt_count,
      }),
    );
    const [stillClaimed] = await sql<{ status: string; claimed_by: string | null }>(
      `select status, claimed_by from private.notification_deliveries where id = $1`,
      [claimed[0].delivery_id],
    );
    expect(stillClaimed).toMatchObject({ status: "claimed", claimed_by: "owner-worker" });
    expectOk(
      await serviceClient().rpc("notification_ack_delivery", {
        p_delivery_id: claimed[0].delivery_id,
        p_target_id: null,
        p_worker_id: "owner-worker",
        p_outcome: "captured",
        p_mode: "capture",
        p_attempts: claimed[0].attempt_count,
      }),
    );
    const [acked] = await sql<{ status: string }>(
      `select status from private.notification_deliveries where id = $1`,
      [claimed[0].delivery_id],
    );
    expect(acked.status).toBe("captured");
  });

  test("send fence passes only for the current claim holder and extends its lease over the send", async () => {
    await sql(
      `insert into public."NotificationPreferences" (user_id, event_type, channel, enabled)
       values ($1, 'chat.office_message', 'email', true)`,
      [world.users.tenant.id],
    );
    await sql(
      `insert into public."OfficeMessages" (thread_user_id, author_user_id, author_role, body)
       values ($1, $2, 'admin', 'Fence check.')`,
      [world.users.tenant.id, world.users.admin.id],
    );
    const claimed = expectOk(
      await serviceClient().rpc("notification_claim_deliveries", {
        p_worker_id: "run-a",
        p_limit: 25,
        p_lease_seconds: 45,
      }),
    ) as { delivery_id: string; attempt_count: number }[];
    expect(claimed).toHaveLength(1);
    const id = claimed[0].delivery_id;
    const fence = async (worker: string, attempts: number) =>
      expectOk(
        await serviceClient().rpc("notification_fence_delivery", {
          p_delivery_id: id,
          p_target_id: null,
          p_worker_id: worker,
          p_attempts: attempts,
          p_hold_seconds: 25,
        }),
      );

    expect(await fence("stale-worker", claimed[0].attempt_count)).toBe(false);
    expect(await fence("run-a", claimed[0].attempt_count - 1)).toBe(false);

    // 5s of lease left: the fence must push it past the send timeout.
    await sql(
      `update private.notification_deliveries set lease_expires_at = now() + interval '5 seconds' where id = $1`,
      [id],
    );
    expect(await fence("run-a", claimed[0].attempt_count)).toBe(true);
    const [lease] = await sql<{ remaining: number }>(
      `select extract(epoch from lease_expires_at - now())::float8 as remaining
         from private.notification_deliveries where id = $1`,
      [id],
    );
    expect(lease.remaining).toBeGreaterThan(20);

    // Once the lease has expired and another run reclaimed the row, the old run cannot send.
    await sql(
      `update private.notification_deliveries set lease_expires_at = now() - interval '1 second' where id = $1`,
      [id],
    );
    expect(await fence("run-a", claimed[0].attempt_count)).toBe(false);
    expectOk(await serviceClient().rpc("notification_recover_expired_leases"));
    const reclaimed = expectOk(
      await serviceClient().rpc("notification_claim_deliveries", {
        p_worker_id: "run-b",
        p_limit: 25,
        p_lease_seconds: 45,
      }),
    ) as { delivery_id: string; attempt_count: number }[];
    expect(reclaimed.map((r) => r.delivery_id)).toEqual([id]);
    expect(await fence("run-a", claimed[0].attempt_count)).toBe(false);
    expect(await fence("run-b", reclaimed[0].attempt_count)).toBe(true);

    const [priv] = await sql<{ anon: boolean; auth: boolean }>(
      `select
         has_function_privilege('anon', 'public.notification_fence_delivery(uuid, uuid, text, integer, integer)', 'EXECUTE') as anon,
         has_function_privilege('authenticated', 'public.notification_fence_delivery(uuid, uuid, text, integer, integer)', 'EXECUTE') as auth`,
    );
    expect(priv).toEqual({ anon: false, auth: false });
  });

  test("capture fanout is allowed to execute notification_wake_dispatch; users are not", async () => {
    const [src] = await sql<{ src: string }>(
      `select pg_get_functiondef('private.notification_fanout(uuid)'::regprocedure) as src`,
    );
    expect(src.src).toMatch(/notification_wake_dispatch\(\)/);
    expect(src.src).toMatch(/EXCEPTION\s+WHEN\s+OTHERS/i);

    const [priv] = await sql<{ anon: boolean; auth: boolean; owner_can: boolean }>(
      `select
         has_function_privilege('anon', 'public.notification_wake_dispatch()', 'EXECUTE') as anon,
         has_function_privilege('authenticated', 'public.notification_wake_dispatch()', 'EXECUTE') as auth,
         has_function_privilege(
           current_user,
           'public.notification_wake_dispatch()',
           'EXECUTE'
         ) as owner_can`,
    );
    expect(priv).toMatchObject({ anon: false, auth: false, owner_can: true });
  });
});
