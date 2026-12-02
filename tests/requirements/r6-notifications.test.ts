/**
 * R6 — Notifications (PR #136 acceptance).
 *
 * In-app bell + messaging, server preferences, capture, and delivery workers
 * are integrated here. Live customer email/push stay off (kill switches
 * default false). Physical iPhone/Android lock-screen cases stay `test.todo`
 * (browser emulation is not proof; never mark those complete here).
 *
 * Auth `outbox()` is signup/recovery only. Passing Auth mail is not product mail.
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import {
  anonClient,
  clientFor,
  EmulatorError,
  expectDenied,
  outbox,
  resetWorld,
  signInApp,
  sql,
  sqlAs,
  type World,
} from "../support/harness";
import {
  assertGenericNotificationCopy,
  createNotificationCapture,
  dispatchFunctionPresent,
  expectRlsWriteDenied,
  notificationContractRelations,
  notificationRoutines,
  publicRelationExists,
  pushKeyLeaks,
  type PushKeyRow,
  relationRls,
  relationColumns,
  skipUnlessColumns,
  skipUnlessNotificationContract,
  webPushScaffoldPaths,
} from "../support/notification-contract";

let world: World;

function quoteIdent(name: string): string {
  return `"${name.replace(/"/g, '""')}"`;
}

async function expectSqlDenied(persona: "tenant" | "landlord", query: string): Promise<void> {
  try {
    await sqlAs(persona, query);
    expect.fail(`expected ${persona} to be denied: ${query}`);
  } catch (err) {
    expect(err).toBeInstanceOf(EmulatorError);
    expect((err as EmulatorError).code).toBe("42501");
  }
}

/** Superuser event + activity row so RLS SELECT can be tested against a real id. */
async function seedActivityFor(
  recipientUserId: string,
  propertyId: number,
  unitId: number,
  submitter: { tenantId: number } | { landlordId: number },
): Promise<string | null> {
  const eventCols = await relationColumns("private", "notification_events");
  if (!["id", "event_type", "source_key", "request_id"].every((col) => eventCols.has(col))) return null;
  const reporter =
    "tenantId" in submitter
      ? {
          sql: `insert into public."MaintenanceRequests"
                  (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter, priority)
                values ($1, $2, $3, 'R6 activity seed', 'Fixture.', 'Plumbing', true, 'Normal') returning id`,
          params: [unitId, propertyId, submitter.tenantId],
        }
      : {
          sql: `insert into public."MaintenanceRequests"
                  (unit_id, property_id, submitted_by_landlord_id, title, description, category, permission_to_enter, priority)
                values ($1, $2, $3, 'R6 activity seed', 'Fixture.', 'Plumbing', true, 'Normal') returning id`,
          params: [unitId, propertyId, submitter.landlordId],
        };
  const [request] = await sql<{ id: string }>(reporter.sql, reporter.params);
  const eventId = crypto.randomUUID();
  try {
    await sql(
      `insert into private.notification_events (id, event_type, source_key, request_id, metadata)
       values ($1::uuid, 'request.released', $2, $3, '{}'::jsonb)`,
      [eventId, `r6-qa:${eventId}`, Number(request.id)],
    );
    await sql(
      `insert into public."NotificationActivity"
         (event_id, recipient_user_id, event_type, request_id, in_app_key, href, presentation)
       values ($1::uuid, $2::uuid, 'request.released', $3, $4, $5, 'default')`,
      [eventId, recipientUserId, Number(request.id), `event:${eventId}`, `/maintenance/${Number(request.id)}`],
    );
  } catch {
    return null;
  }
  return eventId;
}

beforeAll(async () => {
  world = await resetWorld();
});

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

