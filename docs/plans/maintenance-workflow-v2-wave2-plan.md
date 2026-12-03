# Maintenance workflow v2: Wave 2 delivery plan

**Status:** DRAFT, owner decisions B–E recorded 2026-12-03 (§3). No Wave 2 code exists yet.
**Base branch:** `staging`.
**Parents:**
- [`maintenance-workflow-v2.md`](maintenance-workflow-v2.md) (the approved design).
- [`maintenance-workflow-v2-rpc-contract.md`](maintenance-workflow-v2-rpc-contract.md) (the Wave 2 RPC contract, with Amendment 1 from this plan).

This document records where the repository stands, the corrections the older plan documents needed, the owner decisions, and the order in which Wave 2 lands as reviewable PRs.

**Wave 2 scope** (parent plan §15, §16):
- **WS-2:** workflow RPCs.
- **WS-3:** client data layer.
- **WS-4b:** role UIs.
- **Added by decision D:** moving existing open requests onto v2.

Finance (WS-5) stays in Wave 3.

**Words.** This plan uses the database's names (`worker`, `office`, `landlord price`) for code and contract items. All UI copy follows the approved [terminology register](../terminology/TERMINOLOGY_DECISION_REGISTER.md); see §7.

---

## 1. Where we start (verified 2026-12-03)

