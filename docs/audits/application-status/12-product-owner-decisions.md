# 12 — Product Owner Decision Register

**Assessment date:** 2026-12-08 (America/New_York)  
**Purpose:** Business rules and requirements that need owner clarification or approval before further implementation or release claims.

Sources: this audit’s gaps + `docs/plans/maintenance-workflow-v2.md` §21 + open PR #156 body themes.

---

## K. Decisions needing owner input

| ID | Topic | Question | Current evidence | Recommendation | Blocks |
|----|-------|----------|------------------|----------------|--------|
| PO-1 | Launch definition | Is **legacy** 5-status maintenance acceptable for production MVP, or must the **desired 10-step** lifecycle ship first? | Legacy works; desired does not | Accept legacy for M1; treat 10-step as M2 | Release messaging, P0 backlog |
| PO-2 | Admin verify-close | Must admin verify completion before close, or is worker close OK until v2? | Worker → Closed today | Require verify-close before claiming “complete workflow” | Wave 2 priority |
| PO-3 | Price authorship interim | Until v2, is admin-set dual pricing the approved business process? | Admin Cost dialog | Explicitly approve interim process | Demo script |
| PO-4 | Landlord scope verification | Required on every request, threshold-only, emergencies exempt, or **not required** (admin triage instead)? | Missing live; v2 plan uses admin `reviewing` | Align audit ask vs v2 plan — pick one | Workflow design |
| PO-5 | Offer model MVP | Targeted offers only vs worker pool self-claim at launch? | Pool RPCs exist; flag off | Keep self-claim **off** for launch | Feature flag |
| PO-6 | Offer/approval expiry | Expiry windows + reminders? | Open in v2 plan | Adopt plan defaults or set numbers | Wave 2 timers |
| PO-7 | Tenant visibility | Show “awaiting owner approval”? Show worker identity before authorization? | Open in v2 plan | Plan proposes No / No | FE copy |
| PO-8 | Worker contact | When can tenants see worker phone/email/company? | Disintermediation concern | Hide email/company; phone on visit day | FE + RLS |
| PO-9 | Payout timing | Pay worker on close vs pay-when-paid? | Open | Accountant + ops | Wave 3 finance |
| PO-10 | Sales tax on repairs | Taxable? | Open | Accountant | Pricing |
| PO-11 | Notification providers | Email/SMS/push vendors, cron, error reporting | Open; fences exist | Choose vendors before live send | Notify enablement |
| PO-12 | Production hostnames | Staging + production URLs? | BUILD_PLAN O7 open | Choose DNS now | Phase 4 |
| PO-13 | WordPress cutover | When to retire compromised WP / launch Next.js marketing? | deferred-work | Schedule cutover | Brand/security |
| PO-14 | Terminology #156 open rows | Confirm payments copy, alerts flag, doc audience questions in PR body | #156 | Answer in PR then merge | #156 |
| PO-15 | Branch lineage for Wave 2 | Continue `trusting-babbage` vs rebase `sweet-planck`? | Conflicts on sweet-planck | Prefer current-staging-based slices | Eng sequencing |
| PO-16 | GitHub Issues | Enable Issues for backlog or keep docs-only? | Issues disabled | Enable or keep docs SoT explicit | Process |
| PO-17 | App packaging | Is responsive web the long-term tenant/worker client, or is a native app planned? | No native app | Confirm web-first | Store readiness N/A |
| PO-18 | Auth hardening | Enable leaked-password protection + Auth min length in dashboard? | Ops doc pending owner | Enable | Security |
| PO-19 | Ticket vs Request | Confirm UI noun **Ticket** (reopens terminology D17) | Feedback 2026-12-08 F1 | UI Ticket; keep DB table names for now | Terminology + Replit copy |
| PO-20 | Users vs People | Rename People hub to **Users**? Merge with Portal Accounts? | Feedback F3 | Prefer one clear Users destination | Nav IA |
| PO-21 | Quote margin author | Who adds margin on landlord-facing quote — admin/office or landlord? | Feedback F5 wording conflict | **Admin/office** (matches LG merchant of record) | Wave 2 quote RPCs |
| PO-22 | Technician quote first | Adopt technician-authored quote → admin tech-price approve → admin landlord package → landlord approve? | Feedback F5; amends v2 §21 #1 | Yes — see v2 §22 | Wave 2 + Replit |
| PO-23 | Ticket chat audiences | Customizable participant sets (landlord only, tenant only, both, …)? | Feedback F2 | Yes — chat plan Phase 5 | Chat RLS + Replit composer |
| PO-24 | Document type defaults | Lease visible to landlord+tenant; invoices/reports landlord-only? | Feedback F4 | Yes — type→visibility defaults | Documents |
| PO-25 | Tenant priority | Tenants cannot set ticket priority; admins only? | Feedback F6 | Yes — default Normal | Intake |
| PO-26 | Replit UI scope | New Ticket/quote/chat UI in Replit; this repo keeps Supabase SoT? | Owner note 2026-12-08 | Yes — document surface ownership | Delivery |

**Intake detail:** [`docs/plans/product-feedback-2026-12-08.md`](../../plans/product-feedback-2026-12-08.md).

---

## Already decided (do not re-litigate unless reopened)

| Topic | Decision | Source |
|-------|----------|--------|
| Approval order | Sequential: worker accept → landlord approve | v2 plan |
| Merchant of record | Landlord Gopher | v2 plan |
| Markup / emergency cap / admin schedules / private price threads | Decided in plan | v2 plan |
| MFA requirement | Owner declined required MFA | Advisors / plan notes |
| Live status vocabulary (v1) | Keep Open/Scheduled/In Progress/On Hold/Closed; UI labels New/Assigned/… | deferred-work #11 done |
| Public signup → pending | Chosen over invite-only | deferred-work |
| Landlord portal thin read-only | Intentional for now | deferred-work / code |

---

## Decision workshop agenda (suggested)

1. PO-1 launch definition (15 min) — unblocks everything else  
2. PO-4 scope verify vs admin triage (10 min)  
3. PO-2/PO-3 interim ops rules (10 min)  
4. PO-12/PO-13 hosting & marketing (10 min)  
5. PO-14/#156 copy confirmations (10 min)  
6. Park PO-9/PO-10/PO-11 for finance/notify train  

---

## Approval gate for this audit package

Documentation lives at `docs/audits/application-status/` **locally only**.

**Do not commit or push** until the product owner reviews and approves this assessment package. After approval, a follow-up can commit these docs on a `cursor/*-bbc2` branch and open a PR into `staging`.
