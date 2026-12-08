# Replit prompt — Ticket UI on staging

Paste everything below the line into Replit Agent. Before you do, add the three Secrets listed under "Setup".

---

## What you're building

A web app for the **Ticket** workflow of Landlord Gopher, a property-maintenance company. Four kinds of user sign in: **admin** (office staff), **tenant**, **landlord** and **maintenance** (technicians). A ticket moves through these steps:

create → admin triage → admin offers technician → technician quote → admin approves tech price → admin packages landlord quote (adds margin) → landlord decides → admin schedules → technician starts / holds / resumes / completes → admin verifies and closes. Ticket chat runs alongside.

Start from the existing scaffold: the `replit-ticket-ui/` folder of the `charmzoned/maintenance-app-portal` GitHub repo (branch `staging`). It is Vite + React + TypeScript + `@supabase/supabase-js`. It already has typed wrappers for every workflow RPC in `src/lib/ticket-api.ts`, and one screen per step in `src/screens/`. Today those screens make you type raw ids and then print JSON. Your job is to turn them into a real, usable UI.

Read these before you write code:
- `replit-ticket-ui/README.md`
- `docs/plans/replit-ticket-ui-contract.md` (RPC list, rules)
- `docs/plans/maintenance-workflow-v2-rpc-contract.md` (exact RPC signatures, error codes, return shapes)

## The backend is Supabase staging, and it is the source of truth

- All business rules live in Supabase: stage transitions, who can see money, who can do what. They are enforced by SECURITY DEFINER RPCs and row-level security. The client must **not** re-implement them, and must never work around a refusal.
- Every workflow write goes through an `mr_*` RPC. Never insert into or update `MaintenanceRequestWorkflow`, `LandlordApprovals`, `MaintenanceWorkflowEvents`, `MaintenanceQuoteMedia` or the workflow columns of `MaintenanceRequests` directly.
- The workflow switch (`Settings.maintenance_workflow_v2_enabled`) is **on** in staging. Still keep the scaffold's handling: if any RPC returns `FEATURE_OFF`, disable workflow actions and show a banner.
- Use only the anon/publishable key. Never ask for, store or use a service-role key. Never run SQL or migrations, and never change `Settings`.

## Setup

Replit Secrets:

| Secret | Value |
|---|---|
| `VITE_SUPABASE_URL` | `https://gzwcegtwzzhtstgzphaw.supabase.co` |
| `VITE_SUPABASE_ANON_KEY` | `sb_publishable_i6wWPz9S31CAAXqhF0ymmQ_wVQsJHBv` (public browser key, safe to share) |
| `VITE_APP_ENV` | `staging` |

**Production guard (required):** the production project ref is `bgjkjtfgrfiszbzatriq`. In `src/lib/supabase.ts`, if `VITE_SUPABASE_URL` contains that ref, or if `VITE_APP_ENV` is not `staging` or `local`, render a full-screen "Wrong environment" error and never create the client. Show a small "STAGING" badge in the header at all times.

## Auth and roles — fix this first

Users sign in with Supabase email + password. A custom access-token hook adds these claims at the **top level of the JWT**:

- `user_role`: one of `admin`, `landlord`, `tenant`, `maintenance`
- `landlord_id`, `tenant_id`, `staff_id`: numbers or null

The scaffold's `roleFromUser()` reads `user.app_metadata`, so it finds nothing and every user comes out as "unknown" and sees every screen.

Replace it with a helper that decodes `session.access_token` (base64url-decode the payload) and returns `{ role, landlordId, tenantId, staffId }`. Re-read it on every `onAuthStateChange`, including `TOKEN_REFRESHED`. Remove the `role === 'unknown'` fallback that shows all screens: an unknown role sees only a "Your account has no role yet — contact the office" message. Note that technicians are `maintenance`, not `worker`.

Test logins already exist in staging. The owner will give you their passwords. **Don't create new accounts.**

| Email | Role | Linked to |
|---|---|---|
| `admin@test.local` | admin | — |
| `tenant@test.local` | tenant | tenant 1 (unit 1, property 1) |
| `tenant2@test.local` | tenant | tenant 2 (unit 2, property 1) |
| `landlord@test.local` | landlord | landlord 1 (owns property 1) |
| `worker@test.local` | maintenance | staff 1 (Sam Fixit) |
| `worker2@test.local` | maintenance | staff 2 (Riley Wrench) |

## Data in staging

Besides the test records above, staging holds Landlord Gopher's real 2023 client list:

- 67 landlords (18 marked "FORMER LANDLORD" in notes)
- 40 properties and 48 units (mostly in Baltimore, MD)
- 65 tenants and 48 active leases

What a signed-in user sees is decided by row-level security. Just query, and don't filter for permissions in the client:

- **Admin** sees everything, including all imported records.
- **The test landlord and test tenants** see only their own test property. None of the imported people have logins.

