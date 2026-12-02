# Tests

Automated checks for the portal, organised by requirement (R1–R8) and by
workflow, with a local dashboard that shows what passes and what needs fixing.

Nothing here talks to the live Supabase project. The suite runs against a local
emulator (`tests/emulator`) that carries the project's real schema, RLS policies
and triggers in an in-process Postgres — no Docker, no accounts, no network.

## Commands

| Command | What it does |
|---|---|
| `pnpm test:ui` | Open the dashboard at http://localhost:4600 — run suites with a button, watch the log, browse results |
| `pnpm test` | Everything vitest runs, in two groups (below): about 35 s |
| `pnpm test --project unit` | Only the tests that need no shared emulator (about 15 s). `--project db` runs the rest (about 20 s) |
| `pnpm test:browser` | Browser tests: the real UI in Chromium (Playwright, ~2 min) |
| `pnpm test:browser:phone` | The same browser tests at 390×844 with touch (Playwright project `phone`); not part of `test:browser` yet |
| `pnpm test:catalogue` / `test:migrations` | Just the `[CAT]` catalogue guards / the `[MIG]` migration-on-existing-data suite (both also run in `pnpm test`) |
| `pnpm test:concurrency` | `[CON]` races on a real Postgres: needs `DATABASE_URL` (skipped otherwise; CI job `concurrency (postgres 17)`) |
| `pnpm test:smoke` | Quick sign-in landing + read-only screen smoke for every role (`tests/smoke/`, ~1 min, three spec files at a time; `SMOKE_WORKERS=1` for one). `SMOKE_BASE_URL=<site>` points it at a deployed staging site instead of the emulator, one browser at a time |
| `pnpm test:all` | Everything, then writes `tests/.results/report.html` (a single file you can share) |
| `pnpm dev:local` | Run the portal at http://localhost:5198 against the emulator with demo data and one login per role |
| `pnpm typecheck:tests` | Type-check the test code |

First time only, for the browser tests: `pnpm exec playwright install chromium`.

## Two test groups

`pnpm test` runs two groups side by side (`vitest.config.ts`,
[ADR-0011](../docs/adr/0011-test-suite-speed.md)):

| Group | What is in it | How it runs |
|---|---|---|
| `db` | Tests that use the shared emulator: `requirements/`, `workflows/`, `harness/`, `catalogue/`, `concurrency/`, and any `*.db.test.ts` under `tests/unit/` or `src/` | One file at a time: they share one database |
| `unit` | Everything else: `unit/`, `src/**`, and `migrations/` (each of those builds its own database) | Files in parallel |

Rules that keep it that way:

- A test that uses `tests/support/harness.ts` (or the app's Supabase client against the
  emulator) goes in a `db` folder, or is named `*.db.test.ts`.
- The `unit` group is pointed at an address that cannot answer. A test filed there that
  reaches for the emulator fails on its first run with “Could not reach the test emulator”.
- A new test folder is added to exactly one of the two lists in `vitest.config.ts`. A
  folder in neither list silently stops running.

Timings, 2026-12-02, 4 cores, 1,640 tests in 105 files:

| | Before | After |
|---|---|---|
| `pnpm test` | 86 s | 35 s |
| `pnpm test:smoke` | 86 s | 57 s |

When `pnpm test` is back over 60 s, find the cause before adding workers: password
hashing in the emulator, per-file start-up, or the tests themselves
([plan](../docs/plans/test-suite-speed.md)).

### What to run, and when

A habit for people and agents. CI always runs everything.

| When | Run | Takes |
|---|---|---|
| While editing | The test file you are working on: `pnpm exec vitest run <path>` | seconds |
| After a change with no database or schema work | `pnpm test --project unit` | about 15 s |
| After a migration or a change to `src/client/lib/data.ts` | `pnpm test` | about 35 s |
| One requirement or workflow | `pnpm exec tsx tests/dashboard/run.ts data R4` | seconds |
| Before pushing | `pnpm test` | about 35 s |
| After changing screens or sign-in | `pnpm test:smoke`; `pnpm test:browser` for full flows | about 1 min; about 2 min |

## The dashboard

- **Needs fixing** — every failing check, grouped by requirement, with what the
  app or database actually answered (and a screenshot for browser checks).
- **Requirements** — one row per requirement with pass / fail / planned counts;
  open a row for the individual checks, or re-run just that requirement.
- **Workflows** — each workflow as ordered steps by person (Tenant, Admin,
  Worker), once against the data layer and once in the browser with screenshots.

A failing check is a finding about the app, not a broken test run. `test.todo`
entries show as "planned": written down, feature not built yet.

## Layout

```
tests/
  requirements.json     the list the dashboard shows (R1–R8, WF1–WF2)
  requirements/         one file per requirement — data layer + database rules
  workflows/            multi-person workflows, step by step, data layer
  e2e/                  the same workflows and key screens in a real browser
  unit/                 pure functions (mappers, helpers); `*.db.test.ts` here use the emulator
  harness/              [HAR] checks on the harness itself (personas, sqlAs)
  catalogue/            [CAT] catalog-driven guards + reviewed allow-lists (money-tables.json, …)
  migrations/           [MIG] createUpTo + a pre-migration world + the rest of the migrations
  concurrency/          [CON] parallel transactions on a real Postgres (DATABASE_URL)
  support/              helpers: sign in as a persona, reset data, ports
  emulator/             local Supabase: REST, Auth, Storage over in-process Postgres
    baseline/           emulator-only platform shim (pre-portal SQL is in supabase/migrations/)
    seed.ts             the standard test world and logins
  dashboard/            runner, local server and the dashboard page
```

