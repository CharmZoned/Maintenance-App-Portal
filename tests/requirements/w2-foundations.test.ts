/**
 * W2 slice 2.0 — workflow foundations (docs/plans/maintenance-workflow-v2-wave2-plan.md §4 slice 2.0;
 * contract docs/plans/maintenance-workflow-v2-rpc-contract.md §0 and Amendment 1).
 *
 *   20261203100000_w2_flow_foundations
 *     - Settings for the Wave 2 switches and timers
 *     - private.mr_v2_flow_rule / mr_v2_apply_flow: every lg.mr_flow 'v2_*' write is checked
 *       against its flow's roles, scope, columns, stage moves and shape; times are server-set
 *     - offer preview: private.has_open_offer_to_me opens the request row and its photos
 *     - RPC helpers mr_v2_begin / mr_v2_finish / mr_v2_event / mr_v2_history_note /
 *       mr_v2_assert_money_free
 *
 * No v2 RPC exists yet, so writes are made with superuser SQL that sets lg.mr_flow and the
 * caller's JWT claims for one statement, exactly as an RPC running for that caller would.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { randomUUID } from "node:crypto";
import { beforeAll, beforeEach, describe, expect, test } from "vitest";
import { clientFor, expectOk, resetWorld, sql, sqlAs, type PersonaKey, type World } from "../support/harness";
import { EMULATOR_URL } from "../support/ports";

let world: World;
const clients = {} as Record<PersonaKey, SupabaseClient>;

type SqlResult<T> = { rows: T[]; error: { code: string | null; message: string } | null };
type Row = Record<string, unknown>;
type Who = PersonaKey | "service" | "anon";

/** Superuser SQL that reports the SQLSTATE instead of throwing. */
async function sqlTry<T = Row>(query: string, params: unknown[] = []): Promise<SqlResult<T>> {
  const res = await fetch(`${EMULATOR_URL}/__emulator/sql`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ query, params }),
  });
  const body = (await res.json()) as { rows?: T[]; code?: string | null; message?: string };
  return res.ok
    ? { rows: body.rows ?? [], error: null }
    : { rows: [], error: { code: body.code ?? null, message: body.message ?? "" } };
}

/** JWT claims for a caller: a signed-in persona, the anon key, or none (service role / SQL editor). */
function claimsFor(who: Who): string {
  if (who === "service") return "";
  if (who === "anon") return JSON.stringify({ role: "anon" });
  return JSON.stringify({ sub: world.users[who].id, role: "authenticated" });
}

/** UPDATE one request under a v2 flow, as `who`. $1 = id; extra params start at $4. */
function asFlow(who: Who, flow: string, id: number, set: string, params: unknown[] = []) {
  return sqlTry<Row>(
    `with f as (
       select set_config('lg.mr_flow', $2, true) as flow,
              set_config('request.jwt.claims', $3, true) as claims
     )
     update public."MaintenanceRequests" set ${set}
      where id = $1 and (select count(*) from f) = 1
     returning *`,
    [id, flow, claimsFor(who), ...params],
  );
}

/** Same as asFlow with flow 'v2_ops' as the service role: test fixture moves. */
const ops = (id: number, set: string, params: unknown[] = []) => asFlow("service", "v2_ops", id, set, params);

async function setSetting(key: string, value: string | null): Promise<void> {
  if (value === null) {
    await sql(`delete from public."Settings" where key = $1`, [key]);
    return;
  }
  await sql(
    `insert into public."Settings" (key, value) values ($1, $2)
     on conflict (key) do update set value = excluded.value`,
    [key, value],
  );
}

/** A tenant-reported request on Unit 1A (Lena's Maple Court). */
async function newRequest(title: string, v2 = true): Promise<number> {
  await setSetting("maintenance_workflow_v2_enabled", v2 ? "true" : "false");
  try {
    const [row] = await sql<{ id: string }>(
      `insert into public."MaintenanceRequests"
         (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter)
       values ($1, $2, $3, $4, 'Details from the tenant.', 'Plumbing', true) returning id`,
      [world.units.a.id, world.property.id, world.tenants.tenant.id, title],
    );
    return Number(row.id);
  } finally {
    await setSetting("maintenance_workflow_v2_enabled", "false");
  }
}

