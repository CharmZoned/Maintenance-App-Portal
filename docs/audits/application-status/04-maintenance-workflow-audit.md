# 04 — Maintenance Workflow Gap Analysis

**Assessment date:** 2026-12-08 (America/New_York)  
**Inspected:** `staging` @ `1ef937c` · staging DB `gzwcegtwzzhtstgzphaw` · flag `maintenance_workflow_v2_enabled=false`  
**Verdict:** Desired 10-step lifecycle is **not** end-to-end operational. Legacy 5-status path **is**.

---

## D. Step-by-step comparison

| Workflow Step | Responsible Role | Expected Behavior | Actual Implementation | Status | Gap | Recommended Action |
|---------------|------------------|-------------------|----------------------|--------|-----|-------------------|
| 1. Submit request | Tenant, Landlord, or Admin | Create request for property/unit with details, category, priority, photos, access notes | Tenant dialog → `submitTenantMaintenanceRequest`; landlord `/maintenance/new` → `submitLandlordMaintenanceRequest`; admin create dialog → `createWorkOrder`. Status → DB `Open` (UI “New”). RLS enforces unit/property ownership. | **Complete** | No post-submit “Pending Landlord Verification” stage | Keep; decide if scope verify is required |
| 2. Landlord verify scope | Landlord | Review, approve/reject scope, request info | Landlord request page is **read + comments**. Landlords **cannot UPDATE** requests (`can_update_maintenance_request` = admin or assigned worker). | **Not Started** | Enforced verification missing | Product decision; if required, add gate (v2 or interim) |
| 3. Assign worker | Admin | Assign / reassign / communicate | Assign dialog sets assignee (+ usually schedule). Worker price **required** before assign (migration `20261202202344`). Pool offer RPCs exist; client self-claim **flagged off**. | **Complete** (launch path) | No distinct “Pending Worker Assignment”; assign often merges with schedule | Keep; enable self-claim only with intentional UX |
| 4. Pricing agreement | Maintenance Worker | Propose / negotiate / agree price | **Admin** sets worker + landlord prices via Cost dialog. Workers **cannot** write price tables. Pool accept accepts admin-set prices. | **Partially Implemented** | Worker propose/counter missing | Wave 2 offers (`MaintenanceJobOffers`) + UI |
| 5. Landlord price approval | Landlord | Approve/reject price; block schedule until approved | Landlord may **read** landlord price. `LandlordApprovals` table exists; **no approve RPC/UI**. Admin can schedule without landlord OK on v1. | **Not Started** (live) | Approval gate missing | Wave 2 `mr_landlord_decide`; enforce before schedule |
| 6. Schedule | Admin | Set date/time; notify; reschedule | Admin sets `scheduled_for` / end; protect trigger blocks non-admins from scheduling. Visit windows in UI. | **Complete** | `MaintenanceVisits` unwired without v2 RPCs | Keep; optional visits RPC later |
| 7. Perform work | Maintenance Worker | View assignment, start, document | Worker Start → `In Progress`; hold/resume supported. | **Complete** | — | Keep |
| 8. Mark complete + evidence | Maintenance Worker | Complete with notes/photos; submit for admin verification | `CompleteJobDialog` → status **`Closed`** with required completion photo + notes. | **Partially Implemented** | Completing **closes** request; no pending-admin-verify state | Wave 2 `work_completed` ≠ `closed` |
| 9. Admin verify completion | Admin | Review evidence; approve/reject/rework | Admin can reopen / change status / delete. **No** verify gate. Worker close is final for billing heuristics. | **Not Started** | Separate verification missing | Wave 2 `mr_verify_and_close` |
| 10. Admin close | Admin | Close after verification | Collapsed into step 8. Columns `admin_closed_at/by` exist for v2 only. | **Not Started** as distinct step | — | Implement with step 9 |

---

## 4.1 Submission capabilities

| Capability | Supported? | Evidence |
|------------|------------|----------|
| Property selection | Yes | Create flows |
| Unit selection / common area | Yes | Landlord common-area; nullable `unit_id` |
| Title, description, category, priority | Yes | Request fields + CHECKs |
| Photos / attachments | Yes | Maintenance photos (caps enforced) |
| Access / enter permission | Yes | Landlord report + tenant submit fields |
| Creator identification | Yes | `submitted_by_tenant_id` / `submitted_by_landlord_id` |
| Role restrictions | Yes | RLS insert policies |
| Stakeholder notifications | Partial | Capture path; live send gated |

