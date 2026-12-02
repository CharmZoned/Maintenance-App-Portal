# Landlord Gopher AI delivery pilot

Use the [AI Pilot project view](https://github.com/users/CharmZoned/projects/1/views/3) for Maintenance-App-Portal work. Set AI Pilot Stage so a project draft, linked issue, or pull request appears in the view. Start with existing work when it already has a PR. Keep its linked issue and document pending decisions in the PR.

## Handoffs

| AI Pilot Stage | Who moves it forward |
| --- | --- |
| Intake | The project manager records scope, acceptance criteria, and test roles in a project draft or linked issue. Apply `ai:pilot` to the portal PR once it exists. |
| Design | Use this stage when there is a design decision. Record the design request on the item and apply `ai:design-needed` if it has a portal PR. Claude Code uses its connected Figma MCP for editable frames when requested. |
| Owner approval | The project manager records the proposed scope on the project draft or in an issue or PR comment. Include the exact Figma frames and revision for a visual change, and note which decisions remain open. The owner reviews this comment before authorizing implementation. |
| Implementation | On a labeled portal PR, the owner comments `/pilot approve <handoff comment URL>`. GitHub applies `ai:implementation-approved`. For a project draft or linked issue, record the owner’s approval with the scope before starting Claude. Give Claude the approval and handoff in the connected session. Continue an existing PR on its branch, or open a draft PR into `staging`. |
| Review and QA | Run CI, review the current commit with Bugbot, and collect the preview or documentation verification. Capture outstanding findings and follow-up work on the PR. |
| Owner acceptance | The product owner reviews the QA evidence and accepts the current commit in the PR before a human merges it into `staging`. |
| Done | The project manager records the accepted PR and any required staging verification, then marks the pilot item Done. |

The portal repository uses project drafts and linked issues for intake. GitHub Issues is disabled there. The portal PR labels and commands apply once a PR exists. On a portal PR use `ai:blocked` and record the reason when work is waiting on a decision or access. Use the same stage while the blocker is being resolved. Track draft decisions in the project item. The AI Pilot Stage field is updated by the project manager or owner. The existing project Status workflows still handle the broader board.

A pilot approval names one handoff. Keep the approved comment intact and record revisions in a new comment. Remove `ai:implementation-approved` and record a fresh handoff before implementing material changes to that scope or design. Claude checks the owner’s current approval comment and the linked scope before edits. GitHub labels route work and record approval. Start Claude from the authenticated session for this pilot.

## Review and QA

1. Bring the PR out of draft when its changes and evidence are ready. Cursor Bugbot runs through the existing GitHub integration. Review the latest commit and close conversations once the fix or decision is recorded. A user can comment `bugbot run` if a current review is missing.
2. The owner can comment `/pilot qa` on an enrolled, same-repository PR into `staging`. The workflow checks the current commit for successful `typecheck / build / test` and `browser smoke (emulator)` jobs, Bugbot evidence, and open current Bugbot findings. Review any applicable outdated findings in the PR discussion.
3. For changes outside `docs/`, the workflow also checks for a successful Vercel deployment. Open the linked protected preview for runtime changes. Confirm the staging or preview ribbon and the staging Supabase project, then exercise the affected roles using synthetic QA data. Record the preview URL, commit, roles, outcomes, and any applicable desktop or phone coverage. Pure documentation changes can record reviewed files and links as QA evidence.
4. For changes under `supabase/`, the workflow requires a successful `Supabase Preview` check. A skipped check leaves the pilot at QA. Record migration and role-access test evidence from a disposable local environment. The repository’s Vercel previews share the staging database, so verify schema-dependent behavior after an owner-approved staging merge and before any release.
5. The `AI pilot / QA` status reports automated evidence for one commit. Recheck after a new push. The owner reviews the walkthrough and records acceptance on the PR. The existing required branch rules still govern merging.

Use the protected preview and staging configuration in [ADR-0008](../adr/0008-pr-previews.md). The existing staging smoke workflow is available for the approved staging site or allowlisted preview hosts. Count it as evidence only when the browser tests actually ran. Production promotion follows the separate [release process](../adr/0001-environments-and-promotion.md).

The workflow listens on the repository’s default branch, `staging`. Its label handoff and owner commands become available when the setup PR merges there. The workflow uses the GitHub Actions token for issue labels and QA statuses. Figma authentication stays in Claude Code.
