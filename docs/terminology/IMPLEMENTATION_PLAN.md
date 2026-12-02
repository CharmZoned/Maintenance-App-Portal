# Terminology implementation plan

**Status** · Naming review in progress. The [decision register](TERMINOLOGY_DECISION_REGISTER.md) records the approved wording and outstanding decisions.

Stage each rollout on the portal's `staging` branch. The [dictionary](MASTER_DATA_DICTIONARY.md) maps current copy to persisted values and operations. Use the [conflict analysis](TERMINOLOGY_CONFLICTS.md) to identify changes that depend on a product or workflow decision.

## Approved wording and rollout

| Decision | Approved wording | Implementation and verification |
| --- | --- | --- |
| D01 · Administrator, support contact and directory | **Administrator** for the permission role, **Landlord Gopher Team** for the support contact and **Landlord Gopher Team Directory** for the directory title | Phases 1–4. Align Account and role-management copy, use the approved team name in support panels, and use the exact title for the Team directory in People. Verify the heading, support contact and accessible names at mobile and desktop widths. [Account labels](../../src/client/components/people/account-labels.ts) · [Support contact](../../src/client/components/patterns/support-contact-notice.tsx) · [People](../../src/client/components/people/people-page.tsx) |
| D02 · Ownership role and record | **Landlord**, **Landlords**, **Landlord record** | Phases 1–3 and 5. Align sign-up, account review, portal chrome, People and property record labels with the approved role. Use **Landlord portal** for the matching workspace. Verify the display labels map to the existing `landlord` role and linked record. [Sign-up](../../src/client/components/auth/login-page.tsx) · [Account labels](../../src/client/components/people/account-labels.ts) · [Portal navigation](../../src/client/lib/portal-nav.ts) |
| D03 · Maintenance role and directory record | **Maintenance technician** for the access role and **Team member** for the directory record | Phases 1–3 and 5. Align sign-in guidance, account review and workspace role labels. Verify the chooser and People copy for technicians and directory members with unlinked accounts. [Account labels](../../src/client/components/people/account-labels.ts) · [Team member form](../../src/client/components/people/team-member-dialog.tsx) |
| D04 · Account review | **Requested access**, **Portal role**, **Link profile** | Phases 1 and 3. Use the terms for the applicant's selection, assigned access role and profile-link action in account review and People. Verify linked, unlinked and pending account states. [Account assignment](../../src/client/components/people/assign-account-dialog.tsx) · [User accounts](../../src/client/components/users/users-page.tsx) |

## 1. User-facing copy and buttons

Start with the approved high-frequency maintenance and onboarding flows. Update the tenant Home and Requests entry actions, tenant and owner form titles and submit actions, administrator intake, and outcomes for submission, partial photo success and retry. Use separate wording for assignment, scheduling, hold, completion and tenant confirmation. Update button labels, form labels and validation together with accessible names.

- Primary files · [Tenant home](../../src/client/components/home/tenant-home-page.tsx), [tenant requests](../../src/client/components/maintenance/tenant-requests-page.tsx), [tenant form](../../src/client/components/maintenance/tenant-submit-dialog.tsx), [owner form](../../src/client/components/maintenance/landlord-report-issue-page.tsx), [admin intake](../../src/client/components/maintenance/admin-new-request-dialog.tsx), [request detail](../../src/client/components/maintenance/request/request-detail-view.tsx).
- Gate · Product owner approval of role labels, maintenance intake vocabulary, state map and entry permission copy. Validate the effect of each button at its normal entry point, including drafts and errors.
- Risk · Access, prices, publication, membership, assignment, deletion and consent have different business effects. Compare handlers before replacing an alias across screens.

## 2. Navigation and page titles

Pair approved nav labels with their page heading, crumbs, mobile and desktop drawers, back links, empty states and support directions. Cover administrator, property owner, tenant and maintenance-technician shells and the direct routes that remain reachable outside primary navigation. Keep the established route targets and parameters as the compatibility contract for the copy release.

- Primary files · [Portal navigation](../../src/client/lib/portal-nav.ts), [chrome](../../src/client/components/chrome), [router](../../src/client/hooks/use-router.ts), [back links](../../src/client/lib/back-link.ts), [role handoff](../../src/client/lib/safe-redirect.ts), [app route dispatch](../../src/client/app.tsx).
- Gate · Agree on the role-scoped maintenance, rent, account and listing destination names. Check mobile-only links and views, including Recent activity and Calendar.
- Risk · Bookmarks, generated links and persisted menu state may rely on identifiers that resemble display labels. Validate existing URLs and deep-link restoration at login.

