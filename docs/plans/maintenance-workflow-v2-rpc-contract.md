# Maintenance workflow v2: Wave 2 RPC contract

**Status:** frozen for Wave 2 (2026-12-01). This is the shared contract between WS-2 (the database RPCs) and WS-3/WS-4b (the client). A change needs an orchestrator amendment to this file. Parent plan: [`maintenance-workflow-v2.md`](maintenance-workflow-v2.md) (§3 rules, §5 states, §6 matrix, §10, §21 decisions).

Finance RPCs (`fin_*`), notification fan-out and the reminder sweep are **Wave 3** and are not part of this contract.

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

- **Request link on `OfficeMessages`.** WS-2 adds `maintenance_request_id bigint NULL` to `OfficeMessages` (FK to `MaintenanceRequests`, ON DELETE SET NULL), with an index. *Superseded by amendment 2, item 11: the link is staging #127's `request_id`.*
  - RLS: unchanged. The thread is still the user's own office thread.
  - A non-null link requires the author to be an admin, or a user who can see that request (worker with an offer or assignment, owning landlord).
- **RPC posting.** `mr_request_info`, `mr_provide_info`, `mr_worker_respond(ask)` and `mr_landlord_decide(ask)` post there for workers and landlords.

## 5. Tenant and landlord safety checks WS-2 must test

- A tenant calling any read RPC or table gets no money and no `landlord` in `waiting_on`. Test via `sqlAs`, and through the REST layer.
- A worker sees only their own offer's amounts. After a reassignment, the old worker sees nothing about the new offer.
- A landlord sees only `landlord_price_cents` (plus `previous_approved_cents`), never cost, markup or profit, and only for approvals not in `not_requested`.
- Status history notes written by v2 RPCs contain no digits followed by `$` or `$` followed by digits. Add a test scanning all history notes after the full scenario runs.

## 6. Amendment 1 (2026-12-01): clarifications raised by WS-3

These are binding for both WS-2 and WS-3.

1. **Action strings** (exact values):

   | RPC | Parameter | Values |
   |---|---|---|
   | `mr_worker_respond` | `p_action` | `accept \| counter \| decline \| ask` |
   | `mr_admin_respond` | `p_action` | `accept_counter \| counter \| reject_counter` |
   | `mr_landlord_decide` | `p_decision` | `approve \| reject \| ask \| reconsider` |
   | `mr_ratify_emergency` | `p_decision` | `ratify \| dispute` |
   | `mr_decide_change_order` | `p_action` | `accept \| reject` |

2. **Admin arrays.** Every element of `versions[]`, `offers[]`, `approvals[]` and `change_orders[]` carries its primary key as `id`. Nested `events[]` items carry `id` as well.
3. **`mr_reopen`** always moves to `authorized`. The admin then schedules the new visit with `mr_schedule_visit`. There is no visit argument.
4. **Worker `waiting_on`** is only ever `office` or `null`. Workers are never told they are waiting on the tenant or the landlord.
5. **`mr_decide_change_order` result.** `{change_order_id, version_id?, material?}`. `version_id` and `material` are present only on `accept`.
6. **Empty lists.** List RPCs return `[]`, never NULL. Every mutation envelope's `result` is an object; when there is nothing to return it is `{}`.
7. **`22023` HINT.** Carries the offending parameter name, including its `p_` prefix (e.g. `p_counter_cents`). The client strips the prefix.

## 7. Amendment 2 (2026-12-02): independent review, round 2

These are binding for both the database RPCs and the client. Migrations `20261203110600` (Cursor, round 3) and `20261203120000`–`20261203120200` (round 2 review).

1. **New RPC: `mr_admin_reprice(p_request_id, p_markup_bps, p_markup_flat_cents, p_override_cents, p_reason, p_expected_version, p_idempotency_key)`.** Admin only. It re-prices the landlord side without a worker step (plan §4 and §14, "absorb").
   - **When it is allowed.** The request is in `reviewing`, and the worker has accepted the current version. The owner's latest approval of that version must also be in one of these states:
     - `rejected`, `info_requested`, `reconsideration_requested` or `expired`;
     - `pending` but past `expires_at`;
     - `pending` but addressed to a landlord who no longer owns the property.
   - **What it writes.**
     - A `reconsideration` version with the same lines, so the same worker comp. Its markup is `p_markup_bps` or `p_markup_flat_cents`, not both. When both are NULL, it reuses the current version's markup mode. `p_override_cents` is an optional landlord-price override.
     - The worker's accepted offer row is superseded. A new `accepted` row is written for the same worker and amount, with no offer event. No new offer is made.
     - A new approval is requested from the current owner, and any open approval is superseded.
   - **Result:** `{version_id, approval_id}`.
   - **Errors:** `INVALID_TRANSITION`, `22023` (HINT = the `p_` parameter), plus the usual `42501`, `P0002`, `FEATURE_OFF`, `NOT_V2` and `SUPERSEDED`.
   - **Client.** The wrapper is `mrAdminReprice`. The UI is the "Absorb" action in `LandlordResponseReview`.