Imported records follow some conventions:

- Placeholders fill blanks in the original sheet: emails ending `@example.com`, phones `xxx-555-01xx`, zip `00000`, rent / deposit / market rent `0`. The record's `notes` include a line starting `DUMMY values (blank in sheet):` that lists them.
- A landlord named "Unassigned Landlord" owns properties whose owner is unknown.
- In admin views, show a small "placeholder" tag next to any value that matches these patterns. Show `notes` in detail views, preserving line breaks.

**Hard rule:** these are real people with real email addresses. The app must never sign them up, invite them, send them password resets, or email them in any way. Don't add any "invite user" feature.

## What to build

### 1. Shell

- Sign-in page, then a role-based layout with a left nav. Each role sees only its screens:
  - **Admin:** Tickets, Triage, Tech quote review, Landlord package, Schedule, Verify & close, Chat, Directory
  - **Maintenance:** My jobs, Submit quote, Work
  - **Landlord:** My tickets, Approvals
  - **Tenant:** My tickets, New ticket
- Clean, responsive design that works on a phone, since technicians use phones. Use the UI noun **Ticket** everywhere, never "Request".

### 2. Ticket lists, with no raw-id inputs anywhere

- Load tickets with `supabase.from('MaintenanceRequests').select(...)`. Useful columns: `id, request_number, title, description, category, priority, status, work_stage, row_version, unit_id, property_id, assigned_staff_id, created_at, scheduled_for`. Join `Units(unit_label)` and `Properties(street_address, city)` where RLS allows.
- Filters by `work_stage`, priority and property, plus a search box. Clicking a row opens the ticket detail.

### 3. Ticket detail, the main screen

- Call `get_request_workflow(p_request_id)` and render it as a readable timeline: stage, offers, quote versions, approvals, schedule and events. Don't dump JSON. Keep a collapsible "raw" panel for admins only.
- Show only the **actions the current role can take at the current stage**, as buttons that open forms. Each form calls the matching wrapper in `ticket-api.ts`.
- For mutations, pass `expectedVersion` = the ticket's current `row_version` from the latest read, and a fresh `crypto.randomUUID()` idempotency key per submit. Reuse the same key if the user retries after a network error.
- After every successful mutation, refetch `get_request_workflow` and the list.
- Error handling:
  - Version conflict or stale version: say "This ticket changed — refreshed", refetch, and keep the user's form input.
  - `FEATURE_OFF`: show the banner.
  - Permission or stage errors: show the server message in plain words.

### 4. Pickers instead of ids

- **Create ticket.** Tenants: their own unit is chosen automatically. Landlords: pick from their properties and units. Admin: searchable property → unit picker over everything. Non-admins **never** see a priority field.
- **Offer technician:** pick from `Staff`.
- **Approvals:** the landlord picks from their pending approvals, not an approval id.
- **Quote versions:** pick from the versions shown in the workflow read model.

### 5. Money rules, which the server also enforces

- Never show money to tenants.
- A landlord sees only the landlord price, and only after the admin has sent the package.
- A technician sees only their own quote and pay.
- Admin sets margin as `markup_bps` (show it as a percent and convert), with an optional flat amount or override.
- Enter money as dollars and send cents.

### 6. Technician quote and work

- Quote line editor (kind, description, amount), scope text and notes.
- Attach photos and videos through the existing quote-media storage path described in the RPC contract, then pass their ids.
- Work screen: start / hold (parts, access or other, plus a follow-up date) / resume / mark complete with notes.

### 7. Chat

- Ticket chat via `mr_ticket_chat_send` with an audience picker. Valid audiences: `office`, `office_tenant`, `office_landlord`, `office_tenant_landlord`, `office_worker`, `office_all_ops`.
- Messages are read from `MaintenanceRequestComments` as RLS allows.

### 8. Directory (admin only, read-only)

- Searchable tabs for Landlords, Properties (with units and current tenants) and Tenants.
- Detail views show notes and placeholder tags.
- **No editing** in this version.

## Done means

1. `npm run typecheck` and `npm run build` pass. The app refuses to start against the production URL.
2. Each test account sees only its role's nav, and the header shows the correct role.
3. A full click-through completes on one new ticket:
   - `tenant@test.local` creates a ticket on unit 1.
   - `admin@test.local` triages it and offers it to Sam Fixit.
   - `worker@test.local` submits a quote with one photo.
   - Admin approves it and packages it at 20% margin.
   - `landlord@test.local` sees the landlord price, but not the technician price, and approves.
   - Admin schedules it. The worker starts, then completes.
   - Admin verifies and closes.
   - At every step, the tenant view shows no money.
4. Admin can browse the imported landlords, properties and tenants, and placeholder values are tagged.
5. A deliberate stale-version submit (two tabs) shows the "changed — refreshed" message instead of a crash.

When finished, list any RPC that refused a step you expected to work, with the exact error text, instead of working around it.