---

## 4.2–4.8 Deep dives (summary)

- **Landlord verification:** Informational viewing only — **not** an enforced workflow step. Landlord-created requests skip any verify concept.  
- **Assignment:** Admin-centric; reassign via update; release RPC for worker when self-claim on; acceptance of pool offers exists but flag off.  
- **Pricing:** Admin-authored dual prices on staging; history/negotiation/revision **not** on live path. Approved price change rules = v2 territory.  
- **Landlord pricing approval:** Not enforced; schedule not blocked by approval on v1.  
- **Scheduling:** Admin-only; stakeholders can view schedule fields by role visibility.  
- **Execution/completion:** Worker can start/hold/complete with evidence; completion **does** auto-close (contrary to desired step 8→9 split).  
- **Admin verification/closure:** Not tracked separately on live path.

---

## 4.9 Status lifecycle

### Live statuses (Verified)

DB: `Open` · `Scheduled` · `In Progress` · `On Hold` · `Closed`  
UI (`src/client/lib/request-status.ts`): New · Assigned · In progress · On hold · Completed  

### Desired vs actual mapping

| Desired stage | Live mapping |
|---------------|--------------|
| Submitted | `Open` / New |
| Pending Landlord Verification | **None** |
| Verified | **None** |
| Pending Worker Assignment | `Open` unassigned |
| Assigned | `Open`+assignee or `Scheduled` → UI Assigned |
| Pending Pricing Agreement | **None** |
| Pending Landlord Pricing Approval | **None** |
| Pricing Approved | **None** (admin price set is implicit) |
| Pending Scheduling | **None** |
| Scheduled | `Scheduled` |
| In Progress | `In Progress` |
| Completed — Pending Admin Verification | **None** (worker → Closed) |
| Verified Complete / Closed | `Closed` / Completed |
| On Hold | `On Hold` |
| Delayed / Rejected / Cancelled / Pricing Revision / Rework / Reopened | Mostly missing; reopen + hold exist; cancel/reject/revision absent on live |

### v2 `work_stage` (schema only, flag off)

`submitted → reviewing → authorized → scheduled → in_progress → on_hold → work_completed → closed | cancelled`  
Plus offer/approval side tables. **Not executable** without Wave 2 RPCs.

### Transition enforcement

Live writes are mostly **PostgREST `updateWorkOrder`** shaped by `private.protect_maintenance_request`. Admins largely bypass role guards. **No full transition-matrix RPC** for v1. Invalid transitions are partially prevented (e.g. non-admin schedule; worker completion photo rules) but **not** a complete desired state machine.

---

## 4.10 Exception handling

| Exception | Supported? |
|-----------|------------|
| Landlord rejection of request | **No** |
| Landlord-created request | **Yes** (skips verify) |
| Admin-created request | **Yes** |
| Worker declines assignment | **Partial** (release when self-claim on; else N/A) |
| Landlord rejects price | **No** |
| Pricing negotiation / additional costs | **No** on live; change-order tables for v2 |
| Emergency expedited approval | **No** live; v2 plan has emergency cap |
| Delays | **Partial** (On Hold + follow-up date) |
| Reschedule / cancel | Reschedule **admin yes**; cancel **no** live |
| Worker reassignment | **Yes** (admin) |
| Multiple workers | **No** (single `assigned_staff_id`) |
| Incomplete work / admin reject completion | **Partial** (reopen / tenant not-fixed) |
| Reopen closed | **Yes** (admin; tenant not-fixed RPC) |
| Unauthorized status changes | **Partial** via protect trigger + RLS |
| Concurrent updates | **Partial** (v2 `row_version`; v1 weaker) |
| Duplicate submissions | **Partial** (`client_submission_id` idempotency) |

---

## E. Workflow diagrams

### 1. Actual maintenance workflow (live / v1)

