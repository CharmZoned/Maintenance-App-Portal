# Test suite speed plan

**Decision record:** [ADR-0011](../adr/0011-test-suite-speed.md) (Proposed)
**Base:** `staging` at `39adde1`, measured 2026-12-02 on a 4-core machine
**Status:** not started — waiting on the ADR

## Goal

Same tests, less waiting. No test is removed, skipped or weakened.

| | Today | After step 1 | After step 2 (deferred) |
|---|---|---|---|
| `pnpm test` | 64 s | about 26 s | about 19 s |
| `pnpm test:smoke` | 88 s | about 53 s | — |
| CI run, start to finish | about 2 min | a little over 1 min (estimate) | — |

The first two rows were measured with prototypes kept outside the repository. The CI row
is an estimate until step 1 runs there.

## What the measurements showed

`pnpm test` spends its 64 s in three roughly equal parts:

1. **About 22 s hashing passwords.** The emulator's `hashPassword` and `checkPassword`
   (`tests/emulator/auth.ts`) call `scryptSync` at its default cost: 27 ms a call, 813
   calls a run. At a low cost the same calls total 1.3 s.
2. **About 22 s starting 93 test files one after another.** `fileParallelism: false` in
   `vitest.config.ts` applies to every file, but only 24 files use the emulator. The other
   69 files (848 tests) finish in 11 s when run in parallel.
3. **About 20 s of real work.** Queries, plus about two dozen database resets at about
   0.26 s each.

Other figures:

| Measurement | Result |
|---|---|
| Emulator start (91 migrations into PGlite) | 1.5 s |
| Database tests, one worker, default hashing | 41 s |
| Database tests, one worker, cheap hashing | 21 s |
| Database tests, cheap hashing, an emulator per worker, 2 / 4 workers | 13 s / 11 s |
| Memory per emulator process | about 500 MB |
| Smoke suite on 4 workers, by file / fully parallel | 53 s / 43 s |
| `pnpm test:browser` with cheap hashing | 122 s (125 s without) |

## Step 1 — remove the waste

One pull request into `staging`. Test tooling only; no application code.

### 1.1 Cheap password hashing in the emulator

- In `tests/emulator/auth.ts`, pass a low cost to both `scryptSync` calls (for example
  `{ N: 1024 }`), from one shared constant so hashing and checking cannot drift apart.
- Add a comment: this is a test double; do not copy into application code.
- Safe because hashes are created and checked inside one in-memory emulator process and
  nothing is stored between runs.

### 1.2 Two test groups in one command

- Turn `vitest.config.ts` into two projects, still run by `pnpm test`:
  - **`unit`** — `tests/unit/**` and `src/**`, no emulator, files in parallel.
  - **`db`** — `tests/requirements/**`, `tests/workflows/**`, and the emulator-backed
    tests now in `tests/unit/`; emulator started once; one file at a time.
- Three files in `tests/unit/` use the emulator: `demo-files-emulator.test.ts`,
  `request-page-data.test.ts`, and one `describe` block in `admin-dashboard.test.ts`
  (“loading from the portal database”). Rename the first two to `*.db.test.ts` and move
  that one block into `admin-dashboard.db.test.ts`. The `db` project then includes
  `tests/unit/**/*.db.test.ts` and the `unit` project excludes it.
- Give the `unit` project a Supabase URL that cannot answer (for example
  `http://127.0.0.1:9`). A test filed in the wrong group then fails immediately instead of
  passing by accident.
- **Known trap:** in vitest 3.2.4, `fileParallelism: false` on one project is not honoured
  when another project runs in parallel. The database files then collide on the shared
  database (76 and 101 failures in two prototype runs). Pin the `db` project to one worker with
  `poolOptions: { forks: { singleFork: true } }`. That configuration passed all 1,390
  tests three runs in a row at about 26 s.
- The dashboard runner (`tests/dashboard/run.ts`) needs no change. It runs one vitest
  command and reads one JSON file; the prototype's JSON still listed all 93 files and
  1,400 tests. Its tag filter (`-t`) works across both projects.

### 1.3 Smoke suite on several workers

- In `playwright.smoke.config.ts`, use several workers when running against the local
  emulator. Keep `workers: 1` when `SMOKE_BASE_URL` is set, so the deployed staging site
  is still visited by one browser at a time.
- Start with parallel files (53 s). Fully parallel is faster (43 s) but puts more load on
  the three-second landing check in `tests/smoke/role-landing.spec.ts`.
