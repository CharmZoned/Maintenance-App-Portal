/**
 * A "pre-migration world": legacy maintenance data in every shape production
 * already holds, written straight into a database that is part-way through
 * its migration history (EmulatorDb.createUpTo). Apply the remaining
 * migrations on top, then check the data survived and still works.
 *
 * Reusable for any expand migration that must cope with existing rows (W0
 * today; the W1 v2 backfill at integration). It only writes LEGACY columns,
 * the ones that exist from 20261124093000 (visit arrival window) onward:
 *   - every legacy status: Open, Scheduled, In Progress, On Hold, Closed;
 *   - priced (worker + landlord price rows), landlord-only priced and unpriced;
 *   - pooled (offered, unassigned), accepted from the pool, released back;
 *   - assigned directly by the office, and reassigned A -> B;
 *   - closed with each tenant fix response (confirmed / not_fixed);
 *   - a property-level request (no unit);
 *   - tenant-visible and internal comments by tenants, the office and workers,
 *     written in known eras (before / during / after each worker's hold);
 *   - photos, including the pre-C1 duplicate: a second row naming another
 *     user's storage path;
 *   - a lease with rent charges and payments.
 *
 * Writes run as the database owner (the SQL editor), with timestamps placed in
 * the past and each status-history row stamped to match, the way
 * tests/emulator/seed.ts writes the demo world. The `expect` block records
 * what the data means, so tests can assert against ground truth rather than
 * re-deriving it.
 */
import { seedWorld, type SeedAuth, type SeedDb, type World } from "../emulator/seed";

export type LegacyRequestKey =
  | "openNew"
  | "openPriced"
  | "pooled"
  | "released"
  | "scheduled"
  | "inProgress"
  | "reassigned"
  | "onHold"
  | "closedConfirmed"
  | "closedNotFixed"
  | "propertyLevel";

export type LegacyCommentKey =
  | "tenantAsk"
  | "pooledOfficeNote"
  | "releasedOfficeNoteSamEra"
  | "releasedSamNote"
  | "releasedSamReason"
  | "scheduledOfficeNoteBeforeAccept"
  | "scheduledOfficeNoteAfterAccept"
  | "inProgressOfficeNote"
  | "inProgressRileyNote"
  | "reassignedOfficeNoteSamEra"
  | "reassignedSamNote"
  | "reassignedOfficeNoteRileyEra"
  | "reassignedRileyNote"
  | "closedTenantThanks";

/** Who may read an internal comment once the W0 audience rules apply: a worker persona, or the office only. */
export type Audience = "worker" | "worker2" | "office";

export interface PreMigrationWorld {
  world: World;
  requests: Record<LegacyRequestKey, number>;
  comments: Record<LegacyCommentKey, number>;
  photos: {
    /** The tenant's original photo on `scheduled`. */
    original: number;
    /** A later row by the assigned worker naming the same storage path (pre-C1 duplicate). */
    duplicate: number;
    storagePath: string;
  };
  rent: { leaseId: number; chargeIds: number[] };
  /** Ground truth for the W0 D6 audience correction: who may read each internal comment. */
  expect: {
    internalAudience: Partial<Record<LegacyCommentKey, Audience>>;
  };
}

type Person = { userId: string; role: "admin" | "tenant" | "maintenance"; staffId?: number; tenantId?: number };

const num = (r: { id: string | number }) => Number(r.id);

async function one<T>(db: SeedDb, query: string, params: unknown[] = []): Promise<T> {
  return (await db.admin<T>(query, params))[0];
}

/**
 * Build the legacy world. `db` and `auth` are the same small interfaces the
 * seed uses (an EmulatorDb plus an AuthApi on it, or a real Postgres client).
 */
