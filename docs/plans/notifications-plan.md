# Notifications implementation plan

Repo: [charmzoned/maintenance-app-portal](https://github.com/charmzoned/maintenance-app-portal) · base `staging`  
Related audit: Project internal notifications audit (2026-12-01; not checked into this repo)

> **Terminology note (2026-12-03).** This document predates the approved terminology in [docs/terminology/](../terminology/README.md). Earlier labels are kept for searchability; current equivalents: “Chat” and “Inbox” → **Messages** (D23); “alerts” → **Notifications** (D25); “New requests” / “Alert new requests” → **New Maintenance Requests** for administrators and **High-Priority and Emergency Requests** for landlords (D27).

---

## 1. Current-state verdict

**Partial in-app only.** The portal has a working bell/panel that **pulls** events from inbox + status history + (landlords) high/urgent requests. There is **no product email**, **no push**, **no durable notification outbox**, and **no preference-backed delivery**. Account toggles and `Staff.gets_request_alerts` are storage/UI only.

| Channel | Status today |
|---------|----------------|
| In-app bell | Live — client aggregator in `src/client/lib/notifications.ts` |
| Email | Missing for portal events (Auth reset only; inquiry Resend lives outside this app) |
| Push | Missing (no SW / FCM / tokens) |
| Preferences | localStorage stubs; staff alert flag unused by any sender |
| Realtime → bell | Realtime publishes MR/comments/office messages; bell does **not** subscribe |

**Are the right users getting the right notifications today?**  
**Only while signed in and looking at the app**, and only for a subset of events. Offline / out-of-session users get nothing. Documents, payments/rent, assignments-as-events, normal new requests (for staff), and account approval do not notify anyone.

---

## 2. Evidence snapshot (gaps)

### What works (in-app)

- Sources: office + request messages (`lib/inbox.ts`), status → Scheduled / In Progress / Closed (`MaintenanceRequestStatusHistory`), landlord High/Urgent new requests.
- Read state: `NotificationReads` + `OfficeThreadReads` / `MaintenanceThreadReads` (`supabase/migrations/20261124092000_notification_reads.sql`).
- Role filtering in `statusItem` / `messageItem` / `urgentItem` (`notifications.ts`).

### Role routing today (in-app)

| Event | Tenant | Landlord | Worker | Admin |
|-------|--------|----------|--------|-------|
| Office message | ✓ | ✓ (office only) | ✓ | ✓ |
| Request comment | ✓ | ✗ (by design: `hasRequestConversations` false) | ✓ | ✓ |
| Status Scheduled / In Progress | ✓ | ✗ | ✓ if assigned | In Progress/Closed only |
| Status Closed | ✓ | ✓ | ✓ if assigned | ✓ |
| New High/Urgent request | ✗ | ✓ | ✗ | ✗ |
| New Normal request | ✗ | ✗ | ✗ | ✗ |
| Assignment (no status change) | ✗ | ✗ | ✗ | ✗ |
| Document upload | ✗ | ✗ | ✗ | ✗ |
| Payment / rent settle | ✗ | ✗ | ✗ | ✗ |
| Account approved | ✗ | ✗ | ✗ | ✗ |

### Concrete gaps (cite)

1. **No email pipeline** — Phase 6 deferred (`docs/phases/phase-6.md`); R6 todos (`tests/requirements/r6-notifications.test.ts`); only payment edge functions under `supabase/functions/`.
2. **`Staff.gets_request_alerts` dead** — editable in `team-member-dialog.tsx`; never read by a sender (`docs/parallel-work-plan.md` WS-L).
3. **Prefs are stubs** — `account-page.tsx` → `lg-account-notification-prefs:*` localStorage; copy “backend pending”.
4. **No push stack** — no device tokens / VAPID / service worker.
5. **No durable events** — bell recomputes from source tables; offline delivery impossible.
6. **Documents / payments silent** — upload RPCs and Stripe webhook settle ledger only; no notify emission.
7. **Bell is poll/focus**, not Realtime-driven, despite publications for MR/comments/`OfficeMessages`.

---

## 3. Target architecture

### Principles

1. **Emit once, fan out many** — every product event becomes one durable `NotificationEvent`; channel workers deliver per recipient.
2. **Server owns targeting** — do not rely on “whoever’s browser is open and RLS-visible.”
3. **Reuse inbox unread rules** for chat-like events so Messages badge and bell never disagree.
4. **Preferences gate non-critical channels**; security/auth mail stays unconditional.
5. **Idempotent delivery** — retries must not duplicate email/push (`event_id + user_id + channel` unique).

### High-level flow

```
Domain write (MR / comment / office msg / doc / payment / account)
        │
        ▼
DB trigger or Edge/RPC emit ──► NotificationEvents (canonical)
        │
        ▼
Resolver (role + scope + prefs) ──► NotificationRecipients
        │
        ├─► in_app row (durable, feeds bell / Realtime)
        ├─► email outbox → Resend worker
        └─► push outbox → web-push worker (later)
```

Keep today’s client aggregator as a **compat reader** during Phase A, then migrate the bell to durable in-app rows (Phase B) so offline events survive.

---

## 4. Data model

New migrations (use free timestamp range when WS-L reopens; plan suggested ≥ `20261201…`).

### 4.1 `NotificationEvents`

Canonical “something happened.”

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `created_at` | timestamptz | |
| `org_scope` | text / property_id nullable | multi-tenant safety |
| `event_type` | text | enum-like check (see §5) |
| `entity_type` | text | `maintenance_request`, `office_thread`, `document`, `payment`, `account` |
| `entity_id` | text | stable id |
| `actor_user_id` | uuid null | who caused it |
| `actor_role` | app_role null | |
| `payload` | jsonb | title, snippet, priority, href path, property_id, request_id, … |
| `dedupe_key` | text unique | e.g. `mr_status:{requestId}:{toStatus}:{historyId}` |

### 4.2 `NotificationRecipients`

Per-user fan-out of an event.

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `event_id` | uuid FK | |
| `user_id` | uuid | |
| `role_at_send` | app_role | snapshot |
| `channels` | text[] | subset of `{in_app,email,push}` after prefs |
| `in_app_key` | text | stable bell id (`status:…`, `msg:…`, `doc:…`) |
| `read_at` | timestamptz null | in-app read (can replace/augment `NotificationReads`) |
| `created_at` | timestamptz | |

Unique `(event_id, user_id)`. RLS: own rows only (same pattern as `NotificationReads`).

### 4.3 `NotificationDeliveries`

Outbox for email/push.

| Column | Type | Notes |
|--------|------|-------|
| `id` | uuid PK | |
| `recipient_id` | uuid FK | |
| `channel` | text | `email` \| `push` |
| `status` | text | `pending` \| `sent` \| `failed` \| `skipped` |
| `provider_message_id` | text null | |
| `attempts` | int | |
| `last_error` | text null | |
| `scheduled_for` | timestamptz | digest batching optional |
| Unique | `(recipient_id, channel)` | idempotency |

### 4.4 `NotificationPreferences`

Server-side prefs (replace localStorage).

| Column | Type | Notes |
|--------|------|-------|
| `user_id` | uuid PK | |
| `email_request_updates` | bool default true | |
| `email_new_messages` | bool default true | |
| `email_documents` | bool default true | |
| `email_payments` | bool default true | |
| `alert_new_requests` | bool default true | non-tenant; aligns with staff flag |
| `push_enabled` | bool default false | until push ships |
| `quiet_hours` | jsonb null | optional later |
| `updated_at` | timestamptz | |

Migrate UI in `account-page.tsx` to read/write this table. Keep `Staff.gets_request_alerts` as **admin override / default seed** for staff rows (AND with user pref for new-request emails).

### 4.5 `PushSubscriptions` (Phase D)

`user_id`, `endpoint`, `p256dh`, `auth`, `user_agent`, `created_at`, unique endpoint. RLS own rows.

### 4.6 Reuse / do not duplicate

- Chat unread continues to use `OfficeThreadReads` / `MaintenanceThreadReads`.
- Status history trigger stays the **source of truth for status**; emit notification events from it (or AFTER INSERT on history).
- Inquiry `inquiry_email_*` stays website-owned; do not couple portal product mail to it.

---

## 5. Event catalog and role routing

### Event types

| `event_type` | Trigger source | Default recipients |
|--------------|----------------|--------------------|
| `chat.office_message` | `OfficeMessages` INSERT | Other party on thread (tenant/landlord/worker ↔ admins) |
| `chat.request_comment` | `MaintenanceRequestComments` INSERT | Participants by visibility (`shared` vs `office`); **not** landlord unless product reopens Q4 |
| `request.created` | `MaintenanceRequests` INSERT | Staff with `gets_request_alerts` + pref; landlord if High/Urgent (and optionally all priorities later) |
| `request.assigned` | `assigned_staff_id` change | Assigned worker; optionally previous assignee |
| `request.status_changed` | status history INSERT (`from_status` not null) | Same role matrix as today’s `statusItem` |
| `request.priority_escalated` | priority → High/Urgent | Landlords on property; alerting staff |
| `document.uploaded` | document RPC / table INSERT | Counterparties: tenant↔admin/landlord by doc visibility RLS |
| `document.reviewed` | status change on doc | Uploader + property stakeholders |
| `payment.succeeded` | Stripe webhook after settle | Payer (tenant) + landlords/admins on property |
| `payment.failed` / `payment.receipt_ready` | webhook / receipt function | Payer; admin ops optional |
| `account.approved` / `account.rejected` | approval write | Subject user |
| `rent.reminder` (later) | scheduled job | Tenant (+ landlord digest) |

### Targeting rules (normative)

1. **Never notify the actor** (mirror `changed_by_user_id === viewer` / `isOurs`).
2. **Admins** are one voice: skip notifying other admins for admin-authored status changes (today’s rule).
3. **Workers** get request events only when `assigned_staff_id` matches (except pool “new job available” if product adds it).
4. **Landlords** get: office chat, request completed, high/urgent (and documents/payments on their properties). Not request-comment threads unless SOW/Q4 changes.
5. **Tenants** get: own/unit request updates, shared comments, office chat, own documents/payments, account lifecycle.
6. **Staff email for new requests** requires `Staff.gets_request_alerts = true` **and** preference `alert_new_requests`.

Deep links in payload: `/messages?thread=…`, `/maintenance/:id`, documents/payments routes as they exist.

---

## 6. Delivery channels

### 6.1 In-app (extend current)

**Phase A:** Keep `buildNotifications` / `loadNotifications`; optionally subscribe Realtime on published tables to refresh host (replace focus polling).  
**Phase B:** Bell loads from `NotificationRecipients` where `in_app`; mark read updates `read_at` (and still sync message rows through inbox mark-read). Cap/window can move server-side.

Wire `NotificationsHost` to `postgres_changes` on recipients (filtered by `user_id`) once durable rows exist.

### 6.2 Email (Phase C — core of R6)

- Provider: **Resend** (matches Phase 6 recommendation and website inquiry stack).
- Edge Function `dispatch-notification-email` (service role): claim `NotificationDeliveries` pending rows, render template from `event_type` + payload, send, store provider id.
- Invoke via: Database webhook / `pg_net` on outbox insert, or cron every minute for pending.
- Templates: transactional HTML + plaintext; one template per event family (request, chat, document, payment, account).
- Secrets: `RESEND_API_KEY`, `EMAIL_FROM`; unset = deliveries stay `skipped` (safe dark launch).
- Respect prefs; hard-skip if user has no email.
- Idempotency: unique `(recipient_id, channel)` + provider idempotency key = delivery id.

Convert R6 todos in `tests/requirements/r6-notifications.test.ts` into real tests (emulator + mocked Resend).

### 6.3 Push (Phase D — optional / later)

- Web Push + VAPID; service worker in Vite build.
- Account “Push on this device” writes `PushSubscriptions`.
- Worker `dispatch-notification-push` mirrors email outbox.
- Native mobile push only if a native shell appears; not required for web portal DoD.

### 6.4 Digests (optional Phase E)

Batch low-urgency email (`request.created` normal priority, document uploads) into daily digest via `scheduled_for` on deliveries. Keep high/urgent and chat immediate.

---

## 7. Preferences UX

Replace localStorage in `account-page.tsx` with `NotificationPreferences`:

| Toggle | Roles | Gates |
|--------|-------|-------|
| Email request updates | all | `request.*` email |
| Email new messages | all | `chat.*` email |
| Email documents | tenant, landlord, admin | `document.*` |
| Email payments | tenant, landlord, admin | `payment.*` |
| Alert new requests | landlord, maintenance, admin | `request.created` / escalation (staff also need `gets_request_alerts`) |
| Push on this device | all | push channel + subscription present |

People → Team keeps `gets_request_alerts` as **org policy** for staff (admin can force-off email for a worker regardless of personal pref).

---

## 8. Emit points (implementation map)

| Source | Emit mechanism |
|--------|----------------|
| Status history | AFTER INSERT trigger on `MaintenanceRequestStatusHistory` → `emit_notification_event(...)` |
| New / assign / priority | Trigger on `MaintenanceRequests` INSERT/UPDATE of relevant columns |
| Office message | Trigger on `OfficeMessages` INSERT |
| Request comment | Trigger on `MaintenanceRequestComments` INSERT (pass visibility) |
| Documents | Inside `submit_tenant_property_document` / admin upload RPC after success |
| Payments | `stripe-webhook` after successful settle; `generate-payment-receipt` for receipt_ready |
| Account approval | Existing approval RPC/path |

Resolver function (SQL or Edge): given event → list of `user_id`s via role tables + property membership + assignment + thread participants; apply prefs; insert recipients + deliveries.

---

## 9. Phased rollout

### Phase A — Harden in-app (low risk, no mail)

- Document current matrix in QA; add Realtime refresh to `NotificationsHost`.
- Persist account prefs to `NotificationPreferences` (even before email).
- Seed prefs from defaults; map staff `gets_request_alerts` into staff default for `alert_new_requests`.
- **Exit:** prefs survive devices; bell updates live; no behavior regression on R6 inbox/bell tests.

### Phase B — Durable in-app events

- Ship `NotificationEvents` + `NotificationRecipients`; emit for existing bell sources (chat, status, urgent).
- Point bell at durable rows; keep inbox unread for `msg:*`.
- Backfill optional (or empty history + 30-day window from live emits).
- **Exit:** offline events appear on next login; mark-all-read works on recipients.

### Phase C — Email (R6 reopen DoD)

- Outbox + Resend worker; wire `request.created`, `request.status_changed`, `request.assigned`, `chat.*`.
- Honor `gets_request_alerts` + prefs; exactly-once tests.
- Feature flag / unset API key = no send.
- **Exit:** R6 email todos green; staff/tenant/landlord receive correct mail in staging.

### Phase D — Documents + payments + account

- Emit + email (and in-app) for documents, payment success/fail/receipt, account approved.
- Extend templates and prefs toggles.
- **Exit:** event matrix rows for docs/payments/account checked off.

### Phase E — Push + digests (optional)

- Web push subscriptions + worker; quiet hours / digest job.
- **Exit:** push todo in R6 satisfied for web; mobile native still optional.

### Sequencing constraints

- Do **not** staff until product reopens WS-L / Phase 6 (`docs/parallel-work-plan.md`).
- Prefer A→B before heavy email so targeting bugs are visible in-app first.
- Payments emit must not slow Stripe webhook — enqueue delivery async.

---

## 10. Testing plan

| Layer | Coverage |
|-------|----------|
| Unit | Resolver matrix per role/event; pref gating; idempotent dedupe keys |
| Requirements | Replace `r6-notifications.test.ts` todos; keep `r6-inbox-and-bell.test.ts` green |
| Emulator | Trigger → event → recipient → delivery row; Resend mock |
| RLS | Users only see own recipients/prefs/subscriptions |
| Smoke | Bell badge, mark read, email flag off/on |

---

## 11. Risks and decisions

| Risk / decision | Mitigation |
|-----------------|------------|
| Landlord request-comment access (Figma Q4) | Default **off** (matches `hasRequestConversations`); feature-flag if product flips |
| Dual unread systems (inbox vs recipients) | Message notifications stay inbox-backed; never duplicate unread counts |
| Email cost / noise | Prefs + digest for low urgency; urgent immediate |
| Trigger vs app emit | Prefer DB trigger for MR/status/messages (can’t miss client paths); RPC/edge for payments/docs |
| Website inquiry mail | Keep separate from portal outbox |
| Secrets in staging | Dark-launch with key unset → `skipped` |

---

## 12. Success criteria (product DoD)

1. Right role receives in-app + email for each event in §5 (with documented landlord chat exception).
2. `gets_request_alerts` and account prefs actually gate delivery.
3. No duplicate emails on retry.
4. Documents and payments are no longer silent.
5. Push is either shipped (web) or explicitly deferred with UI not implying it works.
6. Phase 6 / WS-L checklist and R6 tests reflect reality (no perpetual todos for shipped channels).

---

## 13. Key code/schema references

- `src/client/lib/notifications.ts`
- `src/client/lib/inbox.ts`
- `src/client/components/messages/notifications-host.tsx`
- `src/client/components/account/account-page.tsx`
- `src/client/components/people/team-member-dialog.tsx`
- `supabase/migrations/20261124092000_notification_reads.sql`
- `supabase/migrations/20261113210000_phase3_tenant_maintenance_status_history.sql`
- `docs/phases/phase-6.md`
- `tests/requirements/r6-notifications.test.ts`
- `supabase/functions/stripe-webhook/index.ts`