async function mr(id: number): Promise<Row> {
  const [r] = await sql<Row>(`select * from public."MaintenanceRequests" where id = $1`, [id]);
  return r;
}

/** An approved price version recorded on the request's workflow row (what the backstop needs). */
async function approvePrice(requestId: number): Promise<number> {
  const [v] = await sql<{ id: string }>(
    `select private.create_price_version($1, 'initial', 'proposed', '[{"kind":"labor","amount_cents":20000}]'::jsonb,
                                         2000, null, null, 'override') as id`,
    [requestId],
  );
  const version = Number(v.id);
  await sql(`update public."MaintenancePriceVersions" set status = 'approved', approved_at = now() where id = $1`, [
    version,
  ]);
  await sql(
    `insert into public."MaintenanceRequestWorkflow" (request_id, current_price_version_id, approved_price_version_id)
     values ($1, $2, $2)
     on conflict (request_id) do update set current_price_version_id = $2, approved_price_version_id = $2`,
    [requestId, version],
  );
  return version;
}

/** A v2 request moved (by fixture) to `stage`, assigned to Sam where the stage needs it. */
async function requestAt(stage: string, title = `At ${stage}`): Promise<number> {
  const id = await newRequest(title);
  const sam = world.staff.worker.id;
  const steps: Record<string, [string, unknown[]][]> = {
    submitted: [],
    reviewing: [[`work_stage = 'reviewing'`, []]],
    authorized: [[`work_stage = 'authorized', assigned_staff_id = $4`, [sam]]],
    scheduled: [
      [`work_stage = 'scheduled', status = 'Scheduled', assigned_staff_id = $4, scheduled_for = now() + interval '1 day'`, [sam]],
    ],
    in_progress: [[`work_stage = 'in_progress', status = 'In Progress', assigned_staff_id = $4, started_at = now()`, [sam]]],
    work_completed: [
      [`work_stage = 'in_progress', status = 'In Progress', assigned_staff_id = $4, started_at = now()`, [sam]],
      [`work_stage = 'work_completed', status = 'Closed', closed_at = now(), resolution_notes = 'Fixed the leak.'`, []],
    ],
  };
  if (["scheduled", "in_progress", "work_completed"].includes(stage)) await approvePrice(id);
  for (const [set, params] of steps[stage]) {
    const moved = await ops(id, set, params);
    expect(moved.error, `fixture move to ${stage}`).toBeNull();
  }
  return id;
}

function expectRefused(r: SqlResult<unknown>, code: string, message?: RegExp) {
  expect(r.error, "expected the write to be refused").not.toBeNull();
  expect(r.error?.code).toBe(code);
  if (message) expect(r.error?.message).toMatch(message);
}

function expectAccepted(r: SqlResult<Row>): Row {
  expect(r.error, r.error?.message).toBeNull();
  expect(r.rows).toHaveLength(1);
  return r.rows[0];
}

beforeAll(async () => {
  world = await resetWorld();
  const personas: PersonaKey[] = ["admin", "worker", "worker2", "tenant", "tenant2", "landlord", "landlord2"];
  const made = await Promise.all(personas.map((p) => clientFor(p)));
  personas.forEach((p, i) => (clients[p] = made[i]));
});

