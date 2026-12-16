# Replit build prompt: four roles, Ticket workflow, admin ticket board

**How to use:** paste everything below the line into Replit Agent as the first message of a new Replit project.
- **Before pasting,** set the three secrets in Replit (see "Environment").
- **Test account passwords:** don't paste them into the chat. Type them into the app at runtime.
- **Written:** 2026-12-16 against `staging` @ `1d79b8f`.
- **If the backend changes:** recheck the RPC names and the "Known backend gaps" list against [`replit-ticket-ui-contract.md`](./replit-ticket-ui-contract.md) before reusing this prompt.

---

## What you are building

A new web app for **Landlord Gopher**, a property-maintenance company, with four kinds of users: **Admin** (the Landlord Gopher office), **Landlord**, **Tenant** and **Maintenance Technician**. This first build has three goals:

1. **Four role workspaces.** Each role signs in and lands in its own workspace, with only its own navigation and data.
2. **The Ticket workflow, end to end.** A repair Ticket moves from tenant report to office close-out. Each role sees only the action that is theirs at each step.
3. **An admin "All Tickets" board.** One page where the office sees every Ticket, which step it is in, who it is waiting on, and what to do next.

Then **prove the workflow works** with a built-in Workflow Check page and an automated end-to-end test (see "Validation").

Use React + Vite + TypeScript, Tailwind and the `@supabase/supabase-js` client. Use **pnpm**. Design freely: you have creative control over layout and navigation. It must work on a 390px phone and on a 1440px desktop.

## Hard rules (do not break these)

1. **Don't create a database.** Don't add Drizzle, Prisma, Postgres, Replit DB or any schema or migration files. The backend already exists: a Supabase project with tables, row-level security (RLS) and server functions (RPCs). It is owned by a separate GitHub repo. If you need something the backend doesn't have, **stop and add it to a "Backend needed" list**. Don't work around it in the client.
2. **All workflow changes go through the RPCs below.** Never change a ticket's status, stage, price, assignment or schedule with a direct table `update`. The database will refuse it anyway.
3. **Business rules live on the server.** Don't recompute prices, permissions or next steps in the browser. Show what `get_request_workflow` returns.
4. **Tenants never see money.** No dollar amounts anywhere on tenant screens. Landlords see only the landlord price, and only after the office sends it. Technicians see only their own pay. Don't fetch money and then hide it: render only what the server returns for that role.
5. **Only the browser-safe key.** Use `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` only. Never ask for, store or use a Supabase service-role key. Never hard-code passwords.
6. **Staging only.** Never point this app at production.
7. **Words:** call it a **Ticket** in the UI (not "request" or "work order"). Say **Sign in**. The technician's home is **My Jobs**. Priority values: **Low, Normal, High, Urgent**.

## Environment

Replit Secrets:
```
VITE_SUPABASE_URL=https://gzwcegtwzzhtstgzphaw.supabase.co
VITE_SUPABASE_ANON_KEY=<staging anon key: Supabase dashboard → staging branch → API>
VITE_APP_ENV=staging
```
- Show a small pink "STAGING" ribbon whenever `VITE_APP_ENV` is not `production`.
- In `vite.config.ts`, set `server.host = true` and `server.allowedHosts = true`. Without them, Vite blocks Replit's preview domain.

## Sign-in and roles

- **Sign in:** email and password via `supabase.auth.signInWithPassword`. Include a "Forgot password" link (`supabase.auth.resetPasswordForEmail`). Sign-up isn't needed in this build.
- **Role lookup:** after sign-in, read the role from the database, **not** from the token:
  ```ts
  supabase.from('user_roles').select('*').eq('user_id', user.id).maybeSingle()
  ```
  The row has `role` (`admin` | `landlord` | `tenant` | `maintenance`), `account_status` (`approved` | `pending` | `rejected` | `suspended`), and one link id (`landlord_id`, `tenant_id` or `staff_id`).
- **Gates:**
  - No row: "Your account isn't set up yet".
  - Not `approved`: "We're reviewing your account". This applies to pending, rejected and suspended alike; show their own text.
  - Only `approved` users enter a workspace.
- **Changing user:** on sign-out or user change, clear **all** cached data before the next user's screens render.
- **Role switcher:** in staging only (`VITE_APP_ENV !== 'production'`), a role switcher signs out and back in as another test account. Its password field is typed at runtime and never saved.

## The Ticket workflow (server contract)

New tickets on staging use the new workflow (`workflow_version = 2`). Older tickets are `workflow_version = 1`. Show those as **read-only legacy** tickets with a "Legacy ticket" badge and no workflow actions.

### Reading a ticket

