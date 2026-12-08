# 11 — Prioritized Backlog and Release Roadmap

**Assessment date:** 2026-12-08 (America/New_York)  
**Rule:** Avoid duplicating existing GitHub issues (Issues disabled). Align with `docs/deferred-work.md` and plans; do not invent parallel trackers.

Priority: **P0** Critical · **P1** High · **P2** Medium · **P3** Low  
Complexity: **S** · **M** · **L** · **XL**

---

## J. Recommended epics and backlog

### Epic A — Merge hygiene (P2, parallel-safe)

| Title | Description | Justification | Acceptance criteria | Components | Deps | Complexity | Priority | Related | Milestone |
|-------|-------------|---------------|---------------------|------------|------|------------|----------|---------|-----------|
| Merge terminology #155 | Land approved copy on staging | Consistency | CI green; merged to staging | Portal copy | — | S | P2 | #155 | M0 |
| Land dictionary #156 | Finish pending dictionary rows | Completes terminology program | Retargeted to staging; CI; merged | Docs + copy | #155 | M | P2 | #156 | M0 |

### Epic B — Production truth & catch-up (P0)

| Title | Description | Justification | Acceptance criteria | Components | Deps | Complexity | Priority | Related | Milestone |
|-------|-------------|---------------|---------------------|------------|------|------------|----------|---------|-----------|
| Inventory staging-only migrations | List every migration after `20261117090700` with risk notes | Safe promote | Written inventory reviewed by owner | Supabase | — | M | P0 | schema-migrations | M1 |
| Release PR staging→main (non-v2) | Promote backlog with v2 flag false | Prod/staging drift | Release template filled; CI; migrations applied; smoke | Git, DB, Vercel | Inventory | L | P0 | ADR-0001/0004 | M1 |
| Hosting/DNS cutover checklist | Complete BUILD_PLAN Phase 3–4 owner steps | Real URLs | Staging+prod hostnames live; portal env set | Vercel, DNS | Owner O7–O9 | M | P0 | BUILD_PLAN | M1 |

### Epic C — Desired Ticket lifecycle (P0/P1)

Amended by owner feedback 2026-12-08 ([`product-feedback-2026-12-08.md`](../../plans/product-feedback-2026-12-08.md), v2 §22): technician quote → admin tech-price approve → admin landlord package (margin + media) → landlord approve; tenant cannot set priority; **Replit** owns new workflow UI.

| Title | Description | Justification | Acceptance criteria | Components | Deps | Complexity | Priority | Related | Milestone |
|-------|-------------|---------------|---------------------|------------|------|------------|----------|---------|-----------|
| Reconcile Wave 2 branch lineage | Choose trusting-babbage vs rebase sweet-planck | Avoid conflict tax | Single base branch; conflict plan | Git | Terminology merged | M | P1 | #122/#135 | M2 |
| Amend RPC contract for F5 quote sequence | Technician-originated quote + admin tech approve + landlord package | Matches owner payment process | Contract reviewed; procedures named | docs + Supabase | PO-21/PO-22 | M | P0* | v2 §22 | M2 |
| Implement Wave 2 RPCs | Per amended contract | Enable state machine | Functions + RLS + emulator tests | Supabase | Contract | XL | P0* | v2 RPC contract | M2 |
| Replit Ticket / quote / approval UIs | Technician quote, admin pipeline, landlord approve, verify-close | Owner: new UI in Replit | 4-role click-through on staging | Replit + RPC | RPCs | XL | P0* | feedback intake | M2 |
| Intake: admin-only priority | Strip tenant/landlord priority controls | Feedback F6 | Non-admin cannot write priority | Intake + RLS | — | S | P1 | F6 | M2 |
| E2E desired lifecycle | 4-role path (Replit or harness) | Prevent regressions | Spec green | tests | UIs | M | P1 | — | M2 |
| Staging flag enablement | Turn on v2 behind controls | Controlled rollout | Flag on staging; kill switch documented | Settings | E2E | S | P1 | — | M3 |

\*P0 if launch requires desired workflow; else P1 behind legacy MVP release.

### Epic C2 — Ticket chat audiences + document defaults (P1)

| Title | Description | Priority | Related |
|-------|-------------|----------|---------|
| Ticket chat custom audiences | Admin-selectable landlord/tenant/worker sets with RLS | P1 | chat plan Phase 5 |
| Document type → visibility defaults | Lease vs invoice/report audiences | P1 | F4 / D15 |
| Terminology Ticket + Users | Apply A41/A42 after owner confirm | P2 | terminology register |

### Epic D — Demo honesty & UX stubs (P1/P2)

| Title | Description | Justification | Acceptance criteria | Components | Deps | Complexity | Priority | Related | Milestone |
|-------|-------------|---------------|---------------------|------------|------|------------|----------|---------|-----------|
| Hide or label disabled pay CTAs | Prevent false demo | Trust | Tenant pay clearly unavailable | Tenant payments | — | S | P1 | overlays | M0 |
| Admin new conversation | Implement or remove | Incomplete UX | Thread create works or CTA gone | Messages | — | M | P2 | chat plan | M3 |
| README status sync | Align README with live statuses | Doc drift | README matches request-status | docs | — | S | P3 | README | M0 |

### Epic E — Deferred cycles (P3 / later train)

| Title | Priority | Notes |
|-------|----------|-------|
| Stripe/ACH payments cycle | P3 (until payments milestone) | Plan exists (#149) |
| Notification live send enablement | P2–P3 | After fences + provider decisions |
| Finance settlement Wave 3 | P3 | After Wave 2 |
| Landlord portfolio CRUD | P3 | Product-scoped |
| Zillow research / website visuals | P3 | Owner reopen |
| Perf aggregates / calendar lean queries | P3 | When scale hurts |

---

## Parallelization

```mermaid
flowchart LR
  M0[M0: Terminology + demo honesty]
  M1[M1: Prod catch-up non-v2]
  M2[M2: Wave 2 RPCs + UIs + E2E]
  M3[M3: Flag on + notify/pay trains]
  M0 --> M1
  M0 --> M2
  M1 --> M3
  M2 --> M3
```

- **Parallel after M0:** Epic B (prod catch-up) and Epic C (Wave 2) can proceed on separate branches if migration versions coordinated.  
- **Do not** enable v2 in the same production release as the first large migration catch-up without explicit owner approval.

---

## Recommended merge / implementation sequence

1. #155 → #156  
2. Demo honesty fixes (pay CTA labeling)  
3. Migration inventory + `staging → main` non-v2 release  
4. Wave 2 sliced PRs (foundations → RPCs → FE → tests)  
5. Staging flag → UAT → production flag  
6. Payments / notifications / finance as later milestones  

---

## Suggested release milestones

| Milestone | Goal |
|-----------|------|
| **M0** | Staging copy-clean; honest demo script |
| **M1** | Production catches non-v2 staging backlog |
| **M2** | Desired maintenance lifecycle works on staging |
| **M3** | Controlled v2 production enablement |
| **M4** | Payments and/or notification delivery trains |
