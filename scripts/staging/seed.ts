/**
 * Reset staging data: wipe the STAGING Supabase database and re-seed the demo
 * world (docs/adr/0007-staging-data-and-seeding.md). Run by the "Reset staging
 * data" workflow, or by hand with `pnpm staging:seed`.
 *
 * Input is environment variables only - no arguments, no files:
 *
 *   STAGING_SUPABASE_URL      Project URL, exactly https://<ref>.supabase.co
 *   STAGING_SERVICE_ROLE_KEY  service_role (or secret) API key
 *   STAGING_DB_URL            Postgres connection string. Use the SESSION POOLER
 *                             string (postgres.<ref>@...pooler.supabase.com:5432):
 *                             GitHub's runners are IPv4-only and the direct host
 *                             is IPv6. The direct string also works where IPv6 does.
 *   STAGING_DEMO_PASSWORD     password for every demo login, 16+ characters
 *   CONFIRM_STAGING_REF       the staging project ref, typed by whoever runs this
 *   STAGING_ANON_KEY          optional: publishable/anon key; enables the sign-in check
 *   STAGING_DB_CA_CERT        optional: Supabase CA certificate (PEM); verifies the
 *                             database server's certificate instead of only encrypting
 *
 * It cannot run against production: scripts/staging/guard.ts refuses before any
 * connection is opened. None of the values above is ever printed.
 */
import { pathToFileURL } from "node:url";
import { demoStorageFiles } from "../../tests/emulator/demo-files";
import { seedListingFixtures } from "../../tests/emulator/listing-fixtures";
import { seedWorld } from "../../tests/emulator/seed";
import { countRows, openDatabase, resetDatabase, seedDbOver, type Queryable } from "./database";
import { checkStagingTarget, createRedactor, describeDbTarget, PRODUCTION_PROJECT_REF, STAGING_PROJECT_REF, type StagingEnv } from "./guard";
import {
  assertAdminAccess,
  emptyStorageBuckets,
  seedAuthOver,
  statelessClient,
  uploadDemoFiles,
  verifySignIns,
} from "./supabase";

function table(rows: string[][]): string {
  const widths = rows[0].map((_, column) => Math.max(...rows.map((row) => row[column].length)));
  return rows.map((row) => "  " + row.map((cell, column) => cell.padEnd(widths[column])).join("  ").trimEnd()).join("\n");
}

export interface LandlordDemoCheck {
  check: string;
  ok: boolean;
  detail: string;
}

/**
 * The landlord wave's demo pieces (docs/landlord-wave-plan.md, LG-Q), read back
 * from the seeded database: the landlord's office thread with a message about a
 * request, a common-area request the landlord filed, and an on-hold request
 * that says what it is waiting on. The acceptance demo script walks these.
 */
export async function checkLandlordDemo(client: Queryable): Promise<LandlordDemoCheck[]> {
  const first = async (sql: string): Promise<Record<string, unknown>> => {
    const result = await client.query(sql);
    return ((result.rows ?? [])[0] ?? {}) as Record<string, unknown>;
  };
  const landlordThread = await first(
    `select count(m.*)::int as messages, count(m.request_id)::int as linked
       from public."OfficeMessages" m
       join public.user_roles r on r.user_id = m.thread_user_id and r.role = 'landlord'`,
  );
  const commonArea = await first(
    `select count(*)::int as n from public."MaintenanceRequests"
      where submitted_by_landlord_id is not null and unit_id is null and property_id is not null`,
  );
  const onHold = await first(
    `select count(*)::int as n from public."MaintenanceRequests"
      where status = 'On Hold' and coalesce(btrim(hold_reason), '') <> ''`,
  );
  const n = (v: unknown) => Number(v ?? 0);
  return [
    {
      check: "landlord office thread",
      ok: n(landlordThread.messages) >= 3 && n(landlordThread.linked) >= 1,
      detail: `${n(landlordThread.messages)} message(s), ${n(landlordThread.linked)} about a request`,
    },
    {
      check: "landlord-filed common-area request",
      ok: n(commonArea.n) >= 1,
      detail: `${n(commonArea.n)} request(s)`,
    },
    { check: "on-hold request with a reason", ok: n(onHold.n) >= 1, detail: `${n(onHold.n)} request(s)` },
  ];
}

function messageOf(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  const extra = error as Error & { code?: string; detail?: string; hint?: string };
  return [error.message, extra.code && `code ${extra.code}`, extra.detail, extra.hint].filter(Boolean).join(" | ");
}

function secretsIn(env: StagingEnv): Array<string | undefined> {
  return [env.STAGING_SERVICE_ROLE_KEY, env.STAGING_DB_URL, env.STAGING_DEMO_PASSWORD, env.STAGING_ANON_KEY];
}

