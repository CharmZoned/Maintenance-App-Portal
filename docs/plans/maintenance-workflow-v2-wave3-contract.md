# Maintenance workflow v2: Wave 3 contract (finance, notifications, settings)

**Status:** frozen for Wave 3 (2026-12-01). This is the shared contract between the finance (WS-5), notifications (WS-6) and settings workstreams. It inherits every convention in [`maintenance-workflow-v2-rpc-contract.md`](maintenance-workflow-v2-rpc-contract.md) §0, including Amendment 1:

- SECURITY DEFINER with `search_path ''`.
- The actor comes from `auth.uid()`.
- Calls start with an idempotency check, then a `row_version` check where a request is involved.
- Every call returns the same envelope and uses the same error table.
- Amounts are integer cents.
- No money ever appears in a non-admin-readable note.

Parent plan sections: [`maintenance-workflow-v2.md`](maintenance-workflow-v2.md) §5.3, §8.3, §8.4, §11, §12 and §21. Decisions #2 (LG is merchant of record), #18 (payout on admin close), #19 (per-job invoices), #20 (net 15) and #24 ("billed" means invoiced) apply throughout.

## 1. Finance (WS-5)

### 1.1 Tables

Add the tables in plan §8.3 under the house template: ENABLE + FORCE RLS, SELECT-only grants, no anon, not published to Realtime, and the TRUNCATE guard from Wave 1.

- `MaintenanceInvoices`: admin, plus the owning landlord via `landlord_id = current_landlord_id()` once `status <> 'draft'`.
- `LandlordTransactions`: admin, plus the owning landlord through the invoice. Append-only.
- `WorkerPayouts` + `WorkerPayoutItems`: admin, plus `staff_id = current_staff_id()`.
- `FinancialAdjustments`: admin only.
- `MaintenanceRequestFinancials`: admin only. It is the derived cache, guarded by a session flag in the same way as `RentCharges.amount_paid`.
- `StaffPayoutAccounts`, `ProcessorFees`: create them now, admin only and empty, ready for Stripe Connect. No code writes them yet.

Every money column must be added to `tests/catalogue/money-tables.json` with a reason.

### 1.2 Derived statuses (§5.3)

`private.fin_recompute(p_request_id)` is called by every finance RPC and by `mr_verify_and_close`. It sets three values:

- `landlord_billing_status`:
  - `not_billable` while the request isn't `closed` (or is `cancelled` with no fee);
  - `unbilled` when closed with no live invoice;
  - `invoiced` when Σ net payments = 0;
  - `partially_paid` when 0 < Σ < total;
  - `paid` when Σ = total;
  - `credit_balance` when Σ > total, which can only happen through a `credit` row;
  - `disputed` when there is an open dispute adjustment;
  - `written_off`;
  - `legacy_unknown` for v1 rows.
