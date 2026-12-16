# Replit prompt: build on the existing Landlord Gopher portal

**How to use:**
1. In Replit, choose **Import from GitHub** and import `CharmZoned/LandLordGopher_MaintenanceWebPortal`, branch **`staging`** (its default branch).
2. Add the Secrets from section 1.
3. Paste everything below the line into Replit Agent.

---

# Improve the Landlord Gopher portal: keep everything, then make these changes

You are working on an **existing, working app**: the Landlord Gopher property-management portal. Landlord Gopher is a property-management and maintenance company in Baltimore.

**Rules for this job:**
- **Do not start over and do not remove features.**
- Read the code first, keep everything that works, and make the changes listed in sections 4–8.
- Where this prompt and the old docs in `docs/` disagree, follow this prompt. It was checked against the live staging database on 2026-12-08.

## 1. Setup

### The app

- Vite + React 19 + TypeScript + Tailwind + Radix UI, with Supabase (Auth, Postgres, Storage).
- The front end is in `src/client/`.
- Install with `pnpm install`; run with `pnpm dev`.
- Useful checks: `pnpm typecheck` and `pnpm test`.

### Replit Secrets

**Never use the production values in `.env.example`.**

| Secret | Value |
|---|---|
| `VITE_SUPABASE_URL` | `https://gzwcegtwzzhtstgzphaw.supabase.co` (staging) |
| `VITE_SUPABASE_ANON_KEY` | `sb_publishable_i6wWPz9S31CAAXqhF0ymmQ_wVQsJHBv` (public browser key, safe to share) |
| `VITE_APP_ENV` | `staging` |
| `VITE_DEMO_PASSWORD` | (the owner adds this. It turns on the existing one-click staging sign-in.) |

### Production guard (add this)

The production Supabase ref is `bgjkjtfgrfiszbzatriq`. Show a full-screen "Wrong environment" message and don't create the Supabase client if either of these is true:
- `VITE_SUPABASE_URL` contains that ref.
- `VITE_APP_ENV` isn't `staging` or `local`.

Keep the existing staging ribbon.

### Files you must not touch

- `supabase/` (migrations, functions, seed). The database is managed from this repo by the owner. **Never run SQL, create migrations, change RLS, or edit the `Settings` table.**
- Don't use a service-role key.

## 2. How the backend works (read before changing anything)

- **Supabase is the source of truth.** Row-level security decides what each user can read and write. Server functions (`SECURITY DEFINER` RPCs) enforce the business rules. The UI must never try to get around a refusal; show it to the user instead.
- **Roles come from the JWT**, via the existing auth code in `src/client/hooks` and `app.tsx`. Claims: `user_role` (`admin`, `landlord`, `tenant`, `maintenance`), plus `landlord_id`, `tenant_id` and `staff_id`. Keep the existing role shells, route clamps and landing pages.
- **The new maintenance workflow ("v2") is switched ON in staging.**
  - Every new ticket is created with `workflow_version = 2` and moves through `work_stage`.
  - The current maintenance screens were built for the old 5-status flow (v1). On v2 tickets they now fail: for example, the old Assign and Cost dialogs are refused by the database.
  - Fixing this is the main job (section 4).
- **Email and invites on staging.** Staging holds real people's details (section 9). Don't send any email, invite, password reset or notification to an address that doesn't end in `@test.local`. If an existing feature would send one, disable it on staging with a clear note: "Invites are disabled on staging".

### Test logins

The owner gives you the passwords. **Don't create accounts.**

| Email | Role | Linked to |
|---|---|---|
| `admin@test.local` | admin (office) | |
| `tenant@test.local` / `tenant2@test.local` | tenant | units 1 and 2 at property 1 |
| `landlord@test.local` | landlord | landlord 1, owns property 1 |
| `worker@test.local` | maintenance | staff 1, Sam Fixit (Plumbing, Appliance, General repair) |
| `worker2@test.local` | maintenance | staff 2, Riley Wrench (Electrical, Heating / AC) |
| `pending@test.local` | maintenance, not yet approved | staff 3 |

