# 01 — Executive Summary

**Assessment date:** 2026-12-08 (America/New_York)  
**Inspected:** `staging` @ `1ef937c` · production branch `main` @ `90a0239`

---

## Where are we today?

Landlord Gopher is a **four-role web portal** (admin, landlord, tenant, maintenance worker) on Supabase Auth + Postgres RLS. The **legacy maintenance path** (submit → admin assign/schedule with price → worker execute → worker close) is implemented and covered by automated tests. The **desired priced/approved/verified lifecycle** is **not** live. Staging git and staging Supabase are ~**391 commits / ~58 migrations** ahead of production. No `staging → main` release PR exists in the recent window.

## What have we accomplished?

**Verified complete enough for ops/demo on staging-shaped code:**

- Account signup, approval queue, role gates, password reset  
- Admin properties, units, leases, people, rent ledger, Zelle verification  
- Landlord read-only portfolio + report-issue + documents + rent roll  
- Tenant submit maintenance, messages, documents, ledger view (pay CTAs disabled)  
- Worker my-jobs, start/hold/complete with photo proof  
- Office messaging, in-app notification bell (delivery partially gated)  
- Admin website listing publishing (portal side)  
- Maintenance Workflow v2 **Wave 0 hardening + Wave 1 schema** on staging (flag **off**)  
- Strong emulator test suite (1827 passing in this pass)

## What are we actively developing?

| Track | Status | Evidence |
|-------|--------|----------|
| Terminology / copy (#155, #156) | Open PRs; #155 CI green | GitHub |
| Maintenance v2 Waves 2–3 (RPCs, finance, notify, role UIs) | **Not on staging**; large unmerged branch work | `claude/sweet-planck-ckopqu`, `claude/trusting-babbage-a4ebdb` |
| Staging → production release path | Build plan Phases 2–4; hostnames/DNS owner-gated | `docs/staging/BUILD_PLAN.md` |
| Stripe / online tenant pay | Intentionally deferred / UI disabled | `docs/plans/stripe-payment-architecture-plan.md` |

## What features are complete?

(Meaning: implemented + wired + covered by automated tests for the **legacy** model — not claiming production deploy parity.)

- Auth and role-based shells  
- Admin portfolio CRUD, leases, rent charges/payments (manual + Zelle verify)  
- Maintenance request create by tenant/landlord/admin  
- Admin assign + schedule (requires worker price on staging)  
- Worker start / hold / complete + completion photo enforcement  
- Tenant “is it fixed?” / not-fixed reopen  
- Documents list/upload/download by role  
- Messages inbox (existing threads)  
- Admin listings publish/take-down  

## What features are partially implemented?

- Notifications: capture + prefs + bell present; live email/push send fenced/gated  
- Worker self-claim pool: backend RPCs exist; **feature flag off** at launch  
- Maintenance v2: tables/guards present; **no Wave 2 RPCs/UI**; flag off  
- Tenant payments UI: ledger readable; Stripe/ACH/Zelle pay overlays **disabled**  
- Admin “new conversation”: button → “coming soon”  
- Staff work profile: flag off  

## What features are on hold?

**Intentionally deferred** (documented in `docs/deferred-work.md` / plans — not merely stale):

- Stripe card/ACH processing cycle  
- Phase 6 / R6 web push staffing (WS-L hold) — note: some notification infrastructure later landed as capture-only  
- Zillow / listing syndication research  
- Website visual redesign / WordPress retirement (owner ops)  
- Full landlord self-serve portfolio CRUD  
- Invite-only auth (product chose public signup → pending)

## What features are blocked?

| Item | Blocker |
|------|---------|
| Production release of staging backlog | No release PR; ~58 migrations + 391 commits of drift; owner hostname/DNS/Phase 4 steps |
| Desired 10-step maintenance lifecycle | Missing Wave 2 RPCs + role UIs; product decisions still open |
| #156 terminology dictionary PR | Stacked on #155 |
| Marketing portal CTAs end-to-end | Portal hosting/custom domain + website env (owner) |

## What open PRs require attention?

1. **[#155](https://github.com/CharmZoned/Maintenance-App-Portal/pull/155)** — Apply approved terminology → `staging`. CI green, mergeable. **Recommended: merge after owner preview.**  
2. **[#156](https://github.com/CharmZoned/Maintenance-App-Portal/pull/156)** — Dictionary decisions stacked on #155. **Blocked until #155 merges**; then retarget/rebase to `staging` and run full CI.

Details: [02-pull-request-audit.md](./02-pull-request-audit.md).

## Does the complete maintenance workflow currently work?

**No — not the desired 10-step lifecycle.**

| Desired step | Live status |
|--------------|-------------|
| 1 Submit (tenant/landlord/admin) | **Works** |
| 2 Landlord verify scope | **Missing** |
| 3 Admin assign worker | **Works** (often combined with schedule) |
| 4 Worker propose/agree price | **Missing** (admin sets prices) |
| 5 Landlord approve price | **Missing** |
| 6 Admin schedule | **Works** |
| 7 Worker perform work | **Works** |
| 8 Worker complete + evidence | **Works** (and sets Closed) |
| 9 Admin verify completion | **Missing** as separate gate |
| 10 Admin close | **Collapsed** into step 8 |

Full analysis: [04-maintenance-workflow-audit.md](./04-maintenance-workflow-audit.md).

## How close are we to production readiness?

| Milestone | Rating | Note |
|-----------|--------|------|
| Internal / emulator testing | **Ready** | Suite green |
| Client demo (honest legacy script) | **Ready with caveats** | Do not demo desired 10-step or tenant pay |
| UAT on staging DB | **Mostly ready** | Staging Supabase healthy @ 117 migrations; use seeded personas |
| Production release | **Not ready** | Large staging→main drift; no production Vercel `main` deploys found |
| App Store / Play Store | **N/A** | Responsive web SPA; no native app in repo |

Method and component ratings: [10-production-readiness.md](./10-production-readiness.md).

**Rough completion (method disclosed):**

- **Legacy portal ops surface:** ~75–85% estimated usable on staging code (UI+backend+tests present; hosted multi-role walkthrough not re-run this pass).  
- **Desired maintenance lifecycle:** ~25–35% estimated (create/schedule/execute/close exist; approval/negotiation/verify-close missing; v2 schema foundation only).  
- **Production parity with staging:** ~40–50% estimated (production DB stopped at mid-November migrations).  

Percentages are **estimates**, not verified completion scores. Prefer the tables in §10 over a single number.

## What should we focus on next?

1. **Merge #155 → #156** (low-risk terminology).  
2. **Decide product truth:** continue operating/demoing **legacy** until v2 ships, or treat admin-verify-close + landlord price approval as P0 before any production cut.  
3. **Plan a non-v2 staging→main release** (migrations already on staging but not production) with `maintenance_workflow_v2_enabled` staying **false**.  
4. **Reconcile Wave 2** from current staging (prefer `claude/trusting-babbage-a4ebdb` or a fresh slice over merging conflicted `sweet-planck` blindly).  
5. **Implement Wave 2 RPCs + role UIs + E2E** before flipping the v2 flag.  

See [11-prioritized-backlog-roadmap.md](./11-prioritized-backlog-roadmap.md) and [12-product-owner-decisions.md](./12-product-owner-decisions.md).
