/**
 * W0 — Wave 0 hardening (docs/plans/maintenance-workflow-v2.md §2.4).
 *
 * Grouped by defect (D1–D9) and by review finding (C1, M1–M4, #128). Each defect has a
 * check that the hole is closed on the fully migrated schema and a regression check
 * that the legitimate flow still works. Checks against the schema *before* each W0
 * migration live in tests/migrations/w0-on-existing-data.test.ts.
 *
 *   D1  20261201120000_w0_storage_photo_uploader_bind
 *   D2  20261201120100_w0_worker_services_admin_only
 *   D3  20261201120200_w0_protect_trigger_close_gaps, 20261201130400_w0_protect_no_direct_open;
 *       live body after staging #123: 20261201235900_w0_reconcile_staging_123_protect
 *   D4  20261201120300_w0_request_delete_archive
 *   D5  20261201120400_w0_landlord_owns_property_level
 *   D6  20261201120500_w0_internal_comment_audience_staff
 *   D9  20261201120600_w0_payments_idempotency
 *   #128 20261201235950_w0_photo_delete_closed_freeze; photo-row DELETE, can_select_maintenance_request
 *       and the request select policy after staging #127: 20261202120100_w0_reconcile_staging_127
 *
 * The last describe checks that PR #111 (landlord report-an-issue, LP-B1,
 * 20261130140000) still works on top of the W0 policies.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { beforeAll, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import { buildInbox } from "@/lib/inbox";
import { amountTextToCents, centsToAmountText, remainingCents } from "@/components/rent/payment-dialog";
import {
  anonClient,
  clientFor,
  expectDenied,
  expectOk,
  pngFile,
  resetWorld,
  signInApp,
  sql,
  type World,
} from "../support/harness";

const BUCKET = "maintenance-photos";

let world: World;
let admin: SupabaseClient;
let sam: SupabaseClient;
let riley: SupabaseClient;
let tenant: SupabaseClient;
let landlord: SupabaseClient;
let landlord2: SupabaseClient;

const inDays = (d: number) => new Date(Date.now() + d * 24 * 3600 * 1000).toISOString();

/** A tenant-reported request on Unit 1A (Lena's Maple Court). */
async function unitRequest(title: string): Promise<number> {
  const [row] = await sql<{ id: string }>(
    `insert into public."MaintenanceRequests"
       (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
     values ($1, $2, $3, $4, 'Details from the tenant.', 'Plumbing', true) returning id`,
    [world.units.a.id, world.property.id, world.tenants.tenant.id, title],
  );
  return Number(row.id);
}

/** A property-level request (no unit), as the office raises for common areas. */
async function propertyRequest(title: string, propertyId: number): Promise<number> {
  const [row] = await sql<{ id: string }>(
    `insert into public."MaintenanceRequests" (unit_id, property_id, title, description, category)
     values (null, $1, $2, 'Common area.', 'Roof / leaks') returning id`,
    [propertyId, title],
  );
  return Number(row.id);
}

/** Office assigns and schedules the job for a worker (SQL editor, like the seed). */
async function assign(id: number, staffId: number): Promise<void> {
  await sql(
    `update public."MaintenanceRequests"
        set status = 'Scheduled', assigned_staff_id = $2, scheduled_for = now() + interval '1 day'
      where id = $1`,
    [id, staffId],
  );
}

async function row<T = Record<string, unknown>>(id: number): Promise<T> {
  const [r] = await sql<T>(`select * from public."MaintenanceRequests" where id = $1`, [id]);
  return r;
}

const objectExists = async (path: string) =>
  (await sql(`select 1 from storage.objects where bucket_id = $1 and name = $2`, [BUCKET, path])).length === 1;

beforeAll(async () => {
  world = await resetWorld();
  await sql(`update public."Staff" set services = '{Plumbing}' where id = $1`, [world.staff.worker.id]);
  await sql(`update public."Staff" set services = '{Electrical}' where id = $1`, [world.staff.worker2.id]);
  [admin, sam, riley, tenant, landlord, landlord2] = await Promise.all([
    clientFor("admin"),
    clientFor("worker"),
    clientFor("worker2"),
    clientFor("tenant"),
    clientFor("landlord"),
    clientFor("landlord2"),
  ]);
});

// ── D1 ──────────────────────────────────────────────────────────────
describe("[W0] D1 photo files are bound to their uploader", () => {
  let id: number;
  let tenantPath: string;

  beforeAll(async () => {
    id = await unitRequest("Leaking trap");
    await signInApp("tenant");
    tenantPath = (await data.uploadMaintenancePhoto(id, pngFile("leak.png"))).storage_path;
    await assign(id, world.staff.worker.id);
  });

  test("[W0] the assigned worker cannot overwrite the tenant's photo file", async () => {
    const res = await sam.storage.from(BUCKET).update(tenantPath, pngFile("overwrite.png"));
    expect(res.error, "overwrite must be refused").not.toBeNull();
    const upsert = await sam.storage.from(BUCKET).upload(tenantPath, pngFile("overwrite.png"), { upsert: true });
    expect(upsert.error, "upsert must be refused").not.toBeNull();
  });

  test("[W0] the assigned worker cannot delete the tenant's photo file or row", async () => {
    const res = await sam.storage.from(BUCKET).remove([tenantPath]);
    expect(res.data ?? []).toEqual([]);
    expect(await objectExists(tenantPath), "the tenant's file is still there").toBe(true);
    expectDenied(
      await sam.from("MaintenanceRequestPhotos").delete().eq("storage_path", tenantPath).select("id"),
      "the photo row stays too",
    );
  });

  test("[W0] nobody can upload a file into someone else's unfinished photo row", async () => {
    const path = `${id}/${randomUUID()}.png`;
    await sql(
      `insert into public."MaintenanceRequestPhotos" (maintenance_request_id, storage_path, uploaded_by_user_id, uploaded_by_role)
       values ($1, $2, $3, 'tenant')`,
      [id, path, world.users.tenant.id],
    );
    const planted = await sam.storage.from(BUCKET).upload(path, pngFile("planted.png"));
    expect(planted.error).not.toBeNull();
    expect(await objectExists(path)).toBe(false);
    // The uploader can still finish it ("retry missing photo").
    expect((await tenant.storage.from(BUCKET).upload(path, pngFile("retry.png"))).error).toBeNull();
    expect(await objectExists(path)).toBe(true);
  });

  test("[W0] regression: a worker replaces and removes their own photo; the tenant removes theirs; admin removes any", async () => {
    await signInApp("worker");
    const mine = await data.uploadMaintenancePhoto(id, pngFile("work.png"));
    expect((await sam.storage.from(BUCKET).update(mine.storage_path, pngFile("work-2.png"))).error).toBeNull();
    expect((await sam.storage.from(BUCKET).remove([mine.storage_path])).data).toHaveLength(1);

    await signInApp("tenant");
    const second = await data.uploadMaintenancePhoto(id, pngFile("second.png"));
    expect((await tenant.storage.from(BUCKET).remove([second.storage_path])).data).toHaveLength(1);

    expect((await admin.storage.from(BUCKET).remove([tenantPath])).data).toHaveLength(1);
    expect(await objectExists(tenantPath)).toBe(false);
  });

  test("[W0] regression: the landlord still cannot write photo files on a tenant's request", async () => {
    await signInApp("tenant");
    const p = await data.uploadMaintenancePhoto(id, pngFile("again.png"));
    expect((await landlord.storage.from(BUCKET).remove([p.storage_path])).data ?? []).toEqual([]);
    expect(await objectExists(p.storage_path)).toBe(true);
  });
});