// ── Flow rules ───────────────────────────────────────────────────────
describe("[W2.0] every v2 write is checked against its flow's rule", () => {
  test("[W2.0] an unknown v2 flow is refused for every caller, the service role included", async () => {
    const id = await requestAt("submitted");
    for (const who of ["admin", "service"] as Who[]) {
      expectRefused(await asFlow(who, "v2_test", id, `work_stage = 'reviewing'`), "42501", /Unknown workflow action/);
    }
    expect((await mr(id)).work_stage).toBe("submitted");
  });

  test("[W2.0] v2_ops (repair flow) is for the service role only, never for a signed-in admin", async () => {
    const id = await requestAt("submitted");
    expectRefused(await asFlow("admin", "v2_ops", id, `work_stage = 'reviewing'`), "42501");
    expectRefused(await asFlow("anon", "v2_ops", id, `work_stage = 'reviewing'`), "42501");
    expectAccepted(await ops(id, `work_stage = 'reviewing'`));
  });

  test("[W2.0] a flow refuses roles outside its list", async () => {
    const id = await requestAt("submitted");
    const cases: [Who, string][] = [
      ["worker", "v2_triage"],
      ["landlord", "v2_triage"],
      ["tenant", "v2_triage"],
      ["service", "v2_triage"],
      ["tenant", "v2_offer"],
      ["anon", "v2_info"],
    ];
    for (const [who, flow] of cases) {
      expectRefused(await asFlow(who, flow, id, `work_stage = 'reviewing'`), "42501", /cannot take this workflow action/);
    }
  });

  test("[W2.0] a flow can change only its own columns, for admins too", async () => {
    const id = await requestAt("submitted");
    expectRefused(
      await asFlow("admin", "v2_triage", id, `work_stage = 'reviewing', description = 'Rewritten'`),
      "42501",
      /cannot change: description/,
    );
    expectRefused(
      await asFlow("admin", "v2_triage", id, `work_stage = 'reviewing', assigned_staff_id = $4`, [world.staff.worker.id]),
      "42501",
      /cannot change: assigned_staff_id/,
    );
    const row = expectAccepted(
      await asFlow("admin", "v2_triage", id, `work_stage = 'reviewing', priority = 'High', category = 'Electrical'`),
    );
    expect(row).toMatchObject({ work_stage: "reviewing", status: "Open", priority: "High", category: "Electrical" });
  });

  test("[W2.0] a move the flow does not list is INVALID_TRANSITION", async () => {
    const id = await requestAt("submitted");
    expectRefused(
      await asFlow("admin", "v2_triage", id, `work_stage = 'authorized'`),
      "P0001",
      /cannot move from submitted to authorized/,
    );
    expectRefused(
      await asFlow("admin", "v2_close", id, `work_stage = 'closed', status = 'Closed'`),
      "P0001",
      /cannot move from submitted to closed/,
    );
  });

  test("[W2.0] a v2 flow on a legacy request is NOT_V2", async () => {
    const id = await newRequest("Legacy request", false);
    expectRefused(await asFlow("admin", "v2_triage", id, `priority = 'High'`), "P0001", /old workflow/);
    expect((await mr(id)).workflow_version).toBe(1);
  });

  test("[W2.0] authorize: the owning landlord with an assignee; another landlord or no assignee is refused", async () => {
    const id = await requestAt("reviewing");
    const sam = world.staff.worker.id;
    expectRefused(
      await asFlow("landlord2", "v2_authorize", id, `work_stage = 'authorized', assigned_staff_id = $4`, [sam]),
      "42501",
      /not on your property/,
    );
    expectRefused(await asFlow("landlord", "v2_authorize", id, `work_stage = 'authorized'`), "P0001", /needs an assignee/);
    expectRefused(
      await asFlow("tenant", "v2_authorize", id, `work_stage = 'authorized', assigned_staff_id = $4`, [sam]),
      "42501",
    );
    const row = expectAccepted(
      await asFlow("landlord", "v2_authorize", id, `work_stage = 'authorized', assigned_staff_id = $4`, [sam]),
    );
    expect(row).toMatchObject({ work_stage: "authorized", status: "Open", assigned_staff_id: sam });
  });

  test("[W2.0] schedule is admin-only and still needs an approved price (backstop)", async () => {
    const id = await requestAt("authorized");
    const set = `work_stage = 'scheduled', status = 'Scheduled', scheduled_for = now() + interval '2 days',
                 scheduled_end_at = now() + interval '2 days 2 hours'`;
    expectRefused(await asFlow("worker", "v2_schedule", id, set), "42501");
    expectRefused(await asFlow("admin", "v2_schedule", id, set), "P0001", /no approved price/);
    await approvePrice(id);
    const row = expectAccepted(await asFlow("admin", "v2_schedule", id, set));
    expect(row).toMatchObject({ work_stage: "scheduled", status: "Scheduled" });
    expect(row.scheduled_end_at).not.toBeNull();
  });

  test("[W2.0] start: only the assigned technician; started_at is set by the server", async () => {
    const id = await requestAt("scheduled");
    const set = `work_stage = 'in_progress', status = 'In Progress', started_at = now() + interval '3 days'`;
    expectRefused(await asFlow("worker2", "v2_start", id, set), "42501", /not assigned to you/);
    const before = Date.now();
    const row = expectAccepted(await asFlow("worker", "v2_start", id, set));
    const started = new Date(String(row.started_at)).getTime();
    expect(Math.abs(started - before)).toBeLessThan(60_000);
  });

  test("[W2.0] hold: a change-order hold is not set by v2_hold; resume keeps the first start time", async () => {
    const id = await requestAt("in_progress");
    const started = (await mr(id)).started_at;
    const hold = (kind: string) =>
      `work_stage = 'on_hold', status = 'On Hold', hold_kind = '${kind}', hold_reason = 'Waiting on a part',
       next_follow_up_date = current_date + 2`;
    expectRefused(await asFlow("worker", "v2_hold", id, hold("change_order")), "P0001", /change-order hold/);
    expectAccepted(await asFlow("worker", "v2_hold", id, hold("parts")));
    const resumed = expectAccepted(
      await asFlow(
        "worker",
        "v2_resume",
        id,
        `work_stage = 'in_progress', status = 'In Progress', hold_kind = null, hold_reason = null,
         next_follow_up_date = null, started_at = now() + interval '1 day'`,
      ),
    );
    expect(resumed.started_at).toEqual(started);
  });

  test("[W2.0] complete is the technician's; closed_at is set by the server", async () => {
    const id = await requestAt("in_progress");
    const set = `work_stage = 'work_completed', status = 'Closed', closed_at = now() + interval '5 days',
                 resolution_notes = 'Replaced the trap.'`;
    expectRefused(await asFlow("admin", "v2_complete", id, set), "42501");
    const before = Date.now();
    const row = expectAccepted(await asFlow("worker", "v2_complete", id, set));
    expect(Math.abs(new Date(String(row.closed_at)).getTime() - before)).toBeLessThan(60_000);
    expect(row).toMatchObject({ work_stage: "work_completed", status: "Closed" });
  });

  test("[W2.0] close records the closing admin and time, whatever the writer sends", async () => {
    const id = await requestAt("work_completed");
    const row = expectAccepted(
      await asFlow(
        "admin",
        "v2_close",
        id,
        `work_stage = 'closed', admin_closed_at = '2001-01-01', admin_closed_by = $4`,
        [world.users.tenant.id],
      ),
    );
    expect(row.admin_closed_by).toBe(world.users.admin.id);
    expect(new Date(String(row.admin_closed_at)).getFullYear()).toBeGreaterThan(2001);
  });

  test("[W2.0] reopen by the reporting tenant clears the closed fields and the visit window", async () => {
    const id = await requestAt("work_completed");
    expectAccepted(await asFlow("admin", "v2_close", id, `work_stage = 'closed'`));
    const set = `work_stage = 'authorized', status = 'Open', scheduled_for = null, scheduled_end_at = null`;
    expectRefused(await asFlow("tenant2", "v2_reopen", id, set), "42501", /tenant who reported/);
    const row = expectAccepted(await asFlow("tenant", "v2_reopen", id, set));
    expect(row).toMatchObject({
      work_stage: "authorized",
      status: "Open",
      closed_at: null,
      admin_closed_at: null,
      admin_closed_by: null,
      scheduled_for: null,
    });
  });

  test("[W2.0] cancel: a tenant may withdraw only before approval, and only as tenant_withdrew", async () => {
    const early = await requestAt("reviewing", "Withdrawn early");
    const set = (code: string) =>
      `work_stage = 'cancelled', status = 'Closed', cancel_code = '${code}', resolution_notes = 'Tenant withdrew the request.'`;
    expectRefused(await asFlow("tenant", "v2_cancel", early, set("duplicate")), "P0001", /only before it is approved/);
    expectRefused(await asFlow("tenant2", "v2_cancel", early, set("tenant_withdrew")), "42501");
    const row = expectAccepted(await asFlow("tenant", "v2_cancel", early, set("tenant_withdrew")));
    expect(row.cancelled_at).not.toBeNull();
    expect(row.closed_at).not.toBeNull();

    const late = await requestAt("authorized", "Too late to withdraw");
    expectRefused(await asFlow("tenant", "v2_cancel", late, set("tenant_withdrew")), "P0001", /only before it is approved/);
    expectAccepted(await asFlow("admin", "v2_cancel", late, set("duplicate")));
  });

  test("[W2.0] reassign returns the job to reviewing and must clear the assignee", async () => {
    const id = await requestAt("authorized");
    expectRefused(await asFlow("admin", "v2_reassign", id, `work_stage = 'reviewing'`), "P0001", /clears its assignee/);
    const row = expectAccepted(await asFlow("admin", "v2_reassign", id, `work_stage = 'reviewing', assigned_staff_id = null`));
    expect(row).toMatchObject({ work_stage: "reviewing", assigned_staff_id: null });
  });

  test("[W2.0] adopt moves a legacy request onto v2 keeping its status; nothing else may adopt", async () => {
    const id = await newRequest("Legacy open request", false);
    const set = `workflow_version = 2, work_stage = 'submitted'`;
    expectRefused(await asFlow("worker", "v2_adopt", id, set), "42501");
    expectRefused(await asFlow("service", "v2_triage", id, set), "42501");
    expectRefused(
      await asFlow("service", "v2_adopt", id, `workflow_version = 2, work_stage = 'scheduled', status = 'Scheduled'`),
      "P0001",
      /keeps its status/,
    );
    expectRefused(
      await asFlow("service", "v2_adopt", id, `workflow_version = 2, work_stage = 'submitted', description = 'x'`),
      "42501",
      /cannot change: description/,
    );
    const row = expectAccepted(await asFlow("service", "v2_adopt", id, set));
    expect(row).toMatchObject({ workflow_version: 2, work_stage: "submitted", status: "Open" });
    expectRefused(await asFlow("service", "v2_adopt", id, `work_stage = 'reviewing'`), "P0001", /old workflow/);
  });

  test("[W2.0] outside a v2 flow nothing changed: the W1 lock still refuses direct stage writes", async () => {
    const id = await requestAt("submitted");
    expectRefused(
      await sqlTry(`update public."MaintenanceRequests" set work_stage = 'reviewing' where id = $1`, [id]),
      "42501",
      /only through the workflow actions/,
    );
  });
});

