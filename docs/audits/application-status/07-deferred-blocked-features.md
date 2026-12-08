# 07 — On-Hold, Deferred, and Blocked Feature Register

**Assessment date:** 2026-12-08 (America/New_York)  
**Rule:** Only mark **On Hold** when documented as intentional. Stale activity alone ≠ on hold. Unknown reasons stay **Unknown**.

---

## G. Register

| Feature / initiative | Original scope | Current status | Why stopped | Related PRs / docs | Remaining work | Dependencies | Business impact | Reuse? | Launch required? | Next action |
|----------------------|----------------|----------------|-------------|--------------------|----------------|--------------|-----------------|--------|------------------|-------------|
| Stripe card/ACH online pay | Tenant self-pay | On Hold / Placeholder UI | Intentional deferred cycle | #149 plan; overlays disabled | Edge deploy + FE wire + ops | Stripe account, PCI, product rules | High for rent collection automation | Yes (functions exist) | **No** for MVP ops if Zelle/manual OK | Keep hold; schedule payments epic |
| Stripe Connect / payouts | Owner payouts | Not Started | Same payments cycle | Stripe plan | Design + build | Merchant-of-record decisions | Medium | Plan only | No | After core Stripe |
| Phase 6 / R6 SMS & blasts | 2-way SMS, email blasts | On Hold | Owner NO / WS-L hold historically | deferred-work | Product + providers | Providers | Medium | Partial notify infra | No | Reopen when staffing |
| Web push live send | Push to devices | Partially Implemented / gated | Fences + provider config | #144 capture; closed #140 | Provider secrets, enable fences carefully | VAPID, edge functions | Medium | Yes | No for demo | Ops enablement later |
| Zillow / syndication | IDX sync research | On Hold | Owner NO Wave 3 | WS-P | Research spike | Legal/ToS | Low–Med | No | No | Owner reopen |
| Website visual / WP cutover | Next.js site live; retire WP | On Hold / Blocked on owner | Owner ops + DNS | deferred-work roadmap #3 | Deploy marketing site; DNS | Hostnames (O7) | High brand/security (WP noted compromised historically) | Website repo | Soft for portal MVP | Owner go-ahead |
| Portal custom hostnames | Production/staging URLs | Blocked on owner | Build plan Phases 3–4 | BUILD_PLAN O7 | DNS + Vercel domains | Owner | High for “real” prod | Vercel project exists | Yes for branded launch | Owner chooses hostnames |
| Landlord portfolio CRUD | Landlord self-serve create/edit | On Hold / deferred by design | Thin read-only shell intentional | deferred-work; use-app-state | Full product scope | Product | Medium | Patterns exist | No for admin-led ops | Scope when landlord MVP expands |
| Invite-only auth | Disable public signup | On Hold | Product chose pending signup | deferred-work | Auth setting + UX | Abuse signal | Low–Med | — | No | Revisit if abuse |
| Maintenance v2 Wave 2 RPCs/UI | Offers, approvals, verify-close | In Progress **off staging** / Blocked for merge | Unmerged; conflicts; contract incomplete on staging | sweet-planck #122/#135; trusting-babbage | Implement/reconcile RPCs + UIs + E2E | Flag, decisions | **Critical** for desired workflow | Schema + plans yes | **Yes** if desired lifecycle is launch criteria | Rebase/slice from current staging |
| Worker self-claim | Pool accept/release UX | Partially Implemented (flag off) | Launch default assign-by-admin | feature-flags | Enable + QA | Ops preference | Medium | RPCs exist | No | Product toggle decision |
| Staff work profile | Worker phone profile | Partially Implemented (flag off) | Flag default off | feature-flags | Enable + QA | — | Low | Code exists | No | Optional |
| Admin new conversation | Start office thread from UI | Placeholder | Explicit coming soon | admin-messages-page | Build composer flow | Chat hardening plan | Medium | Inbox exists | Soft | Small FE epic |
| Tenant doc preview / e-sign | In-app preview & signature | Not Started | TODOs in tenant docs | tenant-documents-page | Product + vendor | Legal | Medium | — | No | Backlog |
| Reporting / exports | Admin reports; tenant export | Not Started / disabled | Placeholder | payment-ledger-view | Define reports | — | Medium | — | No | P2/P3 |
| Dashboard SQL aggregates | Perf at scale | Deferred | Needs migration PR | deferred-work | Index + RPC | Scale | Low until large portfolios | — | No | When latency visible |
| Calendar lean queries | Perf | Deferred | Thin calendar intentional | deferred-work | Query scope | Scale | Low | — | No | Later |
| AI delivery pilot | Scaffolding | Abandoned / Unknown reason | #154 closed unmerged | #154 | Unknown | — | Low | Maybe | No | Confirm archive |
| Notification delivery PRs #139–141 | Delivery workers / UX / QA | Abandoned open merge | Closed; #144 shipped capture | Branches still ahead | Diff salvage | — | Medium | Likely partial | No | Cherry-pick review |

---

## Intentionally deferred vs unfinished

| Intentionally deferred (documented) | Unfinished / incomplete (not “on hold”) |
|-------------------------------------|-----------------------------------------|
| Stripe cycle, Zillow research, website visuals staffing, invite-only auth, landlord full CRUD, some perf items | Desired maintenance approval/verify steps, Wave 2 RPCs on staging, production migration catch-up, admin new conversation, tenant pay wiring, terminology #155/#156 |

---

## Blocked items (dependency unresolved)

1. **Production release** — migration/code drift + owner Phase 4 actions.  
2. **#156** — blocked on #155.  
3. **Desired lifecycle demo claim** — blocked on Wave 2 implementation + decisions.  
4. **Marketing↔portal CTAs** — blocked on hostnames / website env.