// ── D2 ──────────────────────────────────────────────────────────────
describe("[W0] D2 trades are set by the office", () => {
  test("[W0] a worker cannot add trades to see more pooled jobs", async () => {
    const res = await riley.rpc("update_staff_profile", { p_services: ["Electrical", "Plumbing"] });
    expect(res.error?.code).toBe("42501");
    expect(res.error?.message).toMatch(/Trades are set by the office/);
    const [staff] = await sql<{ services: string[] }>(`select services from public."Staff" where id = $1`, [
      world.staff.worker2.id,
    ]);
    expect(staff.services).toEqual(["Electrical"]);
  });

  test("[W0] a worker cannot clear their trades either", async () => {
    const res = await riley.rpc("update_staff_profile", { p_services: [] });
    expect(res.error?.code).toBe("42501");
  });

  test("[W0] regression: a worker still edits name, company and phone, and sees their trades read-only", async () => {
    const saved = expectOk(
      await riley.rpc("update_staff_profile", {
        p_first_name: "Riley",
        p_last_name: "Wrench",
        p_company_name: "Wrench Electric",
        p_phone: "(410) 555-0188",
        p_services: ["Electrical"],
      }),
    ) as { company_name: string; services: string[] };
    expect(saved).toMatchObject({ company_name: "Wrench Electric", services: ["Electrical"] });

    await signInApp("worker2");
    expect(await data.getMyTrades()).toEqual(["Electrical"]);
  });

  test("[W0] regression: the admin still edits a worker's trades from the People screen", async () => {
    await signInApp("admin");
    const updated = await data.updateStaff(world.staff.worker2.id, { services: ["Electrical", "Heating / AC"] });
    expect(updated.services).toEqual(["Electrical", "Heating / AC"]);
    await signInApp("worker2");
    expect(await data.getMyTrades()).toEqual(["Electrical", "Heating / AC"]);
    await sql(`update public."Staff" set services = '{Electrical}' where id = $1`, [world.staff.worker2.id]);
  });
});

// ── D3 ──────────────────────────────────────────────────────────────
describe("[W0] D3 workers cannot edit protected fields or completed jobs", () => {
  async function samStarted(title: string): Promise<number> {
    const id = await unitRequest(title);
    await assign(id, world.staff.worker.id);
    await signInApp("worker");
    await data.updateWorkOrder(id, { status: "in_progress" }, { previousStatus: "scheduled" });
    return id;
  }

  async function samCompleted(title: string): Promise<number> {
    const id = await samStarted(title);
    await data.uploadMaintenancePhoto(id, pngFile("done.png"));
    await data.updateWorkOrder(id, { status: "closed", resolution_notes: "Fixed." }, { previousStatus: "in_progress" });
    return id;
  }

  test("[W0] the assigned worker cannot change priority, vendor or property", async () => {
    const id = await samStarted("Protected fields");
    expect((await sam.from("MaintenanceRequests").update({ priority: "Urgent" }).eq("id", id).select()).error).not.toBeNull();
    expect(
      (await sam.from("MaintenanceRequests").update({ vendor_id: world.vendor.id }).eq("id", id).select()).error,
    ).not.toBeNull();
    expect(await row<{ priority: string; vendor_id: number | null }>(id)).toMatchObject({
      priority: "Normal",
      vendor_id: null,
    });

    // A property-level job (no unit): moving it to another landlord's property.
    const common = await propertyRequest("Gutter", world.property.id);
    await assign(common, world.staff.worker.id);
    expect(
      (
        await sam
          .from("MaintenanceRequests")
          .update({ property_id: world.otherProperty.id })
          .eq("id", common)
          .select()
      ).error,
    ).not.toBeNull();
    expect((await row<{ property_id: number }>(common)).property_id).toBe(world.property.id);
  });

  test("[W0] a completed job cannot be un-completed or edited by the worker", async () => {
    const id = await samCompleted("Frozen after close");
    const reopen = await sam
      .from("MaintenanceRequests")
      .update({ status: "In Progress", closed_at: null })
      .eq("id", id)
      .select();
    expect(reopen.error).not.toBeNull();
    const edit = await sam.from("MaintenanceRequests").update({ resolution_notes: "Actually not done" }).eq("id", id).select();
    expect(edit.error).not.toBeNull();
    expect(await row<{ status: string; resolution_notes: string }>(id)).toMatchObject({
      status: "Closed",
      resolution_notes: "Fixed.",
    });
  });

  test("[W0] started_at and closed_at are server time, not what the client sends", async () => {
    const id = await unitRequest("Server clock");
    await assign(id, world.staff.worker.id);
    const future = inDays(5);
    expectOk(
      await sam
        .from("MaintenanceRequests")
        .update({ status: "In Progress", started_at: future })
        .eq("id", id)
        .select(),
    );
    const started = await row<{ started_at: string }>(id);
    expect(Math.abs(new Date(started.started_at).getTime() - Date.now())).toBeLessThan(60_000);

    await signInApp("worker");
    await data.uploadMaintenancePhoto(id, pngFile("done.png"));
    expectOk(
      await sam
        .from("MaintenanceRequests")
        .update({ status: "Closed", closed_at: inDays(9), resolution_notes: "Done.", started_at: inDays(8) })
        .eq("id", id)
        .select(),
    );
    const closed = await row<{ started_at: string; closed_at: string }>(id);
    expect(closed.started_at, "a worker cannot move the start").toBe(started.started_at);
    expect(Math.abs(new Date(closed.closed_at).getTime() - Date.now())).toBeLessThan(60_000);
  });

  test("[W0] regression: hold and resume keep the first start; complete still works", async () => {
    const id = await samStarted("Hold then resume");
    const { started_at: first } = await row<{ started_at: string }>(id);
    await data.updateWorkOrder(
      id,
      { status: "on_hold", hold_reason: "Waiting on a part", next_follow_up_date: inDays(2).slice(0, 10) },
      { previousStatus: "in_progress" },
    );
    expect(await row<{ status: string; started_at: string }>(id)).toMatchObject({ status: "On Hold", started_at: first });
    await data.updateWorkOrder(id, { status: "in_progress" }, { previousStatus: "on_hold" });
    expect((await row<{ started_at: string }>(id)).started_at).toBe(first);
    await data.uploadMaintenancePhoto(id, pngFile("done.png"));
    const done = await data.updateWorkOrder(id, { status: "closed", resolution_notes: "Part fitted." }, { previousStatus: "in_progress" });
    expect(done.status).toBe("closed");
  });

  test("[W0] regression: the tenant still confirms or reopens a completed job, and the admin still reopens", async () => {
    const confirmed = await samCompleted("Tenant confirms");
    await signInApp("tenant");
    await data.confirmMaintenanceRequestFixed(confirmed);
    expect((await row<{ tenant_fix_response: string }>(confirmed)).tenant_fix_response).toBe("confirmed");

    const reopened = await samCompleted("Tenant reopens");
    await signInApp("tenant");
    await data.reopenMaintenanceRequestNotFixed(reopened, "Still dripping");
    expect(await row<{ status: string; closed_at: string | null }>(reopened)).toMatchObject({
      status: "Scheduled",
      closed_at: null,
    });

    const byAdmin = await samCompleted("Admin reopens");
    await signInApp("admin");
    await data.updateWorkOrder(byAdmin, { status: "in_progress" }, { previousStatus: "closed" });
    expect((await row<{ status: string }>(byAdmin)).status).toBe("In Progress");
  });
});

