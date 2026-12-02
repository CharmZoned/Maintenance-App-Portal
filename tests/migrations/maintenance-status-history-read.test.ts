import { expect, test } from "vitest";
import { AuthApi } from "../emulator/auth";
import { EmulatorDb } from "../emulator/db";
import { seedWorld } from "../emulator/seed";

const MIGRATION = "20261202192201";

test("[MIG] request history is readable under staging's table permissions", async () => {
  const db = await EmulatorDb.createUpTo({ before: MIGRATION });
  try {
    const { property, tenants, units, users } = await seedWorld(db, new AuthApi(db, () => "http://127.0.0.1"));
    const [request] = await db.admin<{ id: number }>(
      `insert into public."MaintenanceRequests"
         (property_id, unit_id, submitted_by_tenant_id, title, description, category)
       values ($1, $2, $3, 'Leaky tap', 'Water dripping from the tap', 'Plumbing') returning id`,
      [property.id, units.a.id, tenants.tenant.id],
    );

    const historyQuery = `select to_status from public."MaintenanceRequestStatusHistory"
                           where maintenance_request_id = $1`;
    const historyFor = (userId: string) =>
      db.queryAs("authenticated", { sub: userId, role: "authenticated" }, historyQuery, [request.id]);

    // The emulator grants table reads by default. Staging has no read grant on this table.
    await db.adminExec(`revoke select on table public."MaintenanceRequestStatusHistory" from anon, authenticated`);
    await expect(historyFor(users.admin.id)).rejects.toMatchObject({ code: "42501" });

    await db.applyThrough(MIGRATION);

    expect(await historyFor(users.admin.id)).toEqual([{ to_status: "Open" }]);
    expect(await historyFor(users.tenant.id)).toEqual([{ to_status: "Open" }]);
    expect(await historyFor(users.tenant2.id)).toEqual([]);
    await expect(db.queryAs("anon", { role: "anon" }, historyQuery, [request.id])).rejects.toMatchObject({
      code: "42501",
    });
  } finally {
    await db.close();
  }
});
