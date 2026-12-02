/**
 * W3 review minor 1: FEATURES.maintenanceV2 off means no new calls. With the flag
 * off the client makes no fin_* RPC from the billed-spend paths (landlord Home's
 * listBilledRequests, the landlord queue / property page hook, the admin
 * dashboard) and the Billed figures are exactly the legacy computation. The rail
 * entry, the /finance route and the Settings tab are covered in
 * tests/unit/portal-nav.test.ts, src/client/hooks/use-router.test.ts and
 * src/client/components/settings/settings-page.flag.test.ts.
 */
import { afterAll, afterEach, beforeAll, describe, expect, test, vi } from "vitest";
import { loadBilledInvoices } from "@/components/finance/use-billed-invoices";
import { loadAdminDashboardSources } from "@/hooks/use-admin-dashboard";
import * as data from "@/lib/data";
import { FEATURES } from "@/lib/feature-flags";
import { supabase } from "@/lib/supabase";
import { PERSONAS, resetWorld, signInApp, signOutApp, sql, type World } from "../support/harness";

let world: World;

const finCalls = (spy: { mock: { calls: ReadonlyArray<ReadonlyArray<unknown>> } }) =>
  spy.mock.calls.map((c) => String(c[0])).filter((fn) => fn.startsWith("fin_"));

beforeAll(async () => {
  world = await resetWorld();
  // A closed request with a legacy landlord price (planted directly: this file is about the
  // client's calls, not the finance RPCs).
  const [v1] = await sql<{ id: number }>(
    `insert into public."MaintenanceRequests" (unit_id, property_id, title, description, category, permission_to_enter)
     values ($1, $2, 'Legacy job', 'x', 'Plumbing', true) returning id::int`,
    [world.units.a.id, world.property.id],
  );
  await sql(
    `update public."MaintenanceRequests" set status = 'Closed', resolution_notes = 'Done', closed_at = now() where id = $1`,
    [v1.id],
  );
  await sql(`insert into public."MaintenanceRequestLandlordPrices" (maintenance_request_id, amount) values ($1, 125.5)`, [v1.id]);
});

afterEach(async () => {
  FEATURES.maintenanceV2 = false;
  vi.restoreAllMocks();
  await signOutApp();
});

afterAll(() => {
  FEATURES.maintenanceV2 = false;
});

describe("[W3] maintenance v2 flag off: no fin_* calls, legacy billed spend", () => {
  test("[W3] landlord Home (listBilledRequests): no fin_* RPC, every closed request by its legacy price", async () => {
    await signInApp("landlord");
    const spy = vi.spyOn(supabase, "rpc");
    FEATURES.maintenanceV2 = false;
    const since = new Date(new Date().getFullYear(), 0, 1).toISOString();
    const rows = await data.listBilledRequests(since);
    expect(finCalls(spy)).toEqual([]);
    expect(rows.find((r) => r.landlord_price === 125.5)).toBeTruthy();

    // The legacy computation, exactly: every Closed request since the date, priced from
    // MaintenanceRequestLandlordPrices, whatever its workflow version.
    const { data: closed } = await supabase.from("MaintenanceRequests").select("id").eq("status", "Closed").gte("closed_at", since);
    expect(rows.map((r) => r.id).sort()).toEqual((closed ?? []).map((r) => r.id).sort());

    // On: the v2 path asks for the issued invoices.
    FEATURES.maintenanceV2 = true;
    await data.listBilledRequests(since);
    expect(finCalls(spy)).toEqual(["fin_my_billed"]);
  });

  test("[W3] the landlord queue / property page loader: no call with the flag off", async () => {
    await signInApp("landlord");
    const spy = vi.spyOn(supabase, "rpc");
    FEATURES.maintenanceV2 = false;
    expect(await loadBilledInvoices(new Date())).toEqual([]);
    expect(finCalls(spy)).toEqual([]);
    FEATURES.maintenanceV2 = true;
    await loadBilledInvoices(new Date());
    expect(finCalls(spy)).toEqual(["fin_my_billed"]);
  });

  test("[W3] the admin dashboard: no fin_* RPC with the flag off (Spend is the legacy figure)", async () => {
    await signInApp("admin");
    const spy = vi.spyOn(supabase, "rpc");
    const viewer = { displayName: null, email: PERSONAS.admin.email, role: "admin" };
    FEATURES.maintenanceV2 = false;
    const off = await loadAdminDashboardSources({ viewer, properties: [], landlords: [], now: new Date() });
    expect(finCalls(spy)).toEqual([]);
    expect(off.billedInvoices).toBeNull();

    FEATURES.maintenanceV2 = true;
    await loadAdminDashboardSources({ viewer, properties: [], landlords: [], now: new Date() });
    expect(finCalls(spy)).toEqual(["fin_my_billed"]);
  });
});