// ── D4 ──────────────────────────────────────────────────────────────
describe("[W0] D4 a deleted request keeps an audit copy", () => {
  test("[W0] admin Delete still works and archives the request, history, comments and photos", async () => {
    const id = await unitRequest("To be deleted");
    await assign(id, world.staff.worker.id);
    await signInApp("tenant");
    await data.uploadMaintenancePhoto(id, pngFile("evidence.png"));
    await data.addMaintenanceComment(id, "Please hurry", "tenant_visible");
    await signInApp("admin");
    await data.addMaintenanceComment(id, "Owner pays on 30 days", "internal");

    await data.deleteWorkOrder(id);
    expect(await sql(`select 1 from public."MaintenanceRequests" where id = $1`, [id])).toHaveLength(0);
    expect(await sql(`select 1 from public."MaintenanceRequestComments" where maintenance_request_id = $1`, [id])).toHaveLength(0);

    const [archived] = await sql<{
      deleted_by: string;
      request: { title: string };
      status_history: Array<{ to_status: string }>;
      comments: Array<{ body: string }>;
      photos: Array<{ storage_path: string }>;
    }>(`select * from private.maintenance_request_archive where request_id = $1`, [id]);
    expect(archived.deleted_by).toBe(world.users.admin.id);
    expect(archived.request.title).toBe("To be deleted");
    expect(archived.status_history.map((h) => h.to_status)).toEqual(["Open", "Scheduled"]);
    expect(archived.comments.map((c) => c.body)).toEqual(["Please hurry", "Owner pays on 30 days"]);
    expect(archived.photos).toHaveLength(1);
  });

  test("[W0] the archive is not readable through the API", async () => {
    const [privs] = await sql<{ auth: boolean; anon: boolean }>(
      `select has_table_privilege('authenticated', 'private.maintenance_request_archive', 'SELECT') as auth,
              has_table_privilege('anon', 'private.maintenance_request_archive', 'SELECT') as anon`,
    );
    expect(privs).toEqual({ auth: false, anon: false });
  });

  test("[W0] regression: non-admins still cannot delete requests (and nothing is archived)", async () => {
    const id = await unitRequest("Not deletable");
    await assign(id, world.staff.worker.id);
    expectDenied(await sam.from("MaintenanceRequests").delete().eq("id", id).select());
    expectDenied(await tenant.from("MaintenanceRequests").delete().eq("id", id).select());
    expect(await sql(`select 1 from private.maintenance_request_archive where request_id = $1`, [id])).toHaveLength(0);
  });
});

// ── D5 ──────────────────────────────────────────────────────────────
describe("[W0] D5 landlords own property-level requests", () => {
  let mine: number;
  let theirs: number;
  let unitLevel: number;

  const ids = async (client: SupabaseClient) =>
    ((await client.from("MaintenanceRequests").select("id")).data ?? []).map((r) => Number(r.id));

  beforeAll(async () => {
    mine = await propertyRequest("Maple Court roof", world.property.id);
    theirs = await propertyRequest("Birch House gutter", world.otherProperty.id);
    unitLevel = await unitRequest("Unit 1A sink");
    await sql(
      `insert into public."MaintenanceRequestComments" (maintenance_request_id, body, visibility, author_role)
       values ($1, 'Roofer booked', 'tenant_visible', 'admin'), ($2, 'Gutter cleaner booked', 'tenant_visible', 'admin')`,
      [mine, theirs],
    );
    await sql(
      `insert into public."MaintenanceRequestPhotos" (maintenance_request_id, storage_path, uploaded_by_role)
       values ($1, $2, 'admin')`,
      [mine, `${mine}/roof.png`],
    );
    await sql(
      `insert into public."MaintenanceRequestLandlordPrices" (maintenance_request_id, amount) values ($1, 640), ($2, 210)`,
      [mine, theirs],
    );
  });

  test("[W0] the owning landlord sees a property-level request and everything on it", async () => {
    expect(await ids(landlord)).toContain(mine);
    const read = async (table: string) =>
      (await landlord.from(table).select("*").eq("maintenance_request_id", mine)).data ?? [];
    expect((await read("MaintenanceRequestComments")).map((c) => c.body)).toEqual(["Roofer booked"]);
    expect(await read("MaintenanceRequestPhotos")).toHaveLength(1);
    expect((await read("MaintenanceRequestStatusHistory")).map((h) => h.to_status)).toEqual(["Open"]);
    expect((await read("MaintenanceRequestLandlordPrices")).map((p) => Number(p.amount))).toEqual([640]);
  });

  test("[W0] the owning landlord can message on it; landlords stay read-only on the row", async () => {
    await signInApp("landlord");
    const posted = await data.addMaintenanceComment(mine, "Please use the side gate", "tenant_visible");
    expect(posted.body).toBe("Please use the side gate");
    expectDenied(await landlord.from("MaintenanceRequests").update({ title: "x" }).eq("id", mine).select());
  });

  test("[W0] cross-landlord isolation: each landlord sees only their own property's requests", async () => {
    const lena = await ids(landlord);
    const oscar = await ids(landlord2);
    expect(lena).toEqual(expect.arrayContaining([mine, unitLevel]));
    expect(lena).not.toContain(theirs);
    expect(oscar).toContain(theirs);
    expect(oscar).not.toContain(mine);
    expect(oscar).not.toContain(unitLevel);
    for (const table of ["MaintenanceRequestComments", "MaintenanceRequestPhotos", "MaintenanceRequestLandlordPrices"]) {
      expect((await landlord2.from(table).select("*").eq("maintenance_request_id", mine)).data, table).toEqual([]);
      expect((await landlord.from(table).select("*").eq("maintenance_request_id", theirs)).data, table).toEqual([]);
    }
    await signInApp("landlord2");
    await expect(data.addMaintenanceComment(mine, "not mine", "tenant_visible")).rejects.toThrow();
  });

  test("[W0] a landlord login that is not approved sees none of it", async () => {
    await sql(`update public.user_roles set account_status = 'suspended' where user_id = $1`, [world.users.landlord2.id]);
    try {
      expect(await ids(landlord2)).toEqual([]);
    } finally {
      await sql(`update public.user_roles set account_status = 'approved' where user_id = $1`, [world.users.landlord2.id]);
    }
  });

  test("[W0] regression: tenants and other workers still do not see property-level requests", async () => {
    expect(await ids(tenant)).not.toContain(mine);
    expect(await ids(riley)).not.toContain(mine);
  });
});

