# Maintenance workflow v2: pricing, negotiation, approval and settlement

**Status:** APPROVED 2026-12-01 to begin Wave 0 (hardening) and the test harness. Owner decisions are recorded in §21. Later waves start after each checkpoint review.
**Date:** 2026-12-01
**Base branch:** `staging`. Production is `main` ([ADR-0001](../adr/0001-environments-and-promotion.md)).
**Inputs:** seven parallel discovery audits, consolidated and cross-checked by the orchestrator:
1. Database
2. Security / RLS
3. Workflow / backend
4. Finance / payments
5. UX + frontend
6. Notifications
7. QA / DevSecOps

The orchestrator re-verified every high-severity finding against the migrations.

Each finding cites `file:line`. **[F]** marks a fact verified in the repository. **[R]** marks a recommendation. **[D]** marks an owner decision that is still open (see §21).

> **Terminology note (2026-12-03).** This document predates the approved terminology in [docs/terminology/](../terminology/README.md). Earlier labels are kept for searchability; current equivalents: “Billed” → **Completed Maintenance Amount** and “Worker price” → **Technician Pay** (D12); “New request” → **Request Maintenance** (D18); “Visible to tenant” → **Shared Message** and “Staff notes” → **Landlord Gopher Notes** (D10); “Tenant check” → **Tenant Feedback** (D20); “Payment history” → **Tenant Payment History** (D28); “Job offers” → **Available Job**, with **Technician Offer** for targeted v2 offers (D22); “Inbox” → **Messages** (D23).

---

## 1. Executive summary

The portal already has the skeleton of this workflow. The problem is that the money and approval parts are thin and unsafe to build on:

- **Two audience-split price tables already exist [F].** `MaintenanceRequestWorkerPrices` and `MaintenanceRequestLandlordPrices` (`20261118190000_worker_job_pool.sql:120-133`, `numeric(10,2)`) are hidden from the wrong audience. They are the right *shape*. But each holds one mutable value with no history, no markup and no profit, and landlords can see their price the moment an admin types it. The admin writes both with two separate client upserts (`src/client/lib/data.ts` `setRequestPrice`), even after a job is closed.
- **There is a worker job pool [F]**, but it is behind a flag that is off (`VITE_FEATURE_WORKER_SELF_CLAIM`). The launch path is "admin assigns, worker never accepts". The `offer_maintenance_request` RPC exists, but no client code calls it.
- **No landlord approval, change order, cancellation or admin verification exists [F].** "Completed" in the UI is DB `Closed`, set directly by the worker. Billing reports treat *any* Closed request with a price as "billed" (`src/client/lib/billed-spend.ts`).
- **There is no server-side transition matrix [F].** Admins bypass every guard in `private.protect_maintenance_request` (`20261124120000_request_completion_fixes.sql:90`) and can jump to any status from the UI.
- **Notifications are derived client-side from status history and are not durable [F]**. There is no email and no push.

**Core recommendation [R].** Build the workflow as an **expand-only, RPC-driven, versioned** layer beside today's model, gated per request by `workflow_version = 2`:

1. **Three independent axes:**
   - **Operational** `work_stage`, a new column on the request that keeps legacy `status` in sync through a trigger.
   - **Approval**, held per immutable **price version**.
   - **Financial**, derived from append-only ledgers.
2. **Money never touches `MaintenanceRequests`.** That row is readable by tenant, landlord, assigned worker and pool workers, is selected with `select("*")`, and is broadcast over Realtime with `REPLICA IDENTITY FULL`. All money lives in side tables: admin-only, or scoped to one audience.
3. **Integer cents (`bigint`) and basis points (`int`).** One canonical SQL pricing function does a single half-up rounding step. The TypeScript mirror is only for live preview and is parity-tested against the SQL function.
4. **Sequential approval.** The landlord sees a price only after the worker accepts it. Phase 2 adds a per-landlord "auto-approve up to $X" limit to win back latency.
5. **Every workflow write is a SECURITY DEFINER RPC.** Each one takes the expected row version plus an idempotency key and writes one append-only workflow event. That event is the audit trail and also the notification source.
6. **Fix the existing security and integrity defects first ("Wave 0": D1–D6, D8, D9).** Several would become money leaks once prices are versioned. D7 is closed by the v2 design itself (§9). D10 is an owner decision.

The plan delivers an **MVP in 4 waves**: hardening, data foundation, workflow and UI, then finance. Email and push, auto-approval limits, Stripe and payouts come later.

---

## 2. Existing system assessment

### 2.1 Architecture (facts)

| Layer | Today |
|---|---|
| App | One Vite + React 19 SPA with role shells for admin/staff, landlord, tenant and maintenance worker. Routing is a hand-rolled pushState router (`src/client/hooks/use-router.ts`). There is **no native mobile app**: "mobile" means the responsive SPA (44px touch targets, sticky phone action bars). |
| Data | Supabase Auth + Postgres + RLS. Every app user runs as the DB role `authenticated`. Role, account status and link ids are read live from `user_roles` by `private.*` helpers; JWT claims are not trusted. |
| Writes | A mix. Pool, tenant-confirm, reopen and rent ledger go through SECURITY DEFINER RPCs. Admin status, assignment and price edits are direct PostgREST updates (`data.updateWorkOrder`, `data.ts:1775-1866`): non-atomic, no version check, and the code re-lists *all* work orders to return one. |
| State | No query cache. Pages use `useState`/`useEffect` with `loadSeq` stale-response guards. There are no Realtime subscriptions and no refetch on focus. |
| Money | `numeric` everywhere, with unbounded scale on the rent tables. JS `number` on the client. `formatMoney` drops cents (`src/client/lib/utils.ts:40-43`). |
| Tests | Vitest plus a PGlite emulator that applies every migration (`tests/emulator/db.ts`), workflow tests (e.g. `tests/workflows/wf3-worker-job-pool.test.ts`), and Playwright smoke tests. The maintenance unit tests (101) pass. |
| Release | feature → `staging` → release PR → `main`. Migrations are forward-only, expand/contract. Production is migrated by hand with `supabase db push`. The staging DB is empty. **Production has not yet received `20261118190000` (cost → landlord price split) or anything after it** (`docs/staging/BUILD_PLAN.md:191`). |

### 2.2 Maintenance model today (facts)

- **`MaintenanceRequests.status`** is one of `Open | Scheduled | In Progress | On Hold | Closed`. Companion CHECKs require an assignee and date for Scheduled, notes and `closed_at` for Closed, and so on (`20261113242000_lga15…sql:186-282`).
  - **Priority:** `Low | Normal | High | Urgent`.
  - **Categories:** 12 fixed values.
  - **Idempotent tenant submission:** `client_submission_id`.
- **Row visibility:** admin, the submitting tenant, the assigned worker, the owning landlord (resolved through `unit_id` only), and pool workers whose `Staff.services` match the category.
- **Child tables:**
  - Photos: 5 reporter photos plus 5 work photos per visit.
  - Comments: `tenant_visible | internal`.
  - Status history: append-only, but readable by tenant, landlord and worker, and **cascade-deleted with the request**.
  - Staff notes.
  - The two price tables.
- **Worker identity:** a worker is a `Staff` row linked by `user_roles.staff_id`. `Vendors` is deprecated.
- **Worker RPCs:** `accept_maintenance_request` (row lock, first accept wins), `release_maintenance_request`, the tenant confirm/reopen RPCs, and `list_available_job_locations`.

### 2.3 Reuse inventory

| Reuse as-is or extend | Where |
|---|---|
| Side-table-per-audience pattern for hidden fields | `20261118190000:116-133, 256-305` |
| RPC + `FOR UPDATE` + transaction-local GUC (`lg.mr_flow`) shape-checked by trigger | accept/release RPCs, `protect_maintenance_request` |
| Ledger pattern: lock the parent, insert the row, recompute from SUM, derive status, guard trigger with a session flag | `record_payment`, `rent_charges_ledger_cols_guard` (`20261114110000`) |
| Idempotency precedents | `client_submission_id`; `PaymentProcessorEvents UNIQUE(provider,event_id)`; `settle_payment_intent` |
| Outbox precedent (idempotency key, attempts, `next_attempt_at`) | `inquiry_email_outbox` (`20261114224032`) |
| Photo/proof rules for completion | `work_photo_since`, `completion-proof.ts`, `CompleteJobDialog` |
| UI patterns | `StatusChip`, `requestNextStep()`, `buildTimeline()`, `FloatingBanner`, `ErrorRetry`, `EmptyState`, `ShortDialog` (phone bottom sheet), `NoteDialog`, rent `PaymentDialog`, `sectionsForRole()` matrix |
| Notification read watermark | `NotificationReads` |

### 2.4 Defects found that must be fixed regardless (Wave 0)

The orchestrator verified the top items directly in the migrations.

| # | Defect | Evidence | Why it matters for v2 |
|---|---|---|---|
| D1 | The assigned worker can **overwrite or delete any stored photo** on a job, including tenant photos and prior-visit proof. The storage policy checks the request, not the uploader. (The landlord branches in this policy are dead code, because `can_upload_maintenance_photo` excludes landlords; remove them.) | `20261114120000_maintenance_photos_storage_path_bind.sql:24-98` | Evidence for disputes and change orders can be destroyed |
| D2 | **Workers choose their own `services`**, and `services` decides which pool jobs, worker prices, addresses and photos they can see | `update_staff_profile`, `20261118190000:1000-1040`; `job_available_to_me` `:199-223` | Any worker can see every pooled job and price |
| D3 | The assigned worker can still write `priority`, `vendor_id`, `property_id`, `started_at`, `closed_at`, `resolution_notes` and `hold_reason`, can **move Closed → In Progress/Open**, and can edit after close | `20261124120000:160-174` (the protected list ends there) | Undermines completion, billing grouping and the audit trail |
| D4 | Status history, comments and photos are **ON DELETE CASCADE**, and admins can hard-delete requests | `20261113210000:15-16`; `20261109204421:127,145` | Destroys the audit trail |
| D5 | `landlord_owns_request` and the request SELECT policy resolve ownership through `unit_id` only. **Property-level requests are invisible to the landlord.** | `20261118190000:226-239`; `landlord_owns_unit` `20261114233000` | Landlords could not see or approve them |
| D6 | The comment SELECT policy lets any maintenance worker with request access read **every non-`tenant_visible` comment**. In practice, `internal` comments reach whichever worker is currently assigned, so after a reassignment worker B reads worker A's thread. Landlord comments go into the shared `tenant_visible` thread. | `20261113241000:55-67`; `20261130120000` | Negotiation text and compensation leak. Any new comment audience would also leak to workers until this policy is rewritten. |
| D7 | The landlord price is visible the moment it is written and is mutable afterwards. `billed-spend` reads the live value. | `data.ts` `setRequestPrice`; `billed-spend.ts:25-42` | Approvals would bind to a number that can still change |
| D8 | Money formatting and arithmetic: `formatMoney` drops cents, totals sum floats, and payment amounts are parsed with `parseFloat` | `utils.ts:40-43`, `billed-spend.ts:41`, `payment-dialog.tsx:65` | $240.50 shows as "$241" |
| D9 | `Payments` has no idempotency key (double-click records a payment twice), and `delete_payment` is a hard delete | `20261113193000` | The finance design copies this pattern |
| D10 | Worker email, phone and company are readable by tenants and landlords (`staff_select`) | `20261012184126:73-82` | Lets parties bypass Landlord Gopher **[D]** |

Also noted but **out of scope** for this plan (Stripe is on hold): the Stripe webhook has no timestamp tolerance, compares signatures in non-constant time, and keeps only a single `v1` signature; `create-payment-intent` sends no `Idempotency-Key`. Fix these before Stripe go-live.

---

## 3. Proposed solution architecture

