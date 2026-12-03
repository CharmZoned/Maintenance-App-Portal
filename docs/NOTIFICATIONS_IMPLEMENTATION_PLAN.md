# Notifications — multi-agent implementation plan

Prepared December 2, 2026 for [CharmZoned/Maintenance-App-Portal](https://github.com/CharmZoned/Maintenance-App-Portal).

> **Status note (2026-12-03): implemented.** This plan shipped to `staging` in PR #144 (in-app, Resend email, Web Push). For setup and runbook, see [`docs/ops/notification-delivery.md`](ops/notification-delivery.md). Maintenance workflow v2 adds its own event types on top of this pipeline ([RPC contract Amendment 1](plans/maintenance-workflow-v2-rpc-contract.md#amendment-1-2026-12-03)). The "Status" line below is historical.

Status: planning complete; implementation has not started. Updated December 2, 2026 following the user's explicit request for phone lock-screen notifications. First-release scope now includes in-app notifications, transactional email, and standards-based Web Push for the mobile website. SMS, campaigns, native iOS/Android apps, and a new messaging system remain outside this release.

## 1. Verified environment and existing functionality

GitHub access is connected. The default branch is `staging`; releases follow feature branch → `staging` → release PR → `main`. Plan against current `staging`, not the older local checkout.

The local checkout is on `cursor/wave3-ws-o-d2ad` at `274b0fe`, with pre-existing untracked Supabase files. No branch switch, pull, or changes to those files were made. Start implementation from a current `staging` checkout and preserve that existing work.

Read-only Supabase checks confirmed:

- Production project: `bgjkjtfgrfiszbzatriq` (Landlord Gopher).
- Staging: `gzwcegtwzzhtstgzphaw`, healthy, persistent, linked to git `staging`.
- Staging has 90 recorded migrations, latest `20261202120100`. Full migration parity was not checked.
- `NotificationReads`, `OfficeMessages`, `OfficeThreadReads`, `MaintenanceThreadReads`, and maintenance tables exist with RLS enabled.
- No Edge Functions are deployed on staging. `pg_net` is installed; `pg_cron` and `pgmq` were absent.
- Repository configuration names [this staging site](https://maintenance-app-portal-env-staging-chrmstone.vercel.app). Browser access and end-to-end runtime behavior were not tested in this planning pass.

Current code already provides:

| Area | Existing implementation | Remaining work |
|---|---|---|
| Notification bell | `src/client/lib/notifications.ts`, `components/messages/notifications-host.tsx`, `notifications-panel.tsx` | Extend missing events; improve refresh/error handling |
| Read state | `NotificationReads`; message rows delegate to office/request thread read markers | Preserve shared state and concurrency semantics |
| Messaging | Office and maintenance conversations and unread tracking; database Realtime publication exists, but the client does not subscribe | Add email/push alerts and a client refresh coordinator without rebuilding chat |
| Preferences | `components/account/account-page.tsx`, localStorage-only toggles | Persist server-side; enforce during dispatch |
| Tests | `tests/unit/notifications.test.ts` covers existing bell logic | Replace stale R6 TODOs with integrated acceptance |

The historical Phase 6 document and R6 test descriptions are stale: in-app notifications and messaging are already implemented. Update those descriptions as part of the work.

`supabase_realtime` publishes `MaintenanceRequests`, `MaintenanceRequestComments`, and `OfficeMessages`; this is database readiness, not an active client subscription. `notifications-host.tsx` currently loads on mount, refreshes on the in-tab `lg:inbox-changed` event, and reloads on window focus or panel opening when the last successful fetch is at least 30 seconds old. It has no continuous polling or `.channel()` / `postgres_changes` subscription. Updates from another user therefore need the new refresh coordinator specified below.

## 2. Scope and recipient policy

Deliver maintenance email and phone push alerts, real preferences, and mobile setup while preserving the current bell. Then extend both delivery channels to messages using the existing conversation read model, within the same release scope. Keep the existing in-app urgent-owner alerts and role-specific status copy. Web Push is a release requirement, not a deferred enhancement.

The bell is inside the website. Web Push supplies system notifications when the website is in the background or closed, subject to browser support, permission, connectivity, and phone notification settings. No App Store or Play Store download is required.

| Phone | Setup and expected behavior |
|---|---|
| iPhone/iPad, iOS/iPadOS 16.4 or later | Add the website to the Home Screen, open that installed web app, then tap Enable phone notifications and grant permission. A normal browser tab alone does not satisfy this iOS setup. |
| Android, supported browser such as Chrome | Enable notifications and grant browser/OS permission. Offer Home Screen installation for easier access; installation is not universally required for Android web push. |
| Unsupported browser, denied permission, or restricted browsing mode | Explain the limitation and retain in-app notifications and independently enabled email. Do not repeatedly prompt or claim push is active. |

Feature-detect service workers, PushManager, Notifications, and installed display mode. Provide platform-appropriate installation guidance rather than assuming every phone has the same browser menu. Users control lock-screen visibility, Focus/Do Not Disturb, and sound; the application cannot force these settings or guarantee immediate presentation. [Apple/WebKit support and setup](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/) · [Web Push overview](https://web.dev/articles/push-notifications-overview).

Proposed recipient contract, to freeze before parallel implementation:

| Event | Eligible recipients | Rules |
|---|---|---|
| New maintenance request (`request.created`) | Only approved office admins opted into intake | Intake email/push never include owners; owner delivery for High/Urgent creation belongs exclusively to the urgent/high row below. Do not broadcast to all Staff rows. |
| Assignment | Newly assigned approved, active worker | Recheck assignment before sending; exclude the actor |
| Scheduled/rescheduled visit | Reporting tenant, assigned worker, authorized submitting/owning landlord | A confirmed assigned visit, not a pool offer; start or arrival-window end changes count; property ownership covers common-area requests |
| Work started/completed | Reporting tenant, assigned worker, authorized owner, office as applicable | Classify only after excluding release/reopen actions; exclude the actor and redundant office-to-office alerts |
| Request reopened | Office admins, current assigned worker, authorized owner, and reporting tenant unless they are the actor | Closed→Open and Closed→Scheduled are reopen events even with unchanged dates; never describe them as a new booking |
| Worker releases job | Only office admins opted into request updates | Includes Open→Open release; suppress the accompanying internal-comment notice; the released worker must not retain request details |
| Urgent/high request | Authorized property owner, as current bell does | The owner's only notification route for that High/Urgent INSERT: one existing `urgent:<requestId>` bell item, at most one email delivery, and one push delivery with at most one target per opted-in device. Respect independent channel preferences; never also send the owner `request.created`. |
| Office message | Thread user for an office reply; opted-in office admins for an incoming message | Exclude author; suppress delayed mail if conversation already read |
| Request message | Authorized participants of that exact conversation/visibility | Never send internal-only content to tenant/landlord; exclude author |

Pool-wide job alerts are a follow-up: service matching and withdrawn offers require additional recipient tests. No general fanout to all contractors. Do not expand email or push delivery to every occupant solely because a unit-level RLS policy permits viewing; the initial tenant recipient is the reporting tenant.

All recipients must remain approved and authorized both when selected and immediately before delivery. Explicitly cover role changes, reassignment, property transfers, account suspension/deletion, request deletion, and common-area requests with `unit_id = NULL`.

### Maintenance action → notification contract

Status history is an audit trail, not a one-row/one-alert feed. Classify the committed business action before selecting recipients or rendering bell/email/push copy. The database and frontend lanes must use the same classification, rather than copying the bell's current `to_status` filter into the dispatcher.

| Writer / committed change | Notification classification | Suppression and presentation |
|---|---|---|
| Request INSERT; `private.log_maintenance_status_change` also writes `from_status = NULL`, note `Created` | One creation action identity. `request.created` intake delivery goes only to opted-in office admins. For High/Urgent, the urgent/high row is the exclusive owner delivery for that same INSERT, not a second action beside `request.created`. | The `Created` history row is not a second status event. Preserve `urgent:<requestId>` as the owner's only bell item, with email/push attached to that urgent route only; no owner intake delivery or duplicate activity item. |
| `offer_maintenance_request`: writes `scheduled_for` / `scheduled_end_at` on an unassigned Open request and inserts Open→Open `Offered to workers` | No outbound notification in this release; pool fanout remains deferred | Neither the proposed date nor the history row means a booked/rescheduled visit. |
| `withdraw_maintenance_offer`: inserts Open→Open `Offer withdrawn` | No outbound notification in this release | Do not treat this audit row as a status change, release, or cancellation notice. |
| `accept_maintenance_request`: assigns the accepting worker and changes Open→Scheduled, usually without changing the offered date | One `visit.scheduled` action carrying assignment information | Represent the assignment plus one booked-visit item, not separate competing booking/date alerts. Apply actor exclusion, so the self-accepting worker is not emailed/pushed about their own action. |
| Admin direct assignment / initial booking | `request.assigned` if assignment alone; one `visit.scheduled` action with assignment information when booked together | If both happen in one action, each eligible recipient gets at most one combined item per channel; do not notify the former assignee. |
| Admin changes an existing confirmed visit's start or end | One `visit.rescheduled` action if either `scheduled_for` or `scheduled_end_at` is distinct after `private.keep_visit_window` runs | End-only changes, including removal of a window end, count. Changing both bounds produces one item. An Open/unassigned pool proposal still produces none. |
| `release_maintenance_request`: clears assignment, writes an internal comment, and changes Scheduled/In Progress/On Hold→Open, or explicitly logs Open→Open `Released by worker` | One `request.released` action to opted-in office admins only | The Open→Open case is meaningful, not a no-op. Do not emit generic status, assignment-removal, reschedule, or message notifications from this action; exclude tenant, owner, and released worker. |
| `reopen_maintenance_request_not_fixed`: writes a tenant-visible comment and changes Closed→Scheduled or Closed→Open | One `request.reopened` action using the reopen recipients above | Recognize `from_status = Closed` and a non-Closed destination independently of a date change. Suppress a second comment notice and the generic Scheduled/booking item. Both reopen destinations must appear correctly in the bell. |
| Other meaningful transition to In Progress or Closed | `work.started` or `work.completed` after the action-specific rules above | Preserve current role-specific relevance, actor exclusion, and stable history read keys. A later legitimate completion after reopen is a distinct event. |
| Unchanged relevant fields or an unclassified audit/status row | No delivery unless explicitly added to this contract | Do not use a generic “every history insert” fanout. Equality of old/new status alone does not prove a no-op, as release demonstrates. |

Implement explicit action identity and kind in the authorized write paths through an additive migration. For release/reopen, establish that context **before** the companion comment INSERT; today `lg.mr_flow` is set only after that INSERT, so a comment trigger cannot use it to suppress the notice at insertion time. Correlate the action's request, history, and companion comment rows transactionally; do not infer actions by parsing free-text comments, or group unrelated actions solely by transaction/time. Existing note/flow values help explain the current writers but are not an authorization mechanism.

Use a unique event identity per business action, with assignment/visit facts combined where the table calls for one action. A real user-authored message remains independently notifiable even when it is near a status change. Apply suppression before fanout so filtered companion comments cannot leak as delayed email/push later. Bell history classification must likewise override Closed→Scheduled as reopened and avoid presenting it as both a reopen activity and a booking.

For creation, persist one source action/event identity for the INSERT and select disjoint recipient routes: intake for admins, urgent/high for the authorized owner. The urgent owner route is a recipient-specific presentation/preference rule for that event, not another event producer. Enforce the existing `(event_id, recipient_user_id, channel)` uniqueness across both routes and keep retry identity stable. If the owner opts out of urgent email or push, suppress that channel; never fall back to intake delivery. Low/Normal creation has no owner alert under this contract. Independent devices may each receive the single push event through their unique subscription target; that is not duplicate delivery to one device.

## 3. Architecture and shared contracts

### Preserve the existing in-app model

Keep `status:<historyId>`, `urgent:<requestId>`, and `msg:<conversationKey>` keys and existing read markers. Do not create a second unread state for messages or replace the bell with a parallel inbox.

For missing intake/assignment/reschedule/release/reopen entries, add a minimal recipient-scoped activity source, provisionally `public.NotificationActivity`, keyed by event UUID and recipient UUID. Use `event:<uuid>` read keys in `NotificationReads`. Do not also insert status/message/urgent items already represented by existing sources. Apply the action classification above to existing history items: retain `status:<historyId>` when reusing a history-backed item, or explicitly suppress its old representation when activity supplies the item. Reopen-to-Scheduled must not retain misleading booking copy. Companion comments stay in their conversations and retain shared read semantics, but must not create a second bell alert for the same release/reopen action. A scheduled acceptance/assignment likewise produces one coherent item per recipient, not independent status/date/assignment copies.

Expose only typed target identifiers, event type/time, and permitted display metadata. SELECT requires recipient ownership, approved account, and current source authorization. Clients cannot insert activity or change its recipient. Resolve sensitive request details under current access rules; an old activity row must not preserve access to a request after access is revoked.

### Preferences

Create `public.NotificationPreferences`, keyed by `(user_id, event_type, channel)`, with validated event/channel values, `enabled`, and timestamps. Own-row RLS and narrow mutation grants/RPCs enforce access; event categories in Account map to explicit event types.

Use Auth user UUIDs, not Staff IDs: office admins have no `staff_id`. Retire `Staff.gets_request_alerts` as a delivery decision once migrated. Preserve explicit opt-outs; audit legacy defaults before importing any opt-in. Do not interpret device-local toggles that default to true as proof of enabled delivery.

Recommended defaults: retain current in-app behavior; email defaults off until deliberately enabled during rollout or by the user. Push requires explicit per-device setup and permission plus the account's event/channel preference. Changes apply at send time. Enabling a channel affects future events only; it must not release historical suppressed messages. Users may select email, push, or both. Do not silently enable email as a fallback when push is denied, or infer a need for fallback from missing delivery receipts.

### Durable email and push delivery

1. Add a private immutable notification event table containing event/action UUID, classified type/version, source request/history/message IDs, actor, timestamp, and minimal metadata.
2. Capture events transactionally in PostgreSQL according to the maintenance action contract above, covering authorized RPC and direct-write paths. Exclude `Created` and offer/withdraw history rows from status delivery; correlate assignment, both visit-window bounds, and companion comments before selecting recipients. Preserve Open→Open release and both Closed→Open/Closed→Scheduled reopen cases. Ignore only genuine no-op writes. Rolled-back transactions must leave no event.
3. Resolve eligible recipient user IDs and create private delivery rows with unique `(event_id, recipient_user_id, channel)`. Push adds child delivery targets unique by `(delivery_id, subscription_id)` so each opted-in device has independent attempts and status. Snapshot targets at event fanout; newly registered devices do not receive historical alerts. Record suppression reasons without exposing private payloads.
4. Claim bounded batches atomically with leases and `FOR UPDATE SKIP LOCKED`; store attempt count, next attempt, lease expiry, provider ID, and sanitized errors. Claim/acknowledgment operations are server-only.
5. A dedicated `dispatch-notifications` Edge Function rechecks preferences, current permissions, account status, and message read state, then calls an injected email or Web Push transport. Recheck push subscription ownership and revocation for each target.
6. Schedule it using Cron plus `pg_net`; store server credentials in Vault. Authenticate the worker itself with a server-only credential; possession of the public app key is insufficient.
7. Support retryable failure, permanent failure, suppression, provider acceptance, confirmed delivery, and dead-letter/unknown outcomes distinctly. Process provider webhooks idempotently with signature verification if delivery/bounce state is exposed.

Use ordinary Postgres tables for this first implementation rather than requiring `pgmq`. The current emulator can exercise tables, triggers, RLS, and RPCs; hosted cron/runtime integration still needs staging tests.

Recipient authorization in a service worker must accept an explicit recipient identity and reproduce the applicable policies. Calling an `auth.uid()` helper under service role does not test that recipient's permissions. Keep privileged helper functions private, restrict execution, and test parity with user-facing RLS.

Request updates currently span separate request/notes/price writes. Events must not assume these are atomic together. Keep notes, prices, contact details, attachments, and signed storage links out of notification payloads. Start with generic event copy and authenticated links.

### Delivery reliability and provider

Use a provider adapter; Resend is the initial candidate from the existing roadmap. Freeze a stable provider idempotency key per delivery and immutable attempted payload. Distinct transitions get distinct event identities, including a request reopened and completed again.

Retry transient failures with bounded exponential backoff and jitter; respect rate limiting. Recover expired worker leases. A crash after provider acceptance but before database acknowledgment must reuse the same key, not create a new delivery.

Resend retains idempotency keys for 24 hours. Limit automatic ambiguous retries to that window with a safety margin; after it expires, quarantine and reconcile instead of blindly resending. Promise deduplicated event/delivery records and controlled retries, not unconditional exactly-once delivery to an inbox. [Provider documentation](https://resend.com/docs/dashboard/emails/idempotency-keys).

Apply the action-level suppression rules to both release and reopen, each of which writes a comment plus a request/status update. Do not coalesce unrelated user messages by proximity. Delay independent message emails briefly and recheck read watermarks to avoid emailing conversations already read; the contract step should set the exact delay and grouping policy.

### Mobile web push implementation

**Installable website and service worker.** Inspect current staging for any manifest/service worker before adding one. The frontend lane owns a web app manifest with stable app ID, start URL, standalone display, scope, and suitable icons; a root-scoped service worker; and registration/update handling. Proposed files are `public/manifest.webmanifest`, `public/sw.js`, `src/client/lib/push-subscriptions.ts`, and a focused phone-notification setup component. Coordinate `index.html`, Vite output, and hosting headers with the lead. Serve over HTTPS with correct MIME types and avoid stale service-worker caching. This does not require offline caching of authenticated pages or private API responses.

**Setup flow.** After sign-in, offer a dismissible Enable phone notifications action. On iOS guide Home Screen installation first, then resume setup in the installed app. Request permission only from an explicit user tap. Show distinct states for installation required, unsupported, permission not requested, denied, subscription saving, enabled, and repair needed. Permission granted alone is insufficient: success requires an active browser subscription saved for the current account. Include an optional, rate-limited Send test notification action for that user's current device.

**Subscription lifecycle.** Add a private push subscription store with UUID, user UUID, endpoint, encryption keys, VAPID key version, device label, timestamps, and revoked/expired status. Expose authenticated register/revoke/list-device RPCs with a safe metadata-only listing; derive owner from auth rather than accepting arbitrary user IDs. Never expose other users' endpoints or keys. Prevent silent endpoint ownership reassignment. Validate endpoint format and supported push-service destinations; reject private/local targets and redirects so the sender cannot become an arbitrary outbound-request proxy.

Support multiple opted-in devices and remove-device controls. Disable this device by revoking its server subscription and unsubscribing locally. On logout/account switch, revoke the old account binding and clear local account state; use a fresh subscription for a different account rather than silently reassigning the endpoint. Handle offline revocation failures explicitly and retry cleanup on reconnect. Use only generic lock-screen copy because notifications already accepted by the push service cannot reliably be recalled. Reconcile permission/subscription state on startup and focus, and handle expiration/rotation without relying solely on `pushsubscriptionchange` support.

**Transport.** Use the standard Web Push protocol with encrypted payloads and VAPID authentication. Keep the private VAPID key server-side and use separate keys/subscriptions per environment; the public application-server key may be sent to the browser. Select and pin a library verified to run in Supabase's Edge runtime; validate it against both Apple and Android push services before expanding rollout. Resend email is a separate transport and does not provide this push channel.

**Display and tap behavior.** The service worker handles push with `event.waitUntil()` and shows a visible notification through `registration.showNotification()`. Default lock-screen text is generic, such as “You have a maintenance update,” without tenant names, addresses, message excerpts, or prices. Include an opaque event identity and an allowlisted relative destination; never embed credentials. A notification tap focuses an existing app window or opens the authorized destination, retains the intended route through sign-in, and rechecks access. Receiving/dismissing a push does not mark the in-app event read; only successful authorized opening does.

**Push-specific reliability.** Use stable event IDs and notification tags to reduce duplicate presentation, but do not assume email-provider idempotency exists for push. Test duplicate attempts and concurrent devices. Retire endpoints on 404/410; retry transient errors with bounded backoff and Retry-After handling. Define event-specific TTLs so offline phones do not receive stale scheduling alerts much later. Treat push-service acceptance as accepted, never as confirmed lock-screen display or user read. Do not send silent pushes as a background polling mechanism. Any badge support is optional polish and must not block the lock-screen capability.

## 4. Multi-agent execution plan

Use one integration lead and three concurrent specialist slots. Rotate the delivery and independent QA lanes rather than scheduling five agents simultaneously. Each lane owns its files; shared contract changes go through the lead.

| Lane | Ownership and concrete deliverables | Depends on |
|---|---|---|
| Lead / integration | Event and recipient contract; shared DTOs; scope docs; shared `app.tsx`, routing, CI/config edits; integration review | Current staging baseline |
| A — Database and authorization | Additive migrations, event capture, recipient rules, preferences/activity RLS, private subscription storage and device RPCs, per-device push deliveries, private delivery claim RPCs, `types.supabase.ts`; necessary emulator support | Frozen contract |
| B — Frontend and mobile web | Existing bell and preferences; phone setup/install guidance; manifest/icons/service worker; push subscription lifecycle and tap routing | Frozen contract; can start with fixtures |
| C — Email and push delivery | New `supabase/functions/dispatch-notifications/`, email and Web Push adapters, VAPID configuration, templates, retries/leases, endpoint cleanup, ops runbook | Frozen delivery RPC contract; can start with fake transports |
| D — Independent QA | R6 integration tests, notification unit/browser tests, subscription security and failure injection, physical iPhone/Android background and lock-screen evidence | Starts after A frees a slot; reviews A/B/C independently |

Execution waves:

1. **Contract and baseline.** Read current branch instructions; inventory recent notification changes and staging migrations. Define event names, JSON/DTO shapes, category mapping, defaults, read keys, timing, recipients, and suppression rules. Update Phase 6's scope to reflect existing features. Establish current typecheck/build/test results.
2. **Parallel implementation.** A builds schema and events; B builds preference/UI changes against fixture contracts; C builds the dispatcher against fake transport. Lead reviews shared contracts and prevents conflicting migrations. Each lane uses a `codex/notifications-*` branch based on current `staging`.
3. **Integration and independent QA.** Once A's contract is available, D replaces the R6 placeholders and exercises the combined system. B and C integrate with actual RPCs. Lead merges work through reviewed PRs into `staging`; migrations are ordered and serialized.
4. **Staging validation.** Apply additive migrations through the established release path; deploy only notification functions with sending disabled/captured. Validate real concurrency, scheduling, authentication, deep links, and an executed browser smoke run. Test allowlisted internal email and push canaries. Require physical iPhone and Android tests with the website closed and phone locked; record browser/OS versions and settings.
5. **Release.** Finish regression checks and operational evidence, then prepare the `staging` → `main` release PR. Enable email and push progressively by event/recipient cohort. Push has an independent kill switch and is a required first-release acceptance gate. Preserve the existing human release/merge gate.

Do not have multiple agents edit `data.ts`, `app.tsx`, `supabase/config.toml`, or CI workflows concurrently. Prefer focused new modules. Generate migration names with the repository's pinned Supabase CLI; never edit already applied migrations.

## 5. Frontend acceptance

- Account preferences persist across reloads/devices, visibly report save failures, and actually govern dispatch. Device push controls reflect real permission, subscription, and account binding; never show enabled because a local toggle defaults to true.
- Preserve desktop panel/mobile sheet, focus trap, Escape, focus restoration, and accessible unread labels.
- Add initial loading and visible stale/error states; never show “caught up” before the first load completes.
- Add one new refresh coordinator: focus refresh plus bounded polling or a new authorized Realtime subscription, with cleanup on account/role changes. Database publication alone does not refresh the client. Verify changes made by a second user arrive while the first user's tab remains open and focused, without a local inbox event. Avoid independent bell/nav scans.
- Cancel or ignore stale requests after account changes; invalidate viewer caches on role and relationship changes as well as user ID.
- Bell and Messages agree when either marks a conversation read. Mark-all-read uses a stable snapshot/watermark and does not consume later events.
- The current panel caps at 30 rows and uses a 30-day window for status/urgent events. Do not label a capped-panel count as a global unread total; use a separate count query only if a global count is required.
- Email links and push taps use configured canonical HTTPS portal origins and existing direct routes: `/maintenance/:id` and `/messages?thread=...`. Preserve the thread through login. Current `safeInternalPath()` strips queries in `redirect=` targets, so avoid nested redirect URLs or add a tightly tested allowlist.
- Deleted/revoked destinations show the existing unavailable experience without exposing cached details.

## 6. Test and release gates

QA owns `tests/requirements/r6-notifications.test.ts`, extensions to `tests/unit/notifications.test.ts`, new `tests/workflows/wf6-notifications.test.ts`, new `tests/e2e/notifications.spec.ts`, and registry/documentation updates.

Required tests:

1. Commit/rollback, no-op update, repeated legitimate transition, retry of an existing business action, and one delivery row per event/recipient/channel.
2. Full role/access matrix: unrelated tenants/owners, assigned vs unassigned contractors, pending/suspended users, common-area ownership, property transfer, and reassignment before send.
3. Own-preference/read access only; no forged events, recipient reassignment, queue inspection, or authenticated access to dispatcher RPCs.
4. Opt-out while queued, confirmed recipient/address handling, delayed message already read, repeated webhook, and redundant reopen/comment events.
5. Concurrent worker claims, expired lease, timeout, 429/5xx, permanent rejection, crash after acceptance, retry exhaustion, and expired idempotency window.
6. Safe templates, server-only secrets, authenticated links, identity changes, keyboard/mobile UI, and failed read/preference updates.
7. Seed/reset/preview/staging never send real mail by default. No catch-up flood after re-enabling a disabled worker.
8. Push setup on supported Android and installed iOS web apps; guidance from an ordinary iOS browser tab; denied/revoked permission; unsupported browsers; failed subscription persistence; multi-device enrollment and account switching without cross-account delivery.
9. Real lock-screen delivery with the website closed, tapping through an expired login to the correct authorized request/thread, generic previews, and OS lock-screen/Focus settings respected. Use physical phones; browser emulation is not proof of OS notifications.
10. Per-device retry isolation, expired subscriptions returning 404/410, duplicate push, TTL expiry after offline periods, VAPID configuration failure, service-worker upgrade, stale account binding, and unsubscribe/logout cleanup including offline failure.

Maintenance classification regression cases are required across bell items and email/push delivery records:

| Fixture / action | Required result |
|---|---|
| Create High/Urgent request plus trigger-generated `Created` history, with intake admins and an owner enabled | One creation identity; intake deliveries only to eligible admins; owner receives exactly one `urgent:<requestId>` bell item, one email delivery record, and one push delivery record with one target per active opted-in device. No owner `request.created` delivery, second urgent event, or duplicate status item. |
| Retry that High/Urgent creation fanout or delivery | Reuse the same source event, recipient/channel delivery, and subscription target identities; no extra owner email record or duplicate target for the same device |
| Create High/Urgent request with the owner's email or push disabled | Suppress the disabled urgent channel, preserve any independently enabled channel, and never route the owner through intake as a fallback |
| Create Low/Normal request | Intake admins only; no owner bell/email/push creation alert |
| Offer a dated/windowed Open job, then change the proposal or withdraw it | No scheduled/rescheduled or pool alerts in this release |
| Accept that job with unchanged offered dates | One booked-visit action carrying assignment information; no duplicate date/assignment delivery and no self-alert to the accepting worker |
| Admin assigns and books a visit in one action | One combined item per eligible recipient/channel; no former-worker delivery |
| Release from Scheduled, In Progress, On Hold, and Open-but-assigned | Exactly one release action for opted-in office admins; none for tenant/owner/released worker and no second internal-comment alert |
| Reopen Closed→Scheduled and Closed→Open with unchanged dates | One reopen action in each case, correct recipients/copy, no duplicate message or booking item |
| Change only `scheduled_end_at`, or both start and end, on a confirmed visit | One reschedule action; an identical repeat write produces none |
| Write an independent user message near a release/reopen | Companion system comment is suppressed, independent message is retained according to its own permissions/preferences |
| Another user changes a request while the reader's tab stays focused | New refresh coordinator updates the bell within its target without requiring tab refocus or a local write |

Ground these fixtures in `tests/workflows/wf3-worker-job-pool.test.ts` and `tests/workflows/wf5-request-completion.test.ts`, then assert notification outcomes in the R6/workflow suites. The frontend must test both source representations to catch duplicate `status:` / `event:` / `msg:` items; delivery-only tests are insufficient.

Run existing `pnpm typecheck`, `pnpm typecheck:tests`, `pnpm build`, `pnpm test`, and relevant browser/smoke suites. Add explicit checking/testing for new Edge Function code because existing frontend checks may not cover it.

The emulator's `outbox()` captures Auth email only. Build separate fake email and push transports; do not claim application mail passed because Auth mail tests passed. The emulator does not validate hosted cron, Edge Functions, Realtime, push services, or OS presentation. Exercise runtime integration on staging with synthetic fixtures and allowlisted physical devices.

Staging smoke can currently exit green when configuration is missing. Require evidence that its checks ran. Verify migration parity and notification worker/scheduler readiness separately from project health or a green workflow label.

## 7. Operations, rollout, and rollback

Server-side delivery mode must default to capture/off for local, preview, and staging. Use an explicit recipient/device allowlist and separate email credentials and VAPID keys for staging canaries; `VITE_APP_ENV` alone is not a sending guard. Seeding should suppress outbound delivery without disabling production event capture globally. Subscriptions belong to a specific origin: unstable PR preview URLs are not the mobile-push acceptance environment. Use the stable staging HTTPS origin and verify its access gate allows service-worker/manifest setup for authorized testers and normal notification taps.

Enable the required scheduler extension only through the reviewed implementation/deployment plan. `supabase/config.toml` currently forbids function declarations because Stripe functions are on hold: amend this narrowly for named notification functions and preserve the Stripe hold. Do not enable or deploy unrelated functions.

Before live email activation, establish the provider account, verified sending domain/address, server secrets, canonical production portal origin, and the initial recipient cohort. These are activation dependencies, not reasons to stop building the schema/UI/fake-provider tests.

Before live push activation, establish the stable production HTTPS origin, manifest/icons and service-worker scope, server VAPID secret/public key configuration, tested Apple/Android transport, and the opt-in phone setup flow. No native app-store submission is required. Provide support instructions for installation, notification settings, and removal of an old device.

Provide independent server-side email/push kill switches, queue age/lag and failure metrics, suppressed/dead-letter counts, expired subscription counts, redacted logs, and a documented authenticated reconciliation/replay procedure. Initial targets: polling refresh within one minute while active; eligible email/push submitted to its service within two minutes during normal operation. Validate these on staging before treating them as commitments. Phone display time remains controlled by network/browser/OS conditions.

Rollback stops dispatch and disables new UI features while retaining additive schema and queued records. Before re-enabling, expire/reconcile stale events and ambiguous attempts; never bulk replay everything. Provider acceptance is not proof of inbox delivery.

## 8. Suggested agent kickoff prompts

**A — Database:** Implement the frozen notification contract on current staging. Own migrations, event capture, explicit-recipient authorization, preferences/activity RLS, private push subscriptions and safe device RPCs, per-device delivery records, delivery RPCs, and database types. Preserve existing notification/message read keys. No network calls in business triggers; no production mutations.

**B — Frontend:** Extend the existing NotificationsHost and Account preferences using the frozen contract. Add mobile installation guidance, explicit push permission/subscription setup, manifest/service worker, safe account-switch cleanup, and notification tap routing. Preserve shared message unread state and accessible panel behavior. Implement visible loading/errors and authorized deep links. Do not recreate messaging or modify schema.

**C — Delivery:** Implement the dedicated notification worker with injected email and standards-based Web Push transports, VAPID, per-device claims/retries, expired endpoint cleanup, TTLs, provider-specific duplicate/unknown-outcome handling, send-time authorization/preferences checks, and capture/allowlist modes. Keep secrets server-side. Do not deploy unrelated functions or send live mail/push during development.

**D — QA:** Independently validate notification behavior, grants/RLS, preferences, device ownership, read-state races, email/push failure modes, and staging evidence. Replace stale R6 TODOs for all three channels. Require physical iPhone and Android lock-screen tests, account-switch cleanup, and authorized tap-through before release. Report gaps against the acceptance matrix, not just passing test counts.

## Sources

- [Current README and release path](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/README.md)
- [Existing notification logic](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/src/client/lib/notifications.ts)
- [Account preference stubs](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/src/client/components/account/account-page.tsx)
- [Existing notification unit tests](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/tests/unit/notifications.test.ts)
- [R6 requirements placeholders](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/tests/requirements/r6-notifications.test.ts)
- [Current bell refresh triggers](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/src/client/components/messages/notifications-host.tsx)
- [Worker offer/accept/release and history writers](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/supabase/migrations/20261118190000_worker_job_pool.sql)
- [Visit-window normalization and offer writer](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/supabase/migrations/20261124093000_visit_arrival_window.sql)
- [Tenant reopen writer](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/supabase/migrations/20261124120000_request_completion_fixes.sql)
- [Historical Phase 6 scope](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/docs/phases/phase-6.md)
- [Staging build plan](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/docs/staging/BUILD_PLAN.md)
- [Supabase configuration](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/supabase/config.toml)
- [Scheduled Edge Functions](https://supabase.com/docs/guides/functions/schedule-functions)
- [Resend idempotency window](https://resend.com/docs/dashboard/emails/idempotency-keys)
- [WebKit: Home Screen web push on iOS/iPadOS](https://webkit.org/blog/13878/web-push-for-web-apps-on-ios-and-ipados/)
- [Web.dev: Push notifications overview](https://web.dev/articles/push-notifications-overview)
- [MDN: Push API and background delivery](https://developer.mozilla.org/en-US/docs/Web/API/Push_API)

Preparation used three parallel planning agents covering backend, frontend, and QA/operations, plus integration and read-only environment verification by the lead. No application implementation, deployment, database mutation, or email send was performed.