## 3. Keep all of this (already built)

Check each of these still works when you're done. Improve them, but don't remove them.

| Area | Who | What exists now |
|---|---|---|
| Sign-in, password reset, account approval gate, blocked page | all | `components/auth`. Users and Approvals for the office. |
| Role homes | all | Office dashboard, landlord home, tenant home, technician My jobs |
| Properties and units | office edits; landlord reads | Add and edit properties and units; property and unit pages; occupancy and readiness |
| People hub | office | Tabs for Approvals, Tenants, Landlords, Team and Vendors. Add and edit Tenants, Landlords, Vendors and Team members (technicians are team members in the `Staff` table; the team-member dialog already has services). |
| Tenants and leases | office | Tenant pages, leases, tenant ↔ unit links |
| Rent and payments | office, landlord, tenant | Rent page, payment dialog, Zelle verification, ledger, landlord rent roll and payment history |
| Documents | role-based | Property, unit and lease documents with audiences |
| Messages | all | Office message threads, unread badges, notification bell |
| Calendar | office | Visit calendar |
| Applications | office | Rental applications |
| Website listings | office | Listings editor: copy, photos, preview, **Publish** to the marketing site (`/listings`, `/listings/:unitId`) |
| Settings and account | all | Profile, security, notification preferences |
| Maintenance (old flow) | all | Lists, ticket detail, photos, comments, timeline, tenant "is it fixed?" check. **Keep this working for old tickets** (`workflow_version = 1`). |

## 4. Change 1: the 10-step maintenance Ticket flow

This is the most important change. Every new ticket must follow this flow, and every role must see the right screen at each step.

**Two terms used throughout:**
- **Ticket** is the UI word everywhere. The database table is still `MaintenanceRequests`; don't rename it.
- **Technician** is the UI word for `maintenance` users.

### 4.1 The steps

| # | Step | Who | What happens | Database call |
|---|---|---|---|---|
| 1 | Report | Tenant, landlord or office | Create a ticket. **Only the office sets priority**; remove the priority field from tenant and landlord forms. | Insert into `MaintenanceRequests` (existing submit code, minus priority) |
| 2 | Triage | Office | Review scope, set priority and category | `mr_triage` |
| 3 | Assign technician | Office | Offer the ticket to a technician | `mr_offer_technician` |
| 4 | Technician quote | Technician | Inspect, then submit quote lines, scope, notes, photos and videos | `mr_technician_submit_quote` |
| 5a | Approve tech price | Office | Approve or reject the technician's price | `mr_admin_approve_tech_quote` |
| 5b | Landlord quote | Office | Add margin and a note, then send to the landlord. Quote photos copy across automatically. | `mr_admin_package_landlord_quote` |
| 5c | Landlord decision | Landlord | Approve, reject, ask a question, or ask for a lower price | `mr_landlord_decide` |
| 6 | Schedule | Office | Book the visit window (only possible after approval) | `mr_schedule_visit` |
| 7 | Do the work | Technician | Start; hold or resume if needed | `mr_start_work`, `mr_hold`, `mr_resume` |
| 8 | Complete | Technician | Mark complete with notes and an "after" photo. This does **not** close the ticket. | `mr_mark_work_complete` |
| 9 | Verify | Office (+ tenant) | The tenant confirms "fixed" or "not fixed"; the office reviews the evidence | `confirm_maintenance_request_fixed` / `reopen_maintenance_request_not_fixed` (tenant) |
| 10 | Close | Office | Verify and close | `mr_verify_and_close` |

### 4.2 How to know whose turn it is

Never work it out in the client. For any v2 ticket, call `get_request_workflow(p_request_id)`. It returns:
- `work_stage`, `row_version` and `visit` (`{window_start, window_end}` or null).
- **`my_action`**: what the signed-in user should do now, or null.
- **`waiting_on`**: `office`, `worker`, `landlord` or null.
- Role-specific extras:
  - Office: `versions[]` (price versions), `approvals[]`, `events[]`.
  - Landlord: `my_approval` (`approval_id`, `status`, `landlord_price_cents`, `scope_text`, `expires_at`) and `approved_price_cents`.
  - Technician: `authorized`.