```
                ┌───────────────────────── SPA (one bundle, role shells) ─────────────────────────┐
                │ tenant tracker │ worker offers/jobs │ landlord approvals │ admin pricing/finance │
                └───────▲───────────────────────────────────────────────────────────────▲───────┘
                        │ role-shaped reads                                  writes only via RPC
                        │ get_request_workflow(id)                (expected_version + idem key)
┌───────────────────────┴───────────────────────────────────────────────────────────────┴────────┐
│ Postgres (SECURITY DEFINER RPCs, search_path '', actor from auth.uid() only)                   │
│                                                                                                 │
│  MaintenanceRequests  (operational: work_stage + legacy status set together; no money)         │
│      │ 1:1 MaintenanceRequestWorkflow (ADMIN ONLY: version pointers, emergency scope,          │
│      │     info_requested_from, approval summary)                                              │
│      ▼                                                                                          │
│  MaintenancePriceVersions + PriceLines   (ADMIN ONLY: cost, markup, landlord price, profit)    │
│      ├─► MaintenanceJobOffers + OfferEvents      (WORKER-scoped: own comp only)                │
│      └─► LandlordApprovals                       (LANDLORD-scoped: landlord price only, sent)  │
│  MaintenanceChangeOrders                         (admin + assigned worker)                      │
│  MaintenanceVisits                               (scheduling history)                           │
│  Finance: Invoices, LandlordTransactions, WorkerPayouts(+Items), Adjustments (scoped)          │
│  MaintenanceWorkflowEvents (append-only, admin-only: audit + idempotency + notify source)      │
│      └─► fan-out ► NotificationRecipients (per-audience rendered text) ► Deliveries (email outbox)│
│  MarkupRules / PricingPolicy (admin-only config)                                               │
└─────────────────────────────────────────────────────────────────────────────────────────────────┘
```

**Architectural rules (shared contracts that no implementation agent may redefine):**