// ── Offer preview ────────────────────────────────────────────────────
describe("[W2.0] offer preview: a technician with a live offer sees the request and its photos only", () => {
  /**
   * A reviewing v2 request with a photo, a comment and one offer to Sam. Offer rows are
   * immutable apart from legal status moves, so each case gets a fresh request.
   */
  async function offered(status: string, expiresIn = "1 day"): Promise<{ req: number; photoPath: string }> {
    const req = await requestAt("reviewing", `Offer preview (${status})`);
    const [v] = await sql<{ id: string }>(
      `select private.create_price_version($1, 'initial', 'proposed', '[{"kind":"labor","amount_cents":20000}]'::jsonb,
                                           2000, null, null, 'override') as id`,
      [req],
    );
    await sql(
      `insert into public."MaintenanceJobOffers" (request_id, price_version_id, staff_id, worker_amount_cents, status, expires_at)
       values ($1, $2, $3, 20000, $4, now() + $5::interval)`,
      [req, Number(v.id), world.staff.worker.id, status, expiresIn],
    );
    const photoPath = `${req}/leak.png`;
    await sql(
      `insert into public."MaintenanceRequestPhotos" (maintenance_request_id, storage_path, uploaded_by_role)
       values ($1, $2, 'tenant')`,
      [req, photoPath],
    );
    await sql(`insert into storage.objects (bucket_id, name) values ('maintenance-photos', $1)`, [photoPath]);
    await sql(
      `insert into public."MaintenanceRequestComments" (maintenance_request_id, author_role, body)
       values ($1, 'tenant', 'The leak is under the kitchen sink.')`,
      [req],
    );
    return { req, photoPath };
  }

  async function sees(persona: PersonaKey, { req, photoPath }: { req: number; photoPath: string }) {
    const c = clients[persona];
    const request = expectOk(await c.from("MaintenanceRequests").select("id").eq("id", req));
    const photos = expectOk(await c.from("MaintenanceRequestPhotos").select("id").eq("maintenance_request_id", req));
    const comments = expectOk(await c.from("MaintenanceRequestComments").select("id").eq("maintenance_request_id", req));
    const history = expectOk(
      await c.from("MaintenanceRequestStatusHistory").select("id").eq("maintenance_request_id", req),
    );
    const objects = await sqlAs<{ n: number }>(
      persona,
      `select count(*)::int as n from storage.objects where bucket_id = 'maintenance-photos' and name = $1`,
      [photoPath],
    );
    return {
      request: request.length,
      photos: photos.length,
      comments: comments.length,
      history: history.length,
      object: Number(objects[0].n),
    };
  }

  const NOTHING = { request: 0, photos: 0, comments: 0, history: 0, object: 0 };

  test("[W2.0] the offered technician previews the request and photos, not comments or history", async () => {
    const f = await offered("open");
    // The tenant's own view has the history row the insert wrote, so 0 below is the policy, not an empty table.
    expect((await sees("tenant", f)).history).toBeGreaterThan(0);
    expect(await sees("worker", f)).toEqual({ request: 1, photos: 1, comments: 0, history: 0, object: 1 });
  });

  test("[W2.0] another technician sees nothing", async () => {
    expect(await sees("worker2", await offered("open"))).toEqual(NOTHING);
  });

  test("[W2.0] countered and info-requested offers still preview; accepted previews while approval is pending", async () => {
    for (const status of ["countered", "info_requested", "accepted"]) {
      expect((await sees("worker", await offered(status))).request, status).toBe(1);
    }
  });

  test("[W2.0] the preview ends when the offer expires, is withdrawn or declined", async () => {
    expect(await sees("worker", await offered("open", "-1 minute")), "expired by time").toEqual(NOTHING);
    for (const status of ["withdrawn", "declined", "expired", "superseded"]) {
      expect(await sees("worker", await offered(status)), status).toEqual(NOTHING);
    }
  });

  test("[W2.0] a withdrawn offer ends the preview at once", async () => {
    const f = await offered("open");
    expect((await sees("worker", f)).request).toBe(1);
    await sql(`update public."MaintenanceJobOffers" set status = 'withdrawn' where request_id = $1`, [f.req]);
    expect(await sees("worker", f)).toEqual(NOTHING);
  });

  test("[W2.0] a live offer lets the technician use the info flow; without one it is refused", async () => {
    const live = await offered("open");
    expectAccepted(await asFlow("worker", "v2_info", live.req, `work_stage = 'reviewing'`));
    expectRefused(
      await asFlow("worker2", "v2_info", live.req, `work_stage = 'reviewing'`),
      "42501",
      /not offered or assigned/,
    );
    const lapsed = await offered("declined");
    expectRefused(
      await asFlow("worker", "v2_info", lapsed.req, `work_stage = 'reviewing'`),
      "42501",
      /not offered or assigned/,
    );
  });
});

