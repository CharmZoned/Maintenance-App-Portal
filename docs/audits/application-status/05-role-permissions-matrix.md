# 05 — Role and Permissions Matrix

**Assessment date:** 2026-12-08 (America/New_York)  
**Sources:** `role-visibility.ts`, RLS helpers, `protect_maintenance_request`, r7 permissions tests  
**Roles:** Admin · Landlord · Tenant · Maintenance worker

Legend: **Y** = allowed · **N** = denied · **P** = partial / conditional · **UI** = hidden or disabled in UI only (verify backend) · **—** = N/A

---

## F. Permissions matrix (live / v1)

### Portfolio and people

| Action | Admin | Landlord | Tenant | Worker | Backend enforcement |
|--------|-------|----------|--------|--------|---------------------|
| Create/edit/delete properties & units | Y | N | N | N | RLS + `canMutatePortfolio` admin-only |
| View owned properties/units | Y | Y (owned) | Y (own unit) | P (assignment context) | Ownership helpers |
| Manage leases | Y | N | N | N | Admin RLS |
| Manage tenants / landlords / staff | Y | N | N | N | Admin RPCs/RLS |
| Approve accounts / assign roles | Y | N | N | N | SECURITY DEFINER RPCs |

### Maintenance

| Action | Admin | Landlord | Tenant | Worker | Backend vs UI |
|--------|-------|----------|--------|--------|---------------|
| Create request | Y | Y (owned) | Y (own unit) | N | **Backend** insert RLS |
| View request | Y | Y (owned) | Y (own / allowed) | Y (assigned; pool preview if offered) | **Backend** SELECT RLS |
| Edit request details | Y | N | N | N | **Backend** update helper |
| Approve/reject scope | N | N | N | N | Missing feature |
| Assign / reassign worker | Y | N | N | N | Admin UPDATE |
| Submit / set pricing | Y | N (read landlord price) | N | N (read worker price) | Price table RLS |
| Approve pricing | N | N | N | N | Missing live; schema only |
| Schedule / reschedule | Y | N | N | N | Protect trigger |
| Start / hold / complete | Y | N | N | Y (assigned) | Protect + photo rules |
| Verify completion | N* | N | P (fix check) | N | *Admin can force status; no verify gate |
| Close request | Y/P | N | N | Y (complete→Closed) | Worker close allowed |
| Upload maintenance photos | Y | N | Y (own open) | Y (assigned rules) | Storage bind + caps |
| Internal staff notes | Y | N | N | Y (staff notes table) | Separate table RLS |
| Delete request | Y | N | N | N | Admin |

### Documents, messages, money

| Action | Admin | Landlord | Tenant | Worker | Notes |
|--------|-------|----------|--------|--------|-------|
| Upload property documents | Y | Y (own props) | P (tenant upload path) | N | Visibility rules |
| Download docs by visibility | Y | Y | Y | N (documents route clamped) | RLS |
| Send/receive office messages | Y | Y | Y | Y | Threads |
| Start new office conversation | P | P | P | P | Admin “new” = coming soon |
| View rent ledger / charges | Y | Y (owned) | Y (own) | N | Worker denied ledger |
| Record / delete payments | Y | N | N | N | Payment RPCs |
| Tenant card/ACH/Zelle pay | UI off | — | UI off | — | Overlays disabled |
| Access lease PII / income | Y | P | own | **N** (masked) | `private.tenants` view masking |

### Listings / settings

| Action | Admin | Landlord | Tenant | Worker |
|--------|-------|----------|--------|--------|
| Publish website listings | Y | N | N | N |
| Office settings | Y | N | N | N |
| Account self prefs | Y | Y | Y | Y |

---

## Expected vs actual discrepancies (desired workflow)

| Expected (product audit ask) | Actual | Risk |
|------------------------------|--------|------|
| Landlord verifies then approves price before schedule | Neither gate exists | Work can proceed without owner price OK |
| Worker proposes price | Admin sets prices | Business process mismatch |
| Admin verifies before close | Worker close is terminal | Quality control gap |
| Workers never see leases/financials | Largely enforced (masking + route clamps) | Keep regression tests |
| Tenants only own unit | Enforced by RLS | OK |
| Landlords only owned properties | Enforced by helpers | OK |

---

## Security notes

**Verified positives**

- Authorization from `user_roles` + approved status, not `user_metadata`  
- FORCE RLS on core domain tables  
- Split worker/landlord price tables reduce accidental column leakage  
- Storage path binding for photos/docs  
- Payment writes via RPCs  
- Tenant PII masked from maintenance role  

**Risks / advisories**

- Many SECURITY DEFINER RPCs callable by `authenticated` — correct if body-gated; residual BOLA risk if a body regresses (r7 covers major cases)  
- Private schema tables with RLS off but **ungranted** to JWT roles (advisor noise; grants verified empty for most)  
- Notification edge functions `verify_jwt=false` compensated by shared secrets  
- Production lag means newer ACL migrations may be **absent** on live customer DB  
- Frontend route clamps are **not** a security boundary — RLS is  

**Distinction:** UI hiding (e.g. pay buttons, self-claim) ≠ authorization. Backend must remain authoritative.

---

## Test evidence

- `tests/requirements/r7-permissions.test.ts` — broad RLS matrix  
- `tests/requirements/r4-maintenance-requests.test.ts` — submit isolation  
- `tests/requirements/r5-property-documents.test.ts` — doc visibility  
- `tests/e2e/request-page-roles.spec.ts` — landlord read-only / worker gates  

Hosted staging multi-role click-through: **not re-run** this pass (see testing report).
