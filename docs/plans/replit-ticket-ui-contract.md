# Replit Ticket UI ↔ Supabase contract

**Status:** Frozen with Wave 2 RPC Amendment 1 (2026-12-08).  
**Parent:** [`maintenance-workflow-v2-rpc-contract.md`](./maintenance-workflow-v2-rpc-contract.md), [`maintenance-workflow-v2.md`](./maintenance-workflow-v2.md) §22.  
**Git lineage for backend:** implement on `staging` via feature branches `cursor/*-bbc2` (do **not** merge conflicted `claude/sweet-planck-ckopqu` wholesale; prefer fresh slices or `claude/trusting-babbage-a4ebdb` ideas only after rebase).

## Environment

| Variable | Purpose |
|----------|---------|
| `VITE_SUPABASE_URL` | Staging or local emulator URL |
| `VITE_SUPABASE_ANON_KEY` | Anon key (JWT role `authenticated` after sign-in) |
| `VITE_APP_ENV` | `staging` \| `local` — never point Replit at production until soak |

Auth: Supabase Auth email/password (same project as the Vite portal). Role and link ids come from JWT claims via `custom_access_token_hook` / `user_roles`.

## Server switch

- Read `Settings.maintenance_workflow_v2_enabled` (or call a v2 mutation and treat `FEATURE_OFF` as “hide v2 actions”).
- When off: show legacy messaging or disable Ticket workflow actions; do not invent client-side stage changes.
- When on: every Ticket workflow write goes through the RPCs below.

## RPC surface (Ticket lifecycle)

| Step | RPC | Role |
|------|-----|------|
| Create ticket | Existing insert RLS / `mr_create_request` when present; else PostgREST insert with no priority from non-admin | tenant/landlord/admin |
| Triage + priority | `mr_triage` (priority title-case `Low\|Normal\|High\|Urgent`) | admin |
| Offer technician | `mr_offer_technician` (sets `workflow.offered_staff_id`) | admin |
| Flag probe | `get_maintenance_workflow_v2_enabled` | any authenticated |
| Technician quote | `mr_technician_submit_quote` | assigned or offered maintenance |
| Admin approve tech price | `mr_admin_approve_tech_quote` | admin |
| Admin package landlord quote (margin) | `mr_admin_package_landlord_quote` | admin |
| Landlord decide | `mr_landlord_decide` (`approve` / `reject` / `info_requested` / `reconsideration_requested`; UI may map ask→info_requested, reconsider→reconsideration_requested) | landlord |
| Schedule | `mr_schedule_visit` | admin |
| Start / hold / resume | `mr_start_work` / `mr_hold` / `mr_resume` | worker or admin |
| Complete | `mr_mark_work_complete` | worker |
| Verify + close | `mr_verify_and_close` | admin |
| Read model | `get_request_workflow` | any entitled party |
| Ticket chat send | `mr_ticket_chat_send` | admin (+ participants per audience) |
| Document upload | existing document RPCs/paths with type defaults | role-gated |

Every mutation: `p_expected_version` + `p_idempotency_key`. On success refetch `get_request_workflow`.

## Copy

- UI noun: **Ticket** (not Request).
- Directory hub: prefer **Users** (pending final nav merge).
- Never show money amounts to tenants.
- Landlord sees landlord price only after package is sent.

## Media

- Quote media: photos + video MIME allowed on quote-linked storage (see Wave 2 migrations).
- Landlord package auto-copies technician quote media references.

## Reference scaffold

Portable client helpers and screen stubs live under [`replit-ticket-ui/`](../../replit-ticket-ui/) in this repo for copy into Replit.

## Build prompt and client backlog

- [`replit-build-prompt.md`](./replit-build-prompt.md): paste-ready Replit Agent prompt for the four role workspaces, the Ticket workflow, the admin All Tickets board and the Workflow Check.
- [`client-review-replit-backlog.md`](./client-review-replit-backlog.md): client staging-review notes (December 2026) to build in the Replit UI, with the backend each one needs.