`supabase.rpc('get_request_workflow', { p_request_id })` returns a role-shaped object. Always present:
- `work_stage`
- `row_version`
- `my_action`: the one thing this user should do now, or null
- `waiting_on`: `office` | `landlord` | `worker` | null
- `visit`: `{ window_start, window_end, status }` or null

Extra fields by role:
- **Admin:** `current_version_id`, `approved_version_id`, `versions[]` (with `worker_comp_cents`, `markup_bps`, `landlord_price_cents`), `approvals[]`, `events[]`
- **Landlord:** `my_approval` (`approval_id`, `status`, `landlord_price_cents`, `scope_text`, `expires_at`) and `approved_price_cents`
- **Technician:** `authorized` and `my_offer`
- **Tenant:** no money fields

For a ticket's title, description, property and unit, read the `MaintenanceRequests` table. RLS already limits rows to what each role may see. Join `Properties` (`street_address`) and `Units` (`unit_label`).

### Stages, as the user sees them

| `work_stage` | Label |
|---|---|
| `submitted` | New |
| `reviewing` | Office review |
| `authorized` | Approved |
| `scheduled` | Scheduled |
| `in_progress` | In progress |
| `on_hold` | On hold |
| `work_completed` | Awaiting office check |
| `closed` | Closed |
| `cancelled` | Cancelled |

Inside **Office review** the server distinguishes sub-steps. Use `my_action` (admin) or `waiting_on` to label them:
- Needs triage
- Pick a technician
- Waiting on technician quote
- Review technician quote
- Prepare landlord quote
- Waiting on landlord
- Landlord replied

### Actions: `my_action` → button → RPC

Every mutation needs two extra arguments:
- `p_expected_version`: the `row_version` from the latest `get_request_workflow`. It starts at **0** on a new ticket, so never default it to 1.
- `p_idempotency_key`: a new `crypto.randomUUID()` per click. Reuse the same key when retrying the same click.

After every successful mutation, refetch `get_request_workflow`. On an error whose hint is `SUPERSEDED`, show "This ticket changed. Refreshing…", then refetch. Show other errors in plain words; don't show raw codes.

| `my_action` | Who | Button | RPC and arguments |
|---|---|---|---|
| `triage` | Admin | Triage | `mr_triage({ p_request_id, p_priority: 'Low'\|'Normal'\|'High'\|'Urgent', p_category, p_expected_version, p_idempotency_key })` |
| `price_and_offer` | Admin | Choose technician | `mr_offer_technician({ p_request_id, p_staff_id, p_expected_version, p_idempotency_key })`. List technicians from `Staff`. |
| `submit_quote` | Technician | Send quote | `mr_technician_submit_quote({ p_request_id, p_lines: [{ kind: 'labor'\|'materials'\|'trip', description, amount_cents }], p_note, p_photo_ids: [], p_scope_text, p_expected_version, p_idempotency_key })` |
| `review_tech_quote` | Admin | Approve or return technician pay | `mr_admin_approve_tech_quote({ p_request_id, p_version_id: current_version_id, p_decision: 'approve'\|'reject', p_reason, p_expected_version, p_idempotency_key })` |
| `package_landlord_quote` | Admin | Prepare landlord quote | `mr_admin_package_landlord_quote({ p_request_id, p_version_id, p_markup_bps, p_markup_flat_cents: null, p_landlord_override_cents: null, p_note, p_scope_landlord, p_expires_at: null, p_expected_version, p_idempotency_key })`. Show a preview of the landlord total before sending. The default markup is 15% (`1500` bps). |
| `approve_price` | Landlord | Approve, Decline, Ask a question or Request changes | `mr_landlord_decide({ p_approval_id: my_approval.approval_id, p_decision: 'approve'\|'reject'\|'info_requested'\|'reconsideration_requested', p_note, p_target_cents: null, p_expected_version, p_idempotency_key })` |
| `schedule_visit` | Admin | Schedule visit | `mr_schedule_visit({ p_request_id, p_window_start, p_window_end, p_expected_version, p_idempotency_key })` |
| `start_work` | Technician | Start work | `mr_start_work({ p_request_id, p_expected_version, p_idempotency_key })` |
| `complete_work` | Technician | Mark complete | `mr_mark_work_complete({ p_request_id, p_notes, p_final_lines: null, p_expected_version, p_idempotency_key })` |
| `verify_completion` | Admin | Verify and close | `mr_verify_and_close({ p_request_id, p_note, p_expected_version, p_idempotency_key })` |
| (in progress) | Technician | Put on hold | `mr_hold({ p_request_id, p_hold_kind: 'parts'\|'access'\|'change_order'\|'other', p_note, p_follow_up, p_expected_version, p_idempotency_key })` |
| `resume_work` | Technician | Resume | `mr_resume({ p_request_id, p_expected_version, p_idempotency_key })` |

