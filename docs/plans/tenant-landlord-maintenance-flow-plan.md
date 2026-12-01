# Tenant-to-admin maintenance request flow

Repo: [charmzoned/maintenance-app-portal](https://github.com/charmzoned/maintenance-app-portal) · base `staging`

Status: **investigation and plan only** — do not implement until Slice 1–3 scope is agreed.

Source: tester report (2026-12-01). **Corrected path:** submit as tenant → **staging ribbon → Admin** to assign. Request hard to find. Need to distinguish requests that still need verification/pricing from those ready to assign. Phone error unreadable.

The first draft of this plan assumed assign was attempted as landlord. That was wrong. Landlords still cannot assign (LGA-19); that is not what this session hit.

---

## 1. Verdict

The office path is the right one. Three admin-side gaps explain the report.

1. **Ribbon switch drops context.** `switchDemoRole` always `replace`s the URL with `/dashboard` and clears search. The tenant request page or list is gone. There is no handoff of the new request id or title.
2. **Needs action is one undifferentiated bucket.** Unpriced New, priced New, and offered-to-pool jobs all read **New · Not assigned yet**. Default sort is Emergency first, then **oldest**. A brand-new Normal submit sinks under seed rows (Bathroom outlet, Kitchen faucet, Front door, Annual furnace). Phone dashboard Attention shows only the first **3** of up to 8 items.
3. **Assign errors on the phone are easy to miss.** Failures keep the bottom sheet open, toast a generic “Couldn't change the status. Try again.” at the **top** (under the pink ribbon), and discard the server reason.

There is still no maintenance “verify” step. Prices are optional for Assign and schedule. Cost sits below Assign on the request page. Offer to pool exists as an RPC only — not as admin UI.

Landlord queue findability remains a real product gap if owners need to track office intake, but it was **not** the assign-path failure in this test.

---

## 2. Confirmed findings vs assumptions

### Confirmed (code, tests, docs, or tester correction)

| Finding | Evidence |
| --- | --- |
| Tester assigned as **Admin** via the staging ribbon | Tester follow-up 2026-12-01 |
| Ribbon switch logs out, logs in as the demo persona, then always navigates to that role’s home with empty search | `switchDemoRole` / `goDemoHome` in `src/client/app.tsx` |
| Admin home is `/dashboard` | `ROLE_HOME.staff` in `src/client/lib/safe-redirect.ts` |
| Admin **could** keep `/maintenance/:id` (staff clamp allows it); switch never uses the current path | `clampPathForAudience` |
| Needs action = Open and unassigned. Mixes unpriced, priced, and `offered_at` pool jobs | `staffQueueTab` in `src/client/lib/request-status.ts` |
| List next step for all of those is “Not assigned yet” | `requestNextStep` case `New` |
| Live Needs sort is `sortRecommended(..., "emergency-then-oldest")`: Emergency, then oldest. `compareNeedsAction` (emergency → high → normal → low) exists but the admin page does not call it | `maintenance-page.tsx` `RECOMMENDED`; `request-list-sort.ts`; unused `sortForQueueTab` in `maintenance-list.ts` |
| Seed Needs action already has four lookalikes: Bathroom outlet (High, priced, offered), Kitchen faucet (Normal, priced, offered), Front door (Normal, virgin), Annual furnace (Low, Birch) | `tests/emulator/seed.ts`; `docs/staging/CLICK_THROUGH.md` |
| Dashboard Attention lists every unassigned open request with CTA **Assign**, cap 8. Phone shows 3 until Show all | `buildAttention` / `ATTENTION_LIMIT`; `mobile-admin-dashboard.tsx` |
| Assign does not require prices. Worker price is required only for `offer_maintenance_request` (no admin UI for offer) | `confirmAssign`; WF3; request actions panel |
| Cost is below Assign; New phone primary is Assign and schedule | `request-actions-panel.tsx` |
| Assign failures: `STATUS_ERROR`, dialog stays open, `FloatingBanner` at top while dialog open | `request-detail-page.tsx`; `floating-banner.tsx` |
| `ShortDialog` has no max-height, scroll, or safe-area padding | `request-detail-page.tsx` |
| Ribbon switch errors are 11px white text on pink | `staging-ribbon.tsx` |

### Assumptions (not proven)

- Submitted priority was **Normal** (tenant form default). Emergency would sort to the top of Needs action; High still sits with other non-emergencies in oldest-first order.
- After submit, the tester was on tenant Requests or the new request page, then switched — either way they land on Dashboard, not that request.
- The unread phone error was Assign (or Cost) API failure with the sheet open, or a ribbon-switch error, not a client validation miss (those disable Assign).
- Soft keyboard / home indicator made the top banner easier to miss. Not re-checked on a physical device here.
- “Verification and pricing” means office intake (set cost, then assign), not a missing Verify button. Dashboard “Verify” is rent/Zelle.

---

## 3. Product notes (no Track B for this bug)

Keep five DB statuses. Intake stages are **derived UI**.

Admin-facing derived stages (implement these):

| Derived stage | When | Next action on the row |
| --- | --- | --- |
| Needs review | Open, unassigned, no prices | Set cost (optional today) then Assign |
| Needs pricing | Open, unassigned, missing worker and/or landlord price | Add cost |
| Offered to pool | Open, unassigned, `offered_at` set | Waiting on a worker, or Assign directly |
| Ready to assign | Open, unassigned, prices present (or pricing skipped) | Assign and schedule |
| Assigned+ | Existing Active tab | Worker flow |

**Do not** require prices before Assign unless product explicitly changes WF3 / click-through. Today an admin can assign an unpriced New request.

Landlord self-serve assign (former Track B / WS-M) stays deferred. This test used Admin correctly.

Landlord **visibility** of “waiting on the office” is optional follow-on (Slice 4), not required to fix this session.

---

## 4. Coordinated plan

### Slice 1 — Do not lose the new request (P0)

**Goal:** Tenant submit → ribbon to Admin → the office is looking at that request, or a queue that puts it first.

Changes:

- Ribbon switch: if the current path is a request the **destination role can open**, keep `/maintenance/:id` after login instead of always homing. Admin can open any request; that covers “I just opened the new row as tenant, then switched to Admin.”
- If the current path is the tenant list (`/maintenance`) or Home, land Admin on `/maintenance` Needs action (not only Dashboard), optionally with `?q=` of the last submitted title stored in `sessionStorage` on successful tenant submit.
- Dashboard Attention: among unassigned Normals, **newest first** (or pin “created in the last 15 minutes” into the phone top 3). Do not hide a just-submitted row behind Show all.
- After switch, a one-line notice is enough: “Viewing as Ada Admin” is already on the ribbon; add “Opened the request you were on” when the path was kept.

Files: `src/client/app.tsx` (`switchDemoRole` / `goDemoHome`), tenant submit success, `admin-dashboard.ts`, `mobile-admin-dashboard.tsx`.

### Slice 2 — Intake labels on Needs action (P0)

**Goal:** An admin can tell unpriced New, priced/ready to assign, and offered-to-pool apart without opening every row.

Changes:

- Derived chips or next-step copy on admin Needs action **and** Attention: “Set cost”, “Ready to assign”, “Offered to workers”, not only “Not assigned yet.”
- Optional filter or sub-group under Needs action: Needs pricing | Ready to assign | Offered.
- Request page: a short intake line above actions (prices set? technician? visit?). Keep Assign enabled without prices unless product tightens that.
- Use a virgin New (Front door, or the tester’s new title) in click-through for price-from-scratch — not Kitchen faucet (already offered with prices).
- Consider wiring `sortForQueueTab` / `compareNeedsAction` so High ranks above Normal, **or** keep Emergency-first but sort non-emergencies **newest first** so a fresh submit is not last. Product should pick; both beat “oldest Normal at the bottom” for this test.

Files: `request-status.ts` (`requestNextStep` or an admin-specific helper), `maintenance-page.tsx`, `request-list-row.tsx`, `admin-dashboard.ts`, `request-detail-page.tsx` / actions panel.

### Slice 3 — Mobile errors (P0)

**Goal:** On 375×667 with the staging ribbon, a failed Assign is visible, readable, and actionable.

Changes:

1. Inline `role="alert"` in `ShortDialog` (Assign, Hold, Vendor, Edit, Cost API), same pattern as Complete/Note.
2. Map RLS / CHECK / network to short next-step copy; do not swallow `err.message` into `STATUS_ERROR` only.
3. While a dialog is open, do not put the only error under the pink ribbon at the top of the viewport.
4. Sheet `max-h` + scroll + `safe-area-inset-bottom`.
5. Empty technician list: “No approved technicians to assign.”
6. `break-words` on banners; crash boundary must wrap, not `truncate`.
7. Ribbon switch errors: larger than 11px, contrast off pink, not only a thin bar.

Files: `floating-banner.tsx`, `request-detail-page.tsx`, `portal-error-boundary.tsx`, `staging-ribbon.tsx`.

### Slice 4 — Landlord tracking (P2, optional)

If owners still need to see office intake: Waiting on office vs in progress on the landlord queue, Home for Normal new work, search. Not required to fix the admin assign session.

---

## 5. Technical fixes by impact

| Pri | Fix | Impact if skipped | Slice |
| --- | --- | --- | --- |
| P0 | Keep request URL (or last-submit query) across ribbon switch to Admin | Tester always starts from a crowded Dashboard | 1 |
| P0 | Pin or promote just-submitted / newest unassigned on phone Attention | Top 3 hides the new Normal row | 1 |
| P0 | Intake next-step / chips on Needs action | Priced pool jobs look identical to a virgin submit | 2 |
| P0 | Needs sort: High above Normal, or newest among non-emergencies | New Normal is last in a list of four+ | 2 |
| P0 | Inline mapped Assign errors in the sheet | Phone failures unreadable | 3 |
| P1 | Admin request-page intake checklist | Cost is easy to skip under Assign | 2 |
| P1 | Sheet scroll + safe-area; banner wrap | Clipping on short phones | 3 |
| P1 | Readable ribbon switch errors | Switch failures also unreadable | 3 |
| P2 | Empty technician list copy | Assign stuck disabled with no reason | 3 |
| P2 | Landlord waiting-on-office queue | Owners still hunt Open | 4 |

---

## 6. Acceptance criteria

### Ribbon and landing

- Tenant opens the new request, ribbon → Admin: admin lands **on that request**, not only `/dashboard`.
- Tenant stays on Requests list, ribbon → Admin: admin lands on Maintenance **Needs action**, and the new title is visible without Show all (phone) or search guesswork.
- Dashboard Attention still lists other unassigned work; a request created in the last few minutes is in the phone’s first three Attention rows.

### Admin intake

- Needs action rows that are unpriced say so (e.g. “Set cost” or “Not priced”).
- Rows with prices and no assignee say “Ready to assign” (or equivalent).
- Offered-to-pool rows are not labeled the same as a virgin New.
- Assign without prices still succeeds unless product changes that rule.
- Search by the submitted title finds the row at 375px.

### Mobile errors

- Failed Assign on 375×667 with the staging ribbon: alert **in or immediately above the sheet**, not covered by the ribbon.
- Copy names a next step. Errors do not auto-dismiss. Text wraps.
- Incomplete visit / empty staff fail inline next to the control.

### Out of scope

- Landlord writing assignee, schedule, or prices.
- New DB status values.
- Building admin Offer-to-pool UI (unless product asks); labels for `offered_at` are enough for this plan.

---

## 7. Tests

| Layer | Case |
| --- | --- |
| Unit | Derived intake label: unpriced vs priced vs offered. |
| Unit | Needs sort: Emergency first; new Normal not last among older Normals **or** High before Normal — match the chosen rule. |
| Unit | Attention: just-created Normal is inside the phone window of 3 when other unassigned rows exist (fixture the seed shape). |
| Unit | Error mapper: RLS / network / CHECK → stable copy. |
| UI | After mock ribbon switch from `/maintenance/:id` as tenant, admin route is that id. |
| UI e2e | Unique tenant title → switch/sign-in admin → row visible on Needs action with intake copy. |
| UI e2e (375) | Fail `updateWorkOrder` on Assign with dialog open; `role="alert"` in viewport, mapped copy, not truncated. |
| Smoke | Role-landing: ribbon Admin still reaches `/dashboard` from login; **from a request URL** it keeps the request. |
| Manual | Click-through: Tenant 7 submit → ribbon Admin → find **that** title → Cost on virgin New → Assign. |

`pnpm test` for data/unit; `pnpm test:browser` for e2e. No live Supabase.

---

## 8. Suggested implementation order

1. Slice 3 mobile errors (local, unblocks the unread-error report).
2. Slice 1 ribbon / Attention handoff (unblocks “I cannot find it”).
3. Slice 2 intake labels + sort.
4. Slice 4 landlord tracking only if owners still need it after the admin path is clear.

---

## 9. Key paths

| Area | Paths |
| --- | --- |
| Ribbon switch | `src/client/app.tsx`, `src/client/components/chrome/staging-ribbon.tsx` |
| Admin home | `src/client/lib/safe-redirect.ts`, `src/client/lib/admin-dashboard.ts`, `src/client/components/dashboard/mobile-admin-dashboard.tsx` |
| Needs action | `src/client/components/maintenance/maintenance-page.tsx`, `request-list-sort.ts`, `maintenance-list.ts` |
| Status / next step | `src/client/lib/request-status.ts` |
| Assign UI / errors | `src/client/components/maintenance/request-detail-page.tsx`, `request/request-actions-panel.tsx` |
| Toasts | `src/client/components/patterns/floating-banner.tsx` |
| Seed | `tests/emulator/seed.ts` |
| Manual | `docs/staging/CLICK_THROUGH.md` |
