/**
 * WF7 — Ticket workflow v2 lifecycle (Amendment 1 technician-first quote path).
 *
 *   Flag off → FEATURE_OFF
 *   Flag on: triage → tech quote → admin approve → package markup → landlord
 *   approve → schedule → start → complete → verify close
 *   Tenant cannot set priority; tenant get_request_workflow has no money.
 */
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeAll, describe, expect, test } from "vitest";
import * as data from "@/lib/data";
import {
  clientFor,
  expectOk,
  pngFile,
  resetWorld,
  signInApp,
  sql,
  sqlAs,
  type World,
} from "../support/harness";

let world: World;
let admin: SupabaseClient;
let worker: SupabaseClient;
let landlord: SupabaseClient;
let tenant: SupabaseClient;

async function setV2(value: "true" | "false"): Promise<void> {
  await sql(
    `insert into public."Settings" (key, value) values ('maintenance_workflow_v2_enabled', $1)
     on conflict (key) do update set value = excluded.value`,
    [value],
  );
}

async function newV2Request(title: string): Promise<number> {
  await setV2("true");
  const [row] = await sql<{ id: string }>(
    `insert into public."MaintenanceRequests"
       (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
     values ($1, $2, $3, $4, 'Details from the tenant.', 'Plumbing', true) returning id`,
    [world.units.a.id, world.property.id, world.tenants.tenant.id, title],
  );
  return Number(row.id);
}

async function rowVersion(id: number): Promise<number> {
  const [r] = await sql<{ row_version: number }>(
    `select row_version from public."MaintenanceRequests" where id = $1`,
    [id],
  );
  return Number(r.row_version);
}

function rpcErrorHint(error: { message?: string; hint?: string; details?: string; code?: string } | null): string {
  if (!error) return "";
  const anyErr = error as { hint?: string; details?: string; message?: string };
  return `${anyErr.hint ?? ""} ${anyErr.details ?? ""} ${anyErr.message ?? ""}`;
}

beforeAll(async () => {
  world = await resetWorld({ trades: true });
  admin = await clientFor("admin");
  worker = await clientFor("worker");
  landlord = await clientFor("landlord");
  tenant = await clientFor("tenant");
});