## Adding a requirement or workflow

1. Add an entry to `tests/requirements.json` (`R9`, `WF3`, …).
2. Put the id in square brackets in a `describe` or `test` title:

   ```ts
   describe("[R9] Rent reminders", () => {
     test("a tenant is reminded three days before rent is due", async () => { … });
     test.todo("reminders stop once the charge is paid");   // planned, not built
   });
   ```

3. For a workflow, name each step `Person · what they do` — the dashboard turns
   those into the step list:

   ```ts
   describe("[WF3] Move-out", () => {
     test("Tenant · gives notice", …);
     test("Admin · schedules the inspection", …);
   });
   ```

That is all the wiring there is: the dashboard groups by the ids it finds in titles.

## Writing a check

```ts
import * as data from "@/lib/data";
import { clientFor, expectDenied, resetWorld, signInApp } from "../support/harness";

const world = await resetWorld();          // clean database + standard world

await signInApp("tenant");                 // the app's own client, as the tenant
const wo = await data.submitTenantMaintenanceRequest({ … });   // same code the screen calls

const worker = await clientFor("worker");  // a separate client, to ask the database directly
expectDenied(await worker.from("MaintenanceRequests").select().eq("id", wo.id));
```

Logins (password `Password123!`): `admin@`, `admin2@`, `worker@`, `worker2@`, `worker3@`,
`tenant@`, `tenant2@`, `landlord@`, `landlord2@`, `pending@` — all `@test.local`. See
`emulator/seed.ts`. `admin2` is seeded suspended (one approved admin by default):
`resetWorld({ secondAdmin: true })` or `approveSecondAdmin()` turns it on. Every
`Staff.services` is empty unless `resetWorld({ trades: true })` (then worker, worker2
and worker3 get disjoint `WORKER_TRADES`).

To ask the database something REST cannot express (joins, views; the emulator answers
`EMU001`), run raw SQL as a persona under RLS: `await sqlAs("tenant", "select … join …", [params])`
(or `sqlAs("anon", …)`; `{ rollback: true }` undoes writes).

## AuthZ / ledger regression coverage (WS-J)

Wave 2 locks in these suites on the PR #18 harness (prefer new assertions over
app changes):

| Area | Where | What it locks in |
|---|---|---|
| Payment ledger RPCs | `requirements/r7-permissions.test.ts` → **payment ledger RPCs** | `record_payment` / `delete_payment` status math, SUM-vs-drift heal, non-admin deny, anon EXECUTE deny (WS-S S2 #3), direct Payment DML deny, positive amount, waived cleared by payment |
| Maintenance photo isolation | `requirements/r4-maintenance-requests.test.ts` → **photo isolation** | Unassigned worker cannot see/upload; landlord read-only on owned requests; photo rows not rewritable |
| Status history append-only | same file → **status history** | Cross-tenant history isolation; prior rows never rewritten when status advances |
| Document visibility isolation | `requirements/r5-property-documents.test.ts` → **visibility isolation** | Tenant/landlord/staff storage + row ACL; other-property deny; pending sees nothing |

R6 in-app bell and messaging are covered by `requirements/r6-inbox-and-bell.test.ts`.
PR #136 email/push/preferences work lives in `requirements/r6-notifications.test.ts`,
`workflows/wf6-notifications.test.ts`, `e2e/notifications.spec.ts`, and unit files
under `tests/unit/notification-*.test.ts`. Contract tables skip until Agent A lands.
**Physical iPhone and Android lock-screen tests are a release gate** — they stay
`test.todo` / `test.fixme` and must not be marked complete from Chromium. Auth
`outbox()` is signup/recovery mail only; it is not product notification mail.

## How the emulator stays faithful

- On start it replays `tests/emulator/baseline/*.sql` (platform shim only) and then
  **every file in `supabase/migrations/`**, in order. Pre-portal setup scripts ship
  in `supabase/migrations/` so a fresh Supabase project can rebuild from the repo.
  A new migration is picked up automatically;
  one that does not apply cleanly fails the run with the file name.
- `baseline/` holds only the small shim for what Supabase provides out of the
  box (roles, `auth`, `storage`, default grants). Pre-portal setup SQL now lives
  in `supabase/migrations/` (same version stamps as live history). After replay,
  table grants and RLS flags match the live project.
- Requests run as the caller's database role with their JWT claims, so RLS,
  grants, CHECK constraints and triggers are enforced by Postgres itself.
- It implements the parts of PostgREST / Auth / Storage the app uses. If the app
  starts using something it does not know (for example embedded selects or `or`
  filters) it answers with error code `EMU001` rather than guessing — extend
  `emulator/rest.ts` when that happens.
- Passwords are hashed at a deliberately low cost (`SCRYPT_COST` in `emulator/auth.ts`),
  because a run signs in over a thousand times. It is a test double: never copy it into
  application code.
- It is not a substitute for a final check against a real Supabase project
  before a release; it is what makes every other day fast and safe.