**It does not return the title or description.** Read those from `MaintenanceRequests` as you do now.

| `work_stage` | Situation | Office `my_action` | Technician | Landlord | Tenant |
|---|---|---|---|---|---|
| `submitted` | new | `triage` | — | — | waiting on office |
| `reviewing` | no technician yet | `price_and_offer` | — | — | waiting on office |
| `reviewing` | waiting for quote | `await_tech_quote` | `submit_quote` | — | waiting on office |
| `reviewing` | quote in | `review_tech_quote` | — | — | waiting on office |
| `reviewing` | tech price approved | `package_landlord_quote` | — | — | waiting on office |
| `reviewing` | with landlord | (waiting on landlord) | — | `approve_price` | waiting on office |
| `reviewing` | landlord said no, asked, or wants it cheaper | `review_landlord_response` | — | — | waiting on office |
| `authorized` | approved | `schedule_visit` | — | — | waiting on office |
| `scheduled` | booked | — | `start_work` | — | waiting on worker |
| `in_progress` | working | — | `complete_work` | — | waiting on worker |
| `on_hold` | paused | `resolve_hold` | `resume_work` | — | waiting on worker |
| `work_completed` | done, unverified | `verify_completion` | — | — | `confirm_fix` until answered |
| `closed` / `cancelled` | finished | — | — | — | — |

**Routing rule:** if `workflow_version = 2`, show the new v2 ticket screens. If it's 1, keep the existing old screens. Never show the old Assign, Cost or Change-status dialogs on a v2 ticket.

### 4.3 Status labels by role

Tenants and technicians must **never learn that a landlord approval or a price exists.**

| `work_stage` | Tenant | Technician | Landlord | Office |
|---|---|---|---|---|
| `submitted` | Reported | — | Reported | New: needs triage |
| `reviewing` | Being reviewed | Quote requested / Quote sent | Being reviewed / **Needs your approval** | from `my_action`: Awaiting tech quote · Review tech quote · Ready to send to landlord · With landlord · Landlord responded |
| `authorized` | Scheduling | Approved, awaiting visit date | Approved | Needs scheduling |
| `scheduled` | Visit scheduled (show window) | Visit scheduled | Visit scheduled | Scheduled |
| `in_progress` | Work in progress | In progress | In progress | In progress |
| `on_hold` | On hold | On hold | On hold | On hold: follow up |
| `work_completed` | Done: please confirm | Completed | Completed | Verify & close |
| `closed` | Closed | Closed | Closed | Closed |

### 4.4 What each role sees for tickets

**Tenant**
- **Home:** "Report a problem" button; a **Needs you** card ("Is it fixed? Yes / No" when `my_action = confirm_fix`); open tickets with status label and visit window.
- **Report form:** what's wrong, category, description, where in the unit, OK to enter, photos. **No priority.**
- **Ticket page:** details, photos, progress stepper (Reported → Being reviewed → Scheduling → Visit scheduled → Work in progress → Done), visit window, technician first name once assigned, chat.
- **Never sees:** any money, priority, the landlord's decisions, quotes, or internal notes.

**Landlord**
- **Home:** a highlighted **Needs your approval** card at the top, listing title, property and unit, **price to approve** and respond-by date. Read it from `LandlordApprovals` where `status = 'pending'`; row-level security limits it to their own. Below that: counts (open, needs approval, scheduled this week, completed in 30 days) and recent activity.
- **Approval card** on the ticket (when `my_action = approve_price`): scope, **Price: $X** (`my_approval.landlord_price_cents`), respond-by date, and four buttons that call `mr_landlord_decide(p_approval_id, p_decision, p_note, p_target_cents, …)`:
  - **Approve** → `approve`
  - **Reject** → `reject` (needs a reason)
  - **Ask a question** → `info_requested` (needs the question)
  - **Request lower price** → `reconsideration_requested` (needs a target in dollars, sent as cents, and a reason)