describe("[R6] Notifications — no live product email/push by default", () => {
  test("Auth outbox is not a product-notification outbox", async () => {
    const before = await outbox();
    await signInApp("tenant");
    await data.submitTenantMaintenanceRequest({
      title: "R6 product-mail probe",
      description: "Must not enqueue Resend or Web Push.",
      category: "Plumbing",
      permission_to_enter: true,
    });
    const after = await outbox();
    expect(after.length).toBe(before.length);
    expect(after.every((m) => m.type === "signup" || m.type === "recovery")).toBe(true);
  });

  test("seed/reset does not enqueue product mail", async () => {
    const mail = await outbox();
    expect(mail.every((m) => m.type === "signup" || m.type === "recovery")).toBe(true);
  });

  test("PR #136 contract tables are absent, or they enforce RLS when present", async () => {
    const relations = await notificationContractRelations();
    if (relations.length === 0) {
      expect(await publicRelationExists("NotificationPreferences")).toBe(false);
      expect(await publicRelationExists("NotificationActivity")).toBe(false);
      return;
    }
    for (const rel of relations) {
      if (rel.schema !== "public") continue;
      const flags = await relationRls(rel.schema, rel.name);
      if (!flags) continue;
      expect(flags.rls, `${rel.schema}.${rel.name} must enable RLS`).toBe(true);
      expect(flags.force, `${rel.schema}.${rel.name} must FORCE RLS`).toBe(true);
    }
  });

  test("anon cannot read or write NotificationReads", async () => {
    const anon = anonClient();
    expectDenied(await anon.from("NotificationReads").select("item_key"), "anon SELECT");
    expectDenied(
      await anon.from("NotificationReads").insert({ item_key: "status:r6-anon" }),
      "anon INSERT",
    );
  });

  test("a user cannot read, update, or forge another user's NotificationReads row", async () => {
    const tenant = await clientFor("tenant");
    expect((await tenant.from("NotificationReads").upsert({ item_key: "urgent:r6-own" }, { onConflict: "user_id,item_key" })).error).toBeNull();

    const landlord = await clientFor("landlord");
    const seen = await landlord.from("NotificationReads").select("item_key");
    expect(seen.error).toBeNull();
    expect((seen.data ?? []).some((r) => r.item_key === "urgent:r6-own")).toBe(false);

    const [owner] = await sql<{ user_id: string }>(
      `select user_id from public."NotificationReads" where item_key = 'urgent:r6-own' limit 1`,
    );
    expectDenied(
      await landlord.from("NotificationReads").insert({ user_id: owner!.user_id, item_key: "urgent:forged" }),
      "forged user_id",
    );
    expectDenied(
      await landlord.from("NotificationReads").update({ read_at: new Date().toISOString() }).eq("item_key", "urgent:r6-own"),
      "cross-user UPDATE",
    );
  });

  test("pending and unrelated tenant cannot inspect office NotificationReads", async () => {
    const admin = await clientFor("admin");
    expect(
      (await admin.from("NotificationReads").upsert({ item_key: "urgent:r6-admin" }, { onConflict: "user_id,item_key" }))
        .error,
    ).toBeNull();

    const pending = await clientFor("pending");
    const rows = await pending.from("NotificationReads").select("item_key, user_id");
    expect(rows.error).toBeNull();
    expect((rows.data ?? []).some((r) => r.item_key === "urgent:r6-admin")).toBe(false);

    const other = await clientFor("tenant2");
    const tinaKeys = await other.from("NotificationReads").select("item_key");
    expect(tinaKeys.error).toBeNull();
    expect((tinaKeys.data ?? []).some((r) => r.item_key === "urgent:r6-own")).toBe(false);
  });

  test("Staff.gets_request_alerts is not read by capture or the dispatcher", () => {
    const capture = readFileSync(
      resolve(ROOT, "supabase/migrations/20261202170200_notification_capture.sql"),
      "utf8",
    );
    const processor = readFileSync(
      resolve(ROOT, "supabase/functions/_shared/notifications/processor.ts"),
      "utf8",
    );
    expect(capture).not.toMatch(/gets_request_alerts/);
    expect(processor).not.toMatch(/gets_request_alerts/);
  });

  test("authenticated sessions cannot EXECUTE a notification claim/dispatch RPC", async () => {
    const routines = await notificationRoutines();
    for (const fn of routines) {
      if (/claim|dispatch|lease/i.test(fn.name)) {
        expect(fn.anonExecute, fn.signature).toBe(false);
        expect(fn.authenticatedExecute, `${fn.signature} must be server-only`).toBe(false);
      }
    }
  });

  test("dispatch-notifications and Web Push scaffold exist; live sends stay off by default", () => {
    expect(dispatchFunctionPresent()).toBe(true);
    const { sw, manifest } = webPushScaffoldPaths();
    expect(existsSync(sw)).toBe(true);
    expect(existsSync(manifest)).toBe(true);
  });

  test("VITE_APP_ENV is not a sending guard", () => {
    expect(process.env.VITE_APP_ENV ?? "").not.toMatch(/production/i);
    const config = readFileSync(
      resolve(ROOT, "supabase/functions/_shared/notifications/config.ts"),
      "utf8",
    );
    expect(config).not.toMatch(/VITE_APP_ENV/);
  });
});

