# Landlord Gopher — Application Status & Workflow Audit

| Field | Value |
|-------|-------|
| **Assessment date** | 2026-12-08 (America/New_York) |
| **Inspected git branch** | `staging` |
| **Inspected commit SHA** | `1ef937c81f15532bdfafd5ebb568bb624cb99910` (merge of [#153](https://github.com/CharmZoned/Maintenance-App-Portal/pull/153)) |
| **Production branch tip** | `main` @ `90a02398741fc03a87a11ea828e374ab1ca3296f` (2026-11-18) |
| **Repo** | [CharmZoned/Maintenance-App-Portal](https://github.com/CharmZoned/Maintenance-App-Portal) |
| **Mode** | Read-only assessment — **no** code, DB, merge, deploy, or GitHub issue changes |
| **Docs status** | Local only — **do not commit/push until product owner approves** |

## Evidence legend

| Label | Meaning |
|-------|---------|
| **Verified** | Confirmed against source, GitHub, Supabase MCP, Vercel, and/or automated tests in this pass |
| **Assumed** | Reasonable inference from verified facts; not re-proven live |
| **Unknown** | Could not be established with available access |
| **Recommended** | Judgment for owners / engineering — not a claim of current state |

## Environments inspected

| Environment | Evidence |
|-------------|----------|
| Git `staging` | Local + `origin/staging` @ `1ef937c` |
| Git `main` (production branch) | `origin/main` @ `90a0239`; **391 commits behind staging** |
| Supabase production | Project `bgjkjtfgrfiszbzatriq` — **59** applied migrations (ends `20261117090700`) |
| Supabase staging branch | Project `gzwcegtwzzhtstgzphaw` — **117** applied migrations; `ACTIVE_HEALTHY`; persistent; git-linked to `staging` |
| Vercel project | `maintenance-app-portal` (`prj_eOAnOmjWKqif8RyCfmsBD1GQqtxX`) — preview deployments for `staging` READY at `1ef937c`; **no** `main` production deployments found |
| Local emulator tests | `pnpm test` — **1827 passed**, 8 skipped, 53 todo (2026-12-08) |

## Critical finding (read first)

**The desired 10-step maintenance lifecycle does not work end-to-end today.**

What **does** work (legacy / v1 path, verified by code + emulator workflow tests):

1. Tenant, landlord, or admin submits a request  
2. Admin sets worker price, assigns worker, and schedules  
3. Worker starts → completes with photo evidence → request becomes **Closed** (“Completed” in UI)

What **does not** work on the live path:

- Landlord scope verification as an enforced gate  
- Worker price proposal / negotiation  
- Landlord pricing approval as an enforced gate  
- Admin completion verification as a step separate from worker close  

Maintenance Workflow v2 Wave 1 **schema** is on staging with `maintenance_workflow_v2_enabled = false`. Wave 2 **RPCs and role UIs are not implemented** on `staging`. Larger Wave 2–3 work exists on unmerged branches.

## Document index

| File | Contents |
|------|----------|
| [01-executive-summary.md](./01-executive-summary.md) | Plain-language answers: where we are, what works, what’s next |
| [02-pull-request-audit.md](./02-pull-request-audit.md) | Open PRs, branches, merge sequence |
| [03-feature-status-matrix.md](./03-feature-status-matrix.md) | Feature-by-feature status across roles |
| [04-maintenance-workflow-audit.md](./04-maintenance-workflow-audit.md) | Step-by-step lifecycle gap analysis + Mermaid diagrams |
| [05-role-permissions-matrix.md](./05-role-permissions-matrix.md) | RBAC matrix and security notes |
| [06-database-backend-audit.md](./06-database-backend-audit.md) | Schema, RLS, edge functions, env drift |
| [07-deferred-blocked-features.md](./07-deferred-blocked-features.md) | On-hold / deferred / abandoned work register |
| [08-technical-debt-risk-register.md](./08-technical-debt-risk-register.md) | Debt, bugs, quality risks |
| [09-testing-verification.md](./09-testing-verification.md) | What was tested vs not tested |
| [10-production-readiness.md](./10-production-readiness.md) | Readiness ratings and release blockers |
| [11-prioritized-backlog-roadmap.md](./11-prioritized-backlog-roadmap.md) | P0–P3 backlog and recommended sequence |
| [12-product-owner-decisions.md](./12-product-owner-decisions.md) | Decisions needing owner clarification |

## Known limitations of this audit

1. **No hosted multi-role click-through** with real staging credentials was performed in this pass (no production writes). Emulator Vitest workflows were run instead.  
2. **GitHub Issues are disabled** on this repo — backlog lives in docs (`docs/deferred-work.md`, plans).  
3. **Marketing website** (`landlordgopherwebsite_`) and **WordPress** cutover were not fully audited beyond portal-side listing publishing and deferred-work notes.  
4. **App Store / Play Store** readiness is N/A for a native binary — the product is a responsive web SPA.  
5. Individual SECURITY DEFINER RPC bodies were sampled via migrations and RLS tests, not exhaustively line-audited.  
6. Staging Vercel deployments are preview-style (`target: null`); custom production hostnames remain owner-gated per staging build plan.

## How this audit was produced

Parallel specialist reviews (repository/PR, frontend, backend/DB, workflow/QA) were reconciled with live Supabase MCP reads, Vercel deployment history, GitHub PR status, and local `pnpm test` results. Findings were cross-checked against `docs/deferred-work.md`, `docs/plans/maintenance-workflow-v2.md`, and `docs/staging/BUILD_PLAN.md`.

## Follow-up: owner feedback 2026-12-08

Stakeholder comments (Ticket naming, Users vs People, ticket chat audiences, document visibility, technician→admin→landlord quote sequence, admin-only priority, **Replit** for new UI) are folded into:

- [`docs/plans/product-feedback-2026-12-08.md`](../../plans/product-feedback-2026-12-08.md) — intake + what full 10-step takes  
- [`docs/plans/maintenance-workflow-v2.md`](../../plans/maintenance-workflow-v2.md) §22  
- [`docs/plans/chat-hardening-plan.md`](../../plans/chat-hardening-plan.md) Phase 5  
- Terminology register amendments A41–A43  
- Updated [`12-product-owner-decisions.md`](./12-product-owner-decisions.md) and [`11-prioritized-backlog-roadmap.md`](./11-prioritized-backlog-roadmap.md)