- After approval, show "Approved price: $X" on the ticket.
- **Report form:** pick a property, optionally a unit. No priority.
- **Never sees:** the technician's price, cost lines, margin or profit.

**Technician** (phone-first)
- **Home:** **Today** (visits today, with Start or Complete buttons); **Quote requests**; **Active jobs** (assigned and not closed).
- **Quote requests** come from `supabase.rpc('list_my_offers')`. It returns the tickets offered to this technician that nobody is assigned to yet, newest first, each as `{request_id, request_number, title, description, category, priority, work_stage, row_version, location, permission_to_enter, address, area_label, created_at, my_action, quote_status}`. `quote_status` is `needed` (show **Send quote**) or `sent` (show "Quote sent, waiting on office").
- **Ticket page before assignment:** an offered technician can't read the `MaintenanceRequests` row yet. Load the details with `supabase.rpc('list_my_offers', { p_request_id: id })` (an array with one item, or empty if it's no longer offered to them), plus `get_request_workflow(id)` and the ticket's photos (`MaintenanceRequestPhotos`, which they can read). Once they're assigned, use the normal ticket page. The address is shown so they can go and inspect; there is no tenant name or contact until assignment.
- **Quote form:**
  - Lines: kind (`labor`, `materials` or `other`), description and amount, with a live total. Sent as `p_lines = [{kind, description, amount_cents}]`.
  - Also: scope of work, notes, and photos or videos (mp4, mov, webm). Upload each one the same way as ticket photos: insert the `MaintenanceRequestPhotos` row first (`storage_path = '<ticket id>/<uuid>.<ext>'`, `uploaded_by_role = 'maintenance'`), then upload the file to the `maintenance-photos` bucket at that path, then pass the row ids as `p_photo_ids`. An offered technician is allowed to do this before assignment.
  - After sending, show "Quote sent to the office" and keep a local copy so they can see what they sent.
- **Work buttons:**
  - **Start** (`mr_start_work`)
  - **Put on hold** (`mr_hold`: kind `parts`, `access` or `other`, plus a note and a follow-up date)
  - **Resume** (`mr_resume`)
  - **Mark complete** (`mr_mark_work_complete`: notes required, `p_final_lines` null, at least one after photo uploaded first)
- Warn them not to put prices in completion notes, because tenants read them.
- **Never sees:** the landlord price, margin, the landlord's decisions, or other technicians' quotes.

**Office** (ticket page): a **Next action** panel at the top whose button matches `my_action`:

| `my_action` | Form |
|---|---|
| `triage` | Priority (Low, Normal, High, Urgent) and category → `mr_triage` |
| `price_and_offer` | Technician picker from `Staff` (`active = true`). Show each technician's `services` and highlight those matching the ticket category → `mr_offer_technician` |
| `await_tech_quote` | "Waiting for {name}'s quote" and a **Change technician** link |
| `review_tech_quote` | Newest entry in `versions[]`: labor (`worker_comp_cents`), materials and attached media. **Approve** or **Reject** (needs a reason) → `mr_admin_approve_tech_quote(p_request_id, p_version_id, 'approve' or 'reject', p_reason, …)` |
| `package_landlord_quote` | Margin % (default 20%, sent as basis points, so 20% = `2000`) **or** a flat $ margin **or** an override price. Plus scope for the landlord, a note, and a respond-by date (default 48 hours). Show a live preview of tech cost, margin, landlord price and profit via `preview_maintenance_price(p_lines, p_markup_bps, p_markup_flat_cents, p_override_cents, p_request_id)` → `mr_admin_package_landlord_quote` |
| `review_landlord_response` | Show the landlord's decision, note and target price. Options: re-send with a new margin, or change technician |
| `schedule_visit` | Date, start and end (end after start, at most 24 hours apart) → `mr_schedule_visit` |
| `resolve_hold` | Hold reason. **Resume** or **Reschedule** |
| `verify_completion` | Completion notes, after photos, tenant's answer, close note → `mr_verify_and_close` |