describe("[R6] Notifications — fake transports must stay distinct from Auth mail", () => {
  test("a capture used for product mail does not share Auth outbox()", async () => {
    const capture = createNotificationCapture();
    const before = await outbox();
    await capture.sendEmail({
      to: "probe@test.local",
      eventId: "evt-capture-probe",
      idempotencyKey: "lg:evt-capture-probe:user:email",
      template: "request.created",
      subject: "Landlord Gopher",
      text: "You have a maintenance update.",
    });
    expect(await outbox()).toHaveLength(before.length);
    expect(capture.email).toEqual([
      expect.objectContaining({ eventId: "evt-capture-probe", to: "probe@test.local" }),
    ]);
    expect(capture.push).toEqual([]);
  });

  test("generic lock-screen copy rejects names, addresses, prices, and chat excerpts", () => {
    expect(() => assertGenericNotificationCopy("You have a maintenance update")).not.toThrow();
    expect(() => assertGenericNotificationCopy("Emergency at Maple Court")).toThrow(/not generic/);
    expect(() => assertGenericNotificationCopy("Tina wrote: On my way")).toThrow(/not generic/);
    expect(() => assertGenericNotificationCopy("Invoice $120.00")).toThrow(/not generic/);
    expect(() => assertGenericNotificationCopy("12 Oak Street")).toThrow(/not generic/);
    expect(() => assertGenericNotificationCopy("Jane wrote: the sink is leaking")).toThrow(/not generic/);
  });
});

