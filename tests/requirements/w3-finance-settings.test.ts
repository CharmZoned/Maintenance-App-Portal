/**
 * W3: markup settings (docs/plans/maintenance-workflow-v2-wave3-contract.md §3, §4;
 * plan §8.2, §11; decision #3). Migration 20261204100400_w3_markup_settings.
 *
 * Admin-only RPCs, change history as events, and rule changes reach new price
 * versions only.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { clientFor, resetWorld, sql, type World } from "../support/harness";

type Persona = "admin" | "worker" | "tenant" | "landlord";
type RpcResult = { data: any; error: { code: string; hint: string | null; message: string } | null };

let world: World;
const clients = {} as Record<Persona, SupabaseClient>;

async function rpc(p: Persona, fn: string, args: Record<string, unknown> = {}): Promise<RpcResult> {
  return (await clients[p].rpc(fn, args)) as RpcResult;
}

const upsert = (p: Persona, args: Partial<Record<string, unknown>>, key = randomUUID()) =>
  rpc(p, "admin_upsert_markup_rule", {
    p_scope: "default", p_category: null, p_landlord_id: null, p_property_id: null,
    p_markup_bps: 1500, p_min_bps: 1000, p_max_bps: 2000, p_idempotency_key: key, ...args,
  });

async function setSwitch(on: boolean): Promise<void> {
  await sql(
    `insert into public."Settings" (key, value) values ('maintenance_workflow_v2_enabled', $1)
     on conflict (key) do update set value = excluded.value`,
    [on ? "true" : "false"],
  );
}

beforeAll(async () => {
  world = await resetWorld({ trades: true });
  for (const p of ["admin", "worker", "tenant", "landlord"] as Persona[]) clients[p] = await clientFor(p);
  await setSwitch(true);
});

afterAll(async () => {
  await setSwitch(false);
});

describe("[W3] markup settings", () => {
  test("[W3] only an admin can list, upsert or deactivate rules", async () => {
    for (const p of ["worker", "tenant", "landlord"] as Persona[]) {
      expect((await rpc(p, "admin_list_markup_rules")).error?.code, p).toBe("42501");
      expect((await upsert(p, { p_markup_bps: 9000 })).error?.code, p).toBe("42501");
      expect((await rpc(p, "admin_deactivate_markup_rule", { p_id: 1, p_idempotency_key: randomUUID() })).error?.code, p).toBe("42501");
      // And the table itself stays admin-only.
      expect((await clients[p].from("MarkupRules").select("*")).data ?? [], p).toEqual([]);
    }
    // The test world starts with no rule rows (the migration's default row is
    // wiped by the reset): pricing falls back to the system default.
    const empty = await rpc("admin", "admin_list_markup_rules");
    expect(empty.error).toBeNull();
    expect(empty.data).toEqual([]);
    const created = await upsert("admin", {});
    expect(created.error).toBeNull();
    const list = await rpc("admin", "admin_list_markup_rules");
    expect(list.data).toHaveLength(1);
    expect(list.data[0]).toMatchObject({ scope: "default", markup_bps: 1500, min_bps: 1000, max_bps: 2000, active: true });
    const [ev] = await sql<{ payload: any }>(`select payload from public."MaintenanceWorkflowEvents" where event_type = 'markup_rule_changed'`);
    expect(ev.payload).toMatchObject({ action: "create", before: null, after: { markup_bps: 1500 } });
  });

  test("[W3] editing the default retires the old row, adds a new one and writes an event; a replay is stored", async () => {
    const [before] = await sql<{ id: number }>(`select id::int from public."MarkupRules" where scope = 'default' and active`);
    const key = randomUUID();
    const res = await upsert("admin", { p_markup_bps: 1800, p_min_bps: 1200, p_max_bps: 2200 }, key);
    expect(res.error).toBeNull();
    expect(res.data.rule).toMatchObject({ scope: "default", markup_bps: 1800, min_bps: 1200, max_bps: 2200, active: true });
    expect(res.data.rule_id).not.toBe(before.id);
    const replay = await upsert("admin", { p_markup_bps: 1800, p_min_bps: 1200, p_max_bps: 2200 }, key);
    expect(replay.data).toEqual(res.data);
    const reused = await upsert("admin", { p_markup_bps: 1900, p_min_bps: 1200, p_max_bps: 2200 }, key);
    expect([reused.error?.code, reused.error?.hint]).toEqual(["22023", "IDEMPOTENCY_KEY_REUSED"]);

    const rows = await sql<{ id: number; active: boolean; markup_bps: number }>(
      `select id::int, active, markup_bps from public."MarkupRules" where scope = 'default' order by id`);
    expect(rows.map((r) => [r.active, r.markup_bps])).toEqual([[false, 1500], [true, 1800]]);
    const events = await sql<{ entity_id: number; payload: any; request_id: number | null }>(
      `select entity_id::int, payload, request_id from public."MaintenanceWorkflowEvents" where event_type = 'markup_rule_changed' order by id`);
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({ entity_id: res.data.rule_id, request_id: null });
    expect(events[1].payload).toMatchObject({ action: "update", before: { markup_bps: 1500 }, after: { markup_bps: 1800 } });

    // The same values again: no new row, no event.
    const same = await upsert("admin", { p_markup_bps: 1800, p_min_bps: 1200, p_max_bps: 2200 });
    expect(same.data.rule_id).toBe(res.data.rule_id);
    expect(await sql(`select 1 from public."MaintenanceWorkflowEvents" where event_type = 'markup_rule_changed'`)).toHaveLength(2);
  });

  test("[W3] overrides by category, landlord and property; validation; the default cannot be removed", async () => {
    const cat = await upsert("admin", { p_scope: "category", p_category: "Plumbing", p_markup_bps: 2500, p_min_bps: 2000, p_max_bps: 3000 });
    expect(cat.error).toBeNull();
    const ll = await upsert("admin", { p_scope: "landlord", p_landlord_id: world.landlord.id, p_markup_bps: 1200 });
    expect(ll.data.rule).toMatchObject({ landlord_id: world.landlord.id });
    expect(ll.data.rule.landlord_name).toBeTruthy();
    const prop = await upsert("admin", { p_scope: "property", p_property_id: world.property.id, p_markup_bps: 1000 });
    expect(prop.data.rule).toMatchObject({ property_id: world.property.id, property_name: world.property.name });

    const bad: Array<[Record<string, unknown>, string]> = [
      [{ p_scope: "unit" }, "p_scope"],
      [{ p_scope: "category", p_category: "Gardening" }, "p_category"],
      [{ p_scope: "default", p_category: "Plumbing" }, "p_category"],
      [{ p_scope: "landlord", p_landlord_id: 999999 }, "p_landlord_id"],
      [{ p_scope: "property", p_property_id: null }, "p_property_id"],
      [{ p_markup_bps: 10001 }, "p_markup_bps"],
      [{ p_min_bps: 2500, p_max_bps: 2000 }, "p_min_bps"],
    ];
    for (const [args, hint] of bad) {
      const e = await upsert("admin", args);
      expect([e.error?.code, e.error?.hint], JSON.stringify(args)).toEqual(["22023", hint]);
    }

    const [def] = await sql<{ id: number }>(`select id::int from public."MarkupRules" where scope = 'default' and active`);
    const noDefault = await rpc("admin", "admin_deactivate_markup_rule", { p_id: def.id, p_idempotency_key: randomUUID() });
    expect(noDefault.error?.hint).toBe("INVALID_TRANSITION");
    const off = await rpc("admin", "admin_deactivate_markup_rule", { p_id: cat.data.rule_id, p_idempotency_key: randomUUID() });
    expect(off.error).toBeNull();
    expect(off.data.rule.active).toBe(false);
    // Already inactive: no change, no extra event.
    const n = (await sql(`select 1 from public."MaintenanceWorkflowEvents" where event_type = 'markup_rule_changed'`)).length;
    await rpc("admin", "admin_deactivate_markup_rule", { p_id: cat.data.rule_id, p_idempotency_key: randomUUID() });
    expect(await sql(`select 1 from public."MaintenanceWorkflowEvents" where event_type = 'markup_rule_changed'`)).toHaveLength(n);
    expect((await rpc("admin", "admin_deactivate_markup_rule", { p_id: 999999, p_idempotency_key: randomUUID() })).error?.code).toBe("P0002");

    // Clean up the landlord / property overrides for the next test.
    for (const id of [ll.data.rule_id, prop.data.rule_id]) {
      await rpc("admin", "admin_deactivate_markup_rule", { p_id: id, p_idempotency_key: randomUUID() });
    }
  });

  test("[W3] a rule change reaches new price versions only", async () => {
    const [req] = await sql<{ id: string }>(
      `insert into public."MaintenanceRequests" (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
       values ($1, $2, $3, 'Markup snapshot', 'x', 'Electrical', true) returning id`,
      [world.units.a.id, world.property.id, world.tenants.tenant.id],
    );
    const id = Number(req.id);
    const version = async () => Number((await sql<{ v: number }>(`select row_version v from public."MaintenanceRequests" where id = $1`, [id]))[0].v);
    const offer = async () => {
      const res = await rpc("admin", "mr_create_offer", {
        p_request_id: id, p_staff_id: world.staff.worker.id,
        p_lines: [{ kind: "labor", description: "Wire it", amount_cents: 10000 }],
        p_markup_bps: null, p_markup_flat_cents: null, p_landlord_override_cents: null, p_note: null,
        p_scope_worker: "Wire", p_scope_landlord: "Wiring", p_expires_at: null,
        p_expected_version: await version(), p_idempotency_key: randomUUID(),
      });
      expect(res.error, res.error?.message).toBeNull();
      return Number(res.data.result.version_id);
    };
    const priced = async (vid: number) =>
      (await sql<{ bps: number; price: number; src: string; min: number }>(
        `select markup_bps bps, landlord_price_cents::int price, markup_source src, band_min_bps min
           from public."MaintenancePriceVersions" where id = $1`, [vid]))[0];

    // Default is 18% (band 12–22%) from the earlier test.
    const v1 = await offer();
    const first = await priced(v1);
    expect(first).toMatchObject({ bps: 1800, price: 11800, min: 1200 });

    // Change the default: the existing version keeps its markup and price.
    const changed = await upsert("admin", { p_markup_bps: 2000, p_min_bps: 1000, p_max_bps: 2500 });
    expect(changed.error).toBeNull();
    expect(await priced(v1)).toEqual(first);
    // The admin view already shows the new rule for the next price.
    const view = await rpc("admin", "get_request_workflow", { p_request_id: id });
    expect(view.data.markup_rule).toMatchObject({ bps: 2000, min_bps: 1000, max_bps: 2500, source: `rule:${changed.data.rule_id}` });

    // A new version (re-offer) picks it up.
    const v2 = await offer();
    expect(await priced(v2)).toMatchObject({ bps: 2000, price: 12000, src: `rule:${changed.data.rule_id}`, min: 1000 });
    expect(await priced(v1)).toEqual(first);

    // A category override for Electrical wins for the next version only.
    const cat = await upsert("admin", { p_scope: "category", p_category: "Electrical", p_markup_bps: 3000, p_min_bps: 2500, p_max_bps: 3500 });
    const v3 = await offer();
    expect(await priced(v3)).toMatchObject({ bps: 3000, price: 13000, src: `rule:${cat.data.rule_id}` });
    expect(await priced(v2)).toMatchObject({ bps: 2000, price: 12000 });
  });
});
