# Tenant-to-admin maintenance request flow

Repo: [charmzoned/maintenance-app-portal](https://github.com/charmzoned/maintenance-app-portal) · base `staging`

Status: **investigation and plan only** — do not implement until Slice 1–3 scope is agreed.

> **Status note (2026-12-03): partly superseded.**
> - **Prices are no longer optional for Assign.** Since `20261202202344_require_worker_price_for_assignment.sql`, the database refuses to assign a v1 request without a worker price, so "Prices are optional for Assign" (§1) and "Assign stays enabled when prices are empty" (§3) are wrong.
> - **The admin intake label (§3.1, "Set cost / Ready to assign / Offered to workers") and the Needs-action sort (§3.2) are v1-only work.** Do not build them. The owner decided on 2026-12-03 that every open request moves onto maintenance workflow v2, whose queue is driven by `admin_workflow_queue` and its "who acts next" codes. See the [Wave 2 plan](maintenance-workflow-v2-wave2-plan.md).
> - **Still valid and worth fixing:** the staging-ribbon switch dropping context, tenant submit not opening the new request (§1 item 1), and the unreadable phone error under the ribbon (§1 item 3).
> - Labels in this plan predate the terminology register. "Needs action" is now **Needs Assignment** (D08), and "Assign" is **Assign Technician** (D19).

Source: tester report (2026-12-01). **Path:** submit as tenant → **staging ribbon → Admin** to assign. Request hard to find. Need to tell requests that still need pricing from those ready to assign. Phone error unreadable.

Landlords still cannot assign (LGA-19). That is not what this session hit.

---

## 1. Verdict

Three admin-side gaps, two different rankers, and a submit path that never opens the new request.

1. **Ribbon switch drops context.** `switchDemoRole` always calls `goDemoHome` (`/dashboard` for Admin) with `search: ""`. Successful tenant submit does **not** open `/maintenance/:id`: `tenant-requests-page.tsx` `onSaved` stays on the Open list; `tenant-home-page.tsx` `onSaved` stays on Home. Submit-then-switch therefore starts from the list or Home, not from the request page. Keeping an already-open request URL is a secondary case.
2. **Needs action and phone Attention are different lists.** Needs action is Open + unassigned, default `sortRecommended(..., "emergency-then-oldest")` (Emergency, then oldest). Phone Attention is `allItems.slice(0, 3)` from `buildAttention`, which ranks Emergency → Verify payments → other unassigned (`priorityRank * 1e15 + created`: High, then oldest; Low and Normal share rank 2). `ATTENTION_LIMIT` (8) trims desktop `items` only. On current `origin/staging` seed, phone Attention is Bathroom outlet (High), Annual furnace (Low, oldest in the shared bucket), Kitchen faucet. Full tier-3 order is Bathroom outlet, Annual furnace (−3d), Kitchen faucet (−20h), Hallway light (−5h 30m), Front door lock (−1h), so a new Normal is **sixth**. Intake copy is the same for unpriced, priced, and offered rows.
3. **Assign errors on the phone are easy to miss.** Failures keep the bottom sheet open and toast a generic “Couldn't change the status. Try again.” at the **top** under the pink ribbon. The mapper must return a short next-step sentence, not the raw Supabase/Postgres string.

There is no maintenance “verify” step. Dashboard **Verify** is rent/Zelle. Prices are optional for Assign. Cost sits below Assign. `offered_at` **is** mapped (`mappers.ts`); the TODO on `isUnassigned` that says it is not is stale. Offer-to-pool has no admin UI.

---

## 2. Confirmed findings vs assumptions

### Confirmed

| Finding | Evidence |
| --- | --- |
| Tester assigned as **Admin** via the staging ribbon | Tester follow-up 2026-12-01 |
| `switchDemoRole` logs out, logs in, then always `goDemoHome(role)` with empty search. Login `onDemoSignedIn` also uses `goDemoHome` | `src/client/app.tsx` |
| Admin home is `/dashboard`. Landlord and Maintenance homes stay `/home` and `/maintenance` | `ROLE_HOME` in `src/client/lib/safe-redirect.ts` |
| `clampPathForAudience` for staff returns almost every known path, including `/home` and `/payments`, which the admin shell does not render | `safe-redirect.ts`; `app.tsx` staff routes |
| Tenant submit success stays on the list (`onSaved` in `tenant-requests-page.tsx`) or Home (`tenant-home-page.tsx`) | those files |
| Needs action = `open` && !assigned. Mixes unpriced, priced, and offered | `staffQueueTab` |
| Admin list next step for New is `requestNextStep` → “Not assigned yet” (shared with tenant, landlord, worker) | `request-list-row.tsx`; `request-status.ts` |
| Unassigned Attention copy is `statusThenNextStep` → “New → Assign a team member” via `nextStepFor`, not `requestNextStep` | `admin-dashboard.ts` |
| Live Needs **default** (no stored sort) is `emergency-then-oldest`. If `readStoredSort("maintenance-list-sort:admin")` is set, that column sort wins and `sortRecommended` is skipped | `maintenance-page.tsx` |
| `compareNeedsAction` is emergency → high → normal → low, then oldest. The admin page does not call it. `request-list-sort.ts` `priorityRank` is inverted (`low: 0` … `urgent: 3`) | `maintenance-list.ts`; `request-list-sort.ts` |
| Phone Attention = first 3 of `allItems`. Desktop card = first 8 of the same ranked list (`items`) | `buildAttention`; `mobile-admin-dashboard.tsx` |
| `TIER`: emergency 1, money (Verify) 2, unassigned 3, approval 4, lease 5, vacancy 6, follow-up 7 | `admin-dashboard.ts` |
| Seed Needs action (five rows on `origin/staging`): Bathroom outlet (High, priced, offered, −6h), Kitchen faucet (Normal, priced, offered, −20h), Hallway light out by the front door (Normal, virgin, Maple Court common area, landlord-filed, −5h 30m), Front door lock (Normal, virgin, −1h), Annual furnace (Low, Birch, virgin, −3d) | `tests/emulator/seed.ts` on `origin/staging` (this plan branch’s snapshot is older and omits Hallway light — rebase before implementing) |
| Assign does not read prices. Worker price is required only for `offer_maintenance_request` (RPC, no admin UI) | `confirmAssign`; WF3 |
| Assign failures: `failure(STATUS_ERROR)`, dialog stays open, banner at top while dialog open. Errors already do not auto-dismiss | `request-detail-page.tsx`; `floating-banner.tsx` |
| `ShortDialog` has no max-height, scroll, or safe-area padding | `request-detail-page.tsx` |
| Click-through Admin step 1 is still Ribbon → Admin on `/dashboard` | `docs/staging/CLICK_THROUGH.md` |

### Assumptions

- Submitted priority was **Normal** (tenant form default). Emergency would be Needs-action first and Attention tier 1.
- After submit the tester was still on Requests or Home (matches `onSaved`), then switched.
- The unread phone error was Assign or Cost API failure with the sheet open, not a client validation miss.
- Soft keyboard / home indicator made the top banner easier to miss. Not re-checked on a physical device.

---

## 3. Decided rules (do not leave these as forks)

Keep five DB statuses. Intake is derived UI. **Assign stays enabled when prices are empty.**

### 3.1 One intake label (admin only)

Ordered, exclusive:

1. `offered_at` set → **Offered to workers**
2. Else worker price **or** landlord price missing → **Set cost**
3. Else → **Ready to assign**

The chip is copy. It is not a gate in front of Assign. Drop “Needs review” (collides with rent Verify and with Set cost).

Add `adminIntakeLabel(wo)` next to `staffQueueTab` (same module or `admin-dashboard.ts`). Call it from the **admin** list row and from `nextStepFor` when `isUnassigned(wo)`. **Do not** change `requestNextStep` case `New` (“Not assigned yet” stays for tenant, landlord, and worker). Keep a tenant or landlord list assertion on that string.

Both prices and `offered_at` are already on `WorkOrder`. Unit cases: priced+offered (Kitchen faucet / Bathroom outlet → Offered); exactly one price missing → Set cost; both prices, no `offered_at` → Ready to assign.

### 3.2 Needs action sort (one rule)

**Emergency first, then newest among the rest.** That is the rule that stops a fresh Normal sitting last.

Do **not** wire `compareNeedsAction` (still oldest-first inside a priority; on the seed the new Normal stays under Bathroom outlet, Kitchen faucet, Hallway light, and Front door). Do **not** sort `request-list-sort.ts` `priorityRank` ascending (that puts Low first); leave that inverted rank for column headers. The only priority test this rule needs is `priority === "urgent"` (as `emergency-then-oldest` does today); if a rank is ever needed here, use `maintenance-list.ts` `PRIORITY_RANK` (urgent first).

Implement as a new `RecommendedOrder` (e.g. `emergency-then-newest`) used when `sort` is null. Bump the storage key from `maintenance-list-sort:admin` to `maintenance-list-sort:admin:v2` so staging browsers that already stored a column sort get the new recommended once; after that, an explicit user sort still wins.

Unit test: fixture **all five** seed Needs rows plus a newer Normal. Assert this exact order (fails High-before-Normal):

1. new Normal
2. Front door lock sticking
3. Hallway light out by the front door
4. Bathroom outlet sparks when used (High, older than the new Normal)
5. Kitchen faucet dripping
6. Annual furnace service

No “or High before Normal” alternate.

### 3.3 Attention vs Needs action (split)

Do not describe the phone window as “first 3 of 8 Needs action rows.”

| Surface | Source | Window |
| --- | --- | --- |
| Phone Attention | `buildAttention` → `allItems` | first **3** |
| Desktop Attention | `buildAttention` → `items` | first **8** (`ATTENTION_LIMIT`) |
| Needs action | `staffQueueTab` + list sort | full filtered list |

**Global `buildAttention` (all sessions):** do **not** let a new Normal outrank tier 1 (unassigned Emergency) or tier 2 (Verify). Change **tier 3 only**: High first (keep `priorityRank` 1 then oldest), then remaining unassigned **newest first** (Low and Normal in one bucket). One Verify + one High + a new Normal is **third** (`Verify`, `High`, `new Normal`) and already inside `allItems.slice(0, 3)`. Do not build a pin for that case. The pin is for when **three** rows outrank it, e.g. two Verify rows plus one High, or one Verify plus two High (fourth, off the phone window).

**Session handoff pin (Slice 1):** `switchDemoRole` copies `{ id, title }` into a **module-level** handoff (must survive logout/login; React state under the auth gate does not), then clears `sessionStorage`. Pass that **work order id** into `buildAttention`. Reorder the full `ranked` array **before** both `slice` calls so `allItems[0]` and `items[0]` are the same row. Match `WorkOrder.id` (Attention item ids are `assign-${id}`, not the raw id). If that id is not in `ranked`, do not invent a row. Clear the in-memory handoff on the **next** role switch, after the dashboard has read it — not inside the same `switchDemoRole` that just navigated.

The list/Home path still navigates to `/maintenance/<id>`, not Dashboard. The pin is for when Admin later opens Dashboard (or lands there from another path) in the same session. Phone Attention always slices `allItems` after ranking; moving a row inside an already sliced window cannot pull in a fourth-or-worse item.

Unit test for `buildAttention`: fixture one older High and one Verify; without handoff, new Normal is third (in the phone window), not above them. Fixture two Verify + one High (and one Verify + two High); without handoff, new Normal is fourth (out of the phone window). With in-memory handoff id, that item is index 0 of both `allItems` and `items`.

### 3.4 Ribbon switch (Admin only)

Leave `goDemoHome` as role home. Login `onDemoSignedIn` still uses it (Admin from the login page stays `/dashboard`).

After login in `switchDemoRole`, special-case **only** `role === "admin"`:

| Current path | Admin lands on |
| --- | --- |
| `/maintenance/:id` | that id |
| `/maintenance` or `/home` | `/maintenance/<id>` when `adminHandoff.id` is set, else `/maintenance?q=<title>` when title is set, else `/maintenance` (Needs action is already `DEFAULT_QUEUE_STATE.tab`) |
| Any other path | `goDemoHome("admin")` → `/dashboard` |

Every other role always `goDemoHome`. **Do not** use `clampPathForAudience` to pick the switch target (staff clamp would open `/home` or `/payments` in a blank admin shell; landlord/maintenance could skip their homes).

### 3.5 Tenant-submit handoff (primary Slice 1 case)

On tenant submit success, write `{ id, title }` to sessionStorage (`writeLastTenantSubmit` in `src/client/lib/last-tenant-submit.ts`). Call it once in `TenantSubmitDialog` (its `onSaved(created: WorkOrder)` already carries the row) so Requests and Home both write it; Home's `onSaved` ignores `created` today.

`switchDemoRole` **copies** that object into a module-level `adminHandoff` (same file), then clears sessionStorage. Navigation uses `adminHandoff` for the Admin table in §3.4. `buildAttention` reads `adminHandoff.id` for the pin in §3.3. Do **not** clear `adminHandoff` until the **next** `switchDemoRole` call (a later ribbon switch), so Dashboard can still pin after a list/Home landing on `/maintenance/<id>`.

If a later implementation prefers newest-first with no query and no pin, delete this module instead of leaving it unused.

### 3.6 Error copy

The mapper takes `err.message` and returns one of a few stable sentences (permission, check, network, fallback “Couldn't assign. Check your connection and try again.”). The sheet `role="alert"` renders **that** sentence. `console.error` (or existing logger) keeps the raw string. Do not print Postgres/RLS text on a 375px sheet. Error toasts already stay until dismiss; remaining work is **placement** (in-sheet) and **copy**.

---

## 4. Coordinated plan

### Slice 1 — Do not lose the new request (P0)

Primary: submit stays on list/Home → ribbon Admin → `/maintenance/<id>` or `?q=<title>` using `last-tenant-submit.ts`.

Secondary: already on `/maintenance/:id` → keep that id (Admin only).

Dashboard: pass `adminHandoff.id` into `buildAttention` and reorder **ranked** before slicing (§3.3). Apply the global tier-3 newest-first change in this slice (before intake chips), with the one-Verify and two-Verify unit tests.

Click-through: from a tenant request, the Requests list, or Home, Ribbon → Admin opens that request or Needs action; from the login page, Admin still opens `/dashboard`. Landlord and Maintenance ribbon steps stay on `ROLE_HOME`. Point the manual test row at that updated step so fixers do not restore always-home.

### Slice 2 — Intake labels + Needs sort (P0)

`adminIntakeLabel` on the admin list and unassigned Attention (`nextStepFor`). Needs recommended order `emergency-then-newest` + storage key bump (§3.2). Request page: a short intake line above actions (prices? technician? visit?) — copy only. Use a virgin New (Front door, Hallway light, or the tester’s title) for price-from-scratch in click-through, not Kitchen faucet.

### Slice 3 — Mobile errors (P0)

1. Inline `role="alert"` in `ShortDialog` (Assign, Hold, Vendor, Edit, Cost **API**). Cost field validation stays on `FieldHint`; give that hint `role="alert"` if it is the only error.
2. Mapper in §3.6. Placement in the sheet, not under the pink ribbon.
3. Sheet `max-h` + scroll + `safe-area-inset-bottom`.
4. Empty technician list: “No approved technicians to assign.”
5. `break-words` on banners; crash boundary wraps, does not `truncate`.
6. Ribbon switch errors: larger than 11px, contrast off pink.

### Slice 4 — Landlord tracking (P2, optional)

Waiting on office vs in progress on the landlord queue, Home for Normal new work, search. Not required to fix this admin session.

---

## 5. Technical fixes by impact

| Pri | Fix | If skipped | Slice |
| --- | --- | --- | --- |
| P0 | Admin-only ribbon handoff from list/Home via `last-tenant-submit` | Submit-then-switch still opens Dashboard or an unfiltered oldest-first Needs list | 1 |
| P0 | Keep `/maintenance/:id` only for Admin switch | Opening the row then switching still dumps Dashboard | 1 |
| P0 | `buildAttention` tier-3 newest-first + in-memory handoff pin on `ranked` before slice | Phone top 3 stays Bathroom / Furnace / Faucet; pin never runs if storage is cleared in the same switch | 1 |
| P0 | Exclusive intake labels on admin list **and** `nextStepFor` | Priced+offered still reads “Not assigned yet” / “Assign a team member” | 2 |
| P0 | Needs recommended `emergency-then-newest` + sort key bump | New Normal stays last, or a stored column sort hides the default | 2 |
| P0 | In-sheet mapped Assign errors | Phone failures unreadable | 3 |
| P1 | Request-page intake line (copy only) | Cost easy to skip under Assign | 2 |
| P1 | Sheet scroll + readable ribbon errors | Clipping; 11px pink-bar switch errors | 3 |
| P2 | Landlord waiting-on-office queue | Owners still hunt Open | 4 |

---

## 6. Acceptance criteria

### Ribbon and landing

- Tenant submit on Requests or Home, ribbon → Admin: lands on `/maintenance/<id>` or Needs action with `?q=` equal to that title. The new title is visible without Show all.
- Tenant already on `/maintenance/:id`, ribbon → Admin: stays on that id.
- Admin from the **login** page (or `onDemoSignedIn`) still opens `/dashboard`.
- Ribbon → Landlord or Maintenance still opens `ROLE_HOME` even from a request URL.
- Ribbon → Admin from tenant `/home` does **not** render a blank admin shell.

### Attention

- Phone window is `allItems[0..2]` after ranking, never a slice of Needs action.
- Without handoff: one Verify + one High + new Normal → that Normal is **third** (in the phone top 3). Two Verify + one High, or one Verify + two High, + new Normal → that Normal is **fourth** (pin required).
- With in-memory handoff id: that `WorkOrder.id` is `allItems[0]` and `items[0]` on 375px. Missing id does not add a row.

### Admin intake

- Offered rows (Kitchen faucet, Bathroom outlet) say **Offered to workers**, not Ready to assign.
- Unpriced (Front door, Hallway light, new submit) say **Set cost**. Assign remains enabled.
- Both prices, no `offered_at`: **Ready to assign**.
- Tenant/landlord/worker New rows still say **Not assigned yet**.
- Search by the submitted title finds the row at 375px.

### Needs sort

- Emergency first, then newest among the rest. A new Normal is above Front door, Hallway light, **and Bathroom outlet** (High). Exact fixture order in §3.2. Stored pre-v2 sorts do not apply (key bump).

### Mobile errors

- Failed Assign on 375×667 with the staging ribbon: alert in or immediately above the sheet, not under the ribbon.
- Alert text is a mapped next-step sentence, not `err.message`. Errors do not auto-dismiss. Text wraps.

---

## 7. Tests

| Layer | Case |
| --- | --- |
| Unit | `adminIntakeLabel`: offered vs one price missing vs both prices vs virgin |
| Unit | Needs `emergency-then-newest`: five seed Needs rows + newer Normal in the exact §3.2 order (new Normal above Bathroom outlet) |
| Unit | `buildAttention` without handoff: one Verify + one High → new Normal is third (in phone slice). Two Verify + one High, and one Verify + two High → new Normal is fourth (out of slice) |
| Unit | `buildAttention` with in-memory handoff `WorkOrder.id`: that row is `allItems[0]` and `items[0]`; unknown id leaves ranking unchanged |
| Unit | Error mapper: permission / check / network → stable copy; unknown → fallback sentence |
| Unit | Tenant or landlord list still contains “Not assigned yet” |
| UI / smoke | Admin from login → `/dashboard`. Admin from `/maintenance/:id` → that id. Admin from `/home` and `/maintenance` with handoff → request or `?q=`. Landlord and Maintenance from a request URL → `ROLE_HOME` |
| UI e2e | Unique tenant title → Admin switch → row visible with **Set cost** |
| UI e2e (375) | Fail `updateWorkOrder` on Assign with dialog open; `role="alert"` in viewport; mapped copy; not truncated |
| Manual | Click-through: Tenant submit → ribbon Admin → that title → Cost on virgin New → Assign. Login Admin still Dashboard |

---

## 8. Implementation order

1. Slice 3 mobile errors.
2. Slice 1 handoff + Attention rank/pin (including `buildAttention` tests).
3. Slice 2 intake labels + Needs sort.
4. Slice 4 only if owners still need landlord tracking.

---

## 9. Key paths

| Area | Paths |
| --- | --- |
| Ribbon / login home | `src/client/app.tsx`, `staging-ribbon.tsx`, `safe-redirect.ts` |
| Tenant submit stay-on-page | `tenant-requests-page.tsx`, `tenant-home-page.tsx` |
| Handoff (new) | `src/client/lib/last-tenant-submit.ts` |
| Attention | `src/client/lib/admin-dashboard.ts` (`buildAttention`, `nextStepFor`, `TIER`), `mobile-admin-dashboard.tsx` |
| Needs action | `maintenance-page.tsx`, `request-list-sort.ts` |
| Shared next step (do not change New) | `src/client/lib/request-status.ts` `requestNextStep` |
| Admin list row | `request-list-row.tsx` |
| Assign / errors | `request-detail-page.tsx`, `floating-banner.tsx` |
| Mapping | `src/client/lib/mappers.ts` (`offered_at`) |
| Seed / click-through | `tests/emulator/seed.ts`, `docs/staging/CLICK_THROUGH.md` |