// ── D6 ──────────────────────────────────────────────────────────────
describe("[W0] D6 internal comments follow one worker", () => {
  const bodiesSeenBy = async (client: SupabaseClient, id: number) =>
    ((await client.from("MaintenanceRequestComments").select("body").eq("maintenance_request_id", id).order("id")).data ?? []).map(
      (c) => c.body as string,
    );

  test("[W0] after reassignment the new worker cannot read the previous worker's internal thread", async () => {
    const id = await unitRequest("Reassigned job");
    await assign(id, world.staff.worker.id);
    await signInApp("worker");
    await data.addMaintenanceComment(id, "Sam: quote is $180 labour", "internal");
    await data.addMaintenanceComment(id, "Sam: booked for Tuesday", "tenant_visible");
    await signInApp("admin");
    await data.addMaintenanceComment(id, "Office: Sam, you get $150", "internal");

    await assign(id, world.staff.worker2.id);
    expect(await bodiesSeenBy(riley, id)).toEqual(["Sam: booked for Tuesday"]);

    await signInApp("admin");
    await data.addMaintenanceComment(id, "Office: Riley, you get $160", "internal");
    expect(await bodiesSeenBy(riley, id)).toEqual(["Sam: booked for Tuesday", "Office: Riley, you get $160"]);
    expect(await bodiesSeenBy(admin, id)).toHaveLength(4);

    // Back to Sam: he reads his own thread, not Riley's.
    await assign(id, world.staff.worker.id);
    expect(await bodiesSeenBy(sam, id)).toEqual([
      "Sam: quote is $180 labour",
      "Sam: booked for Tuesday",
      "Office: Sam, you get $150",
    ]);
  });

  test("[W0] a client cannot address an internal comment to someone else", async () => {
    const id = await unitRequest("Forged audience");
    await assign(id, world.staff.worker.id);
    const inserted = expectOk(
      await sam
        .from("MaintenanceRequestComments")
        .insert({
          maintenance_request_id: id,
          body: "for Riley?",
          visibility: "internal",
          author_user_id: world.users.worker.id,
          author_role: "maintenance",
          author_staff_id: world.staff.worker.id,
          audience_staff_id: world.staff.worker2.id,
        })
        .select("audience_staff_id")
        .single(),
    ) as { audience_staff_id: number };
    expect(inserted.audience_staff_id).toBe(world.staff.worker.id);
  });

  test("[W0] regression: release still writes the reason, addressed to the releasing worker, and the office reads it", async () => {
    const id = await unitRequest("Pooled then released");
    expectOk(
      await admin.rpc("offer_maintenance_request", {
        p_request_id: id,
        p_scheduled_for: inDays(1),
        p_worker_price: 100,
        p_landlord_price: 150,
      }),
    );
    expectOk(await sam.rpc("accept_maintenance_request", { p_request_id: id }));
    expectOk(await sam.rpc("release_maintenance_request", { p_request_id: id, p_reason: "Van broke down" }));
    const { data: rows } = await admin
      .from("MaintenanceRequestComments")
      .select("body, visibility, audience_staff_id")
      .eq("maintenance_request_id", id);
    expect(rows).toEqual([
      { body: "Released this job: Van broke down", visibility: "internal", audience_staff_id: world.staff.worker.id },
    ]);
    // Given back to Sam later, he sees his own note again.
    await assign(id, world.staff.worker.id);
    expect(await bodiesSeenBy(sam, id)).toEqual(["Released this job: Van broke down"]);
  });

  test("[W0] regression: the inbox and unread logic only build from comments the viewer can read", async () => {
    const id = await unitRequest("Inbox check");
    await assign(id, world.staff.worker.id);
    await signInApp("admin");
    await data.addMaintenanceComment(id, "Office: for Sam only", "internal");
    await assign(id, world.staff.worker2.id);

    const { data: rows } = await riley
      .from("MaintenanceRequestComments")
      .select("id, created_at, maintenance_request_id, author_user_id, author_role, author_tenant_id, author_staff_id, visibility, body")
      .eq("maintenance_request_id", id);
    const inbox = buildInbox(
      { officeMessages: [], officeReads: [], comments: rows ?? [], requestReads: [] },
      { role: "maintenance", userId: world.users.worker2.id },
    );
    expect(inbox, "Riley has no conversation from Sam's note").toEqual([]);

    await signInApp("admin");
    await data.addMaintenanceComment(id, "Office: Riley, please call the tenant", "internal");
    const { data: after } = await riley
      .from("MaintenanceRequestComments")
      .select("id, created_at, maintenance_request_id, author_user_id, author_role, author_tenant_id, author_staff_id, visibility, body")
      .eq("maintenance_request_id", id);
    const inbox2 = buildInbox(
      { officeMessages: [], officeReads: [], comments: after ?? [], requestReads: [] },
      { role: "maintenance", userId: world.users.worker2.id },
    );
    expect(inbox2).toHaveLength(1);
    expect(inbox2[0]).toMatchObject({ kind: "request", unread: true, last: { body: "Office: Riley, please call the tenant" } });
  });

  test("[W0] regression: tenants and landlords still never read internal comments", async () => {
    const id = await unitRequest("No leaks");
    await assign(id, world.staff.worker.id);
    await signInApp("admin");
    await data.addMaintenanceComment(id, "Office only", "internal");
    expect(await bodiesSeenBy(tenant, id)).toEqual([]);
    expect(await bodiesSeenBy(landlord, id)).toEqual([]);
  });
});

// ── D9 ──────────────────────────────────────────────────────────────
describe("[W0] D9 a manual payment is recorded once", () => {
  let leaseId: number;

  async function freshCharge(period: string, amount = 1450): Promise<number> {
    const [charge] = await sql<{ id: number }>(
      `insert into public."RentCharges" (lease_id, period, due_date, amount)
       values ($1, $2, ($2 || '-01')::date, $3) returning id`,
      [leaseId, period, amount],
    );
    return Number(charge.id);
  }

  const paymentsOn = (chargeId: number) =>
    sql<{ id: number; amount: string }>(`select id, amount from public."Payments" where charge_id = $1`, [chargeId]);

  beforeAll(async () => {
    const [lease] = await sql<{ id: number }>(
      `insert into public."Leases" (unit_id, primary_tenant_id, start_date, end_date, monthly_rent)
       values ($1, $2, '2026-01-01', '2026-12-31', 1450) returning id`,
      [world.units.a.id, world.tenants.tenant.id],
    );
    leaseId = Number(lease.id);
  });

  test("[W0] the same key twice (a double-click) records one payment", async () => {
    const chargeId = await freshCharge("2098-01");
    await signInApp("admin");
    const key = randomUUID();
    const first = await data.recordPayment({ charge_id: chargeId, amount: 500, method: "check", idempotency_key: key });
    const again = await data.recordPayment({ charge_id: chargeId, amount: 500, method: "check", idempotency_key: key });
    expect(first).toMatchObject({ amount_paid: 500, status: "partial" });
    expect(again).toMatchObject({ amount_paid: 500, status: "partial" });
    expect(await paymentsOn(chargeId)).toHaveLength(1);
  });

  // PGlite has one connection, so these two calls run one after the other: this
  // checks the replay path, not row locking (that needs a real Postgres).
  test("[W0] two back-to-back calls with the same key (serialized by PGlite) record one payment", async () => {
    const chargeId = await freshCharge("2098-02");
    const key = randomUUID();
    const call = () => admin.rpc("record_payment", { p_charge_id: chargeId, p_amount: 300, p_idempotency_key: key });
    const results = await Promise.all([call(), call()]);
    for (const r of results) expect(r.error).toBeNull();
    expect(await paymentsOn(chargeId)).toHaveLength(1);
  });

  test("[W0] a key reused on another charge is refused", async () => {
    const a = await freshCharge("2098-03");
    const b = await freshCharge("2098-04");
    const key = randomUUID();
    expectOk(await admin.rpc("record_payment", { p_charge_id: a, p_amount: 10, p_idempotency_key: key }));
    const res = await admin.rpc("record_payment", { p_charge_id: b, p_amount: 10, p_idempotency_key: key });
    expect(res.error?.code).toBe("22023");
    expect(await paymentsOn(b)).toHaveLength(0);
  });

  test("[W0] a removed payment leaves a record of what was removed, and by whom", async () => {
    const chargeId = await freshCharge("2098-05");
    await signInApp("admin");
    await data.recordPayment({ charge_id: chargeId, amount: 75, method: "cash", reference: "oops" });
    const [payment] = await paymentsOn(chargeId);
    const after = await data.deletePayment(payment.id);
    expect(after).toMatchObject({ amount_paid: 0, status: "open" });
    const [gone] = await sql<{ charge_id: number; deleted_by: string; payment: { amount: number; reference: string } }>(
      `select charge_id, deleted_by, payment from private.payment_deletions where payment_id = $1`,
      [payment.id],
    );
    expect(gone).toMatchObject({ charge_id: chargeId, deleted_by: world.users.admin.id });
    expect(gone.payment).toMatchObject({ amount: 75, reference: "oops" });
    const [privs] = await sql<{ auth: boolean }>(
      `select has_table_privilege('authenticated', 'private.payment_deletions', 'SELECT') as auth`,
    );
    expect(privs.auth).toBe(false);
  });

  test("[W0] regression: calls without a key keep working, and only one record_payment signature exists", async () => {
    const chargeId = await freshCharge("2098-06");
    await signInApp("admin");
    await data.recordPayment({ charge_id: chargeId, amount: 100 });
    const second = await data.recordPayment({ charge_id: chargeId, amount: 100 });
    expect(second).toMatchObject({ amount_paid: 200 });
    expect(await paymentsOn(chargeId)).toHaveLength(2);

    const sigs = await sql<{ sig: string }>(
      `select pg_get_function_identity_arguments(p.oid) as sig
         from pg_proc p join pg_namespace n on n.oid = p.pronamespace
        where n.nspname = 'public' and p.proname = 'record_payment'`,
    );
    expect(sigs).toHaveLength(1);
    const anon = await anonClient().rpc("record_payment", { p_charge_id: chargeId, p_amount: 1 });
    expect(anon.error).not.toBeNull();
    expect((await tenant.rpc("record_payment", { p_charge_id: chargeId, p_amount: 1 })).error?.message).toMatch(
      /Only admins/,
    );
  });
});