Notes on the table:
- **Triage categories:** `p_category` takes the same list as ticket creation (below).
- **Version ids for the admin quote steps:** both steps take the same id, the technician's quote version.
  - Review step: `p_version_id` is `current_version_id`.
  - Package step: `p_version_id` is that same technician version you just approved. Keep it from the review step, or read it from `events[]` (`event_type = 'tech_quote_approved'`, `entity_id`).
- **Hold rule:** only offer Put on hold once work has started (stage `in_progress`). Resuming a job held before it started is a known backend bug.

**Ticket chat (admin):** `mr_ticket_chat_send({ p_request_id, p_audience: 'office'|'office_tenant'|'office_landlord'|'office_tenant_landlord'|'office_worker'|'office_all_ops', p_body, p_idempotency_key })`. Show the chosen recipients before sending, and reset them when switching tickets.

### Creating a ticket

There is no create RPC yet, so insert into `MaintenanceRequests`.

**Tenant:**
```ts
{
  title,
  description,
  category,
  status: 'Open',
  property_id,
  unit_id,
  submitted_by_tenant_id: <tenant_id from user_roles>,
  permission_to_enter: boolean,
}
```
- Look up `unit_id` and `property_id` from the tenant's `Tenants` row (`unit_id`) and that unit's `property_id`.

**Landlord:** the same fields, but with:
- `submitted_by_landlord_id` set and `submitted_by_tenant_id: null`
- the landlord picks one of their properties, and a unit or "shared area" (`unit_id: null`)

**Admin:** may file for any property or unit.

**Valid categories, exact text:**
- `Plumbing`
- `Electrical`
- `Heating / AC`
- `Appliance`
- `Pest control`
- `Locks / keys / doors`
- `Windows`
- `Roof / leaks`
- `Mold / water damage`
- `Exterior / yard`
- `General repair`
- `Other`

**Priority:** never show a priority field to tenants or landlords. The server forces Normal; only Admin sets priority, at triage.

**Confirmation:** after creating, show the ticket number (`#MR-` plus the id padded to 6 digits) and a link to the ticket.

## Screens

**All roles**
- Sign in, the gates above, and an account menu with sign-out.
- **Ticket detail:**
  - title, number and stage badge
  - "Waiting on …" line
  - created date **with time** (dates and times everywhere)
  - property/unit
  - description
  - a timeline from `events` (admin) or status history
  - the single primary button for `my_action`
- Phone: the primary button sits in a sticky bottom bar.

**Tenant**
- Home: my open tickets, plus a big **Report a problem** button.
- Report a problem (phone-first): category, description, permission to enter.
- My tickets: open and closed.
- No money anywhere.

**Landlord**
- Home: tickets **awaiting your approval** first, then their other open tickets.
- Report a problem, for a unit or shared area.
- Quote approval screen: scope, landlord price, expiry, and the four decision buttons.

**Technician (My Jobs)**
- Sections: **Quote requested**, **Scheduled**, **In progress**, **On hold**, **Recently completed**.
- Job detail: entry permission and visit window.
- Quote form: labor, materials and trip lines with a running total.

**Admin**
- **All Tickets board** (the main page; spec below).
- Ticket detail with every admin action.
- Ticket chat with an audience picker.

## Admin "All Tickets" board

The office's main page:
- **Pipeline strip:** one count per stage across the top. Office review is split into its sub-steps. Clicking a count filters the table.
- **Table, one row per ticket, columns:**
  - Ticket number
  - Title
  - Property / Unit
  - Reported by (tenant, landlord or office)
  - Priority
  - Stage
  - **Waiting on** (Office / Landlord / Technician)
  - **Next step** (the admin `my_action` in words)
  - Technician
  - Created (date and time)
  - Last updated
- **Default sort:** tickets where the office must act first, then Urgent/High, then oldest.
- **Filters:** stage, waiting on, priority, property, technician, legacy vs new workflow. A search box matches ticket number, title, address and tenant name.
- **Highlighting:** the row is highlighted when `my_action` is not null (the office must act). Urgent rows show a red badge.
- **Navigation:** clicking a row opens the ticket. Back returns to the board with the filters intact; keep filters in the URL query string.

**Data:**
- Read `MaintenanceRequests` columns `id, title, priority, status, workflow_version, work_stage, row_version, created_at, property_id, unit_id, assigned_staff_id, submitted_by_tenant_id, submitted_by_landlord_id`, joined to `Properties`, `Units`, `Tenants` and `Staff` for names. Admin RLS returns all rows.
- For **Waiting on** and **Next step**, call `get_request_workflow` for the visible v2 rows: at most 50 per page, 6 in parallel.
- Page through results with `.range()`; never assume one request returns everything.
- Add "Backend needed: a list RPC that returns stage, waiting_on and my_action for many tickets in one call" to the Backend needed list.

