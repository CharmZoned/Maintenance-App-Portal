# ADR-0011: Test suite speed

**Status:** Accepted — owner decision, 2026-12-02: Option B now, Option C deferred

## Context

Every change waits on the tests twice: once on the machine that made it, once in CI. Most
changes come from AI agents working in parallel ([ADR-0008](0008-pr-previews.md)); on
2026-12-02 CI ran 30 times in under two and a half hours. The wait is paid on every one.

Measured on 2026-12-02 at `staging` `3fe8799`, on a 4-core machine. CI figures are from
two CI runs of that code.

| Suite | Tests | Here | In CI |
|---|---|---|---|
| `pnpm test` (everything vitest runs) | 1,623 passing in 104 files | 91 s | 78–90 s |
| `pnpm test:smoke` (browser, read-only) | 20 | 86 s | 89–100 s, plus 21–30 s installing Chromium |
| `pnpm test:browser` (browser, full flows) | 33 | 126 s | not run |
| A whole CI run | | | a little over 2 min; two jobs of 105–136 s each set the pace |

Nothing is broken. The suite is slow by construction, and it gets slower with every test
added. `README.md` says `pnpm test` takes about 25 s, written on 2026-11-14. The same
command took 64 s one merge earlier (`39adde1`, 1,390 tests) and 91 s after it.

Where the 91 s of `pnpm test` goes:

| Share | Cause |
|---|---|
| about 29 s | **Password hashing in the test emulator.** `tests/emulator/auth.ts` hashes with scrypt at production strength: 27 ms a call, 1,073 calls a run (every seeded login and every sign-in). |
| about 27 s | **Start-up paid 104 times in a row.** `vitest.config.ts` sets `fileParallelism: false` because the database tests share one emulator. That setting also covers the 75 files (981 tests) that never touch it. |
| about 35 s | The tests themselves. |

The smoke suite runs its 20 read-only tests on one worker.

Constraints that any change must keep:

- The CI job names are required status checks, and a required check must always report
  ([`docs/ops/ci-required-checks.md`](../ops/ci-required-checks.md)). No path filters.
- The tests are the safety net for agent-written changes. Assertions are not weakened and
  tests are not removed to save time. Every file `pnpm test` runs today still runs.
- `pnpm test:catalogue`, `pnpm test:migrations` and `pnpm test:concurrency` keep finding
  their files, and the `concurrency (postgres 17)` CI job keeps passing.
- The emulator keeps enforcing the real schema and row-level security in Postgres.
- The smoke specs also run against the deployed staging site, where they must stay on one
  worker.

## Options

| | What changes | Measured `pnpm test` | Cost and catches |
|---|---|---|---|
| **A. Leave it** | Nothing | 91 s, growing | Every change waits about 2 min in CI; the wait grows with the suite |
| **B. Remove the waste, same tests** | Cheap hashing in the emulator; tests that do not use the shared emulator run in parallel; smoke tests use several workers | **36 s** | Small edits to test tooling only. Tests on the shared emulator still run one file at a time |
| **C. B, plus an emulator per worker** | Each test worker gets its own emulator, so those tests run in parallel too | **29 s** | About 500 MB of memory per emulator; more moving parts; 7 s gained over B today |
| **D. Run only the tests a change affects** | CI skips tests judged unrelated | not measured | A migration can break any database test and no dependency graph sees that. A wrong skip lets a permissions bug through. Conflicts with the always-report rule |
| **E. Split CI across more machines** | Several runners share the suite | not measured | More runner minutes, more required check names to manage, and no help on a developer's machine |
| **F. Cut tests** | Fewer tests | — | Loses coverage of the access rules the suite exists to protect |

B and C were prototyped outside the repository on `3fe8799`. Each ran three times and
reported the same totals as today's `pnpm test`: 104 files, 1,623 passed, 8 skipped,
10 todo. Hashing alone takes the shared-emulator tests from 48 s to 21 s. The smoke suite
on four workers took 53–55 s, with all 20 passing.

## Decision

**Option B now. Option C when it is worth it. D, E and F rejected.**

- The emulator hashes passwords at a low scrypt cost. It is a test double: hashes are made
  and checked inside one in-memory process and never stored.
- `pnpm test` stays one command with two groups. Tests that use the shared emulator run
  one file at a time. Everything else runs in parallel, including tests that build a
  database of their own. A test in the parallel group that reaches for the shared emulator
  fails at once, so a file cannot drift into the wrong group.
- The two groups are built from the include list in `vitest.config.ts` as it stands when
  the work is done, so no folder is left out. The check is that the file and test counts
  are the same before and after.
- The smoke suite uses several workers against the local emulator and stays on one worker
  against a deployed site.
- Job names and triggers do not change.
- Adopt Option C when the shared-emulator group alone takes more than 40 s, or when
  `pnpm test` is back over 60 s.
- Running a subset is a working habit on a developer's or agent's machine, never the CI
  gate. CI always runs everything.
- `pnpm test:browser` (126 s) stays as it is and stays out of the required checks. Cheap
  hashing does not help it; making it parallel needs Option C first.

Steps, order and acceptance checks:
[`docs/plans/test-suite-speed.md`](../plans/test-suite-speed.md).

## Consequences

- On `3fe8799`, `pnpm test` drops from 91 s to about 36 s with the same 1,623 tests. Both
  figures move as tests are added, so the plan's acceptance check is relative: the same
  counts, in at most half the time, measured on the commit the work starts from.
- A CI run is expected to drop from a little over 2 min to about a minute and a half. That
  is an estimate until the change runs in CI.
- Adding tests to the parallel group stops costing wall-clock time in proportion. Tests on
  the shared emulator still add up one after another until Option C.
- The emulator's password hashing is no longer a model of production strength. Nothing
  tests that today, and it must not be copied into application code.
- Timings depend on core count. These were taken on four cores. A private repository
  ([ADR-0010](0010-repository-visibility.md)) is expected to get smaller CI runners with
  fewer cores, which shrinks the gain from parallel work but not from cheaper hashing.
  It also makes CI minutes a metered cost, which is a second reason to shorten runs.
- The smoke suite has a test that requires each role's home to load within three seconds.
  It passed on four workers here; on a busier or smaller machine it is the test most
  likely to fail from contention. If it does, it gets a serial slot of its own.
- Two test groups means one rule to keep: a test that uses the shared emulator is named or
  placed so the serial group picks it up.
