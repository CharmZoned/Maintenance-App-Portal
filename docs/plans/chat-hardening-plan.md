# Chat / messaging hardening plan

**Repo:** [charmzoned/maintenance-app-portal](https://github.com/charmzoned/maintenance-app-portal)  
**Base:** `staging`  
**Stack:** React 19 + Vite + Supabase (Postgres + Auth + RLS + Realtime publication)  
**Related open PRs:** [#107](https://github.com/charmzoned/maintenance-app-portal/pull/107) (D5 landlord request conversation), [#108](https://github.com/charmzoned/maintenance-app-portal/pull/108) (D3 landlord Messages inbox; stacked on #107)

> **Terminology note (2026-12-03).** This document predates the approved terminology in [docs/terminology/](../terminology/README.md). Earlier labels are kept for searchability; current equivalents: “Chat”, “Inbox”, “Conversation” and “Timeline” → **Messages** (D23); “Internal” and “Staff only” → **Internal Message** (D10); “Property owner” → **Landlord** (D02).

---

## 1. How chat works today (end-to-end)

Messaging is **not** a single Chat product. It is two domain conversations plus one shared unread engine.

### 1.1 Two conversation kinds

| Kind | Storage | Key | Participants | Visibility |
|------|---------|-----|--------------|------------|
| **Request / job chat** | `MaintenanceRequestComments` | `maintenance_request_id` (UI id `wo:<id>`) | Tenant + assigned worker + office admins; landlords gain write via #107 | `tenant_visible` (everyone who can select the request) vs `internal` (admin + maintenance only) |
| **Office DM** | `OfficeMessages` | `thread_user_id` = one non-admin auth user (UI id `office:<uuid>`) | That user ↔ **all admins as “the office”** | No internal/shared split; whole thread is the conversation |

Companion read tables (per-user `last_read_at`):

- `MaintenanceThreadReads` — PK `(user_id, maintenance_request_id, thread)` where `thread ∈ {shared, office}` maps to `tenant_visible` / `internal`
- `OfficeThreadReads` — PK `(user_id, thread_user_id)`
- `NotificationReads` — **not** for message unread; only status/urgent bell items. Message bell items reuse inbox read state so the badge and Messages never diverge

### 1.2 Tables & constraints (staging)

**`MaintenanceRequestComments`** (`20261109204421_*` + later ACL):

- Columns: `body`, `visibility`, `author_user_id`, `author_role`, `author_staff_id`, `author_tenant_id`, `created_at`
- Body: non-empty trim only — **no max length** in DB
- RLS SELECT (`20261113241000_*`): `can_select_maintenance_request` AND (`tenant_visible` OR role ∈ admin/maintenance) — landlords **cannot** read internals
- RLS INSERT (`20261114231000_*` on staging): author ids must match caller; staff via `can_update_maintenance_request`; tenants may insert `tenant_visible` when they can select the request
- DELETE: admin only; no UPDATE policy (messages are append-only)

**`OfficeMessages`** (`20261118190000_worker_job_pool.sql`):

- Body: trim non-empty, **≤ 5000** chars
- SELECT: admin sees all threads; non-admin sees only `thread_user_id = auth.uid()`
- INSERT: author must be self + role matches; admin may write only to `private.is_office_thread_user(thread)`; non-admin only into own thread
- DELETE: admin only

**Read tables:** own-row RLS; request “office” thread marks restricted to admin/maintenance.

### 1.3 Realtime

Published to `supabase_realtime` with `REPLICA IDENTITY FULL`:

- `MaintenanceRequestComments`, `MaintenanceRequests` (`20261117090500_*`)
- `OfficeMessages` (`20261118190000_*`)

**Client gap:** there are **no** `supabase.channel(...).on('postgres_changes' | 'broadcast' | 'presence')` subscriptions in `src/client`. Live feel today is:

1. Optimistic local append after send
2. `INBOX_CHANGED_EVENT` on `window` after send/mark-read
3. Nav badge refresh on focus / route (30s throttle) via `useInboxUnread`
4. Manual reload / reopen thread

So Realtime is **provisioned in the DB, unused in the UI**.

### 1.4 Shared unread rule (`src/client/lib/inbox.ts`)

One definition for Messages page, nav badge, bell message items, admin dashboard “Unread messages” KPI, and landlord Home card:

> A conversation is unread when the **other side** wrote after **both** (a) the viewer’s side last replied and (b) the viewer’s `last_read_at`.

- Admin “ours” = any `author_role === 'admin'` (office speaks as one)
- Everyone else “ours” = own `author_user_id`
- Inbox load windows: last **500** office messages, **1000** request comments (older activity drops out of list + count)
- `hasRequestConversations(role)` on staging = `role !== 'landlord'` (office-only landlord inbox)

### 1.5 Send / load paths

| Action | Client API | Notes |
|--------|------------|-------|
| List request comments | `data.listMaintenanceComments` | Direct table select; staging map omits `author_user_id` (#107 adds it) |
| Send request comment | `data.addMaintenanceComment` | Sets author_* from `user_roles`; visibility from caller |
| List/send office | `data.listOfficeMessages` / `sendOfficeMessage` | Office send enforces 5000 client-side |
| Mark read | `markRequestThreadRead` / `markOfficeThreadRead` | Upsert; staff marks both `shared`+`office` |
| Build inbox | `loadInbox` / `buildInbox` | Deduped in-flight per viewer |

**Request-detail composer** (`request-detail-page.tsx`): staff can toggle Internal; tenants always `tenant_visible`. Staging landlords: FE hard-block + `composer: false` (unlocked in #107).

**Messages inbox composers:**

- Admin (`admin-messages-page.tsx`): request or office send; staff default visibility often `internal`
- Portal (`use-portal-inbox.ts`): tenant forced `tenant_visible`; technician can choose visibility; landlord office-only on staging

### 1.6 UI surfaces by role (staging)

| Role | Messages (`/messages`) | Request detail timeline | Bell | Other |
|------|------------------------|-------------------------|------|-------|
| **Admin** | Full office inbox: every DM + every request thread | Full comments + internal toggle | Messages + status | Dashboard unread KPI |
| **Tenant** | Own office DM + own-request threads | `tenant_visible` + composer | Messages + status | `officeMessageHref` deep links |
| **Maintenance** | Own office DM + job comment threads | Shared + internal | Messages + status | — |
| **Landlord** | **Office DM only**; `?thread=wo:` / `?request=` → redirect to `/maintenance/:id` | Status events only; **no** composer | Office messages + urgent requests | Home messages card (office unread only) |

Deep links: `?thread=wo:N`, `?thread=office:<uuid>`, `?request=N`, `?office=me&about=…` (prefilled office draft).

### 1.7 Open PRs that change the landlord story

Merge order: **#107 then #108**.

1. **PR #107 (D5)** — Request detail only  
   - Timeline shows `tenant_visible` for landlords; composer on; FE landlord comment block removed  
   - Migration `20261130120000_landlord_request_comments.sql`: landlord insert branch mirroring tenant (`tenant_visible` + `can_select_maintenance_request`)  
   - Inbox still excludes landlord request threads  

2. **PR #108 (D3)** — Inbox-only, stacked on #107  
   - `hasRequestConversations` → always true  
   - Landlords open request threads in Messages; sends forced `tenant_visible`; client filter drops internals  
   - Home rolls unread request threads onto owning property cards  

After both: landlords have **parity with tenants** for request chat (visible comments only), plus office DM, on both request detail and Messages.

---

## 2. Gaps and risks

### 2.1 Security

| Risk | Severity | Detail |
|------|----------|--------|
| **Landlord ↔ tenant shared thread** | Product / privacy | After #107/#108, owners and tenants share `tenant_visible` comments with workers/office. That may be intended (property ops) but leaks worker/tenant chatter to owners and vice versa. Confirm product policy: shared work-order channel vs separate owner↔office channel. |
| **Internal visibility drift** | Medium | SELECT is correct (admin/maintenance only). Defense-in-depth client filters (#108) help; keep RLS tests that landlords/tenants never see `internal`. |
| **No body length on request comments** | Medium | Office capped at 5k; comments are not — DoS / huge payloads / UI breakage. |
| **No rate limiting** | Medium | Client inserts only; spam/flood possible per RLS-allowed user. |
| **Admin delete only, no soft-delete / audit** | Low–Med | Hard delete; no edit trail; `author_user_id` ON DELETE SET NULL can orphan attribution. |
| **Realtime auth if wired naively** | Med (future) | When enabling postgres_changes, must rely on RLS + private channels; prefer Broadcast with `realtime.messages` RLS ([Realtime Authorization](https://supabase.com/docs/guides/realtime/authorization)). |
| **Inbox window truncation** | Low–Med | Unread counts miss activity older than the 500/1000 window → false “all clear”. |

### 2.2 Reliability

| Risk | Detail |
|------|--------|
| **No live sync** | Second participant / second tab needs focus, navigation, or manual refresh. Missed messages until reopen. |
| **Optimistic-only thread updates** | Send appends locally; remote inserts never stream in. |
| **Read-marker races** | Mitigated by queued writes in `createInboxReadMarker`, but failed writes rely on user re-click; `seen()` failures are swallowed. |
| **Dual send helpers** | `inbox.sendOfficeMessage` and `data.sendOfficeMessage` both exist — drift risk. |
| **Staging `author_user_id` omission** | Breaks landlord “You” / multi-author labeling until #107. |
| **Worker job pool migration not live** | Docs note `OfficeMessages` ships via job-pool migration — confirm production has these tables before assuming parity. |

### 2.3 UX

| Gap | Detail |
|-----|--------|
| Split surfaces | Request chat on detail **and** Messages; landlords historically redirected between them (#107/#108 converging). |
| No attachments / photos in chat | Photos are request media, not message-scoped. |
| No typing / online / delivery receipts | Presence unused. |
| No search / archive / mute | Growing inboxes for admins will hurt. |
| Technician default `internal` in Messages | Easy to send “staff only” when they meant tenant-visible. |
| Empty closed requests | Dropped from portal list (good) but deep links become “unavailable”. |

### 2.4 Scale

- Inbox rebuild scans recent comments/messages **client-side** and groups in JS — fine for demo/small portfolios, weak for multi-property admins with long histories.
- No server-side “unread conversation count” RPC/index; badge cost = repeat scans.
- Realtime fan-out to every admin on every office insert needs channel design (office shared channel vs per-thread).
- No pagination on open threads beyond ad-hoc limits.

---

## 3. Plan to update and harden chat

Phased so #107/#108 can land first without blocking hardening.

### Phase 0 — Land landlord unlocks (in flight)

1. Merge **#107**, then rebase/retarget **#108** onto `staging`.
2. Keep dual enforcement: RLS landlord insert = `tenant_visible` only; FE force same; client filter internals.
3. Add RLS negative tests: landlord cannot comment on non-owned request; cannot insert `internal`.
4. Product decision (blocking for Phase 2+): **Is request chat a shared three-way (tenant/owner/staff) or should owners only talk to the office?** Document in this file’s outcome section when decided.

### Phase 1 — Correctness & security hardening (keep current tables)

1. **Cap comment body** — migration: `char_length(body) <= 5000` (align with office); client validation in `addMaintenanceComment`.
2. **Unify send path** — single module for office send; deprecate duplicate.
3. **Always select/map `author_user_id`** for comments (from #107).
4. **Server unread summary RPC** (optional but recommended): `private`/`public` function returning `{ key, kind, last_at, unread }` for the caller, using the same unread rule — badge stops depending on fat client windows.
5. **Raise / index awareness** — ensure `(maintenance_request_id, created_at)` and office `(thread_user_id, created_at)` stay hot; consider partial indexes if internals dominate staff scans.
6. **Threat tests** in requirements suite: cross-tenant office thread insert denied; cross-landlord request comment denied; realtime payload cannot leak internal (once subscribed).

### Phase 2 — Live delivery (wire Realtime without changing domain)

1. Subscribe **per open thread**:
   - Request: `postgres_changes` on `MaintenanceRequestComments` filtered by `maintenance_request_id` **or** Broadcast from a DB trigger for lower privilege surface
   - Office: filter by `thread_user_id`
2. Subscribe **inbox invalidation**: lightweight Broadcast topic `inbox:{userId}` / `inbox:office` on insert → `announceInboxChanged()` (avoid re-downloading full windows on every keystroke elsewhere).
3. Use [Realtime Authorization](https://supabase.com/docs/guides/realtime/authorization) on `realtime.messages` for Broadcast/Presence topics that mirror ACL (`can_select_maintenance_request`, office thread ownership).
4. Optional [Presence](https://supabase.com/docs/guides/realtime/presence): “Office is viewing” / typing indicator on the open thread only.
5. Reconnect + catch-up: on channel status `SUBSCRIBED` / visibility regain, refetch thread since last `created_at`.

### Phase 3 — UX & product polish

1. Explicit composer defaults: technicians default **`tenant_visible`** in Messages; “Internal only” opt-in (matches request-detail caution).
2. Deep-link consistency after #108: request links open Messages when listed; keep “Open request” affordance in thread header.
3. Pagination / “load earlier” on long threads.
4. Optional message attachments via existing `MaintenanceRequestPhotos` or a thin `MessageAttachments` table — only if product needs chat-scoped media.
5. Admin inbox filters: Direct vs Requests; unread-only; search by counterpart name.

### Phase 4 — Scale & ops (if portfolio growth demands)

1. Materialized unread flags or `conversation_summaries` table updated by trigger (last message, last authors) — still RLS’d.
2. Push notifications (Edge Function → web push / FCM) for unread when app backgrounded; do **not** replace in-app unread rule.
3. Soft-delete / redact for compliance; retain admin audit.
4. Rate-limit inserts (Postgres function + `SECURITY DEFINER` check or Edge proxy) per user/minute.

### Explicit non-goals (near term)

- Replacing Postgres messages with Stream/TalkJS as system of record (would fight RLS + request ACL).
- Matrix/Element or full helpdesk (Chatwoot) as primary portal chat.
- End-to-end encryption (overkill for staffed property ops; complicates multi-admin office model).

### Phase 5 — Ticket conversation audiences (owner feedback 2026-12-08)

**Source:** [`product-feedback-2026-12-08.md`](./product-feedback-2026-12-08.md) F2.  
**UI:** Prefer implementing the composer in **Replit** Ticket UI; RLS/RPC remain in this repo.

**Requirement:** On an open Ticket, an administrator must be able to send messages to a **customizable participant set**, for example:

- Landlord only (+ office)
- Tenant only (+ office)
- Landlord + tenant (+ office)
- Technician / assigned worker (+ office), with or without landlord/tenant
- Other combinations product defines

Today’s binary `tenant_visible` vs `internal` cannot express “landlord only” without also including the tenant (or the reverse). §2.1 already flags three-way shared-thread privacy risk.

**Recommended direction (design, not yet implemented):**

1. Treat Ticket chat as one or more **audience-scoped threads** per Ticket (or per message with an audience bitmask / participant table) — e.g. `office`, `office+tenant`, `office+landlord`, `office+tenant+landlord`, `office+worker`, full ops set.
2. Enforce with **RLS + SECURITY DEFINER send RPC** that validates the admin-selected audience against Ticket links (unit tenant, owning landlord, assigned staff). UI toggles alone are insufficient.
3. Unread / inbox rules in `lib/inbox.ts` must count only threads the viewer can select.
4. Default for worker job discussion remains: do **not** put technician pay negotiation in a landlord/tenant-visible thread (aligns with v2 §21 #11 private office threads for price talk).
5. Product confirmation (feedback C3): whether the assigned technician is always included when present, or selectable per send.

**Dependency:** Prefer landing after Phase 1 correctness; can parallel Wave 2 Ticket RPCs. Do not ship audience UI before negative RLS tests exist for each audience.

---

## 4. Libraries, repos, and SaaS — what fits this stack

### Keep in-house (strong recommendation)

| Piece | Why |
|-------|-----|
| `MaintenanceRequestComments` + visibility enum | Bound to work-order ACL, status timeline, worker pool |
| `OfficeMessages` office-as-one-admin model | Matches Landlord Gopher ops; hard to map onto generic DM SaaS |
| `lib/inbox.ts` unread rule | Already the contract across badge, bell, KPI, Home |
| Custom Messages UI (`message-*` components) | Already Figma-aligned; Radix/shadcn stack present |
| RLS policies | Property ownership + role gates are the product security model |

### Adopt patterns / docs (not new vendors)

| Resource | Fit |
|----------|-----|
| [Supabase Realtime Broadcast](https://supabase.com/docs/guides/realtime/broadcast) | Inbox invalidation + typing without shipping full row payloads |
| [Supabase Realtime Presence](https://supabase.com/docs/guides/realtime/presence) | Optional online/typing on open threads |
| [Realtime Authorization](https://supabase.com/docs/guides/realtime/authorization) | Required before custom channels |
| Existing `@supabase/supabase-js` | Already `^2.119.0` — use channels; no extra client lib |
| In-repo requirements `r4` / `r6` + emulator | Extend for landlord + realtime catch-up tests |

### Optional UI / DX libraries (thin)

| Lib | Use if… | Avoid if… |
|-----|---------|-----------|
| Keep current bubbles/composer | Default | — |
| Headless primitives only (already Radix) | Accessibility polish | Pulling a full chat kit that owns data |
| `zod` (already present) | Validate send payloads / Broadcast envelopes | — |

### SaaS chat platforms — when to consider, when not

| Option | Verdict for this portal |
|--------|-------------------------|
| **Stream Chat / TalkJS / CometChat / Sendbird** | **Defer.** Excellent UI/SDKs, but duplicate ACL (property + role + internal notes), dual storage, webhook sync hell, and “office = all admins” is awkward. Revisit only if you need mobile SDKs, reactions, threads-of-threads, and are willing to make the SaaS the **source of truth** with Supabase as CRM only. |
| **Ably / Pusher** | Unnecessary — Supabase Realtime already provisioned. |
| **Chatwoot / Intercom** | Support desk, not job-chat. Maybe later for public website inquiries (`inquiries` table), not portal maintenance threads. |
| **Matrix / Rocket.Chat** | Ops overhead; poor fit for per-request RLS. |

### Concrete “borrow ideas from” open sources

Study patterns; do not vendor-lock the data plane:

1. Supabase example apps that combine `postgres_changes` + RLS for room chat (filter by foreign key).
2. Supabase “the way to build”: keep authorization in Postgres; Realtime as delivery ([docs](https://supabase.com/docs/guides/getting-started/the-supabase-way-to-build)).
3. Your own `tests/requirements/r6-inbox-and-bell.test.ts` as the behavioral spec any Realtime layer must preserve.

### Decision matrix (summary)

| Need | Choice |
|------|--------|
| AuthZ / multi-role / internal notes | **In-house Postgres + RLS** |
| Live updates | **Supabase Realtime** (wire Phase 2) |
| Unread / badges | **Keep `lib/inbox.ts` rule**; add SQL RPC when scale hurts |
| Hosted chat SaaS | **No** until product outgrows request+office model |
| Push | Edge Function later; not a chat vendor |

---

## 5. Suggested implementation order (engineering)

1. Merge #107 → #108; green `r4` landlord comments + updated `r6` landlord inbox.  
2. Body-length + send-path cleanup migration/PR.  
3. Realtime thread subscription + inbox Broadcast invalidation.  
4. Unread RPC / summary if badge queries show up in prod metrics.  
5. UX defaults (technician visibility) + admin filters.  
6. Reassess SaaS only if a written product brief requires features Realtime+Postgres cannot cover cheaply.

---

## 6. Verification checklist for this plan

- [x] Staging model: two tables, read tables, shared unread, no client Realtime yet  
- [x] #107/#108 scope and merge order captured  
- [x] Security / reliability / UX / scale gaps listed  
- [x] Phased harden plan with keep-vs-adopt guidance for Supabase/React  

**Primary sources in repo:** `src/client/lib/inbox.ts`, `src/client/lib/messages.ts`, `src/client/components/messages/*`, `src/client/lib/data.ts` (comment/office APIs), `supabase/migrations/20261109204421_*`, `20261113241000_*`, `20261114231000_*`, `20261117090500_*`, `20261118190000_*`, `20261124092000_*`, `docs/supabase-schema.md`.
