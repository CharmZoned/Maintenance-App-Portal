/**
 * R5 — Property documents
 * An admin uploads documents to a property (or one unit) and decides who else
 * may see each one: office only, the landlord, or the tenant. Maintenance
 * workers are outside contractors: they neither see nor manage documents.
 */
import { beforeAll, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import {
  clientFor,
  expectDenied,
  pdfFile,
  resetWorld,
  signInApp,
  sql,
  type World,
} from "../support/harness";

let world: World;

beforeAll(async () => {
  world = await resetWorld();
});

async function uploadAsAdmin(
  title: string,
  opts: { visibility?: "staff" | "landlord" | "tenant"; unit_id?: number | null; property_id?: number } = {},
) {
  await signInApp("admin");
  return data.uploadPropertyDocument({
    property_id: opts.property_id ?? world.property.id,
    unit_id: opts.unit_id ?? null,
    title,
    file: pdfFile(`${title}.pdf`),
    visibility: opts.visibility ?? "staff",
  });
}

async function titlesVisibleTo(persona: "tenant" | "tenant2" | "landlord" | "worker" | "admin"): Promise<string[]> {
  await signInApp(persona);
  return (await data.listPropertyDocuments()).map((d) => d.title).sort();
}

describe("[R5] Property documents", () => {
  describe("uploading and managing", () => {
    test("authenticated has table DML grants required by storage policy EXISTS", async () => {
      // Clean staging rebuilds previously missed these GRANTs; without them,
      // property-documents policies poison all storage.objects access.
      const rows = await sql<{ privilege_type: string }>(
        `select privilege_type
           from information_schema.role_table_grants
          where table_schema = 'public'
            and table_name = 'PropertyDocuments'
            and grantee = 'authenticated'
            and privilege_type in ('SELECT', 'INSERT', 'UPDATE', 'DELETE')
          order by privilege_type`,
      );
      expect(rows.map((r) => r.privilege_type)).toEqual([
        "DELETE",
        "INSERT",
        "SELECT",
        "UPDATE",
      ]);
    });

    test("an admin uploads a document to a property and can download it", async () => {
      const doc = await uploadAsAdmin("House rules");
      expect(doc).toMatchObject({
        property_id: world.property.id,
        title: "House rules",
        file_name: "House rules.pdf",
        content_type: "application/pdf",
        visibility: "staff",
        uploaded_by_role: "admin",
      });
      const url = await data.getPropertyDocumentDownloadUrl(doc);
      // Storage saves the file under its real name, not the storage path.
      expect(new URL(url).searchParams.get("download")).toBe("House rules.pdf");
      const res = await fetch(url);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("%PDF");
    });

    test("documents are listed per property", async () => {
      await uploadAsAdmin("Birch inspection", { property_id: world.otherProperty.id });
      const maple = await data.listPropertyDocuments({ property_id: world.property.id });
      const birch = await data.listPropertyDocuments({ property_id: world.otherProperty.id });
      expect(maple.map((d) => d.title)).toContain("House rules");
      expect(birch.map((d) => d.title)).toEqual(["Birch inspection"]);
    });

    test("a document can be attached to one unit of the property", async () => {
      const doc = await uploadAsAdmin("Unit 1A appliance manual", { unit_id: world.units.a.id });
      expect(doc.unit_id).toBe(world.units.a.id);
      const listed = (await data.listPropertyDocuments({ property_id: world.property.id })).find((d) => d.id === doc.id);
      expect(listed?.unit_name).toBe("1A");
    });

    test("HTML and other non-allowlisted MIME types are refused", async () => {
      await signInApp("admin");
      const html = new File([Buffer.from("<html><body>x</body></html>")], "page.html", {
        type: "text/html",
      });
      await expect(
        data.uploadPropertyDocument({
          property_id: world.property.id,
          title: "Malicious HTML",
          file: html,
          visibility: "staff",
        }),
      ).rejects.toThrow(/file type not allowed|mime type/i);
      expect(await sql(`select 1 from public."PropertyDocuments" where title = 'Malicious HTML'`)).toHaveLength(0);

      // Bucket allowlist also rejects when the FE check is bypassed (direct storage upload).
      const client = await clientFor("admin");
      const path = `${world.property.id}/bypass-html.html`;
      await sql(
        `insert into public."PropertyDocuments"
           (property_id, title, file_name, content_type, byte_size, storage_path, visibility, uploaded_by_user_id)
         values ($1, 'Bypass HTML', 'bypass.html', 'text/html', 20, $2, 'staff', $3)`,
        [world.property.id, path, world.users.admin.id],
      );
      const up = await client.storage.from("property-documents").upload(path, html, {
        contentType: "text/html",
      });
      expect(up.error?.message ?? "").toMatch(/mime type/i);
      await sql(`delete from public."PropertyDocuments" where storage_path = $1`, [path]);
    });

    test("a unit from a different property is refused", async () => {
      await signInApp("admin");
      await expect(
        data.uploadPropertyDocument({
          property_id: world.property.id,
          unit_id: world.units.other.id,
          title: "Mismatched",
          file: pdfFile(),
          visibility: "staff",
        }),
      ).rejects.toThrow(/unit_id must belong to property_id/);
    });

    test("a worker cannot upload a document, even an office-only one", async () => {
      await signInApp("worker");
      await expect(
        data.uploadPropertyDocument({
          property_id: world.property.id,
          title: "Boiler service log",
          file: pdfFile("boiler.pdf"),
          visibility: "staff",
        }),
      ).rejects.toThrow();
      expect(await sql(`select 1 from public."PropertyDocuments" where title = 'Boiler service log'`)).toHaveLength(0);
    });

    test("staff cannot upload/update/remove storage without a matching PropertyDocuments path", async () => {
      await signInApp("admin");
      const client = await clientFor("admin");
      const unbound = `${world.property.id}/orphan-unbound-${Date.now()}.pdf`;

      const up = await client.storage.from("property-documents").upload(unbound, pdfFile("orphan.pdf"), {
        contentType: "application/pdf",
      });
      expect(up.error, "INSERT without a metadata row must be denied").not.toBeNull();
      expect(
        await sql(`select 1 from storage.objects where bucket_id = 'property-documents' and name = $1`, [unbound]),
      ).toHaveLength(0);

      // Seed an object via SQL (bypass path-bind), then delete the metadata row → orphan path.
      const orphan = `${world.property.id}/orphan-after-row-${Date.now()}.pdf`;
      await sql(
        `insert into public."PropertyDocuments"
           (property_id, title, file_name, content_type, byte_size, storage_path, visibility, uploaded_by_user_id)
         values ($1, 'Orphan seed', 'orphan.pdf', 'application/pdf', 12, $2, 'staff', $3)`,
        [world.property.id, orphan, world.users.admin.id],
      );
      const seeded = await client.storage.from("property-documents").upload(orphan, pdfFile("orphan.pdf"), {
        contentType: "application/pdf",
      });
      expect(seeded.error).toBeNull();
      await sql(`delete from public."PropertyDocuments" where storage_path = $1`, [orphan]);

      const overwritten = await client.storage
        .from("property-documents")
        .upload(orphan, pdfFile("overwrite.pdf"), { contentType: "application/pdf", upsert: true });
      expect(overwritten.error, "UPDATE/upsert on unbound path must be denied").not.toBeNull();

      const removed = await client.storage.from("property-documents").remove([orphan]);
      // remove may report success with empty list or error; object must remain until SQL cleanup.
      const stillThere = await sql(
        `select 1 from storage.objects where bucket_id = 'property-documents' and name = $1`,
        [orphan],
      );
      expect(stillThere, "DELETE on unbound/orphan path must be denied by path-bind").toHaveLength(1);
      expect(removed.error != null || (removed.data?.length ?? 0) === 0).toBe(true);

      await sql(`delete from storage.objects where bucket_id = 'property-documents' and name = $1`, [orphan]);
    });

    test("deleting a document removes the file as well as the listing", async () => {
      const doc = await uploadAsAdmin("Temporary notice");
      const stored = () => sql(`select 1 from storage.objects where bucket_id = 'property-documents' and name = $1`, [doc.storage_path]);
      expect(await stored(), "file is in storage after upload").toHaveLength(1);

      await data.deletePropertyDocument(doc.id);

      expect((await data.listPropertyDocuments()).some((d) => d.id === doc.id)).toBe(false);
      expect(await stored(), "file must be removed from storage, not left behind").toHaveLength(0);
    });

    test("retry after storage already removed still clears the metadata row", async () => {
      const doc = await uploadAsAdmin("Retry delete notice");
      const stored = () =>
        sql(`select 1 from storage.objects where bucket_id = 'property-documents' and name = $1`, [
          doc.storage_path,
        ]);
      const meta = () => sql(`select 1 from public."PropertyDocuments" where id = $1`, [doc.id]);

      // Simulate a prior attempt that removed storage then failed before DB delete.
      await sql(`delete from storage.objects where bucket_id = 'property-documents' and name = $1`, [
        doc.storage_path,
      ]);
      expect(await stored()).toHaveLength(0);
      expect(await meta(), "metadata row must still be present for retry").toHaveLength(1);

      await signInApp("admin");
      await data.deletePropertyDocument(doc.id);

      expect(await meta(), "retry must clear the stale metadata row").toHaveLength(0);
      expect((await data.listPropertyDocuments()).some((d) => d.id === doc.id)).toBe(false);
    });
  });

  describe("only an admin decides who can see a document", () => {
    test("a worker cannot upload a document as tenant-visible", async () => {
      await signInApp("worker");
      await expect(
        data.uploadPropertyDocument({
          property_id: world.property.id,
          title: "Worker tries tenant visibility",
          file: pdfFile(),
          visibility: "tenant",
        }),
      ).rejects.toThrow(/only admins can set document visibility/i);
      expect(await sql(`select 1 from public."PropertyDocuments" where title = 'Worker tries tenant visibility'`)).toHaveLength(0);
    });

    test("a worker cannot change, relabel or delete a document", async () => {
      const doc = await uploadAsAdmin("Staff eyes only");
      await signInApp("worker");
      await expect(data.updatePropertyDocumentVisibility(doc.id, "tenant")).rejects.toThrow();
      const worker = await clientFor("worker");
      expectDenied(await worker.from("PropertyDocuments").update({ title: "Renamed" }).eq("id", doc.id).select());
      expectDenied(await worker.from("PropertyDocuments").delete().eq("id", doc.id).select());
      expect(
        await sql(`select visibility, title from public."PropertyDocuments" where id = $1`, [doc.id]),
      ).toEqual([{ visibility: "staff", title: "Staff eyes only" }]);
    });

    test("an admin changes a document from staff-only to tenant-visible", async () => {
      const doc = await uploadAsAdmin("Recycling schedule");
      expect(await titlesVisibleTo("tenant")).not.toContain("Recycling schedule");
      await signInApp("admin");
      const updated = await data.updatePropertyDocumentVisibility(doc.id, "tenant");
      expect(updated.visibility).toBe("tenant");
      expect(await titlesVisibleTo("tenant")).toContain("Recycling schedule");
    });
  });

  describe("who sees what", () => {
    beforeAll(async () => {
      await uploadAsAdmin("VIS staff-only", { visibility: "staff" });
      await uploadAsAdmin("VIS landlord", { visibility: "landlord" });
      await uploadAsAdmin("VIS tenant building-wide", { visibility: "tenant" });
      await uploadAsAdmin("VIS tenant unit 1A", { visibility: "tenant", unit_id: world.units.a.id });
      await uploadAsAdmin("VIS tenant other property", { visibility: "tenant", property_id: world.otherProperty.id });
    });

    const vis = (titles: string[]) => titles.filter((t) => t.startsWith("VIS "));

    test("an admin sees every document", async () => {
      expect(vis(await titlesVisibleTo("admin"))).toHaveLength(5);
    });

    test("a worker sees no documents and cannot download one, even with a job at the property", async () => {
      await sql(
        `insert into public."MaintenanceRequests"
           (title, description, category, unit_id, property_id, submitted_by_tenant_id, assigned_staff_id, scheduled_for, status)
         values ('Job at Maple Court', 'Gives the worker a reason to be here', 'General repair', $1, $2, $3, $4, now(), 'Scheduled')`,
        [world.units.a.id, world.property.id, world.tenants.tenant.id, world.staff.worker.id],
      );
      expect(await titlesVisibleTo("worker")).toEqual([]);
      const worker = await clientFor("worker");
      for (const title of ["VIS staff-only", "VIS landlord", "VIS tenant unit 1A"]) {
        const [{ storage_path }] = await sql<{ storage_path: string }>(
          `select storage_path from public."PropertyDocuments" where title = $1`,
          [title],
        );
        const signed = await worker.storage.from("property-documents").createSignedUrl(storage_path, 60);
        expect(signed.error, `${title} must not open for a worker`).not.toBeNull();
      }
    });

    test("a tenant sees tenant-visible documents for their own property and unit only", async () => {
      expect(vis(await titlesVisibleTo("tenant"))).toEqual(["VIS tenant building-wide", "VIS tenant unit 1A"]);
    });

    test("a tenant in another unit does not see a document scoped to unit 1A", async () => {
      expect(vis(await titlesVisibleTo("tenant2"))).toEqual(["VIS tenant building-wide"]);
    });

    test("a landlord's access is limited to landlord- and tenant-visible documents on properties they own", async () => {
      const client = await clientFor("landlord");
      const { data: rows } = await client.from("PropertyDocuments").select("title").like("title", "VIS %").order("title");
      expect(rows?.map((r) => r.title)).toEqual(["VIS landlord", "VIS tenant building-wide", "VIS tenant unit 1A"]);
    });

    test("a tenant cannot download a staff-only file even with its storage path", async () => {
      const [doc] = await sql<{ storage_path: string }>(
        `select storage_path from public."PropertyDocuments" where title = 'VIS staff-only'`,
      );
      const client = await clientFor("tenant");
      const signed = await client.storage.from("property-documents").createSignedUrl(doc.storage_path, 60);
      expect(signed.error).not.toBeNull();
    });

    describe("visibility isolation", () => {
      test("a tenant never sees landlord-only or staff-only documents", async () => {
        const titles = await titlesVisibleTo("tenant");
        expect(titles).not.toContain("VIS staff-only");
        expect(titles).not.toContain("VIS landlord");
        const client = await clientFor("tenant");
        const { data: rows } = await client
          .from("PropertyDocuments")
          .select("title, visibility")
          .in("title", ["VIS staff-only", "VIS landlord"]);
        expect(rows).toEqual([]);
      });

      test("a landlord cannot download a staff-only file even with its storage path", async () => {
        const [doc] = await sql<{ storage_path: string }>(
          `select storage_path from public."PropertyDocuments" where title = 'VIS staff-only'`,
        );
        const client = await clientFor("landlord");
        expect(
          (await client.from("PropertyDocuments").select("id").eq("title", "VIS staff-only")).data,
        ).toEqual([]);
        const signed = await client.storage.from("property-documents").createSignedUrl(doc.storage_path, 60);
        expect(signed.error).not.toBeNull();
      });

      test("a landlord can download landlord- and tenant-visible files on owned properties", async () => {
        const client = await clientFor("landlord");
        for (const title of ["VIS landlord", "VIS tenant building-wide"]) {
          const [doc] = await sql<{ storage_path: string }>(
            `select storage_path from public."PropertyDocuments" where title = $1`,
            [title],
          );
          const signed = await client.storage.from("property-documents").createSignedUrl(doc.storage_path, 60);
          expect(signed.error, title).toBeNull();
          const res = await fetch(signed.data!.signedUrl);
          expect(res.status, title).toBe(200);
        }
      });

      test("a landlord cannot see documents on a property they do not own", async () => {
        const client = await clientFor("landlord");
        const { data: rows } = await client
          .from("PropertyDocuments")
          .select("title")
          .eq("title", "VIS tenant other property");
        expect(rows).toEqual([]);
        const [doc] = await sql<{ storage_path: string }>(
          `select storage_path from public."PropertyDocuments" where title = 'VIS tenant other property'`,
        );
        const signed = await client.storage.from("property-documents").createSignedUrl(doc.storage_path, 60);
        expect(signed.error).not.toBeNull();
      });

      test("a tenant cannot download a landlord-only file even with its storage path", async () => {
        const [doc] = await sql<{ storage_path: string }>(
          `select storage_path from public."PropertyDocuments" where title = 'VIS landlord'`,
        );
        const client = await clientFor("tenant");
        const signed = await client.storage.from("property-documents").createSignedUrl(doc.storage_path, 60);
        expect(signed.error).not.toBeNull();
      });

      test("a pending user sees no property documents at all", async () => {
        const client = await clientFor("pending");
        const { data: rows } = await client.from("PropertyDocuments").select("id");
        expect(rows).toEqual([]);
      });
    });
  });

  describe("tenants cannot manage documents; landlords may share on own properties", () => {
    test.each(["tenant", "landlord"] as const)("a %s cannot upload a file without a metadata row", async (persona) => {
      const client = await clientFor(persona);
      const up = await client.storage
        .from("property-documents")
        .upload(`${world.property.id}/sneaky-${persona}.pdf`, pdfFile(), { contentType: "application/pdf" });
      expect(up.error).not.toBeNull();
    });

    test("a landlord can share a document with the office on an owned property", async () => {
      await signInApp("landlord");
      const doc = await data.uploadPropertyDocument({
        property_id: world.property.id,
        title: "Owner house notice",
        file: pdfFile("Owner house notice.pdf"),
        visibility: "landlord",
        category: "notice",
      });
      expect(doc).toMatchObject({
        property_id: world.property.id,
        title: "Owner house notice",
        visibility: "landlord",
        uploaded_by_role: "landlord",
      });
      const url = await data.getPropertyDocumentDownloadUrl(doc);
      const res = await fetch(url);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain("%PDF");
    });

    test("a landlord can share a tenant-visible document on a unit they own", async () => {
      await signInApp("landlord");
      const doc = await data.uploadPropertyDocument({
        property_id: world.property.id,
        unit_id: world.units.a.id,
        title: "Owner lease copy",
        file: pdfFile("Owner lease copy.pdf"),
        visibility: "tenant",
        category: "lease",
      });
      expect(doc).toMatchObject({
        unit_id: world.units.a.id,
        visibility: "tenant",
        uploaded_by_role: "landlord",
        category: "lease",
      });
      await signInApp("tenant");
      const titles = (await data.listPropertyDocuments()).map((d) => d.title);
      expect(titles).toContain("Owner lease copy");
    });

    test("a landlord unit-scoped tenant share is hidden from tenants on other units", async () => {
      await signInApp("landlord");
      await data.uploadPropertyDocument({
        property_id: world.property.id,
        unit_id: world.units.b.id,
        title: "Owner unit 2B only",
        file: pdfFile("Owner unit 2B only.pdf"),
        visibility: "tenant",
        category: "notice",
      });
      expect(await titlesVisibleTo("tenant")).not.toContain("Owner unit 2B only");
      expect(await titlesVisibleTo("tenant2")).toContain("Owner unit 2B only");
    });

    test("a landlord cannot attach a unit from another property", async () => {
      await signInApp("landlord");
      await expect(
        data.uploadPropertyDocument({
          property_id: world.property.id,
          unit_id: world.units.other.id,
          title: "Mismatched unit",
          file: pdfFile("Mismatched unit.pdf"),
          visibility: "landlord",
        }),
      ).rejects.toThrow();
    });

    test("a landlord cannot share a document on a property they do not own", async () => {
      await signInApp("landlord");
      await expect(
        data.uploadPropertyDocument({
          property_id: world.otherProperty.id,
          title: "Other property sneak",
          file: pdfFile("Other property sneak.pdf"),
          visibility: "landlord",
        }),
      ).rejects.toThrow();
    });

    test("a landlord cannot set staff-only visibility", async () => {
      await signInApp("landlord");
      await expect(
        data.uploadPropertyDocument({
          property_id: world.property.id,
          title: "Staff sneak",
          file: pdfFile("Staff sneak.pdf"),
          visibility: "staff",
        }),
      ).rejects.toThrow(/tenant or the office|landlord or tenant/i);
    });

    test.each(["tenant", "landlord"] as const)("a %s cannot delete or relabel an office document", async (persona) => {
      const [doc] = await sql<{ id: number }>(
        `select id from public."PropertyDocuments" where title = 'VIS tenant building-wide'`,
      );
      const client = await clientFor(persona);
      expectDenied(await client.from("PropertyDocuments").delete().eq("id", doc.id).select());
      expectDenied(await client.from("PropertyDocuments").update({ title: "Defaced" }).eq("id", doc.id).select());
      expect(await sql(`select 1 from public."PropertyDocuments" where id = $1 and title = 'VIS tenant building-wide'`, [doc.id])).toHaveLength(1);
    });

    test("a landlord can delete their own shared document", async () => {
      await signInApp("landlord");
      const doc = await data.uploadPropertyDocument({
        property_id: world.property.id,
        title: "Owner removable",
        file: pdfFile("Owner removable.pdf"),
        visibility: "landlord",
      });
      await data.deletePropertyDocument(doc.id);
      expect(await sql(`select 1 from public."PropertyDocuments" where id = $1`, [doc.id])).toHaveLength(0);
    });

    test("a landlord cannot clear office metadata via delete retry when storage is already gone", async () => {
      const doc = await uploadAsAdmin("Landlord retry delete", { visibility: "landlord" });
      await sql(`delete from storage.objects where bucket_id = 'property-documents' and name = $1`, [
        doc.storage_path,
      ]);
      await signInApp("landlord");
      await expect(data.deletePropertyDocument(doc.id)).rejects.toThrow(
        /metadata could not be deleted|Failed to remove document from storage|not available|permission|Failed to remove/i,
      );
      expect(
        await sql(`select 1 from public."PropertyDocuments" where id = $1`, [doc.id]),
        "landlord must not clear an office row just because storage was already gone",
      ).toHaveLength(1);
    });
  });

  describe("LP-B2: landlord share stays inside the landlord's own rows and properties", () => {
    const stored = (name: string) =>
      sql(`select 1 from storage.objects where bucket_id = 'property-documents' and name = $1`, [name]);

    /** A tenant self-upload (LD-30) on Unit 1A: row via the tenant RPC, then the file. */
    async function tenantUpload(title: string, upload = true) {
      const tenant = await clientFor("tenant");
      const path = `${world.property.id}/${world.units.a.id}/${title.replace(/\W+/g, "-")}.pdf`;
      const { data: row, error } = await tenant.rpc("submit_tenant_property_document", {
        p_title: title,
        p_file_name: `${title}.pdf`,
        p_storage_path: path,
      });
      expect(error).toBeNull();
      if (upload) {
        const up = await tenant.storage.from("property-documents").upload(path, pdfFile(), {
          contentType: "application/pdf",
        });
        expect(up.error).toBeNull();
      }
      return row as { id: number; storage_path: string };
    }

    test("a landlord cannot delete a tenant-uploaded document (row or file)", async () => {
      const doc = await tenantUpload("Tenant renter insurance");
      const landlord = await clientFor("landlord");

      const rm = await landlord.storage.from("property-documents").remove([doc.storage_path]);
      expect(rm.data ?? []).toHaveLength(0);
      const del = await landlord.from("PropertyDocuments").delete().eq("id", doc.id).select("id");
      expect(del.data ?? []).toHaveLength(0);

      await signInApp("landlord");
      await expect(data.deletePropertyDocument(doc.id)).rejects.toThrow();
      expect(await sql(`select 1 from public."PropertyDocuments" where id = $1`, [doc.id])).toHaveLength(1);
      expect(await stored(doc.storage_path)).toHaveLength(1);
    });

    test("a landlord cannot upload into the storage path of a tenant's metadata row", async () => {
      const doc = await tenantUpload("Tenant pending upload", false);
      const landlord = await clientFor("landlord");
      const up = await landlord.storage.from("property-documents").upload(doc.storage_path, pdfFile(), {
        contentType: "application/pdf",
      });
      expect(up.error).not.toBeNull();
      expect(await stored(doc.storage_path)).toHaveLength(0);
    });

    test("a landlord cannot delete or overwrite another landlord's shared document", async () => {
      // Shared by the other landlord on their own property (superuser fixture + file).
      const path = `${world.otherProperty.id}/other-owner-share.pdf`;
      const [row] = await sql<{ id: number }>(
        `insert into public."PropertyDocuments"
           (property_id, title, file_name, content_type, byte_size, storage_path, visibility, uploaded_by_user_id, uploaded_by_role)
         values ($1, 'Other owner share', 'other.pdf', 'application/pdf', 4, $2, 'landlord', $3, 'landlord')
         returning id`,
        [world.otherProperty.id, path, world.users.admin.id],
      );
      const admin = await clientFor("admin");
      expect(
        (await admin.storage.from("property-documents").upload(path, pdfFile(), { contentType: "application/pdf" })).error,
      ).toBeNull();

      const landlord = await clientFor("landlord");
      const rm = await landlord.storage.from("property-documents").remove([path]);
      expect(rm.data ?? []).toHaveLength(0);
      const up = await landlord.storage
        .from("property-documents")
        .upload(path, pdfFile(), { contentType: "application/pdf", upsert: true });
      expect(up.error).not.toBeNull();
      const del = await landlord.from("PropertyDocuments").delete().eq("id", row.id).select("id");
      expect(del.data ?? []).toHaveLength(0);
      expect(await stored(path)).toHaveLength(1);
    });

    test("a landlord cannot keep deleting their own upload after the property changes hands", async () => {
      await signInApp("landlord");
      const doc = await data.uploadPropertyDocument({
        property_id: world.property.id,
        title: "Owner before sale",
        file: pdfFile("Owner before sale.pdf"),
        visibility: "landlord",
      });
      await sql(`update public."Properties" set landlord_id = $1 where id = $2`, [
        world.otherLandlord.id,
        world.property.id,
      ]);
      try {
        const landlord = await clientFor("landlord");
        const del = await landlord.from("PropertyDocuments").delete().eq("id", doc.id).select("id");
        expect(del.data ?? []).toHaveLength(0);
        const rm = await landlord.storage.from("property-documents").remove([doc.storage_path]);
        expect(rm.data ?? []).toHaveLength(0);
        expect(await stored(doc.storage_path)).toHaveLength(1);
      } finally {
        await sql(`update public."Properties" set landlord_id = $1 where id = $2`, [
          world.landlord.id,
          world.property.id,
        ]);
      }
    });

    test("the landlord RPC refuses storage paths outside the chosen property/unit", async () => {
      const landlord = await clientFor("landlord");
      const base = {
        p_property_id: world.property.id,
        p_title: "Path escape",
        p_file_name: "escape.pdf",
        p_visibility: "landlord",
      };
      for (const p_storage_path of [
        `${world.otherProperty.id}/escape.pdf`,
        `${world.property.id}/${world.units.b.id}/escape.pdf`, // unit path without that unit_id
        `${world.property.id}/a/b/escape.pdf`,
        `escape.pdf`,
      ]) {
        const { error } = await landlord.rpc("submit_landlord_property_document", { ...base, p_storage_path });
        expect(error, p_storage_path).not.toBeNull();
      }
      const { error: staff } = await landlord.rpc("submit_landlord_property_document", {
        ...base,
        p_storage_path: `${world.property.id}/staff.pdf`,
        p_visibility: "staff",
      });
      expect(staff).not.toBeNull();
      expect(await sql(`select 1 from public."PropertyDocuments" where title = 'Path escape'`)).toHaveLength(0);
    });

    test("tenants and workers cannot call the landlord RPC", async () => {
      for (const persona of ["tenant", "worker"] as const) {
        const client = await clientFor(persona);
        const { error } = await client.rpc("submit_landlord_property_document", {
          p_property_id: world.property.id,
          p_title: `RPC by ${persona}`,
          p_file_name: "x.pdf",
          p_storage_path: `${world.property.id}/rpc-${persona}.pdf`,
          p_visibility: "tenant",
        });
        expect(error, persona).not.toBeNull();
      }
    });

    test("the bucket MIME allowlist still applies to landlord uploads", async () => {
      await signInApp("landlord");
      const html = new File([Buffer.from("<html>x</html>")], "page.html", { type: "text/html" });
      await expect(
        data.uploadPropertyDocument({
          property_id: world.property.id,
          title: "Landlord HTML",
          file: html,
          visibility: "tenant",
        }),
      ).rejects.toThrow(/file type not allowed|mime type/i);
      // The failed upload rolled its metadata row back.
      expect(await sql(`select 1 from public."PropertyDocuments" where title = 'Landlord HTML'`)).toHaveLength(0);
    });

    test("a landlord tenant-visible share is hidden from maintenance workers", async () => {
      await signInApp("landlord");
      await data.uploadPropertyDocument({
        property_id: world.property.id,
        title: "Owner worker check",
        file: pdfFile("Owner worker check.pdf"),
        visibility: "tenant",
      });
      expect(await titlesVisibleTo("worker")).not.toContain("Owner worker check");
    });
  });
});
