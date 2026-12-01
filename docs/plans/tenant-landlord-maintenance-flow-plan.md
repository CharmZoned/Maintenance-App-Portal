# Tenant-to-landlord maintenance request flow

Repo: [charmzoned/maintenance-app-portal](https://github.com/charmzoned/maintenance-app-portal) · base `staging`

Status: **investigation and plan only** — do not implement from this document until the product fork in §3 is chosen.

Source: tester report (2026-12-01): tenant submit → switch to landlord to assign; request hard to find; phone error unreadable.

---

## 1. Verdict

Two separate problems showed up in one pass, plus a product-intent mismatch.

1. **Findability.** A newly submitted tenant request is just another **New** row in the landlord **Open** tab. That tab mixes New, Assigned, In progress, and On hold. There is no landlord “needs verification / needs pricing / ready to assign” split. Home and the bell ignore Normal/Low new work.
2. **Assignment actor.** Landlords **cannot** assign, price, or verify. Assign and schedule, cost edits, and pool offer are **admin-only**, enforced in the UI and in RLS (LGA-19). Staging click-through F1 is Admin, not Landlord.
3. **Mobile errors.** Assign/hold/cost API failures keep the bottom sheet open and put a generic banner at the **top** of the phone. The banner copy swallows the server reason. Sheets lack max-height, scroll, and safe-area padding.

“Verification” is **not** a maintenance concept in this codebase. Closest matches: admin **Needs action** (unassigned Open), tenant **Is it fixed?**, and rent/Zelle “Awaiting verification.” Prices are side-table amounts, not statuses, and are **optional** for direct assign.

---

## 2. Confirmed findings vs assumptions

### Confirmed (code, tests, or docs)

| Finding | Evidence |
| --- | --- |
| DB statuses are `Open \| Scheduled \| In Progress \| On Hold \| Closed`. UI labels are New / Assigned / In progress / On hold / Completed. | `supabase/migrations/20261010154005_create_maintenance_requests.sql`; `src/client/lib/request-status.ts` |
| Landlord Open tab = every non-closed request (New mixed with active work). | `inTab()` in `src/client/components/maintenance/landlord-queue.ts` |
| Landlord New rows often have **empty** next-step copy (no “Not assigned yet”). | `statusDetail()` in `landlord-queue.ts`; `RequestRow` only shows `statusDetail` |
| Landlord queue has **no search**. Admin queue searches title / request number. | `landlord-maintenance-page.tsx` vs `maintenance-page.tsx` |
| Home “Needs your attention” includes maintenance only for Emergency/High or On hold. Normal/Low new submits are omitted. | `rankAttention()` / `urgentAttention()` in `landlord-home-page.tsx` |
| Home Maintenance card shows at most **3** newest open rows. | `MAINTENANCE_CAP = 3` |
| Landlord bell notifies High/Emergency new requests and Closed events, not Normal new submits. | `src/client/lib/notifications.ts` |
| Landlord request page: no Actions panel, no Assign, no price edit. CTA is **Message the office**. | `role-visibility.ts`; `canAcceptAndSchedule: isAdmin` in `use-app-state.ts` |
| RLS: `can_update_maintenance_request` is admin or assigned maintenance only. Non-admin Accept & schedule raises. | `20261113252000_phase_acl_landlord_readonly_apps_admin.sql`; `20261124120000_request_completion_fixes.sql` |
| Direct assign does **not** require prices. Worker price is required only to **offer to the pool**. | `offer_maintenance_request`; WF3 tests |
| Assign failures use `STATUS_ERROR` (“Couldn't change the status. Try again.”) and leave `ShortDialog` open. Complete/Note keep errors **inline**. | `request-detail-page.tsx` `applyStatus`; `complete-job-dialog.tsx` |
| With a dialog open, `FloatingBanner` sits at the **top** (`staging-ribbon-offset + 1rem`). Otherwise `bottom-24` (“above-bar”) or `bottom-4`. | `floating-banner.tsx` |
| `ShortDialog` has no `max-h`, overflow scroll, or `safe-area-inset-bottom`. Tenant submit sheet does scroll. | `request-detail-page.tsx` vs `tenant-submit-dialog.tsx` |
| Crash UI truncates `error.message`. | `portal-error-boundary.tsx` |
| Product docs: “Admins assign work”; landlord maintenance is read-only; WS-M landlord self-serve is **on hold**. | `docs/staging/CLICK_THROUGH.md`; `docs/deferred-work.md`; `docs/parallel-work-plan.md` |
| Lifecycle tests (WF1) never sign in as landlord after tenant submit. | `tests/workflows/wf1-maintenance-lifecycle.test.ts`; `tests/e2e/wf1-maintenance-lifecycle.spec.ts` |

### Assumptions (not proven in this pass)

- The tester used staging role switch (pink ribbon) as in click-through.
- The submitted request was **Normal** priority (default on the tenant form). High/Emergency would appear on Home and in the bell, but still would not be assignable by the landlord.
- The unread phone error was an **API failure with a dialog still open**, or a bottom banner sitting on the tab bar / sticky “Report an issue” bar — not a client validation miss (those disable Assign or show visit hints).
- Soft keyboard, home indicator, and Dynamic Island made clipping worse. Not re-checked on a physical device here.
- “Verification and pricing” in the report means office intake before dispatch, not a missing Verify button.

---

## 3. Product fork (choose before building)

Keep five DB statuses (`Open` / `Scheduled` / `In Progress` / `On Hold` / `Closed`). Intake stages should be **derived UI**, not new CHECK values, unless a later schema pass explicitly adds them.

### Track A — Office assigns (recommended default)

Matches LGA-19, click-through, and deferred WS-M. Landlords **see** intake vs in-progress clearly and know the next step is Landlord Gopher. They message the office; they do not Assign or set prices.

Landlord-facing derived stages:

| Derived stage | When | Next action shown to landlord |
| --- | --- | --- |
| Waiting on the office | Open, unassigned | “Landlord Gopher will review, price, and assign.” Message the office. |
| Visit scheduled | Assigned / Scheduled | Visit line + technician name when known |
| In progress / On hold / Completed | Existing labels | Existing next-step copy |

Admin-facing derived stages (same data, different verbs):

| Derived stage | When | Next action |
| --- | --- | --- |
| Needs review | Open, unassigned, no prices | Open request → optional Cost → Assign and schedule |
| Needs pricing | Open, unassigned, missing worker and/or landlord price | Set Cost. Assign remains allowed without prices (today’s rule) unless product tightens it. |
| Ready to assign | Open, unassigned, prices present (or pricing skipped) | Assign and schedule / offer to pool (worker price required for offer) |
| Assigned+ | Existing Active tab | Existing worker flow |

**Do not** require prices before Assign unless product explicitly changes WF3 / click-through. Today an admin can assign an unpriced New request.

### Track B — Landlord assigns (reopens WS-M / LGA-19)

Only if product wants landlords to verify, price, and assign **themselves**. This is not a coverage gap; it reverses a lockdown.

Would need: narrow UPDATE policy (assignee + schedule on owned units only), a branch of `protect_maintenance_request`, landlord Assign UI, a rule for **landlord price vs worker price** (worker price is hidden from landlords today), and a click-through rewrite (F1 as Landlord). Treat as a separate AuthZ project, not a UX tweak.

**This plan’s build slices assume Track A** unless product picks Track B.

---

## 4. Coordinated plan

### Slice 1 — Landlord statuses and next actions (P0 findability)

**Goal:** A landlord can tell, on Home and `/maintenance`, which requests still sit with the office and which already have a technician.

Changes (Track A):

- Add a derived **Waiting on the office** filter or tab on the landlord queue. Keep Open as “everything not completed” only if a second control isolates unassigned New work. Preferred: tabs **Waiting on office** · **In progress** (assigned / in progress / on hold) · **Completed** · **All**.
- Fill empty New `statusDetail` with `requestNextStep` (“Not assigned yet”) **plus** landlord-specific copy: “Waiting on Landlord Gopher.”
- Sort Waiting-on-office by Emergency → High → oldest, matching admin Needs action (`sortNeedsAction` in `maintenance-list.ts`).
- Add search (title or `#MR-…`), same control as the admin queue.
- Home: include unassigned New requests in Needs your attention (or a dedicated “New from tenants” block), not only High/Emergency/On hold. Cap the list; do not hide Normal.
- Bell (optional in this slice): notify the owning landlord of **every** new request on their property, not only High/Emergency. Align with `docs/plans/notifications-plan.md` if that ships first.
- Request page: when New/unassigned, state the office next step above **Message the office**. Do not add a disabled Assign button.

Files likely to change: `landlord-queue.ts`, `landlord-maintenance-page.tsx`, `landlord-home-page.tsx`, `request-detail-page.tsx` / `request-header.tsx`, tests beside each.

### Slice 2 — Navigation from new submit through office intake (P0 path)

**Goal:** Tenant submit → landlord finds **that** request → admin prices (optional) → admin assigns, without hunting through seeded rows.

Changes:

- After tenant submit, the tenant Open list already shows the new row (WF1). Keep that.
- Landlord: deep-link / search by exact title; optional `?q=` on `/maintenance` like the admin queue’s address-bar filters.
- Admin: keep **Needs action** as the default. On a virgin New request, surface Cost and Assign in one scan (already on the request page). Add a one-line **intake checklist** on the admin request page: prices set? technician? visit window? — derived, not a new wizard.
- Staging click-through: insert a shared subflow **Tenant submit → Landlord find by title → Admin price (use a virgin New, not Kitchen faucet) → Admin Assign → Landlord sees Assigned**. State clearly: switch the ribbon to **Admin** to assign, not Landlord.
- Seed note: Kitchen faucet is already offered with prices. Use **Front door lock sticking** or a freshly submitted title for price-from-scratch.

No schema change. Optional later: persist an `intake_notes` internal comment; not required for Slice 2.

### Slice 3 — Mobile errors (P0 readability)

**Goal:** On a 375×667 phone with the staging ribbon, a failed save is visible without hunting, readable, and tells the user what to do.

Changes:

1. **Inline errors in `ShortDialog`** (Assign, Hold, Vendor, Edit, Cost API) — same `role="alert"` pattern as Complete/Note. Keep the sheet open; do not rely on the top `FloatingBanner`.
2. **Stop swallowing server text** in `applyStatus`. Map known failures (RLS/permission, CHECK `requests_scheduled_details`, network) to short sentences with a next step. Fallback: one readable sentence, not PostgREST JSON and not only “Couldn't change the status.”
3. **Place banners clear of chrome.** Measure sticky request bar + tab bar + `env(safe-area-inset-bottom)` instead of hardcoded `bottom-24`. While a dialog is open, prefer in-sheet alert over top-of-viewport banner.
4. **Sheet layout:** `max-h` + `overflow-y-auto` + bottom safe-area on all maintenance bottom sheets (`ShortDialog`, Complete, Note, Release).
5. **Empty assignee list:** “No approved technicians to assign” when `assignableStaff` is empty; keep Assign disabled.
6. **Typography:** `break-words` on `FloatingBanner` message; crash boundary must **not** `truncate` the diagnostic on a narrow screen (wrap + full message).
7. **Landlord queue load errors:** keep the inline StateCard; do not also dump raw `err.message` into the global `ErrorBanner` that sits on the tab bar.

Files: `floating-banner.tsx`, `request-detail-page.tsx`, `ui/dialog.tsx` (only if shared sheet layout belongs there), `portal-error-boundary.tsx`, `landlord-maintenance-page.tsx`, `error-banner.tsx` if placement grows a `placement` prop.

### Slice 4 — Track B only (do not start without product sign-off)

Landlord UPDATE on owned units for assignee + schedule; protect trigger branch; UI Assign for landlords; decide whether landlords may set **landlord** price only; never leak worker price; r7/r4/wf1 + e2e rewritten. Threat-model against LGA-19.

---

## 5. Technical fixes by impact

| Pri | Fix | Impact if skipped | Slice |
| --- | --- | --- | --- |
| P0 | Landlord Waiting-on-office isolation + next-step copy | New Normal requests stay buried in Open | 1 |
| P0 | Home (and optionally bell) surface new unassigned requests | Tester/landlord never leaves Home looking for the row | 1 |
| P0 | Inline, mapped errors in Assign/Hold/Cost sheets | Phone users cannot read or act on failures | 3 |
| P0 | Click-through: Admin assigns; landlord **finds** | Staging testers keep switching to the wrong role | 2 |
| P1 | Landlord search + urgency sort | Long portfolios; seeded 7 Maple rows already hide a new title | 1 |
| P1 | Banner offset from sticky bars / tab bar / safe-area | Errors look “cut off” even when copy is good | 3 |
| P1 | Sheet max-height + scroll + safe-area | Assign window / photos clipped on short phones | 3 |
| P1 | Admin intake checklist on virgin New | Pricing feels like a hidden extra step | 2 |
| P2 | Empty technician list explanation | Assign stuck disabled with no reason | 3 |
| P2 | Crash message wrap (no truncate) | Uncaught render errors unreadable | 3 |
| P2 | Cross-role e2e: tenant submit → landlord find | Regressions in discovery go unnoticed | tests |
| P3 | Track B landlord assign AuthZ | Only if product reopens WS-M | 4 |

---

## 6. Acceptance criteria

### Landlord visibility (Track A)

- A tenant-submitted **Normal** request appears on the owning landlord’s `/maintenance` under **Waiting on the office** (or equivalent), with status **New** and next step that names the office.
- The same request is reachable from landlord Home without opening Maintenance first (attention list or New-from-tenants block).
- Assigned / in progress / on hold requests are **not** in that waiting bucket.
- Birch House’s landlord never sees Maple Court rows.
- Landlord request page has **no** Assign and schedule, **no** worker price, **no** Change status. **Message the office** remains the primary action while New/unassigned.
- Search by the submitted title finds the row on a phone-width viewport.

### Office path (Track A)

- Admin **Needs action** lists the new unassigned request (existing).
- Admin can Assign and schedule **without** prices (unless product later requires them).
- Admin can set worker + landlord prices on a virgin New request, then assign.
- After assign, landlord sees **Assigned** and visit copy; landlord price remains hidden until Completed (today’s `landlordBilledLabel` rule) unless product changes billed timing.

### Mobile errors

- On 375×667 with the staging ribbon, a failed Assign (forced API error) shows an alert **in or immediately above the sheet**, not covered by the ribbon, sticky bar, tab bar, or home indicator.
- The alert names a next step (retry, pick a technician, check connection). Errors do not auto-dismiss.
- Incomplete visit window / empty staff list fail **inline** next to the control; primary stays disabled with a reason.
- Complete / Not-fixed / tenant submit keep in-dialog alerts.
- Banner text wraps; it is not truncated off-screen.

### Out of scope unless Track B is chosen

- Landlord writing `assigned_staff_id`, `scheduled_for`, or price tables.
- New DB status values.
- Worker self-claim (stays off on staging).

---

## 7. Tests

| Layer | Case |
| --- | --- |
| Unit | `buildLandlordQueue`: Waiting-on-office contains only unassigned Open; New rows have non-empty next step; In progress is not in that tab. |
| Unit | `rankAttention` / maintenance card: Normal unassigned New is listed. |
| Unit | Error mapper: RLS / network / CHECK → stable copy; unknown → readable fallback. |
| Data (R4/R7) | After tenant submit, landlord `listWorkOrders` includes the id; other landlord does not. Landlord `updateWorkOrder` / price write still denied. |
| Data (WF1 extension) | Existing admin assign path still passes. |
| UI e2e | Unique title → sign in landlord → find row → open → assert no Assign / worker price; Message the office present. |
| UI e2e | Admin prices + assigns that request → landlord sees Assigned. |
| UI e2e (mobile 375) | Fail `updateWorkOrder` on Assign with dialog open; assert `role="alert"` in viewport, not truncated, with mapped copy. |
| Smoke | Keep `tests/smoke/mobile-homes.spec.ts` for homes; do not treat home-only smoke as coverage for this flow. |
| Manual | `docs/staging/CLICK_THROUGH.md` shared subflow in §4 Slice 2. One writer at a time; use a virgin New title. |

`pnpm test` for data/unit; `pnpm test:browser` for e2e; phone cases at 375×667. No live Supabase.

---

## 8. Suggested implementation order

1. Slice 3 mobile errors (unblocks the tester’s unread-error report; small, localized).
2. Slice 1 landlord queue + Home next actions.
3. Slice 2 click-through + admin intake checklist + cross-role tests.
4. Stop. Revisit Slice 4 only if product picks Track B.

---

## 9. Key paths

| Area | Paths |
| --- | --- |
| Landlord queue | `src/client/components/maintenance/landlord-queue.ts`, `landlord-maintenance-page.tsx` |
| Landlord home | `src/client/components/home/landlord-home-page.tsx` |
| Status labels | `src/client/lib/request-status.ts` |
| Role gates | `src/client/components/maintenance/request/role-visibility.ts`, `src/client/hooks/use-app-state.ts` |
| Assign UI / errors | `src/client/components/maintenance/request-detail-page.tsx`, `request/complete-job-dialog.tsx` |
| Toasts | `src/client/components/patterns/floating-banner.tsx`, `error-banner.tsx` |
| Bell | `src/client/lib/notifications.ts` |
| RLS | `docs/ops/live-maintenance-acl-baseline.md`; migrations `20261113252000_*`, `20261124120000_*` |
| Manual | `docs/staging/CLICK_THROUGH.md` |
| Deferral | `docs/deferred-work.md`, `docs/parallel-work-plan.md` (WS-M) |
