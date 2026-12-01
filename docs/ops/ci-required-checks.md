# CI required checks (WS-S #1)

## What runs

Workflow: [`.github/workflows/ci.yml`](../../.github/workflows/ci.yml)

The workflow runs on every PR into `staging` or `main`, and every push to `staging`
or `main`. It has four jobs:

| Job (name in the Checks UI) | Runs | Required |
|---|---|---|
| `typecheck / build / test` | always | **yes** |
| `browser smoke (emulator)` | always | not yet (see below) |
| `concurrency (postgres 17)` | always | **no** |
| `release source` | PRs into `main` only | **yes** (on `main`) |

**`typecheck / build / test`:**

1. `pnpm typecheck`, `pnpm typecheck:tests` (test code, `tests/tsconfig.json`) and
   `pnpm build`, in parallel. The step fails if any of the three fails.
   `typecheck:tests` was added in Wave 1 (WS-7); before that, type errors in
   `tests/**`, `scripts/**` and the Playwright/Vitest configs only surfaced locally.
2. Production bundle excludes the staging quick sign-in (ADR-0006).
3. `pnpm test` (emulator suite — **must exit 0**; R6 notification cases may be `test.todo` until WS-L).
   It includes the `[HAR]` harness, `[CAT]` catalogue guards and `[MIG]`
   migration-on-existing-data suites. The `[CON]` concurrency suite is skipped
   here (no `DATABASE_URL`); it runs in its own job.

**`browser smoke (emulator)`** (BUILD_PLAN 3.8; previously missing from this doc):

- `pnpm test:smoke` against the local emulator and a `VITE_APP_ENV=local` build
  (`playwright.smoke.config.ts`, `tests/smoke/`): each quick sign-in lands on its
  role's home and every role's main screens load. Nothing reaches staging; the same
  specs run against deployed staging in `staging-smoke.yml`.
- Uploads failure screenshots as the `smoke-results` artifact.
- It always reports, so it can be made required; it is not in the table below yet.

**`concurrency (postgres 17)`** (new in Wave 1, WS-7; plan §18.3, Appendix B #4):

- A `postgres:17` service container. `pnpm test:concurrency` (`tests/concurrency/`)
  creates a throwaway database from `tests/emulator/baseline/00000000000000_platform_shim.sql`
  (with `CREATE ROLE` made idempotent) plus every `supabase/migrations` file, then runs
  genuinely parallel transactions on separate connections: two workers accepting one
  pooled job, same-key and different-key `record_payment` races. PGlite (the emulator)
  runs one connection, so these races cannot be tested there.
- `CONCURRENCY_REQUIRED=1` makes a missing `DATABASE_URL` a failure instead of a skip.
- **Not required.** Keep it non-required until it has been green on PRs for a while;
  then it can be added to the table below.
- Locally: `DATABASE_URL=postgres://user:pass@127.0.0.1:5432/postgres pnpm test:concurrency`
  (any Postgres 15+ where the user can create databases and roles). Without
  `DATABASE_URL` the suite is skipped with a message, so `pnpm test` stays green.

**`release source`**:

- Fails any pull request into `main` whose source is not the `staging` branch of
  this repository. `main` only receives the release PR from `staging`
  ([ADR-0001](../adr/0001-environments-and-promotion.md)).
- On every other pull request, and on pushes, it is skipped, which counts as passing.
- It does not stop a direct push to `main`. Branch protection does that (below).

The workflow **no longer skips docs-only changes** (the old `paths-ignore` filter for
Markdown / `docs/**` is removed). A required status check that never runs leaves a PR
unmergeable, so required checks must always report.

Job names shown in the Checks UI: **`typecheck / build / test`**, **`browser smoke (emulator)`**,
**`concurrency (postgres 17)`** and **`release source`**. Only the ones in the table under
"Make the checks required" are required.
> **2026-11-19:** `Supabase Preview` currently reports "skipped" on every pull request, which counts as passing. It validates nothing until **Automatic branching** is turned on in the Supabase GitHub integration. Requiring it is harmless; do not rely on it.

A third check, **`Supabase Preview`**, is reported by the Supabase GitHub integration, not
by this workflow.

## Make the checks required (owner action)

Branch protection cannot be set from a PR — a repo admin/owner must set it in GitHub.
This is owner action **O3** in [`docs/staging/BUILD_PLAN.md`](../staging/BUILD_PLAN.md)
(task 1.2).

1. In the repo **Settings**, change the **default branch** to `staging`, so PRs target
   it without being told.
2. Open **Settings → Branches → Branch protection rules**  
   (or **Rules → Rulesets** if the repo uses rulesets) and add a rule for each branch:

   | Branch | Required status checks | Also |
   |--------|------------------------|------|
   | `staging` | `typecheck / build / test`, `Supabase Preview` | Require a pull request before merging |
   | `main` | `typecheck / build / test`, `Supabase Preview`, `release source` | Require a pull request before merging; allowed merge method = **merge commit only** |

3. In each rule enable **Require status checks to pass before merging** and add the
   checks by their exact names (a check appears in the picker after it has reported at
   least once on a PR or on the branch).
4. Do **not** allow bypass for non-admins unless intentional.
5. Save.

Why merge commit only on `main`: squashing or rebasing a release PR makes `staging`
and `main` diverge, and every later release conflicts (ADR-0001).

Until this is set, the workflow still runs on PRs but merge is not blocked by GitHub.

## Notes

- Only require checks that always report. Do not put a path filter back on the workflow while its jobs are required.
- Do **not** require Playwright (`pnpm test:browser`) or the full dashboard run in this gate — those are slower / optional.
- Do **not** require `concurrency (postgres 17)` yet (see above).
- The phone viewport (`pnpm test:browser:phone`, Playwright project `phone`, 390×844,
  touch) is not in CI and not in `pnpm test:browser`: on 2026-12-01 it had 16 failures,
  9 passes and 8 not run on today's screens (UX follow-ups; see the WS-7 report). Add it
  to CI as non-required once the four-role `wf6` e2e lands (plan §18.5).
- R6 notification todos stay as `test.todo` until **WS-L**; they must not fail CI.
- Action versions are pinned by commit SHA in the workflow (not floating `@v4` tags alone).
- Related Auth owner click (leaked-password + min length): [`docs/ops/auth-password-policy.md`](./auth-password-policy.md).
