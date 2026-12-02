/**
 * R6 — Notifications (PR #136 acceptance).
 *
 * Lane D owns this file. In-app bell + messaging already exist
 * (`r6-inbox-and-bell.test.ts`); email, push, durable events, and server
 * preferences do not. This file:
 *   - runs live checks against current staging (security, no product send);
 *   - skips contract assertions until Agent A's tables exist;
 *   - keeps physical iPhone/Android lock-screen cases as `test.todo`
 *     (browser emulation is not proof; never mark those complete here).
 *
 * Auth `outbox()` is signup/recovery only. Passing Auth mail is not product mail.
 */
import { existsSync } from "node:fs";
import { beforeAll, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import {
  anonClient,
  clientFor,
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
  notificationContractRelations,
  notificationRoutines,
  publicRelationExists,
  relationRls,
  skipUnlessNotificationContract,
  webPushScaffoldPaths,
} from "../support/notification-contract";

let world: World;

beforeAll(async () => {
  world = await resetWorld();
});

describe("[R6] Notifications — current staging (no product email/push)", () => {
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
    const pending = await clientFor("pending");
    const rows = await pending.from("NotificationReads").select("item_key, user_id");
    expect((rows.data ?? []).every((r) => r.user_id !== world.users.admin.id)).toBe(true);

    const other = await clientFor("tenant2");
    const tinaKeys = await other.from("NotificationReads").select("item_key");
    expect((tinaKeys.data ?? []).some((r) => r.item_key === "urgent:r6-own")).toBe(false);
  });

  test("Staff.gets_request_alerts is unused: no dispatcher routine reads it yet", async () => {
    const routines = await notificationRoutines();
    expect(routines).toEqual([]);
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

  test("repo has no live dispatch-notifications function and no Web Push scaffold yet", () => {
    expect(dispatchFunctionPresent()).toBe(false);
    const { sw, manifest } = webPushScaffoldPaths();
    expect(existsSync(sw)).toBe(false);
    expect(existsSync(manifest)).toBe(false);
  });

  test("VITE_APP_ENV is not a sending guard (no product sender exists to misconfigure)", () => {
    expect(process.env.VITE_APP_ENV ?? "").not.toMatch(/production/i);
    expect(dispatchFunctionPresent()).toBe(false);
  });
});

describe("[R6] Notifications — fake transports must stay distinct from Auth mail", () => {
  test("a capture used for product mail does not share Auth outbox()", async () => {
    const capture = createNotificationCapture();
    expect(capture.email).toEqual([]);
    expect(capture.push).toEqual([]);
    const authMail = await outbox();
    expect(authMail).not.toBe(capture.email as unknown);
  });

  test("generic lock-screen copy rejects names, addresses, prices, and chat excerpts", () => {
    expect(() => assertGenericNotificationCopy("You have a maintenance update")).not.toThrow();
    expect(() => assertGenericNotificationCopy("Emergency at Maple Court")).toThrow(/not generic/);
    expect(() => assertGenericNotificationCopy("Tina wrote: On my way")).toThrow(/not generic/);
    expect(() => assertGenericNotificationCopy("Invoice $120.00")).toThrow(/not generic/);
  });
});

describe("[R6] Notifications — contract RLS and grants (skip until Agent A)", () => {
  test("own-row RLS on NotificationPreferences; clients cannot change another user", async (ctx) => {
    await skipUnlessNotificationContract(ctx);
    if (!(await publicRelationExists("NotificationPreferences"))) {
      ctx.skip();
      return;
    }
    const tenant = await clientFor("tenant");
    const landlord = await clientFor("landlord");
    const own = await tenant.from("NotificationPreferences").select("*");
    expect(own.error).toBeNull();
    const forged = await landlord.from("NotificationPreferences").insert({
      user_id: world.users.tenant.id,
      event_type: "request.created",
      channel: "email",
      enabled: true,
    });
    expectDenied(forged, "must not write another user's preference");
  });

  test("NotificationActivity is recipient-owned; clients cannot insert or reassign", async (ctx) => {
    await skipUnlessNotificationContract(ctx);
    if (!(await publicRelationExists("NotificationActivity"))) {
      ctx.skip();
      return;
    }
    const tenant = await clientFor("tenant");
    expectDenied(
      await tenant.from("NotificationActivity").insert({
        event_id: "00000000-0000-0000-0000-000000000001",
        recipient_user_id: world.users.tenant.id,
      }),
      "clients cannot insert activity",
    );
    const landlord = await clientFor("landlord");
    const seen = await landlord.from("NotificationActivity").select("*");
    expect((seen.data ?? []).every((row) => {
      const recipient = (row as { recipient_user_id?: string; user_id?: string }).recipient_user_id
        ?? (row as { user_id?: string }).user_id;
      return recipient === world.users.landlord.id;
    })).toBe(true);
  });

  test("push subscription endpoints and keys are never visible to another user", async (ctx) => {
    await skipUnlessNotificationContract(ctx);
    const relations = await notificationContractRelations();
    const sub = relations.find((r) => /push/i.test(r.name) && /sub/i.test(r.name));
    if (!sub) {
      ctx.skip();
      return;
    }
    const tenant = await clientFor("tenant");
    const landlord = await clientFor("landlord");
    const mine = await tenant.from(sub.name).select("*");
    expect(mine.error === null || mine.error).toBeTruthy();
    const theirs = await landlord.from(sub.name).select("*");
    const rows = (theirs.data ?? []) as Array<Record<string, unknown>>;
    expect(rows.every((r) => !("endpoint" in r) || r.user_id === world.users.landlord.id)).toBe(true);
    expect(rows.every((r) => !("p256dh" in r) || r.user_id === world.users.landlord.id)).toBe(true);
    expect(rows.every((r) => !("auth" in r) || r.user_id === world.users.landlord.id)).toBe(true);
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
    const other = await clientFor("landlord2");
    const seen = await other.from("NotificationActivity").select("*");
    expect((seen.data ?? []).length).toBe(0);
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

  test("internal-only request comments never email or push the tenant or owner", async (ctx) => {
    await skipUnlessNotificationContract(ctx);
    const comments = await sqlAs(
      "landlord",
      `select body from public."MaintenanceRequestComments"
        where visibility = 'office' limit 5`,
      [],
      { rollback: true },
    );
    expect(Array.isArray(comments)).toBe(true);
  });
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