// ── Review fixes ────────────────────────────────────────────────────
// 20261201130000..130400: C1, M1, M2, M3, M4 and the D3 / D9 minors.

describe("[W0] C1 one photo row per stored file", () => {
  let id: number;
  let tenantPath: string;

  beforeAll(async () => {
    id = await unitRequest("Duplicate row attack");
    await signInApp("tenant");
    tenantPath = (await data.uploadMaintenancePhoto(id, pngFile("problem.png"))).storage_path;
    await assign(id, world.staff.worker.id);
    await signInApp("worker");
    await data.updateWorkOrder(id, { status: "in_progress" }, { previousStatus: "scheduled" });
  });

  const plant = (path: string) =>
    sam
      .from("MaintenanceRequestPhotos")
      .insert({
        maintenance_request_id: id,
        storage_path: path,
        uploaded_by_user_id: world.users.worker.id,
        uploaded_by_role: "maintenance",
      })
      .select("id");

  test("[W0] a worker cannot add their own row naming the tenant photo's file", async () => {
    const res = await plant(tenantPath);
    expect(res.error?.message).toMatch(/already saved/);
    expect(await sql(`select 1 from public."MaintenanceRequestPhotos" where storage_path = $1`, [tenantPath])).toHaveLength(1);
    // So the tenant's file stays out of reach.
    expect((await sam.storage.from(BUCKET).update(tenantPath, pngFile("x.png"))).error).not.toBeNull();
    expect((await sam.storage.from(BUCKET).remove([tenantPath])).data ?? []).toEqual([]);
    expect(await objectExists(tenantPath)).toBe(true);
  });

  test("[W0] a worker cannot adopt a stored file whose row was removed", async () => {
    await signInApp("tenant");
    const orphan = await data.uploadMaintenancePhoto(id, pngFile("orphan.png"));
    expectOk(await tenant.from("MaintenanceRequestPhotos").delete().eq("id", orphan.id).select("id"));
    expect(await objectExists(orphan.storage_path)).toBe(true);
    expect((await plant(orphan.storage_path)).error?.message).toMatch(/already saved/);
  });

  test("[W0] the worker cannot complete the job with the tenant's photo", async () => {
    await signInApp("worker");
    await expect(
      data.updateWorkOrder(id, { status: "closed", resolution_notes: "Done." }, { previousStatus: "in_progress" }),
    ).rejects.toThrow(/photo of the finished work/);
  });

  test("[W0] a stored file cannot be replaced once the job is completed, and tenants never replace files", async () => {
    await signInApp("worker");
    const proof = await data.uploadMaintenancePhoto(id, pngFile("proof.png"));
    expect((await sam.storage.from(BUCKET).update(proof.storage_path, pngFile("proof-2.png"))).error).toBeNull();
    await data.updateWorkOrder(id, { status: "closed", resolution_notes: "Done." }, { previousStatus: "in_progress" });
    expect((await sam.storage.from(BUCKET).update(proof.storage_path, pngFile("proof-3.png"))).error).not.toBeNull();
    // Admin can still replace a file.
    expect((await admin.storage.from(BUCKET).update(proof.storage_path, pngFile("proof-4.png"))).error).toBeNull();

    const other = await unitRequest("Tenant replace");
    await signInApp("tenant");
    const mine = await data.uploadMaintenancePhoto(other, pngFile("mine.png"));
    expect((await tenant.storage.from(BUCKET).update(mine.storage_path, pngFile("mine-2.png"))).error).not.toBeNull();
  });

  test("[W0] review #128: a photo file or row cannot be deleted once the job is completed (admin still can)", async () => {
    // Worker: the completion proof survives close.
    const job = await unitRequest("Proof after close");
    await assign(job, world.staff.worker.id);
    await signInApp("worker");
    const proof = await data.uploadMaintenancePhoto(job, pngFile("keep.png"));
    await sql(
      `update public."MaintenanceRequests" set status = 'Closed', closed_at = now(), resolution_notes = 'Done.' where id = $1`,
      [job],
    );
    expect((await sam.storage.from(BUCKET).remove([proof.storage_path])).data ?? []).toEqual([]);
    expect(await objectExists(proof.storage_path)).toBe(true);
    expectDenied(await sam.from("MaintenanceRequestPhotos").delete().eq("id", proof.id).select("id"));

    // Tenant: their own report photo is frozen after close too (before close they can remove it).
    const other = await unitRequest("Tenant photo after close");
    await signInApp("tenant");
    const mine = await data.uploadMaintenancePhoto(other, pngFile("report.png"));
    await sql(
      `update public."MaintenanceRequests" set status = 'Closed', closed_at = now(), resolution_notes = 'Done.' where id = $1`,
      [other],
    );
    expect((await tenant.storage.from(BUCKET).remove([mine.storage_path])).data ?? []).toEqual([]);
    expect(await objectExists(mine.storage_path)).toBe(true);
    expectDenied(await tenant.from("MaintenanceRequestPhotos").delete().eq("id", mine.id).select("id"));

    // Admin can still remove a file after close.
    expect((await admin.storage.from(BUCKET).remove([mine.storage_path])).data).toHaveLength(1);
  });

  test("[W0] storage paths are unique in the database", async () => {
    const [idx] = await sql<{ def: string }>(
      `select indexdef as def from pg_indexes where indexname = 'maintenance_request_photos_storage_path_key'`,
    );
    expect(idx.def).toMatch(/UNIQUE INDEX .*\(storage_path\)/);
  });
});

