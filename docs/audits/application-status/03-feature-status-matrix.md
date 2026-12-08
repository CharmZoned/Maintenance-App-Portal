# 03 — Comprehensive Feature Status Matrix

**Assessment date:** 2026-12-08 (America/New_York)  
**Codebase:** `staging` @ `1ef937c`  
**Status definitions:** Complete · Pending Verification · In Progress · Pending Review · Partially Implemented · On Hold · Blocked · Not Started · Unknown

**Important:** “Complete” here means **implemented and wired in staging-shaped code + covered by automated tests where noted**. It does **not** mean verified on production or that a hosted multi-role demo was re-run in this pass.

**Roles:** A=Admin · L=Landlord · T=Tenant · M=Maintenance worker

---

## User and access management

| Feature | Status | Roles | FE | BE/DB | Tests | Deploy | Related | Outstanding / next |
|---------|--------|-------|----|-------|-------|--------|---------|-------------------|
| Registration / login | Complete | All | Login/signup UI | Supabase Auth | r1, wf2/wf4 | Staging preview; prod older | — | Prod Auth settings owner-confirm |
| Password recovery | Complete | All | Reset page | Auth | Unit/auth paths | Same | — | — |
| Account approval queue | Complete | A | Users + People Approvals | `set_account_status`, role assign RPCs | r2, wf4 | Staging ahead of prod | — | Manual Phase 2 QA still listed historically in deferred-work |
| Role-based shells / route clamps | Complete | All | `app.tsx`, `safe-redirect.ts` | JWT claims hook + `user_roles` | Portal screen tests | Staging | — | — |
| Profile / security / notification prefs | Complete | All | Account page | Prefs tables/RPCs | Partial | Staging | #144 | Delivery still gated |
| Invite-only auth | On Hold | — | Public signup | Product choice | — | — | deferred-work | Revisit if abuse |
| Admin / landlord / tenant / worker mgmt | Complete | A | People tabs | Staff/Landlords/Tenants/links | r7, r8 | Staging | — | Landlord self-serve portfolio Not Started by design |
| Account activate/deactivate | Complete | A | Approve/reject/suspend | `account_status` | r2 | Staging | — | — |

---

## Property and unit management

| Feature | Status | Roles | FE | BE/DB | Tests | Deploy | Related | Outstanding / next |
|---------|--------|-------|----|-------|-------|--------|---------|-------------------|
| Property CRUD | Complete | A mutate; L read | Properties pages | Properties RLS | r3 | Staging | — | Landlord create = deferred |
| Unit CRUD | Complete | A | Unit dialog/page | Units | r3 | Staging | — | — |
| Landlord–property association | Complete | A/L | Directory + ownership helpers | `landlord_id` helpers | r7 | Staging | — | — |
| Tenant–unit association | Complete | A | Leases / tenants | LeaseTenants | r3 | Staging | — | Direct unit picker on tenant dialog deferred |
| Occupancy / readiness statuses | Complete | A/L | Property/unit fields | Columns | — | Staging | — | — |
| Property documents / images | Complete | A/L/T | Documents pages | PropertyDocuments + storage | r5 | Staging | — | Preview/e-sign Missing |
| Listing / marketing management | Partially Implemented | A | Listings editor + publish | Listing tables | r10 | Staging portal; marketing site separate | #152 | WordPress cutover / hostname owner-gated |

---

## Maintenance management

| Feature | Status | Roles | FE | BE/DB | Tests | Deploy | Related | Outstanding / next |
|---------|--------|-------|----|-------|-------|--------|---------|-------------------|
| Request creation | Complete | T/L/A | Dialogs + landlord report page | Insert RLS + idempotency | wf1, r4 | Staging | — | — |
| Landlord scope verification | Not Started (live) | L | Read-only | No UPDATE for landlords | — | — | Desired workflow | Product decision + v2/UI |
| Worker assignment | Complete | A | Assign dialog | UPDATE + price required | wf1 | Staging (migration `20261202202344`) | #151 | Pool self-claim flag off |
| Pricing / estimates | Partially Implemented | A sets; L/M read | Cost dialog | Dual price tables | wf3 | Staging; **not** on prod | — | Worker propose + landlord approve Missing |
| Landlord pricing approval | Not Started (live) | L | Display only | `LandlordApprovals` schema only | w1-schema | Staging schema | v2 plan | Wave 2 RPCs |
| Scheduling | Complete | A | Assign/schedule | `scheduled_for` + protect trigger | wf1 | Staging | — | Visits table unwired without v2 |
| Communications on request | Complete | All | Comments + office link | Comments + OfficeMessages | r6 | Staging | — | New admin convo Placeholder |
| Status tracking | Partially Implemented | All | 5 UI labels | 5 DB statuses + history | wf1 | Staging | — | Desired 14-stage lifecycle Missing |
| Supporting docs / photos | Complete | Role-gated | Photos card | Storage + bind policies | wf5, w0 | Staging | — | — |
| Completion verification (admin) | Not Started (live) | A | No verify step | Worker may set Closed | wf5 | Staging | Desired step 9 | Wave 2 `mr_verify_and_close` |
| Request closure | Partially Implemented | M/A | Complete → Closed | Closed = terminal | wf1/wf5 | Staging | — | Split work_completed vs closed = v2 only |
| Maintenance history | Complete | Role-gated | Timeline | StatusHistory | — | Staging | — | — |
| v2 workflow engine | Partially Implemented | — | No client module | Wave 1 tables; flag false | w1-schema | Staging only | #128/#129; unmerged W2 | Wave 2 RPCs In Progress off-branch |