The office ticket page also has:
- A **money panel**: every version with tech cost, materials, markup % and $, landlord price, profit, and the approval status. Office only.
- A **timeline** built from `events[]`, written as sentences.
- **Chat.**

### 4.5 Ticket chat

Use the existing comments UI and add audiences:
- **The office sends** with `mr_ticket_chat_send(p_request_id, p_audience, p_body, p_idempotency_key)`. It needs an audience picker:
  - Office only (`office`)
  - Tenant (`office_tenant`)
  - Landlord (`office_landlord`)
  - Tenant + landlord (`office_tenant_landlord`)
  - Technician (`office_worker`)
  - Everyone (`office_all_ops`)
- **Tenants, landlords and assigned technicians** keep posting through the existing comment insert. They must **not** set `audience`. Warn landlords that their messages are visible to the tenant.
- Label each message with who can see it.

### 4.6 Rules for every workflow call

- **Each call's arguments:**
  - `p_expected_version` = the ticket's latest `row_version`.
  - `p_idempotency_key` = `crypto.randomUUID()`, made once per form opening and reused on retry. Chat takes only the key.
- **After success,** refetch `get_request_workflow` and the lists.
- **Never write** to `MaintenanceRequestWorkflow`, `LandlordApprovals`, `MaintenancePriceVersions`, `MaintenanceQuoteMedia` or `MaintenanceWorkflowEvents`, or set `work_stage`, `status`, `priority` or `assigned_staff_id` directly.
- **Money:** stored in cents. Type in dollars, show as `$1,234.56`.
- **Errors:**

| Error | Show |
|---|---|
| hint `SUPERSEDED` | "Someone just updated this ticket. We've refreshed it." Keep typed input. |
| hint `INVALID_TRANSITION` | "That step isn't available any more." Refresh. |
| hint `FEATURE_OFF` | A banner; disable workflow buttons |
| code `42501` | "You don't have permission to do that." |
| code `P0002` | "This ticket isn't available." |
| code `22023` | A field error |
| code `40001` | Retry once automatically |

- **Exact function signatures** (all in the `public` schema; call them with `supabase.rpc(name, {args})`; the last two arguments of each mutation are `p_expected_version` and `p_idempotency_key`). Put typed wrappers for them in `src/client/lib/ticket-api.ts`:
  - `get_request_workflow(p_request_id bigint)` → jsonb
  - `list_my_offers(p_request_id bigint default null)` → jsonb array (technicians only)
  - `get_maintenance_workflow_v2_enabled()` → boolean
  - `mr_triage(p_request_id, p_priority text, p_category text, …)`
  - `mr_offer_technician(p_request_id, p_staff_id bigint, …)`
  - `mr_technician_submit_quote(p_request_id, p_lines jsonb, p_note text, p_photo_ids bigint[], p_scope_text text, …)`
  - `mr_admin_approve_tech_quote(p_request_id, p_version_id bigint, p_decision text, p_reason text, …)`
  - `mr_admin_package_landlord_quote(p_request_id, p_version_id bigint, p_markup_bps int, p_markup_flat_cents bigint, p_landlord_override_cents bigint, p_note text, p_scope_landlord text, p_expires_at timestamptz, …)`
  - `preview_maintenance_price(p_lines jsonb, p_markup_bps int, p_markup_flat_cents bigint, p_override_cents bigint, p_request_id bigint)` (read-only preview, no version or key)
  - `mr_landlord_decide(p_approval_id bigint, p_decision text, p_note text, p_target_cents bigint, …)`
  - `mr_schedule_visit(p_request_id, p_window_start timestamptz, p_window_end timestamptz, …)`
  - `mr_start_work(p_request_id, …)` · `mr_resume(p_request_id, …)`
  - `mr_hold(p_request_id, p_hold_kind text, p_note text, p_follow_up date, …)`
  - `mr_mark_work_complete(p_request_id, p_notes text, p_final_lines jsonb, …)`
  - `mr_verify_and_close(p_request_id, p_note text, …)`
  - `mr_ticket_chat_send(p_request_id, p_audience text, p_body text, p_idempotency_key uuid)` (no version)
  - Tenant only: `confirm_maintenance_request_fixed(p_request_id, p_fixed boolean, p_note text)` and `reopen_maintenance_request_not_fixed(p_request_id, p_note text)`
  - Every mutation returns `{request_id, row_version, work_stage, result}`.