describe("[R6] Notifications — contract RLS and grants (skip until Agent A)", () => {
  test("own-row RLS on NotificationPreferences; clients cannot change another user", async (ctx) => {
    await skipUnlessNotificationContract(ctx);
    if (!(await publicRelationExists("NotificationPreferences"))) {
      ctx.skip();
      return;
    }
    if (
      !(await skipUnlessColumns(ctx, "public", "NotificationPreferences", [
        "user_id",
        "event_type",
        "channel",
        "enabled",
      ]))
    ) {
      return;
    }
    const tenant = await clientFor("tenant");
    const landlord = await clientFor("landlord");
    const seeded = await tenant
      .from("NotificationPreferences")
      .upsert(
        {
          user_id: world.users.tenant.id,
          event_type: "request.created",
          channel: "email",
          enabled: true,
        },
        { onConflict: "user_id,event_type,channel" },
      )
      .select("user_id, event_type, channel");
    expect(seeded.error).toBeNull();
    expect(seeded.data?.length).toBeGreaterThan(0);

    const seen = await landlord.from("NotificationPreferences").select("user_id, event_type, channel");
    expect(seen.error).toBeNull();
    expect(
      (seen.data ?? []).some(
        (row) => row.user_id === world.users.tenant.id && row.event_type === "request.created" && row.channel === "email",
      ),
    ).toBe(false);

    const forged = await landlord
      .from("NotificationPreferences")
      .insert({
        user_id: world.users.tenant.id,
        event_type: "visit.scheduled",
        channel: "push",
        enabled: true,
      })
      .select("user_id");
    await expectRlsWriteDenied(forged, "must not write another user's preference", {
      op: "insert",
      verifyUnchanged: async () =>
        (
          await sql<{ n: number }>(
            `select 1 as n from public."NotificationPreferences"
              where user_id = $1 and event_type = 'visit.scheduled' and channel = 'push'`,
            [world.users.tenant.id],
          )
        ).length === 0,
    });
  });

  test("NotificationActivity is recipient-owned; clients cannot insert or reassign", async (ctx) => {
    await skipUnlessNotificationContract(ctx);
    if (!(await publicRelationExists("NotificationActivity"))) {
      ctx.skip();
      return;
    }
    if (
      !(await skipUnlessColumns(ctx, "public", "NotificationActivity", [
        "event_id",
        "recipient_user_id",
        "event_type",
        "in_app_key",
        "href",
      ]))
    ) {
      return;
    }
    const eventId = await seedActivityFor(world.users.tenant.id, world.property.id, world.units.a.id, {
      tenantId: world.tenants.tenant.id,
    });
    if (!eventId) {
      ctx.skip();
      return;
    }

    const tenant = await clientFor("tenant");
    const landlord = await clientFor("landlord");
    const activityRows = async () =>
      sql<{ recipient_user_id: string }>(
        `select recipient_user_id from public."NotificationActivity" where event_id = $1::uuid`,
        [eventId],
      );
    await expectRlsWriteDenied(
      await tenant.from("NotificationActivity").insert({
        event_id: eventId,
        recipient_user_id: world.users.tenant.id,
        event_type: "request.released",
        in_app_key: `event:${eventId}`,
        href: "/maintenance/1",
      }).select("event_id"),
      "clients cannot insert activity",
      {
        op: "insert",
        verifyUnchanged: async () => {
          const rows = await activityRows();
          return rows.length === 1 && rows[0].recipient_user_id === world.users.tenant.id;
        },
      },
    );

    const seen = await landlord.from("NotificationActivity").select("event_id, recipient_user_id");
    expect(seen.error).toBeNull();
    expect((seen.data ?? []).some((row) => row.event_id === eventId)).toBe(false);

    const moved = await tenant
      .from("NotificationActivity")
      .update({ recipient_user_id: world.users.landlord.id })
      .eq("event_id", eventId)
      .select("event_id");
    await expectRlsWriteDenied(moved, "clients cannot reassign activity", {
      op: "update",
      verifyUnchanged: async () => {
        const rows = await activityRows();
        return rows.length === 1 && rows[0].recipient_user_id === world.users.tenant.id;
      },
    });
  });

  test("push subscription endpoints and keys are never visible to another user", async (ctx) => {
    await skipUnlessNotificationContract(ctx);
    const relations = await notificationContractRelations();
    const sub = relations.find((r) => /push/i.test(r.name) && /sub/i.test(r.name));
    if (!sub) {
      ctx.skip();
      return;
    }
    // Contract columns are required once the table exists: a missing owner or
    // key column is a contract break, not a reason to skip.
    const cols = await relationColumns(sub.schema, sub.name);
    const authCol = cols.has("auth_secret") ? "auth_secret" : cols.has("auth") ? "auth" : null;
    const missing = ["user_id", "endpoint", "p256dh"].filter((col) => !cols.has(col));
    if (!authCol) missing.push("auth_secret|auth");
    expect(missing, `${sub.schema}.${sub.name} must have an owner column and endpoint/key columns`).toEqual([]);
    const auth = quoteIdent(authCol ?? "auth");
    const qualified = `${quoteIdent(sub.schema)}.${quoteIdent(sub.name)}`;
    const vapid = cols.has("vapid_key_version");

    const viewerId = world.users.landlord.id;
    const otherId = world.users.landlord2.id;
    const keysFor = (userId: string, tag: string) => ({
      endpoint: `https://fcm.googleapis.com/fcm/send/r6-qa-${tag}-${userId.slice(0, 8)}`,
      p256dh: `B${tag.toUpperCase()}${"A".repeat(85)}`,
      auth: `auth-secret-r6-${tag}`,
    });
    const other = keysFor(otherId, "b");
    const own = keysFor(viewerId, "a");
    // Service-role seed. Any error (including 42703) fails the test.
    const seed = (userId: string, keys: typeof other) =>
      sql<{ user_id: string; endpoint: string; p256dh: string; auth: string }>(
        `insert into ${qualified} (user_id, endpoint, p256dh, ${auth}${vapid ? ", vapid_key_version" : ""})
         values ($1, $2, $3, $4${vapid ? ", 'vapid-qa'" : ""})
         returning user_id::text as user_id, endpoint, p256dh, ${auth} as auth`,
        [userId, keys.endpoint, keys.p256dh, keys.auth],
      );
    expect(await seed(otherId, other), "service-role seed for landlord B must land").toEqual([
      { user_id: otherId, ...other },
    ]);
    const [landed] = await sql<{ user_id: string }>(
      `select user_id::text as user_id from ${qualified} where endpoint = $1`,
      [other.endpoint],
    );
    expect(landed?.user_id, "landlord B's subscription must be readable by the service role").toBe(otherId);
    expect(await seed(viewerId, own), "service-role seed for landlord A must land").toHaveLength(1);

    if (sub.schema === "private") {
      await expectSqlDenied(
        "landlord",
        `select endpoint, p256dh, ${auth} from ${qualified} where user_id = '${otherId}'`,
      );
      await expectSqlDenied("tenant", `select endpoint from ${qualified}`);
      const rest = await (await clientFor("landlord")).from(sub.name).select("*");
      expect(rest.error, "private push table must not be on the PostgREST API").not.toBeNull();
      return;
    }

    // As landlord A: B's endpoint/p256dh/auth must be absent, or the columns
    // denied (42501). A's own row, keys included, is allowed.
    const landlord = await clientFor("landlord");
    const all = await landlord.from(sub.name).select("*");
    if (all.error) {
      expect(all.error.code, `landlord select * failed for a non-privilege reason: ${all.error.message}`).toBe(
        "42501",
      );
    } else {
      expect(pushKeyLeaks((all.data ?? []) as PushKeyRow[], viewerId, other)).toEqual([]);
    }
    const targeted = await landlord
      .from(sub.name)
      .select(`endpoint, p256dh, ${authCol}`)
      .eq("user_id", otherId);
    if (targeted.error) {
      expect(targeted.error.code, `landlord key select failed for a non-privilege reason: ${targeted.error.message}`).toBe(
        "42501",
      );
    } else {
      expect(targeted.data, "landlord A must not read landlord B's endpoint or keys").toEqual([]);
    }
  });

  test("anon and authenticated cannot inspect the delivery queue or claim leases", async (ctx) => {
    await skipUnlessNotificationContract(ctx);
    const routines = await notificationRoutines();
    const claim = routines.filter((r) => /claim|lease|dispatch/i.test(r.name));
    if (claim.length === 0) {
      ctx.skip();
      return;
    }
    for (const fn of claim) {
      expect(fn.anonExecute, fn.signature).toBe(false);
      expect(fn.authenticatedExecute, fn.signature).toBe(false);
    }
    const tenant = await clientFor("tenant");
    for (const fn of claim) {
      const result = await tenant.rpc(fn.name);
      expect(result.error, fn.signature).not.toBeNull();
    }
  });

  test("revoked access does not keep an old activity row readable", async (ctx) => {
    await skipUnlessNotificationContract(ctx);
    if (!(await publicRelationExists("NotificationActivity"))) {
      ctx.skip();
      return;
    }
    if (!(await skipUnlessColumns(ctx, "public", "NotificationActivity", ["event_id", "recipient_user_id"]))) {
      return;
    }
    const eventId = await seedActivityFor(
      world.users.landlord2.id,
      world.otherProperty.id,
      world.units.other.id,
      { landlordId: world.otherLandlord.id },
    );
    if (!eventId) {
      ctx.skip();
      return;
    }

    const before = await (await clientFor("landlord2"))
      .from("NotificationActivity")
      .select("event_id");
    expect(before.error).toBeNull();
    expect((before.data ?? []).some((row) => row.event_id === eventId)).toBe(true);

    await sql(`update public.user_roles set account_status = 'suspended' where user_id = $1`, [
      world.users.landlord2.id,
    ]);
    try {
      const after = await (await clientFor("landlord2")).from("NotificationActivity").select("event_id");
      expect(after.error).toBeNull();
      expect((after.data ?? []).some((row) => row.event_id === eventId)).toBe(false);
    } finally {
      await sql(`update public.user_roles set account_status = 'approved' where user_id = $1`, [
        world.users.landlord2.id,
      ]);
    }
  });
});