```mermaid
flowchart TB
  subgraph Tenant
    T1[Submit request]
    T2[Comment / photos]
    T3[Confirm fixed / Still a problem]
  end
  subgraph Landlord
    L1[Submit request]
    L2[View + comment only]
  end
  subgraph Admin
    A1[Create / triage]
    A2[Set worker + landlord prices]
    A3[Assign worker + schedule]
    A4[Reopen / force status / delete]
  end
  subgraph Worker
    W1[View assigned job]
    W2[Start / Hold / Resume]
    W3[Complete + photo → Closed]
  end

  T1 --> A1
  L1 --> A1
  A1 --> A2 --> A3 --> W1 --> W2 --> W3
  W3 --> T3
  T3 -->|not fixed| A3
  L2 -.-> A1
  A4 -.-> W1
```

### 2. Desired maintenance workflow

```mermaid
flowchart TB
  subgraph Tenant
    DT1[Submit]
  end
  subgraph Landlord
    DL1[Verify scope]
    DL2[Approve / reject price]
  end
  subgraph Admin
    DA1[Assign worker]
    DA2[Schedule]
    DA3[Verify completion]
    DA4[Close]
  end
  subgraph Worker
    DW1[Propose / agree price]
    DW2[Perform work]
    DW3[Complete + evidence]
  end

  DT1 --> DL1 --> DA1 --> DW1 --> DL2 --> DA2 --> DW2 --> DW3 --> DA3 --> DA4
```

### 3. Proposed status lifecycle (business stages)

```mermaid
stateDiagram-v2
  [*] --> Submitted
  Submitted --> PendingLandlordVerification
  PendingLandlordVerification --> Verified: Landlord OK
  PendingLandlordVerification --> Rejected: Landlord reject
  Verified --> PendingWorkerAssignment
  PendingWorkerAssignment --> Assigned
  Assigned --> PendingPricingAgreement
  PendingPricingAgreement --> PendingLandlordPricingApproval
  PendingLandlordPricingApproval --> PricingApproved: Approve
  PendingLandlordPricingApproval --> PricingRevisionRequired: Reject
  PricingRevisionRequired --> PendingPricingAgreement
  PricingApproved --> PendingScheduling
  PendingScheduling --> Scheduled
  Scheduled --> InProgress
  InProgress --> CompletedPendingAdminVerification
  CompletedPendingAdminVerification --> VerifiedComplete
  VerifiedComplete --> Closed
  InProgress --> OnHold
  OnHold --> InProgress
  InProgress --> ReworkRequired
  Closed --> Reopened
```

### 4. Approval, rejection, pricing revision, and rework paths

```mermaid
flowchart LR
  subgraph Scope
    S1[Submitted] -->|Landlord approve| S2[Verified]
    S1 -->|Landlord reject| SX[Rejected / Closed]
  end
  subgraph Price
    P1[Worker proposal] --> P2[Landlord review]
    P2 -->|Approve| P3[Pricing Approved]
    P2 -->|Reject / revise| P4[Pricing Revision Required]
    P4 --> P1
  end
  subgraph Complete
    C1[Worker complete] --> C2[Admin verify]
    C2 -->|OK| C3[Close]
    C2 -->|Rework| C4[Rework Required]
    C4 --> C1
  end
```

**Note:** Desired diagrams are **product targets**. Planned engineering v2 maps many stages into fewer `work_stage` values plus offer/approval axes (`docs/plans/maintenance-workflow-v2.md`) — prefer that architecture over creating 14 raw DB status enums.

---

## Key source anchors

| Area | Path |
|------|------|
| Status labels | `src/client/lib/request-status.ts` |
| Role visibility | `src/client/components/maintenance/request/role-visibility.ts` |
| Actions | `src/client/components/maintenance/request/use-request-actions.ts` |
| Feature flags | `src/client/lib/feature-flags.ts` |
| v2 plan / RPC contract | `docs/plans/maintenance-workflow-v2.md`, `docs/plans/maintenance-workflow-v2-rpc-contract.md` |
| Protect / W1 guards | `supabase/migrations/20261202130500_w1_legacy_guards.sql` |
| Price-before-assign | `supabase/migrations/20261202202344_require_worker_price_for_assignment.sql` |
| Lifecycle tests | `tests/workflows/wf1-maintenance-lifecycle.test.ts`, `tests/e2e/wf1-maintenance-lifecycle.spec.ts` |
