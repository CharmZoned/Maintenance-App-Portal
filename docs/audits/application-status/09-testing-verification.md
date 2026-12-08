# 09 — Testing and Verification Report

**Assessment date:** 2026-12-08 (America/New_York)  
**Rule:** Static code inspection ≠ successful end-to-end testing. Hosted multi-role runs were **not** executed with live credentials this pass.

---

## Automated suite run (this pass)

| Command | Result | Artifact |
|---------|--------|----------|
| `pnpm test` (full Vitest config as invoked) | **1827 passed**, 8 skipped, 53 todo; 120 files passed, 1 skipped | `/opt/cursor/artifacts/wf1-w1-test-run.log` |
| Duration | ~50s | — |

Includes unit + emulator DB tests: workflows wf1–wf6, requirements r1–r10, w0/w1 schema, notifications, listings, settings procedures, etc. Concurrency suite skipped (`DATABASE_URL` unset).

**Verified:** Legacy maintenance lifecycle tests **pass** in emulator (`tests/workflows/wf1-maintenance-lifecycle.test.ts`, `wf5-request-completion.test.ts`, `wf3-worker-job-pool.test.ts`, `w1-schema.test.ts`).

---

## I. Scenario matrix

| Test scenario | Preconditions | Expected | Actual | Result | Evidence |
|---------------|---------------|----------|--------|--------|----------|
| User authentication (emulator personas) | Harness world | Login/role claims | Covered by r1/wf2/wf4 | **Pass** (automated) | Vitest |
| Role-based access matrix | Emulator | Deny cross-tenant/landlord/worker | r7 | **Pass** | Vitest |
| Property/unit management | Emulator | CRUD + RLS | r3 | **Pass** | Vitest |
| Tenant/landlord associations | Emulator | Lease links | r3 / r7 | **Pass** | Vitest |
| MR create by tenant | Emulator | Insert + visibility | wf1, r4 | **Pass** | Vitest |
| MR create by landlord | Emulator | Insert owned property | r4, landlord report unit tests | **Pass** | Vitest |
| MR create by admin | Emulator | Create | wf1 | **Pass** | Vitest |
| Landlord request verification | — | Approve/reject scope | Feature absent | **Fail / N/A** | Code audit |
| Worker assignment | Emulator | Admin assign (+ price) | wf1; price-before-assign migration | **Pass** | Vitest |
| Pricing submission by worker | — | Worker propose | Admin-only prices | **Fail / N/A** | Code audit |
| Landlord pricing approval | — | Approve before schedule | Absent | **Fail / N/A** | Code audit |
| Administrative scheduling | Emulator | Schedule fields | wf1 | **Pass** | Vitest |
| Maintenance completion + photo | Emulator | Closed + photo rules | wf5 | **Pass** | Vitest |
| Admin completion verification | — | Separate verify | Absent (worker closes) | **Fail / N/A** | Code audit |
| Request closure by admin | — | After verify | Collapsed into worker close | **Fail / N/A** as specified | Code audit |
| Messaging | Emulator | Office + comments | r6 | **Pass** | Vitest |
| Document access | Emulator | Visibility isolation | r5 | **Pass** | Vitest |
| Notifications | Emulator | Capture/prefs paths | r6 / wf6 (some skipped) | **Pass / Partial** | Vitest |
| Payment record / Zelle verify | Emulator | Admin ledger RPCs | r7 / r9 | **Pass** | Vitest |
| Tenant Stripe/ACH/Zelle pay | — | Pay succeeds | UI disabled | **Not tested** (intentionally unavailable) | FE source |
| Hosted staging 4-role click-through | Staging credentials | Same as expected workflow | **Not run** | **Not tested** | Access limitation |
| Production non-destructive probe | Prod credentials | Legacy subset | **Not run** (no prod writes/policy) | **Not tested** | Constraint |
| Playwright browser E2E locally | Browser + emulator | wf1 lifecycle | **Not re-run this pass** | **Not tested here** | Suite exists: `tests/e2e/wf1-maintenance-lifecycle.spec.ts` |

---

## Coverage notes

**Well covered (automated):** legacy happy path; RLS; documents; account approval; worker pool RPCs; completion photo rules; W1 schema presence; listings; notification DB controls.

**Not covered for desired product workflow:** landlord scope verify; worker price negotiation; landlord price approve/reject; admin verify-then-close; cancel/reject/pricing-revision statuses; v2 RPC product flows (RPCs missing).

---

## Limitations

1. No production record creation.  
2. No hosted staging credentialed UI walkthrough this pass.  
3. Playwright smoke/e2e not executed in this audit run (Vitest only).  
4. Concurrency tests need `DATABASE_URL`.  
5. Passing emulator tests prove migration SQL + harness behavior — not Vercel hosting, DNS, or provider email/push delivery.