| Item | State | Evidence |
|---|---|---|
| Wave 0 hardening (D1–D6, D8, D9) | Merged to `staging` | `supabase/migrations/20261201120000_w0_*` … `20261202120100_w0_reconcile_staging_127.sql` |
| Wave 1 schema and pricing core | Merged to `staging`, **flag off** | `20261202130000_w1_*` … `20261202140600_w1_reconcile_staging_123_protect.sql`; `Settings.maintenance_workflow_v2_enabled = 'false'` |
| Price versions, lines, offers, offer events, landlord approvals, change orders, visits, the 1:1 workflow table | Exist, RPC-write-only, FORCE RLS | `20261202130200_w1_pricing_tables.sql` |
| `private.compute_maintenance_price`, `create_price_version`, `resolve_markup_rule`, `preview_maintenance_price` | Exist; TS mirror `src/client/lib/pricing.ts` is parity-tested | `20261202130100_w1_pricing_fn.sql`, `tests/requirements/w1-pricing-parity.test.ts` |
| Legacy price snapshot | One `legacy` version per priced v1 request, **taken once at R1**. Later v1 price edits are not in it. | `20261202130600_w1_backfill_legacy_prices.sql` |
| Events log + idempotency helpers | Exist | `20261202130400_w1_events_idempotency.sql` |
| Approval backstop (scheduled / in_progress need a valid approved or emergency version) | Exists as deferred constraint triggers | `20261202140000_w1_backstop_validity.sql` |
| v2 lock in `protect_maintenance_request` | Exists, plus a `v2_adopt` flow for v1 → v2. **No per-flow column allowlist yet**, and non-admin callers still fall through to the legacy checks. | `20261202140600_w1_reconcile_staging_123_protect.sql` |
| WS-4a request page split | **Done.** `request-detail-page.tsx` is 306 lines, with the rest in `components/maintenance/request/*` | |
| WS-7 harness | **Mostly done.** Personas `admin2` / `worker3`, `sqlAs`, `[CAT]` money guards, `[MIG]` pre-migration world, real-Postgres `[CON]` job | `tests/support/harness.ts`, `tests/catalogue/`, `tests/migrations/`, `tests/concurrency/` |
| Request link on office chat | **Shipped as `OfficeMessages.request_id`** | `20261202110000_office_message_request_link.sql` |
| Notifications | **Shipped** (PR #144): durable rows, bell, Resend email, Web Push, captured by triggers on request, history, comment and office writes. **Not v2-aware.** | `20261202170000_notification_tables.sql` … `20261202192200_notification_send_fence.sql`; `docs/ops/notification-delivery.md` |
| Client awareness of v2 | Types only (`workflow_version`, `work_stage`, `row_version` in `types.supabase.ts`) | |
| Legacy price gate | Assignment needs a worker price (v1 rows only) | `20261202202344_require_worker_price_for_assignment.sql` |
| Terminology | 40 decisions approved, including the v2 terms (D22) | `docs/terminology/TERMINOLOGY_DECISION_REGISTER.md` |

**Not verified from the repository:** prerequisites P1 (staging DB rebuild green) and P2 (production backlog released before W0/W1). Confirm both with ops before anything from Wave 2 is promoted past `staging`.

---

## 2. Corrections to the older documents

The documents below were written before notifications, the terminology register and the assignment price gate shipped. The fixes went in as dated notes (terminology decision D40: keep historical wording, add a dated note with the current position). **Where an older document and this plan disagree, this plan and the amended contract win.**

| Document | What was outdated | Fix |
|---|---|---|
| `maintenance-workflow-v2-rpc-contract.md` | §4 names a column WS-2 would add (`maintenance_request_id`); it exists as `request_id`. §0 puts all notification work in Wave 3. One server switch both starts new requests on v2 **and** gates every v2 action, so turning it off would strand adopted requests. No `mr_v2_adopt`. | **Amendment 1** at the top of the contract |
| `maintenance-workflow-v2.md` | "No email, no push"; "split the 1,818-line page"; WS-6 scope; email as phase 2; §21 #26; Appendix B says W0 is local only; "new requests only" rollout; acceptance #10; worker/office/owner wording | Dated status note at the top |
| `tenant-landlord-maintenance-flow-plan.md` | "Prices are optional for Assign" / "Assign stays enabled when prices are empty" (refused since `20261202202344`). The admin intake label is v1-only work, and v1 assignment retires once open requests move to v2. | Dated status note: §3.1 intake label superseded; the ribbon, submit-navigation and phone-error findings still apply |
| `plans/notifications-plan.md` | Says there is no email, push or durable outbox | Marked superseded by `NOTIFICATIONS_IMPLEMENTATION_PLAN.md` and the shipped code |
| `NOTIFICATIONS_IMPLEMENTATION_PLAN.md` | "Implementation has not started" | Status note: shipped to `staging` (PR #144) |
| `IMPLEMENTATION_PLAN.md`, `wave3-plan.md`, `parallel-work-plan.md` | Their "Wave 1/2/3" is the 2026-11 portal programme, not maintenance workflow v2 | Naming note in `IMPLEMENTATION_PLAN.md` |

---

## 3. Decisions

### Recorded 2026-12-03

| | Decision | Outcome |
|---|---|---|
| **A** | Client flag `VITE_FEATURE_MAINTENANCE_V2` as well as the server setting | Yes (parent §19) |
| **B** | Minimum "your turn" notifications in Wave 2 | **Yes:** `offer.received` (technician), `offer.responded` (administrator), `approval.requested` (landlord), `approval.decided` (administrator), `info.requested` (asked party), through the existing capture pipeline. Reminders and escalations stay in Wave 3. |
| **C** | Landlord-filed request: does that landlord still approve the price? | **Yes**, the same path |
| **D** | Existing open requests | **Changed from the draft: they move onto v2.** Every v1 request that is not Completed is adopted when v2 is turned on. Design in §4 slice 2.5. |
| **E** | Landlord billed total for completed v2 requests until Wave 3 invoices | The approved landlord price of the completed request. Invoiced amounts arrive in Wave 3 (parent #24). |

### Still open in parent §21 (block the UI slices only)

The contract already builds on #8 (offer 24h / 4h urgent, approval 48h / 4h urgent), #12 (the tenant never sees "awaiting landlord") and #17 ($0 warranty reopen within 30 days). Those are configurable or reversible.

These still need an owner answer before slice 2.7:

| # | Decision | Recommended default |
|---|---|---|
| 4 | Markup on materials / trip | Materials yes, trip yes, pass-through no, tax never |
| 9 | Targeted vs pool offers | Targeted only in Wave 2 |
| 10 | Technician sees own counter history / bidder count | Own history yes; bidder count never |
| 13 | Tenant sees technician name before authorization | No |
| 14 | Technician contact shown to tenant and landlord | First name only; phone on the visit day. Needs an RLS change to `staff_select` / `tenant_can_see_staff`. Can follow Wave 2. |
| 16 | Cancellation fee after dispatch | Allowed, as a fee line, administrator discretion |

### Needed for adoption (slice 2.5)

| | Decision | Recommended default |
|---|---|---|
| **D1** | An in-flight job (Assigned / In progress / On hold) was never landlord-approved under v2. Ask the landlord now, or record it as agreed? | **Record it as agreed** (`LandlordApprovals.status = 'grandfathered'`). Work is already under way at a price the landlord can already see. Stopping it for an approval would strand tenants. |
| **D2** | An in-flight job with no recorded landlord price | The adoption dry-run lists these. The office enters the missing price before turn-on. Nothing is invented. |
| **D3** | A Completed v1 request reopened after turn-on | Adopt it at reopen, so no open work is left on v1 |

---

## 4. Delivery slices

Each slice is one PR into `staging`, with the flag off and every existing suite green. Migrations have one owner at a time (parent §15), so the database slices run in sequence. 2.6 (client) can start once 2.1 has merged. 2.7 (screens) needs 2.6.

### 2.0 Foundations (WS-2 first migration) — size M

**Contract Amendment 1** (§2).

**Server switches split into two settings:**
- `maintenance_workflow_v2_enabled`: new requests start on v2.
- `maintenance_workflow_v2_actions_enabled`: v2 RPCs accept calls. This is the emergency stop. It is **not** a rollback path once requests have been adopted (see R4).

**Migration `…_w2_flow_foundations`:**
- `protect_maintenance_request`: replace the blanket `v2_*` pass with a **per-flow column allowlist**. For example, `v2_start` may change only `status`, `work_stage`, `started_at` and `row_version`. Shape-check the stage move, then return before the legacy non-admin checks run. Any off-list column raises `V2_WORKFLOW`, for every role.
- `keep_visit_window`: let `v2_schedule` / `v2_reopen` / `v2_reassign` / `v2_adopt` through, and enforce the same window rules.
- Settings defaults (contract §0.3).
- Private helpers, so every RPC opens the same way:
  - `mr_v2_begin(request_id, rpc_name, args_jsonb, expected_version, key)`. It checks the actions switch (`FEATURE_OFF`) and visibility (`P0002`), takes `FOR UPDATE`, checks `NOT_V2`, runs `idem_lookup`, checks the version (`SUPERSEDED`), and sets `lg.mr_flow`.
  - `mr_v2_set_stage(...)`. It sets `work_stage`, and `status` from `legacy_status_for_stage`, together.
  - `mr_v2_event(...)` and `mr_v2_history_note(...)`. History notes are money-free.
  - `mr_v2_finish(...)`, which builds the envelope and runs `idem_store`.
- `private.has_open_offer_to_me(request_id)`, with a **limited-preview** branch in the request, photo and location read paths.

**Tests:**
- `tests/requirements/w2-foundations.test.ts`: every off-list column is refused, for every flow and every role, including administrators.
- `[CAT]` additions; `[MIG]` run on the pre-migration world.

**As built (2026-12-03):** migration `20261203100000_w2_flow_foundations.sql`. Tests are `tests/requirements/w2-foundations.test.ts` and `tests/migrations/w2-foundations-on-existing-data.test.ts`. The flow list is recorded in contract Amendment 1 item 6. Differences from the plan above:
- **Per-flow rules:** the allowlist is a rule per flow (`private.mr_v2_flow_rule`) covering roles, who-may-act scope, columns and stage moves. `protect_maintenance_request` applies it to every `v2_*` write, for administrators and the service role too.
- **Repair flow:** a new `v2_ops` flow serves repairs and test fixtures. It is service role only, with no signed-in user.
- **No `mr_v2_set_stage`:** each RPC sets `status` itself, and W1's stage/status trigger refuses a mismatch.
- **`mr_v2_begin`** also takes the flow, and it runs the idempotency replay before the visibility and version checks. A retry gets its first answer even after the row has moved on. Keys are per caller.
- **Offer preview:** it opens the request row, its photos and the photo files. The address reaches the technician through the 2.1 read RPCs, not through new Units or Properties policies.
- **`[CAT]`:** no new catalogue entries were needed. The existing guards (definer `search_path`, grants, money columns) pass.

### 2.1 Read RPCs — size M

- `get_request_workflow` (four role shapes plus `my_action` / `waiting_on`, contract §1).
- `list_my_offers`, `list_my_pending_approvals`, `admin_workflow_queue`.
- `next_action` as one SQL function, tested over every row of contract §1.
- Leak tests (contract §5), through `sqlAs` and through REST.

### 2.2 Happy path — size L

Covers acceptance #1, #4 and #6.

| RPC | What it does |
|---|---|
| `mr_triage` | Sets priority and category |
| `mr_create_offer` | Creates a version and a targeted offer |
| `mr_worker_respond(accept \| decline)` | Accept creates the landlord approval |
| `mr_landlord_decide(approve \| reject)` | Approve authorizes the job and assigns the technician |
| `mr_record_verbal_approval` | Administrator records a phone approval |
| `mr_schedule_visit` | Creates the visit |
| `mr_start_work` | Start, with server-set times |
| `mr_mark_work_complete` | Stored-photo rule |
| `mr_verify_and_close` | Administrator closes |

- v2 branches of `confirm_maintenance_request_fixed` and `reopen_maintenance_request_not_fixed`.
- `tests/workflows/wf6-negotiation-approval.test.ts`, first part:
  - refusals leave rows unchanged;
  - a replay returns the stored response;
  - a stale version returns `SUPERSEDED`;
  - no `$` in any history note.
- Assert exactly which existing notifications fire at each step (R3).

### 2.3 Negotiation, info loops and decision-B notifications — size L

Covers acceptance #2 and #3.

- Counter (both sides), ask, withdraw, reassign, and landlord ask / reconsider.
- `mr_request_info` / `mr_provide_info`, posting to `OfficeMessages.request_id` or a shared comment.
- The five decision-B event types, with per-audience, money-safe templates and render tests.
- `[CON]` races on real Postgres: accept vs counter; a stale approve after a re-offer; two administrators re-offering.

### 2.4 Exceptions — size L

Covers acceptance #5.

- Hold/resume; change orders with the material-change rule from Settings; emergency declare/ratify (cap, 72h window); `mr_reopen` with a $0 warranty version; `mr_cancel`, including tenant withdraw.
- **Transition-table test** over every (stage, RPC, actor).

### 2.5 Adoption of existing open requests (decision D) — size L

**`mr_v2_adopt(request_id)`** (administrator, or the service role in the batch). It runs under the existing `v2_adopt` flow. It refuses `Closed` and already-v2 requests.

| v1 state | v2 stage | Price and approval |
|---|---|---|
| Open, unassigned (pooled or not) | `submitted` | Pool offer cleared (`mr_v2_no_pool`). Current v1 prices are kept as the composer's starting point. No approval yet. |
| Open with a technician, no visit | `authorized` | Adoption version from **current** v1 prices, `approved`, with a `grandfathered` approval (D1) |
| Scheduled | `scheduled` + a `MaintenanceVisits` row from `scheduled_for` / `scheduled_end_at` | As above |
| In Progress | `in_progress` | As above |
| On Hold | `on_hold`, `hold_kind = 'other'`; the free-text reason is copied to the side table | As above |

- **Re-snapshot.** The R1 `legacy` version can be stale, and only one `legacy` version is allowed per request. Adoption needs a small W1 schema amendment: a version kind `adopted` (markup recorded as an override of the v1 landlord price), which supersedes the R1 snapshot.
- **`admin_v2_adopt_open_requests(p_dry_run boolean)`** first lists every request it would adopt. It also lists every in-flight request it cannot adopt (D2: no landlord or technician price), so the office can fix those before turn-on.
- Adoption writes one `adopted` event per request. It sends no notifications, and the tenant's view does not change.
- **Reopen after turn-on (D3).** The administrator Reopen and the tenant "not fixed" RPC adopt a v1 request before reopening it.
- **Tests:**
  - `[MIG]` pre-migration world with every v1 state: dry-run and run, every row maps as in the table, the backstop holds, no money leaks;
  - WF1/WF3/WF5/R4 still pass for completed v1 requests;
  - `[CON]`: adopting while a legacy client writes the same row.
- **CP2 review:** an independent reviewer reads 2.0–2.5 against the contract before any screen merges.

### 2.6 Client data layer (WS-3) — size M; starts after 2.1 merges

- `src/client/lib/maintenance-workflow.ts`:
  - typed wrappers for every RPC;
  - **zod parsing** of every response;
  - an idempotency key per dialog open;
  - an error mapper from HINT to UI state: `SUPERSEDED` → refetch and Superseded state, `OFFER_CLOSED` → Expired, `FEATURE_OFF` → actions hidden, `40001` → retry once, other HINTs → short next-step copy, never raw Postgres text.
- A `useResource` hook (refetch on focus/visibility, keeps the `loadSeq` guard).
- `VITE_FEATURE_MAINTENANCE_V2`.
- v1 screens render a v2 row read-only, with a link to the new view. They never offer v1 actions the DB will refuse.
- New code stays out of `data.ts` (4,336 lines). `data.ts` only routes v2 rows. The decision-E billed-total change lives here.

### 2.7 Role UIs (WS-4b) — four PRs, each size M–L

Built on a shared `NextActionBanner` driven only by `my_action` / `waiting_on` codes. **Before 2.7a:** register every new label in the terminology dictionary as Pending, and get owner approval (§7).

| PR | Scope |
|---|---|
| **2.7a** | `NextActionBanner`; tenant stepper; tenant info-requested card; tenant withdraw. Money-free; proves the pattern. |
| **2.7b** | Administrator: queue from `admin_workflow_queue`; offer composer (lines, markup, live landlord price / profit / margin from `preview_maintenance_price`, technician picker, scopes, expiry); negotiation history; reassign/withdraw; completion review; status menu limited to legal moves; **adoption dry-run report** |
| **2.7c** | Technician: Technician Offers in My Jobs; offer card (Accept · Counter · Decline · Ask, plus Superseded / Expired / Taken); completion sheet with final lines; change-order sheet. Phone-first. |
| **2.7d** | Landlord: Landlord Approval card (request page + Home); approval tab; re-approval diff; emergency ratify |

Each PR needs:
- render tests for Loading, Empty, Error, Not-available, Superseded and Expired;
- a DOM check that no `$` renders for the tenant, and that the technician and the landlord see only their own figure.

### 2.8 Seeds, e2e and staging turn-on — size M

- v2 seed fixtures: every `work_stage` and approval state, **plus a v1 request in every state for the adoption run**.
- `wf6-priced-job.spec.ts` at 1280 px and 390×844 (non-required in CI at first). `CLICK_THROUGH.md` v2 section.
- **Staging turn-on order:**
  1. deploy the client with the flag on;
  2. run the adoption dry-run;
  3. fix the requests it lists (D2);
  4. turn on both server settings;
  5. run adoption.

  Then CP3 review and a one-week soak.

```
2.0 ─► 2.1 ─► 2.2 ─► 2.3 ─► 2.4 ─► 2.5 ─► CP2 ─┐
        └────► 2.6 ─────────► 2.7a ─► 2.7b ─► 2.7c ─► 2.7d ─► 2.8 ─► CP3 ─► staging soak
```

2.7b, 2.7c and 2.7d touch different folders and can run in parallel once 2.7a is in.

---

## 5. Risks

| | Risk | Mitigation |
|---|---|---|
| R1 | **Over-wide trigger bypass.** A sloppy `v2_*` flow could let a technician change any column. | 2.0's per-flow allowlist, plus the off-list test for every flow and role. Reviewed at CP2. |
| R2 | Migration version clashes with parallel `staging` work (happened in W0 and W1) | Number after the `staging` head when the PR opens; `tests/unit/migration-versions-unique.test.ts`; rebase before merge |
| R3 | Existing notification triggers read v2 rows with v1 meaning | 2.2 asserts what fires per step. RPCs set `lg.notification_action` where v1 meaning is wrong. |
| R4 | **No flag-off rollback after adoption.** Adopted requests can't return to v1, and legacy writes to v2 rows are refused. | Split switches (2.0). Rollback after turn-on is fix-forward, plus Vercel rollback of the client only. Production turn-on waits for the staging soak, a full adoption rehearsal on a production copy, and an on-demand backup. |
| R5 | Server flag on with an old client | 2.6 read-only fallback; turn-on order in 2.8 |
| R6 | PGlite runs one connection | Race cases go in `[CON]` on real Postgres 17 |
| R7 | Adoption on real data meets shapes the seed never had (missing prices, stale visits, pooled rows) | Dry-run report; `[MIG]` world with every v1 state; rehearsal on a production copy before R2 |
| R8 | UX load of four roles × many states | `NextActionBanner` single pattern; 2.7a design-reviewed first |

---

## 6. Wave 2 definition of done

- Every contract RPC exists, is covered by the transition-table test, and passes the leak tests for every persona.
- Parent §20 acceptance **#1–#6, #9 and #11** pass. **#10 is restated:** completed v1 requests keep working (tenant feedback, reopen-with-adoption), and every open v1 request is adopted with its stage, technician and visit unchanged. #7 and #8 are finance, in Wave 3.
- `wf6` e2e passes at 1280 px and 390 px.
- CP2 and CP3 reviews are signed off.
- Staging runs for one week with both switches on and adoption done. Production stays off until the owner approves R2.

---

## 7. Terminology for Wave 2 copy

Approved labels to use (register IDs in brackets). Internal codes (`worker`, `office`, `waiting_on`) stay as they are.

| Concept in the plans | UI label |
|---|---|
| Worker / maintenance role | Maintenance Technician [D03]; "Assignee" for the assigned person [D07] |
| v2 targeted offer / legacy pool job | Technician Offer / Available Job [D22] |
| Landlord price approval | Landlord Approval [D22] |
| Worker comp / landlord price / amounts | Technician Pay / Landlord Price / Maintenance Amounts; aggregate: Completed Maintenance Total [D12] |
| Office / admin | Landlord Gopher Team (contact); Administrator (role) [D01]; "Message the Landlord Gopher Team" [D24] |
| Assign / schedule / window | Assign Technician / Schedule Visit / Arrival Window / Follow-Up Date [D19] |
| Completion, tenant check | Completed / Work Summary / Completion Photo / Tenant Feedback [D20] |
| Unassigned queue / open count | Needs Assignment / Open Requests [D08] |
| Message channels | Shared Message / Internal Message / Landlord Gopher Notes [D10] |
| Priority | High Priority / Emergency [D09] |
| Events | Visit Scheduled / Work Completed / Assignment Released [D27] |

**New labels needing an entry before 2.7.** These have no approved wording yet; candidates are in the plans: counter-offer, decline, ask a question, withdraw offer, reassign, change order, verify and close, cancel request, withdraw request, superseded, expired, emergency make-safe, ratify / dispute, and the tenant stepper steps.