describe("[W0] M1 historical internal comments: office-only unless provably for the current worker", () => {
  const correct = (ids: number[]) =>
    sql(`select private.w0_correct_internal_comment_audience($1::bigint[])`, [`{${ids.join(",")}}`]);
  const audienceOf = async (commentId: number) =>
    (
      await sql<{ audience_staff_id: number | null }>(
        `select audience_staff_id from public."MaintenanceRequestComments" where id = $1`,
        [commentId],
      )
    )[0].audience_staff_id;
  const officeNote = async (requestId: number, body: string) =>
    Number(
      (
        await sql<{ id: string }>(
          `insert into public."MaintenanceRequestComments" (maintenance_request_id, body, visibility, author_role)
           values ($1, $2, 'internal', 'admin') returning id`,
          [requestId, body],
        )
      )[0].id,
    );
  /** What the first D6 backfill did: give the row to whoever holds the job now. */
  const oldBackfill = (commentId: number, staffId: number) =>
    sql(`update public."MaintenanceRequestComments" set audience_staff_id = $2 where id = $1`, [commentId, staffId]);

  test("[W0] a note from the previous worker's era goes office-only; the current worker keeps theirs", async () => {
    const id = await unitRequest("History correction");
    await assign(id, world.staff.worker.id);
    const samEra = await officeNote(id, "Sam gets $150");
    const samOwn = Number(
      (
        await sql<{ id: string }>(
          `insert into public."MaintenanceRequestComments"
             (maintenance_request_id, body, visibility, author_role, author_staff_id)
           values ($1, 'Sam: need a part', 'internal', 'maintenance', $2) returning id`,
          [id, world.staff.worker.id],
        )
      )[0].id,
    );
    // Sam hands it back, the office gives it to Riley.
    await sql(
      `update public."MaintenanceRequests" set assigned_staff_id = null, status = 'Open', scheduled_for = null where id = $1`,
      [id],
    );
    await assign(id, world.staff.worker2.id);
    const rileyEra = await officeNote(id, "Riley gets $160");
    for (const c of [samEra, rileyEra]) await oldBackfill(c, world.staff.worker2.id);

    await correct([samEra, samOwn, rileyEra]);
    expect(await audienceOf(samEra), "Sam's era is not Riley's").toBeNull();
    expect(await audienceOf(samOwn), "worker-written rows keep their author").toBe(world.staff.worker.id);
    expect(await audienceOf(rileyEra)).toBe(world.staff.worker2.id);
    expect((await riley.from("MaintenanceRequestComments").select("body").eq("maintenance_request_id", id)).data).toEqual([
      { body: "Riley gets $160" },
    ]);
  });

  test("[W0] a direct reassignment with no status change is caught by the recorded hand-over", async () => {
    const id = await unitRequest("Silent reassignment");
    await assign(id, world.staff.worker.id);
    const samEra = await officeNote(id, "For Sam");
    await sql(`update public."MaintenanceRequests" set assigned_staff_id = $2 where id = $1`, [id, world.staff.worker2.id]);
    await oldBackfill(samEra, world.staff.worker2.id);
    await correct([samEra]);
    expect(await audienceOf(samEra)).toBeNull();
  });

  test("[W0] no worker now, or no sign of when the worker took it: office-only", async () => {
    const open = await unitRequest("Nobody holds it");
    const n1 = await officeNote(open, "Unassigned note");
    await oldBackfill(n1, world.staff.worker.id);
    await correct([n1]);
    expect(await audienceOf(n1)).toBeNull();

    // Assigned without a trace (status already In Progress, set by SQL): cannot prove it.
    const silent = await unitRequest("No trace");
    await sql(
      `update public."MaintenanceRequests" set assigned_staff_id = $2, status = 'In Progress', started_at = now() where id = $1`,
      [silent, world.staff.worker.id],
    );
    await sql(`delete from private.maintenance_request_handovers where maintenance_request_id = $1`, [silent]);
    const n2 = await officeNote(silent, "Hmm");
    await oldBackfill(n2, world.staff.worker.id);
    await correct([n2]);
    expect(await audienceOf(n2)).toBeNull();
  });
});

describe("[W0] M2 office notes written while nobody holds the job reach the next worker only", () => {
  const bodiesSeenBy = async (client: SupabaseClient, id: number) =>
    ((await client.from("MaintenanceRequestComments").select("body").eq("maintenance_request_id", id).order("id")).data ?? []).map(
      (c) => c.body as string,
    );

  test("[W0] a pooled job's gate code reaches the worker who accepts it; a release does not pass it on", async () => {
    const id = await unitRequest("Gate code");
    expectOk(
      await admin.rpc("offer_maintenance_request", {
        p_request_id: id,
        p_scheduled_for: inDays(1),
        p_worker_price: 100,
        p_landlord_price: 150,
      }),
    );
    await signInApp("admin");
    await data.addMaintenanceComment(id, "Gate code 1234", "internal");
    expectOk(await sam.rpc("accept_maintenance_request", { p_request_id: id }));
    expect(await bodiesSeenBy(sam, id)).toEqual(["Gate code 1234"]);

    expectOk(await sam.rpc("release_maintenance_request", { p_request_id: id, p_reason: "Too far" }));
    await signInApp("admin");
    await data.addMaintenanceComment(id, "Key is under the mat", "internal");
    await data.updateWorkOrder(
      id,
      { status: "scheduled", assigned_staff_id: world.staff.worker2.id, scheduled_at: inDays(2) },
      { previousStatus: "open" },
    );
    expect(await bodiesSeenBy(riley, id), "only notes written after Sam handed it back").toEqual(["Key is under the mat"]);
    expect((await bodiesSeenBy(admin, id)).length).toBe(3);
  });

  test("[W0] a job reopened to New keeps the earlier worker's notes away from the next worker", async () => {
    const id = await unitRequest("Reopened to New");
    await assign(id, world.staff.worker.id);
    await signInApp("admin");
    await data.addMaintenanceComment(id, "Sam: owner pays late", "internal");
    await data.updateWorkOrder(id, { status: "open", assigned_staff_id: null, scheduled_at: null }, { previousStatus: "scheduled" });
    await data.addMaintenanceComment(id, "Next worker: dog in yard", "internal");
    await assign(id, world.staff.worker2.id);
    expect(await bodiesSeenBy(riley, id)).toEqual(["Next worker: dog in yard"]);
  });
});

describe("[W0] M3 rent payments are whole cents", () => {
  test("[W0] record_payment refuses more than two decimal places (22023)", async () => {
    const [lease] = await sql<{ id: number }>(
      `insert into public."Leases" (unit_id, primary_tenant_id, start_date, end_date, monthly_rent)
       values ($1, $2, '2026-01-01', '2026-12-31', 1450) returning id`,
      [world.units.b.id, world.tenants.tenant2.id],
    );
    const [charge] = await sql<{ id: number }>(
      `insert into public."RentCharges" (lease_id, period, due_date, amount) values ($1, '2097-01', '2097-01-01', 1450) returning id`,
      [lease.id],
    );
    for (const bad of [1449.8999999999999, 10.005]) {
      const res = await admin.rpc("record_payment", { p_charge_id: charge.id, p_amount: bad });
      expect(res.error?.code, String(bad)).toBe("22023");
    }
    const ok = expectOk(await admin.rpc("record_payment", { p_charge_id: charge.id, p_amount: 1449.9 })) as {
      amount_paid: number;
      status: string;
    };
    expect(ok).toMatchObject({ status: "partial" });
    expect(Number(ok.amount_paid)).toBe(1449.9);
  });

  test("[W0] the payment dialog prefills and parses in cents", () => {
    expect(remainingCents({ amount: 1450, amount_paid: 0.1 })).toBe(144990);
    expect(remainingCents({ amount: 100, amount_paid: 150 })).toBe(0);
    expect(centsToAmountText(144990)).toBe("1449.90");
    expect(centsToAmountText(145000)).toBe("1450");
    expect(amountTextToCents("1449.9")).toBe(144990);
    expect(amountTextToCents("12.345")).toBeNull();
    expect(amountTextToCents("0")).toBeNull();
    expect(amountTextToCents("")).toBeNull();
  });
});

describe("[W0] D9 replay must be the same payment", () => {
  test("[W0] the same key with a different amount is refused; the same payment replays", async () => {
    // The Unit 2B lease the M3 test made.
    const [lease] = await sql<{ id: number }>(`select id from public."Leases" where unit_id = $1 limit 1`, [
      world.units.b.id,
    ]);
    const [charge] = await sql<{ id: number }>(
      `insert into public."RentCharges" (lease_id, period, due_date, amount) values ($1, '2097-02', '2097-02-01', 1450) returning id`,
      [lease.id],
    );
    const key = randomUUID();
    const pay = (amount: number, reference = "chk 101") =>
      admin.rpc("record_payment", {
        p_charge_id: charge.id,
        p_amount: amount,
        p_method: "check",
        p_reference: reference,
        p_paid_at: "2097-02-03",
        p_idempotency_key: key,
      });
    expectOk(await pay(500));
    expectOk(await pay(500), "replay of the same payment");
    expect((await pay(600)).error?.code).toBe("22023");
    expect((await pay(500, "chk 102")).error?.code).toBe("22023");
    expect(await sql(`select 1 from public."Payments" where charge_id = $1`, [charge.id])).toHaveLength(1);

    // Even if a pre-hash keyed payment row has idempotency_hash IS NULL, a
    // replay with different amount/method/date/reference is refused with 22023,
    // while an identical replay still succeeds.
    await sql(`update public."Payments" set idempotency_hash = null where idempotency_key = $1`, [key]);
    expect((await pay(600)).error?.code).toBe("22023");
    expect((await pay(500, "chk 102")).error?.code).toBe("22023");
    expectOk(await pay(500), "exact replay against NULL idempotency_hash");
    expect(await sql(`select 1 from public."Payments" where charge_id = $1`, [charge.id])).toHaveLength(1);
  });
});

