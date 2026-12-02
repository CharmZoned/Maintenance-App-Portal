import { describe, expect, it } from "vitest";
import { EmulatorError, resetWorld, sql, sqlAs } from "../support/harness";

describe("[C] notification delivery controls", () => {
  it("fail-closes both channels after a world reset and hides RPCs from anon and signed-in users", async () => {
    await resetWorld();

    const anon = await sqlAs("anon", `select public.notification_get_delivery_controls()`).catch((e) => e);
    expect(anon).toBeInstanceOf(EmulatorError);
    expect((anon as EmulatorError).code).toBe("42501");

    const admin = await sqlAs("admin", `select public.notification_get_delivery_controls()`).catch((e) => e);
    expect(admin).toBeInstanceOf(EmulatorError);
    expect((admin as EmulatorError).code).toBe("42501");

    const tenant = await sqlAs("tenant", `select * from private.notification_delivery_controls`).catch((e) => e);
    expect(tenant).toBeInstanceOf(EmulatorError);
    expect((tenant as EmulatorError).code).toBe("42501");

    const asOwner = await sql<{ controls: { email_live: boolean; push_live: boolean } }>(
      `select public.notification_get_delivery_controls() as controls`,
    );
    expect(asOwner[0]?.controls).toMatchObject({ email_live: false, push_live: false });
  });
});
