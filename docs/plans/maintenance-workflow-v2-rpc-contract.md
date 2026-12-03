# Maintenance workflow v2: Wave 2 RPC contract

**Status:** frozen for Wave 2 (2026-12-01). This is the shared contract between WS-2 (the database RPCs) and WS-3/WS-4b (the client). A change needs an orchestrator amendment to this file. Parent plan: [`maintenance-workflow-v2.md`](maintenance-workflow-v2.md) (§3 rules, §5 states, §6 matrix, §10, §21 decisions).

Finance RPCs (`fin_*`), notification fan-out and the reminder sweep are **Wave 3** and are not part of this contract. *(Narrowed by Amendment 1, item 2.)*

## Amendment 1 (2026-12-03)

Recorded by the orchestrator with the owner's decisions in [`maintenance-workflow-v2-wave2-plan.md`](maintenance-workflow-v2-wave2-plan.md) §3. Where this amendment and the text below disagree, this amendment wins.

1. **Office message link (§4).** The column already exists as `OfficeMessages.request_id` (`20261202110000_office_message_request_link.sql`), with its author check in `office_messages_insert`. WS-2 uses it and adds no column. Read `maintenance_request_id` in §4 as `request_id`.
2. **Notifications.** The notification pipeline (rows, bell, email, push) shipped to `staging` in PR #144. Wave 2 adds five "your turn" event types through it: `offer.received`, `offer.responded`, `approval.requested`, `approval.decided` and `info.requested`, with per-audience templates that are money-safe for tenants. Wave 2 also makes the existing capture triggers correct on v2 rows. Reminders, escalations and the sweep stay in Wave 3.
3. **Two server switches.** `maintenance_workflow_v2_enabled` now only decides whether **new** requests start on v2. A new setting `maintenance_workflow_v2_actions_enabled` (default `false`) gates every v2 mutation. When it is off, mutations raise `FEATURE_OFF`. Read "Server switch" in §0 as this setting.
4. **Adoption of existing open requests (owner decision D).** New mutation `mr_v2_adopt(p_request_id)`, administrator or service role, plus the batch `admin_v2_adopt_open_requests(p_dry_run boolean) → jsonb`. Both take the usual idempotency key; the batch uses one key per request.
   - **Mapping:**
     - Open and unassigned → `submitted`, with any pool offer cleared.
     - Open with a technician → `authorized`.
     - Scheduled → `scheduled`, plus a `MaintenanceVisits` row.
     - In Progress → `in_progress`.
     - On Hold → `on_hold`, `hold_kind = 'other'`.
     - Closed is refused (`INVALID_TRANSITION`).
   - **In-flight jobs** get an `approved` version of the new kind `adopted`, built from the **current** v1 prices, plus a `grandfathered` landlord approval. When a landlord or technician price is missing, the call raises `P0001` HINT `NEEDS_PRICE`, and the dry run lists the job.
   - One `adopted` workflow event per request; no notifications.
   - `reopen_maintenance_request_not_fixed` and the administrator reopen adopt a v1 request first.
   - Flow: `v2_adopt`.
6. **Flows as built (slice 2.0, `20261203100000_w2_flow_foundations.sql`).** The `lg.mr_flow` list in §0 is replaced by the rules in `private.mr_v2_flow_rule(flow)`. Each rule names the roles, the columns and the stage moves the flow allows. `protect_maintenance_request()` checks every `v2_*` write against its rule through `private.mr_v2_apply_flow`. That binds administrators and the service role too, and it sets the server-owned times (`started_at`, `closed_at`, `admin_closed_*`, `cancelled_at`).
   - **Flows:** `v2_triage`, `v2_info`, `v2_offer`, `v2_authorize`, `v2_emergency`, `v2_schedule`, `v2_start`, `v2_hold`, `v2_resume`, `v2_change_order`, `v2_complete`, `v2_close`, `v2_reopen`, `v2_reassign`, `v2_cancel` and `v2_adopt`.
   - **Repair flow:** `v2_ops` is a service-role-only repair flow, with no signed-in user. It skips the rule, but CHECKs and the approval backstop still apply.
   - **Changes from §0:** `v2_accept` is dropped. A technician accepting a Technician Offer does not change the request row, and the landlord's approval uses `v2_authorize`.
   - **Errors:** an unknown flow or a role outside the rule raises 42501 (HINT `V2_WORKFLOW`); a move outside the rule raises `INVALID_TRANSITION`.
   - **Helpers:** RPCs open with `private.mr_v2_begin(...)`, which runs the §0 checks in order, and close with `private.mr_v2_finish(...)`, which stores the envelope for replay. Idempotency keys are per caller.