- If that check fails from contention in CI, give it its own Playwright project that runs
  alone before the rest. Do not raise its three-second budget to make it pass.

### 1.4 Keep the Chromium download between CI runs

- In the `browser smoke (emulator)` job of `.github/workflows/ci.yml`, cache Playwright's
  browser folder, keyed on the Playwright version in `pnpm-lock.yaml`. Install only on a
  cache miss. The install step takes 16–22 s today.
- Pin the cache action by commit SHA, like the other actions in the workflow.
- Do not rename jobs or add path filters: the job names are required checks
  ([`docs/ops/ci-required-checks.md`](../ops/ci-required-checks.md)).

### 1.5 Documentation

- `README.md` and `tests/README.md`: replace the `~25s` figures with measured ones.
- `tests/README.md`: add the two groups, the `*.db.test.ts` rule, and the section below.

### Acceptance for step 1

- `pnpm test` reports the same counts as before the change (1,390 passed, 10 todo at the
  time of writing) and finishes in under 35 s on a 4-core machine.
- `pnpm test --project unit` passes with no emulator running.
- `pnpm test:smoke` passes three times in a row locally and on the pull request.
- `pnpm test:all` and `pnpm test:ui` still produce the dashboard and `report.html`.
- `pnpm typecheck:tests` passes.
- CI job names are unchanged and all required checks report.
- The pull request states before and after timings for `pnpm test`, `pnpm test:smoke`,
  and the two CI jobs.

## What to run, and when

A habit for people and agents, not a CI rule. CI always runs everything.

| When | Run | Takes |
|---|---|---|
| While editing | The test file you are working on: `pnpm exec vitest run <path>` | seconds |
| After a change with no database or schema work | `pnpm test --project unit` | about 10 s |
| After a migration or a change to `src/client/lib/data.ts` | `pnpm test` | about 26 s |
| One requirement or workflow | `pnpm exec tsx tests/dashboard/run.ts data R4` | seconds |
| Before pushing | `pnpm test` | about 26 s |
| After changing screens or sign-in | `pnpm test:smoke`; `pnpm test:browser` for full flows | about 1 min; about 2 min |

Times are for after step 1. `--project unit` exists only after step 1.2.

## Step 2 — a database per worker (deferred)

Start this when the `db` group alone takes more than 40 s, or `pnpm test` is back over
45 s. Today it would save about 7 s.

- Global setup starts one emulator process per worker on consecutive ports
  (`tests/emulator/cli.ts --port N`), and waits for each `/__emulator/health`.
- A setup file maps `VITEST_POOL_ID` to that worker's port before `tests/support/ports.ts`
  and `src/client/lib/supabase.ts` are imported.
- Remove the single-worker pin from the `db` project.
- Size the worker count from the machine's cores, and budget about 500 MB per emulator.
- The prototype of exactly this passed all database tests on 2, 3 and 4 workers.
- Once it exists, the same pattern can make `pnpm test:browser` parallel. Nothing cheaper
  speeds that suite up.

## Step 3 — keep it fast

- Record the timings from step 1 in `tests/README.md` with the date and core count.
- When `pnpm test` passes 45 s again, find the cause before adding workers. The split in
  “What the measurements showed” is the checklist: hashing, start-up, real work.
- New tests that use `tests/support/harness.ts` go in `tests/requirements/`,
  `tests/workflows/`, or a `*.db.test.ts` file. Everything else stays database-free.

## Not doing

- **Skipping tests in CI based on changed files.** A migration can break any database
  test, and a wrong skip lets an access-rule bug through.
- **Splitting CI across more runners.** More cost and more required checks for a problem
  that is mostly waste.
- **Removing or thinning tests.**
- **Changing `pnpm test:browser`** before step 2.

## Risks

| Risk | Handling |
|---|---|
| A database test lands in the parallel group | The unreachable URL makes it fail on first run |
| The three-second landing check fails under load | Run it alone first (1.3); do not relax the budget |
| CI runners have fewer cores than the machine these numbers came from | Hashing savings do not depend on cores; parallel savings shrink. Re-measure on the pull request |
| A vitest upgrade changes how projects and pools interact | The acceptance check on test counts catches a silent drop; the trap in 1.2 is written down |
| Someone copies the cheap hash into application code | Comment at the constant; the file lives under `tests/` |
