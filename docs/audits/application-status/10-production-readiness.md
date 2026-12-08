# 10 — Production and Release Readiness

**Assessment date:** 2026-12-08 (America/New_York)

### Rating scale

| Grade | Meaning |
|-------|---------|
| A | Ship-ready for stated purpose |
| B | Production-usable with known gaps |
| C | Operable but risky to extend / promote |
| D | Incomplete for stated purpose |
| F | Intentionally off or unsafe to claim |
| N/A | Not applicable |

**Method:** Grades blend **Verified** evidence (code, migrations, tests, deployments) with **Assumed** production behavior where live click-through was not performed. Percentages below are **estimates**, not measured completion scores.

---

## Readiness by milestone

| Milestone | Rating | Evidence / blockers |
|-----------|--------|---------------------|
| Internal development testing | **A** | Emulator suite 1827 passed |
| Client demonstrations | **B** | Demo legacy path only; hide pay/10-step claims |
| User acceptance testing | **B−** | Staging DB healthy; need seeded accounts + honest scripts |
| Staging deployment | **B** | Vercel previews READY; custom domain / auth gate per build plan may be incomplete |
| Beta release | **C** | Needs prod migration plan + scoped feature set |
| Production release | **D** | 391 commits / 58 migrations behind; no main Vercel deploys found |
| Apple App Store | **N/A** | No native iOS app in repo |
| Google Play Store | **N/A** | No native Android app in repo |

---

## Readiness by component

| Component | Rating | Method | Notes |
|-----------|--------|--------|-------|
| Auth / roles | B | Verified UI+RLS+tests | Prod Auth settings owner-confirm Unknown |
| Properties / units / leases | B | Verified | Admin-centric |
| Maintenance legacy lifecycle | B+ staging / B− prod | Verified tests + schema drift | Worker auto-close caveat |
| Maintenance desired 10-step | **D** | Verified gap | Wave 2 missing |
| Messaging | B− | Verified | New convo placeholder |
| Documents | B | Verified | No e-sign |
| Admin rent + Zelle verify | B | Verified | — |
| Tenant online pay | **F** | Verified disabled | Deferred Stripe |
| Listings admin | B− | Verified | Marketing site separate |
| Notifications delivery | C | Partial | Fenced |
| Native mobile | N/A | Verified SPA | Responsive only |
| Marketing cutover | C / blocked | Docs | Owner DNS/WP |

---

## Release blockers (P0)

1. **No production catch-up path executed** — staging schema/features not on prod.  
2. **Desired lifecycle incomplete** — if launch criteria include landlord verify/price approval/admin verify-close.  
3. **Owner hosting/DNS/Phase 4 actions** incomplete for branded production URLs.  
4. **Honest packaging** — disabled pay and missing workflow gates must not be sold as live.

If launch criteria are **admin-led legacy ops only**, blockers shrink to (1), (3), and packaging (4).

---

## Required before production cut (non-v2)

- Inventory migrations after `20261117090700` and release via `staging → main` with matching apply path ([ADR-0004](../../adr/0004-database-promotion.md))  
- Keep `maintenance_workflow_v2_enabled=false`  
- Confirm Auth settings checklist  
- Smoke test production after migrate (non-destructive then controlled)  
- Vercel production target + hostnames  
- Rollback note on release PR  

## Required for desired lifecycle launch

- Wave 2 RPCs + role UIs + E2E  
- Product decisions (see doc 12)  
- Flag enablement plan on staging then prod  
- Notification/finance Wave 3 as separate train if needed  

---

## Estimated completion percentages (disclosed method)

| Scope | Estimate | Calculation sketch |
|-------|----------|--------------------|
| Legacy portal ops on staging code | **80%** | Major role surfaces wired + tested; placeholders ~20% |
| Desired maintenance lifecycle | **30%** | ~3/10 steps fully as specified; several partial |
| Production parity with staging | **45%** | ~59/117 migrations; UI deploy of main absent |
| Overall “launch ready” if legacy MVP | **55–65%** | Ops usable after prod migrate + hosting |
| Overall “launch ready” if desired workflow required | **35–45%** | Blocked on Wave 2 |

These are **planning estimates**, not audit certifications.