describe("[W0] M4 the delete archive keeps prices, staff notes and read marks", () => {
  test("[W0] admin Delete archives every table that cascades with the request", async () => {
    const id = await unitRequest("Archive everything");
    await assign(id, world.staff.worker.id);
    await sql(`insert into public."MaintenanceRequestWorkerPrices" (maintenance_request_id, amount) values ($1, 120)`, [id]);
    await sql(`insert into public."MaintenanceRequestLandlordPrices" (maintenance_request_id, amount) values ($1, 180)`, [id]);
    await sql(`select private.w1_backfill_legacy_prices()`);
    await sql(`insert into public."MaintenanceRequestStaffNotes" (maintenance_request_id, notes) values ($1, 'Side door')`, [id]);
    expectOk(
      await sam
        .from("MaintenanceThreadReads")
        .upsert({ maintenance_request_id: id, thread: "shared", last_read_at: new Date().toISOString() })
        .select(),
    );
    await signInApp("admin");
    await data.deleteWorkOrder(id);
    const [a] = await sql<{
      worker_prices: Array<{ amount: number }>;
      landlord_prices: Array<{ amount: number }>;
      staff_notes: Array<{ notes: string }>;
      thread_reads: Array<{ user_id: string; thread: string }>;
      price_versions: Array<{ kind: string; worker_comp_cents: number; landlord_price_cents: number }>;
      price_lines: Array<{ kind: string; amount_cents: number }>;
    }>(`select * from private.maintenance_request_archive where request_id = $1`, [id]);
    expect(a.worker_prices.map((p) => Number(p.amount))).toEqual([120]);
    expect(a.landlord_prices.map((p) => Number(p.amount))).toEqual([180]);
    expect(a.staff_notes.map((n) => n.notes)).toEqual(["Side door"]);
    expect(a.thread_reads).toEqual([expect.objectContaining({ user_id: world.users.worker.id, thread: "shared" })]);
    expect(a.price_versions).toEqual([
      expect.objectContaining({ kind: "legacy", worker_comp_cents: 12000, landlord_price_cents: 18000 }),
    ]);
    expect(a.price_lines).toEqual([expect.objectContaining({ kind: "labor", amount_cents: 12000 })]);
  });
});

describe("[W0] D3 a worker cannot move a job back to New by editing it", () => {
  test("[W0] status Open is refused for the assigned worker; release still works", async () => {
    const id = await unitRequest("No sneaky Open");
    await assign(id, world.staff.worker.id);
    const res = await sam.from("MaintenanceRequests").update({ status: "Open" }).eq("id", id).select();
    expect(res.error?.message).toMatch(/release it/);
    expect((await row<{ status: string }>(id)).status).toBe("Scheduled");
    expectOk(await sam.rpc("release_maintenance_request", { p_request_id: id, p_reason: "Sick" }));
    expect(await row<{ status: string; assigned_staff_id: number | null }>(id)).toMatchObject({
      status: "Open",
      assigned_staff_id: null,
    });
  });
});

// ── #111 (LP-B1) after W0 ──────────────────────────────────────────
// 20261130140000_landlord_create_maintenance_request (PR #111) sorts before
// every W0 file, and W0 re-creates the ownership helpers, the request select
// policy and the photo storage policies. These checks prove the W0 versions
// keep #111: a landlord reports an issue on their own unit or common area,
// attaches, retries, replaces and removes their own photos on that draft, and
// cannot reach another landlord's request or anyone else's photo.
describe("[W0] landlord report-an-issue (#111, LP-B1) survives the W0 policies", () => {
  const draft = (title: string, unitId: number | null, propertyId = world.property.id) => ({
    title,
    description: "Reported by the owner.",
    category: "General repair",
    property_id: propertyId,
    unit_id: unitId,
    permission_to_enter: true,
  });

  /** A photo row written by the landlord whose file never arrived. */
  const landlordRowWithoutFile = async (requestId: number): Promise<string> => {
    const path = `${requestId}/${randomUUID()}.png`;
    expectOk(
      await landlord
        .from("MaintenanceRequestPhotos")
        .insert({
          maintenance_request_id: requestId,
          storage_path: path,
          uploaded_by_user_id: world.users.landlord.id,
          uploaded_by_role: "landlord",
        })
        .select("id"),
    );
    return path;
  };

  test("[W0] a landlord creates a request on their own unit and on their own property, and sees both", async () => {
    await signInApp("landlord");
    const onUnit = await data.submitLandlordMaintenanceRequest(draft("Owner: unit 1A tap", world.units.a.id));
    const onProperty = await data.submitLandlordMaintenanceRequest(draft("Owner: hallway light", null));
    expect(onUnit).toMatchObject({ unit_id: world.units.a.id, property_id: world.property.id });
    expect(onProperty).toMatchObject({ unit_id: null, property_id: world.property.id });

    const [r] = await sql<{ status: string; submitted_by_tenant_id: string | null; assigned_staff_id: string | null }>(
      `select status, submitted_by_tenant_id, assigned_staff_id from public."MaintenanceRequests" where id = $1`,
      [onProperty.id],
    );
    expect(r).toEqual({ status: "Open", submitted_by_tenant_id: null, assigned_staff_id: null });

    const lena = ((await landlord.from("MaintenanceRequests").select("id")).data ?? []).map((x) => Number(x.id));
    expect(lena).toEqual(expect.arrayContaining([onUnit.id, onProperty.id]));
    const oscar = ((await landlord2.from("MaintenanceRequests").select("id")).data ?? []).map((x) => Number(x.id));
    expect(oscar).not.toContain(onUnit.id);
    expect(oscar).not.toContain(onProperty.id);
    // The reporting landlord reads (and writes in) the thread on it, through can_select_maintenance_request.
    expect((await data.addMaintenanceComment(onProperty.id, "Gate code 1234", "tenant_visible")).body).toBe(
      "Gate code 1234",
    );
  });

  test("[W0] a landlord cannot create a request on another landlord's property or unit, nor when not approved", async () => {
    const insert = (row: Record<string, unknown>) =>
      landlord
        .from("MaintenanceRequests")
        .insert({ title: "x", description: "x", category: "Other", status: "Open", is_test_data: false, ...row })
        .select("id");
    expectDenied(await insert({ property_id: world.otherProperty.id, unit_id: null }));
    expectDenied(await insert({ property_id: world.otherProperty.id, unit_id: world.units.other.id }));
    expectDenied(await insert({ property_id: world.property.id, unit_id: world.units.other.id }));

    await sql(`update public.user_roles set account_status = 'suspended' where user_id = $1`, [world.users.landlord.id]);
    try {
      expectDenied(await insert({ property_id: world.property.id, unit_id: null }));
    } finally {
      await sql(`update public.user_roles set account_status = 'approved' where user_id = $1`, [world.users.landlord.id]);
    }
  });

  test("[W0] a landlord uploads, retries, replaces and removes their own photo on their own draft", async () => {
    await signInApp("landlord");
    const wo = await data.submitLandlordMaintenanceRequest(draft("Owner: cracked tile", null));
    const photo = await data.uploadMaintenancePhoto(wo.id, pngFile("tile.png"));
    expect(await objectExists(photo.storage_path)).toBe(true);

    // "Try again": the row was saved, the file did not arrive; the landlord finishes it.
    const missing = await landlordRowWithoutFile(wo.id);
    await data.retryMissingMaintenancePhoto({ storage_path: missing }, pngFile("tile-retry.png"));
    expect(await objectExists(missing)).toBe(true);

    // Replace in place (#111 storage UPDATE, kept by C1 for the uploading landlord while Open).
    expect((await landlord.storage.from(BUCKET).update(photo.storage_path, pngFile("tile-2.png"))).error).toBeNull();
    expect((await landlord.storage.from(BUCKET).remove([photo.storage_path])).data).toHaveLength(1);
    expect(await objectExists(photo.storage_path)).toBe(false);
  });

  test("[W0] once the office takes the landlord's request, the landlord's photo rights end", async () => {
    await signInApp("landlord");
    const wo = await data.submitLandlordMaintenanceRequest(draft("Owner: gutter", world.units.a.id));
    const photo = await data.uploadMaintenancePhoto(wo.id, pngFile("gutter.png"));
    const missing = await landlordRowWithoutFile(wo.id);
    await assign(wo.id, world.staff.worker.id);

    await expect(data.uploadMaintenancePhoto(wo.id, pngFile("late.png"))).rejects.toThrow();
    expect((await landlord.storage.from(BUCKET).upload(missing, pngFile("late-retry.png"))).error).not.toBeNull();
    expect((await landlord.storage.from(BUCKET).update(photo.storage_path, pngFile("late-2.png"))).error).not.toBeNull();
    expect((await landlord.storage.from(BUCKET).remove([photo.storage_path])).data ?? []).toEqual([]);
    expect(await objectExists(photo.storage_path)).toBe(true);
    // Still readable.
    expect((await landlord.storage.from(BUCKET).createSignedUrl(photo.storage_path, 60)).error).toBeNull();
  });

  test("[W0] another landlord cannot touch the draft or its photos; the landlord cannot touch the office's photo on it", async () => {
    await signInApp("landlord");
    const wo = await data.submitLandlordMaintenanceRequest(draft("Owner: porch rail", null));
    const photo = await data.uploadMaintenancePhoto(wo.id, pngFile("rail.png"));

    // Oscar (landlord2) owns Birch House, not Maple Court.
    expectDenied(
      await landlord2
        .from("MaintenanceRequestPhotos")
        .insert({
          maintenance_request_id: wo.id,
          storage_path: `${wo.id}/${randomUUID()}.png`,
          uploaded_by_user_id: world.users.landlord2.id,
          uploaded_by_role: "landlord",
        })
        .select("id"),
    );
    expect((await landlord2.storage.from(BUCKET).update(photo.storage_path, pngFile("x.png"))).error).not.toBeNull();
    expect((await landlord2.storage.from(BUCKET).remove([photo.storage_path])).data ?? []).toEqual([]);
    expect((await landlord2.storage.from(BUCKET).createSignedUrl(photo.storage_path, 60)).error).not.toBeNull();
    expect((await landlord2.from("MaintenanceRequestPhotos").select("id").eq("maintenance_request_id", wo.id)).data).toEqual(
      [],
    );

    // An office photo on Lena's own draft stays the office's (D1 uploader binding).
    const officePath = `${wo.id}/${randomUUID()}.png`;
    await sql(
      `insert into public."MaintenanceRequestPhotos" (maintenance_request_id, storage_path, uploaded_by_user_id, uploaded_by_role)
       values ($1, $2, $3, 'admin')`,
      [wo.id, officePath, world.users.admin.id],
    );
    expect((await landlord.storage.from(BUCKET).upload(officePath, pngFile("planted.png"))).error).not.toBeNull();
    expect(await objectExists(officePath)).toBe(false);
    expect((await admin.storage.from(BUCKET).upload(officePath, pngFile("office.png"))).error).toBeNull();
    expect((await landlord.storage.from(BUCKET).update(officePath, pngFile("swap.png"))).error).not.toBeNull();
    expect((await landlord.storage.from(BUCKET).remove([officePath])).data ?? []).toEqual([]);
    expect(await objectExists(officePath)).toBe(true);

    // And Lena cannot add photos on Oscar's property-level request.
    const theirs = await propertyRequest("Birch House porch", world.otherProperty.id);
    await expect(data.uploadMaintenancePhoto(theirs, pngFile())).rejects.toThrow();
  });
});