export async function main(env: StagingEnv): Promise<number> {
  // Everything printed goes through `say`, which blanks the secret values.
  const secrets = secretsIn(env);
  let redact = createRedactor(secrets);
  const say = (line = "") => console.log(redact(line));

  // 1. Production guard. Pure; nothing has been contacted yet.
  const guard = checkStagingTarget(env);
  if (!guard.ok) {
    say("Refusing to run:");
    for (const problem of guard.errors) say(`  - ${problem}`);
    return 1;
  }
  const target = guard.target;
  if (target.ref === PRODUCTION_PROJECT_REF || target.ref !== STAGING_PROJECT_REF) {
    say("Refusing to run: the target is not the staging project.");
    return 1;
  }
  redact = createRedactor([...secrets, target.db.password, target.serviceRoleKey, target.anonKey]);

  say(`Target project ref: ${target.ref} (confirmed)`);
  say(`Database: ${describeDbTarget(target.db)}`);
  say(`TLS: on, server certificate ${target.dbCaCert ? "verified against the supplied CA" : "not verified (no STAGING_DB_CA_CERT)"}`);

  const admin = statelessClient(target.apiUrl, target.serviceRoleKey);
  let failed = false;
  let stage = "connect to the database";
  let state: "untouched" | "storage emptied" | "wiped" | "seeded" = "untouched";
  let db: Awaited<ReturnType<typeof openDatabase>> | undefined;

  try {
    db = await openDatabase(target.db, target.dbCaCert);

    // Everything the seed needs must work before anything is removed.
    stage = "check the service-role key";
    await assertAdminAccess(admin);

    // 2. Storage first. Uploaded files belong to logins, so they must be gone
    //    before auth.users is deleted; and a file whose row is gone could never
    //    be reached again. Any bucket that does not empty stops the reset here,
    //    before the database is touched.
    stage = "empty the storage buckets";
    say("\nResetting ...");
    const buckets = await emptyStorageBuckets(admin);
    for (const bucket of buckets) {
      say(`  storage ${bucket.bucket}: ${bucket.emptied ? "emptied" : `NOT emptied - ${bucket.detail}`}`);
    }
    state = "storage emptied";
    if (buckets.some((bucket) => !bucket.emptied)) {
      throw new Error("not every storage bucket could be emptied, so the database was left as it was.");
    }

    // 3. Wipe: the portal's tables (schemas public and private) and auth.users,
    //    one transaction. It re-checks that storage.objects is empty and refuses otherwise.
    stage = "reset the database";
    const reset = await resetDatabase(db);
    state = "wiped";
    say(`  truncated ${reset.tables.length} tables, restarted ${reset.sequences.length} sequence(s)`);
    say(`  deleted ${reset.usersDeleted} auth user(s)`);

    // 4. Seed the demo world, with logins already email-confirmed.
    stage = "seed the demo world";
    say("\nSeeding the demo world ...");
    const world = await seedWorld(seedDbOver(db), seedAuthOver(admin), { password: target.demoPassword, demo: true });
    state = "seeded";
    say(`  created ${Object.keys(world.users).length} logins`);
    // Synthetic, clearly labeled homes for website listing publishing; not test
    // data, so the feed's production filters apply (tests/emulator/listing-fixtures.ts).
    await seedListingFixtures(seedDbOver(db), world);
    say("  added the listing test homes (ready vacancy, turnover vacancy, occupied control)");

    // 5. The committed demo files behind every seeded storage row (photos and
    //    documents; tests/emulator/demo-files.ts), so the photo strips and
    //    Download work. Each is read back after upload; any file that is not
    //    stored exactly fails the reset.
    stage = "upload the demo files";
    if (!world.demo) throw new Error("the seed returned no demo extras, so there is nothing to upload.");
    const files = demoStorageFiles(world.demo);
    const uploads = await uploadDemoFiles(admin, files);
    for (const bucket of [...new Set(uploads.map((u) => u.bucket))]) {
      const inBucket = uploads.filter((u) => u.bucket === bucket);
      say(`  storage ${bucket}: ${inBucket.filter((u) => u.ok).length} of ${inBucket.length} file(s) uploaded and verified`);
    }
    const notStored = uploads.filter((u) => !u.ok);
    for (const upload of notStored) say(`  NOT stored ${upload.bucket}/${upload.path}: ${upload.detail}`);
    if (notStored.length > 0) {
      throw new Error(`${notStored.length} of ${uploads.length} demo file(s) were not stored (listed above).`);
    }

    // 6. Report.
    stage = "count rows";
    const counts = await countRows(db);
    say("\nRow counts:");
    say(table([["table", "rows"], ...counts.map((c) => [c.table, String(c.rows)])]));

    stage = "check the landlord demo";
    say("\nLandlord demo:");
    const landlordDemo = await checkLandlordDemo(db);
    say(table([["check", "result"], ...landlordDemo.map((c) => [c.check, `${c.ok ? "ok" : "MISSING"} - ${c.detail}`])]));
    if (landlordDemo.some((c) => !c.ok)) failed = true;

    stage = "verify the demo sign-ins";
    say("\nSign-in check:");
    if (!target.anonKey) {
      say("  skipped - STAGING_ANON_KEY is not set, so the four demo logins were not tested.");
    } else {
      const checks = await verifySignIns(target.apiUrl, target.anonKey, target.demoPassword);
      say(table([["persona", "email", "result"], ...checks.map((c) => [c.persona, c.email, `${c.ok ? "ok" : "FAILED"} - ${c.detail}`])]));
      if (checks.some((c) => !c.ok)) {
        failed = true;
        say("\nThe data was seeded, but not every demo login works as expected.");
      }
    }
  } catch (error) {
    failed = true;
    say(`\nFAILED while trying to ${stage}: ${messageOf(error)}`);
    if (state === "untouched") say("Nothing was changed.");
    if (state === "storage emptied") {
      say("Stored files were removed; the database and logins were not changed. Fix the cause and run this again.");
    }
    if (state === "wiped") {
      say("Staging has been wiped and is only partly seeded. Fix the cause and run this again - it is safe to repeat.");
    }
    if (state === "seeded") {
      say("The data was seeded, but the steps after it did not all complete (see above). Fix the cause and run this again - it is safe to repeat.");
    }
  } finally {
    await db?.end().catch(() => undefined);
  }

  say(failed ? "\nReset staging data: FAILED" : "\nReset staging data: done");
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const env = process.env as StagingEnv;
  main(env).then(
    (code) => process.exit(code),
    (error) => {
      console.error(`Reset staging data: FAILED - ${createRedactor(secretsIn(env))(messageOf(error))}`);
      process.exit(1);
    },
  );
}