---

## Communications

| Feature | Status | Roles | FE | BE/DB | Tests | Deploy | Related | Outstanding / next |
|---------|--------|-------|----|-------|-------|--------|---------|-------------------|
| In-app messaging | Complete | All | Messages pages | OfficeMessages | r6 | Staging | — | Admin new thread coming soon |
| Maintenance conversations | Complete | All | Request comments | MaintenanceRequestComments | wf1 | Staging | — | — |
| Push notifications | Partially Implemented | All | Runtime + prefs | Edge dispatch on staging | r6 | Staging functions; prod none | deferred WS-L | Providers/fences |
| Email notifications | Partially Implemented | — | — | Outbox + fences | — | Staging; send gated | notifications plan | Owner provider decisions |
| Unread indicators | Complete | All | Badges | Thread reads / NotificationReads | r6 | Staging | — | — |

---

## Documents

| Feature | Status | Roles | FE | BE/DB | Tests | Deploy | Related | Outstanding / next |
|---------|--------|-------|----|-------|-------|--------|---------|-------------------|
| Lease / property / unit docs | Complete | A/L/T | Documents UIs | PropertyDocuments visibility | r5 | Staging | — | In-app preview / e-sign Missing |
| Maintenance docs / photos | Complete | Role-gated | Request media | maintenance-photos bucket | wf5 | Staging | — | — |
| Upload / download | Complete | Role-gated | Signed URLs | Path bind + MIME allowlist | r5 | Staging | — | — |
| Role-based visibility | Complete | A/L/T | Visibility controls | RLS | r7/r5 | Staging | — | Staff title edit after widen visibility deferred |

---

## Payments and financial management

| Feature | Status | Roles | FE | BE/DB | Tests | Deploy | Related | Outstanding / next |
|---------|--------|-------|----|-------|-------|--------|---------|-------------------|
| Rent charges / ledger | Complete | A; L read; T read | Rent pages | RentCharges/Payments RPCs | r7 payments | Staging | — | Export disabled for tenant |
| Stripe / card / ACH pay | On Hold / Placeholder | T | Overlays disabled | Edge functions on hold | — | Not UI-wired | Stripe plan #149 | Separate cycle |
| Stripe Connect | Not Started | — | — | Plan only | — | — | Stripe plan | — |
| Zelle tracking | Partially Implemented | A verify; T UI disabled | Admin Zelle verify | Method allow + report flows | r9 | Staging | — | Hardcoded example recipient in overlay |
| Outstanding balances | Complete | A/L/T views | Dashboards / rent | Aggregates | — | Staging | — | — |
| Maintenance pricing / expenses | Partially Implemented | A | Cost dialog | Worker/landlord price tables | wf3 | Staging | — | Negotiation Missing |
| Owner approvals (money) | Not Started (live) | L | — | LandlordApprovals schema | — | — | v2 | Wave 2 |

---

## Dashboards and reporting

| Feature | Status | Roles | FE | BE/DB | Tests | Deploy | Related | Outstanding / next |
|---------|--------|-------|----|-------|-------|--------|---------|-------------------|
| Admin dashboard | Complete | A | KPIs / attention | Aggregates | admin-dashboard.db | Staging | — | SQL aggregate RPC deferred |
| Landlord home | Complete | L | Ops overview | Read queries | — | Staging | — | Some data gaps (e.g. assignee name TODO) |
| Tenant home | Partially Implemented | T | Summary | Live data | tenant-home tests | Staging | — | Support contact env fallbacks |
| Worker my jobs | Complete | M | My jobs | Assignments | my-jobs tests | Staging | — | Self-claim off |
| Calendar | Complete | A/M | Thin month view | Existing dates | smoke | Staging | WS-O | Lean queries deferred |
| Reporting / exports | Not Started / Placeholder | — | Export unavailable | — | — | — | — | — |

---

## Cross-cutting notes

- **Frontend root:** `src/client/` (single Vite SPA). No native mobile app in this repo.  
- **Feature flags:** `src/client/lib/feature-flags.ts` — `workerSelfClaim` and `staffWorkProfile` default **off**.  
- **Production deploy gap:** Features marked Complete on staging code may be **Absent or older** on production DB (`bgjkjtfgrfiszbzatriq` ends at `20261117090700`). See [06-database-backend-audit.md](./06-database-backend-audit.md).
