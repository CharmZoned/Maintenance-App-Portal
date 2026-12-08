# 02 — Open Pull Request Audit

**Assessment date:** 2026-12-08 (America/New_York)  
**Repo:** [CharmZoned/Maintenance-App-Portal](https://github.com/CharmZoned/Maintenance-App-Portal)  
**Default branch:** `staging` · **Production branch:** `main`

---

## Open PR status matrix

| PR | Title | Link | Source → Target | Draft | Mergeable | Reviews | CI | Linked issues | Verdict | Recommended action |
|----|-------|------|-----------------|-------|-----------|---------|----|---------------|---------|--------------------|
| **155** | feat(copy): apply approved terminology across the portal | [PR #155](https://github.com/CharmZoned/Maintenance-App-Portal/pull/155) | `claude/youthful-wright-rlge81` → **`staging`** | No | **MERGEABLE** | No formal APPROVE; Bugbot threads addressed by author | **Green:** typecheck/build/test, browser smoke, concurrency; release source SKIPPED; Vercel SUCCESS; Supabase Preview SKIPPED | None (Issues disabled) | **Ready** after owner visual/role preview | Merge to `staging` |
| **156** | Terminology: decide the 102 pending dictionary rows and align app copy | [PR #156](https://github.com/CharmZoned/Maintenance-App-Portal/pull/156) | `claude/youthful-wright-rlge81-dictionary-decisions` → **`claude/youthful-wright-rlge81`** | No | MERGEABLE *into stack base* | No reviews | **No GitHub CI** (base ≠ staging/main); Vercel SUCCESS; Supabase Preview SKIPPED | None | **Blocked on #155** | After #155 merges: retarget to `staging`, rebase, wait for full CI, resolve open product questions in PR body, then merge |

### PR #155 details (Verified)

- Head: `0c14cc7` (as of audit PR view)  
- Purpose: Apply approved terminology decisions from [#153](https://github.com/CharmZoned/Maintenance-App-Portal/pull/153) across portal copy  
- Risks: Low functional risk (copy); still warrants role-shell visual check  
- Dependencies: None  

### PR #156 details (Verified)

- Explicitly stacked on #155  
- Purpose: Decide remaining dictionary rows and align copy  
- Risks: Product wording decisions still called out in PR body  
- Dependencies: **#155**  

---

## Recent merged work on staging (context)

Tip of staging is merge of **#153** (terminology audit docs). Same day / prior window also landed (non-exhaustive): website listing publishing (#152), require worker price before assign (#151), account + office settings (#150), Stripe architecture **plan** (#149), notifications capture (#144), mobile home/calendar UX, Maintenance v2 **Wave 0 + Wave 1** (#129/#128), landlord follow-ups / RLS.

**Verified:** Waves **2–3 were never merged to `staging`**. PRs #122 / #135 merged only into intermediate stack branches under `claude/sweet-planck-ckopqu*`.

---

## Staging vs production

| Metric | Value | Evidence |
|--------|-------|----------|
| Commits `main..staging` | **391** | `git log --oneline origin/main..origin/staging \| wc -l` |
| Release PR `staging → main` | **None** in recent history | GitHub / compare |
| Production Vercel deploys for `main` | **0 found** | Vercel `list_deployments` branch=`main` |
| Staging Vercel preview @ tip | READY `1ef937c` | `dpl_3qNtJURDKCXXyAeFB66zQduBwqqc` |

**Implication:** Merged-to-staging ≠ deployed-to-production. Do not assume customers have staging features.

---

## Stale / unmerged branches (high signal)

| Branch | Ahead of staging (approx.) | Notes | Recommendation |
|--------|----------------------------|-------|----------------|
| `claude/youthful-wright-rlge81` | ~15 | Open #155 | Keep until merge |
| `claude/youthful-wright-rlge81-dictionary-decisions` | ~20 | Open #156 | Keep until merge |
| `claude/sweet-planck-ckopqu` (+ wave tips) | **~60** | Waves 2–3; **conflicts** with current staging (~13 files in dry-run) | Rebase/slice or retire; do not force-merge |
| `claude/trusting-babbage-a4ebdb` | ~3 | Newer “W2 slice 2.0” on current staging; Vercel previews exist; **no open PR** | Preferred Wave 2 vehicle candidate |
| `cursor/notification-delivery-dcb5` etc. | ~4 | Closed #139–#141 | Diff vs shipped #144 before cherry-pick |
| Many `codex/*` / `cursor/*` with ahead=0 | 0 | Leftover tips | Safe delete candidates after confirm |

---

## Overlaps and conflicts

- **#155 / #156:** intentional stack on terminology — merge sequentially.  
- **sweet-planck vs staging:** content conflicts with request detail, notifications, settings, feature-flags, portal-nav, types, tests. Terminology merge will widen the rebase gap.  
- **trusting-babbage vs sweet-planck:** overlapping Wave 2 intent — pick one lineage.

---

## Recommended safe merge sequence

1. Merge **#155 → staging**.  
2. Retarget/rebase **#156 → staging**, run full CI, merge.  
3. **Do not** merge `claude/sweet-planck-ckopqu` until rebased onto post-terminology staging **or** continue from `claude/trusting-babbage-a4ebdb` in small PRs.  
4. Open a deliberate **`staging → main` release PR** only for a reviewed migration subset with v2 flag remaining **false** (see readiness + backlog docs).  
5. Triage closed notification branches for salvageable commits.  
6. Delete confirmed leftover tips (ahead=0).

---

## Issues / projects

| Item | Status |
|------|--------|
| GitHub Issues | **Disabled** |
| GitHub Projects V2 | Empty |
| Backlog SoT | `docs/deferred-work.md`, `docs/plans/*`, `docs/staging/BUILD_PLAN.md` |

---

## Unknowns

- Exact owner intent for closing #154 (AI pilot) without merge.  
- Whether residual commits on closed notification branches still matter after #144.  
- Whether branch protection “required checks” owner click (O3) is fully complete — docs say owner must mark checks required.
