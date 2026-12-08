/**
 * R4 — Maintenance requests
 * Tenants submit requests with a category and photos; staff work them through
 * statuses; every status change is recorded.
 */
import { beforeAll, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import { listRequestReporterNames } from "@/lib/request-reporters";
import { MAINTENANCE_CATEGORIES } from "@/types";
import {
  clientFor,
  expectDenied,
  expectOk,
  pdfFile,
  pngFile,
  resetWorld,
  signInApp,
  sql,
  tomorrow,
  type World,
} from "../support/harness";

let world: World;

beforeAll(async () => {
  world = await resetWorld();
});

/** A request as the database would hold it after a tenant submits (fixture, bypasses the app). */
async function seedRequest(over: { title?: string; tenant?: "tenant" | "tenant2" } = {}): Promise<number> {
  const who = over.tenant ?? "tenant";
  const unit = who === "tenant" ? world.units.a.id : world.units.b.id;
  const [row] = await sql<{ id: number }>(
    `insert into public."MaintenanceRequests"
       (title, description, category, unit_id, property_id, submitted_by_tenant_id)
     values ($1, 'Seeded for a test', 'General repair', $2, $3, $4) returning id`,
    [over.title ?? "Seeded request", unit, world.property.id, world.tenants[who].id],
  );
  return Number(row.id);
}

async function assign(requestId: number, staffId = world.staff.worker.id): Promise<void> {
  await sql(
    `update public."MaintenanceRequests"
        set assigned_staff_id = $2, scheduled_for = now() + interval '1 day', status = 'Scheduled'
      where id = $1`,
    [requestId, staffId],
  );
}

describe("[R4] Maintenance requests", () => {
  describe("a tenant submits a request", () => {
    test("the request is created Open, numbered, and tied to the tenant's own unit", async () => {
      await signInApp("tenant");
      const wo = await data.submitTenantMaintenanceRequest({
        title: "Kitchen tap drips",
        description: "It has been dripping since Monday.",
        category: "Plumbing",
        permission_to_enter: true,
      });
      expect(wo).toMatchObject({
        status: "open",
        category: "Plumbing",
        priority: "normal",
        permission_to_enter: true,
        unit_id: world.units.a.id,
        property_id: world.property.id,
        tenant_id: world.tenants.tenant.id,
      });
      expect(wo.request_number).toMatch(/^MR-\d{6}$/);
    });

    test("sending the same draft twice creates one request", async () => {
      await signInApp("tenant");
      const draft = {
        title: "Hall light flickers",
        description: "Flickers every few seconds.",
        category: "Electrical",
        permission_to_enter: true,
        client_submission_id: crypto.randomUUID(),
      };
      const first = await data.submitTenantMaintenanceRequest(draft);
      const again = await data.submitTenantMaintenanceRequest(draft);
      expect(again.id).toBe(first.id);
      const rows = await sql<{ n: number }>(
        `select count(*)::int as n from public."MaintenanceRequests" where client_submission_id = $1`,
        [draft.client_submission_id],
      );
      expect(rows[0].n).toBe(1);
    });

    test("a landlord sending the same draft twice creates one request (23505 replay)", async () => {
      await signInApp("landlord");
      const draft = {
        title: "Porch step loose",
        description: "Front step rocks when you stand on it.",
        category: "General repair",
        property_id: world.property.id,
        unit_id: null,
        permission_to_enter: true,
        client_submission_id: crypto.randomUUID(),
      };
      const first = await data.submitLandlordMaintenanceRequest(draft);
      const again = await data.submitLandlordMaintenanceRequest(draft);
      expect(again.id).toBe(first.id);
      const rows = await sql<{ n: number }>(
        `select count(*)::int as n from public."MaintenanceRequests" where client_submission_id = $1`,
        [draft.client_submission_id],
      );
      expect(rows[0].n).toBe(1);
    });

    test("tenant emergency priority is forced to Normal (admin-only priority)", async () => {
      await signInApp("tenant");
      const wo = await data.submitTenantMaintenanceRequest({
        title: "No heat",
        description: "Boiler is off and it is freezing.",
        category: "Heating / AC",
        permission_to_enter: false,
        priority: "urgent",
      });
      expect(wo.priority).toBe("normal");
    });

    test.each(MAINTENANCE_CATEGORIES)("category '%s' offered in the form is accepted", async (category) => {
      await signInApp("tenant");
      const wo = await data.submitTenantMaintenanceRequest({
        title: `Category check: ${category}`,
        description: "Checking every category in the dropdown saves.",
        category,
        permission_to_enter: false,
      });
      expect(wo.category).toBe(category);
    });

    test("a category that is not on the list is refused", async () => {
      await signInApp("tenant");
      await expect(
        data.submitTenantMaintenanceRequest({
          title: "Bad category",
          description: "Should not save.",
          category: "Interior design",
          permission_to_enter: false,
        }),
      ).rejects.toThrow(/category/i);
    });

    test("a title and description are required", async () => {
      await signInApp("tenant");
      await expect(
        data.submitTenantMaintenanceRequest({ title: "   ", description: "x", category: "Other", permission_to_enter: false }),
      ).rejects.toThrow(/title/i);
    });

    test("the tenant sees their own requests in 'My requests'", async () => {
      await signInApp("tenant");
      const mine = await data.listWorkOrders();
      expect(mine.length).toBeGreaterThanOrEqual(2);
      expect(mine.every((w) => w.tenant_id === world.tenants.tenant.id)).toBe(true);
    });

    test("the submit form knows which unit the tenant lives in", async () => {
      await signInApp("tenant");
      expect(await data.getTenantHomeContext()).toMatchObject({
        unit_id: world.units.a.id,
        unit_label: "1A",
        property_name: "Maple Court",
      });
    });
  });

  describe("what a tenant cannot do", () => {
    const base = () => ({
      title: "Forged",
      description: "Should be refused",
      category: "Other",
      status: "Open",
      unit_id: world.units.a.id,
      property_id: world.property.id,
      submitted_by_tenant_id: world.tenants.tenant.id,
    });

    test("submit a request for someone else's unit", async () => {
      const client = await clientFor("tenant");
      expectDenied(await client.from("MaintenanceRequests").insert({ ...base(), unit_id: world.units.b.id }).select());
    });

    test("submit a request in another tenant's name", async () => {
      const client = await clientFor("tenant");
      expectDenied(
        await client.from("MaintenanceRequests").insert({ ...base(), submitted_by_tenant_id: world.tenants.tenant2.id }).select(),
      );
    });

    test("pre-assign a worker or skip the queue with a later status", async () => {
      const client = await clientFor("tenant");
      expectDenied(
        await client.from("MaintenanceRequests").insert({ ...base(), assigned_staff_id: world.staff.worker.id }).select(),
      );
      expectDenied(
        await client
          .from("MaintenanceRequests")
          .insert({ ...base(), status: "Closed", closed_at: new Date().toISOString(), resolution_notes: "done" })
          .select(),
      );
    });

    test("see another tenant's requests", async () => {
      const otherId = await seedRequest({ tenant: "tenant2", title: "Tom's private request" });
      const client = await clientFor("tenant");
      const { data: rows } = await client.from("MaintenanceRequests").select("id").eq("id", otherId);
      expect(rows).toEqual([]);
    });

    test("edit or close a request after submitting it", async () => {
      const id = await seedRequest();
      const client = await clientFor("tenant");
      expectDenied(await client.from("MaintenanceRequests").update({ title: "Edited" }).eq("id", id).select());
      expectDenied(
        await client
          .from("MaintenanceRequests")
          .update({ status: "Closed", closed_at: new Date().toISOString(), resolution_notes: "never mind" })
          .eq("id", id)
          .select(),
      );
    });
  });

  describe("a landlord files a request", () => {
    type Row = Record<string, unknown> & { id: number };
    const fresh = (over: Record<string, unknown> = {}) => ({
      title: "Hallway light out",
      description: "The light on the stairs has stopped working.",
      category: "Electrical",
      submitted_by_landlord_id: world.landlord.id,
      ...over,
    });

    test("on their own unit: created Open, numbered, property filled in, permission to enter No by default", async () => {
      const client = await clientFor("landlord");
      const res = await client
        .from("MaintenanceRequests")
        .insert(fresh({ unit_id: world.units.a.id }))
        .select("*")
        .single();
      const row = expectOk(res, "landlord files on their own unit") as Row;
      expect(row).toMatchObject({
        status: "Open",
        unit_id: world.units.a.id,
        property_id: world.property.id,
        submitted_by_landlord_id: world.landlord.id,
        submitted_by_tenant_id: null,
        permission_to_enter: false,
        assigned_staff_id: null,
      });
      expect(String(row.request_number)).toMatch(/^MR-\d{6}$/);
    });

    test("on a common area of their own property (no unit), and can read it back", async () => {
      const client = await clientFor("landlord");
      const row = expectOk(
        await client
          .from("MaintenanceRequests")
          .insert(
            fresh({
              title: "Front gate sticks",
              category: "Exterior / yard",
              unit_id: null,
              property_id: world.property.id,
              permission_to_enter: true,
            }),
          )
          .select("id, unit_id, property_id, permission_to_enter")
          .single(),
        "landlord files a common-area request",
      ) as Row;
      expect(row).toMatchObject({ unit_id: null, property_id: world.property.id, permission_to_enter: true });

      const { data: mine } = await client.from("MaintenanceRequests").select("id").eq("id", row.id);
      expect(mine).toEqual([{ id: row.id }]);
      const admin = await clientFor("admin");
      expect((await admin.from("MaintenanceRequests").select("id").eq("id", row.id)).data).toEqual([{ id: row.id }]);
    });

    test("the status history records the landlord as the one who created it", async () => {
      const client = await clientFor("landlord");
      const row = expectOk(
        await client
          .from("MaintenanceRequests")
          .insert(fresh({ title: "History — landlord", unit_id: null, property_id: world.property.id }))
          .select("id")
          .single(),
      ) as Row;
      const { data: trail } = await client
        .from("MaintenanceRequestStatusHistory")
        .select("from_status, to_status, changed_by_role, changed_by_user_id, note")
        .eq("maintenance_request_id", row.id);
      expect(trail).toEqual([
        {
          from_status: null,
          to_status: "Open",
          changed_by_role: "landlord",
          changed_by_user_id: world.users.landlord.id,
          note: "Created",
        },
      ]);
    });

    test("is refused on another landlord's unit or property", async () => {
      const client = await clientFor("landlord");
      expectDenied(
        await client.from("MaintenanceRequests").insert(fresh({ unit_id: world.units.other.id })).select(),
        "another landlord's unit",
      );
      expectDenied(
        await client
          .from("MaintenanceRequests")
          .insert(fresh({ unit_id: null, property_id: world.otherProperty.id }))
          .select(),
        "another landlord's common area",
      );
      expect(
        await sql(`select 1 from public."MaintenanceRequests" where submitted_by_landlord_id is not null and property_id = $1`, [
          world.otherProperty.id,
        ]),
      ).toHaveLength(0);
    });

    test("is refused in another landlord's name, in a tenant's name, or with no reporter", async () => {
      const client = await clientFor("landlord");
      const unit = { unit_id: world.units.a.id };
      expectDenied(
        await client
          .from("MaintenanceRequests")
          .insert(fresh({ ...unit, submitted_by_landlord_id: world.otherLandlord.id }))
          .select(),
      );
      expectDenied(
        await client
          .from("MaintenanceRequests")
          .insert(fresh({ ...unit, submitted_by_landlord_id: null, submitted_by_tenant_id: world.tenants.tenant.id }))
          .select(),
      );
      expectDenied(
        await client
          .from("MaintenanceRequests")
          .insert(fresh({ ...unit, submitted_by_tenant_id: world.tenants.tenant.id }))
          .select(),
      );
      expectDenied(
        await client.from("MaintenanceRequests").insert(fresh({ ...unit, submitted_by_landlord_id: null })).select(),
      );
    });

    test("is refused if they pre-set the status, a worker, a date or a pool offer", async () => {
      const client = await clientFor("landlord");
      const unit = { unit_id: world.units.a.id };
      const forged: Array<[string, Record<string, unknown>]> = [
        ["assignee", { assigned_staff_id: world.staff.worker.id }],
        ["status", { status: "Scheduled", assigned_staff_id: world.staff.worker.id, scheduled_for: new Date().toISOString() }],
        ["closed", { status: "Closed", closed_at: new Date().toISOString(), resolution_notes: "done" }],
        ["schedule", { scheduled_for: new Date().toISOString() }],
        ["pool offer", { offered_at: new Date().toISOString(), scheduled_for: new Date().toISOString() }],
        ["vendor", { vendor_id: world.vendor.id }],
        ["test data", { is_test_data: true }],
      ];
      for (const [why, over] of forged) {
        expectDenied(
          await client
            .from("MaintenanceRequests")
            .insert(fresh({ ...unit, title: `Forged ${why}`, ...over }))
            .select(),
          why,
        );
      }
      expect(await sql(`select 1 from public."MaintenanceRequests" where title like 'Forged %'`)).toHaveLength(0);
    });

    test("a request can never carry both a tenant and a landlord reporter", async () => {
      await expect(
        sql(
          `insert into public."MaintenanceRequests"
             (title, description, category, unit_id, submitted_by_tenant_id, submitted_by_landlord_id)
           values ('Two reporters', 'x', 'Other', $1, $2, $3)`,
          [world.units.a.id, world.tenants.tenant.id, world.landlord.id],
        ),
      ).rejects.toThrow(/requests_single_reporter/);
    });

    test("a tenant cannot file in a landlord's name", async () => {
      const client = await clientFor("tenant");
      expectDenied(
        await client
          .from("MaintenanceRequests")
          .insert({
            title: "Tenant as landlord",
            description: "Should be refused",
            category: "Other",
            unit_id: world.units.a.id,
            property_id: world.property.id,
            submitted_by_landlord_id: world.landlord.id,
          })
          .select(),
      );
    });

    test("the landlord adds photos to their request, at most 5", async () => {
      const client = await clientFor("landlord");
      const row = expectOk(
        await client
          .from("MaintenanceRequests")
          .insert(fresh({ title: "Landlord photos", unit_id: null, property_id: world.property.id }))
          .select("id")
          .single(),
      ) as Row;
      await signInApp("landlord");
      for (let i = 0; i < 5; i++) {
        const photo = await data.uploadMaintenancePhoto(row.id, pngFile(`landlord-${i}.png`));
        expect(photo.storage_path).toMatch(new RegExp(`^${row.id}/[^/]+\\.png$`));
      }
      expect(await data.listMaintenancePhotos(row.id)).toHaveLength(5);
      await expect(data.uploadMaintenancePhoto(row.id, pngFile("landlord-sixth.png"))).rejects.toThrow(
        /at most 5 photos/i,
      );
      const rows = await sql<{ uploaded_by_role: string }>(
        `select uploaded_by_role from public."MaintenanceRequestPhotos" where maintenance_request_id = $1`,
        [row.id],
      );
      expect(rows).toHaveLength(5);
      expect(rows.every((r) => r.uploaded_by_role === "landlord")).toBe(true);
    });

    test("the landlord cannot replace or remove a photo someone else added to their request", async () => {
      const client = await clientFor("landlord");
      const row = expectOk(
        await client
          .from("MaintenanceRequests")
          .insert(fresh({ title: "Landlord photos — worker's photo", unit_id: world.units.a.id }))
          .select("id")
          .single(),
      ) as Row;
      await assign(row.id);
      await signInApp("worker");
      const workPhoto = await data.uploadMaintenancePhoto(row.id, pngFile("work.png"));

      const landlord = await clientFor("landlord");
      const overwritten = await landlord.storage
        .from("maintenance-photos")
        .upload(workPhoto.storage_path, pngFile("swap.png"), { contentType: "image/png", upsert: true });
      expect(overwritten.error, "landlord overwrite of the worker's file").not.toBeNull();
      await landlord.storage.from("maintenance-photos").remove([workPhoto.storage_path]);
      expectDenied(await landlord.from("MaintenanceRequestPhotos").delete().eq("id", workPhoto.id).select());
      expect(
        await sql(`select 1 from storage.objects where bucket_id = 'maintenance-photos' and name = $1`, [
          workPhoto.storage_path,
        ]),
      ).toHaveLength(1);
      expect(await sql(`select 1 from public."MaintenanceRequestPhotos" where id = $1`, [workPhoto.id])).toHaveLength(1);
    });

    test("the unit's tenant sees it in their list with the landlord's name, view only (D3)", async () => {
      const client = await clientFor("landlord");
      const row = expectOk(
        await client
          .from("MaintenanceRequests")
          .insert(fresh({ title: "Landlord-filed — tenant view", unit_id: world.units.a.id }))
          .select("id")
          .single(),
      ) as Row;
      await signInApp("landlord");
      await data.uploadMaintenancePhoto(row.id, pngFile("landlord-view.png"));

      await signInApp("tenant");
      const mine = await data.listWorkOrders();
      expect(mine.find((w) => w.id === row.id)).toMatchObject({ title: "Landlord-filed — tenant view", tenant_id: null });
      expect(await data.listMaintenancePhotos(row.id)).toHaveLength(1);
      expect((await data.listMaintenanceStatusHistory(row.id)).map((e) => e.to_status)).toContain("Open");
      expect((await listRequestReporterNames([row.id])).get(row.id)).toBe("Owner Holdings LLC");
      await expect(data.addMaintenanceComment(row.id, "Thanks!", "tenant_visible")).rejects.toThrow();
      await expect(data.uploadMaintenancePhoto(row.id, pngFile("tenant-adds.png"))).rejects.toThrow();

      await signInApp("tenant2");
      expect((await data.listWorkOrders()).map((w) => w.id)).not.toContain(row.id);
    });
  });

  describe("photos", () => {
    test("a tenant attaches a photo to their request and can view it", async () => {
      const id = await seedRequest();
      await signInApp("tenant");
      const photo = await data.uploadMaintenancePhoto(id, pngFile("drip.png"));
      expect(photo.storage_path).toMatch(new RegExp(`^${id}/[^/]+\\.png$`));
      expect(photo.url).toBeTruthy();

      const listed = await data.listMaintenancePhotos(id);
      expect(listed).toHaveLength(1);
      const download = await fetch(listed[0].url!);
      expect(download.status).toBe(200);
      expect(download.headers.get("content-type")).toBe("image/png");
    });

    test("staff assigned to the request see the tenant's photo", async () => {
      const id = await seedRequest();
      await signInApp("tenant");
      await data.uploadMaintenancePhoto(id, pngFile());
      await assign(id);
      await signInApp("worker");
      expect(await data.listMaintenancePhotos(id)).toHaveLength(1);
    });

    test("files that are not images are refused", async () => {
      const id = await seedRequest();
      await signInApp("tenant");
      await expect(data.uploadMaintenancePhoto(id, pdfFile("not-a-photo.pdf"))).rejects.toThrow(/mime type/i);
    });

    test("a sixth photo is refused by the database cap", async () => {
      const id = await seedRequest({ title: "Photo cap — six" });
      await signInApp("tenant");
      for (let i = 0; i < 5; i++) {
        await data.uploadMaintenancePhoto(id, pngFile(`cap-${i}.png`));
      }
      expect(
        await sql(`select 1 from public."MaintenanceRequestPhotos" where maintenance_request_id = $1`, [id]),
      ).toHaveLength(5);

      await expect(data.uploadMaintenancePhoto(id, pngFile("cap-sixth.png"))).rejects.toThrow(
        /at most 5 photos/i,
      );
      expect(
        await sql(`select 1 from public."MaintenanceRequestPhotos" where maintenance_request_id = $1`, [id]),
      ).toHaveLength(5);
      // Insert-first FE: cap fails on the photo row insert before storage upload.
    });

    test("staff cannot upload/update/remove storage without a matching photo path", async () => {
      const id = await seedRequest();
      await assign(id);
      await signInApp("admin");
      const client = await clientFor("admin");
      const unbound = `${id}/orphan-unbound-${Date.now()}.png`;

      const up = await client.storage.from("maintenance-photos").upload(unbound, pngFile("orphan.png"), {
        contentType: "image/png",
      });
      expect(up.error, "INSERT without a photo row must be denied").not.toBeNull();
      expect(
        await sql(`select 1 from storage.objects where bucket_id = 'maintenance-photos' and name = $1`, [unbound]),
      ).toHaveLength(0);

      const orphan = `${id}/orphan-after-row-${Date.now()}.png`;
      await sql(
        `insert into public."MaintenanceRequestPhotos"
           (maintenance_request_id, storage_path, uploaded_by_user_id, uploaded_by_role)
         values ($1, $2, $3, 'admin')`,
        [id, orphan, world.users.admin.id],
      );
      const seeded = await client.storage.from("maintenance-photos").upload(orphan, pngFile("orphan.png"), {
        contentType: "image/png",
      });
      expect(seeded.error).toBeNull();
      await sql(`delete from public."MaintenanceRequestPhotos" where storage_path = $1`, [orphan]);

      const overwritten = await client.storage
        .from("maintenance-photos")
        .upload(orphan, pngFile("overwrite.png"), { contentType: "image/png", upsert: true });
      expect(overwritten.error, "UPDATE/upsert on unbound path must be denied").not.toBeNull();

      const removed = await client.storage.from("maintenance-photos").remove([orphan]);
      const stillThere = await sql(
        `select 1 from storage.objects where bucket_id = 'maintenance-photos' and name = $1`,
        [orphan],
      );
      expect(stillThere, "DELETE on unbound/orphan path must be denied by path-bind").toHaveLength(1);
      expect(removed.error != null || (removed.data?.length ?? 0) === 0).toBe(true);

      await sql(`delete from storage.objects where bucket_id = 'maintenance-photos' and name = $1`, [orphan]);
    });

    test("a tenant cannot add photos to another tenant's request", async () => {
      const id = await seedRequest({ tenant: "tenant2" });
      await signInApp("tenant");
      await expect(data.uploadMaintenancePhoto(id, pngFile())).rejects.toThrow();
      expect(await sql(`select 1 from public."MaintenanceRequestPhotos" where maintenance_request_id = $1`, [id])).toHaveLength(0);
    });

    test("another tenant cannot see or download the photo", async () => {
      const id = await seedRequest();
      await signInApp("tenant");
      const photo = await data.uploadMaintenancePhoto(id, pngFile());
      const other = await clientFor("tenant2");
      expect((await other.from("MaintenanceRequestPhotos").select("id").eq("maintenance_request_id", id)).data).toEqual([]);
      const signed = await other.storage.from("maintenance-photos").createSignedUrl(photo.storage_path, 60);
      expect(signed.error).not.toBeNull();
    });

    describe("photo isolation", () => {
      test("an unassigned worker cannot see or download another worker's request photos", async () => {
        const id = await seedRequest({ title: "Photo isolation — assigned to Sam" });
        await signInApp("tenant");
        const photo = await data.uploadMaintenancePhoto(id, pngFile("leak.png"));
        await assign(id, world.staff.worker.id);

        const outsider = await clientFor("worker2");
        expect(
          (await outsider.from("MaintenanceRequestPhotos").select("id").eq("maintenance_request_id", id)).data,
        ).toEqual([]);
        const signed = await outsider.storage.from("maintenance-photos").createSignedUrl(photo.storage_path, 60);
        expect(signed.error).not.toBeNull();
      });

      test("a landlord can view photos on a tenant's request but cannot add, replace or delete them", async () => {
        const id = await seedRequest({ title: "Photo isolation — landlord" });
        await signInApp("tenant");
        const photo = await data.uploadMaintenancePhoto(id, pngFile("owner.png"));

        const landlord = await clientFor("landlord");
        const { data: rows } = await landlord
          .from("MaintenanceRequestPhotos")
          .select("id")
          .eq("maintenance_request_id", id);
        expect(rows?.map((r) => r.id)).toEqual([photo.id]);
        const signed = await landlord.storage.from("maintenance-photos").createSignedUrl(photo.storage_path, 60);
        expect(signed.error).toBeNull();
        expect(signed.data?.signedUrl).toBeTruthy();

        // Tenant-submitted request: the landlord's create-time photo grant does not apply.
        await signInApp("landlord");
        await expect(data.uploadMaintenancePhoto(id, pngFile("landlord.png"))).rejects.toThrow();
        expect(
          await sql(`select 1 from public."MaintenanceRequestPhotos" where maintenance_request_id = $1`, [id]),
        ).toHaveLength(1);

        const replaced = await landlord.storage
          .from("maintenance-photos")
          .upload(photo.storage_path, pngFile("swap.png"), { contentType: "image/png", upsert: true });
        expect(replaced.error, "landlord must not overwrite a tenant photo").not.toBeNull();

        await landlord.storage.from("maintenance-photos").remove([photo.storage_path]);
        expect(
          await sql(`select 1 from storage.objects where bucket_id = 'maintenance-photos' and name = $1`, [
            photo.storage_path,
          ]),
          "landlord must not delete a tenant photo",
        ).toHaveLength(1);
      });

      test("a landlord can attach photos to their own Open request and remove only their own file", async () => {
        await signInApp("landlord");
        const wo = await data.submitLandlordMaintenanceRequest({
          title: "Owner photo draft",
          description: "Cracked tile in the hall",
          category: "General repair",
          property_id: world.property.id,
          unit_id: null,
          permission_to_enter: true,
        });
        const own = await data.uploadMaintenancePhoto(wo.id, pngFile("landlord.png"));
        expect(own.maintenance_request_id).toBe(wo.id);

        // Someone else's file on the same request (the office adds one).
        const adminClient = await clientFor("admin");
        const otherPath = `${wo.id}/${crypto.randomUUID()}.png`;
        await sql(
          `insert into public."MaintenanceRequestPhotos"
             (maintenance_request_id, storage_path, uploaded_by_user_id, uploaded_by_role)
           values ($1, $2, $3, 'admin')`,
          [wo.id, otherPath, world.users.admin.id],
        );
        const put = await adminClient.storage
          .from("maintenance-photos")
          .upload(otherPath, pngFile("office.png"), { contentType: "image/png" });
        expect(put.error, put.error?.message).toBeNull();

        const landlord = await clientFor("landlord");
        const replaced = await landlord.storage
          .from("maintenance-photos")
          .upload(otherPath, pngFile("swap.png"), { contentType: "image/png", upsert: true });
        expect(replaced.error, "landlord must not overwrite another user's photo").not.toBeNull();
        await landlord.storage.from("maintenance-photos").remove([otherPath]);
        expect(
          await sql(`select 1 from storage.objects where bucket_id = 'maintenance-photos' and name = $1`, [otherPath]),
          "landlord must not delete another user's photo",
        ).toHaveLength(1);

        await landlord.storage.from("maintenance-photos").remove([own.storage_path]);
        expect(
          await sql(`select 1 from storage.objects where bucket_id = 'maintenance-photos' and name = $1`, [
            own.storage_path,
          ]),
          "landlord may remove their own draft photo",
        ).toHaveLength(0);
      });

      test("a landlord cannot add photos once their request is scheduled (not Open, assigned)", async () => {
        await signInApp("landlord");
        const wo = await data.submitLandlordMaintenanceRequest({
          title: "Owner request now scheduled",
          description: "Gutter loose",
          category: "General repair",
          property_id: world.property.id,
          unit_id: world.units.a.id,
          permission_to_enter: false,
        });
        await assign(wo.id);
        await expect(data.uploadMaintenancePhoto(wo.id, pngFile())).rejects.toThrow();
        expect(
          await sql(`select 1 from public."MaintenanceRequestPhotos" where maintenance_request_id = $1`, [wo.id]),
        ).toHaveLength(0);
      });

      test("a landlord cannot add photos on another landlord's property", async () => {
        const [row] = await sql<{ id: number }>(
          `insert into public."MaintenanceRequests" (title, description, category, unit_id, property_id)
           values ('Elsewhere', 'Not yours', 'General repair', $1, $2) returning id`,
          [world.units.other.id, world.otherProperty.id],
        );
        await signInApp("landlord");
        await expect(data.uploadMaintenancePhoto(Number(row.id), pngFile())).rejects.toThrow();
        expect(
          await sql(`select 1 from public."MaintenanceRequestPhotos" where maintenance_request_id = $1`, [row.id]),
        ).toHaveLength(0);
      });

      test("an unassigned worker cannot upload a photo onto someone else's request", async () => {
        const id = await seedRequest({ title: "Photo isolation — upload deny" });
        await assign(id, world.staff.worker.id);
        await signInApp("worker2");
        await expect(data.uploadMaintenancePhoto(id, pngFile())).rejects.toThrow();
        expect(
          await sql(`select 1 from public."MaintenanceRequestPhotos" where maintenance_request_id = $1`, [id]),
        ).toHaveLength(0);
      });

      test("photo rows cannot be rewritten, even by the uploader or an admin", async () => {
        const id = await seedRequest({ title: "Photo isolation — no update" });
        await signInApp("tenant");
        const photo = await data.uploadMaintenancePhoto(id, pngFile("immutable.png"));

        for (const persona of ["tenant", "admin"] as const) {
          const client = await clientFor(persona);
          expectDenied(
            await client
              .from("MaintenanceRequestPhotos")
              .update({ caption: "tampered", storage_path: `${id}/forged.png` })
              .eq("id", photo.id)
              .select(),
            persona,
          );
        }
        const [row] = await sql<{ caption: string | null; storage_path: string }>(
          `select caption, storage_path from public."MaintenanceRequestPhotos" where id = $1`,
          [photo.id],
        );
        expect(row.caption).toBeNull();
        expect(row.storage_path).toBe(photo.storage_path);
      });
    });
  });

  describe("staff work the request through its statuses", () => {
    test("an admin creates a work order on a tenant's behalf", async () => {
      await signInApp("admin");
      const wo = await data.createWorkOrder({
        title: "Replace hallway light",
        category: "Electrical",
        property_id: world.property.id,
        unit_id: world.units.a.id,
        tenant_id: world.tenants.tenant.id,
        priority: "high",
      });
      expect(wo).toMatchObject({ status: "open", priority: "high", unit_name: "1A", property_name: "Maple Court" });
    });

    test("an admin must record a worker price before assigning or reassigning a request", async () => {
      const id = await seedRequest();
      await signInApp("admin");
      await data.updateWorkOrder(id, { landlord_price: 190 });

      const assign = (staffId: number) => data.updateWorkOrder(
        id,
        { status: "scheduled", assigned_staff_id: staffId, scheduled_at: tomorrow() },
        { previousStatus: "open" },
      );
      await expect(assign(world.staff.worker.id)).rejects.toThrow("Add a worker price before assigning this request.");
      expect(await data.getWorkOrder(id)).toMatchObject({ status: "open", assigned_staff_id: null, scheduled_at: null });

      await data.updateWorkOrder(id, { worker_price: 0 });
      const wo = await assign(world.staff.worker.id);
      expect(wo).toMatchObject({ status: "scheduled", assigned_staff_id: world.staff.worker.id, worker_price: 0 });
      expect(wo.scheduled_at?.slice(0, 10)).toBe(tomorrow());

      // Older assigned requests can have no worker price.
      await sql('delete from public."MaintenanceRequestWorkerPrices" where maintenance_request_id = $1', [id]);
      await expect(assign(world.staff.worker2.id)).rejects.toThrow("Add a worker price before assigning this request.");
      expect(await data.getWorkOrder(id)).toMatchObject({ assigned_staff_id: world.staff.worker.id });
    });

    test("an admin schedules a visit as a date plus an arrival window", async () => {
      const id = await seedRequest();
      await signInApp("admin");
      await data.updateWorkOrder(id, { worker_price: 140 });
      const day = tomorrow();
      const start = new Date(`${day}T08:00:00`).toISOString();
      const end = new Date(`${day}T12:00:00`).toISOString();
      const wo = await data.updateWorkOrder(
        id,
        { status: "scheduled", assigned_staff_id: world.staff.worker.id, scheduled_at: start, scheduled_end_at: end },
        { previousStatus: "open" },
      );
      expect(Date.parse(wo.scheduled_at ?? "")).toBe(Date.parse(start));
      expect(Date.parse(wo.scheduled_end_at ?? "")).toBe(Date.parse(end));

      // Moving the day without a new end drops the stale window.
      const moved = await data.updateWorkOrder(id, { scheduled_at: tomorrow() });
      expect(moved.scheduled_end_at).toBeNull();

      // A window must end after it starts.
      await expect(
        data.updateWorkOrder(id, { scheduled_at: end, scheduled_end_at: start }),
      ).rejects.toThrow(/requests_visit_window/);
    });

    test("only an admin sets the arrival window", async () => {
      const id = await seedRequest();
      await assign(id);
      await signInApp("worker");
      const later = new Date(Date.now() + 2 * 86_400_000).toISOString();
      await expect(data.updateWorkOrder(id, { scheduled_end_at: later })).rejects.toThrow(/Only admins/);
    });

    test("a request cannot be Scheduled without both a worker and a date", async () => {
      const id = await seedRequest();
      await signInApp("admin");
      await expect(data.updateWorkOrder(id, { status: "scheduled", scheduled_at: tomorrow() })).rejects.toThrow(
        /requests_scheduled_details/,
      );
    });

    test("the assigned worker starts work, puts it on hold with a reason, then closes it with resolution notes", async () => {
      const id = await seedRequest();
      await assign(id);
      await signInApp("worker");

      const started = await data.updateWorkOrder(id, { status: "in_progress" }, { previousStatus: "scheduled" });
      expect(started.status).toBe("in_progress");

      const held = await data.updateWorkOrder(
        id,
        { status: "on_hold", hold_reason: "Waiting on a part", next_follow_up_date: tomorrow() },
        { previousStatus: "in_progress" },
      );
      expect(held).toMatchObject({ status: "on_hold", hold_reason: "Waiting on a part" });

      await expect(
        data.updateWorkOrder(id, { status: "closed", resolution_notes: "Replaced the washer." }, { previousStatus: "on_hold" }),
        "a worker cannot complete a job without a photo of the work",
      ).rejects.toThrow(/photo of the finished work/);
      await data.uploadMaintenancePhoto(id, pngFile("new-washer.png"));

      const closed = await data.updateWorkOrder(
        id,
        { status: "closed", resolution_notes: "Replaced the washer." },
        { previousStatus: "on_hold" },
      );
      expect(closed).toMatchObject({ status: "closed", resolution_notes: "Replaced the washer." });
      expect(closed.completed_at).toBeTruthy();
    });

    test("On hold needs a reason and a follow-up date; Closed needs resolution notes", async () => {
      const id = await seedRequest();
      await assign(id);
      await signInApp("worker");
      await expect(data.updateWorkOrder(id, { status: "on_hold" })).rejects.toThrow(/requests_hold_details/);
      await data.uploadMaintenancePhoto(id, pngFile("work.png"));
      await expect(data.updateWorkOrder(id, { status: "closed" })).rejects.toThrow(/requests_closed_details/);
    });

    test("a closed request can be reopened by an admin", async () => {
      const id = await seedRequest();
      await assign(id);
      await sql(
        `update public."MaintenanceRequests" set status = 'Closed', closed_at = now(), resolution_notes = 'Done' where id = $1`,
        [id],
      );
      await signInApp("admin");
      const reopened = await data.updateWorkOrder(id, { status: "open" }, { previousStatus: "closed" });
      expect(reopened).toMatchObject({ status: "open", completed_at: null });
    });

    test("an admin deletes a work order", async () => {
      const id = await seedRequest({ title: "Created by mistake" });
      await signInApp("admin");
      await data.deleteWorkOrder(id);
      expect(await sql(`select 1 from public."MaintenanceRequests" where id = $1`, [id])).toHaveLength(0);
    });
  });

  describe("status history", () => {
    test("every status change is recorded with who made it", async () => {
      await signInApp("tenant");
      const wo = await data.submitTenantMaintenanceRequest({
        title: "History check",
        description: "Follow me through the trail.",
        category: "Appliance",
        permission_to_enter: false,
      });
      await signInApp("admin");
      await data.updateWorkOrder(wo.id, { worker_price: 140 });
      await data.updateWorkOrder(
        wo.id,
        { status: "scheduled", assigned_staff_id: world.staff.worker.id, scheduled_at: tomorrow() },
        { previousStatus: "open" },
      );
      await signInApp("worker");
      await data.updateWorkOrder(wo.id, { status: "in_progress" }, { previousStatus: "scheduled" });
      await data.uploadMaintenancePhoto(wo.id, pngFile("fixed.png"));
      await data.updateWorkOrder(wo.id, { status: "closed", resolution_notes: "Fixed." }, { previousStatus: "in_progress" });

      await signInApp("tenant");
      const trail = await data.listMaintenanceStatusHistory(wo.id);
      expect(trail.map((h) => [h.from_status, h.to_status, h.changed_by_role])).toEqual([
        [null, "Open", "tenant"],
        ["Open", "Scheduled", "admin"],
        ["Scheduled", "In Progress", "maintenance"],
        ["In Progress", "Closed", "maintenance"],
      ]);
      expect(trail[0].note).toBe("Created");
    });

    test("saving without changing the status adds nothing to the trail", async () => {
      const id = await seedRequest();
      await signInApp("admin");
      await data.updateWorkOrder(id, { notes: "Called the tenant." });
      expect(await data.listMaintenanceStatusHistory(id)).toHaveLength(1);
    });

    test.each(["tenant", "worker", "admin"] as const)("a %s cannot rewrite or delete history", async (persona) => {
      const id = await seedRequest();
      await assign(id);
      const client = await clientFor(persona);
      expectDenied(
        await client
          .from("MaintenanceRequestStatusHistory")
          .insert({ maintenance_request_id: id, to_status: "Closed", note: "forged" })
          .select(),
      );
      expectDenied(
        await client.from("MaintenanceRequestStatusHistory").update({ note: "tampered" }).eq("maintenance_request_id", id).select(),
      );
      expectDenied(await client.from("MaintenanceRequestStatusHistory").delete().eq("maintenance_request_id", id).select());
      const rows = await sql<{ note: string | null }>(
        `select note from public."MaintenanceRequestStatusHistory" where maintenance_request_id = $1 order by id`,
        [id],
      );
      expect(rows.map((r) => r.note)).toEqual(["Created", null]);
    });

    test("another tenant cannot read someone else's status history", async () => {
      const id = await seedRequest({ title: "History isolation" });
      await assign(id);
      await sql(
        `update public."MaintenanceRequests"
            set status = 'In Progress', started_at = now()
          where id = $1`,
        [id],
      );
      const owner = await clientFor("tenant");
      expect(
        (await owner.from("MaintenanceRequestStatusHistory").select("to_status").eq("maintenance_request_id", id)).data
          ?.length,
      ).toBeGreaterThanOrEqual(2);

      const other = await clientFor("tenant2");
      expect(
        (await other.from("MaintenanceRequestStatusHistory").select("id").eq("maintenance_request_id", id)).data,
      ).toEqual([]);
    });

    test("history stays append-only across status changes — prior rows are never rewritten", async () => {
      const id = await seedRequest({ title: "Append-only trail" });
      const before = await sql<{ id: number; from_status: string | null; to_status: string; note: string | null }>(
        `select id, from_status, to_status, note from public."MaintenanceRequestStatusHistory"
          where maintenance_request_id = $1 order by id`,
        [id],
      );
      expect(before).toEqual([
        expect.objectContaining({ from_status: null, to_status: "Open", note: "Created" }),
      ]);

      await assign(id);
      await sql(
        `update public."MaintenanceRequests"
            set status = 'In Progress', started_at = now()
          where id = $1`,
        [id],
      );
      await sql(
        `update public."MaintenanceRequests"
            set status = 'Closed', closed_at = now(), resolution_notes = 'Done'
          where id = $1`,
        [id],
      );

      const after = await sql<{ id: number; from_status: string | null; to_status: string; note: string | null }>(
        `select id, from_status, to_status, note from public."MaintenanceRequestStatusHistory"
          where maintenance_request_id = $1 order by id`,
        [id],
      );
      expect(after[0]).toEqual(before[0]);
      expect(after.map((r) => [r.from_status, r.to_status, r.note])).toEqual([
        [null, "Open", "Created"],
        ["Open", "Scheduled", null],
        ["Scheduled", "In Progress", null],
        ["In Progress", "Closed", null],
      ]);
    });
  });

  describe("comments", () => {
    test("staff post an internal note the tenant cannot see, and an update the tenant can", async () => {
      const id = await seedRequest();
      await assign(id);
      await signInApp("worker");
      await data.addMaintenanceComment(id, "Tenant's dog is loose — call ahead.", "internal");
      await data.addMaintenanceComment(id, "I'll be there Thursday morning.", "tenant_visible");
      expect(await data.listMaintenanceComments(id)).toHaveLength(2);

      await signInApp("tenant");
      const visible = await data.listMaintenanceComments(id);
      expect(visible.map((c) => c.body)).toEqual(["I'll be there Thursday morning."]);
    });

    test("a tenant replies on their own request", async () => {
      const id = await seedRequest();
      await signInApp("tenant");
      const comment = await data.addMaintenanceComment(id, "Thursday works, thanks!");
      expect(comment).toMatchObject({ visibility: "tenant_visible", author_role: "tenant" });
    });

    test("a tenant cannot post an internal note", async () => {
      const id = await seedRequest();
      await signInApp("tenant");
      await expect(data.addMaintenanceComment(id, "sneaky", "internal")).rejects.toThrow();
    });

    test("a landlord replies on an owned-property request", async () => {
      const id = await seedRequest();
      await signInApp("landlord");
      const comment = await data.addMaintenanceComment(id, "Thanks — please keep me posted.");
      expect(comment).toMatchObject({
        visibility: "tenant_visible",
        author_role: "landlord",
        author_user_id: world.users.landlord.id,
      });
      expect((await data.listMaintenanceComments(id)).map((c) => c.body)).toEqual([
        "Thanks — please keep me posted.",
      ]);

      await signInApp("tenant");
      expect((await data.listMaintenanceComments(id)).map((c) => c.body)).toEqual([
        "Thanks — please keep me posted.",
      ]);
    });

    test("a landlord cannot comment on a request for a unit they do not own", async () => {
      const [row] = await sql<{ id: number }>(
        `insert into public."MaintenanceRequests" (title, description, category, unit_id, property_id)
         values ('Birch House request', 'Seeded for a test', 'General repair', $1, $2) returning id`,
        [world.units.other.id, world.otherProperty.id],
      );
      const id = Number(row.id);
      await signInApp("landlord");
      await expect(data.addMaintenanceComment(id, "Not my property")).rejects.toThrow();
      expect(await data.listMaintenanceComments(id)).toEqual([]);
      const [{ count }] = await sql<{ count: string }>(
        `select count(*) from public."MaintenanceRequestComments" where maintenance_request_id = $1`,
        [id],
      );
      expect(Number(count)).toBe(0);
    });

    test("a landlord cannot post an internal note", async () => {
      const id = await seedRequest();
      await signInApp("landlord");
      await expect(data.addMaintenanceComment(id, "sneaky", "internal")).rejects.toThrow();
    });

    test("a comment cannot be posted under someone else's name", async () => {
      const id = await seedRequest();
      const client = await clientFor("tenant");
      expectDenied(
        await client
          .from("MaintenanceRequestComments")
          .insert({
            maintenance_request_id: id,
            body: "I am the admin, honest",
            visibility: "tenant_visible",
            author_user_id: world.users.admin.id,
            author_role: "admin",
          })
          .select(),
      );
    });
  });
});
