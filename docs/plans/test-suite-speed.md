# Test suite speed plan

**Decision record:** [ADR-0011](../adr/0011-test-suite-speed.md) (Accepted)
**Base:** `staging` at `3fe8799`, measured 2026-12-02 on a 4-core machine
**Status:** step 1 done (1.1, 1.2, 1.3, 1.5), results below; 1.4 tried and dropped;
step 2 deferred

## Step 1 result

Measured 2026-12-02 on the same 4-core machine, starting from `staging` at `c35bb93`.

| | Before | After |
|---|---|---|
| `pnpm test` | 86–87 s | 35 s (three runs) |
| Totals | 104 files; 1,640 passed, 8 skipped, 10 todo | 105 files; same tests, compared name by name |
| `pnpm test --project unit` | — | 15 s, no emulator running |
| `pnpm test:smoke` | 86 s | 56–57 s on 3 workers (three runs) |
| `pnpm test:catalogue` / `test:migrations` / `test:concurrency` | 16 / 21 / 8 skipped | the same |
| `pnpm test:concurrency` on a real Postgres | 7 passed | 7 passed |

The extra file is `tests/unit/admin-dashboard.db.test.ts`, split out of
`admin-dashboard.test.ts`. Three workers ran the smoke suite as fast as four, so three
is the default.

In CI, two `staging` runs one merge apart (`48e8a0c` before, `34be930` after):

| | Before | After |
|---|---|---|
| `Test` step | 123 s | 57 s |
| `typecheck / build / test` job | 159 s | 91 s |
| Smoke step | 99 s | 60 s |
| `browser smoke (emulator)` job | 129 s | 101 s |
| Whole run | 161 s | 104 s |

The pull request's own run was a little faster: `Test` 44 s, its job 73 s, smoke step
56 s.

**1.4 was tried and dropped.** Downloading the browser takes 6–7 s. Restoring it from
the cache takes 3 s, so a hit saves about 3 s, under the 5 s bar. Saving the cache after
a miss costs 5 s. The rest of the `Install Chromium` step is the system libraries, which
cannot be cached, and that is where the step's time varies: about 13 s on a normal run,
46 s and about 140 s on two runs where the package mirror was slow. The workflow is
back to the single `Install Chromium` step.

## Goal

Same tests, less waiting. No test is removed, skipped or weakened, and every file that
`pnpm test` runs today still runs.

| | Today | After step 1 | After step 2 (deferred) |
|---|---|---|---|
| `pnpm test` | 91 s | about 36 s | about 29 s |
| `pnpm test:smoke` | 86 s | about 54 s | — |
| CI run, start to finish | a little over 2 min | about a minute and a half (estimate) | — |

The first two rows were measured with prototypes kept outside the repository. The CI row
is an estimate until step 1 runs there. All figures are for `3fe8799`; they move as tests
are added, which is why the acceptance checks below compare before and after instead of
naming a number.

## What the measurements showed

`pnpm test` runs 104 files: 1,623 passed, 8 skipped, 10 todo. Its 91 s splits three ways:

1. **About 29 s hashing passwords.** The emulator's `hashPassword` and `checkPassword`
   (`tests/emulator/auth.ts`) call `scryptSync` at its default cost: 27 ms a call, 1,073
   calls a run. At a low cost the same calls total 1.7 s.
2. **About 27 s starting 104 test files one after another.** `fileParallelism: false` in
   `vitest.config.ts` applies to every file, but only 29 files use the shared emulator.
   The other 75 files (981 tests) finish in 15 s when run in parallel.
3. **About 35 s of real work.** Queries, and a database reset at the top of most files.

Other figures:

| Measurement | Result |
|---|---|
| Emulator start (106 migrations into PGlite) | 1.8 s |
| One database reset with the standard world | about 0.35 s |
| Shared-emulator group alone, one worker, default hashing | 48 s |
| Shared-emulator group alone, one worker, cheap hashing | 21 s |
| Parallel group alone | 15 s |
| Both groups in one vitest command (step 1) | 35–37 s over five runs |
| Both groups as two vitest commands started together | 26 s |
| Shared-emulator group alone, an emulator per worker, 2 / 4 workers | 16 s / 13 s |
| Both groups in one command, four emulators (step 2) | 29 s over three runs |
| Memory per emulator process | about 460 MB |
| Smoke suite on 4 workers, parallel by file | 53–55 s over two runs |
| `pnpm test:browser` | 126 s |

In one command the two groups slow each other down on four cores: 21 s and 15 s apart,
36 s together. Started as two commands they take 26 s. The plan keeps one command because
the dashboard reads one results file; the gap is recorded here in case it matters later.

## Step 1 — remove the waste

One pull request into `staging`. Test tooling only; no application code.

### 1.1 Cheap password hashing in the emulator

