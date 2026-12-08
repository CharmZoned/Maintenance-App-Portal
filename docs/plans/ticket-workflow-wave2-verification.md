# Ticket workflow Wave 2 — verification report (Agent 6)

**Date:** 2026-12-08 (America/New_York)  
**Branch:** `cursor/ticket-workflow-wave2-bbc2`  
**Server switch:** `maintenance_workflow_v2_enabled` remains **`false`** on staging/production. Do **not** flip production. Staging soak is gated on this report + Replit click-through after migrations land on staging.

## Scope covered

| Path | Evidence |
|------|----------|
| Flag off → mutations refuse `FEATURE_OFF` | `tests/workflows/wf7-ticket-v2-lifecycle.test.ts` |
| Tenant cannot set priority (`Urgent` → forced `Normal`) | same + Vite intake always submits `normal` |
| Happy path (admin / worker / landlord / tenant): triage → tech quote → admin approve → package (admin margin) → landlord approve → schedule → start → complete → verify-close | WF7 happy path |
| Money non-leakage: tenant `get_request_workflow` has no amounts | WF7 asserts no `price_cents` / markup / versions |
| Ticket chat audiences (tenant vs landlord vs worker) | WF7 chat audience test |
| Document defaults + worker denied lease/invoice | WF7 document test; R5 still green |
| Landlord “emergency” is a triage note only (priority stays Normal) | `landlord-report-issue-page.test.ts` |
| Replit Ticket UI scaffold typecheck/build | `replit-ticket-ui` (`npm run typecheck`, `npm run build`) |

## Commands run (local emulator)

```bash
npx vitest run --project db \
  tests/workflows/wf7-ticket-v2-lifecycle.test.ts \
  tests/requirements/w1-schema.test.ts \
  tests/requirements/r5-property-documents.test.ts \
  tests/requirements/w0-hardening.test.ts \
  tests/requirements/r4-maintenance-requests.test.ts \
  tests/requirements/r6-inbox-and-bell.test.ts \
  tests/requirements/r7-permissions.test.ts \
  tests/catalogue/money-guards.test.ts
# → 261 passed (CI failure set + Wave 2 coverage)

npx vitest run src/client/components/maintenance/landlord-report-issue-page.test.ts
# → 7 passed

cd replit-ticket-ui && npm run typecheck && npm run build
# → ok
```

**CI fix (follow-up):** Restored W0 D6 legacy comment SELECT when `audience` is NULL (landlords/workers no longer see office-only internal notes); listed `MaintenanceQuoteMedia` in the money catalogue with admin-only SELECT; R4 expects tenant emergency → Normal.

## Flag decision (orchestrator)

1. Merge Wave 2 migrations/RPCs/tests + Replit scaffold to `staging` with **flag still false**.
2. Apply migrations on staging Supabase; keep `Settings.maintenance_workflow_v2_enabled = false` until Replit four-role click-through against a temporary flag-on seed/reset env.
3. After soak: optional staging flag-on for operator rehearsal only.
4. Production: non-v2 schema catch-up may ship with flag **false**; enable v2 in a later release after staging proof.

## Out of scope (unchanged)

Stripe/ACH, Finance Wave 3, full Vite portal replacement, App Store apps, renaming `MaintenanceRequests` → Ticket in the DB.
