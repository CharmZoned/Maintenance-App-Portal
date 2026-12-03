# Maintenance workflow v2: Wave 2 delivery plan

**Status:** DRAFT for owner review (2026-12-03). No Wave 2 code exists yet.
**Base branch:** `staging`.
**Parents:**
- [`maintenance-workflow-v2.md`](maintenance-workflow-v2.md) (the approved design: §3 rules, §5 states, §6 matrix, §10, §21 decisions).
- [`maintenance-workflow-v2-rpc-contract.md`](maintenance-workflow-v2-rpc-contract.md) (the frozen Wave 2 RPC contract).

This document does not change the design. It records where the repository stands today, the changes the contract needs, the decisions that block work, and the order in which Wave 2 lands as reviewable PRs.

**Wave 2 scope** (parent plan §15, §16):
- **WS-2:** workflow RPCs.
- **WS-3:** client data layer.
- **WS-4b:** role UIs.

Finance (WS-5) stays in Wave 3. Notifications are discussed in §3, decision B.

---

## 1. Where we start (verified 2026-12-03)

| Item | State | Evidence |
|---|---|---|
| Wave 0 hardening (D1–D6, D8, D9) | Merged to `staging` | `supabase/migrations/20261201120000_w0_*` … `20261202120100_w0_reconcile_staging_127.sql` |
| Wave 1 schema and pricing core | Merged to `staging`, **flag off** | `20261202130000_w1_*` … `20261202140600_w1_reconcile_staging_123_protect.sql`; `Settings.maintenance_workflow_v2_enabled = 'false'` |
| Price versions, lines, offers, offer events, landlord approvals, change orders, visits, the 1:1 workflow table | Exist, RPC-write-only, FORCE RLS | `20261202130200_w1_pricing_tables.sql` |
| `private.compute_maintenance_price`, `create_price_version`, `resolve_markup_rule`, `preview_maintenance_price` | Exist; TS mirror `src/client/lib/pricing.ts` is parity-tested | `20261202130100_w1_pricing_fn.sql`, `tests/requirements/w1-pricing-parity.test.ts` |
| Events log + idempotency helpers (`idem_lookup` / `idem_store` / `idem_request_hash`) | Exist | `20261202130400_w1_events_idempotency.sql` |
| Approval backstop (scheduled / in_progress need a valid approved or emergency version) | Exists as deferred constraint triggers | `20261202140000_w1_backstop_validity.sql` |
| v2 lock in `protect_maintenance_request` (v2 columns move only under `lg.mr_flow = 'v2_*'`) | Exists. **No per-flow column allowlist yet**, and non-admin callers still fall through to the legacy checks | `20261202140600_w1_reconcile_staging_123_protect.sql` |
| v2 insert defaults, `row_version` bump, status ↔ stage check, no hard delete | Exist | `20261202130000_w1_request_workflow_columns.sql` |
| WS-4a request page split | **Done.** `request-detail-page.tsx` is 306 lines, with the rest in `components/maintenance/request/*` | |
| WS-7 harness | **Mostly done.** Personas `admin2` / `worker3`, `sqlAs`, `[CAT]` money guards, `[MIG]` pre-migration world, real-Postgres `[CON]` job | `tests/support/harness.ts`, `tests/catalogue/`, `tests/migrations/`, `tests/concurrency/` |
| Request link on office chat | **Shipped as `OfficeMessages.request_id`** (landlord wave A2) | `20261202110000_office_message_request_link.sql` |
| Notifications | **Shipped separately:** durable rows, a bell, email (Resend) and push, captured by triggers on request, history, comment and office writes. **Not v2-aware.** | `20261202170000_notification_tables.sql` … `20261202192200_notification_send_fence.sql` |
| Client awareness of v2 | Types only (`workflow_version`, `work_stage`, `row_version` in `types.supabase.ts`). No RPC wrappers, flag or screens. | |
| Legacy price gate | Assignment needs a worker price (v1 rows only) | `20261202202344_require_worker_price_for_assignment.sql` |

**Not verified from the repository:** prerequisites P1 (staging DB rebuild green) and P2 (production backlog released before W0/W1). Confirm both with ops before anything from Wave 2 is promoted past `staging`.

---

## 2. Contract amendments needed before WS-2 starts

Each item is a small edit to `maintenance-workflow-v2-rpc-contract.md`, made by the orchestrator in the first PR (slice 2.0).