- In `tests/emulator/auth.ts`, pass a low cost to both `scryptSync` calls (for example
  `{ N: 1024 }`), from one shared constant so hashing and checking cannot drift apart.
- Add a comment: this is a test double; do not copy into application code.
- Safe because hashes are created and checked inside one in-memory emulator process and
  nothing is stored between runs.

### 1.2 Two test groups in one command

Turn `vitest.config.ts` into two projects, still run by `pnpm test`.

**Start from the include list in `vitest.config.ts` on the commit the work is based on,
and place every entry in one of the two groups.** Do not retype the list from this
document. On `3fe8799` that list is `tests/{unit,requirements,workflows,harness,catalogue,migrations,concurrency}/**`
and `src/**`, and it sorts like this:

| Group | Runs | Contains on `3fe8799` |
|---|---|---|
| **`db`** — uses the shared emulator | one file at a time | `tests/requirements/**`, `tests/workflows/**`, `tests/harness/**`, `tests/catalogue/**`, `tests/concurrency/**`, and the three emulator-backed files in `tests/unit/` |
| **`unit`** — everything else | files in parallel | the rest of `tests/unit/**`, `src/**`, `tests/migrations/**` |

Notes on the placement:

- `tests/migrations/**` builds its own in-process database (`EmulatorDb.createUpTo`). So
  do `tests/unit/staging-reset-storage.test.ts` and
  `tests/unit/staging-rebuild-guard.test.ts`. None of them share state, so they run in the
  parallel group. The prototype ran them there and all passed.
- `tests/concurrency/**` talks to a real Postgres through `DATABASE_URL` and is skipped
  without it. It goes in the serial group because that database is shared too.
- Three files in `tests/unit/` use the shared emulator: `demo-files-emulator.test.ts`,
  `request-page-data.test.ts`, and one `describe` block in `admin-dashboard.test.ts`
  (“loading from the portal database”). Rename the first two to `*.db.test.ts` and move
  that one block into `admin-dashboard.db.test.ts`. The `db` project then includes
  `tests/unit/**/*.db.test.ts` and the `unit` project excludes it.
- Give the `unit` project a Supabase URL that cannot answer (for example
  `http://127.0.0.1:9`). A test filed in the wrong group then fails immediately instead of
  passing by accident. This does not catch a test that builds its own database, which is
  why those are placed by hand above.

Two things the prototype found:

- **`fileParallelism: false` on one project is not honoured** in vitest 3.2.4 when another
  project runs in parallel. The serial files then collide on the shared emulator (76 and
  101 failures in two runs). Pin the `db` project to one worker with
  `poolOptions: { forks: { singleFork: true } }`.
- **Path filters still work across projects.** `vitest run tests/catalogue`,
  `tests/migrations` and `tests/concurrency` found 16, 21 and 8 tests, the same as today.
  So `pnpm test:catalogue`, `pnpm test:migrations`, `pnpm test:concurrency` and the
  `concurrency (postgres 17)` CI job need no change. Confirm this again on the real
  change: that CI job fails if it finds no files.

The dashboard runner (`tests/dashboard/run.ts`) needs no change. It runs one vitest
command and reads one JSON file; the prototype's JSON listed all 104 files and the same
totals. Its tag filter (`-t`) works across both projects.

### 1.3 Smoke suite on several workers

- In `playwright.smoke.config.ts`, use several workers when running against the local
  emulator. Keep `workers: 1` when `SMOKE_BASE_URL` is set, so the deployed staging site
  is still visited by one browser at a time.
- Run files in parallel, not individual tests. Fully parallel was faster in one earlier
  run but puts more load on the three-second landing check in
  `tests/smoke/role-landing.spec.ts`.
- If that check fails from contention in CI, give it its own Playwright project that runs
  alone before the rest. Do not raise its three-second budget to make it pass.

### 1.4 Keep the Chromium download between CI runs (only if it pays)

The `Install Chromium` step in the `browser smoke (emulator)` job takes 21–30 s. It does
two things: downloads the browser, and installs the system libraries the browser needs
(`--with-deps`). Only the download can be cached. The libraries are not kept on a
GitHub-hosted runner and must be installed on every run.

- Cache Playwright's browser folder (`~/.cache/ms-playwright`), keyed on the Playwright
  version in `pnpm-lock.yaml`.
- On a cache miss, run `pnpm exec playwright install --with-deps chromium` as today.
- On a cache hit, run `pnpm exec playwright install-deps chromium`. Never skip the
  system libraries: a warm cache without them fails to launch the browser.
- How much of the 21–30 s is download and how much is system libraries has not been
  measured. Measure it on the pull request. If the step saves less than about 5 s, leave
  the workflow as it is and drop this item.
