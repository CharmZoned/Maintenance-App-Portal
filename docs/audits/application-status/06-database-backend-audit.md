# 06 — Database and Backend Assessment

**Assessment date:** 2026-12-08 (America/New_York)  
**Repo migrations:** **117** files under `supabase/migrations/` on `staging` @ `1ef937c`  
**Method:** Supabase MCP `list_migrations` / `list_branches` / `list_edge_functions` / read-only Settings SQL; repo migration review; no DDL writes.

---

## Environment consistency

| Target | Ref | Migrations applied | Last version | Status |
|--------|-----|--------------------|--------------|--------|
| Git `staging` | — | 117 files | `20261202210000_website_listing_publishing` | Source of truth for intended schema |
| Supabase **staging** branch | `gzwcegtwzzhtstgzphaw` | **117** | `20261202210000` | **Verified aligned** with repo; `ACTIVE_HEALTHY`; persistent; git branch `staging` |
| Supabase **production** | `bgjkjtfgrfiszbzatriq` | **59** | `20261117090700_tenant_payments_review_fixes` | **Verified drift** — missing worker pool, W0/W1, notifications, office contact, listings publish, etc. |

**Branches (Verified):** production default `main` + staging `gzwcegtwzzhtstgzphaw`.

**Settings (staging, Verified):** only `maintenance_workflow_v2_enabled = false` matched workflow keys queried.

---

## Auth and roles

| Piece | Notes |
|-------|-------|
| Enum `app_role` | `admin`, `landlord`, `tenant`, `maintenance` |
| `user_roles` | Role + `account_status` + link ids |
| Helpers | `private.current_role()`, `is_admin()`, ownership helpers require approved |
| JWT | `custom_access_token_hook` injects role + link claims |
| No `profiles` table | People rows in Landlords / private.tenants / Staff |

---

## Schema domains (staging)

### Portfolio
`Landlords`, `Properties`, `Units`, `Staff`, `Leases`, `LeaseTenants`, `Vendors` (deprecated), `Applications`, `Settings`, `OfficeContact`

### Maintenance (legacy + shared)
`MaintenanceRequests`, photos, comments, status history, staff notes, `MaintenanceRequestWorkerPrices`, `MaintenanceRequestLandlordPrices`, thread reads

### Maintenance Wave 1 (staging; flag off)
`MarkupRules`, `MaintenancePriceVersions`, `MaintenancePriceLines`, `MaintenanceJobOffers`, `MaintenanceOfferEvents`, `LandlordApprovals`, `MaintenanceChangeOrders`, `MaintenanceVisits`, `MaintenanceRequestWorkflow`, `MaintenanceWorkflowEvents`, `private.rpc_idempotency`  
Request columns: `workflow_version`, `work_stage`, `hold_kind`, `cancel_code`, `admin_closed_at/by`, `cancelled_at`, `row_version`

### Messaging / docs / payments / notifications / intake
Office messages + reads; PropertyDocuments + listing tables; RentCharges/Payments/intents/receipts/Zelle instructions; notification prefs/activity/reads + private delivery pipeline; `inquiries*` (RLS on, no policies — service role website)

### Storage buckets (staging)
`maintenance-photos`, `property-documents`, `payment-receipts`, `listing-photos`, `listing-drafts` — private, path-bound policies

---

## Maintenance data model vs desired lifecycle

| Capability | Support on staging |
|------------|-------------------|
| Creator + role | **Yes** |
| Property / unit | **Yes** |
| Landlord verification | **Schema only** (`LandlordApprovals`); no live RPC |
| Worker assignment | **Yes** (legacy assignee + pool RPCs) |
| Pricing proposals / revisions | **Schema**; mutations planned Wave 2 |
| Worker price acceptance | Legacy pool accept; v2 respond RPC **missing** |
| Landlord price approval | **Schema**; RPC **missing** |
| Schedule | Legacy columns **yes**; visits table unwired |
| Execution history | Status history **yes**; workflow events unwired |
| Completion evidence | Photos + protect rules **yes** |
| Admin verification / closure | Columns for v2; live worker closes |
| Status transition history | **Yes** (`MaintenanceRequestStatusHistory`) |
| Role-based communications | Comments visibility + office messages **yes** |

**Critical gap (Verified):** Wave 2 RPC contract functions (`get_request_workflow`, `mr_triage`, `mr_create_offer`, `mr_worker_respond`, `mr_landlord_decide`, `mr_schedule_visit`, `mr_mark_work_complete`, `mr_verify_and_close`, …) are **not** present as `CREATE FUNCTION` in `supabase/migrations/` on staging. Flipping the flag alone does **not** enable the desired workflow.

---

## Edge functions

| Function | Staging | Production | Notes |
|----------|---------|------------|-------|
| `dispatch-notifications` | ACTIVE | None listed on prod project tools earlier | `verify_jwt=false` + worker secret |
| `notification-provider-webhook` | ACTIVE | None | Provider HMAC |
| `create-payment-intent` / `stripe-webhook` / `generate-payment-receipt` | On hold in config | Not deployed | Stripe cycle deferred |

**API pattern:** Vite SPA → Supabase JS (PostgREST `.from()` / `.rpc()` / storage). **No** Vercel API routes (`vercel.json` SPA rewrite only).

---

## Integrity, audit, notifications

- FKs and CHECKs on statuses/categories/photos present in migrations  
- Status history via triggers  
- Payment ledger RPC-only writes; soft-delete / archive patterns for sensitive ops  
- Notification triple fence (channel config + DB kill switches + env mode) — defaults favor capture-only  

---

## Security assessment (backend)

| Severity | Finding | Evidence |
|----------|---------|----------|
| High | Production ↔ staging schema lag | list_migrations |
| High | Wave 2 incomplete (SELECT-only approval/price tables without writers) | migrations + policies |
| Medium | Large surface of SECURITY DEFINER RPCs | advisors + grants |
| Medium | Notification workers without JWT | shared secret mitigation |
| Low | MFA advisor; Stripe undeployed; deprecated Vendors | docs/advisors |

Positive controls listed in permissions doc and Agent 3 findings.

---

## Architectural limitations

1. v1 lifecycle is **trigger-guarded updates**, not a declarative transition matrix.  
2. Desired business stages should map to v2 `work_stage` + offer/approval entities — **avoid** inventing 14 CHECK statuses without need.  
3. Production cannot safely run current staging portal features that depend on dual prices, pool RPCs, or W1 tables until migrations are released.  
4. Unmerged Wave 2 branch work may diverge from frozen RPC contract — reconcile before merge.