2. **Worker view key `my_comp_cents`.** `get_request_workflow` for a worker adds this key: the worker's own comp on the price the job runs on (the approved version, else the emergency version). It is set only when the job is assigned to the calling worker and not cancelled, and is `null` otherwise. "You'll earn" reads it, so it follows every approved change, including a worker-proposed change order that writes no offer row. It is the worker's own amount, so §5 still holds.
3. **Materiality is measured against the owner** (plan §5.2). Change orders, the final cost and `mr_verify_and_close` compare the new landlord price with the landlord-approved anchor, `MaintenanceRequestWorkflow.landlord_approved_version_id`. Only an owner approval moves it: a landlord approval, a verbal approval the office records, or a ratification. A warranty version approved on reopen also moves it (item 9). A non-material change order that the office approves alone does not move the anchor.
   - When the anchor is an emergency version, any change is material.
   - Crossing `maintenance_emergency_cap_cents` (from at or below it to above it) is material.
4. **`mr_verify_and_close`.** It returns `NEEDS_APPROVAL` while an emergency ratification is pending. A proposed final cost is approved only in two cases:
   - its latest approval is `approved` or `ratified`;
   - it has no approval and is not material.

   Otherwise it returns `NEEDS_APPROVAL`, for example when the final's approval expired, was withdrawn or was superseded.
5. **Offers and questions.**
   - An `open` offer past `expires_at` no longer grants the offer preview. A worker who only holds such an offer gets `P0002` from `get_request_workflow`.
   - When the office answers a worker's question (`mr_provide_info`), the same offer row returns to `open` with a fresh `expires_at` from the offer TTL.
   - When the office answers an owner's question, the approval returns to `pending` with a fresh TTL.
6. **Who acts next.**
   - In `reviewing`, a live open offer is the worker's `respond_offer`, even while a question to the tenant or owner is unanswered. The asked party still gets `answer_info`.
   - A pending approval addressed to a former owner, after a sale, is treated like an expired one: the admin gets `review_landlord_response`.
7. **A sale moves the property to a new owner.**
   - The former owner gets `P0002` from `mr_landlord_decide` and `mr_ratify_emergency`, because they can no longer see the request, and their `list_my_pending_approvals` no longer lists the approval.
   - The new owner, or the office recording a verbal approval, gets `SUPERSEDED` on the old approval.
   - The new owner does not inherit the old approval: their `my_approval` stays `null` until the office re-requests it with `mr_admin_reprice`.
   - A ratification still addressed to the former owner gives the admin `review_landlord_response`. Known limit: there is no RPC to re-address it. The office handles that case outside the workflow.
8. **Change orders that change the worker's pay.** `mr_decide_change_order(accept)` writes an open offer to the assigned worker whenever the new version's worker comp differs from the approved one, whoever proposed the change order. The version stays `proposed` and the job stays on hold. It is approved, or sent to the owner when material, only after `mr_worker_respond(accept)`. On `decline`, the change order is withdrawn and the version rejected.
9. **Warranty reopen (`mr_reopen` and the tenant's "not fixed").** It withdraws a pending emergency ratification and clears the workflow's `emergency_*` fields.
   - When no approved price remains, the `$0` warranty version is approved, and becomes the anchor, so the job can be scheduled.
   - Otherwise the warranty version stays `proposed` and the approved price is kept. This follows the plan decision that the warranty version does not replace the approved price.
   - An emergency version whose ratification is pending is not superseded when another version is written. `mr_ratify_emergency` approves it and sends any final cost written meanwhile to the owner.
10. **Workers who can be offered work.** `p_staff_id` on `mr_create_offer` and `mr_declare_emergency` must be an active `Staff` row with an approved maintenance login. A trade mismatch is allowed; the client lists matching trades first and hides staff with no login.
11. **One request link on `OfficeMessages`: `request_id`.** Staging #127 added `OfficeMessages.request_id` for "Regarding #MR-…". W2 adopts that column (migration `20261203190000`):
    - W2's links are copied over and `maintenance_request_id` is dropped.
    - The workflow RPCs write `request_id`.
    - `office_messages_insert` is #127's policy plus W2's `private.can_link_office_message` as one more allowed case. So a link may come from an admin, a party who can see the request (a tenant only for a request they reported), the assigned worker, a worker with a live or accepted offer, or the owning landlord.