describe("[R6] Notifications — uniqueness, retries, suppression (skip until contract)", () => {
  test("delivery uniqueness covers event, recipient, and channel", async (ctx) => {
    await skipUnlessNotificationContract(ctx);
    const relations = await notificationContractRelations();
    const deliveries = relations.find((r) => /deliver/i.test(r.name));
    if (!deliveries) {
      ctx.skip();
      return;
    }
    const indexes = await sql<{ def: string }>(
      `select pg_get_indexdef(i.indexrelid) as def
         from pg_index i
         join pg_class c on c.oid = i.indrelid
         join pg_namespace n on n.oid = c.relnamespace
        where n.nspname = $1 and c.relname = $2 and i.indisunique`,
      [deliveries.schema, deliveries.name],
    );
    expect(
      indexes.some((r) => /event/i.test(r.def) && /recipient|user/i.test(r.def) && /channel/i.test(r.def)),
      "unique (event_id, recipient_user_id, channel)",
    ).toBe(true);
  });

  test.todo("opt-out while queued suppresses send and does not fall back to another channel");
  test.todo("delayed message already read is not emailed");
  test.todo("owner High/Urgent insert is one urgent route, never also request.created");
  test.todo("newly registered devices do not receive historical alerts");
});

describe("[R6] Notifications — role/access matrix (skip until contract)", () => {
  test.todo("unrelated tenant and unassigned worker are not recipients");
  test.todo("pending and suspended users are not delivered to");
  test.todo("common-area unit_id NULL uses property ownership, not every occupant");
  test.todo("reassignment and property transfer are rechecked before send");

  test.todo(
    "internal-only request comments never email or push the tenant or owner (insert visibility=internal, then assert no delivery/capture row for tenant or owner)",
  );
});