## 3. Shared copy, view models and reusable components

Extend existing mappings for role labels, primary navigation, priority, request states, reports and notification categories. Centralize repeated copy around a verified business meaning. Put grammatical variants and accessible summaries beside their shared mapping. Keep copy that depends on audience or channel in its scoped renderer. Reuse form, status chip, retry, confirm and notification components.

- Primary files · [Role and nav labels](../../src/client/lib/portal-nav.ts), [account labels](../../src/client/components/people/account-labels.ts), [request status](../../src/client/lib/request-status.ts), [request timeline](../../src/client/lib/request-timeline.ts), [notification contract](../../src/client/lib/notification-contract.ts), [shared patterns](../../src/client/components/patterns).
- Gate · Maintain tests for every raw status value, legacy nullable fields, a closed/reopened history row and unfamiliar values. For any shared label, verify that its callers use the same projection and count.
- Risk · A reused component can have a different semantic operation by role. Examples include Open request filters, payment balances, staff availability and document audiences.

## 4. Notifications, communication and external copy

Apply the approved event verbs and conversation names to signed-in Notifications and Messages, Account preferences, email templates and device setup. Resolve the shared and internal composer wording and the completed request messaging policy before editing the audience or lifecycle copy. Review the account-approved email promise with the operations owner. Check the marketing-site sign-in handoff, including unconfigured fallback, as a separate repository release.

- Primary files · [Message composer](../../src/client/components/messages/message-composer.tsx), [request timeline composer](../../src/client/components/maintenance/request/request-timeline.tsx), [inbox](../../src/client/lib/inbox.ts), [bell item builder](../../src/client/lib/notifications.ts), [notification panel](../../src/client/components/messages/notifications-panel.tsx), [device setup](../../src/client/components/account/phone-notifications-setup.tsx), [email templates](../../supabase/functions/_shared/notifications/templates.ts), [service worker](../../public/sw.js), [delivery runbook](../../docs/ops/notification-delivery.md).
- Gate · Approve message audience wording, channel labels, current-device versus account scope, and generic lock-screen text. Confirm the hosted Auth templates and status message owner. Run external sending in the configured staging capture or allowlist, using authorized synthetic recipients.
- Risk · Preferences and browser permission represent different controls. Preserve event IDs, preference records, read state, redacted push payload and authorization. Test duplicate suppression, self-notifications, queued versus delivered feedback, and no live financial or contact actions in normal QA.

## 5. Internal code and documentation

Publish the approved glossary and usage guidance in design handoff, click-through, support material, schema notes and the public site's content inventory. Date historical examples and label planned features. Start with the role labels, navigation, request status map, legacy Vendors distinction, current rent views, and notifications copy. Update internal type names only when the owning team can safely update all callers and the change clarifies meaning.