// ── Reconcile with staging #127 (20261202120100_w0_reconcile_staging_127) ──
describe("[W0] staging #127 (landlord follow-ups) and W0 hold together", () => {
  const fileAsLena = async (title: string, unitId: number | null): Promise<number> => {
    await signInApp("landlord");
    const wo = await data.submitLandlordMaintenanceRequest({
      title,
      description: "Reported by the owner.",
      category: "General repair",
      property_id: world.property.id,
      unit_id: unitId,
      permission_to_enter: true,
    });
    return wo.id;
  };

  test("[W0] #127 photo-row delete keeps the Closed freeze: the landlord removes their row while Open, nobody but admin once Closed", async () => {
    // #127: the reporting landlord deletes their own photo row on their Open, unassigned request.
    const open = await fileAsLena("Owner: loose step", null);
    const first = await data.uploadMaintenancePhoto(open, pngFile("step.png"));
    expectOk(await landlord.from("MaintenanceRequestPhotos").delete().eq("id", first.id).select("id"));

    // W0 #128: once Closed, the landlord (and the tenant, tested above) cannot remove it; admin can.
    const kept = await data.uploadMaintenancePhoto(open, pngFile("step-2.png"));
    await sql(
      `update public."MaintenanceRequests" set status = 'Closed', closed_at = now(), resolution_notes = 'Done.' where id = $1`,
      [open],
    );
    expectDenied(await landlord.from("MaintenanceRequestPhotos").delete().eq("id", kept.id).select("id"));
    expect((await landlord.storage.from(BUCKET).remove([kept.storage_path])).data ?? []).toEqual([]);
    expect(await objectExists(kept.storage_path)).toBe(true);
    expectOk(await admin.from("MaintenanceRequestPhotos").delete().eq("id", kept.id).select("id"));
  });

  test("[W0] D5 + #127 read rule: unit tenant sees landlord-filed unit requests, never internal notes; owners keep property-level requests", async () => {
    const tom = await clientFor("tenant2");
    const onUnit = await fileAsLena("Owner: 1A smoke alarm", world.units.a.id);
    const commonArea = await fileAsLena("Owner: Maple Court gate", null);
    const birch = await propertyRequest("Birch House gutter", world.otherProperty.id);
    await sql(
      `insert into public."MaintenanceRequestComments" (maintenance_request_id, body, visibility, author_role)
       values ($1, 'Office only: owner pays', 'internal', 'admin'), ($1, 'We will come Tuesday', 'tenant_visible', 'admin')`,
      [onUnit],
    );

    const idsOf = async (client: SupabaseClient) =>
      ((await client.from("MaintenanceRequests").select("id")).data ?? []).map((x) => Number(x.id));
    // #127: Tina (unit 1A) reads Lena's 1A request, not the common-area one; Tom (2B) reads neither.
    const tina = await idsOf(tenant);
    expect(tina).toContain(onUnit);
    expect(tina).not.toContain(commonArea);
    expect(await idsOf(tom)).not.toContain(onUnit);
    // W0 D6: the unit tenant sees the tenant-visible reply only.
    const bodies = ((await tenant.from("MaintenanceRequestComments").select("body").eq("maintenance_request_id", onUnit)).data ?? []).map(
      (c) => c.body,
    );
    expect(bodies).toEqual(["We will come Tuesday"]);
    // W0 D5: property-level requests stay with their owner, through the policy and can_select_maintenance_request.
    expect(await idsOf(landlord)).toEqual(expect.arrayContaining([onUnit, commonArea]));
    expect(await idsOf(landlord)).not.toContain(birch);
    expect(await idsOf(landlord2)).toContain(birch);
    expect((await landlord2.rpc("list_request_reporter_names", { p_request_ids: [onUnit] })).data).toEqual([]);
  });
});