## 5. Change 2: managing people (office)

The office must be able to **add, edit and deactivate** tenants, landlords and technicians, and keep it all in one place.

- **Rename the People hub to Users** in the menu and page title, and keep the route working. Tabs: Approvals · Tenants · Landlords · **Technicians** · Vendors · Office team.
- **Technicians tab:** list `Staff` who are technicians. Columns: name, company, phone, email, services (category chips), active. Add and edit through the existing team-member dialog, extended with **services** (multi-select from the 12 ticket categories), company, phone and **active** (a toggle, in place of delete). Show each technician's open tickets.
- **Tenants:** keep add and edit. In the dialog, add a **unit picker** (property → unit) so a tenant can be linked to a unit; today that's done only through leases. Tenant page: contact details, unit, lease dates, tickets, rent status, notes.
- **Landlords:** keep add and edit. Landlord page: contact details, properties, open tickets, approvals waiting, payment history, notes. Show a **Former landlord** tag when notes contain "FORMER LANDLORD".
- **On every list:** search, filters, sort, a count, and a CSV export button.
- **"Placeholder" tags.** Values that came from the 2023 import as placeholders get a small grey **placeholder** tag. Patterns:
  - emails ending `@example.com`
  - phones matching `555-01xx`
  - zip `00000`
  - rent, deposit or market rent of `0`
  - a `notes` line starting `DUMMY values (blank in sheet):`
- **Portal logins are separate from records.** Adding a tenant, landlord or technician only creates the record. Giving someone a login stays an explicit, separate office action. Keep it disabled on staging except for `@test.local` addresses (section 2).

## 6. Change 3: the office keeps track of everything

Rework the **Office dashboard** into a control centre:

- **Tiles** (each one clickable and filtering the list below): Needs office · Waiting on technician · Waiting on landlord · Scheduled today · On hold · Verify & close · Overdue rent · Pending approvals (accounts) · Units vacant / marketed.
- **Work queue table** with tabs: Needs office, Waiting on technician, Waiting on landlord, Scheduled / in progress, Closed, Older tickets (v1).
  - There's no queue function on staging. Select open `MaintenanceRequests`, then call `get_request_workflow` for each v2 ticket, at most 5 at a time, to get `my_action` and `waiting_on`. Cache the results and refresh after actions.
  - Columns: number, title, property / unit, category, priority, office status, next-action chip, technician, age.
  - Sort Urgent first, then oldest.
- **Activity feed:** latest ticket events, new tickets, approvals, payments and account sign-ups, newest first.
- **Calendar:** show v2 visits (the `visit` from `get_request_workflow`, or `MaintenanceVisits` where the office can read it) next to the existing calendar items.
- **Global search** in the top bar: tickets (number or title), tenants, landlords, properties, technicians.

## 7. Change 4: a Website section (marketing site)

The public website (a separate repo) reads published listings from this database. Add a **Website** item to the office menu with these tabs:

1. **Rental listings.** Move the existing Listings editor here. Keep editing, photos, preview and **Publish** exactly as they work now; they write to the listing tables the website reads (`website_listings`). Add a filter for "Marked for marketing / Published / Draft".
2. **Inquiries.** An inbox for messages sent from the website's contact and listing forms. Read them with `supabase.from('inquiries').select('*').order('created_at', { ascending: false })`; only the office can see them.
   - Columns: received, name, email, phone, kind (`general` = management inquiry, `property` = about a listing, with `listing_label`), message preview, status.
   - Filters by status and kind; a detail panel with the full message, and links to email or call.
   - **Status** is the only thing the office can change: `new`, `contacted`, `closed` or `spam`, via `update({ status })`. Every other field is read-only; the database refuses other edits.
   - Show a count of `new` inquiries on the Website menu item and on the dashboard.