export async function buildPreMigrationWorld(db: SeedDb, auth: SeedAuth): Promise<PreMigrationWorld> {
  const world = await seedWorld(db, auth, { trades: true });
  const { users, staff, tenants, units } = world;
  const admin: Person = { userId: users.admin.id, role: "admin" };
  const sam: Person = { userId: users.worker.id, role: "maintenance", staffId: staff.worker.id };
  const riley: Person = { userId: users.worker2.id, role: "maintenance", staffId: staff.worker2.id };
  const tina: Person = { userId: users.tenant.id, role: "tenant", tenantId: tenants.tenant.id };
  const tom: Person = { userId: users.tenant2.id, role: "tenant", tenantId: tenants.tenant2.id };

  /** Give the newest status-history row of a request its time and author. */
  const stamp = (requestId: number, at: string, by?: Person) =>
    db.admin(
      `update public."MaintenanceRequestStatusHistory" as h
          set created_at = now() + $2::interval,
              changed_by_user_id = coalesce($3::uuid, h.changed_by_user_id),
              changed_by_role = coalesce($4::text::public.app_role, h.changed_by_role)
        where h.id = (select max(latest.id) from public."MaintenanceRequestStatusHistory" as latest
                       where latest.maintenance_request_id = $1)`,
      [requestId, at, by?.userId ?? null, by?.role ?? null],
    );

  const report = async (r: {
    unit?: number;
    property?: number;
    by: Person;
    title: string;
    category: string;
    at: string;
  }) => {
    const id = num(
      await one(
        db,
        `insert into public."MaintenanceRequests"
           (unit_id, property_id, submitted_by_tenant_id, title, description, category, permission_to_enter, created_at)
         values ($1, $2, $3, $4, 'Reported before the migration.', $5, true, now() + $6::interval)
         returning id`,
        [r.unit ?? null, r.property ?? (r.unit ? null : world.property.id), r.by.tenantId ?? null, r.title, r.category, r.at],
      ),
    );
    await stamp(id, r.at, r.by);
    return id;
  };

  /** Apply `set` (SQL assignments, $1 = id, $2 = at) and stamp the history row it wrote. */
  const move = async (id: number, set: string, at: string, by: Person, params: unknown[] = []) => {
    // `$2::interval is not null` keeps $2 typed when `set` does not use it.
    await db.admin(`update public."MaintenanceRequests" set ${set} where id = $1 and $2::interval is not null`, [
      id,
      at,
      ...params,
    ]);
    await stamp(id, at, by);
  };

  const prices = async (id: number, worker: number, landlord: number) => {
    await db.admin(`insert into public."MaintenanceRequestWorkerPrices" (maintenance_request_id, amount) values ($1, $2)`, [
      id,
      worker,
    ]);
    await db.admin(
      `insert into public."MaintenanceRequestLandlordPrices" (maintenance_request_id, amount) values ($1, $2)`,
      [id, landlord],
    );
  };

  const say = async (id: number, by: Person, at: string, body: string, visibility: "internal" | "tenant_visible") =>
    num(
      await one(
        db,
        `insert into public."MaintenanceRequestComments"
           (maintenance_request_id, author_user_id, author_role, author_staff_id, author_tenant_id, body, visibility, created_at)
         values ($1, $2, $3::text::public.app_role, $4, $5, $6, $7, now() + $8::interval)
         returning id`,
        [id, by.userId, by.role, by.staffId ?? null, by.tenantId ?? null, body, visibility, at],
      ),
    );

  const photo = async (id: number, by: Person, path: string, at: string) => {
    const row = num(
      await one(
        db,
        `insert into public."MaintenanceRequestPhotos"
           (maintenance_request_id, storage_path, uploaded_by_role, uploaded_by_user_id, caption, created_at)
         values ($1, $2, $3::text::public.app_role, $4, 'legacy photo', now() + $5::interval)
         returning id`,
        [id, path, by.role === "maintenance" ? "maintenance" : "tenant", by.userId, at],
      ),
    );
    await db.admin(
      `insert into storage.objects (bucket_id, name, owner, owner_id)
       values ('maintenance-photos', $1, $2::uuid, $2::uuid::text) on conflict (bucket_id, name) do nothing`,
      [path, by.userId],
    );
    return row;
  };

  const visit = (day: string) =>
    `scheduled_for = date_trunc('day', now() + ${day}::interval) + interval '9 hours',
     scheduled_end_at = date_trunc('day', now() + ${day}::interval) + interval '12 hours'`;

  // ── Open, never looked at ─────────────────────────────────────────
  const openNew = await report({ unit: units.a.id, by: tina, title: "Hall light flickers", category: "Electrical", at: "-30 hours" });
  const tenantAsk = await say(openNew, tina, "-29 hours", "It is worse at night.", "tenant_visible");
  await photo(openNew, tina, `${openNew}/hall-light.png`, "-30 hours");

  // ── Open, priced by the office, not pushed ────────────────────────
  const openPriced = await report({ unit: units.b.id, by: tom, title: "Cupboard hinge loose", category: "General repair", at: "-3 days" });
  await prices(openPriced, 40, 65);

  // ── Pooled: offered to workers, nobody has taken it ───────────────
  const pooled = await report({ unit: units.a.id, by: tina, title: "Bath tap drips", category: "Plumbing", at: "-4 days" });
  await prices(pooled, 120, 175);
  await move(
    pooled,
    `offered_at = now() + $2::interval, offered_by_user_id = $3, ${visit("'+2 days'")}`,
    "-3 days",
    admin,
    [admin.userId],
  );
  const pooledOfficeNote = await say(pooled, admin, "-2 days", "Gate code is 4471.", "internal");

  // ── Released: Sam accepted from the pool, then handed it back ─────
  const released = await report({ unit: units.b.id, by: tom, title: "Shower drain slow", category: "Plumbing", at: "-8 days" });
  await prices(released, 90, 140);
  await move(released, `offered_at = now() + $2::interval, offered_by_user_id = $3, ${visit("'+1 days'")}`, "-7 days", admin, [
    admin.userId,
  ]);
  await move(
    released,
    `status = 'Scheduled', assigned_staff_id = $3, accepted_at = now() + $2::interval`,
    "-6 days",
    sam,
    [sam.staffId],
  );
  const releasedOfficeNoteSamEra = await say(released, admin, "-5 days", "Sam: you get $90 for this one.", "internal");
  const releasedSamNote = await say(released, sam, "-5 days +1 hours", "Need a drain snake, will come back.", "internal");
  await move(
    released,
    `status = 'Open', assigned_staff_id = null, accepted_at = null,
     released_at = now() + $2::interval, released_by_staff_id = $3`,
    "-4 days",
    sam,
    [sam.staffId],
  );
  const releasedSamReason = await say(released, sam, "-4 days", "Released: no time this week.", "internal");

  // ── Scheduled: accepted from the pool by Sam ──────────────────────
  const scheduled = await report({ unit: units.a.id, by: tina, title: "Kitchen sink clogged", category: "Plumbing", at: "-4 days" });
  await prices(scheduled, 110, 160);
  const original = await photo(scheduled, tina, `${scheduled}/sink.png`, "-4 days");
  await move(scheduled, `offered_at = now() + $2::interval, offered_by_user_id = $3, ${visit("'+1 days'")}`, "-3 days", admin, [
    admin.userId,
  ]);
  const scheduledOfficeNoteBeforeAccept = await say(scheduled, admin, "-2 days -12 hours", "Pool note: bring a plunger.", "internal");
  await move(
    scheduled,
    `status = 'Scheduled', assigned_staff_id = $3, accepted_at = now() + $2::interval`,
    "-2 days",
    sam,
    [sam.staffId],
  );
  const scheduledOfficeNoteAfterAccept = await say(scheduled, admin, "-1 days", "Tenant works late; go after 5pm.", "internal");
  // Pre-C1: the assigned worker's own row naming the tenant's file.
  const duplicate = num(
    await one(
      db,
      `insert into public."MaintenanceRequestPhotos"
         (maintenance_request_id, storage_path, uploaded_by_role, uploaded_by_user_id, caption, created_at)
       values ($1, $2, 'maintenance', $3, 'same file, second row', now() - interval '20 hours')
       returning id`,
      [scheduled, `${scheduled}/sink.png`, sam.userId],
    ),
  );

  // ── In Progress: the office assigned Riley directly ───────────────
  const inProgress = await report({ unit: units.b.id, by: tom, title: "Radiator cold", category: "Heating / AC", at: "-5 days" });
  await prices(inProgress, 200, 280);
  await move(inProgress, `status = 'Scheduled', assigned_staff_id = $3, ${visit("'-1 days'")}`, "-3 days", admin, [riley.staffId]);
  const inProgressOfficeNote = await say(inProgress, admin, "-2 days", "Riley: the valve key is under the sink.", "internal");
  await move(inProgress, `status = 'In Progress', started_at = now() + $2::interval`, "-1 days", riley);
  const inProgressRileyNote = await say(inProgress, riley, "-20 hours", "Valve seized, ordering a part.", "internal");

  // ── Reassigned: Sam had it, the office moved it to Riley ──────────
  const reassigned = await report({ unit: units.a.id, by: tina, title: "Dishwasher leaks", category: "Appliance", at: "-12 days" });
  await prices(reassigned, 150, 210);
  await move(reassigned, `status = 'Scheduled', assigned_staff_id = $3, ${visit("'-9 days'")}`, "-10 days", admin, [sam.staffId]);
  const reassignedOfficeNoteSamEra = await say(reassigned, admin, "-9 days", "Sam gets $150 for this.", "internal");
  const reassignedSamNote = await say(reassigned, sam, "-9 days +2 hours", "Seal is perished; need a new one.", "internal");
  // Direct reassignment: same status, so no status-history row.
  await db.admin(`update public."MaintenanceRequests" set assigned_staff_id = $2 where id = $1`, [reassigned, riley.staffId]);
  const reassignedOfficeNoteRileyEra = await say(reassigned, admin, "-7 days", "Riley, over to you.", "internal");
  const reassignedRileyNote = await say(reassigned, riley, "-6 days", "Will fit the seal Friday.", "internal");

  // ── On Hold: Sam started, waiting on a part ───────────────────────
  const onHold = await report({ unit: units.b.id, by: tom, title: "Window latch cracked", category: "Windows", at: "-9 days" });
  await prices(onHold, 70, 105);
  await move(onHold, `status = 'Scheduled', assigned_staff_id = $3, ${visit("'-6 days'")}`, "-8 days", admin, [sam.staffId]);
  await move(onHold, `status = 'In Progress', started_at = now() + $2::interval`, "-6 days", sam);
  await move(
    onHold,
    `status = 'On Hold', hold_reason = 'Waiting on a latch.', next_follow_up_date = current_date + 3`,
    "-5 days",
    sam,
  );

  // ── Closed, tenant confirmed the fix ──────────────────────────────
  const closedConfirmed = await report({ unit: units.a.id, by: tina, title: "Disposal jammed", category: "Appliance", at: "-20 days" });
  await prices(closedConfirmed, 85, 120);
  await move(closedConfirmed, `status = 'Scheduled', assigned_staff_id = $3, ${visit("'-18 days'")}`, "-19 days", admin, [
    sam.staffId,
  ]);
  await move(closedConfirmed, `status = 'In Progress', started_at = now() + $2::interval`, "-18 days", sam);
  await photo(closedConfirmed, sam, `${closedConfirmed}/fixed.png`, "-18 days +1 hours");
  await move(
    closedConfirmed,
    `status = 'Closed', closed_at = now() + $2::interval, resolution_notes = 'Cleared a bottle cap.'`,
    "-18 days +2 hours",
    sam,
  );
  await db.admin(
    `update public."MaintenanceRequests"
        set tenant_fix_response = 'confirmed', tenant_fix_responded_at = now() - interval '17 days', tenant_fix_note = 'Works, thanks!'
      where id = $1`,
    [closedConfirmed],
  );
  const closedTenantThanks = await say(closedConfirmed, tina, "-17 days", "Thank you!", "tenant_visible");

  // ── Closed, tenant says it is not fixed ───────────────────────────
  const closedNotFixed = await report({ unit: units.b.id, by: tom, title: "Outlet dead", category: "Electrical", at: "-15 days" });
  await move(closedNotFixed, `status = 'Scheduled', assigned_staff_id = $3, ${visit("'-13 days'")}`, "-14 days", admin, [
    riley.staffId,
  ]);
  await move(closedNotFixed, `status = 'In Progress', started_at = now() + $2::interval`, "-13 days", riley);
  await photo(closedNotFixed, riley, `${closedNotFixed}/outlet.png`, "-13 days +1 hours");
  await move(
    closedNotFixed,
    `status = 'Closed', closed_at = now() + $2::interval, resolution_notes = 'Reset the breaker.'`,
    "-13 days +2 hours",
    riley,
  );
  await db.admin(
    `update public."MaintenanceRequests"
        set tenant_fix_response = 'not_fixed', tenant_fix_responded_at = now() - interval '12 days',
            tenant_fix_note = 'Still dead after a day.'
      where id = $1`,
    [closedNotFixed],
  );

  // Billed to the landlord, but the worker's pay was never recorded
  // (a landlord-only legacy price: the backfill must not invent a $0 cost).
  await db.admin(
    `insert into public."MaintenanceRequestLandlordPrices" (maintenance_request_id, amount) values ($1, $2)`,
    [closedNotFixed, 95.5],
  );

  // ── Property-level (no unit), raised by the office ────────────────
  const propertyLevel = await report({ property: world.property.id, by: admin, title: "Hallway carpet torn", category: "Other", at: "-2 days" });

  // ── Rent: one lease, two charges, payments through the legacy RPC ─
  const leaseId = num(
    await one(
      db,
      `insert into public."Leases" (unit_id, primary_tenant_id, start_date, end_date, monthly_rent, deposit, rent_due_day, late_fee, status)
       values ($1, $2, current_date - 60, current_date + 300, 1450, 1450, 1, 50, 'active') returning id`,
      [units.a.id, tenants.tenant.id],
    ),
  );
  await db.admin(`insert into public."LeaseTenants" (lease_id, tenant_id) values ($1, $2)`, [leaseId, tenants.tenant.id]);
  const chargeIds: number[] = [];
  for (const monthsAgo of [1, 0]) {
    chargeIds.push(
      num(
        await one(
          db,
          `insert into public."RentCharges" (lease_id, period, due_date, amount, amount_paid, status)
           values ($1, to_char(date_trunc('month', now()) - make_interval(months => $2), 'YYYY-MM'),
                   (date_trunc('month', now()) - make_interval(months => $2))::date, 1450, 0,
                   private.rent_charge_status_for_paid(1450::numeric, 0::numeric,
                     (date_trunc('month', now()) - make_interval(months => $2))::date))
           returning id`,
          [leaseId, monthsAgo],
        ),
      ),
    );
  }
  const pay = (chargeId: number, amount: number, reference: string) =>
    db.admin(
      `select case when set_config('request.jwt.claims', $4, true) is not null
                   then (public.record_payment($1, $2, 'ach', $3)).id end`,
      [chargeId, amount, reference, JSON.stringify({ sub: admin.userId, role: "authenticated" })],
    );
  await pay(chargeIds[0], 1450, "ACH-1");
  await pay(chargeIds[1], 700, "ACH-2");

  return {
    world,
    requests: {
      openNew,
      openPriced,
      pooled,
      released,
      scheduled,
      inProgress,
      reassigned,
      onHold,
      closedConfirmed,
      closedNotFixed,
      propertyLevel,
    },
    comments: {
      tenantAsk,
      pooledOfficeNote,
      releasedOfficeNoteSamEra,
      releasedSamNote,
      releasedSamReason,
      scheduledOfficeNoteBeforeAccept,
      scheduledOfficeNoteAfterAccept,
      inProgressOfficeNote,
      inProgressRileyNote,
      reassignedOfficeNoteSamEra,
      reassignedSamNote,
      reassignedOfficeNoteRileyEra,
      reassignedRileyNote,
      closedTenantThanks,
    },
    photos: { original, duplicate, storagePath: `${scheduled}/sink.png` },
    rent: { leaseId, chargeIds },
    expect: {
      internalAudience: {
        // Nobody holds the job: office only.
        pooledOfficeNote: "office",
        releasedOfficeNoteSamEra: "office",
        // A worker's own notes stay theirs.
        releasedSamNote: "worker",
        releasedSamReason: "worker",
        reassignedSamNote: "worker",
        inProgressRileyNote: "worker2",
        reassignedRileyNote: "worker2",
        // Written while the job was in the pool, before Sam took it.
        scheduledOfficeNoteBeforeAccept: "office",
        // Provably written during the current assignee's hold.
        scheduledOfficeNoteAfterAccept: "worker",
        inProgressOfficeNote: "worker2",
        // M1: Sam's era must never pass to Riley. The Riley-era note cannot be
        // proven (no status move marks the reassignment, and Sam wrote since
        // the hold began), so it is office-only too: conservative by design.
        reassignedOfficeNoteSamEra: "office",
        reassignedOfficeNoteRileyEra: "office",
      },
    },
  };
}
