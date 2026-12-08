# Product feedback intake — 2026-12-08

**Status:** Recorded for plan alignment — **not implemented** in this change set.  
**Source:** Owner / stakeholder comments after the application-status audit.  
**Related:** [`maintenance-workflow-v2.md`](./maintenance-workflow-v2.md) §22, [`chat-hardening-plan.md`](./chat-hardening-plan.md) §3.5, [`docs/terminology/TERMINOLOGY_DECISION_REGISTER.md`](../terminology/TERMINOLOGY_DECISION_REGISTER.md) amendments, [`docs/audits/application-status/`](../audits/application-status/).

**UI delivery note (owner):** New workflow and role UIs for this program will be built in **Replit**. This portal repo remains the Supabase / RPC / RLS / migration source of truth. Replit UI must call the same SECURITY DEFINER RPCs and respect RLS; do not re-implement business rules only in the Replit client.

---

## 1. Comments → plan mapping

| # | Owner comment (paraphrased) | Existing plan / decision | Disposition | Follow-up |
|---|----------------------------|---------------------------|-------------|-----------|
| F1 | Prefer **Ticket** instead of **Request** | Terminology **D17** approved “Maintenance Request” / “My Jobs” | **Proposed reopen** of D17 (and dependent D08/D18/D27 copy that says Request) | Owner confirm: UI label only vs rename entity everywhere including DB/API docs. Recommend: UI **Ticket**; keep technical `MaintenanceRequests` table name until a deliberate rename epic. |
| F2 | Admin ticket chat should message **whoever we want** — customize participants (landlord only, tenant only, landlord+tenant, etc.) | [`chat-hardening-plan.md`](./chat-hardening-plan.md) today: `tenant_visible` vs `internal`; §2.1 already flags three-way shared thread risk; D10 audiences | **New requirement** beyond binary visibility | Add Phase “Ticket conversation audiences” (see chat plan §3.5). Needs participant sets + RLS, not only UI toggles. |
| F3 | Prefer **Users** instead of **People** | Nav hub is **People** (`people-page`); **Users** already exists as portal-accounts page (D30) | **Proposed rename** of People hub → **Users** (or merge hubs) | Owner confirm: rename People rail only, or fold Approvals/Team/Vendors under Users. Avoid colliding with D30 “Portal Accounts”. |
| F4 | Control document access: invoices/reports **landlord-only**; lease **landlord + tenant** | D15 document audience; `PropertyDocuments.visibility` (`tenant` / `staff` / `landlord`); document types (D37) | **Strengthen existing model** | Map document **type → default audience** (lease → tenant-visible; invoice/report → landlord+office). Confirm workers never see lease/financial docs (already intended). |
| F5 | Quote process: technician quote (media + notes + price) → **admin approves technician price** → admin prepares landlord quote (media auto-copies) → **margin + notes** → send to landlord for approval | v2 plan §4–§5, §21 #1 sequential worker-then-landlord; admin historically authors both prices | **Material change to pricing sequence** — recorded in v2 §22 | Confirm who adds margin (office vs landlord). Recommend: **office/admin** adds margin (matches LG merchant-of-record + markup rules). |
| F6 | Tenants must **not** set ticket priority; **admins only** | Tenant submit UI exposes priority today; v2 emergency already “admin declares” | **New intake rule** | Strip priority from tenant (and likely landlord) intake; default Normal; admin triage sets priority. |

---

## 2. Clarifications still needed (product)

| ID | Question | Why it matters | Suggested default |
|----|----------|----------------|-------------------|
| C1 | Who adds the **margin** on the landlord-facing quote — Landlord Gopher admin, or the landlord themselves? | Comment says both “landlord adds a margin” and “once **we** make our changes, the quote is sent to the landlord for approval.” | **Decided 2026-12-08:** Admin/office sets markup/margin; landlord only approves/rejects the presented price. |
| C2 | Is **Ticket** a full rename of Maintenance Request in all roles, or tenant-facing only? | D17 + open terminology PR #156 | All portal UI: **Ticket**; APIs/tables keep `MaintenanceRequest*` until rename epic. |
| C3 | Ticket chat: is the technician always in the selected audience, or can admin exclude the worker? | Participant model | Admin always in thread; worker included only when assigned and audience allows; tenant/landlord optional per send or per thread config. |
| C4 | Can landlords create tickets with a suggested urgency for admin triage, or no priority field at all on non-admin intake? | F6 | No priority control for tenant/landlord; optional free-text “how urgent does this feel?” that does **not** set `priority`. |
| C5 | Replit UI scope: replace entire portal chrome, or only new Ticket / quote / chat surfaces while legacy Vite remains? | Delivery architecture | Start with Ticket workflow + quote + chat surfaces in Replit; shared Auth/Supabase project; avoid dual-write of business rules. |

