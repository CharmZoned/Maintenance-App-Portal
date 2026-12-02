/**
 * Settings plan (docs/settings-implementation-plan.md) — database side:
 * OfficeContact read policy, the audit table, and the four write procedures.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { EmulatorError, resetWorld, sql, sqlAs, type World } from "../support/harness";

async function refused(p: Promise<unknown>): Promise<EmulatorError> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(EmulatorError);
  return err as EmulatorError;
}

let world: World;

beforeEach(async () => {
  world = await resetWorld();
});

describe("[SET] OfficeContact", () => {
  it("approved accounts read it, pending users and anon do not, and no client can write it", async () => {
    await sql(
      `insert into public."OfficeContact" (id, office_phone, office_email, after_hours_phone)
       values (true, '555-0100', 'office@example.com', '555-0199')`,
    );
    for (const persona of ["admin", "tenant", "landlord", "worker"] as const) {
      const rows = await sqlAs<{ office_phone: string }>(persona, `select office_phone from public."OfficeContact"`);
      expect(rows.map((r) => r.office_phone), persona).toEqual(["555-0100"]);
    }
    expect(await sqlAs("pending", `select * from public."OfficeContact"`)).toEqual([]);
    expect((await refused(sqlAs("anon", `select * from public."OfficeContact"`))).code).toBe("42501");

    for (const persona of ["admin", "tenant"] as const) {
      const err = await refused(
        sqlAs(persona, `update public."OfficeContact" set office_phone = 'x'`, [], { rollback: true }),
      );
      expect(err.code, persona).toBe("42501");
    }
  });

  it("keeps it a singleton", async () => {
    const err = await refused(sql(`insert into public."OfficeContact" (id) values (false)`));
    expect(err.code).toBe("23514");
  });

  it("hides the audit table from every client role", async () => {
    for (const persona of ["admin", "tenant"] as const) {
      const err = await refused(sqlAs(persona, `select * from private.office_settings_audit`));
      expect(err.code, persona).toBe("42501");
    }
  });
});

describe("[SET] admin_update_office_contact", () => {
  it("trims, validates and upserts the singleton with one audit row per save", async () => {
    const rows = await sqlAs<{ office_phone: string; office_email: string; after_hours_phone: string | null; updated_by: string }>(
      "admin",
      `select * from public.admin_update_office_contact('  555-0100 ', 'office@example.com', '')`,
    );
    expect(rows[0]).toMatchObject({
      office_phone: "555-0100",
      office_email: "office@example.com",
      after_hours_phone: null,
      updated_by: world.users.admin.id,
    });

    await sqlAs("admin", `select public.admin_update_office_contact('555-0101', null, '555-0199')`);
    const stored = await sql(`select office_phone, office_email, after_hours_phone from public."OfficeContact"`);
    expect(stored).toEqual([{ office_phone: "555-0101", office_email: null, after_hours_phone: "555-0199" }]);

    const audit = await sql<{ area: string; changed_by: string; old_values: Record<string, unknown>; new_values: Record<string, unknown> }>(
      `select area, changed_by, old_values, new_values from private.office_settings_audit order by id`,
    );
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({ area: "office_contact", changed_by: world.users.admin.id, old_values: {} });
    expect(audit[1].old_values).toMatchObject({ office_phone: "555-0100", office_email: "office@example.com" });
    expect(audit[1].new_values).toMatchObject({ office_phone: "555-0101", after_hours_phone: "555-0199" });
  });

  it("rejects bad input and non-admins", async () => {
    expect((await refused(sqlAs("admin", `select public.admin_update_office_contact(null, 'not-an-email', null)`))).code).toBe(
      "22023",
    );
    expect(
      (await refused(sqlAs("admin", `select public.admin_update_office_contact(repeat('1', 41), null, null)`))).code,
    ).toBe("22023");
    for (const persona of ["tenant", "landlord", "worker", "pending"] as const) {
      const err = await refused(sqlAs(persona, `select public.admin_update_office_contact('1', null, null)`));
      expect(err.code, persona).toBe("42501");
    }
    expect((await refused(sqlAs("anon", `select public.admin_update_office_contact('1', null, null)`))).code).toBe("42501");
    expect(await sql(`select * from private.office_settings_audit`)).toEqual([]);
  });
});

describe("[SET] admin_update_rent_defaults", () => {
  it("saves due day and late fee together, preserves grace days and currency, and audits once", async () => {
    await sql(
      `insert into public."Settings" (key, value) values
         ('default_rent_due_day', '1'), ('late_fee_amount', '50'),
         ('late_fee_grace_days', '5'), ('currency', 'USD')
       on conflict (key) do update set value = excluded.value`,
    );
    await sqlAs("admin", `select public.admin_update_rent_defaults(15, 37.5)`);
    const settings = await sql<{ key: string; value: string }>(`select key, value from public."Settings" order by key`);
    expect(Object.fromEntries(settings.map((r) => [r.key, r.value]))).toMatchObject({
      default_rent_due_day: "15",
      late_fee_amount: "37.50",
      late_fee_grace_days: "5",
      currency: "USD",
    });
    const audit = await sql<{ area: string; old_values: unknown; new_values: unknown }>(
      `select area, old_values, new_values from private.office_settings_audit`,
    );
    expect(audit).toEqual([
      {
        area: "rent_defaults",
        old_values: { default_rent_due_day: "1", late_fee_amount: "50" },
        new_values: { default_rent_due_day: "15", late_fee_amount: "37.50" },
      },
    ]);
  });

  it("rejects out-of-range values and non-admins without writing", async () => {
    for (const args of ["0, 10", "32, 10", "5, -1", "5, 1.234", "null, 1", "5, null"]) {
      const err = await refused(sqlAs("admin", `select public.admin_update_rent_defaults(${args})`));
      expect(err.code, args).toBe("22023");
    }
    for (const persona of ["tenant", "landlord", "worker", "pending"] as const) {
      const err = await refused(sqlAs(persona, `select public.admin_update_rent_defaults(5, 10)`));
      expect(err.code, persona).toBe("42501");
    }
    expect(await sql(`select * from private.office_settings_audit`)).toEqual([]);
  });

  it("leaves the Settings table admin-only", async () => {
    await sql(`insert into public."Settings" (key, value) values ('currency', 'USD') on conflict (key) do nothing`);
    for (const persona of ["tenant", "landlord", "worker"] as const) {
      expect(await sqlAs(persona, `select * from public."Settings"`), persona).toEqual([]);
    }
    expect((await sqlAs("admin", `select key from public."Settings"`)).length).toBeGreaterThan(0);
  });
});

describe("[SET] phone procedures", () => {
  it("tenant phone save updates only the phone on their own record", async () => {
    await sql(
      `update private.tenants set emergency_contact = 'Mum 555-0000', first_name = 'Tina' where id = $1`,
      [world.tenants.tenant.id],
    );
    const before = await sql<{ mobile_phone: string | null }>(
      `select mobile_phone from private.tenants where id = $1`,
      [world.tenants.tenant2.id],
    );
    const saved = await sqlAs<{ v: string }>("tenant", `select public.update_tenant_phone('  555-1234 ') as v`);
    expect(saved[0].v).toBe("555-1234");
    const rows = await sql(
      `select mobile_phone, emergency_contact, first_name from private.tenants where id = $1`,
      [world.tenants.tenant.id],
    );
    expect(rows[0]).toEqual({ mobile_phone: "555-1234", emergency_contact: "Mum 555-0000", first_name: "Tina" });
    const other = await sql(`select mobile_phone from private.tenants where id = $1`, [world.tenants.tenant2.id]);
    expect(other).toEqual(before);

    const cleared = await sqlAs<{ v: string | null }>("tenant", `select public.update_tenant_phone('') as v`);
    expect(cleared[0].v).toBeNull();
  });

  it("landlord phone save updates only their own Landlords row", async () => {
    const saved = await sqlAs<{ v: string }>("landlord", `select public.update_landlord_phone('555-4321') as v`);
    expect(saved[0].v).toBe("555-4321");
    const rows = await sql<{ id: string; mobile_phone: string | null }>(
      `select id, mobile_phone from public."Landlords" where id in ($1, $2) order by id`,
      [world.landlord.id, world.otherLandlord.id],
    );
    const byId = new Map(rows.map((r) => [Number(r.id), r.mobile_phone]));
    expect(byId.get(world.landlord.id)).toBe("555-4321");
    expect(byId.get(world.otherLandlord.id)).not.toBe("555-4321");
  });

  it("refuses the wrong role, pending users, anon and long values", async () => {
    for (const persona of ["landlord", "worker", "admin", "pending"] as const) {
      const err = await refused(sqlAs(persona, `select public.update_tenant_phone('1')`));
      expect(err.code, persona).toBe("42501");
    }
    for (const persona of ["tenant", "worker", "admin", "pending"] as const) {
      const err = await refused(sqlAs(persona, `select public.update_landlord_phone('1')`));
      expect(err.code, persona).toBe("42501");
    }
    expect((await refused(sqlAs("anon", `select public.update_tenant_phone('1')`))).code).toBe("42501");
    expect((await refused(sqlAs("tenant", `select public.update_tenant_phone(repeat('1', 41))`))).code).toBe("22023");
    expect((await refused(sqlAs("landlord", `select public.update_landlord_phone(repeat('1', 41))`))).code).toBe("22023");
  });
});
