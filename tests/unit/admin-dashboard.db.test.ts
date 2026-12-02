import { beforeAll, describe, expect, test } from "vitest";
import { buildDashboardState, dashboardClosedSince } from "@/lib/admin-dashboard";
import { loadAdminDashboardSources } from "@/hooks/use-admin-dashboard";
import { createWorkOrder, listWorkOrders, listWorkOrdersForDashboard } from "@/lib/data";
import { fixtureModel } from "../preview/admin-dashboard-fixture";
import { PERSONAS, resetWorld, signInApp, signOutApp, sql } from "../support/harness";

/**
 * The loader's new read-only queries, against the local emulator's seeded
 * world, signed in as the admin exactly as the browser would be.
 */
describe("loading from the portal database", () => {
  let world: Awaited<ReturnType<typeof resetWorld>>;
  beforeAll(async () => {
    world = await resetWorld();
    await signInApp("admin");
    return async () => {
      await signOutApp();
    };
  });

  test("every source loads for an admin and builds a ready dashboard", async () => {
    const now = new Date();
    const viewer = { displayName: null, email: PERSONAS.admin.email, role: "admin" };
    const sources = await loadAdminDashboardSources({ viewer, properties: [], landlords: [], now });

    for (const [name, value] of Object.entries(sources)) {
      if (name === "landlords") continue; // comes from the app shell, not this loader
      expect(value, `${name} failed to load`).not.toBeNull();
    }
    expect(sources.properties.map((p) => p.name).sort()).toEqual(["Birch House", "Maple Court"]);
    expect(sources.units).toHaveLength(3);
    expect(sources.marketing).toHaveLength(3);

    const state = buildDashboardState(sources, viewer, now);
    expect(state.status).toBe("ready");
    if (state.status !== "ready") return;
    expect(state.model.kpis.map((k) => k.id)).toEqual(fixtureModel.kpis.map((k) => k.id));
    expect(state.model.kpis.find((k) => k.id === "occupancy")).toMatchObject({ value: "100%", detail: "3 of 3 units occupied" });
    // The seeded approval queue holds one pending account.
    expect(state.model.kpis.find((k) => k.id === "approvals")?.value).toBe("1");
    expect(state.model.portfolio.totalsLine).toBe("2 landlords · 2 properties · 3 units");
  });

  test("the dashboard loads open requests and recent closed ones, not old history", async () => {
    const make = (title: string) =>
      createWorkOrder({ title, property_id: world.property.id, unit_id: world.units.a.id });
    const longAgo = await make("Closed three years ago");
    const lately = await make("Closed yesterday");
    await make("Still open");
    await sql(
      // A request cannot close before it was created, so age the whole row.
      `update public."MaintenanceRequests" set status = 'Closed', resolution_notes = 'Done', started_at = null,
         created_at = now() - interval '3 years 1 day', closed_at = now() - interval '3 years' where id = $1`,
      [longAgo.id],
    );
    await sql(
      `update public."MaintenanceRequests" set status = 'Closed', resolution_notes = 'Done', started_at = null,
         created_at = now() - interval '2 days', closed_at = now() - interval '1 day' where id = $1`,
      [lately.id],
    );

    const all = await listWorkOrders();
    const loaded = await listWorkOrdersForDashboard(dashboardClosedSince(new Date()));
    const ids = loaded.map((wo) => wo.id).sort((x, y) => x - y);
    // Everything except the request closed three years ago, each exactly once.
    expect(ids).toEqual(
      all
        .filter((wo) => wo.id !== longAgo.id)
        .map((wo) => wo.id)
        .sort((x, y) => x - y),
    );
    expect(loaded.find((wo) => wo.id === lately.id)?.status).toBe("closed");
    // Same joined shape as the full list.
    expect(loaded.find((wo) => wo.id === lately.id)).toEqual(all.find((wo) => wo.id === lately.id));
  });
});