- **Outcome:** measured, saves about 3 s, dropped. See "Step 1 result" above.
- Pin the cache action by commit SHA, like the other actions in the workflow.
- Do not rename jobs or add path filters: the job names are required checks
  ([`docs/ops/ci-required-checks.md`](../ops/ci-required-checks.md)).

### 1.5 Documentation

- `README.md` and `tests/README.md`: replace the `~25s` figures with measured ones.
- `tests/README.md`: add the two groups, the `*.db.test.ts` rule, and the section below.

### Acceptance for step 1

Before changing anything, run `pnpm test` on the starting commit and record the totals
(files, passed, skipped, todo) and the time. Then:

- `pnpm test` reports the same totals as that record. On `3fe8799` they are 104 files,
  1,623 passed, 8 skipped, 10 todo; use the starting commit's own numbers, not these.
- `pnpm test` takes at most half the recorded time on the same machine.
- `pnpm test --project unit` passes with no emulator running.
- `pnpm test:catalogue`, `pnpm test:migrations` and `pnpm test:concurrency` each report
  the same test counts as on the starting commit.
- The `concurrency (postgres 17)` CI job passes on the pull request.
- `pnpm test:smoke` passes three times in a row locally and on the pull request.
- `pnpm test:all` and `pnpm test:ui` still produce the dashboard and `report.html`.
- `pnpm typecheck:tests` passes.
- CI job names are unchanged and all required checks report.
- The pull request states before and after timings for `pnpm test`, `pnpm test:smoke`,
  and each CI job.

## What to run, and when

A habit for people and agents, not a CI rule. CI always runs everything.

| When | Run | Takes |
|---|---|---|
| While editing | The test file you are working on: `pnpm exec vitest run <path>` | seconds |
| After a change with no database or schema work | `pnpm test --project unit` | about 15 s |
| After a migration or a change to `src/client/lib/data.ts` | `pnpm test` | about 36 s |
| One requirement or workflow | `pnpm exec tsx tests/dashboard/run.ts data R4` | seconds |
| Before pushing | `pnpm test` | about 36 s |
| After changing screens or sign-in | `pnpm test:smoke`; `pnpm test:browser` for full flows | about 1 min; about 2 min |

Times are for after step 1. `--project unit` exists only after step 1.2.

## Step 2 — an emulator per worker (deferred)

Start this when the `db` group alone takes more than 40 s, or `pnpm test` is back over
60 s. Today it would save about 7 s.

- Global setup starts one emulator process per worker (`tests/emulator/cli.ts --port N`)
  and waits for each `/__emulator/health`.
- A setup file maps `VITEST_POOL_ID` to that worker's port before `tests/support/ports.ts`
  and `src/client/lib/supabase.ts` are imported.
- Remove the single-worker pin from the `db` project. Keep `tests/concurrency/**` serial;
  it shares one real Postgres.
- Size the worker count from the machine's cores, and budget about 500 MB per emulator.
- **Start as many emulators as the pool has workers.** A per-project worker limit was not
  honoured in the prototype: with two emulators and four workers, two workers shared an
  emulator and 39 tests failed. With one emulator per worker all tests passed.
- **Do not use a fixed block of ports.** The emulator ports (54330–54333 today) sit inside
  the range Linux hands out for outgoing connections (32768–60999). During prototyping a
  fourth emulator on 54344 failed to start with “address already in use”. Ask the system
  for a free port, or use a block below 32768.
- Once it exists, the same pattern can make `pnpm test:browser` parallel. Nothing cheaper
  speeds that suite up.

## Step 3 — keep it fast

- Record the timings from step 1 in `tests/README.md` with the date and core count.
- When `pnpm test` passes 60 s again, find the cause before adding workers. The split in
  “What the measurements showed” is the checklist: hashing, start-up, real work.
- New tests that use `tests/support/harness.ts` go in a folder the `db` group includes, or
  in a `*.db.test.ts` file. Everything else stays off the shared emulator.
- A new test folder is added to one of the two groups in the same pull request that adds
  it to the include list.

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
| A test folder is left out of both groups, so its tests silently stop running | Groups are built from the live include list; acceptance compares file and test totals before and after |
| A shared-emulator test lands in the parallel group | The unreachable URL makes it fail on first run |
| A path-filtered script or the concurrency CI job finds no files | Checked in acceptance; that CI job fails on an empty run |
| The three-second landing check fails under load | Run it alone first (1.3); do not relax the budget |
| CI runners have fewer cores than the machine these numbers came from | Hashing savings do not depend on cores; parallel savings shrink. Re-measure on the pull request |
| A vitest upgrade changes how projects and pools interact | The totals check catches a silent drop; the two traps in 1.2 are written down |
| An emulator port is already taken | Exists today with one port; step 2 multiplies it, so step 2 stops using fixed ports |
| Someone copies the cheap hash into application code | Comment at the constant; the file lives under `tests/` |