- Primary files · [README](../../README.md), [schema summary](../../docs/supabase-schema.md), [staging click-through](../../docs/staging/CLICK_THROUGH.md), [design handoff](../../docs/figma-handoff/HANDOFF.md), [chat plan](../../docs/plans/chat-hardening-plan.md), [workflow v2 plan](../../docs/plans/maintenance-workflow-v2.md), [types](../../src/client/types.ts), [data adapters](../../src/client/lib/data.ts).
- Dependency · Confirm the canonical decision record first. Coordinate marketing source changes in [landlordgopherwebsite_](https://github.com/CharmZoned/landlordgopherwebsite_).
- Risk · Older plans describe different staging revisions. Label references by commit and environment. Keep technical identifiers discoverable in the dictionary so support, developers and AI-assisted tooling can map language to implementation.

## 6. Database, API and compatibility decisions

The audit identifies display-level changes as the first rollout. A separately approved contract proposal should supply an operational reason, inventory all callers, and have an explicit migration and rollback path. Candidate topics for evaluation include retiring the legacy vendor association, aligning payment method adapters, and enabling the separately gated maintenance workflow. Each has behavioral dependencies beyond naming.

- Evidence · [Generated schema types](../../src/client/types.supabase.ts), [migrations](../../supabase/migrations), [API adapter](../../src/client/lib/data.ts), [workflow v2 RPC contract](../../docs/plans/maintenance-workflow-v2-rpc-contract.md), [database promotion ADR](../../docs/adr/0004-database-promotion.md).
- Dependency · Owners of schema, frontend, marketing projections, notification delivery and any exports or reporting. Record affected rows, historical values, FKs, views, RPC signatures, row policies, grants, event keys and deep links.
- Risk · Renames can break older clients, migrations, notifications, stored bookmarks and public listing consumers. For an approved contract change, use expand/contract with compatibility aliases or adapters, backfill and compare, test permissions and migration order, then retire an alias only after observing caller migration. Validate existing rows and rollback on synthetic staging data.

## 7. Regression and terminology verification

| Path | Minimum coverage before rollout | Existing evidence or entry point |
| --- | --- | --- |
| Sign-in and onboarding | Email-confirmed and unconfirmed, pending, approved, rejected, suspended, linked/unlinked and missing-unit states, all role landings | [Account login](../../tests/requirements/r1-accounts-login.test.ts), [approval](../../tests/requirements/r2-account-approval.test.ts), [role landing](../../tests/smoke/role-landing.spec.ts) |
| Maintenance | Tenant/owner submit, admin create, unit and common area, entry permission, duplicate retry, assign with and without visit, reschedule, start, hold, finish, feedback, reopen, archived/delete confirmation | [Lifecycle](../../tests/e2e/wf1-maintenance-lifecycle.spec.ts), [role-specific detail](../../tests/e2e/request-page-roles.spec.ts), [history migration](../../tests/migrations/maintenance-status-history-read.test.ts) |
| Messages and alerts | Office and request contexts, audience eligibility, completed/closed settings, unread counts, stale deep links, accessible names, 390 px sheet, account/device labels, external template/capture parity | [Messages tests](../../tests/unit/messages.test.ts), [notifications tests](../../tests/unit/notifications.test.ts), [browser notifications](../../tests/e2e/notifications.spec.ts), [delivery tests](../../tests/unit/notification-delivery.test.ts) |
| Properties, money and documents | Owner scope, rent period and waived/partial charges, recorded Zelle vs reported intent, receipt availability, cost visibility, document type and audience, common property vs unit scope | [Zelle verification](../../tests/requirements/r9-zelle-verification.test.ts), [payment model](../../src/client/components/payments/payments-model.test.ts), [document permissions](../../src/client/lib/document-permissions.test.ts), [main-screen smoke](../../tests/smoke/screens.spec.ts) |
| Responsive and accessibility | All four roles at 320, 390 and 430 px and desktop at 1280 px. Check 200% text, overflow, keyboard and focus, announcements, icon accessible names and narrow labels. Include actual iOS installed and Android and desktop browser checks for device notifications. | [Mobile home smoke](../../tests/smoke/mobile-homes.spec.ts), [mobile calendar](../../tests/smoke/mobile-calendar.spec.ts), [browser config](../../playwright.config.ts) |
| Public website | Header/footer/mobile, configured/default sign-in, sample vs live listing, filter semantics, property inquiry and general inquiry confirmation, retry and repeat handling | [Pinned website source](https://github.com/CharmZoned/landlordgopherwebsite_/tree/659416129d52a98259cadd9b95d19dd715fe8c3d), [current public website](https://www.landlordgopher.com/) |

When changing notification tests, align the 390 px sign-in helper with the visible menu trigger and the unavailable-device assertion with the approved copy. Both mismatches were observed on the audited baseline. Include a test that distinguishes permission, deployment configuration, and saved preference.

## 8. Governance and drift prevention

1. Keep a durable term ID for every concept. Maintain definitions, allowed contextual labels, technical mappings, approved scope and decision status in both dictionary formats. Treat the CSV as the machine-readable record and regenerate or reconcile the Markdown in each terminology PR.
2. Add a lightweight check that validates CSV headers, unique IDs, required fields, allowed decision states, links and Markdown parity. For approved terms, check tests and known source locations against the approved spelling and required accessibility names.
3. Apply a scoped lint or AST check to high-risk JSX copy, shared mappings, notification templates and public nav. Limit retired-alias checks to approved UI scopes. Document explicit exceptions for a current compatibility identifier, quoted historical text, platform wording or an approved role-specific label. Start with a report and require checks only for the approved scope once existing differences are triaged.
4. Add a terminology review item to the PR template or team checklist when implementation starts. Ask for the term ID, audience, screenshots for changed responsive copy, notification channel impact and any compatibility changes. Use existing [CI required checks](../../docs/ops/ci-required-checks.md) as the integration point.
5. Name a product owner for approvals and a maintainer for the dictionary. Link upcoming terminology decisions to product and implementation work. Recheck public site and provider-controlled text on release. Supply the approved glossary to design, support and AI-assisted development as the reference.

[Back to terminology audit](README.md)