- `worker_payout_status`:
  - `not_due` until closed;
  - `due` on admin close (decision #18);
  - `scheduled` / `paid` from payout rows;
  - `adjusted` when an adjustment exists after payment;
  - `clawback_pending`.
- `settlement_status`: `settled` iff `paid` (or `written_off`) **and** worker `paid` **and** request `closed`; otherwise `open`.

### 1.3 RPCs

All admin only, except `fin_my_*`.

| RPC | Effect |
|---|---|
| `fin_issue_invoice(p_request_id, p_due_date date DEFAULT null)` → `{invoice_id, invoice_number, total_cents}` | Request must be `closed`, and its final approved version must have `cost_known`. Total = that version's `landlord_price_cents`. Invoice numbers are `LGM-<yyyy>-<seq>`. One live invoice per request. Due date defaults to net 15. |
| `fin_void_invoice(p_invoice_id, p_reason)` | Refused if net payments ≠ 0: refund first. |
| `fin_record_landlord_txn(p_invoice_id, p_type, p_amount_cents, p_method, p_received_at, p_reference, p_reverses_id DEFAULT null)` → `{transaction_id, landlord_billing_status, balance_cents}` | `p_type` is one of `payment` / `refund` / `credit` / `write_off` (chargebacks come later). Locks the invoice. Overpayment is refused unless `credit`. A refund must not exceed net paid. Duplicate guard: idempotency key, plus a soft `22023` HINT `POSSIBLE_DUPLICATE` when the same method, reference and amount were already recorded within 7 days, unless `p_force_duplicate = true`. |
| `fin_record_payout(p_staff_id, p_items jsonb [{request_id, amount_cents}], p_method, p_paid_at, p_reference)` → `{payout_id, total_cents}` | Each request must be `closed` and its worker status `due`. The default amount is the final approved `worker_comp_cents`; a different amount needs `p_note`. One non-void payout item per request. Writes one event per request. |
| `fin_void_payout(p_payout_id, p_reason)` | |
| `fin_record_adjustment(p_request_id, p_side text, p_amount_cents bigint, p_reason)` | Signed amount. `side` is `landlord` or `worker`. |
| `fin_report(p_kind text, p_from date, p_to date)` → jsonb[] | `p_kind` is one of: `ar_aging` (by landlord: 0/30/60/90+), `payouts_due`, `job_profitability` (original vs final comp and price, markup, profit, margin, flag; excludes `cost_known = false`), `cash_in` (by method and reference), `exceptions` (closed but uninvoiced; paid but payout pending > 7 days; negative margin; ledger drift). |
| `fin_my_invoices()` | Landlord: own invoices with `total_cents`, `paid_cents`, `balance_cents`, status, due date. |
| `fin_my_payouts()` | Worker: own payout items with `amount_cents`, status, paid date. |

`get_request_workflow` gains role-shaped finance keys:

- admin: `finance` = the full `MaintenanceRequestFinancials` row plus invoice, transactions and payout items.
- landlord: `my_invoice` = `{invoice_number, total_cents, paid_cents, balance_cents, status, due_date}`.
- worker: `my_payout` = `{amount_cents, status, paid_at}`.

The tenant gets nothing.

### 1.4 Billed spend (decision #24)

Landlord "billed" figures read **issued invoices** for v2 requests through a new `fin_my_billed(p_year int)`; v1 requests keep the legacy rule. Consumers:

- `src/client/lib/billed-spend.ts` and `data.ts` `listBilledRequests`
- `landlord-home-page.tsx`
- `landlord-queue.ts`
- `landlord-properties.ts`
- `admin-dashboard.ts` (`requestCost`)

### 1.5 UI

- **`/finance` route.** Admin rail, lazy-loaded. Tabs: A/R aging, Payouts due, Job profitability (with flag filter), Cash-in, Exceptions. All totals use `money.ts`.
- **Admin finance card** on the request page (in the admin v2 panel), with:
  - issue / void invoice
  - record payment / refund / credit
  - record payout
  - adjustment
- **Dialogs** are cloned from the rent `PaymentDialog` pattern: cents input and `useIdempotencyKey`, with the `POSSIBLE_DUPLICATE` warning plus a "record anyway" confirmation.
- **Landlord:** invoice status card on the request page, plus an Invoices list.
- **Worker:** read-only payout status on the request page and in My jobs.

## 2. Notifications (WS-6)

### 2.1 Tables

- **`NotificationRecipients`** (plan §8.4): `id`, `event_id` (FK to `MaintenanceWorkflowEvents`, nullable for non-workflow items), `user_id`, `audience` (`admin` / `worker` / `landlord` / `tenant`), `kind`, `title`, `body`, `href`, `created_at`, `read_at`.
  - UNIQUE(`event_id`, `user_id`).
  - Own-row RLS.
  - An UPDATE RPC can only set `read_at`.
  - **Published to Realtime** with RLS. This is the one new published table; the catalogue guard must still pass, so it has no money-named columns and the text is pre-rendered per audience.
- **`NotificationDeliveries`** (email outbox, dark): `recipient_id`, `channel` = `email`, `status` (`pending` / `sent` / `failed` / `skipped`), `attempts`, `next_attempt_at`, `idempotency_key` UNIQUE, `last_error`. Admin only. The design copies `inquiry_email_outbox`.
- **`NotificationPreferences`**: `user_id`, `kind`, `email` boolean. Own row only. Transactional kinds (offers, approvals, invoices) can't mute in-app delivery.

### 2.2 Fan-out

- `private.fanout_workflow_event(p_event_id)` runs in the same transaction as each workflow and finance RPC (added at the end of `private.v2_finish`).
- It resolves recipients server-side according to the plan §12 matrix:
  - never the actor;
  - the office is one voice, i.e. all approved admins, filtered by `Staff.gets_request_alerts` where it applies;
  - workers only for their own offers and jobs.
- It renders `title` and `body` **per audience** from a per-kind template function `private.notification_text(kind, audience, payload)`. Text may include money only where §6 allows it for that audience.
- It deduplicates on (`event_id`, `user_id`), and creates a `NotificationDeliveries` row when the user's preference allows email.

### 2.3 Sweeps

`private.run_workflow_sweeps(p_now timestamptz)` is idempotent, with dedupe key `remind:{entity}:{id}:{threshold}`. It covers:

- offers and approvals at 50% of their window and at T-2h (reminders);
- expiry: offer → `expired`, approval → `expired`, plus an admin notification;
- emergencies past `emergency_until`, which escalate to admins;
- unpaid invoices past their due date, sent as a daily admin digest plus a landlord reminder.

Scheduling: a guarded migration, `…_w3_pg_cron_sweeps.sql`, calls `cron.schedule('*/15 * * * *', …)` only when the `pg_cron` extension is available. The emulator skips it, and tests call the function directly.

### 2.4 Email dispatcher (dark launch)

- Edge function `supabase/functions/notification-dispatch`. It claims rows with `FOR UPDATE SKIP LOCKED` and sends through Resend when `RESEND_API_KEY` is set. Otherwise it marks rows `skipped`.
- It is **not deployed** (config.toml forbids `[functions.*]`). The paid-service decision (#26) is still open, so the code ships inert.

### 2.5 Client

- The bell (`notifications-host.tsx`, `lib/notifications.ts`) reads `NotificationRecipients` for workflow items. Message rows stay inbox-backed.
- It subscribes through Realtime `postgres_changes` on its own rows. Focus polling stays as the fallback.
- Mark-read goes through the RPC. Legacy derived items remain for v1 requests.
- **Message composer**: request-linked `OfficeMessages` threads ("Office ↔ worker", "Office ↔ landlord") appear on the request page for admin, the worker and the landlord, each with an audience chip. The shared thread is labelled "Visible to tenant, owner and technician". A soft warning appears when `$` or digits are typed into a shared-thread composer.

## 3. Markup settings (deferred from Wave 2)

- **`admin_list_markup_rules()`, `admin_upsert_markup_rule(p_scope, p_category, p_landlord_id, p_property_id, p_markup_bps, p_min_bps, p_max_bps)`, `admin_deactivate_markup_rule(p_id)`.** Admin only. Each change is an event, so the change history is preserved.
- **Settings UI:** a "Maintenance pricing" section that lists rules by scope and lets an admin edit the default (15%, band 10–20%) and add category, landlord or property overrides.

## 4. Tests each workstream must add

- **Finance:**
  - the ledger math (partial, refund, credit, write-off, void);
  - a duplicate guard and a replay;
  - `fin_recompute` transitions;
  - landlord and worker visibility of invoices and payouts, including `landlord2` and other workers;
  - report correctness against seeded data;
  - real-Postgres concurrency: two payments on one invoice, and a double payout.
- **Notifications:**
  - the recipient matrix for every event kind;
  - **per-audience text has no forbidden money**: a tenant body never matches `\$`, a worker never sees a landlord amount, a landlord never sees a worker amount;
  - dedupe;
  - sweep idempotency and expiry transitions;
  - the Realtime publication guard;
  - that RLS stops a user from reading another user's rows.
- **Settings:** admin-only RPCs, and that rule changes affect *new* versions only.

## Amendment 1: independent-review fixes (draft PR #135)

The Wave 3 migrations were edited in place (they had never been applied anywhere):

- **Overdue reminders** (§2.3) quote the outstanding balance (total − net payments − credits − write-offs, `private.fin_invoice_sums`), never the invoice total: "… is past due: $X outstanding". The daily digest sums the balances.
- **Lock order** (§1.3): every finance writer locks the `MaintenanceRequests` row `FOR UPDATE` first, then the invoice or payout it changes. `private.fin_recompute` takes the request lock again before deriving. The derived cache therefore equals `fin_derive` under any interleaving.
- **Reversals** (§1.3 `fin_record_landlord_txn`): `p_reverses_id` also reverses a `credit` or `write_off`. The reversal is the same type, on the same invoice, stored negative, and the reversals of one original never exceed it in total (`EXCEEDS_REVERSIBLE`). An invoice whose payments, credits and write-offs all net to zero can then be voided.
- **Payouts per (request, worker)** (§1.2, §1.3): `worker_payout_status` belongs to the currently assigned worker. Each (request, worker) pair has at most one live `payout` item. A worker is never paid twice for a job, and a new worker after a reopen and reassignment can be paid.
- **Settling adjustments** (§1.2): once the worker has been paid, outstanding = the worker-side adjustments recorded after that payment − the worker's paid `adjustment` / `clawback` items. 0 is `paid`, > 0 is `adjusted`, < 0 is `clawback_pending`. `fin_record_payout` settles `adjusted` with an `adjustment` item and `clawback_pending` with a `clawback` item, which is entered positive and stored negative. The default amount is the outstanding amount. A payout total may be negative.
- **Audit columns**: `authenticated` has `SELECT` only on the business columns of `MaintenanceInvoices`, `LandlordTransactions` and `WorkerPayouts`. `issued_by`, `voided_by`, `recorded_by`, `created_by` and `idempotency_key` are admin-only, read through the definer RPCs.
- **`ar_aging`** covers invoices issued between `p_from` and `p_to` that were still live at `p_to`.
- **Idempotency**: the hashed payload holds the date parameters as passed. A NULL date stays NULL, and "now" is filled in only when the row is stored.
- **Notifications**:
  - `private.notification_failures` records fan-out failures, readable by approved admins via `admin_list_notification_failures(p_limit)`.
  - `Settings.notifications_email_enabled` defaults to `'false'`. While it is off, no `NotificationDeliveries` rows are written.
  - The dispatcher's claim skips rows when email is off, when the recipient is gone, or when the recipient is no longer approved for the row's audience.
- **Client**: with `FEATURES.maintenanceV2` off, the client makes no `fin_*` call. The Finance rail entry, the `/finance` route (not found) and the Settings "Maintenance pricing" tab are hidden, and the Billed figures use the legacy computation.

## Amendment 2: worker payouts across workers (PR #135 review, round 2)

Supersedes the "Payouts per (request, worker)" and "Settling adjustments" bullets of Amendment 1 where they differ. The migrations were again edited in place.

- **Per-worker status** (§1.2): `private.fin_worker_statuses(request)` gives every worker of the job their own status: the assigned worker, and every worker with a live `payout` item (a worker paid before a reopen and reassignment). `paid` / `adjusted` / `clawback_pending` come from that worker's outstanding balance; `scheduled` from a pending payout; only the assigned worker is `due` (closed) or `not_due`.
- **Request status** aggregates them, first match wins: `due`, `adjusted`, `clawback_pending`, `scheduled`, `not_due`, `paid`. `settlement_status` is `settled` only when every worker of the job is paid with nothing outstanding (and the landlord side is paid or written off, and the job is closed).
- **Attribution**: `FinancialAdjustments` carries no staff id. A worker-side adjustment belongs to the worker whose live paid `payout` item is the most recent one recorded before it. Each adjustment counts for exactly one worker. An adjustment recorded before any live paid payout belongs to nobody, and the payout amount settles it.
- **`fin_record_payout`**: the assigned worker as before. A former worker is accepted only while their own status is `adjusted` (an `adjustment` item) or `clawback_pending` (a `clawback` item). Otherwise the call is refused with 22023 `p_items`. Nobody ever gets a second live `payout` item. A NULL amount means that worker's default: the agreed pay for `due`, and |outstanding| for a settlement.
- **`fin_report('payouts_due')`**: one row per closed job and worker whose own status is `due`, `adjusted` or `clawback_pending`. New key `worker_payout_status` (that worker's). `amount_cents` is the agreed pay for `due`, and the signed outstanding otherwise (< 0: owed back).
- **Admin `finance` view**: new key `worker_balances` = [{staff_id, staff_name, status, outstanding_cents, is_assigned}], one entry per row of `fin_worker_statuses`. The request page offers one payout / top-up / clawback action per payable worker and defaults the amount to |outstanding| for a settlement.
- **Stale-view guard** (`fin_record_payout`): each `p_items` entry may carry `expected_kind` (`payout` / `adjustment` / `clawback`) and `expected_default_cents` (the default the screen showed: the agreed pay, or |outstanding|). Both are optional, so older callers still work, and both are left out of the hashed payload when absent. The screens always send them. When either no longer matches, the call is refused with P0001 `BALANCE_CHANGED` and the office reloads. A balance changed by another admin therefore never flips a clawback into a top-up and never settles a different figure.
- **Void order** (`fin_void_payout`): a payout holding a worker's `payout` item is refused with P0001 `HAS_SETTLEMENTS` while that worker still has a live `adjustment` / `clawback` item on the job. Those are voided first, so no settlement item is ever left without its worker. Once a former worker's `payout` item is voided, they leave `fin_worker_statuses` and can't be paid for that job again. The void dialog says so.