1. **§4 column name.** The contract says WS-2 adds `OfficeMessages.maintenance_request_id`. The column already exists as `request_id`, with an author check in `office_messages_insert`. Use it, and drop the "WS-2 adds" text.
2. **§0 notifications.** The contract says "notification fan-out … is Wave 3". The infrastructure now exists, and its capture triggers already fire on v2 rows with v1 meaning (see §5 risk R3). Add a line that WS-2 must at least keep the existing capture correct on v2 rows. Decision B covers new event types.
3. **`mr_v2_adopt`.** It is in plan §10 but not in the contract. Record it as **out of Wave 2** (decision D).
4. **Landlord-filed requests** (#111, `submitted_by_landlord_id`). Say whether the landlord-approval step still runs when the reporter is the owning landlord (decision C).
5. **Rollout order.** Add a rule that the server flag may be turned on in an environment only after the v2 client is deployed there. The legacy admin screens fail on v2 rows with `V2_WORKFLOW` errors, by design.

---

## 3. Decisions needed

### Already defaulted by the contract (confirm or change)

These are open in parent §21. The contract already builds on the recommended default.

| # | Decision | Default the contract uses |
|---|---|---|
| 8 | Offer and approval expiry | Offer 24h (4h urgent); approval 48h (4h urgent). Settings keys, tunable. |
| 12 | Tenant sees "awaiting owner approval"? | No: the tenant's `waiting_on` is never `landlord` |
| 17 | Warranty reopen pricing | $0 warranty version, tenant reopen within 30 days |

### Block the UI slices (2.6) only

| # | Decision | Recommended default |
|---|---|---|
| 4 | Markup on materials / trip | Materials yes, trip yes, pass-through no, tax never (matches `markup_applies` defaults) |
| 9 | Targeted vs pool offers | Targeted only in Wave 2 |
| 10 | Worker sees own counter history / bidder count | Own history yes; bidder count never |
| 13 | Tenant sees worker name before authorization | No |
| 14 | Worker contact shown to tenant and landlord | First name only; phone on the visit day. **Needs an RLS change to `staff_select`.** Can ship after Wave 2. |
| 16 | Cancellation fee after dispatch | Allowed, as a fee line, admin discretion |

### New in this plan

| | Decision | Recommendation |
|---|---|---|
| **A** | Ship Wave 2 behind a client flag `VITE_FEATURE_MAINTENANCE_V2` as well as the server setting | Yes (parent §19). Staging gets both; production stays off until the soak. |
| **B** | Workers and landlords need to *know* when it is their turn. Add the minimum "your action" notifications in Wave 2? | **Yes, minimum set:** `offer.received` (worker), `offer.responded` (admin), `approval.requested` (landlord), `approval.decided` (admin), `info.requested` (asked party). Use the existing capture pipeline. Reminders and escalations stay in Wave 3. Without these, every v2 job stalls until someone checks a page. |
| **C** | Landlord-filed request: does that landlord still approve the price? | Yes, the same path. Filing a problem is not agreeing to a price. |
| **D** | Move existing open v1 requests onto v2 (`mr_v2_adopt`)? | No. v2 applies to new requests only (parent §19 R2). v1 rows finish on v1. |
| **E** | Landlord "billed spend" for closed v2 requests until Wave 3 invoices exist | Use the approved landlord price of the closed request. Legacy price tables are guarded for v2 rows, so today v2 rows would silently read $0. Switch to invoiced amounts in Wave 3 (decision #24). |

---

## 4. Delivery slices

Each slice is one PR into `staging`, with the flag off and every existing suite green. Migrations have a single owner at a time (parent §15), so slices 2.0–2.4 run in sequence. 2.5 can start once 2.1 has merged. 2.6 needs 2.5.

### 2.0 Foundations (WS-2 first migration) — size M

**Contract amendments:** the edits in §2.

**Migration `…_w2_flow_foundations`:**
- `protect_maintenance_request`: replace the blanket `v2_*` pass with a **per-flow column allowlist**. For example, `v2_start` may change only `status`, `work_stage`, `started_at` and `row_version`. Shape-check the stage move, then return before the legacy non-admin checks run. Any column outside the flow's list raises `V2_WORKFLOW`, for every role.
- `keep_visit_window`: let `v2_schedule` / `v2_reopen` / `v2_reassign` through, and enforce the same window rules.
- Settings defaults (contract §0.3).
- Private helpers, so every RPC opens the same way:
  - `mr_v2_begin(request_id, rpc_name, args_jsonb, expected_version, key)`. It checks the switch (`FEATURE_OFF`) and visibility (`P0002`), takes `FOR UPDATE`, checks `NOT_V2`, runs `idem_lookup`, checks the version (`SUPERSEDED`), and sets `lg.mr_flow`.
  - `mr_v2_set_stage(...)`. It sets `work_stage`, and `status` from `legacy_status_for_stage`, together.
  - `mr_v2_event(...)`, which writes one event row.
  - `mr_v2_history_note(...)`, which writes a money-free history row for a same-status step.
  - `mr_v2_finish(...)`, which builds the envelope and runs `idem_store`.
- `private.has_open_offer_to_me(request_id)`. Add a **limited-preview** branch to the request, photo and location read paths (no comments, no tenant contact).

**Tests:**
- `tests/requirements/w2-foundations.test.ts`: the allowlist refuses out-of-list columns for every flow and every role, including admins.
- `[CAT]` additions for any new SECURITY DEFINER function.
- `[MIG]` run on the pre-migration world.

### 2.1 Read RPCs — size M

- `get_request_workflow`, with four role shapes plus `my_action` / `waiting_on` exactly as in contract §1.
- `list_my_offers`, `list_my_pending_approvals`, `admin_workflow_queue`.
- `next_action` logic as one SQL function, unit-tested over every (stage × approval state × role) row in contract §1.
- **Leak tests (contract §5):**
  - The tenant gets no money and never `landlord`.
  - The worker sees only their own offer.
  - The landlord sees only the landlord price, and only once sent.
  - Run each through `sqlAs` and through REST.

### 2.2 Happy path — size L

Covers business acceptance #1, #4 and #6.

| RPC | What it does |
|---|---|
| `mr_triage` | Sets priority and category |
| `mr_create_offer` | Creates a version and a targeted offer |
| `mr_worker_respond(accept \| decline)` | Accept creates the landlord approval |
| `mr_landlord_decide(approve \| reject)` | Approve authorizes the job and assigns the worker |
| `mr_record_verbal_approval` | Admin records a phone approval |
| `mr_schedule_visit` | Creates the visit and mirrors `scheduled_for` |
| `mr_start_work` | Start, with server-set times |
| `mr_mark_work_complete` | Stored-photo rule, final lines |
| `mr_verify_and_close` | Admin closes |

- v2 branches of `confirm_maintenance_request_fixed` and `reopen_maintenance_request_not_fixed`.
- `tests/workflows/wf6-negotiation-approval.test.ts`, first part: the full path as four personas.
  - Every refusal leaves rows and history unchanged.
  - A replay with the same key returns the stored response.
  - A stale `row_version` returns `SUPERSEDED`.
  - A final scan finds no `$` in any history note.
- **Existing notification capture on v2 rows (R3).** Assert what fires at each step: `request.assigned` at authorization, `work.completed` at `work_completed`, and none for the money steps.

### 2.3 Negotiation and info loops — size L

Covers business acceptance #2 and #3.

- `mr_worker_respond(counter | ask)` and `mr_admin_respond(accept_counter | counter | reject_counter)`.
- `mr_withdraw_offer` and `mr_reassign`. The approved version survives a same-price re-offer.
- `mr_landlord_decide(ask | reconsider)`.
- `mr_request_info` / `mr_provide_info`. These post to `OfficeMessages` (with `request_id`) for workers and landlords, and to a `tenant_visible` comment for tenants.
- Concurrency (`[CON]`, real Postgres):
  - accept vs counter;
  - a stale landlord approve after a re-offer;
  - two admins re-offering at once.

### 2.4 Exceptions — size L

Covers business acceptance #5.

- `mr_hold` / `mr_resume`.
- `mr_propose_change_order` / `mr_decide_change_order`, with the material-change rule (decision #5) read from Settings.
- `mr_declare_emergency` / `mr_ratify_emergency`, with the cap and the 72h window.
- `mr_reopen` (admin, and the tenant branch from 2.2) with a $0 warranty version.
- `mr_cancel`, including tenant withdraw in `submitted` / `reviewing`.
- **Transition-table test:** every (stage, RPC, actor) combination either reaches the expected stage or raises the expected HINT. One generated table drives both the test and the code review.
- **CP2 review:** an independent reviewer reads 2.0–2.4 against the contract before any UI merges.

### 2.5 Client data layer (WS-3) — size M; starts after 2.1 merges

- `src/client/lib/maintenance-workflow.ts`:
  - typed wrappers for every RPC;
  - **zod parsing of every response** (zod is already a dependency);
  - an idempotency key per dialog open;
  - an error mapper from HINT to UI state: `SUPERSEDED` → refetch and Superseded state, `OFFER_CLOSED` → Expired, `FEATURE_OFF` → hide v2 actions, `40001` → retry once, other HINTs → short next-step copy, never the raw Postgres text.
- A `useResource` hook: refetches on focus/visibility and keeps the existing `loadSeq` stale-response guard.
- `VITE_FEATURE_MAINTENANCE_V2` in `feature-flags.ts`.
- **v1 screens on v2 rows:** while the client flag is off, the legacy request page renders a v2 row read-only with "Open in the new workflow", and does not offer v1 actions that the DB will refuse.
- **Keep it out of `data.ts`** (4,336 lines). `data.ts` only routes v2 rows to the new module.

### 2.6 Role UIs (WS-4b) — four PRs, each size M–L

Built on the shared `NextActionBanner` (parent §7), driven only by `my_action` / `waiting_on` codes.

| PR | Scope | Notes |
|---|---|---|
| **2.6a** | `NextActionBanner`; tenant stepper (Reported → Reviewing → Scheduled → In progress → Completed → Your check); tenant info-requested card; tenant withdraw | Smallest and money-free. Proves the banner pattern. |
| **2.6b** | Admin: queue tabs from `admin_workflow_queue`; offer composer (lines, markup, live landlord price / profit / margin from `preview_maintenance_price`, worker picker, scopes, expiry); negotiation history; reassign/withdraw; completion review → Verify & close; status menu limited to legal moves for v2 rows | The largest. The composer replaces the free Cost dialog and "Assign & schedule" for v2 rows only. |
| **2.6c** | Worker: "Offers for you" inbox in My jobs; offer card (Accept · Counter · Decline · Ask, plus Superseded / Expired / Taken states); completion sheet with final lines; change-order sheet | Phone-first: 44px targets, bottom sheets |
| **2.6d** | Landlord: approval card (request page + Home attention); "Awaiting your approval" tab; re-approval diff "$X → $Y"; emergency ratify | |

Each PR needs:
- Render tests for every state (Loading, Empty, Error, Not-available, Superseded, Expired).
- A DOM assertion that no `$` renders for the tenant, and that only the viewer's own figure renders for the worker or landlord.

### 2.7 Notification glue — size M; only if decision B is yes

- Add the five event types to `notification_captured_event_types()`, emitted from the RPCs through `notification_begin_action`.
- Add per-audience templates (money-free for tenants; never the landlord price to a worker).
- Add render tests per audience.

### 2.8 Seeds, e2e and staging turn-on — size M

- v2 seed fixtures: one request in every `work_stage` and approval state, in `tests/emulator/seed.ts`, `scripts/staging/seed.ts` and the demo world.
- `wf6-priced-job.spec.ts`, four roles, at 1280 px and 390×844, covering the happy path, negotiation, reject/reconsider, change order, emergency, cancel and reopen. Non-required in CI at first.
- `docs/staging/CLICK_THROUGH.md` v2 section.
- Turn both flags on in staging. **CP3 review**, then a one-week soak (parent §19).

```
2.0 ─► 2.1 ─► 2.2 ─► 2.3 ─► 2.4 ─► CP2 ─┐
        └────► 2.5 ───────────► 2.6a ─► 2.6b ─► 2.6c ─► 2.6d ─► 2.8 ─► CP3 ─► staging soak
                     2.7 (after 2.3, if B = yes) ──────────────────┘
```

2.6b, 2.6c and 2.6d touch different folders. They can run in parallel once 2.6a has landed the banner and 2.5 is stable.

---

## 5. Risks

| | Risk | Mitigation |
|---|---|---|
| R1 | **Over-wide trigger bypass.** A `v2_*` flow today skips every legacy non-admin check once it passes the v2 lock, so a sloppy RPC could let a worker change any column. | 2.0's per-flow allowlist plus the test that tries every off-list column for every flow and role. Reviewed at CP2. |
| R2 | Migration version clashes with parallel `staging` work (this happened in W0 and W1). | Number each slice after the current `staging` head when the PR opens. `tests/unit/migration-versions-unique.test.ts` already guards duplicates. Rebase before merge. |
| R3 | **Existing notification triggers read v2 rows with v1 meaning.** | 2.2 asserts exactly what fires per step. Where v1 meaning is wrong, the RPC sets `lg.notification_action` itself. |
| R4 | **Server flag on with the old client.** Admin legacy actions on v2 rows fail. | §2 item 5 rollout rule; 2.5 read-only fallback. |
| R5 | PGlite runs one connection, so race tests prove nothing there. | Race cases go in `[CON]` on real Postgres 17 (CI job exists). |
| R6 | UX load of four roles × many states | `NextActionBanner` single pattern; 2.6a lands first and is design-reviewed before 2.6b–d. |
| R7 | Landlord dashboards show $0 billed for closed v2 requests | Decision E, done in 2.2's data-layer routing |

---

## 6. Wave 2 definition of done

- Every contract RPC exists and is covered by the transition-table test. Leak tests pass for every persona.
- Parent §20 business acceptance **#1–#6, #9, #10 and #11** pass. #7 and #8 are finance, in Wave 3.
- `wf6` e2e passes at 1280 px and 390 px. Existing WF1/WF3/WF5/R4 suites pass with the server flag on and off.
- CP2 and CP3 independent reviews are signed off. The contract and this doc are updated.
- Staging runs with both flags on for one week with no Sev-1/2 issues. Production stays off until the owner approves R2.