## Validation (prove the workflow)

### 1. Workflow Check page (Admin, staging only)

The page has four email/password fields (admin, landlord, tenant, technician), filled in at runtime and never stored. It creates **four separate Supabase clients**, each with `{ auth: { persistSession: false, storageKey: '<role>-check' } }`, signs each in, and runs the scenario below. It shows a checklist with ✅/❌, the actual vs expected values, and timing for each step.

Prefix test tickets' titles with `[Workflow check]`.

The leaking-sink scenario:

| # | Actor | Action | Must be true afterwards |
|---|---|---|---|
| 1 | Tenant | Create ticket "Leaking kitchen sink", `Plumbing` | `work_stage = submitted`, `row_version = 0`. Tenant `waiting_on = office`. Admin `my_action = triage`. |
| 2 | Admin | `mr_triage` Normal / Plumbing | Stage `reviewing`. Admin `my_action = price_and_offer`. |
| 3 | Admin | `mr_offer_technician` (the technician's `staff_id`) | Admin `my_action = await_tech_quote`. Technician `my_action = submit_quote`. |
| 4 | Technician | Quote: one `labor` line, 20000 cents | Admin `my_action = review_tech_quote`. Technician's own view shows only $200. |
| 5 | Admin | Approve technician quote | Admin `my_action = package_landlord_quote`. |
| 6 | Admin | Package with `p_markup_bps: 2500` | Landlord `my_approval.landlord_price_cents = 25000`, `my_action = approve_price`. Admin `waiting_on = landlord`. |
| 7 | Landlord | Approve | Stage `authorized`. Admin `my_action = schedule_visit`. |
| 8 | Admin | Schedule a visit tomorrow 9–12 | Stage `scheduled`. Technician `my_action = start_work`. Tenant sees the visit window. |
| 9 | Technician | Start work | Stage `in_progress`. |
| 10 | Technician | Mark complete | Stage `work_completed`. Admin `my_action = verify_completion`. |
| 11 | Admin | Verify and close | Stage `closed`. Every role's `my_action` is null. |

Checks after **every** step:
- **Tenant:** the tenant's `get_request_workflow` has no key containing `cents`, `price`, `markup` or `version`.
- **Technician:** no `landlord_price_cents` and no `markup` anywhere.
- **Landlord:** no `worker_comp_cents` and no `markup` anywhere.

Negative checks:
- (a) Repeating step 7 with an old `p_expected_version` fails with `SUPERSEDED` and changes nothing.
- (b) Sending step 4 twice with the **same** idempotency key creates only one quote.
- (c) The tenant calling `mr_triage` is refused.
- (d) The landlord calling `mr_schedule_visit` is refused.
- (e) Before step 7, the admin calling `mr_schedule_visit` is refused (no approved quote).

The whole run ends with a summary of steps passed and failed, which can be copied as text.

### 2. Automated test

- Put the same scenario in a Playwright end-to-end test: `pnpm test:e2e`. It drives the **real UI** in four browser contexts (one per role). It reads credentials from environment variables (`E2E_ADMIN_EMAIL`, `E2E_ADMIN_PASSWORD`, etc.) and never from files in the repo.
- Add `pnpm typecheck`, `pnpm build` and `pnpm test` (Vitest unit tests for the stage-label and action-mapping helpers).

## Known backend gaps (don't work around; list them)

- **Missing RPCs:** there is no `mr_create_request`, `mr_cancel`, `mr_reopen` or `mr_reassign`. Hide Cancel/Reopen, and label them "Coming soon" if you show them at all.
- **Offered technicians:** a technician offered a ticket can call `get_request_workflow` on it, but can't read its title and description from `MaintenanceRequests`, and there is no "my offered jobs" list RPC.
  - For now, My Jobs → **Quote requested** lists tickets the technician can read, plus any ticket id the admin shares with them.
  - Add "Backend needed: technician offer list and ticket read" to the list.
- **Re-quoting:** don't let a technician re-quote while a landlord approval is pending (known bug).
- **Holds:** a technician can't resume a job held before it started. Only offer hold once in progress.
- **Quote video:** the upload limit is 10 MB. Allow photos only for now.

## Deliverables

1. **The running app** on staging data, with all four roles signing in.
2. **A Workflow Check run** that is all ✅, pasted as text, plus a screenshot.
3. **Screenshots** at 390px and 1440px of:
   - the admin board
   - a ticket detail for each role, on the same ticket
   - tenant Report a problem
   - landlord quote approval
   - technician quote form
4. **A `BACKEND_NEEDED.md`** listing every gap you hit.
5. **Packaging:** the project in a single folder that builds with `pnpm install && pnpm build` and has no secrets committed, so it can be copied into the GitHub repo.
