# ADR-0011: Test suite speed

**Status:** Proposed — needs an owner decision

## Context

Every change waits on the tests twice: once on the machine that made it, once in CI. Most
changes come from AI agents working in parallel ([ADR-0008](0008-pr-previews.md)); on
2026-12-02 CI ran 30 times in under two and a half hours. The wait is paid on every one.

Measured on 2026-12-02 at `staging` `39adde1`, on a 4-core machine. CI figures are from
the same day's runs.

| Suite | Tests | Here | In CI |
|---|---|---|---|
| `pnpm test` (unit, requirement, workflow) | 1,390 in 93 files | 64 s | 60–92 s |
| `pnpm test:smoke` (browser, read-only) | 20 | 88 s | 90–96 s, plus 16–22 s installing Chromium |
| `pnpm test:browser` (browser, full flows) | 33 | 125 s | not run |
| A whole CI run | | | about 2 min; the smoke job (123 s) sets the pace |

Nothing is broken. The suite is slow by construction, and it gets slower with every test
added: `README.md` still says `pnpm test` takes about 25 s, written on 2026-11-14.

Where the 64 s of `pnpm test` goes:

| Share | Cause |
|---|---|
| about 22 s | **Password hashing in the test emulator.** `tests/emulator/auth.ts` hashes with scrypt at production strength: 27 ms a call, 813 calls a run (every seeded login and every sign-in). |
| about 22 s | **Start-up paid 93 times in a row.** `vitest.config.ts` sets `fileParallelism: false` because the database tests share one database. That setting also covers the 69 files (848 tests) that never touch the database. |
| about 20 s | The tests themselves. |

The smoke suite runs its 20 read-only tests on one worker.

Constraints that any change must keep:

- The CI job names are required status checks, and a required check must always report
  ([`docs/ops/ci-required-checks.md`](../ops/ci-required-checks.md)). No path filters.
- The tests are the safety net for agent-written changes. Assertions are not weakened and
  tests are not removed to save time.
- The emulator keeps enforcing the real schema and row-level security in Postgres.
- The smoke specs also run against the deployed staging site, where they must stay on one
  worker.

## Options

| | What changes | Measured `pnpm test` | Cost and catches |
|---|---|---|---|
| **A. Leave it** | Nothing | 64 s, growing | Every change waits about 2 min in CI; the wait grows with the suite |
| **B. Remove the waste, same tests** | Cheap hashing in the emulator; database-free tests run in parallel; smoke tests use several workers; CI keeps the browser download | **26 s** | Small edits to test tooling only. Database tests still run one file at a time |
| **C. B, plus a database per worker** | Each test worker gets its own emulator, so database tests run in parallel too | **19 s** | About 500 MB of memory per emulator; more moving parts; 7 s gained over B today |
| **D. Run only the tests a change affects** | CI skips tests judged unrelated | not measured | A migration can break any database test and no dependency graph sees that. A wrong skip lets a permissions bug through. Conflicts with the always-report rule |
| **E. Split CI across more machines** | Several runners share the suite | not measured | More runner minutes, more required check names to manage, and no help on a developer's machine |
| **F. Cut tests** | Fewer tests | — | Loses coverage of the access rules the suite exists to protect |

B and C were prototyped outside the repository; all 1,390 tests passed in each
configuration, three runs each. Hashing alone takes the database tests from 41 s to 21 s.
Running the smoke suite on four workers took 53 s (88 s today), again with all 20 passing.

## Decision

**Option B now. Option C when it is worth it. D, E and F rejected.**

- The emulator hashes passwords at a low scrypt cost. It is a test double: hashes are made
  and checked inside one in-memory process and never stored.
- `pnpm test` stays one command with two groups: tests that need no database run in
  parallel; tests that use the emulator run one file at a time. A database-free test that
  reaches for the database fails at once, so a file cannot drift into the wrong group.
- The smoke suite uses several workers against the local emulator and stays on one worker
  against a deployed site.
- CI caches the Chromium download. Job names and triggers do not change.
- Adopt Option C when the database group alone takes more than 40 s, or when `pnpm test`
  is back over 45 s.
- Running a subset is a working habit on a developer's or agent's machine, never the CI
  gate. CI always runs everything.
- `pnpm test:browser` (125 s) stays as it is and stays out of the required checks. Cheap
  hashing does not help it (122 s measured); making it parallel needs Option C first.

Steps, order and acceptance checks:
[`docs/plans/test-suite-speed.md`](../plans/test-suite-speed.md).

## Consequences

- `pnpm test` drops from about 64 s to about 26 s with the same 1,390 tests. A CI run is
  expected to drop from about 2 min to a little over 1 min; that figure is an estimate
  until the change runs in CI.
- Adding database-free tests stops costing wall-clock time in proportion. Database tests
  still add up one after another until Option C.
- The emulator's password hashing is no longer a model of production strength. Nothing
  tests that today, and it must not be copied into application code.
- Timings depend on core count. These were taken on four cores. A private repository
  ([ADR-0010](0010-repository-visibility.md)) is expected to get smaller CI runners with
  fewer cores, which shrinks the gain from parallel work but not from cheaper hashing.
  It also makes CI minutes a metered cost, which is a second reason to shorten runs.
- The smoke suite has a test that requires each role's home to load within three seconds.
  It passed on four workers here; on a busier or smaller machine it is the test most
  likely to fail from contention. If it does, it gets a serial slot of its own.
- Two test groups means one rule to keep: tests that use the emulator are named or placed
  so the database group picks them up.