1. **Money confinement.** No money column, and no money-bearing free text, goes on `MaintenanceRequests`, `MaintenanceRequestStatusHistory`, `tenant_visible` comments, `Staff`, or any table published to Realtime.
   - v2 rows store only **coded** reasons on `MaintenanceRequests`: `hold_kind`, `cancel_code`, and a templated `resolution_notes`. Free text goes in audience-scoped side tables.
   - Approval state (version pointers, `info_requested_from='landlord'`) also stays off the request row. The tenant must not learn that an owner approval is pending (decision #12).
2. **RPC-only writes** for every v2 workflow and money table. INSERT/UPDATE/DELETE are revoked from `authenticated`, which covers admins too.
3. **Actor from session.** RPCs never accept `p_landlord_id` or `p_staff_id` as identity. They use `private.current_*_id()`. Callers that don't own the row get a generic "not found".
4. **Optimistic concurrency.** `MaintenanceRequests.row_version int` is bumped by a trigger.
   - Every RPC takes `p_expected_version`. On a mismatch it raises `P0001` with HINT `SUPERSEDED`. `40001` is not used, because real serialization failures share that code and should simply be retried.
   - Price, offer and approval RPCs also take the id of the version they act on.
5. **Idempotency.** Every mutating RPC takes `p_idempotency_key uuid`.
   - Keys are stored in `private.rpc_idempotency (actor_user_id, rpc_name, key)`, which is the PK, plus `request_hash`, a **caller-shaped** `response jsonb`, and `created_at`.
   - The key check runs **first**, before the version check, so a retry after a successful call returns the original response instead of `SUPERSEDED`.
   - If the same key arrives with a different `request_hash`, the call raises `22023`.
   - System events (sweeps, reminders) use a separate text `dedupe_key` UNIQUE on `MaintenanceWorkflowEvents`.
6. **Single pricing function.** Every price is computed by `private.compute_maintenance_price(...)` (§11).
7. **Immutability.** Price versions, approvals, issued invoices, and ledger and payout rows are never updated in place, except for the status-transition columns, which a state trigger checks. Corrections are new rows: a new version, a reversal or a credit.
8. **Per-request gating.** `workflow_version smallint` (1 = legacy, 2 = v2). v2 RPCs reject v1 rows. Legacy direct writes are rejected on v2 rows by four mechanisms:
   - A check in `protect_maintenance_request` that runs **before** the admin early return (`20261124120000:90`). Unless a v2 `lg.mr_flow` value is set, it denies direct changes to workflow columns on v2 rows, for admins too.
   - A trigger on both legacy price tables that rejects writes for v2 rows. This also closes D7 for stale cached SPAs.
   - v2 never sets `offered_at`, so the legacy pool and price visibility paths stay inert.
   - Table-level `UPDATE` on `MaintenanceRequests` is revoked from `authenticated` and re-granted as a column list that excludes the v2 columns. A column-level REVOKE alone does nothing while a table-level grant exists.

   A server setting, `maintenance_workflow_v2_enabled`, decides which version new requests get. Build-time UI flags only switch screens.
9. **Flow flags for non-admin RPCs.** SECURITY DEFINER does not change `auth.uid()` or `current_role()`, so the existing triggers still judge the caller's role.
   - Every v2 RPC sets one transaction-local `lg.mr_flow` value: `v2_accept`, `v2_start`, `v2_hold`, `v2_complete`, `v2_cancel`, `v2_reopen`, and so on.
   - Both `protect_maintenance_request` **and** `keep_visit_window` (`20261124093000:48-56`, which has no bypass today) shape-check that value, the way they already check `accept`/`release`.
10. **Status is written explicitly, never derived by a trigger.** Postgres fires `UPDATE OF status` triggers only when `status` is in the statement's SET list. That covers the history logger, `reset_tenant_fix_on_reopen`, and the photo cutoff read by `work_photo_since`.
    - Every v2 RPC therefore SETs `work_stage` **and** `status`, taking the value from the shared IMMUTABLE function `private.legacy_status_for_stage(stage)`.
    - A validate-only trigger raises an error on any mismatch.
    - When the stage changes but `status` does not (e.g. `work_completed → closed`, both `Closed`), the RPC writes the history row explicitly with a system note, so `buildTimeline` still shows the step.

---

## 4. End-to-end workflow

```mermaid
sequenceDiagram
  autonumber
  actor T as Tenant
  actor A as Admin (LG)
  actor W as Worker
  actor L as Landlord
  T->>A: Submit request (unit, category, urgency, photos)
  opt incomplete
    A->>T: Request info  (work_stage=reviewing, info_from=tenant)
    T->>A: Provide info
  end
  A->>A: Triage scope/priority, choose worker, price v1<br/>(comp + markup → landlord price, profit preview)
  A->>W: Offer v1 (worker sees own comp only)
  alt counter
    W->>A: Counter (amount + reason) → price v2
    A->>W: Accept counter / counter again (v3) / reject / reassign
  else decline
    W->>A: Decline (reason) → admin reassigns (new offer)
  else question
    W->>A: Ask info (private worker↔office channel)
  end
  W->>A: Accept vN
  A->>L: Auto-submit approval for vN (landlord price only)
  alt approve
    L->>A: Approve → approved_price_version = vN, work_stage=authorized
  else reconsider / reject / ask
    L->>A: Reconsider(target, reason) / Reject / Question (private landlord↔office)
    A->>W: Re-price → new offer version (worker re-accepts only if comp changed)
  end
  A->>T: Admin schedules visit (tenant + worker notified, no money)
  W->>A: In progress … Change order (if needed) → new version → landlord re-approval if material
  W->>A: Work complete (notes, before/after photos, receipts, final cost lines)
  A->>A: Verify & close → final price version locked, invoice issued
  A->>L: Invoice (landlord amount)
  L->>A: Payment (recorded manually MVP)
  A->>W: Payout (recorded manually MVP) → settled
```

**Emergency variant [R].**
- An admin (never the tenant's priority alone) declares an emergency with a reason. This creates an `emergency` price version and an authorization window (`emergency_version_id`, `emergency_until`). The worker may then dispatch and start "make-safe" work before landlord approval, up to an emergency cap (**[D]**, suggested $500).
- The landlord is notified immediately. The version is marked `emergency_pending_ratification`, and the landlord ratifies or disputes it afterwards.
- Work beyond the cap or beyond make-safe goes through the normal change-order approval.

**Sequential vs concurrent decision [R]: sequential.**
- If the landlord approves before the worker accepts, every worker counter invalidates that approval. The landlord sees prices flip, and two decisions on different versions have to be reconciled.
- Sequential costs one hand-off. Most of that latency comes back through three things:
  1. Automatic submission to the landlord the instant the worker accepts.
  2. Reminders and escalation timers.
  3. (Phase 2) a per-landlord or per-property not-to-exceed (NTE) limit that auto-approves and is recorded as `auto_approved_nte`.
- A concurrent mode can be a later per-landlord option.

---

## 5. State model (three axes)

### 5.1 Operational: `MaintenanceRequests.work_stage` (new, v2 rows only; drives legacy `status`)

| work_stage | Meaning | Legacy `status` (trigger-maintained) |
|---|---|---|
| `submitted` | New, not yet triaged | Open |
| `reviewing` | Admin triage/pricing/negotiation/approval in flight (who is being asked lives in the admin-only `MaintenanceRequestWorkflow.info_requested_from`) | Open |
| `authorized` | All required approvals in (or emergency) and a worker is assigned | Open (assigned → UI "Assigned") |
| `scheduled` | Visit booked (`MaintenanceVisits` row) | Scheduled |
| `in_progress` | Work under way | In Progress |
| `on_hold` | `hold_kind` ∈ parts / access / change_order / other | On Hold |
| `work_completed` | Worker submitted completion proof | Closed (keeps today's photo rule and tenant fix-check) |
| `closed` | Admin verified and closed (`admin_closed_at/by`) | Closed |
| `cancelled` | Cancelled, with reason (and optional fee version) | Closed (`resolution_notes` = cancel reason) |

New values never go into `status`: `mappers.ts:363-374` maps unknown values to `open`, so older clients would silently misrender them. Every v2 RPC sets `work_stage` and `status` together from `private.legacy_status_for_stage()`, and a validate-only trigger rejects mismatches (§3 rule 10).

```mermaid
stateDiagram-v2
  [*] --> submitted : tenant/admin create
  submitted --> reviewing : admin triage / info request / create offer
  reviewing --> reviewing : counter · reassign · landlord reconsider · info loop
  reviewing --> authorized : landlord approves accepted version\n(or NTE auto-approve P2)
  reviewing --> scheduled : EMERGENCY (admin flag, ≤ cap)
  authorized --> scheduled : schedule visit
  scheduled --> in_progress : assigned worker starts\n(guard: approved or emergency)
  scheduled --> scheduled : reschedule
  in_progress --> on_hold : hold (parts/access/change_order)
  on_hold --> in_progress : resume (guard: no pending material CO)
  on_hold --> scheduled : new visit
  in_progress --> work_completed : worker completes\n(photo since visit + notes + final cost lines)
  work_completed --> closed : admin verifies
  work_completed --> scheduled : admin/tenant "not fixed" → new visit
  closed --> scheduled : reopen (admin; tenant within window)\nwarranty version, no charge by default [D]
  submitted --> cancelled : tenant withdraw / admin
  reviewing --> cancelled : admin
  authorized --> cancelled : admin
  scheduled --> cancelled : admin (optional fee version)
  in_progress --> cancelled : admin (fee/partial-work version)
  on_hold --> cancelled : admin
  authorized --> reviewing : reassign / landlord withdraws / re-price
  scheduled --> reviewing : reassign (worker leaves)
  in_progress --> reviewing : reassign (worker leaves mid-job; partial-work payout adjustment)
  cancelled --> [*]
  closed --> [*]
```

Guards:
- **Approval backstop.** A constraint trigger runs for **every** role, admins and service role included. It enforces `work_stage IN ('scheduled','in_progress') ⇒` one of:
  - the admin-only `MaintenanceRequestWorkflow.approved_price_version_id` is not null, **or**
  - an emergency authorization is active: `emergency_version_id` set and `emergency_until > now()`.
- Emergency authorization is **scoped** to one version and a time window, so it can't permanently bypass approval for later change orders or reopens.
- A plain CHECK can't be used, because the pointers live in a side table (rule 1).
- Workers can never reach `closed`.
- Reopen after the financial status has passed `invoiced` is admin-only.

### 5.2 Approval: one record per price version

| Per version | Values |
|---|---|
| `worker_response` (on `MaintenanceJobOffers`) | `open → accepted | countered | declined | info_requested | withdrawn | expired | superseded` |
| `landlord_response` (on `LandlordApprovals`) | `not_requested → pending → approved | rejected | info_requested | reconsideration_requested | withdrawn | expired | superseded`, plus `auto_approved_nte` (P2), `emergency_pending_ratification → ratified | disputed`, and `grandfathered` (backfill) |

The admin-only 1:1 table `MaintenanceRequestWorkflow` holds the pointers `current_price_version_id` and `approved_price_version_id`. They use composite FKs `(version_id, request_id)`, so a pointer cannot reference another request's version. The tenant-facing label is derived as a money-free projection by `get_request_workflow()`.

**"Material change" (triggers landlord re-approval) [R, thresholds D]:**
- The landlord price rises above the last **approved** version by more than max($100, 10%). Comparing to the last approved version stops a series of small increases from slipping through.
- Or the category, unit, or trade changes.
- Or there is any increase beyond the emergency cap.

Decreases only notify the landlord. A worker-comp change the admin absorbs (landlord price unchanged) needs only the worker's acceptance.

### 5.3 Financial status (derived, admin-cached)

The landlord side and the worker side are tracked separately. The single chain in the brief ("Unpaid → … → Settled") merges two independent ledgers.

- `landlord_billing_status`: `not_billable | unbilled | invoiced | partially_paid | paid | credit_balance | disputed | written_off | legacy_unknown`. Overpayment is rejected, so a credit balance arises only from an explicit `credit` row.
- `worker_payout_status`: `not_due | due | scheduled | paid | adjusted | clawback_pending`
- `settlement_status`: `open | settled`. Settled means landlord paid ≥ invoice, payouts complete, and the request is closed.

These are derived from ledger SUMs inside the finance RPCs and cached in the admin-only `MaintenanceRequestFinancials`. A guard trigger plus a session flag protects them, the same way `RentCharges.amount_paid` is protected. **Closing a request never implies anything about payment.**

---

## 6. Role and permissions matrix

### 6.1 Field visibility (enforced in the DB; UI hiding is defence in depth only)

| Information | Tenant | Worker | Landlord | Admin | Mechanism |
|---|---|---|---|---|---|
| Request details, photos, operational stage | own | assigned; **open offer to me or pool = limited preview** (no comments, no tenant contact; `has_open_offer_to_me()`) | own properties (unit **or property-level**, fixing D5) | all | existing row RLS |
| Who acts next | money-free code | own code | own code | full | `get_request_workflow()` projection |
| Worker comp (offers, counters, final) | — | **own offers/payouts only** | — | ✓ | `MaintenanceJobOffers` RLS `staff_id = current_staff_id()` |
| Landlord price | — | — | own, **only once sent** (never drafts) | ✓ | `LandlordApprovals` / invoices RLS |
| Markup %, cost lines, gross profit/margin | — | — | — | ✓ | admin-only `MaintenancePriceVersions` |
| Landlord payment status / refs | — | — | own | ✓ | invoice + transaction RLS |
| Worker payout status / refs | — | own | — | ✓ | payout RLS |
| Other workers' bids / bidder count | — | — | — | ✓ | per-worker offers |
| Lease info | own | — | own units | ✓ | existing |
| Tenant contact | self | only while holding the job (existing rule) | existing rule | ✓ | existing |
| Worker contact | **[D]** (today: yes) | self | **[D]** (today: yes) | ✓ | `staff_select` |
| Audit / workflow events | — | — | — | ✓ | admin-only |

### 6.2 Actions

| Action | Tenant | Worker | Landlord | Admin |
|---|---|---|---|---|
| Submit / withdraw (pre-dispatch) | ✓ | | | ✓ |
| Request info from a party | | | | ✓ |
| Provide requested info | ✓ (if asked) | ✓ (if asked) | ✓ (if asked) | |
| Triage, price, set any custom markup (percent or flat $), create offer, reassign, withdraw | | | | ✓ (no approval gate; above 35% and below-cost prices are colour-flagged) |
| Accept / counter / decline / ask on own offer | | ✓ | | |
| Accept counter / counter / reject counter | | | | ✓ |
| Approve / reject / ask / request reconsideration | | | ✓ (own, on the pending version only) | |
| Declare emergency | | | | ✓ |
| Schedule / reschedule visit | | | | ✓ (admin only; keeps the 2026-11-18 decision) |
| Start / hold / resume / complete | | ✓ (assigned) | | ✓ (not complete) |
| Propose change order | | ✓ | | ✓ |
| Verify and close, reopen, cancel | tenant "not fixed" reopen (existing RPC, v2 branch: only from `work_completed`, or `closed` within the warranty window; never `cancelled` or invoiced) | | | ✓ |
| Issue invoice, record payment / refund / adjustment / payout | | | | ✓ |
| Messaging channels | shared thread | shared + own `internal` (scoped by `audience_staff_id`) + own office thread (`OfficeMessages`, request-linked) | shared **[D]** + own office thread (request-linked) | all |

---

## 7. UX/UI screen inventory by role

Every screen defines these states: Loading, Empty, Filtered-empty, Error (`ErrorRetry`), Not-available, plus two new ones:
- **Superseded:** "This offer was replaced by v3". Shows a link to the current version; actions are disabled.
- **Expired.**

Dialogs stay at six fields or fewer; anything larger becomes a page section, or a full-screen sheet on phone (`docs/figma-handoff/KIT_GUIDE.md`).

**Shared pattern [R]: `NextActionBanner`** (new, `components/patterns/`).
- Shape: actor chip, one sentence, optional deadline, and at most one primary CTA.
- Tone: brand when the viewer must act, muted when waiting, warning when expired.
- Source: driven by a server-derived `next_actor` and a **role-safe** `next_action_code`. The tenant sees "Waiting for scheduling", never "Waiting for landlord price approval".
- Also appears as a chip in list rows and drives a "Needs you" tab per role.

| Role | Screen | New / modify | Notes |
|---|---|---|---|
| Tenant | Request tracker (stepper: Reported → Reviewing → Scheduled → In progress → Completed → Your check) | modify `RequestHeader` and `requestNextStep()` | no money; worker name only once authorized **[D]** |
| Tenant | Info-requested card | new | answer plus optional photos |
| Tenant | Withdraw request | new | only in `submitted`/`reviewing` |
| Worker | "Offers for you" inbox | modify My jobs "Job offers" (un-flagged) | earn amount, area (no tenant name), window, expiry, badge count |
| Worker | Offer card on the request page | new; replaces the Accept button | Accept · Counter (amount + reason) · Decline (reason) · Ask; states: pending, countered, expired, superseded, taken |
| Worker | Change-order sheet | new | scope delta, extra comp/materials, photos, reason; "work blocked" banner while a material CO is pending |
| Worker | Completion | modify `CompleteJobDialog` → full sheet | adds final cost lines, receipts, "Agreed $X · Final $Y + reason" |
| Worker | Payout status | new, read-only | "Payout: Pending / Paid 17 Nov" |
| Landlord | Approval card (request page plus Home attention list) | new | scope summary, landlord price, visit window, emergency note; Approve · Reject · Ask · Reconsider (target + reason); re-approval diff "$X → $Y" |
| Landlord | "Awaiting your approval" tab | modify `landlord-maintenance-page` and `landlord-queue` | |
| Landlord | Invoice and payment status | new card plus list column | landlord amount and own payment history only |
| Admin | Pricing / offer composer | new section replacing the free "Cost" dialog and "Assign & schedule" | worker comp lines, markup (default from rules, override + reason), computed landlord price (override with badge), **live gross profit and margin, labelled separately from markup**, worker picker, scope (to-worker / to-landlord), expiry |
| Admin | Negotiation history | new card | versions table with diff highlights: v#, party, comp, landlord price, markup, profit, action, reason, who, when |
| Admin | Reassign / withdraw | modify Assign dialog | reason; warns when a landlord approval will be invalidated |
| Admin | Completion review | new card | photos, receipts, final vs approved, tenant check → "Verify & close" |
| Admin | Change "Change status" | modify `RequestActionsPanel` | restricted to legal transitions for v2 rows (today it can jump anywhere) |
| Admin | Finance card on the request | new | original vs final comp/price, markup, profit/margin, invoice, payments, payout |
| Admin | `/finance` reconciliation | new route (lazy-loaded) | A/R, payouts due, job profitability, exceptions |
| Admin | Record landlord payment / refund / adjustment; record worker payout | new dialogs cloned from rent `PaymentDialog` | idempotency key per dialog open; cents input |
| Admin | Markup rules settings | new settings section | default, per-category and per-landlord rules |
| All | Message composer audience chip | modify | channels: shared (tenant + landlord + worker + office), office↔this worker (`OfficeMessages` + request link), office↔landlord (`OfficeMessages` + request link), internal |

**Frontend engineering notes:**
- Split the 1,818-line `request-detail-page.tsx` *before* adding v2 cards. The existing render tests are the safety net.
- New modules:
  - `lib/money.ts`: cents parse/format and a preview of `computePrice`.
  - `lib/maintenance-workflow.ts`: types, RPC wrappers and zod parsing. zod is already a dependency but unused.
  - `request/offer-composer.tsx`, `offer-card.tsx`, `approval-card.tsx`, `negotiation-history.tsx`, `change-order-*.tsx`, `finance-card.tsx`.
  - `components/finance/*`.
  - A small `useResource` hook that refetches on focus/visibility and maps HINT `SUPERSEDED` to the Superseded state (and retries a real `40001` once).

---

## 8. Proposed database schema

**Conventions for all new tables:**
- ENABLE and FORCE RLS. REVOKE ALL from `anon`. Only `SELECT` is granted to `authenticated`, and policies use the `private.*` helpers.
- Writes happen only through SECURITY DEFINER RPCs with `search_path ''`.
- Money is `bigint` cents with `CHECK (>= 0)`, except signed ledger and adjustment rows. Markup is `int` basis points (`0..10000`). Every money row carries `currency char(3) DEFAULT 'USD'`.
- **No new table is added to the `supabase_realtime` publication** in the MVP.
- Uniqueness is enforced with partial unique indexes. Exclusion constraints are avoided because PGlite loads no extensions.
- `types.supabase.ts` is hand-maintained and must be updated in the same PR as each migration.

### 8.1 `MaintenanceRequests` changes and the admin-only workflow side table

The request row gets only **non-money, non-approval** columns, because tenants can read it, `select("*")` returns all of it, and Realtime broadcasts it with `REPLICA IDENTITY FULL`:

```sql
-- MaintenanceRequests (expand only)
workflow_version  smallint NOT NULL DEFAULT 1 CHECK (workflow_version IN (1,2)),
work_stage        text CHECK (work_stage IN ('submitted','reviewing','authorized','scheduled',
                    'in_progress','on_hold','work_completed','closed','cancelled')),
hold_kind         text CHECK (hold_kind IN ('parts','access','change_order','other')),
cancel_code       text CHECK (cancel_code IN ('tenant_withdrew','duplicate','resolved_without_visit',
                    'landlord_declined','other')),
admin_closed_at   timestamptz, admin_closed_by uuid REFERENCES auth.users,
cancelled_at      timestamptz,
row_version       integer NOT NULL DEFAULT 0,          -- bumped by BEFORE UPDATE trigger
CONSTRAINT mr_v2_stage_present CHECK (workflow_version = 1 OR work_stage IS NOT NULL)
-- validate-only trigger: v2 ⇒ status = private.legacy_status_for_stage(work_stage)
-- BEFORE INSERT trigger: forces workflow_version from the server setting and work_stage='submitted';
--   a tenant can never insert stage, version or emergency fields (the tenant INSERT policy at
--   20261118190000:143-166 does not constrain new columns).
```

```sql
-- MaintenanceRequestWorkflow (1:1, ADMIN ONLY, written by v2 RPCs)
request_id                PK/FK MaintenanceRequests,
current_price_version_id  bigint, approved_price_version_id bigint,
  -- composite FKs (version_id, request_id) → MaintenancePriceVersions(id, request_id)
info_requested_from       text CHECK (... IN ('tenant','worker','landlord')),
emergency_version_id      bigint, emergency_until timestamptz, emergency_reason text,
emergency_declared_by     uuid, emergency_declared_at timestamptz,
offered_staff_id          bigint REFERENCES "Staff",   -- drives the offer-preview read path (§6.1)
cancel_note               text, hold_note text           -- free text lives here, not on the request row
```

- **Approval backstop** (constraint trigger, all roles; see §5.1).
- **Offer preview access.** Today a worker can read a request only if they are assigned or it is in the pool (`20261118190000:347-359`). v2 adds `private.has_open_offer_to_me(request_id)`, a branch that grants a **limited** preview:
  - the request row, photos, and `list_available_job_locations`-style address data;
  - not comments, and not tenant contact.
- `assigned_staff_id` is set **only at authorization**. Setting it earlier would expose the worker to the tenant through `tenant_can_see_staff` (`20261114233000:108-120`) and would give the worker UPDATE rights before approval.
- **Grants.** Revoke table-level `UPDATE` on `MaintenanceRequests` from `authenticated`, then re-grant a column list that excludes the v2 columns (§3 rule 8). The protect trigger gains the v2 check before the admin early return, plus the `v2_*` flow flags (§3 rule 9).

### 8.2 Pricing and negotiation

| Table | Key columns | Integrity | Readers |
|---|---|---|---|
| `MarkupRules` | `scope` (default / category / landlord / property), `category`, `landlord_id`, `property_id`, `markup_bps`, `min_bps`, `max_bps`, `active`, `created_by` | one active rule per scope key (partial unique) | admin |
| `MaintenancePriceVersions` | `request_id`, `version_no`, `kind` (initial / worker_counter / admin_counter / change_order / reconsideration / emergency / final / legacy / warranty / cancellation), the totals **derived from its lines** by `compute_maintenance_price` (`worker_comp_cents` = labor + trip, `materials_cents`, `pass_through_cents`, `discount_cents`, `fee_cents`, `tax_cents`, `markup_base_cents`), `markup_bps` (NULL allowed only for `kind = legacy`), `markup_source`, `markup_cents`, `landlord_price_cents`, `is_override`, `override_reason` (optional), `markup_flag` (in_band / out_of_band / above_35 / below_cost), `gross_profit_cents` (GENERATED), `status` (draft / proposed / approved / superseded / rejected), `supersedes_id`, `landlord_id_snapshot`, `scope_text_worker`, `scope_text_landlord`, `scope_hash`, `created_by`, `idempotency_key` | UNIQUE(request, version_no); UNIQUE(id, request_id) as the target of composite FKs. Partial unique: one `approved`, one `draft`/`proposed`. A trigger allows only `status` / `approved_at` changes and only legal transitions. | **admin only** |
| `MaintenancePriceLines` | `version_id`, `kind` (labor / trip / materials / pass_through / tax / discount / cancellation_fee), `description`, `amount_cents`, `markup_applies`, `receipt_photo_id` | immutable | admin |
| `MaintenanceJobOffers` | `request_id`, `price_version_id`, `staff_id` (NULL = pool; pool is phase 2), `worker_amount_cents` (snapshot), `status` (§5.2), `expires_at`, `responded_at`, `response_reason`, `idempotency_key` | one active offer per request (partial unique on open / countered / info_requested) | admin; `staff_id = current_staff_id()` |
| `MaintenanceOfferEvents` | `offer_id`, `seq`, `kind` (offer / worker_counter / admin_counter / accept / decline / info_request / info_reply / withdraw / expire), `actor_role`, `worker_amount_cents`, `reason` | append-only, UNIQUE(offer, seq) | admin; the offer's worker |
| `LandlordApprovals` | `request_id`, `price_version_id`, `landlord_id` (snapshot), `landlord_price_cents` (snapshot), `scope_text` (landlord-facing; the composer warns on `$`/number patterns and the admin confirms), `status` (§5.2), `requested_at`, `responded_by/at`, `response_note`, `reconsider_target_cents`, `expires_at`, `idempotency_key` | one open approval per request (partial unique) | admin; `landlord_id = current_landlord_id()`, and only rows that are not drafts |
| `MaintenanceChangeOrders` | `request_id`, `seq`, `staff_id` (worker at the time), `requested_by_role`, `scope_change`, `worker_delta_cents` (signed), `materials_delta_cents`, `reason`, `is_material`, `status` (proposed / admin_accepted / rejected / withdrawn / applied), `resulting_price_version_id` | UNIQUE(request, seq) | admin; `staff_id = current_staff_id()` (scoped by staff, not "currently assigned", so it doesn't leak after reassignment) |
| `MaintenanceVisits` | `request_id`, `visit_no`, `staff_id`, `window_start`, `window_end`, `status` (planned / done / missed / cancelled), `scheduled_by` | one planned visit per request | anyone who can select the request (no money) |

### 8.3 Finance (manual in the MVP, ready for Stripe Connect later)

| Table | Key columns | Integrity | Readers |
|---|---|---|---|
| `MaintenanceInvoices` | `request_id`, `price_version_id` (final), `landlord_id`, `invoice_number` UNIQUE, `total_cents`, `currency`, `issued_at`, `due_date`, `status` (draft / issued / void) | one non-void invoice per request. Once issued it is immutable; corrections are credit or adjustment rows. | admin; owning landlord (not draft) |
| `LandlordTransactions` | `invoice_id`, `type` (payment / refund / credit / chargeback / chargeback_reversal / write_off), signed `amount_cents`, `method` (cash / check / ach / zelle / card / other), `received_at`, `reference`, `processor` (manual / stripe / stripe_connect), `processor_ref`, `reverses_id`, `recorded_by`, `idempotency_key` UNIQUE | UNIQUE(processor, processor_ref) WHERE processor_ref NOT NULL. Append-only; never deleted (fixes the D9 pattern). | admin; owning landlord |
| `WorkerPayouts` + `WorkerPayoutItems` | payout: `staff_id`, `status` (pending / scheduled / paid / failed / void), `method`, `reference`, `paid_at`, `processor`, `processor_ref`, `idempotency_key`. Item: `payout_id`, `request_id`, `price_version_id`, `amount_cents`, `kind` (payout / adjustment / clawback) | each (request, price_version) is paid at most once across non-void payouts | admin; `staff_id = current_staff_id()` |
| `FinancialAdjustments` | `request_id`, `side` (landlord / worker), signed `amount_cents`, `reason`, `approved_by` | append-only | admin |
| `MaintenanceRequestFinancials` | PK `request_id`; cached `landlord_billing_status` (§5.3, plus `legacy_unknown` for backfilled rows), `worker_payout_status`, `settlement_status`, original/final snapshot cents, `settled_at` | written only by finance RPCs, guarded by a session flag | admin |
| `StaffPayoutAccounts` (phase 3) | `staff_id`, `processor_account_id`, `status` | | admin |
| `ProcessorFees` (phase 3) | `transaction_id`, `fee_cents`, `borne_by` | | admin |

Payout data never goes on `Staff`: tenants and landlords can read `Staff` rows (D10).

### 8.4 Audit, events and notifications

- **`MaintenanceWorkflowEvents`**: `id`, `request_id` (nullable for non-request events), `event_type`, `axis` (operational / approval / financial), `from_state`, `to_state`, `entity` + `entity_id`, `actor_user_id`, `actor_role`, `payload jsonb` (full detail, admin-only), `reason`, `dedupe_key text` UNIQUE (system events only; RPC idempotency lives in `private.rpc_idempotency`, §3 rule 5), `txid`, `created_at`.
  - Multi-request actions such as a payout batch write one event per affected request.
  - Append-only with no grants. This table is the audit log **and** the notification source.
  - Not cascade-deleted. A v2 request cannot be hard-deleted; it can only be cancelled.
- **`NotificationRecipients`**: `event_id`, `user_id`, `audience`, `title`, `body`, `href`, `read_at`. UNIQUE(event_id, user_id).
  - Text is **rendered per audience at insert time**, so a row never carries another audience's numbers.
  - Own-row RLS.
- **`NotificationDeliveries`** (phase 2, email): `recipient_id`, `channel`, `status`, `attempts`, `next_attempt_at`, `idempotency_key` UNIQUE. Copies the `inquiry_email_outbox` design.
- **Private negotiation channels: reuse `OfficeMessages`, not new comment audiences.**
  - `OfficeMessages` already gives each worker and each landlord a private thread with "the office" (`20261118190000:1086-1096`).
  - Add a nullable `maintenance_request_id` (plus a `request_href` deep link) so a message can be pinned to a request. Pre-accept questions, counters' context, landlord questions and reconsideration notes go there.
  - This avoids adding `landlord_office` to `MaintenanceRequestComments`. The comment SELECT policy (D6) would otherwise expose it to workers.
- **Comments: Wave 0 fix for D6.**
  - Add `audience_staff_id` to `MaintenanceRequestComments`. It is set at insert to the assigned worker for `internal` comments.
  - Rewrite the SELECT policy so a worker reads `internal` rows only where `audience_staff_id = current_staff_id()`.
  - Backfill existing `internal` rows: the author's `staff_id` if a worker wrote it, otherwise the currently assigned worker. This is best effort and flagged **[D]**.
  - Whether `internal` should eventually be admin-only is decision #11.

### 8.5 Entity relationships

```mermaid
erDiagram
  MaintenanceRequests ||--o{ MaintenancePriceVersions : "versions"
  MaintenancePriceVersions ||--o{ MaintenancePriceLines : "lines"
  MaintenancePriceVersions ||--o{ MaintenanceJobOffers : "offered as"
  MaintenanceJobOffers ||--o{ MaintenanceOfferEvents : "negotiation"
  MaintenancePriceVersions ||--o| LandlordApprovals : "approval of"
  MaintenanceRequests ||--o{ MaintenanceChangeOrders : ""
  MaintenanceChangeOrders |o--o| MaintenancePriceVersions : "results in"
  MaintenanceRequests ||--o{ MaintenanceVisits : ""
  MaintenanceRequests ||--o| MaintenanceInvoices : "billed by"
  MaintenanceInvoices ||--o{ LandlordTransactions : ""
  WorkerPayouts ||--o{ WorkerPayoutItems : ""
  WorkerPayoutItems }o--|| MaintenanceRequests : ""
  MaintenanceRequests ||--o| MaintenanceRequestFinancials : ""
  MaintenanceRequests ||--o{ MaintenanceWorkflowEvents : "audit"
  MaintenanceWorkflowEvents ||--o{ NotificationRecipients : "fan-out"
  Staff ||--o{ MaintenanceJobOffers : ""
  Landlords ||--o{ LandlordApprovals : ""
```

---

## 9. Migration strategy

**Repo rules:** migration files only; forward-only; expand then contract; prefixes after `20261130190000`; never `apply_migration` via MCP.

**Prerequisites (must be true before any v2 migration merges to `staging`):**
1. The staging DB is rebuilt green. Both nightly rebuilds failed (2026-11-24 and 2026-12-01).
2. **The existing production backlog is released on its own first.** That includes `20261118190000`, which copies `cost` and then drops it in the same file. v2 must not ride in the same release.

| Release | Migration(s) | Content | Old UI still works? |
|---|---|---|---|
| R0 (Wave 0) | `…_w0_storage_photo_uploader_bind`, `…_w0_worker_services_admin_only`, `…_w0_protect_trigger_close_gaps`, `…_w0_history_no_cascade` (history, comments, photos), `…_w0_landlord_owns_property_level`, `…_w0_internal_comment_audience_staff`, `…_w0_payments_idempotency` | Hardening (D1–D6, D9). D8 (client money formatting) ships in the same release. | yes (behaviour narrows only where it was a defect) |
| R1 (expand) | `…_v2_schema` (tables, columns, CHECKs added `NOT VALID`), `…_v2_pricing_fn`, `…_v2_rpcs`, `…_v2_events_notifications` | Everything new, gated off (server setting `maintenance_workflow_v2_enabled=false`) | yes |
| R1 | `…_v2_backfill_legacy_prices` | Idempotent (`ON CONFLICT DO NOTHING`). Each priced request gets a `legacy` version v1 (`round(amount*100)::bigint`); `markup_bps` stays NULL for `kind = legacy`; the actual markup is shown only as a computed display value, since derived ratios can exceed 10000 or divide by zero. No approvals are created; v1 rows stay `workflow_version = 1`. Finance rows get `legacy_unknown`; no receivables are invented. | yes |
| R1 | `…_v2_legacy_guards` | Trigger rejects legacy price-table writes and `offered_at` on v2 rows. v2 rows **never** write the legacy price tables (no projections), so pool or reassigned workers and landlords can't read v2 amounts through them. Landlord dashboards read v2 amounts through RPCs (WS-5). | yes |
| R2 | (UI release) | Flag on in staging, then for **new** requests in production | v1 rows finish on old paths |
| R3 (contract, after ≥ 2 weeks of production soak) | `…_v2_validate_checks`, `…_v2_revoke_direct_price_writes` | `VALIDATE CONSTRAINT`; revoke direct DML on the legacy price tables, which become read-only history for v1 rows | legacy direct paths gone |
| R4+ (later) | `…_drop_vendors`; legacy price tables → views | contract | — |

**Rollback:**
- No down-migrations.
- For each release, take an on-demand production backup first (consider buying point-in-time recovery before real money flows).
- Turn the server flag off. This disables the v2 RPCs, and v1 behaviour is untouched.
- Roll back the UI instantly on Vercel.
- Fix forward with a new migration.
- R3 is the first irreversible step, so it ships alone and only after soak.
- Every risky migration's PR states its rollback and is rehearsed on staging against seeded and synthetic volume data (ADR-0004).

---

## 10. API and service contracts (Postgres RPCs)

Common signature tail: `p_expected_version int, p_idempotency_key uuid`.

- Every RPC returns `jsonb { request_id, row_version, work_stage, next_actor, result }`, shaped for the caller.
- Every RPC writes exactly one `MaintenanceWorkflowEvents` row, plus per-audience notifications.

**Errors:**

| SQLSTATE | Meaning |
|---|---|
| `P0001` + HINT `SUPERSEDED` | stale `row_version` or version id (`40001` is reserved for real serialization failures; the client retries those once) |
| `42501` | not allowed |
| `P0002` | not found, also returned when the caller doesn't own the row |
| `22023` | invalid input |
| `P0001` | business rule, with a stable `HINT` code such as `NEEDS_APPROVAL` or `OVER_EMERGENCY_CAP` |

**Read projections:**

| RPC | Caller | Returns |
|---|---|---|
| `get_request_workflow(p_request_id)` | any party | Role-shaped JSON: stage, `next_actor`, `next_action_code`, visits. **Worker:** own offer + own comp + payout status. **Landlord:** pending/approved landlord price + invoice/payment status. **Admin:** all versions, lines, markup, profit, offers, approvals, finance. **Tenant:** none of the money fields. |
| `list_my_offers()` | worker | Open and recent offers (own comp only) |
| `list_my_pending_approvals()` | landlord | Pending approvals |
| `admin_list_negotiations(filters)`, `admin_finance_report(filters, period)` | admin | Queue and reconciliation data |
| `preview_maintenance_price(p_lines jsonb, p_markup_bps, p_override_cents)` | admin | Server-authoritative preview, for confirmation before sending |

**Mutations:**

| RPC | Actor | Preconditions → effects |
|---|---|---|
| `mr_create_request(...)` | tenant / admin | Replaces direct INSERT for v2 (the admin `createWorkOrder` currently inserts and then prices directly, `data.ts:1632-1666`); keeps `client_submission_id` idempotency; a BEFORE INSERT trigger forces v2 defaults regardless of path |
| `mr_v2_adopt(req)` | admin | v1 row in `Open` and unassigned → `workflow_version=2`, stage `submitted`/`reviewing` |
| `mr_request_info(req, from_party, question)` / `mr_provide_info(req, answer)` | admin / the party asked | Sets or clears `info_requested_from`; the message goes to the right channel |
| `mr_triage(req, priority, category)` | admin | `submitted`/`reviewing` |
| `mr_declare_emergency(req, reason, cap_lines jsonb, until)` | admin | Creates an `emergency` version (≤ cap) and sets `emergency_version_id`/`emergency_until`. Work may start; the landlord is notified to ratify. Audited. |
| `mr_create_offer(req, staff_id, lines jsonb, markup_bps? \| markup_flat_cents?, landlord_override_cents?, note?, scope_worker, scope_landlord, expires_at)` → `{version_id, offer_id}` | admin | Creates a price version (`proposed`) plus an offer; stage → `reviewing`. Supersedes any open offer. Any custom markup is accepted; the server computes and stores `markup_flag` for the colour coding. |
| `mr_worker_respond(offer_id, action, counter_cents?, reason?)` | the offer's worker | `accept` → offer accepted, landlord approval auto-created (or, P2, NTE auto-approve). `counter` → new `worker_counter` version (reason required). `decline` → admin notified. `ask` → `worker_office` message. |
| `mr_admin_respond(offer_id, action, comp_cents?, markup_bps?, reason?)` | admin | `accept_counter` / `counter` / `reject`; recalculates landlord price and profit |
| `mr_reassign(req, staff_id, reason)` / `mr_withdraw_offer(req, reason)` | admin | Supersedes the offer. Landlord re-approval only if the price changes materially. |
| `mr_landlord_decide(approval_id, decision, note?, target_cents?)` | owning landlord | Only on `pending`, with a matching version. `approve` → `approved_price_version_id` set, stage → `authorized`. `reject` / `info` / `reconsider` → admin. |
| `mr_schedule_visit(req, start, end)` | admin | `authorized` / `scheduled` / reopen; creates or updates a `MaintenanceVisits` row and the legacy `scheduled_for` (existing `keep_visit_window` rules unchanged) |
| `mr_start_work(req)` / `mr_hold(req, kind, reason, follow_up)` / `mr_resume(req)` | assigned worker or admin | Start requires approval or emergency; times are server-set |
| `mr_propose_change_order(req, scope, worker_delta_cents, materials_delta_cents, reason)` | worker or admin | Creates a CO. Admin re-prices into a new version. If material → `on_hold(change_order)` plus a landlord approval. |
| `mr_decide_change_order(co_id, action, ...)` | admin | accept → new version / reject |
| `mr_mark_work_complete(req, notes, final_lines jsonb)` | assigned worker | Reuses the `work_photo_since` proof rule → `work_completed`; a final-cost variance creates a `final` version for admin review |
| `mr_verify_and_close(req, final_version_id, note)` | admin | → `closed`; locks the final version; financials `unbilled` |
| `mr_reopen(req, reason)` | admin; tenant through `reopen_maintenance_request_not_fixed`, which gets a v2 branch that calls this transition | From `work_completed`, or from `closed` within the warranty window (tenant), or any non-cancelled state (admin). Never from `cancelled`. Admin-only once invoiced. Creates a new `MaintenanceVisits` row (no reuse of the stale `scheduled_for`) and a warranty version (0 by default **[D]**). `confirm_maintenance_request_fixed` also gets a v2 branch (only from `work_completed`/`closed`). |
| `mr_cancel(req, cancel_code, note, fee_cents?)` | admin; tenant only while `submitted`/`reviewing` | → `cancelled`; the note goes to the side table; optional `cancellation` version; open offers and approvals are withdrawn |
| `fin_issue_invoice(req)` / `fin_void_invoice(inv, reason)` | admin | Invoice from the final version |
| `fin_record_landlord_txn(inv, type, amount_cents, method, received_at, reference)` | admin | Locks the invoice; recomputes from SUM; rejects overpayment unless the type is `credit` |
| `fin_record_payout(staff_id, items jsonb, method, paid_at, reference)` / `fin_record_adjustment(...)` | admin | Each item is paid at most once; one workflow event per affected request |
| `run_workflow_sweeps(p_now)` | service / cron | Idempotent expiry, reminder and overdue events (dedupe key `remind:{entity}:{id}:{threshold}`) |

---

## 11. Financial calculation specification

**Units.** All amounts are `bigint` cents and all rates are `int` basis points (2000 = 20.00%). Persisted amounts are never computed in floating point.

**Definitions:**
```
worker_comp_cents   = Σ lines(labor, trip)                                    -- what LG pays the worker
cost_cents          = worker_comp + Σ lines(materials, pass_through)           -- what LG owes / passes through
markup_base_cents   = Σ lines where markup_applies                            -- default: labor, trip, materials[D]; never pass_through/tax/fee
markup_cents        = (markup_base_cents * markup_bps + 5000) / 10000           -- integer division ⇒ round half-up, ONE rounding step per version
                      or the flat amount (markup_source custom_flat)
                      or, with an override, the implied markup: landlord_price − tax − cost − fee + discount (may be negative)
fee_cents           = Σ lines(cancellation_fee)                               -- charged to landlord, not marked up
discount_cents      = Σ lines(discount)  (stored positive, subtracted)        -- goodwill; reduces landlord price only
landlord_price_cents= cost_cents + markup_cents + fee_cents − discount_cents + tax_cents   -- or override_cents if is_override
gross_profit_cents  = landlord_price_cents − tax_cents − cost_cents
effective_markup_cents = markup_cents − discount_cents                       -- fees and tax are not markup (= gross_profit − fee)
effective_markup_bps   = effective_markup_cents × 10000 / markup_base_cents     -- integer, half-up (half away from zero); NULL if base = 0
margin_bps          = gross_profit × 10000 / (landlord_price − tax)            -- integer, half away from zero; NULL if landlord_price − tax = 0
```

**Markup flag (one definition for every mode: percentage, flat amount, landlord-price override; W1 review):**
- `below_cost` if `gross_profit < 0`;
- otherwise `above_35` if `effective_markup_bps > 3500`;
- otherwise `in_band` if `band_min ≤ effective_markup_bps ≤ band_max` (the resolved rule's band, inclusive; default 1000–2000);
- otherwise `out_of_band`.
- Zero `markup_base`: an effective amount of 0 is `in_band`, a positive one `above_35`, a negative one `below_cost`.

So a 15% markup with a 14% goodwill discount is flagged by the 1% the landlord actually pays over cost (`out_of_band`), and a cancellation fee never counts as markup. A tiny base rounds honestly (1¢ at 15% is a 0¢ markup, 0%).

**Legacy snapshots with an unknown cost.** A backfilled `legacy` version whose request had no worker price row has `cost_known = false` and `markup_flag` NULL; its cost columns read 0, so **reports must exclude `cost_known = false` rows from profit, margin and markup figures**. An explicit $0 worker price is a known cost.

**Worked example.** Worker comp is $200 and markup is 20%:

| Step | Result |
|---|---|
| Markup | 20000 × 2000 = 40,000,000; (40,000,000 + 5000) / 10000 = **4000** |
| Landlord price | **24000** ($240.00) |
| Gross profit | **4000** ($40.00) |
| Margin | 4000 / 24000 = **16.67%** |

The UI always labels "Markup 20%" and "Margin 16.67%" separately.

**Rounding check.** $333.33 at 15% gives a markup of 4,999.95¢, which rounds to 5,000¢. Price: $383.33.

**Where it lives:**
- `private.compute_maintenance_price(p_lines jsonb, p_markup_bps int, p_markup_flat_cents bigint, p_override_cents bigint, p_band_min_bps int, p_band_max_bps int)` is IMMUTABLE and returns all the fields above, including `markup_flag`. Every pricing RPC and report calls it.
- `src/client/lib/pricing.ts` `computePricePreview()` mirrors it for live preview only.
- A parity test runs about 500 boundary and seeded-random cases through both.

**Markup resolution (most specific wins):** `property > landlord > category > default`.
- Each version snapshots `markup_bps` and `markup_source` (`rule:<id>` / `override` / `legacy`).
- **Markup policy (decided 2026-12-01):**
  - The default is 15%, and 10–20% is the normal band.
  - Admins may enter **any custom markup**, either as a percentage (any `markup_bps` 0–10000) or as a flat dollar amount (stored as `markup_source = 'custom_flat'` with `markup_cents` given directly).
  - There is no approval gate and no required reason; an optional note is kept.
  - The admin UI colour-codes the result:
    - neutral inside 10–20%;
    - a soft hint outside the band;
    - a **distinct highlight above 35%**;
    - a red warning when the landlord price is below cost (negative margin).
  - The flags are stored on the version (`markup_flag`: `in_band` / `out_of_band` / `above_35` / `below_cost`) so `/finance` reports can filter on them.

**Edge cases:**

| Case | Handling |
|---|---|
| Zero cost | Price is 0 unless overridden. Margin and markup show `—`. |
| Landlord price override below cost | Allowed; red warning in the composer; flagged `below_cost` in reports |
| Counter, reassign or change order | Always a new version, recalculated |
| Final cost differs from approved | `final` version. If it exceeds approved by the material threshold, landlord ratification is needed before invoicing; otherwise the admin absorbs the difference or bills it per policy **[D]**. |
| Cancellation after dispatch | Optional `cancellation_fee` line (trip charge) **[D]** |
| Warranty reopen | `warranty` version priced at $0 by default |
| Tax | `tax_cents` line, 0 in the MVP; outside markup and profit **[D]** |
| Processing fees (later) | `ProcessorFees` rows, never netted into payments. Gross profit is fee-free; net profit is reported separately. |

**Fix alongside this work:** `formatMoney` must show cents for money. Payment and price inputs parse to cents (`parseMoneyToCents`), never with `parseFloat`.

---

## 12. Notification event matrix

**Legend:**
- Recipients: T = tenant, W = the worker on the offer or assignment, L = owning landlord, A = admins (one "office" voice).
- **MVP channel:** durable in-app (`NotificationRecipients`) plus a bell badge. **Email** is built dark and switched on once a provider is approved (this is a paid service **[D]**). Push and SMS come later.
- Rules carried over from today:
  - Never notify the actor.
  - Workers hear only about their own offers and jobs.
  - Money in the text follows the §6 audience rules.

| Event | Recipients | Money in text |
|---|---|---|
| Request submitted | A (`Staff.gets_request_alerts`, finally wired); L if High/Urgent | none |
| Info requested / provided | the party asked / A | none |
| Offer sent / admin counter | W | W: own comp |
| Worker accepted / countered / declined / asked | A | A: full |
| Reassigned / offer withdrawn | old W ("job withdrawn"), new W (offer), T ("technician changed", only if previously told) | each W: own comp only |
| Sent for landlord approval | L (actionable) | L: landlord price only |
| Landlord approved / rejected / asked / reconsider | A (reconsider = high priority) | A: full |
| Authorized to proceed | W; T ("approved, scheduling next") | W: comp; T: none |
| Visit scheduled / rescheduled | T, W, L (optional) | none |
| Change order submitted / decided | A / W, and L if re-approval is needed | per audience |
| Emergency declared | L (immediately), A | L: cap and price when known |
| Work completed | A, T (fix-check prompt), L | none |
| Verified and closed / reopened / cancelled | T, L, W | none |
| Invoice issued / payment recorded | L / L + A | L: own amounts |
| Payout recorded | W | W: own payout |
| Offer or approval expiring (at 50% of the window and at T-2h, per decision #8) / expired | W or L, plus A on expiry | per audience |
| Overdue digest (no response, slipped schedule, unpaid invoice, payout pending) | A (daily) | A: full |

**Mechanism:**
- Workflow RPC → `MaintenanceWorkflowEvents` → in-transaction `private.fanout_workflow_event()` → `NotificationRecipients`, with server-rendered per-audience text and a dedupe key of `{type}:{request}:{entity_id}`.
- The bell (`notifications-host.tsx`) switches to reading `NotificationRecipients`; message rows stay inbox-backed.
- Reminders come from `run_workflow_sweeps(now)`, scheduled with pg_cron in production (**[D]**; not used in the repo yet) or a GitHub/Vercel cron. Tests call the function directly.

---

## 13. Security and privacy assessment

**Threat model:** the main risk is **cross-audience disclosure of money** and **unauthorized state or money changes**. Controls:

| Threat | Control |
|---|---|
| Money visible via `select *`, PostgREST embeds, Realtime payloads, or RPCs returning `MaintenanceRequests` | Money is confined to side tables (§3 rule 1). A catalogue test fails if any column matching `price\|cents\|markup\|profit\|payout\|amount` appears on a published or shared table. No money table is published to Realtime. |
| Leaks through history notes, comments, notifications or email | Money-free system notes; structured proposals instead of chat; per-audience rendered notifications; scoped comment channels (D6 fix) |
| Worker approves own counter, or counters someone else's offer | `mr_worker_respond` checks `offer.staff_id = current_staff_id()`; admin-only RPCs check `is_admin()`; offer state trigger |
| Landlord approves a stale price | Approve only on `pending` with a matching `price_version_id`, under `FOR UPDATE`; version snapshot plus `scope_hash`; superseded → HINT `SUPERSEDED` |
| Replay or double submit | `idempotency_key` UNIQUE on events and ledger rows; decision only from `pending` |
| IDOR via RPC parameters | Identity only from `auth.uid()`; ownership checked inside the lock; generic `P0002` |
| Worker widens own visibility | D2 fix: `services` becomes admin-approved |
| Evidence tampering | D1 fix: storage writes bound to `uploaded_by_user_id`; completion proof immutable |
| Premature or self-close | Workers can reach `work_completed` at most; `closed` is admin-only; the approval CHECK binds admins too |
| Property changes owner | `landlord_id` snapshotted on approvals and invoices; the new owner does not inherit the old owner's financials |
| Admin account compromise exposes all margins | Owner decided **no MFA requirement** (2026-12-01). Mitigations: enable leaked-password protection (pending dashboard toggle); audit every price, override and payment action; keep the admin count small. |
| Disintermediation | Worker contact exposed to tenant and landlord today (D10) **[D]** |

**Audit:** `MaintenanceWorkflowEvents` (append-only, no grants) records every pricing, override, emergency, approval, payment, payout and adjustment action with actor, before/after, reason and txid. Wave 0 also adds role and account-status change events.

---

## 14. Edge-case and exception matrix

| Scenario | Behaviour | MVP? |
|---|---|---|
| Worker declines | Offer `declined` with reason; A notified; admin creates a new offer to another worker (same or re-priced version) | ✓ |
| Offer expires | Sweep marks it `expired`; A notified; offer can be re-sent or reassigned | ✓ (sweep run manually or by cron) |
| Counter on a superseded offer | HINT `SUPERSEDED`; worker sees the Superseded state | ✓ |
| Landlord rejects after worker accepted | Approval `rejected`; stage stays `reviewing`; A re-scopes, re-prices or cancels; worker told the job is on hold, and withdrawn if cancelled | ✓ |
| Landlord asks for reconsideration | Target amount and reason go to A. A can absorb (lower markup, same comp, no worker step) or counter the worker; then a new approval | ✓ |
| Landlord never responds | Reminders at 50% of the window and at T-2h, then escalation to A at expiry; A can call and record "approved by phone" with a note (audited) **[D]** | ✓ |
| Emergency | Admin flag, make-safe cap, landlord notified immediately, ratification after | ✓ |
| Scope change during work | Change order; material → `on_hold(change_order)` plus re-approval; non-material → admin accepts, landlord notified | ✓ |
| Final cost differs from approved | `final` version; above threshold → landlord ratification before invoicing | ✓ |
| Tenant cancels | Only while `submitted`/`reviewing`; after dispatch, the tenant asks and the admin cancels (optional fee) | ✓ |
| Disputed or incomplete work | Tenant "not fixed" or admin reopen → new visit plus warranty version ($0); landlord dispute → `Disputes` | reopen ✓ / disputes P2 |
| Reopen after invoicing | Admin only; the invoice stays; extra charges only through a new change order and approval | ✓ |
| Worker leaves mid-job | Admin reassigns; the new offer supersedes; the old worker's payout covers only work done (adjustment) | ✓ |
| Multiple trades on one request | Out of MVP: one worker per request. Model it as child requests later. | later |
| Concurrent admins | `row_version` → second writer gets HINT `SUPERSEDED` → UI reloads | ✓ |
| Double tap / network retry | Idempotency key per dialog open; replay returns the original result | ✓ |
| Property-level request (no unit) | Landlord ownership via `property_id` (D5 fix) | ✓ |
| Property sold mid-job | Approvals and invoice keep `landlord_id_snapshot`; admin resolves manually | ✓ (snapshot) |
| Partial payment / overpayment / refund | Ledger sum drives status; overpayment rejected unless `credit`; refund = reversal row | ✓ |
| Payout before landlord pays | Allowed (LG carries the risk) or pay-when-paid **[D]** | ✓ (policy toggle) |
| Legacy in-flight requests | Stay v1 and finish on old paths; price rows mirrored to `legacy` versions | ✓ |

---

## 15. Multi-agent task assignments (Phase 4, after approval)

**Ownership rules:**
- The **shared contracts** (§3 rules, §5 states, §6 matrix, §8 schema, §10 RPC signatures, §11 formula) are frozen by the orchestrator. Changes go through an orchestrator-approved amendment to this doc.
- Each workstream gets its own branch or worktree off a shared integration branch.
- Only one stream owns any given file at a time. In particular, `supabase/migrations/*` (ordered prefixes), `src/client/lib/data.ts`, `types.supabase.ts` and `request-detail-page.tsx` each have a single owner per wave.

| Stream | Owner agent | Scope | Owns files | Depends on |
|---|---|---|---|---|
| WS-0 Hardening | Security + DB | D1–D6, D9 migrations and tests; `formatMoney` cents (D8) | `supabase/migrations/…_w0_*`, `tests/requirements/r7*`, `utils.ts` | — |
| WS-1 Schema and pricing core | DB + Finance | §8 tables, CHECKs, `compute_maintenance_price`, legacy backfill, `types.supabase.ts` | `…_v2_schema`, `…_v2_pricing_fn`, `…_v2_backfill*` | WS-0 merged |
| WS-2 Workflow RPCs | Backend | §10 RPCs, state triggers, sync of the legacy `status`, events + fan-out | `…_v2_rpcs`, `…_v2_events_notifications` | WS-1 |
| WS-3 Client data layer | Frontend | `lib/money.ts` (+ parity test), `lib/maintenance-workflow.ts` (zod), `useResource`, retire `setRequestPrice` for v2 | `src/client/lib/*` | WS-1 contracts (can start from signatures against stubs) |
| WS-4a Request page refactor | Frontend | Split `request-detail-page.tsx` into `request/*` with no behaviour change | `components/maintenance/request*` | — (parallel with WS-1) |
| WS-4b Role UIs | Frontend + UX | Admin composer, negotiation history, worker offer card and inbox, landlord approval, tenant stepper, `NextActionBanner`, change order, completion review | `components/maintenance/**`, `components/patterns/next-action-banner.tsx`, `my-jobs`, `landlord-*` | WS-2, WS-3, WS-4a |
| WS-5 Finance | Finance + Frontend | Invoice, ledger and payout RPCs; `/finance`; dialogs; reports. Move "billed spend" (`billed-spend.ts:25-31`; consumers `landlord-home-page.tsx:1550`, `landlord-queue.ts:109`, `landlord-properties.ts:279`) to invoiced amounts for v2 rows, excluding `work_completed`/`cancelled` (decision #24). | `…_v2_finance`, `components/finance/**` | WS-2 |
| WS-6 Notifications | Notifications | Bell switches to `NotificationRecipients`; sweep function; email outbox (dark) | `lib/notifications.ts`, `notifications-host.tsx`, `…_v2_notify_*` | WS-2 |
| WS-7 QA harness | QA | Personas `landlord2`/`admin2`/`worker3`, `sql-as` route, catalogue guards, real-Postgres concurrency job, `createUpTo` migration harness, e2e `wf6` at 1280 and 390 px. v2 seed fixtures: one request in every `work_stage` and approval state, for the emulator, `scripts/staging/seed.ts` and the demo world. Today's seed writes legacy prices directly (`tests/emulator/seed.ts:491-495`). Regression tests for history rows, the tenant-fix reset and the photo rule on v2 rows (§3 rule 10). | `tests/**`, `.github/workflows/ci.yml` | starts immediately |
| Review | Independent reviewer agents | Phase 5 adversarial review per wave | read-only | each wave |

**Integration checkpoints:**
1. **CP1** after WS-0, WS-1 and WS-7 harness: the emulator suite is green and the visibility catalogue guard passes.
2. **CP2** after WS-2 and WS-3: the RPC transition-table tests pass for every actor.
3. **CP3** after WS-4b, WS-5 and WS-6: four-role e2e passes on desktop and phone.
4. **CP4:** staging soak.

---

## 16. Dependency-aware roadmap

```
Prereq ─┬─ P1 Staging DB rebuild green (BUILD_PLAN 2.x)          [owner+ops]
        └─ P2 Release existing prod backlog separately (4.5)       [owner]
Wave 0  ── WS-0 hardening ───────────────┐            WS-7 harness (parallel) ──────────────┐
Wave 1  ── WS-1 schema+pricing ──► CP1 ──┤  WS-4a refactor (parallel)                         │
Wave 2  ── WS-2 RPCs ─► WS-3 client ─► CP2 ─► WS-4b role UIs ───────────────────────────► CP3 │
Wave 3  ──            WS-5 finance (after WS-2) ─────────────────────────────────────────► CP3 │
Wave 3  ──            WS-6 notifications (after WS-2) ───────────────────────────────────► CP3 ┘
Release ── R1 expand (flag off) ► R2 UI flag on (staging → prod new requests) ► soak ► R3 contract
```

**Critical path:** P1/P2 → WS-0 → WS-1 → WS-2 → WS-3 → WS-4b → CP3 → staging soak → R2.

| Item | Complexity | Main risk | Mitigation |
|---|---|---|---|
| WS-0 | M | Narrowing photo or comment access breaks a current flow | R4/R7 regression plus new denial tests |
| WS-1 | L | Backfill on real data; PGlite (PG18) vs Supabase (PG17) | `createUpTo` migration tests; rehearse on a staging copy |
| WS-2 | XL | State-machine bugs; admin bypass | Transition table drives both code review and tests; CHECK constraints as a backstop |
| WS-3 | M | Float or cents mismatch | Parity test |
| WS-4a | M | Regressions in an 1,800-line page | Existing render tests first; no behaviour change |
| WS-4b | XL | UX complexity for four roles | `NextActionBanner` pattern; design review at CP2 |
| WS-5 | L | Ledger correctness | Copy the `record_payment` pattern; invariant checks |
| WS-6 | M | Duplicate or leaky notifications | Dedupe keys; per-audience render tests |
| WS-7 | M | False confidence from serialized PGlite races | Real Postgres CI job |

---

## 17. MVP vs future

**MVP (Waves 0–3):**
- Hardening.
- Versioned pricing with markup rules and live profit preview.
- **Targeted** single-worker offers with accept / counter / decline / ask.
- Admin counter, reassign and withdraw.
- Sequential landlord approve / reject / ask / reconsider.
- Emergency flag and cap.
- Change orders with material-change re-approval.
- Worker-or-admin scheduling with visits.
- Completion with final cost lines and receipts.
- Admin verify and close, cancel, reopen (warranty).
- Manual invoices, landlord payments, refunds and credits, worker payouts, adjustments.
- `/finance` reconciliation (A/R, payouts due, job profitability, exceptions).
- Durable in-app notifications; reminder sweep (manual or cron).
- Scoped comment channels.
- Full test plan and the two-layer flag.

**Phase 2:**
- Email delivery (provider approval).
- Landlord NTE auto-approval.
- Pool offers on v2 (re-enable self-claim).
- Disputes workflow.
- Server-persisted notification preferences.
- Realtime invalidation with private channels.
- Monthly landlord statements.
- PDF invoices and receipts.

**Phase 3:**
- Stripe card/ACH for landlord invoices (reuse `PaymentIntents` and the webhook after its fixes).
- Stripe Connect payouts (`StaffPayoutAccounts`, `ProcessorFees`).
- Web push and SMS.
- Multi-trade jobs.
- Tax.
- Concurrent-approval option.

---

## 18. Test plan

**Baseline (2026-12-01, run by the QA agent):** all green.

| Suite | Result |
|---|---|
| `pnpm test` | 1,067 passed, 10 todo |
| typecheck and test typecheck | pass |
| Playwright e2e | 32 passed |
| Smoke | 14 passed |

1. **Unit** (`tests/unit/pricing.test.ts`, `money.test.ts`): table-driven cases.
   - Markups of 0 / 10 / 15 / 20 / 12.5%.
   - Comp of 0¢, 1¢, $0.99, $99.99, $10,000, and the maximum.
   - Half-cent boundaries, override below cost, change-order deltas, partial payments, refunds, and "closed ≠ paid".
   - Cents parse/format round-trips.
   - **TS ↔ SQL parity** over about 500 seeded cases.
   - Pure transition table: every (state, event, actor).
2. **DB / emulator.**
   - `[WF6]` negotiation and approval: every RPC transition valid or invalid per actor. A refusal leaves rows and history unchanged.
   - `[R10]` money visibility: every money table, view and RPC result per persona (tenant, assigned / pool / other worker, landlord, `landlord2`, pending, anon), checked both through `data.ts` and through raw `sql-as`.
   - **Catalogue guards:** no money column on Realtime-published tables or `MaintenanceRequests`; every view is `security_invoker`.
3. **Concurrency** (new CI job on real `postgres:17`, because PGlite serializes): two admins on the same request; stale landlord approve; accept vs counter; double-submit with the same key; double payment.
4. **Migration:** `createUpTo(version)` plus a pre-migration world (every status, priced/unpriced, pooled, closed). Assert backfill amounts in cents, row counts, and that the old-UI WF1/WF3/WF5/R4 suites still pass after the expand.
5. **E2E** (`wf6-priced-job.spec.ts`, four roles, **1280 px and 390×844**):
   - Scenarios: happy path; negotiation; landlord reject and reconsider; change order with re-approval; emergency; cancel; reopen.
   - DOM assertion that no `$` amount renders for the tenant, and that only the viewer's own figure renders for the worker or landlord.
   - Add to CI as non-required, then required.
6. **Regression:** existing maintenance suites tagged `[REG]`, run with the v2 flag on and off.
7. **Staging (real Supabase):** Realtime payload check as tenant and worker; Supabase security and performance advisors; `scripts/staging/schema.ts` drift diff.
8. **Accessibility:** keyboard and screen-reader pass on the new cards and dialogs; `role="status"` on `NextActionBanner`; 44px targets.

---

## 19. Deployment and rollback

**Flags:**
- Server: `Settings.maintenance_workflow_v2_enabled`, checked inside every v2 RPC.
- Client: `VITE_FEATURE_MAINTENANCE_V2`, plus sub-flags for finance and notifications.
- Default: off in production, on in staging.

**Sequence:**
1. P1/P2.
2. R0 hardening.
3. R1 expand (flag off).
4. Staging: flag on, seeded four-role click-through (`docs/staging/CLICK_THROUGH.md`), smoke, and at least one week of soak with nightly reset.
5. R2: production UI flag on for **new** requests.
6. At least two weeks of production soak.
7. R3 contract.

**Per production release:**
- Take an on-demand backup.
- Run `supabase db push` with versions matching the files (until Phase 4 / O8 auto-deploy).
- Check the advisors.
- Post-deploy smoke.

**Rollback:**
- Turn the flag off, which makes v2 RPCs refuse calls while v1 paths keep working.
- Roll back on Vercel instantly.
- Fix forward with a new migration.
- R3 is irreversible without a restore, which is why it waits for soak.

**Observability to add:**
- Client error reporting with PII and money scrubbed **[D]**.
- Scheduled SQL invariant checks:
  - `profit = price − cost`
  - no `in_progress` without approval or emergency
  - ledger SUM equals cached status
  - no money column on published tables
- Admin exception views: closed but uninvoiced, paid but payout pending more than N days, negative margin, approvals waiting more than N hours.

---

## 20. Definition of done and acceptance criteria

**For every stream:**
- Migrations are forward-only and pass on an empty emulator **and** on a seeded pre-migration database.
- `types.supabase.ts` is updated.
- Unit, DB and e2e tests are added, and all existing suites stay green.
- No new money column is reachable by a non-entitled role (catalogue and persona tests).
- Phase 5 independent review is signed off.
- The doc is updated.

**Business acceptance:**
1. Tenant submits → admin prices $200 at 20% → the admin sees landlord price $240.00, profit $40.00, markup 20%, margin 16.67%. The worker sees only $200.00, the landlord sees only $240.00 (after the worker accepts), and the tenant sees no amount anywhere: UI, API, notifications or Realtime.
2. A worker counter of $230 with a reason produces v2. The admin accepts, the landlord price recalculates to $276.00, and the landlord approves v2. History shows v1 and v2 with actors, reasons and times.
3. A landlord approval on a superseded version is refused, and the UI shows Superseded.
4. A non-emergency job cannot reach `scheduled`/`in_progress` without an approved version. This holds even for admin direct SQL through PostgREST.
5. A change order raising the price beyond the threshold blocks work and requires re-approval; a decrease does not.
6. Worker completion leads to `work_completed`, not `closed`. Only an admin closes. Closing sets landlord billing to `unbilled`, not `paid`.
7. A partial landlord payment gives `partially_paid` with the correct balance. A duplicate submission with the same key records once. A refund is a reversal row.
8. A payout is recorded once per request version; the worker sees "Paid <date>".
9. Every action appears in `MaintenanceWorkflowEvents` with actor and reason. No v2 audit row can be deleted.
10. Existing v1 requests keep working unchanged with the flag on or off.
11. All new screens work at 390 px with 44px targets and pass the accessibility checks.

---

## 21. Outstanding business decisions (owner approval needed)

Each decision has a recommended default. Wave 0 and Wave 1 can start with these defaults; the items marked ⚠ must be decided before Wave 2 UI work.

| # | Decision | Recommended default |
|---|---|---|
| 1 ✅ | Approval order | **Decided:** sequential. The worker accepts first, then the landlord approves. NTE auto-approve in phase 2. |
| 2 ✅ | Is Landlord Gopher merchant of record (landlord pays LG, LG pays worker)? | **Decided:** yes. LG invoices landlords and pays workers. 1099 and tax implications go to the accountant. |
| 3 ✅ | Markup default, band, cap, and who overrides | **Decided:** 15% default; 10–20% normal band; admins may set any custom markup (percent or flat $); above 35% is colour-highlighted on the admin side, with no approval gate (§11) |
| 4 | Markup on materials? On trip charges? | Materials yes (configurable); trip yes; pass-through fees no; tax never |
| 5 ✅ | Material-change threshold | **Decided:** landlord price up more than max($100, 10%) vs last approved, or any change of trade or scope |
| 6 ✅ | Emergency: who declares, and the cap | **Decided:** admin only; $500 make-safe cap; landlord ratifies after |
| 7 ✅ | Who schedules the visit? | **Decided:** admins schedule (the 2026-11-18 decision stands) |
| 8 | Offer and approval expiry, reminders | Offer 24h (4h for urgent); approval 48h (4h for urgent); reminder at 50% and T-2h; escalate to admins |
| 9 | Targeted vs pool offers | Targeted in the MVP; pool later |
| 10 | Can workers see counter history and the bidder count? | Own history yes; bidder count never |
| 11 ✅ | Where price discussion happens | **Decided:** price discussion goes in private, request-linked office threads (`OfficeMessages`), never the shared thread. Landlord stays in the shared thread with a clear label; `internal` comments are scoped per worker in Wave 0. |
| 12 | Tenant sees "awaiting owner approval"? | No: the tenant sees "Reviewing" or "Scheduling" |
| 13 | Tenant sees worker name before authorization? | No; only after authorization |
| 14 | Worker contact visible to tenants and landlords (disintermediation) | Hide email and company from tenant and landlord; keep first name; phone only on the visit day **[confirm]** |
| 15 | Who approves worker `services`? | Admin only (D2 fix) |
| 16 | Cancellation fee after dispatch | Allowed as a trip-charge line, admin discretion |
| 17 | Warranty reopen pricing | $0 warranty version within 30 days of close |
| 18 | Payout timing | On admin close (LG carries collection risk), with an option for pay-when-paid |
| 19 | Invoice per job vs monthly statement | Per job in the MVP; statements in phase 2 |
| 20 | Net terms, late fees, deposits for large jobs | Net 15; no late fees in the MVP; deposits later |
| 21 | Who pays card/ACH fees (when Stripe arrives) | LG absorbs ACH; card surcharge is a separate line where legal |
| 22 | Sales tax on repairs | Accountant to confirm by state; `tax_cents` = 0 until then |
| 23 | Currency | USD only |
| 24 | "Billed spend" meaning on landlord dashboards | Invoiced amount (switch from "closed + current price") |
| 25 ✅ | Admin MFA before margins and payments ship | **Decided:** not required |
| 26 | Email provider (paid service) and SMS | Resend-class transactional email in phase 2; SMS later |
| 27 | pg_cron vs external cron for reminders | pg_cron in production; direct calls in tests |
| 28 | Error reporting vendor (paid service) | Sentry-class with PII and money scrubbing |
| 29 | Property sold mid-job | Snapshot the original landlord; admin resolves manually |
| 30 | Phone or verbal landlord approval recorded by admin | Allowed, audited, with a note |

---

## Appendix A: independent plan review (2026-12-01)

A fresh reviewer agent, not involved in drafting, checked this plan against the code. The orchestrator re-verified the critical items (the MR SELECT policy at `20261118190000:347-359`; `UPDATE OF status` triggers at `:603-606`; table-level grants at `20261114010000:7-14`). All findings were accepted and folded in above:

| Finding | Disposition |
|---|---|
| **C1:** A trigger-derived `status` would skip `UPDATE OF status` triggers (history, tenant-fix reset, photo cutoff), and BEFORE-trigger name order runs the protect trigger first | §3 rule 10: RPCs set `status` explicitly; the trigger only validates |
| **C2:** Non-admin RPCs are blocked by `protect_maintenance_request` and `keep_visit_window` | §3 rule 9: `v2_*` flow flags in both triggers |
| **C3:** A worker with a targeted offer can't read the request; assigning early leaks worker identity to the tenant | §8.1 `has_open_offer_to_me()` preview branch; assign only at authorization |
| **C4:** Existing tenant reopen/confirm RPCs conflict with v2 | §10 v2 branches with stage restrictions |
| **M1:** Column REVOKE is a no-op under a table grant; admins bypass the protect trigger; single-column pointer FKs | §3 rule 8, §8.1 (grant column list, pre-bypass v2 check, composite FKs) |
| **M2:** Legacy price tables would leak v2 amounts | §9 R1 `v2_legacy_guards`; no projections for v2 rows |
| **M3:** New comment audiences would leak to workers; `OfficeMessages` already exists | §8.4: reuse `OfficeMessages` with a request link; Wave 0 `audience_staff_id` |
| **M4:** Free text on the request row can carry money | §3 rule 1, §8.1 coded reasons; free text in the side table |
| **M5:** Idempotency design holes | §3 rule 5: `private.rpc_idempotency` keyed by actor + rpc + key |
| **M6:** Creation paths unconstrained | §8.1 BEFORE INSERT trigger; §10 `mr_create_request` |
| **M7:** Backfill could violate the markup CHECK; `legacy_unknown` missing | §9 (NULL bps for legacy); §5.3 enum |
| **M8:** Formula gaps (discount, fee, trip); "owner" role doesn't exist | §11 formula; §8.2 derived totals; §10/§11 (superseded by the owner decision: custom markup is allowed with colour flags, no approval gate) |
| **M9:** Billed-spend consumers had no owner | WS-5 |
| **M10:** A permanent emergency flag bypasses approval forever | §5.1 scoped emergency (version + window) |
| **Minor:** D1/D4/D6 citations, Wave 0 scope, reminder timing, missing state transitions, close history row, approval state visible to the tenant, change-order scoping, the `40001` overload, seed fixtures | fixed in §1, §2.4, §5.1, §8, §12, §14, §15 |

---

## Appendix B: Wave 0 status (2026-12-01)

**Done on `claude/sweet-planck-ckopqu`** (local emulator only; nothing applied to staging or production). It covers D1–D6, D8 and D9, plus the fixes from an independent code review.

**Migrations**

| Migration | What it does |
|---|---|
| `20261201120000_w0_storage_photo_uploader_bind` | Photo storage writes are bound to the uploader (D1) |
| `…120100_w0_worker_services_admin_only` | Only the office can set a worker's trades (D2) |
| `…120200_w0_protect_trigger_close_gaps` | Workers can't change priority, vendor or property; Closed requests are frozen for workers; start and close times are set by the server (D3) |
| `…120300_w0_request_delete_archive` | Deleting a request archives it first. Hard delete keeps working. (D4) |
| `…120400_w0_landlord_owns_property_level` | Landlords can see property-level requests (D5) |
| `…120500_w0_internal_comment_audience_staff` | Internal comments are scoped to a worker (D6) |
| `…120600_w0_payments_idempotency` | Manual payments are idempotent and deletions are recorded (D9) |
| `…130000_w0_photo_path_unique` | Review C1: one photo row per storage path, so a duplicate row can't adopt another user's file |
| `…130100_w0_comment_audience_correction` | Review M1 and M2: conservative backfill, office notes handed to the next assignee, and a hand-over log |
| `…130200_w0_record_payment_cents_and_replay` | Review M3: amounts must be whole cents, and a replay with a different payload is refused |
| `…130300_w0_archive_more_children` | Review M4: the archive also keeps prices, staff notes and thread reads |
| `…130400_w0_block_worker_reopen_to_open` | A worker can't move a job back to Open, except through the release flow |
| `…235900_w0_reconcile_staging_123_protect` | Keeps the W0 protect trigger alongside staging #123's `property_id` guard |
| `…235950_w0_photo_delete_closed_freeze` | Review #128: photo files and the tenant's photo rows can't be deleted once the request is Closed (admin still can) |
| `20261202120100_w0_reconcile_staging_127` | Re-creates the photo-row DELETE policy, `can_select_maintenance_request` and the request select policy as the union of W0 and staging #127 |

**Reconciled with staging PR #111 (landlord report-an-issue, LP-B1).** `20261130140000_landlord_create_maintenance_request` sorts before every W0 file and re-creates objects W0 also re-creates. The W0 files were edited in place (they have never been applied anywhere) so the final state is the union of both:
- D5 (`…120400`): `landlord_owns_request_location` calls #111's `landlord_owns_property` for property-level requests; `landlord_owns_request`, `can_select_maintenance_request` and the request select policy keep #111's meaning and column predicates (landlord `INSERT … RETURNING` still works). #111's `maintenance_requests_insert_landlord` policy and `can_upload_maintenance_photo` are not re-created by W0 and stay as #111 wrote them.
- D1 (`…120000`) and C1 (`…130000`): storage INSERT and DELETE stay bound to the uploader for every role, so a landlord uploads, retries and removes their own photo on their own Open, unassigned, landlord-created draft (LP-B1). Storage UPDATE is admin, or the uploading worker **or landlord** while `can_upload_maintenance_photo` holds and the request is not Closed. Tenants still never replace a file.
- Proven by the `[W0] landlord report-an-issue (#111, LP-B1) survives the W0 policies` tests.

**Reconciled with staging PR #127 (landlord follow-ups).** `20261202100000_landlord_request_reporter_and_guards` and `20261202120000_tenant_sees_landlord_requests` sort after every W0 file. Staging's files are not edited; `20261202120100_w0_reconcile_staging_127` sorts after them and re-creates the overlapping objects as the union:
- `maintenance_photos_delete`: #127 lets the reporting landlord delete their own photo row while `can_upload_maintenance_photo` holds; W0 #128 freezes non-admin row deletes once the request is Closed. Final: admin; tenant or landlord uploader while `can_upload_maintenance_photo` holds and the request is not Closed; the failed-upload branch unchanged.
- `can_select_maintenance_request` and `maintenance_requests_select`: #127's branch (the unit's current tenant reads landlord-filed unit requests) plus D5's single `landlord_owns_request_location` rule. No change in behaviour; D6 internal-comment scoping still applies to the unit tenant.
- Not re-created: `can_upload_maintenance_photo`, `maintenance_comments_insert`, `office_messages_insert` and `protect_submitted_by_landlord` (W0 never defined them, so #127's version is already the union).
- Proven by the `[W0] staging #127 (landlord follow-ups) and W0 hold together` tests. `tests/unit/migration-versions-unique.test.ts` fails if two migration files share a 14-digit version.

**Wave 1 migrations renumbered after staging #127.** Supabase identifies a migration by its 14-digit version, and the first two W1 files had the same versions as #127's (`20261202100000`, `20261202110000`). None of the W1 files had been applied anywhere, so all fifteen moved after staging's latest (`20261202120000`) and the W0 #127 reconcile (`20261202120100`), keeping their order: `202612021000xx_w1_*` → `202612021300xx_w1_*` (`…130000_w1_request_workflow_columns` to `…130700_w1_staff_notes_admin_write`) and `202612021100xx_w1_*` → `202612021400xx_w1_*` (`…140000_w1_backstop_validity` to `…140600_w1_reconcile_staging_123_protect`). Wave 1 now sorts after #127, so its final definitions include #127's intent:
- `…140600_w1_reconcile_staging_123_protect` (the last `protect_maintenance_request`): `submitted_by_landlord_id` joins `submitted_by_tenant_id` in the v2 lock and in the non-admin field lock. #127's own `protect_submitted_by_landlord` trigger stays.
- `…130500_w1_legacy_guards`: the column-level UPDATE grant does not include `submitted_by_landlord_id`. It is set at INSERT (still table-level) and no client path updates it.
- `…130000_w1_request_workflow_columns`: the BEFORE INSERT defaults trigger does not touch the reporter columns, so a landlord's v2 request keeps `submitted_by_landlord_id`.

**Client**
- `src/client/lib/money.ts`: integer-cents helpers.
- `formatMoney` now shows cents when the amount isn't a whole dollar.
- Totals are summed in cents across the dashboards, rent and landlord pages.
- The payment dialog works in cents and uses an idempotency key per dialog open.
- The worker's trades are shown read-only.

**Tests**

| Suite | Result |
|---|---|
| `pnpm test` | 1,263 passed (baseline was 1,067). The `[W0]` suite has 47 tests; its defect tests fail on the pre-fix schema. |
| e2e | 32 passed |
| smoke | 14 passed |
| typecheck and build | green |

**Follow-ups found in Wave 0, not yet done**
1. **`MaintenanceRequestStaffNotes`** is never shown in the portal. Even so, the assigned worker can write to it through the API, and any later assignee can read it. Make it admin-write-only, or clear it on hand-over. Small; fold into Wave 1.
2. **Request page locale.** The request page used to force `en-US` money formatting; it now follows the browser's locale like the rest of the app (`formatMoney`). The business is USD-only, so this has no effect for US browsers.
3. **Admin direct reassignment** keeps the previous worker's `started_at`. v2 RPCs replace direct reassignment (Wave 2).
4. **Concurrency.** PGlite runs one connection, so the "simultaneous" tests run serially. The real-Postgres concurrency CI job (WS-7) is still needed.
5. **Leftover float sums.** `payments-model.ts` `formatUsd` (always shows two decimals) and the rent page's remaining displays should move to `money.ts`.
6. **Release ordering is unchanged.** Wave 0 must ship to production after the existing backlog release (§9 prerequisites).

---

## 22. Owner feedback amendments (2026-12-08)

**Source:** [`product-feedback-2026-12-08.md`](./product-feedback-2026-12-08.md). These amend Wave 2 sequencing and UI delivery. Wave 0/1 schema remains the foundation; RPC writers and UI must absorb the changes below before claiming the full Ticket lifecycle.

### 22.1 UI delivery — Replit

New Ticket workflow, quote, approval, and related role screens will be built in **Replit**, not as the primary Vite portal FE for those surfaces. Constraints:

- Supabase project, migrations, RPCs, and RLS in **this repo** remain authoritative.
- Replit clients call the same SECURITY DEFINER RPCs; no client-only enforcement of money, audience, or stage transitions.
- Shared Auth; staging flag `maintenance_workflow_v2_enabled` still gates server behavior.
- Avoid dual competing UIs writing the same rows through different rules — document which surfaces remain on the Vite portal during transition.

### 22.2 Quote / pricing sequence (amends §4 swimlane and §21 #1)

Owner-described payment/quote process:

1. **Technician** submits a quote: pictures, **videos**, notes, and their price.
2. **Admin** approves or rejects the technician price.
3. **Admin** prepares the landlord-facing quote; pictures/videos **automatically transfer** from the technician quote.
4. **Office adds margin** and notes (see clarification C1 — default assumption: admin/office sets markup, not the landlord).
5. Quote is **sent to the landlord** for approval.

**Impact on prior design:**

| Prior v2 assumption | Amendment |
|---------------------|-----------|
| Admin often authors worker comp + markup first, then worker accepts | Technician **authors** the first priced quote (comp + evidence); admin **approves that comp** before landlord packaging |
| Worker accept then landlord approve (§21 #1) | Keep sequential economics, but insert explicit **admin approve technician quote** before landlord package/send |
| Photos primarily on the request | Quotes need **version-scoped media**, including video; define storage caps/MIME and copy rules into the landlord package |
| Markup set when creating offer | Markup applied when admin prepares the landlord quote after tech-price approval |

**RPC / product follow-ups (Wave 2):** extend or split `mr_create_offer` / `mr_worker_respond` / `mr_admin_respond` so a technician-originated quote version can sit `proposed` for **admin tech-price approval**, then a landlord package version (with markup + transferred media) goes `pending` on `LandlordApprovals`. Exact procedure names stay in the RPC contract — update that contract in the same Wave 2 slice that implements this.

**Open clarification C1:** confirm admin/office (not landlord) adds margin before send. If the landlord must edit margin, that contradicts LG merchant-of-record markup control (§21 #2–#3) and needs an explicit override.

### 22.3 Tenant priority (new intake rule)

**Rule:** Tenants (and, unless product says otherwise, landlords) **cannot** set ticket `priority`. Only administrators set priority during triage (`mr_triage` or equivalent).

- Default new tickets to `Normal`.
- Remove priority controls from non-admin intake UIs (Replit + any remaining Vite submit dialogs).
- Aligns with §4 emergency rule: only an admin declares Emergency.
- Optional: non-admin free-text “how urgent does this feel?” that does **not** write `priority`.

### 22.4 Terminology cross-links

- Prefer UI noun **Ticket** (reopen terminology D17) — see feedback intake F1.
- Prefer nav **Users** over **People** — see F3.
- Document audience defaults for invoices/reports vs leases — see F4 and D15.

### 22.5 Checkpoint

Do not start Replit quote UI against production until:

1. C1 (margin author) is confirmed,
2. RPC contract amendment for §22.2 is reviewed,
3. Video storage policy is specified,
4. Staging has the RPCs behind the v2 flag with emulator tests green.