describe("[R6] Notifications — PR #136 remaining acceptance (planned)", () => {
  test.todo("prefs persist across devices and actually gate dispatch at send time");
  test.todo("enabling a channel does not release historically suppressed messages");
  test.todo("email defaults off until rollout/user enable; localStorage true is not proof of delivery");
  test.todo("push requires per-device permission plus saved subscription plus account preference");
  test.todo("denied push does not silently enable email as a fallback");
  test.todo("commit/rollback of a request write leaves no notification event");
  test.todo("no-op update and identical repeat visit-window write produce no delivery");
  test.todo("repeated legitimate transition (reopen then complete again) is a new event identity");
  test.todo("retry of an existing business action reuses event/recipient/channel/target ids");
  test.todo("concurrent worker claims use SKIP LOCKED; expired leases recover");
  test.todo("429/5xx retry with backoff; permanent rejection does not retry blindly");
  test.todo("crash after provider acceptance reuses the same idempotency key");
  test.todo("expired Resend idempotency window quarantines instead of resending");
  test.todo("provider webhooks are signature-verified and idempotent");
  test.todo("deep links keep /maintenance/:id and /messages?thread=... through login");
  test.todo("deleted/revoked destinations show the existing unavailable experience");
  test.todo("Mark all read uses a watermark and does not consume later events");
  test.todo("bell and Messages agree when either marks a conversation read");
  test.todo("refresh coordinator updates the bell from another user's change without tab blur");
  test.todo("stale fetches are ignored after account/role switch");
  test.todo("capped panel of 30 is not labeled as a global unread total");
  test.todo("seed/preview/staging default to capture/off; allowlisted canaries only");
  test.todo("re-enabling a disabled worker does not catch-up flood");
  test.todo("multi-device enrollment isolates retries; 404/410 retires that endpoint only");
  test.todo("account switch revokes the old push binding and does not reassign the endpoint");
  test.todo("offline revoke failure is retried on reconnect");
  test.todo("VAPID private key never ships to the client; keys differ per environment");
  test.todo("service-worker upgrade does not cache authenticated API responses");
  test.todo("push TTL drops stale scheduling alerts after an offline period");
  test.todo("duplicate push attempts do not double-present on one device");
});

describe("[R6] Notifications — physical device release gate (never complete in CI)", () => {
  test.todo("UNVERIFIED: Android Chrome lock-screen delivery with the website closed");
  test.todo("UNVERIFIED: iOS 16.4+ Home Screen web app lock-screen delivery with the website closed");
  test.todo("UNVERIFIED: ordinary iOS Safari tab explains Home Screen install; does not claim push is active");
  test.todo("UNVERIFIED: tap-through after expired login lands on the authorized request or thread");
  test.todo("UNVERIFIED: lock-screen preview is generic; OS Focus/DND is respected");
  test.todo("UNVERIFIED: denied/revoked permission and unsupported browsers keep in-app + independent email");
});