7. **Wording.** Codes stay as written. UI copy follows `docs/terminology/TERMINOLOGY_DECISION_REGISTER.md` (D03, D12, D19, D20, D22 and others), for example Maintenance Technician, Technician Offer, Landlord Approval and Technician Pay.

## 0. Conventions

- **Function shape.** Every function is `public`, `SECURITY DEFINER`, `SET search_path TO ''`, and EXECUTE is granted to `authenticated` only.
  - Each one checks `private.current_role()` and the account's approval status itself.
  - The actor is always `auth.uid()` / `private.current_*_id()`; no function takes a `p_staff_id` or `p_landlord_id` as identity.
  - If the caller cannot see the request, the function raises `P0002` "not found". It never reveals that the row exists.
- **Server switch.** Every v2 mutation first checks `Settings.maintenance_workflow_v2_enabled = 'true'`. When the switch is off it raises `P0001` with HINT `FEATURE_OFF`. Read RPCs keep working for existing v2 rows.
- **Mutation arguments.** Every mutation takes `p_expected_version int` (the request's `row_version`) and `p_idempotency_key uuid`.
  - Order of checks: idempotency lookup → version check → business rules.
  - On a replay, the function returns the stored, caller-shaped response.
  - On a version mismatch, it raises `P0001` HINT `SUPERSEDED`.
- **Events.** Every mutation writes exactly one `MaintenanceWorkflowEvents` row per affected request. `payload` holds the full admin detail. A free-text `reason` may contain anything, because the table is admin-only.
- **Writing status.** RPCs that change stage SET both `work_stage` and `status`, the latter from `private.legacy_status_for_stage()` (§3 rule 10). Each RPC uses its own `lg.mr_flow` value (`v2_offer`, `v2_accept`, `v2_schedule`, `v2_start`, `v2_hold`, `v2_resume`, `v2_complete`, `v2_close`, `v2_reopen`, `v2_cancel`, `v2_reassign`, `v2_emergency`, `v2_info`). `protect_maintenance_request` and `keep_visit_window` let a `v2_*` flow through only for the columns that flow is allowed to change. This is WS-2's first migration (§3 rule 9).
- **Same stage, new step.** When a transition doesn't change `status` (e.g. `work_completed` → `closed`), the RPC inserts the `MaintenanceRequestStatusHistory` row itself with a system note. The note is **money-free and role-neutral**, e.g. "Verified and closed", never "Landlord approved $240".

### 0.1 Envelope returned by every mutation

```json
{
  "request_id": 123,
  "row_version": 7,
  "work_stage": "reviewing",
  "result": { "...": "RPC-specific, shaped for the caller" }
}
```

After a mutation the client refetches `get_request_workflow` for display; mutations don't return the whole view.

### 0.2 Errors

| SQLSTATE | HINT | Meaning | Client behaviour |
|---|---|---|---|
| `P0001` | `SUPERSEDED` | `row_version`, or the offer, approval or version acted on, is stale | Superseded state + refetch |
| `P0001` | `INVALID_TRANSITION` | Action not allowed from the current stage or status | Show message, refetch |
| `P0001` | `NEEDS_APPROVAL` | Backstop: work needs an approved version or an active emergency | Show message |
| `P0001` | `OVER_EMERGENCY_CAP` | Emergency version above the cap | Field error |
| `P0001` | `OFFER_CLOSED` | Offer expired, withdrawn or taken | Expired / superseded state |
| `P0001` | `NOT_V2` | v2 RPC called on a v1 request | Use the legacy UI |
| `P0001` | `FEATURE_OFF` | Server switch off | Hide v2 actions |
| `42501` | — | Role not allowed | Generic "not allowed" |
| `P0002` | — | Not found, or not visible to the caller | Not-available state |
| `22023` | field name, when relevant | Invalid input, or idempotency key reused with a different payload | Field or form error |
| `40001` | — | Real serialization failure | Retry once automatically |

Error **messages never contain amounts.**

### 0.3 Settings keys

All are text in `Settings`, with defaults inserted by WS-2's migration.

| Key | Default | Meaning |
|---|---|---|
| `maintenance_workflow_v2_enabled` | `false` | Server switch (exists, W1) |
| `maintenance_offer_ttl_hours` / `…_urgent` | `24` / `4` | Offer expiry (decision #8) |
| `maintenance_approval_ttl_hours` / `…_urgent` | `48` / `4` | Landlord approval expiry |
| `maintenance_reapproval_min_cents` | `10000` | Material change: more than $100 … |
| `maintenance_reapproval_pct_bps` | `1000` | … or more than 10% over the last approved price (whichever is larger), decision #5 |
| `maintenance_emergency_cap_cents` | `50000` | $500 make-safe cap on the **landlord price** of an emergency version (decision #6) |
| `maintenance_emergency_window_hours` | `72` | Default `emergency_until` (hard CHECK cap from W1 fix) |

## 1. Who acts next (role-safe)

`get_request_workflow` computes `my_action` (what the **viewer** should do, or `null`) and `waiting_on` (who the viewer is waiting for, or `null`). These are codes; the client maps codes to copy.

**Role-safety rule:** a tenant's `waiting_on` is only ever `office`, `worker`, or `null`. It is never `landlord`, so the tenant never learns that an owner approval or a price exists. A worker never sees `landlord` either; they see `office`.

| Situation (stage + approval state) | admin `my_action` | worker `my_action` | landlord `my_action` | tenant `waiting_on` |
|---|---|---|---|---|
| `submitted` | `triage` | — | — | `office` |
| `reviewing`, info requested from X | — (waiting X) | `answer_info` if X = worker | `answer_info` if X = landlord | tenant `my_action = answer_info` if X = tenant, else `office` |
| `reviewing`, no open offer | `price_and_offer` | — | — | `office` |
| `reviewing`, offer open | — (waiting worker) | `respond_offer` | — | `office` |
| `reviewing`, worker countered / declined / asked | `review_worker_response` | — | — | `office` |
| `reviewing`, approval pending | — (waiting landlord) | — (waiting office) | `approve_price` | `office` |
| `reviewing`, landlord rejected / asked / reconsider | `review_landlord_response` | — | — | `office` |
| `authorized` | `schedule_visit` | — | — | `office` |
| `scheduled` | — | `start_work` | — | `worker` |
| `in_progress` | — | `complete_work` | — | `worker` |
| `on_hold` (`change_order`), CO proposed | `review_change_order` | — | — | `office` |
| `on_hold` (`change_order`), CO re-approval pending | — | — | `approve_price` | `office` |
| `on_hold` (other) | `resolve_hold` | `resume_work` | — | `worker` |
| emergency pending ratification (any stage) | — | — | `ratify_emergency` | (per stage) |
| `work_completed` | `verify_completion` | — | — | tenant `my_action = confirm_fix` if not yet answered |
| `closed` / `cancelled` | — | — | — | `null` |

## 2. Read RPCs

### `get_request_workflow(p_request_id bigint) → jsonb`

Any party that can select the request may call this. It also covers a worker with an open offer, through `private.has_open_offer_to_me()`. That branch is added in WS-2's migration to the request, photo and location read paths: a **limited preview** with no comments and no tenant contact (§8.1).

Common keys, all roles:

```json
{
  "request_id": 1, "workflow_version": 2, "work_stage": "reviewing", "row_version": 7,
  "viewer_role": "admin|worker|landlord|tenant",
  "my_action": "approve_price", "waiting_on": "office",
  "hold_kind": null, "is_emergency": false,
  "visit": { "visit_no": 1, "window_start": "…", "window_end": "…", "status": "planned" }
}
```

- `is_emergency` is a boolean only, so tenants see no amounts.
- `visit` is `null` when no visit is planned.
- **v1 requests** return `{ request_id, workflow_version: 1 }` only, and the client keeps the legacy UI.

Additional keys by role. Money is integer cents; rates are integer basis points.

- **admin**
  - `current_version_id`, `approved_version_id`, `info_requested_from`.
  - `emergency`: `{version_id, until, reason}` or null.
  - `versions[]`: every field of `MaintenancePriceVersions` plus `lines[]`, `margin_bps`, `effective_markup_bps`, `markup_flag`. Newest first.
  - `offers[]`: offer fields plus `events[]`.
  - `approvals[]`, `change_orders[]`.
  - `events[]`: the last 100 workflow events.
  - `markup_rule`: `{bps, min_bps, max_bps, source}` resolved for this request.
- **worker** (assigned, or holding an open offer)
  - `my_offer`: `{offer_id, status, worker_amount_cents, expires_at, scope_text, events: [{kind, worker_amount_cents, reason, actor_role, created_at}]}` or null.
  - `my_change_orders[]`: `{id, status, scope_change, worker_delta_cents, materials_delta_cents, reason}`.
  - `authorized`: boolean, true once work may proceed.
- **landlord** (owning)
  - `my_approval`: `{approval_id, status, kind, landlord_price_cents, previous_approved_cents, scope_text, expires_at}` or null.
    - `kind` is `initial | change_order | emergency_ratification`.
    - `previous_approved_cents` is filled for re-approvals, to show the diff.
  - `approved_price_cents`: or null.
- **tenant**: no extra keys.

### `list_my_offers() → jsonb[]`

Worker only. Open offers, plus those closed in the last 14 days:

```
{offer_id, request_id, request_number, title, category, area_label, worker_amount_cents, status, expires_at, priority}
```

`area_label` is the property name and city, with no tenant name.

### `list_my_pending_approvals() → jsonb[]`

Landlord only:

```
{approval_id, request_id, request_number, title, property_name, unit_name, landlord_price_cents, kind, expires_at, previous_approved_cents}
```

### `admin_workflow_queue(p_filter text DEFAULT 'needs_office') → jsonb[]`

Admin only. One row per v2 request:

```
{request_id, request_number, title, work_stage, my_action, waiting_on, priority, is_emergency, current_landlord_price_cents, markup_flag, updated_at}
```

Filters: `needs_office | waiting_worker | waiting_landlord | all_open`.

## 3. Mutation RPCs

All mutations take `p_expected_version int, p_idempotency_key uuid` last; they are omitted from the signatures below. "→" names the effect.

| RPC | Caller | From → to | Notes |
|---|---|---|---|
| `mr_triage(p_request_id, p_priority text, p_category text)` | admin | `submitted` → `reviewing` (or stays in `reviewing`) | `category` may change only before any offer exists. After that, a category change is a re-scope: withdraw, then re-offer. |
| `mr_request_info(p_request_id, p_from text, p_question text)` | admin | `submitted`/`reviewing` → `reviewing`, sets `info_requested_from` | `p_from` is `tenant` (question posted as a `tenant_visible` comment), `worker` (offered or assigned worker, via request-linked `OfficeMessages`) or `landlord` (via request-linked `OfficeMessages`). |
| `mr_provide_info(p_request_id, p_answer text)` | the party asked | clears `info_requested_from` | Answer is posted to the same channel. |
| `mr_create_offer(p_request_id, p_staff_id bigint, p_lines jsonb, p_markup_bps int, p_markup_flat_cents bigint, p_landlord_override_cents bigint, p_note text, p_scope_worker text, p_scope_landlord text, p_expires_at timestamptz)` → `{version_id, offer_id}` | admin | `submitted`/`reviewing` → `reviewing` | `p_staff_id` here is the *target worker*, not identity. At most one of `p_markup_bps` / `p_markup_flat_cents`; if both are NULL, the resolved rule applies. Creates a `proposed` version (kind `initial`, or `admin_counter` when re-offering) and an `open` offer. Supersedes any open offer or version. `p_expires_at` defaults from Settings (TTL by priority). `p_lines` is `[{kind, description, amount_cents, markup_applies?}]`. |
| `mr_worker_respond(p_offer_id, p_action text, p_counter_cents bigint, p_reason text)` | the offer's worker | offer `open` → `accepted` / `countered` / `declined` / `info_requested` | **accept:** the worker becomes the `offered_staff_id` holder. `assigned_staff_id` is **not** set until authorization. A `LandlordApprovals` row is created (`pending`, landlord price snapshot, TTL from Settings). **counter:** reason required; creates a `worker_counter` version (lines rescaled so labor equals the counter; markup resolved as in the offered version). **decline:** reason optional. **ask:** reason required, posted to the worker's request-linked office thread. |
| `mr_admin_respond(p_offer_id, p_action text, p_comp_cents bigint, p_markup_bps int, p_markup_flat_cents bigint, p_override_cents bigint, p_reason text)` → `{version_id?}` | admin | on `countered` / `info_requested` offers | **accept_counter:** the counter version becomes the offer's version; the offer is treated as accepted, so the landlord approval is created. **counter:** new `admin_counter` version and the offer re-opens. **reject_counter:** offer `declined`. |
| `mr_withdraw_offer(p_request_id, p_reason text)` | admin | offer → `withdrawn`, any open approval → `withdrawn` | stays in `reviewing` |
| `mr_reassign(p_request_id, p_reason text)` | admin | `authorized` / `scheduled` / `in_progress` / `on_hold` → `reviewing` | Clears the assignment, withdraws the offer, and cancels any planned visit. The approved version stays approved: re-offering at the same landlord price needs no new landlord approval (§5.2). |
| `mr_landlord_decide(p_approval_id, p_decision text, p_note text, p_target_cents bigint)` | owning landlord | approval `pending` → `approved` / `rejected` / `info_requested` / `reconsideration_requested` | **approve:** version → `approved`, `approved_price_version_id` set, `assigned_staff_id` := the accepted worker; stage → `authorized`, or back to the pre-change-order stage for a change-order approval. **reconsider:** `p_target_cents` and note required. **ask:** note required, posted to the landlord's request-linked office thread. |
| `mr_record_verbal_approval(p_approval_id, p_note text)` | admin | as landlord `approve` | Note required. The event records `verbal = true` and the admin who recorded it (decision #30). |
| `mr_declare_emergency(p_request_id, p_reason text, p_staff_id bigint, p_lines jsonb, p_until timestamptz)` | admin | any pre-work stage → `authorized`, with emergency window | Creates a `kind = emergency` version. The landlord price must be ≤ `maintenance_emergency_cap_cents`, else `OVER_EMERGENCY_CAP`. The worker is assigned directly. A landlord approval `kind = emergency_ratification` is created in `emergency_pending_ratification`. `p_until` defaults to now + window hours. |
| `mr_ratify_emergency(p_approval_id, p_decision text, p_note text)` | owning landlord | `emergency_pending_ratification` → `ratified` / `disputed` | Disputed: admin notified (Wave 3); no automatic money effect. |
| `mr_schedule_visit(p_request_id, p_window_start timestamptz, p_window_end timestamptz)` | admin | `authorized` / `scheduled` (reschedule) / `on_hold` → `scheduled` | Creates or updates the `MaintenanceVisits` row and mirrors the legacy `scheduled_for` / `scheduled_end_at`. Same window rules as today (end > start, ≤ 24h). The backstop applies. |
| `mr_start_work(p_request_id)` | assigned worker or admin | `scheduled` → `in_progress` | `started_at` = server time; backstop applies |
| `mr_hold(p_request_id, p_hold_kind text, p_note text, p_follow_up date)` | assigned worker or admin | `scheduled` / `in_progress` → `on_hold` | `p_hold_kind` is `parts | access | other`. `change_order` holds are set only by change-order RPCs. `hold_reason` is templated from the kind; the free-text note goes to the side table. |
| `mr_resume(p_request_id)` | assigned worker or admin | `on_hold` → `in_progress` (or `scheduled` if never started) | Refused (`INVALID_TRANSITION`) while a material change order is pending |
| `mr_propose_change_order(p_request_id, p_scope_change text, p_worker_delta_cents bigint, p_materials_delta_cents bigint, p_reason text)` → `{change_order_id}` | assigned worker or admin | `in_progress` / `on_hold` | CO `proposed`. A worker proposal puts the stage `on_hold(change_order)`. |
| `mr_decide_change_order(p_change_order_id, p_action text, p_lines jsonb, p_markup_bps int, p_markup_flat_cents bigint, p_override_cents bigint, p_reason text)` → `{version_id?, material: bool}` | admin | CO `proposed` → `admin_accepted` / `rejected` | **accept:** creates a `change_order` version from the lines. **Material** if the new landlord price exceeds the last approved one by more than max(min_cents, pct of last approved), or the category changes. Material: new landlord approval, stage stays `on_hold(change_order)`. Not material: version approved immediately, landlord notified (Wave 3), stage returns to `in_progress`. If the worker comp changed and the admin proposed the CO, the worker must accept through a new offer. |
| `mr_mark_work_complete(p_request_id, p_notes text, p_final_lines jsonb)` | assigned worker | `in_progress` → `work_completed` | Same stored-photo rule as today (a work photo since the visit start). `resolution_notes` = notes, money-free (UI warns). If the final lines differ from the approved version, a `final` version is created in `proposed` for admin review. |
| `mr_verify_and_close(p_request_id, p_note text)` | admin | `work_completed` → `closed` | Sets `admin_closed_at/by`. If a `final` version is pending, the admin must first accept it (it becomes approved; a material increase needs landlord ratification first, `NEEDS_APPROVAL`). Locks prices. Financials: `unbilled` (Wave 3). |
| `mr_reopen(p_request_id, p_reason text)` | admin; tenant via the existing `reopen_maintenance_request_not_fixed` v2 branch | `work_completed`; `closed` within 30 days (tenant) or any time (admin); never `cancelled` | → `scheduled` if a visit is supplied, else `authorized`. Creates a `warranty` version at $0 (decision #17) and starts a new visit number. `confirm_maintenance_request_fixed` also gets a v2 branch, allowed only from `work_completed`/`closed`. |
| `mr_cancel(p_request_id, p_cancel_code text, p_note text, p_fee_cents bigint)` | admin; tenant only in `submitted`/`reviewing` with `cancel_code = 'tenant_withdrew'` | any non-terminal → `cancelled` | Withdraws open offers and approvals and cancels planned visits. An optional `cancellation` version holds the fee. |

## 4. Messaging (WS-2 migration, WS-4b UI)

- **Request link on `OfficeMessages`.** ~~WS-2 adds `maintenance_request_id bigint NULL`~~ Already exists as `OfficeMessages.request_id` (FK to `MaintenanceRequests`, ON DELETE SET NULL, indexed); see Amendment 1, item 1.
  - RLS: unchanged. The thread is still the user's own office thread.
  - A non-null link requires the author to be an admin, or a user who can see that request (worker with an offer or assignment, owning landlord).
- **RPC posting.** `mr_request_info`, `mr_provide_info`, `mr_worker_respond(ask)` and `mr_landlord_decide(ask)` post there for workers and landlords.

## 5. Tenant and landlord safety checks WS-2 must test

- A tenant calling any read RPC or table gets no money and no `landlord` in `waiting_on`. Test via `sqlAs`, and through the REST layer.
- A worker sees only their own offer's amounts. After a reassignment, the old worker sees nothing about the new offer.
- A landlord sees only `landlord_price_cents` (plus `previous_approved_cents`), never cost, markup or profit, and only for approvals not in `not_requested`.
- Status history notes written by v2 RPCs contain no digits followed by `$` or `$` followed by digits. Add a test scanning all history notes after the full scenario runs.
