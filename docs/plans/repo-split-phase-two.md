# Repo split vs stay, and phase-two efficiencies

**Repo:** [charmzoned/maintenance-app-portal](https://github.com/charmzoned/maintenance-app-portal)  
**Preferred base:** `staging`  
**Verdict date:** 2026-12-01 (America/New_York)

> **Terminology note (2026-12-03).** This document predates the approved terminology in [docs/terminology/](../terminology/README.md). Earlier labels are kept for searchability; current equivalents: “rent ledger” → **Rent Management** (D28); “staff notes” → **Landlord Gopher Notes** (D10); “work order” → **Maintenance Request** (D17).

---

## Verdict

**Keep one repository.** Do not split landlord / tenant / maintenance / staff portals into separate GitHub repos now.

What exists today is already the right shape for this product: **one Vite + React SPA**, **one Supabase Auth + Postgres + RLS project**, **one Vercel app**, with **role shells** (staff/admin, landlord, tenant, maintenance) inside a single client. The marketing site is already a separate repo; this portal owns schema ([ADR-0009](../adr/0009-schema-ownership.md)).

Invest phase-two effort in **internal boundaries, CI/DX, shared modules, flags, and data-access hygiene** — not in multi-repo surgery.

---

## 1. Monorepo vs split — what this repo actually is

### Current shape (facts)

| Layer | Reality on `staging` |
|--------|----------------------|
| Packages | **Single app package** (`package.json` name `maintenance-app-portal`). `pnpm-workspace.yaml` exists for pnpm build permissions, not a multi-package workspace. |
| UI | One SPA under `src/client/` with role-gated shells and route clamps (`safe-redirect.ts`, `portal-nav.ts`, `app.tsx`). |
| Auth | One Supabase Auth project; `user_roles` + account status gate; JWT/role helpers in migrations. |
| Data | One Postgres schema + RLS; ~68 migrations under `supabase/migrations/`; client access concentrated in large `src/client/lib/data.ts`. |
| Types | `types.ts` + generated-style `types.supabase.ts` living in the client tree. |
| Deploy | One Vercel project ([ADR-0002](../adr/0002-ui-hosting.md)): `main` → production, `staging` → staging, previews elsewhere. |
| CI | One workflow: typecheck + build + emulator tests; smoke job; release-source guard for `staging` → `main`. |
| Adjacent product | Marketing website is already **another repo**; schema ownership stays **here**. |

This is **not** a Turborepo/Nx monorepo of apps. It is a **single-product repo** with multi-audience UX.

### Tradeoffs if you split portals into separate repos

| Concern | Stay one repo (recommended) | Split into multiple repos |
|---------|------------------------------|---------------------------|
| **Landlord / tenant / maintenance / staff UX** | Shared chrome, request detail, messages, documents stay consistent; role clamps already enforce audience. | Faster independent UI churn per audience, but every shared screen becomes cross-repo coordination. |
| **Shared types** | One `types.supabase.ts` / domain types; PR updates consumers together. | Publish a types package or regenerate per repo → version skew and broken clients. |
| **Auth** | One login origin, one redirect allowlist, one gate. | Multiple origins/apps → Auth URL allowlists, cookie/session UX, and “which portal am I in?” support load. |
| **DB / RLS** | One migration history; staging → production promotion already designed ([ADR-0001](../adr/0001-environments-and-promotion.md), [ADR-0004](../adr/0004-database-promotion.md)). | Still **one database**. Split apps do not split schema ownership; they only multiply clients that must stay compatible with the same RLS. |
| **CI** | One check matrix; required checks stay simple (path filters already avoided because skipped required checks break merges). | N repos × install/typecheck/build/test; still need a central migrations CI somewhere. |
| **Deploys** | One Vercel project, one rollback story. | N projects/domains/env var sets; coordinated releases when schema changes. |
| **Team / process** | Small team, one PR can ship FE + migration + tests. | Overhead only pays off with separate teams or release cadences — not the case here. |

### When a split *would* make sense later

Revisit multi-repo (or true multi-app monorepo) only if several of these become true:

1. **Separate deploy/SLOs** — e.g. technician mobile PWA must ship daily while admin can lag, with different hosts and on-call.
2. **Separate teams** owning portals with conflicting release trains.
3. **Bundle / threat isolation** that route-level code splitting and RLS cannot satisfy (rare if RLS stays the trust boundary).
4. **Open-source template vs private product** — already considered and rejected as primary path in [ADR-0010](../adr/0010-repository-visibility.md) (private repo chosen over “split sanitised template”).

Until then, a GitHub split costs more than it saves.

---

## 2. Boundary plan — keep one repo; harden internals

### Recommendation

**No multi-repo split.** Optional later: **in-repo packages** (pnpm workspace) without changing product repos or deploy topology.

### If you ever do split (concrete plan — do not start now)

Only as a sequenced fallback, after in-repo packaging has proven boundaries:

| Order | Move | Destination | Keep shared |
|-------|------|-------------|-------------|
| 1 | `supabase/migrations/`, ops docs, schema ADRs, emulator seed | **`maintenance-db`** (or keep in portal as SoT) | Single migration SoT; website continues to consume via ADR-0009 |
| 2 | Extract `@lg/types`, `@lg/supabase-client`, auth gate helpers | **`maintenance-shared`** published privately | Versioned; all apps pin same range |
| 3 | Staff/admin SPA | stay **`maintenance-app-portal`** | Admin remains schema + ops home |
| 4 | Tenant + landlord shells (similar chrome) | **`owner-tenant-portal`** only if deploy/team pressure is real | Same Auth project; role home paths |
| 5 | Maintenance technician shell | **`tech-portal`** last | Highest overlap with request detail/actions |

**Risks of that path:** dual migration histories (already burned once with the website), Auth redirect sprawl, CI required-check complexity, release trains blocked on shared package bumps, and duplicated Playwright/emulator wiring.

**Safer substitute (preferred “boundary plan”):**

```
maintenance-app-portal/          # still one GitHub repo, one Vercel project
  apps/portal/                   # today’s Vite SPA (move when packaging pays off)
  packages/ui/                   # shadcn/patterns/chrome primitives
  packages/data/                 # split of lib/data.ts + mappers
  packages/auth/                 # gate, role types, safe-redirect
  packages/flags/                # feature-flags resolve + env contract
  supabase/                      # unchanged SoT
  tests/                         # emulator + requirements stay repo-root
```

Do this **incrementally** only when module boundaries are already clean folders — do not rearrange for aesthetics.

---

## 3. Phase-two efficiencies (no new product scope)

Concrete wins that improve build/CI, sharing, flags, data model use, and DX — drawn from how the repo works today and items already parked in deferred/ops docs.

### Build & CI

1. **Keep the single required CI job reporting always** — path filters that skip required checks already caused merge pain; do not reintroduce naive `paths-ignore`.
2. **Add optional non-required jobs** for heavier work (full Playwright beyond smoke, bundle report) so PRs stay fast while signal improves.
3. **Route-level code splitting** — there is no `React.lazy` / manual chunking today; lazy-load role-heavy trees (admin dashboard, rent ledger, listings) so tenant/tech first loads shrink without separate apps.
4. **Parallel scripts already present** (`typecheck` ∥ `build` in CI) — keep; consider `pnpm test` sharding only when emulator suite runtime becomes the bottleneck.
5. **Production bundle guard pattern** (quick sign-in must not leak) — extend the same grep/assert style for other staging-only markers as flags grow.

### Shared packages / modules (in-repo)

6. **Carve `lib/data.ts` by domain** (maintenance, rent/ledger, documents, people/accounts, properties) behind stable function names — biggest maintainability win; no product change.
7. **Promote `mappers.ts` + `types.supabase.ts` regeneration** into a documented `pnpm` script so schema PRs always refresh client types in the same change.
8. **Shared UI patterns** (`components/patterns`, `components/ui`) stay the design-system nucleus; avoid a second component stack per role.
9. **Document-row / formatBytes-style DRY** already noted in deferred work — small shared helpers across staff/tenant/landlord lists.

### Feature flags

10. **Keep build-time `VITE_FEATURE_*` contract** (`feature-flags.ts`: exact `"true"` to enable) — safe default-off for unfinished workflows (e.g. worker self-claim).
11. **Expand the flag table for release trains**, not for speculative features: staging-on / production-off toggles for risky UX already implemented behind branches.
12. **Wire flags into Vercel env per environment** (same pattern as `VITE_APP_ENV` / demo password in ADR-0002) so promotion does not require code edits.

### Data model & access

13. **Do not split the database by portal** — RLS + `user_roles` is the isolation model; multi-DB would force sync for listings/units (ADR-0009 rejected this for the website).
14. **Ship deferred schema perf that is already scoped:** dashboard KPI SQL aggregates + `RentCharges(period)` index; calendar month-scoped queries; lazy staff notes on work-order open — all efficiency, not new product.
15. **Keep migrations as the only DDL path**; continue staging → production promotion — multi-writer schema is the failure mode already fixed once.
16. **RPC/signature constants shared with tests** (deferred hygiene) — reduces drift between migrations and emulator assertions.

### DX

17. **Double down on existing local loop:** `pnpm dev`, `pnpm dev:local` (emulator + demo logins), `pnpm test:ui` dashboard, `pnpm test:smoke` — document “happy path in 3 commands” for new agents/humans.
18. **Staging seed + smoke** (`scripts/staging/seed.ts`, staging-smoke workflow) — finish making staging the default proof environment so production is not the first shared QA surface.
19. **Role quick sign-in only on staging/local** — keep the production exclusion check; it is deploy safety, not a product feature.
20. **Thin ADR + ops index** for agents: schema ownership, CI required checks, migration rules — reduces repeated rediscovery without expanding product scope.

---

## Decision summary

| Question | Answer |
|----------|--------|
| Stay one repo or split? | **Stay one repo.** |
| Split landlord/tenant/maintenance apps? | **No** — they are role shells on one SPA + one RLS database. |
| Packages? | **Optional in-repo packages later**; not separate GitHub repos. |
| Auth / DB? | **Remain shared** (one Auth, one Postgres SoT in this repo). |
| CI / deploys? | **Remain single pipeline / single Vercel project**; improve with lazy loading and optional extra jobs. |
| Phase two focus? | **Module split of data access, code splitting, flags/env, schema perf already deferred, DX around emulator/staging.** |

---

## References (repo)

- `README.md` — product path, layout, CI summary  
- `docs/adr/0002-ui-hosting.md` — one Vercel project  
- `docs/adr/0009-schema-ownership.md` — this repo owns schema vs website  
- `docs/adr/0010-repository-visibility.md` — private over template split  
- `docs/deferred-work.md` — parked perf/DX items reused above  
- `src/client/lib/feature-flags.ts`, `safe-redirect.ts`, `portal-nav.ts` — flags and role boundaries  
- `.github/workflows/ci.yml` — current CI contract  