// ── RPC helpers ──────────────────────────────────────────────────────
describe("[W2.0] RPC helpers", () => {
  const RPC = "w2_test_rpc";

  /** private.mr_v2_begin as `who`; returns its result and lg.mr_flow afterwards. */
  function begin(who: Who, id: number, flow: string, version: number | null, key: string | null, args: Row = {}) {
    return sqlTry<{ r: unknown; flow: string | null }>(
      `select s.r, current_setting('lg.mr_flow', true) as flow
         from (select private.mr_v2_begin($1, $2, $3, $4::jsonb, $5, $6::uuid) as r
                 from (select set_config('request.jwt.claims', $7, true)) as c
               offset 0) as s`,
      [id, RPC, flow, JSON.stringify(args), version, key, claimsFor(who)],
    );
  }

  beforeEach(async () => {
    await setSetting("maintenance_workflow_v2_actions_enabled", "true");
  });

  test("[W2.0] mutations are off until maintenance_workflow_v2_actions_enabled is true (FEATURE_OFF)", async () => {
    const id = await requestAt("submitted");
    const { row_version } = await mr(id);
    await setSetting("maintenance_workflow_v2_actions_enabled", null);
    expectRefused(await begin("admin", id, "v2_triage", Number(row_version), randomUUID()), "P0001", /turned off/);
    await setSetting("maintenance_workflow_v2_actions_enabled", "false");
    expectRefused(await begin("admin", id, "v2_triage", Number(row_version), randomUUID()), "P0001", /turned off/);
  });

  test("[W2.0] begin refuses an unknown or repair flow, an anonymous caller and a missing key", async () => {
    const id = await requestAt("submitted");
    const version = Number((await mr(id)).row_version);
    expectRefused(await begin("admin", id, "v2_nope", version, randomUUID()), "22023");
    expectRefused(await begin("service", id, "v2_ops", version, randomUUID()), "22023");
    expectRefused(await begin("anon", id, "v2_triage", version, randomUUID()), "42501");
    expectRefused(await begin("admin", id, "v2_triage", version, null), "22023", /idempotency key/);
  });

  test("[W2.0] begin hides requests the caller cannot see (P0002) and checks version and workflow", async () => {
    const id = await requestAt("submitted");
    const version = Number((await mr(id)).row_version);
    expectRefused(await begin("admin", 99_999_999, "v2_triage", 1, randomUUID()), "P0002");
    expectRefused(await begin("worker2", id, "v2_info", version, randomUUID()), "P0002");
    expectRefused(await begin("landlord2", id, "v2_info", version, randomUUID()), "P0002");
    expectRefused(await begin("admin", id, "v2_triage", version + 1, randomUUID()), "P0001", /changed since you opened it/);
    const legacy = await newRequest("Legacy for begin", false);
    expectRefused(
      await begin("admin", legacy, "v2_triage", Number((await mr(legacy)).row_version), randomUUID()),
      "P0001",
      /old workflow/,
    );
    expectRefused(await begin("service", id, "v2_adopt", version, randomUUID()), "P0001", /already on the new workflow/);
  });

  test("[W2.0] begin returns NULL and sets lg.mr_flow for the transaction when the action may go ahead", async () => {
    const id = await requestAt("submitted");
    const r = await begin("tenant", id, "v2_info", Number((await mr(id)).row_version), randomUUID());
    expect(r.error, r.error?.message).toBeNull();
    expect(r.rows[0]).toEqual({ r: null, flow: "v2_info" });
    // Transaction-local: the next statement starts clean.
    const [after] = await sql<{ flow: string | null }>(`select current_setting('lg.mr_flow', true) as flow`);
    expect(after.flow ?? "").toBe("");
  });

  test("[W2.0] finish stores the envelope; a retry with the same key replays it, even after the version moved", async () => {
    const id = await requestAt("submitted");
    const key = randomUUID();
    const args = { note: "first try" };
    const [fin] = await sql<{ env: Row; flow: string | null; note: string | null }>(
      `select s.env, current_setting('lg.mr_flow', true) as flow, current_setting('lg.mr_history_note', true) as note
         from (select private.mr_v2_finish($1, $2, $3::jsonb, $4::uuid, '{"ok":true}'::jsonb) as env
                 from (select set_config('lg.mr_flow', 'v2_info', true), set_config('lg.mr_history_note', 'x', true),
                              set_config('request.jwt.claims', $5, true)) as c
               offset 0) as s`,
      [id, RPC, JSON.stringify(args), key, claimsFor("admin")],
    );
    expect(fin.env).toEqual({ request_id: id, row_version: Number((await mr(id)).row_version), work_stage: "submitted", result: { ok: true } });
    expect(fin.flow).toBe("");
    expect(fin.note).toBe("");

    expectAccepted(await ops(id, `work_stage = 'reviewing'`));
    const replay = await begin("admin", id, "v2_triage", 1, key, args);
    expect(replay.error, replay.error?.message).toBeNull();
    expect(replay.rows[0].r).toEqual(fin.env);
    // The replay did not open a workflow action.
    expect(replay.rows[0].flow ?? "").toBe("");

    // Same key, different arguments: not a retry.
    expectRefused(await begin("admin", id, "v2_triage", 1, key, { note: "something else" }), "22023", /already used/);
    // Keys are per caller: another admin-visible caller with the same key starts fresh.
    const fresh = await begin("tenant", id, "v2_info", 1, key, args);
    expect(fresh.error, fresh.error?.message).toBeNull();
    expect(fresh.rows[0]).toEqual({ r: null, flow: "v2_info" });
  });

  test("[W2.0] mr_v2_event records the caller as actor", async () => {
    const id = await requestAt("submitted");
    const [e] = await sql<{ id: string }>(
      `select private.mr_v2_event($1, 'info_requested', 'operational', 'reviewing', 'reviewing') as id
         from (select set_config('request.jwt.claims', $2, true)) as c`,
      [id, claimsFor("landlord")],
    );
    const [row] = await sql<Row>(`select * from public."MaintenanceWorkflowEvents" where id = $1`, [Number(e.id)]);
    expect(row).toMatchObject({ request_id: id, event_type: "info_requested", actor_user_id: world.users.landlord.id, actor_role: "landlord" });
  });

  test("[W2.0] history notes and other shared text may not name an amount (MONEY_IN_TEXT)", async () => {
    const id = await requestAt("submitted");
    for (const text of ["Costs $250", "250$ quoted", "about 300 dollars", "1,200 USD", "50 bucks", "$ 40"]) {
      expectRefused(await sqlTry(`select private.mr_v2_assert_money_free($1)`, [text]), "22023", /cannot contain an amount/);
    }
    for (const text of ["Unit 2B, 3 visits", "Fixed in 45 minutes", "Replaced 2 valves", "Ref #4471"]) {
      expect((await sqlTry(`select private.mr_v2_assert_money_free($1)`, [text])).error, text).toBeNull();
    }
    expectRefused(await sqlTry(`select private.mr_v2_history_note($1, 'Approved at $300')`, [id]), "22023");
    const ok = await sqlTry(
      `select private.mr_v2_history_note($1, 'Office closed the request') from (select set_config('request.jwt.claims', $2, true)) as c`,
      [id, claimsFor("admin")],
    );
    expect(ok.error, ok.error?.message).toBeNull();
    const [h] = await sql<Row>(
      `select * from public."MaintenanceRequestStatusHistory" where maintenance_request_id = $1 order by id desc limit 1`,
      [id],
    );
    expect(h).toMatchObject({ from_status: "Open", to_status: "Open", note: "Office closed the request", changed_by_user_id: world.users.admin.id });
  });

  test("[W2.0] mr_v2_setting_bigint reads a setting and falls back on a missing or bad value", async () => {
    const read = async () =>
      Number((await sql<{ v: string }>(`select private.mr_v2_setting_bigint('maintenance_offer_ttl_hours', 24) as v`))[0].v);
    await setSetting("maintenance_offer_ttl_hours", null);
    expect(await read()).toBe(24);
    await setSetting("maintenance_offer_ttl_hours", "12");
    expect(await read()).toBe(12);
    await setSetting("maintenance_offer_ttl_hours", "soon");
    expect(await read()).toBe(24);
    await setSetting("maintenance_offer_ttl_hours", null);
  });

  test("[W2.0] API roles cannot call the helpers; the preview check is callable (policies use it)", async () => {
    const helpers = [
      "private.mr_v2_begin(bigint, text, text, jsonb, integer, uuid)",
      "private.mr_v2_finish(bigint, text, jsonb, uuid, jsonb)",
      "private.mr_v2_event(bigint, text, text, text, text, text, bigint, jsonb, text)",
      "private.mr_v2_history_note(bigint, text)",
      "private.mr_v2_assert_money_free(text)",
      "private.mr_v2_apply_flow(public.\"MaintenanceRequests\", public.\"MaintenanceRequests\", text)",
      "private.mr_v2_actor_role()",
    ];
    for (const fn of helpers) {
      for (const role of ["anon", "authenticated"]) {
        const [r] = await sql<{ ok: boolean }>(`select has_function_privilege($1, $2, 'execute') as ok`, [role, fn]);
        expect(r.ok, `${role} → ${fn}`).toBe(false);
      }
    }
    const [p] = await sql<{ ok: boolean }>(
      `select has_function_privilege('authenticated', 'private.has_open_offer_to_me(bigint)', 'execute') as ok`,
    );
    expect(p.ok).toBe(true);
  });
});
