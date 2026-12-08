# 08 — Technical Debt and Risk Register

**Assessment date:** 2026-12-08 (America/New_York)

Severity: **Critical** · **High** · **Medium** · **Low**

---

## H. Register

| ID | Issue | Severity | Impact | Components | Evidence | Remediation |
|----|-------|----------|--------|------------|----------|-------------|
| R1 | Staging ahead of production by ~391 commits / ~58 migrations | Critical | Prod cannot run current portal features safely; false sense of “shipped” | Git, Supabase, Vercel | compare; list_migrations; no main Vercel deploys | Staged release PR; migrate prod; keep v2 flag off |
| R2 | Desired maintenance lifecycle marketed vs legacy reality | Critical | Broken client expectations; ops workarounds | Maintenance FE/BE | Workflow audit | Align messaging; ship Wave 2 or formally accept legacy |
| R3 | Wave 2 unmerged / conflicting branches | High | Rework, duplicate effort, merge pain | sweet-planck, trusting-babbage | PR #122/#135; conflicts | Single lineage; small PRs onto staging |
| R4 | Worker completion auto-closes without admin verify | High | Quality control gap | Complete flow, protect trigger | wf5; code paths | v2 work_completed + verify-close |
| R5 | No landlord price approval gate | High | Cost risk for owners | Pricing, schedule | No RPC/UI | Wave 2 landlord decide + enforce |
| R6 | Tenant pay overlays disabled + hardcoded Zelle example | Medium | Confusing UX if demoed | `zelle-overlay.tsx`, pay views | Source | Hide CTAs or finish Stripe cycle |
| R7 | Admin new conversation “coming soon” | Medium | Incomplete messaging | admin-messages-page | Source | Implement or remove button |
| R8 | Notification send fences / provider config incomplete | Medium | Bell without reliable delivery | edge functions, Settings | Ops docs; functions on staging only | Controlled enablement |
| R9 | Feature flags off for self-claim / work profile | Low–Med | Dead code paths if forgotten | feature-flags | Source | Document launch posture |
| R10 | Select controlled/uncontrolled warnings in landlord report tests | Low | A11y/React hygiene | landlord-report-issue-page | Test stderr this pass | Fix controlled Select |
| R11 | Dialog missing Description warnings | Low | A11y | request-detail dialogs | Test stderr | Add DialogDescription |
| R12 | README feature list outdated (mentions cancelled status, vendors primary) | Medium | Doc drift | README.md | Compare to request-status | Refresh README against live statuses |
| R13 | GitHub Issues disabled | Medium | No issue tracker in-repo | GitHub | API | Enable issues or keep docs backlog discipline |
| R14 | Supabase Preview check skipped | Medium | Weak migration CI gate | GitHub checks | PR #155 rollup | Fix preview pipeline (BUILD_PLAN notes) |
| R15 | Large SECURITY DEFINER surface | Medium | Authz regression risk | RPCs | Advisors; r7 | Keep r7 green; audit on change |
| R16 | Production Auth settings not agent-readable | Medium | Staging/prod Auth mismatch risk | Supabase Auth | BUILD_PLAN | Owner confirm checklist |
| R17 | Legacy Vendors table retained | Low | Confusion | schema | Migrations | Continue deprecation path |
| R18 | Mock/legacy message modules | Low | Confusion for agents | tenant-messages-mock | Comments | Keep tests-only; don’t wire |
| R19 | Concurrent admin lease races residual | Low | Rare TOCTOU | leases | deferred-work | RPC transaction if prod collisions |
| R20 | Mobile = responsive web only | Medium (if native expected) | Store submission N/A | docs | plans | Clarify product packaging |
| R21 | WordPress marketing historically compromised | High (brand) | Spam/redirect risk if still live | deferred-work | Docs claim | Cut over DNS when ready |
| R22 | Terminology stack open (#155/#156) | Low–Med | Copy inconsistency until merge | Portal copy | Open PRs | Merge sequence |
| R23 | Missing E2E for desired approval/verify steps | High | Regressions invisible | tests | Suite inventory | Add when Wave 2 lands |
| R24 | Staging Vercel `target: null` previews | Medium | Unclear “official” staging URL | Vercel | list_deployments | Finish Phase 3–4 hosting |

---

## Quality themes

- **Placeholders:** pay CTAs, new conversation, export unavailable, support “To be confirmed”  
- **Inconsistent terminology:** actively being fixed via #155/#156 after #153 decisions  
- **Test suite strength:** high for legacy; gap for desired workflow  
- **Docs:** rich plans; some historical drift (IMPLEMENTATION_PLAN dates, ops staging notes partially superseded by ACTIVE staging DB)