3. **Site content.** Editing homepage text, services, contact details and so on **needs a new backend table, and the website changed to read it**. That doesn't exist yet. Add the tab with a short "Not available yet" note listing what it will hold, and **don't** create tables or fake storage.

## 8. Change 5: words and polish

- **Use these words:** "Ticket" (not Request or Work order) everywhere in the UI; "Users" (not People); "Technician" for `maintenance` users; "Office" for admin.
- **Every screen** needs loading, empty, error-with-retry and not-available states.
- **Layout:** works at 375px; technician screens are phone-first with big tap targets.
- **Visual style:** keep the existing design system (`components/ui`, `components/patterns`) for consistency.

## 9. The 2023 client list on staging

Staging holds Landlord Gopher's real 2023 client list:
- 67 landlords (18 former)
- 40 properties and 48 units
- 65 tenants and 48 leases

**Who can see it:** only the office; none of these people have logins. The test landlord and test tenants see only property 1.

**Placeholders:** blanks were filled with placeholders (section 5 lists the patterns). A landlord called **"Unassigned Landlord"** owns properties whose real owner is unknown; give it a warning tag.

**Hard rule:** these are real people. Never sign them up, invite them, reset their passwords, or email or notify them.

## 10. Known backend gaps on staging

Build the UI so it works once these are fixed, show a clear message for now, and **list them in your final report**:

1. **There's no site-content table** (section 7).
2. **No landlord "verify scope" step exists** in the backend. Scope review is part of office triage for now.
3. **These functions from the old docs don't exist:** `list_my_pending_approvals`, `admin_workflow_queue`, `mr_cancel`, `mr_request_info`, `mr_provide_info`, `mr_reopen`, `mr_create_offer`, `mr_worker_respond`. Don't call them, and leave out Cancel and Request-info buttons on v2 tickets.

## 11. Done means

1. `pnpm typecheck`, `pnpm test` and `pnpm build` pass, and every feature in section 3 still works. The app refuses to start against production.
2. Each test account lands on its own home and sees only its menu. `pending@test.local` sees the approval-waiting screen.
3. **A full run-through on one new ticket:**
   1. `tenant@test.local` reports "Kitchen sink leaking" (Plumbing) with a photo, with no priority field. The tenant sees **Reported**.
   2. Office: it's under **Needs office**. Triage to High, then offer to Sam Fixit (highlighted as a Plumbing match).
   3. `worker@test.local` sees it under **Quote requests**, opens it (title, description, address and the tenant's photo show), and sends a quote of labor $120 and materials $40 with one photo or video attached.
   4. Office approves the tech price and sends it at 20% margin. The preview shows **$192** to the landlord and **$32** profit.
   5. `landlord@test.local` sees **Needs your approval: $192** on Home, never $120, $40 or 20%, and approves.
   6. Office schedules tomorrow 9–11 am. The tenant sees **Visit scheduled** with the window and no money anywhere.
   7. The worker starts the job, then completes it with notes and an after photo.
   8. The tenant sees **Done: please confirm** and taps **Yes, it's fixed**.
   9. Office verifies and closes. Every role sees **Closed**.
4. Chat: an office message to "Tenant" is seen only by the tenant; one to "Landlord" only by the landlord.
5. Opening the same ticket in two tabs and acting in both shows the "Someone just updated this ticket" message.
6. Users: the office adds a technician with services, edits a tenant and links them to a unit, edits a landlord, and deactivates a technician. Placeholder values show tags. **No email or invite is sent.**
7. The dashboard tiles and queue match the tickets. Global search finds a tenant from the 2023 list.
8. Website: the listings editor still publishes; Inquiries lists website messages and the office can mark one **contacted**; Site content shows its "not available yet" note.
9. **Final report:** what you changed, any backend refusal with its exact error text, and which section 10 gaps you hit.