---

## 3. What it takes to ship the full 10-step Ticket flow

Owner-desired business steps (audit + F5 quote refinement):

| Step | Role | Required capability | Status on staging today | Work remaining |
|------|------|---------------------|-------------------------|----------------|
| 1 | Tenant / Landlord / Admin | Create **Ticket** (no tenant priority) | Create works; tenant can still set priority | Intake UI + DB default; Replit form |
| 2 | Landlord | Verify scope (if still required) | **Missing** | Product confirm PO-4; RPC + Replit UI *or* fold into admin triage |
| 3 | Admin | Assign technician | Works (legacy) | Keep; align with quote gates so assign/schedule cannot skip approvals |
| 4 | Technician | Submit **quote** (photos, videos, notes, price) | **Missing** as worker-authored quote | Wave 2 offer/price version from worker + media attachments; Replit technician quote UI |
| 5a | Admin | Approve / reject **technician** price | **Missing** | New admin approve-worker-comp step (extends `mr_admin_respond` / new RPC) |
| 5b | Admin | Prepare landlord quote (media copy, margin, notes) | Admin can set prices today; no media transfer pipeline | Landlord price version + media projection RPC; Replit admin quote composer |
| 5c | Landlord | Approve / reject landlord quote | **Missing** | `mr_landlord_decide` + Replit approval UI |
| 6 | Admin | Schedule after pricing approved | Schedule works but **not gated** on landlord approval (legacy) | Approval backstop already designed in v2; wire RPCs |
| 7 | Technician | Perform work | Works | Keep |
| 8 | Technician | Complete + evidence (not final close) | Completing sets **Closed** today | `work_completed` stage + RPC |
| 9 | Admin | Verify completion | **Missing** | `mr_verify_and_close` split |
| 10 | Admin | Close ticket | Collapsed into worker complete | Distinct close |

### Delivery trains (recommended)

```mermaid
flowchart TB
  subgraph Backend["This repo — Supabase"]
    B1[Wave 2 RPCs + RLS + media-on-quote]
    B2[Priority intake guards]
    B3[Ticket chat audience model]
    B4[Document type → visibility defaults]
  end
  subgraph UI["Replit — new UI"]
    U1[Ticket intake / queues]
    U2[Technician quote]
    U3[Admin quote pipeline]
    U4[Landlord approval]
    U5[Audience-aware ticket chat]
    U6[Document library with audiences]
  end
  subgraph Verify["Verification"]
    V1[Emulator RPC tests]
    V2[4-role E2E against staging]
  end
  B1 --> U2
  B1 --> U3
  B1 --> U4
  B2 --> U1
  B3 --> U5
  B4 --> U6
  U1 --> V2
  U4 --> V2
  B1 --> V1
```

### Rough build shape (not calendar estimates)

| Workstream | Complexity | Notes |
|------------|------------|-------|
| Wave 2 RPC contract amended for F5 quote sequence | **XL** | Schema mostly ready (Wave 1); writers missing; sequence differs from “admin authors both prices first” |
| Technician quote + media (incl. video) | **L** | Photos exist; **video** support is largely new (storage MIME, caps, UI) |
| Admin tech-price approval + landlord quote composer | **L** | Margin/markup already designed; media auto-copy is new glue |
| Landlord approval UI (Replit) | **M** | |
| Schedule/complete/verify-close split | **L** | Designed; not live |
| Ticket chat custom audiences | **L** | New data model beyond `tenant_visible`/`internal` |
| Document type defaults | **S–M** | Mostly policy + upload defaults |
| Terminology Ticket / Users | **M** copy across Replit + portal; DB rename optional later |
| Staging→prod migration catch-up | **L** | Still required so production can run any of this |
| E2E four-role proof | **M** | |

**Bottom line:** Backend foundation (Wave 1 tables + guards) is largely on staging with the flag off. The **full 10-step flow still needs Wave 2 RPCs (amended for F5), Replit UIs for every new human step, chat/document rule work, intake priority change, and a deliberate production migration release.** Flipping `maintenance_workflow_v2_enabled` alone is not enough.

---

## 4. Plan files updated by this intake

| File | Change |
|------|--------|
| This file | Source intake + 10-step cost picture |
| `maintenance-workflow-v2.md` §22 | F5 quote sequence, F6 priority, Replit UI, decision amendments |
| `chat-hardening-plan.md` §3.5 | F2 audience-custom ticket chat |
| `TERMINOLOGY_DECISION_REGISTER.md` | F1 Ticket, F3 Users — pending amendments |
| `docs/audits/application-status/12-product-owner-decisions.md` | Mirror new PO items |
| `docs/audits/application-status/11-prioritized-backlog-roadmap.md` | Replit + F5 epic notes |

Implementation code is **out of scope** for this commit unless separately approved.