describe("[WF7] Ticket v2 lifecycle", () => {
  test("flag off → FEATURE_OFF on mutations", async () => {
    await setV2("false");
    const [row] = await sql<{ id: string }>(
      `insert into public."MaintenanceRequests"
         (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter, workflow_version, work_stage, status)
       values ($1, $2, $3, 'Flag off ticket', 'x', 'Plumbing', true, 1, null, 'Open') returning id`,
      [world.units.a.id, world.property.id, world.tenants.tenant.id],
    );
    // Force a v2-shaped row while the flag is off so the RPC reaches the feature check
    // after NOT_V2 would otherwise fire — use a real v2 row created under the flag.
    await setV2("true");
    const id = await newV2Request("Flag-off probe");
    await setV2("false");

    const res = await admin.rpc("mr_triage", {
      p_request_id: id,
      p_priority: "Normal",
      p_category: "Plumbing",
      p_expected_version: await rowVersion(id),
      p_idempotency_key: randomUUID(),
    });
    expect(res.error, "mutation must refuse when flag is off").toBeTruthy();
    expect(rpcErrorHint(res.error)).toMatch(/FEATURE_OFF/);
    void row;
  });

  test("tenant cannot set priority (forced to Normal)", async () => {
    await setV2("false");
    await expect(
      sqlAs(
        "tenant",
        `insert into public."MaintenanceRequests"
           (unit_id, property_id, submitted_by_tenant_id, title, description, category, priority, permission_to_enter)
         values ($1, $2, $3, 'Urgent please', 'Leaking now', 'Plumbing', 'Urgent', true)
         returning id, priority`,
        [world.units.a.id, world.property.id, world.tenants.tenant.id],
        { rollback: true },
      ),
    ).resolves.toEqual([expect.objectContaining({ priority: "Normal" })]);
  });

  test("happy path: triage → quote → approve → package → landlord → schedule → start → complete → close", async () => {
    await setV2("true");
    const id = await newV2Request("Bathroom faucet drip");

    let ver = await rowVersion(id);

    const triage = expectOk(
      await admin.rpc("mr_triage", {
        p_request_id: id,
        p_priority: "high", // RPC normalizes to title-case
        p_category: "Plumbing",
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "triage",
    ) as { work_stage: string; row_version: number };
    expect(triage.work_stage).toBe("reviewing");
    ver = triage.row_version;

    const offered = expectOk(
      await admin.rpc("mr_offer_technician", {
        p_request_id: id,
        p_staff_id: world.staff.worker.id,
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "offer technician",
    ) as { work_stage: string; row_version: number; result: { offered_staff_id: number } };
    expect(offered.work_stage).toBe("reviewing");
    expect(Number(offered.result.offered_staff_id)).toBe(world.staff.worker.id);
    ver = offered.row_version;

    const quote = expectOk(
      await worker.rpc("mr_technician_submit_quote", {
        p_request_id: id,
        p_lines: [{ kind: "labor", description: "Diagnose and reseat cartridge", amount_cents: 12000 }],
        p_note: "Cartridge looks worn",
        p_photo_ids: null,
        p_scope_text: "Replace faucet cartridge",
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "tech quote",
    ) as { work_stage: string; row_version: number; result: { version_id: number } };
    expect(quote.work_stage).toBe("reviewing");
    expect(quote.result.version_id).toBeTruthy();
    ver = quote.row_version;
    const techVersionId = Number(quote.result.version_id);

    const approve = expectOk(
      await admin.rpc("mr_admin_approve_tech_quote", {
        p_request_id: id,
        p_version_id: techVersionId,
        p_decision: "approve",
        p_reason: "Looks fair",
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "approve tech",
    ) as { row_version: number };
    ver = approve.row_version;

    const packaged = expectOk(
      await admin.rpc("mr_admin_package_landlord_quote", {
        p_request_id: id,
        p_version_id: techVersionId,
        p_markup_bps: 2000,
        p_markup_flat_cents: null,
        p_landlord_override_cents: null,
        p_note: "Office margin 20%",
        p_scope_landlord: "Repair bathroom faucet",
        p_expires_at: null,
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "package landlord",
    ) as { row_version: number; result: { approval_id: number; version_id: number } };
    ver = packaged.row_version;
    const approvalId = Number(packaged.result.approval_id);

    // Tenant must not see money in get_request_workflow.
    const tenantView = expectOk(
      await tenant.rpc("get_request_workflow", { p_request_id: id }),
      "tenant workflow",
    ) as Record<string, unknown>;
    expect(tenantView.work_stage).toBe("reviewing");
    expect(tenantView).not.toHaveProperty("versions");
    expect(tenantView).not.toHaveProperty("approvals");
    expect(tenantView).not.toHaveProperty("approved_price_cents");
    expect(tenantView).not.toHaveProperty("my_approval");
    expect(JSON.stringify(tenantView)).not.toMatch(/price_cents|markup|worker_comp/);

    // Worker read model must not expose landlord markup / package money.
    const workerView = expectOk(
      await worker.rpc("get_request_workflow", { p_request_id: id }),
      "worker workflow",
    ) as Record<string, unknown>;
    expect(JSON.stringify(workerView)).not.toMatch(/markup_bps|landlord_price|profit_cents/);

    const decided = expectOk(
      await landlord.rpc("mr_landlord_decide", {
        p_approval_id: approvalId,
        p_decision: "approve",
        p_note: "OK to proceed",
        p_target_cents: null,
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "landlord approve",
    ) as { work_stage: string; row_version: number };
    expect(decided.work_stage).toBe("authorized");
    ver = decided.row_version;

    const [assigned] = await sql<{ assigned_staff_id: string }>(
      `select assigned_staff_id::text from public."MaintenanceRequests" where id = $1`,
      [id],
    );
    expect(Number(assigned.assigned_staff_id)).toBe(world.staff.worker.id);

    const startAt = new Date(Date.now() + 3600_000).toISOString();
    const endAt = new Date(Date.now() + 3 * 3600_000).toISOString();
    const scheduled = expectOk(
      await admin.rpc("mr_schedule_visit", {
        p_request_id: id,
        p_window_start: startAt,
        p_window_end: endAt,
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "schedule",
    ) as { work_stage: string; row_version: number };
    expect(scheduled.work_stage).toBe("scheduled");
    ver = scheduled.row_version;

    const started = expectOk(
      await worker.rpc("mr_start_work", {
        p_request_id: id,
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "start",
    ) as { work_stage: string; row_version: number };
    expect(started.work_stage).toBe("in_progress");
    ver = started.row_version;

    await signInApp("worker");
    await data.uploadMaintenancePhoto(id, pngFile("finished-faucet.png"));

    const finalLinesRefuse = await worker.rpc("mr_mark_work_complete", {
      p_request_id: id,
      p_notes: "Would strand close",
      p_final_lines: [{ kind: "labor", description: "Extra", amount_cents: 500 }],
      p_expected_version: ver,
      p_idempotency_key: randomUUID(),
    });
    expect(finalLinesRefuse.error, "final lines must refuse").toBeTruthy();
    expect(rpcErrorHint(finalLinesRefuse.error)).toMatch(/UNSUPPORTED/);

    const completed = expectOk(
      await worker.rpc("mr_mark_work_complete", {
        p_request_id: id,
        p_notes: "Replaced cartridge and checked for leaks.",
        p_final_lines: null,
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "complete",
    ) as { work_stage: string; row_version: number };
    expect(completed.work_stage).toBe("work_completed");
    ver = completed.row_version;

    const [statusRow] = await sql<{ status: string; work_stage: string }>(
      `select status, work_stage from public."MaintenanceRequests" where id = $1`,
      [id],
    );
    expect(statusRow).toMatchObject({ status: "Closed", work_stage: "work_completed" });

    const closed = expectOk(
      await admin.rpc("mr_verify_and_close", {
        p_request_id: id,
        p_note: "Looks good",
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "verify close",
    ) as { work_stage: string };
    expect(closed.work_stage).toBe("closed");

    const [final] = await sql<{ work_stage: string; admin_closed_at: string | null }>(
      `select work_stage, admin_closed_at::text from public."MaintenanceRequests" where id = $1`,
      [id],
    );
    expect(final.work_stage).toBe("closed");
    expect(final.admin_closed_at).toBeTruthy();
  });

  test("ticket chat audiences: landlord cannot see tenant-only; tenant cannot see landlord-only", async () => {
    await setV2("true");
    const id = await newV2Request("Chat audience ticket");

    const tenantOnly = expectOk(
      await admin.rpc("mr_ticket_chat_send", {
        p_request_id: id,
        p_audience: "office_tenant",
        p_body: "Tenant-facing update — no price talk.",
        p_idempotency_key: randomUUID(),
      }),
      "chat tenant",
    ) as { comment_id: number };

    const landlordOnly = expectOk(
      await admin.rpc("mr_ticket_chat_send", {
        p_request_id: id,
        p_audience: "office_landlord",
        p_body: "Landlord-facing update — pricing stay here.",
        p_idempotency_key: randomUUID(),
      }),
      "chat landlord",
    ) as { comment_id: number };

    const { data: asTenant } = await tenant
      .from("MaintenanceRequestComments")
      .select("id, audience")
      .eq("maintenance_request_id", id);
    const tenantIds = (asTenant ?? []).map((r) => Number(r.id));
    expect(tenantIds).toContain(Number(tenantOnly.comment_id));
    expect(tenantIds).not.toContain(Number(landlordOnly.comment_id));

    const { data: asLandlord } = await landlord
      .from("MaintenanceRequestComments")
      .select("id, audience")
      .eq("maintenance_request_id", id);
    const landlordIds = (asLandlord ?? []).map((r) => Number(r.id));
    expect(landlordIds).toContain(Number(landlordOnly.comment_id));
    expect(landlordIds).not.toContain(Number(tenantOnly.comment_id));

    const { data: asWorker } = await worker
      .from("MaintenanceRequestComments")
      .select("id, audience")
      .eq("maintenance_request_id", id);
    const workerIds = (asWorker ?? []).map((r) => Number(r.id));
    expect(workerIds).not.toContain(Number(tenantOnly.comment_id));
    expect(workerIds).not.toContain(Number(landlordOnly.comment_id));

    // Non-admins cannot set audience via direct INSERT.
    const workerDenied = await worker.from("MaintenanceRequestComments").insert({
      maintenance_request_id: id,
      author_user_id: world.users.worker.id,
      author_role: "maintenance",
      author_staff_id: world.staff.worker.id,
      body: "worker tries custom audience",
      visibility: "internal",
      audience: "office_landlord",
    });
    expect(workerDenied.error, "worker audience insert").toBeTruthy();

    const landlordDenied = await landlord.from("MaintenanceRequestComments").insert({
      maintenance_request_id: id,
      author_user_id: world.users.landlord.id,
      author_role: "landlord",
      body: "landlord tries custom audience",
      visibility: "tenant_visible",
      audience: "office_landlord",
    });
    expect(landlordDenied.error, "landlord audience insert").toBeTruthy();

    const tenantDenied = await tenant.from("MaintenanceRequestComments").insert({
      maintenance_request_id: id,
      author_user_id: world.users.tenant.id,
      author_role: "tenant",
      author_tenant_id: world.tenants.tenant.id,
      body: "tenant tries custom audience",
      visibility: "tenant_visible",
      audience: "office_landlord",
    });
    expect(tenantDenied.error, "tenant audience insert").toBeTruthy();
  });

  test("landlord reject → admin my_action is review_landlord_response", async () => {
    await setV2("true");
    const id = await newV2Request("Reject then review");
    let ver = await rowVersion(id);

    const triage = expectOk(
      await admin.rpc("mr_triage", {
        p_request_id: id,
        p_priority: "Normal",
        p_category: "Plumbing",
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "triage",
    ) as { row_version: number };
    ver = triage.row_version;

    const offered = expectOk(
      await admin.rpc("mr_offer_technician", {
        p_request_id: id,
        p_staff_id: world.staff.worker.id,
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "offer",
    ) as { row_version: number };
    ver = offered.row_version;

    const quote = expectOk(
      await worker.rpc("mr_technician_submit_quote", {
        p_request_id: id,
        p_lines: [{ kind: "labor", description: "Fix", amount_cents: 8000 }],
        p_note: null,
        p_photo_ids: null,
        p_scope_text: "Fix",
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "quote",
    ) as { row_version: number; result: { version_id: number } };
    ver = quote.row_version;
    const techVersionId = Number(quote.result.version_id);

    const approve = expectOk(
      await admin.rpc("mr_admin_approve_tech_quote", {
        p_request_id: id,
        p_version_id: techVersionId,
        p_decision: "approve",
        p_reason: "ok",
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "approve tech",
    ) as { row_version: number };
    ver = approve.row_version;

    const packaged = expectOk(
      await admin.rpc("mr_admin_package_landlord_quote", {
        p_request_id: id,
        p_version_id: techVersionId,
        p_markup_bps: 1500,
        p_markup_flat_cents: null,
        p_landlord_override_cents: null,
        p_note: "Package",
        p_scope_landlord: "Fix",
        p_expires_at: null,
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "package",
    ) as { row_version: number; result: { approval_id: number } };
    ver = packaged.row_version;

    expectOk(
      await landlord.rpc("mr_landlord_decide", {
        p_approval_id: Number(packaged.result.approval_id),
        p_decision: "reject",
        p_note: "Too high",
        p_target_cents: null,
        p_expected_version: ver,
        p_idempotency_key: randomUUID(),
      }),
      "reject",
    );

    const adminView = expectOk(
      await admin.rpc("get_request_workflow", { p_request_id: id }),
      "admin after reject",
    ) as { my_action: string | null };
    expect(adminView.my_action).toBe("review_landlord_response");
  });

  test("flag probe RPC is readable by non-admins", async () => {
    await setV2("false");
    const off = expectOk(
      await tenant.rpc("get_maintenance_workflow_v2_enabled"),
      "flag off",
    );
    expect(off).toBe(false);

    await setV2("true");
    const on = expectOk(
      await landlord.rpc("get_maintenance_workflow_v2_enabled"),
      "flag on",
    );
    expect(on).toBe(true);
  });

  test("document defaults: lease→tenant, invoice→landlord; worker denied both", async () => {
    const [lease] = await sql<{ id: string; visibility: string }>(
      `insert into public."PropertyDocuments"
         (property_id, title, file_name, content_type, byte_size, storage_path, category, visibility, uploaded_by_user_id)
       values ($1, 'Wave2 Lease', 'lease.pdf', 'application/pdf', 12, $2, 'lease', 'staff', $3)
       returning id::text, visibility`,
      [world.property.id, `${world.property.id}/w2-lease.pdf`, world.users.admin.id],
    );
    expect(lease.visibility).toBe("tenant");

    const [invoice] = await sql<{ id: string; visibility: string }>(
      `insert into public."PropertyDocuments"
         (property_id, title, file_name, content_type, byte_size, storage_path, category, visibility, uploaded_by_user_id)
       values ($1, 'Wave2 Invoice', 'inv.pdf', 'application/pdf', 12, $2, 'invoice', 'staff', $3)
       returning id::text, visibility`,
      [world.property.id, `${world.property.id}/w2-invoice.pdf`, world.users.admin.id],
    );
    expect(invoice.visibility).toBe("landlord");

    const leaseId = Number(lease.id);
    const invoiceId = Number(invoice.id);

    const { data: workerDocs } = await worker
      .from("PropertyDocuments")
      .select("id, title, category")
      .in("id", [leaseId, invoiceId]);
    expect(workerDocs ?? []).toHaveLength(0);

    const { data: tenantDocs } = await tenant
      .from("PropertyDocuments")
      .select("id, title")
      .eq("id", leaseId);
    expect((tenantDocs ?? []).map((d) => Number(d.id))).toContain(leaseId);

    const { data: landlordDocs } = await landlord
      .from("PropertyDocuments")
      .select("id, title")
      .in("id", [leaseId, invoiceId]);
    const landlordSeen = (landlordDocs ?? []).map((d) => Number(d.id));
    expect(landlordSeen).toContain(leaseId);
    expect(landlordSeen).toContain(invoiceId);
  });
});
