# Landlord Gopher Mobile Audit

## TL;DR

**58/100 mobile readiness. Hold a broad mobile launch.** The four role homes and inboxes fit the requested phone widths. The tenant can submit and track a repair, the worker can find an assigned visit, and owners and admins have useful operational views. The largest risks are around messaging and tenant financial data.

1. **Reset and show the message audience on every request.** An admin’s “Visible to tenant” selection carried into a different request. The existing request timeline also starts with a different default from the inbox.
2. **Verify tenant ledger scope and minimize the fields returned.** The repository’s policy is based on current unit. Tenant Home instead prefers the tenant’s active lease, and the ledger can display payment references and staff-entered notes. Treat this as a release gate pending a review of approved data-sharing rules and deployed policy.
3. **Deliver messages to the conversation people already have open.** A reply saved in the admin session and stayed absent from the tenant session during a 12-second foreground check. It appeared after reload.
4. **Put daily work within reach.** On a 320 × 568 screen, the tenant’s repair action was below the first viewport. The worker’s next visit lacked a job link. Admins had to move past portfolio tiles to see the triage rows. All roles relied on top menus for primary navigation.

[Evidence index](Evidence%20Index.md) · [Viewport measurements](evidence/viewport-measurements.json) · [Audited staging commit](https://github.com/CharmZoned/Maintenance-App-Portal/commit/3fe8799c3dd59d6be4a847141c95a7607a787f88)

## A. Executive summary

**Baseline.** December 2, 2026. At the start of the audit, GitHub confirmed that `staging` matched commit `3fe8799c3dd59d6be4a847141c95a7607a787f88`. I ran the pinned source from a disposable archive with a production-mode Vite build and a local seeded Supabase emulator applying 106 migrations. The separate test gateway replayed the same app source against the same synthetic backend for two HTTP failure checks. The baseline screenshots and measurements come from this run. The audit involved four independent workstreams for role homes, mobile UX/UI, messaging, and frontend architecture.

**Method.** I used Product Design’s screenshot-first audit workflow, inspected the role routing and database policy before scoring, and corroborated key findings with normal UI interactions or source. I reviewed the referenced Design Review Agent’s README and Python implementation. Its Gemini workflow sends UI source to an external model and has no interactive browser replay. I applied its hierarchy, accessibility, and consistency lenses through the local review. [Design Review Agent implementation](https://github.com/veluthoor/ui-ux-design-review-agent/blob/main/ui_design_assistant.py)

**Evidence language.** **Verified** means a browser interaction, layout measurement, or test reproduced the stated behavior. **Code-inferred** means the pinned implementation supports the risk, with its triggering data or deployment state unverified. **Proposed** conditions are acceptance criteria for a change. Source references are pinned to the audited commit. The scope is mobile web in portrait. The 390 × 420 check simulates a reduction in available height.

### Score and rationale

Scores are expert ratings. A 25 indicates major gaps in a core task, 50 indicates a usable baseline with repeated friction or reliability gaps, 75 indicates a generally effective mobile experience with targeted work, and 100 requires the launch criteria and representative device checks to pass. The weighted sum is **58.47**, rounded to **58**. I weighted chat and role homes highest because they are the primary mobile workflows. This rubric does not use participant ratings, field traffic, or live performance telemetry.

| Dimension | Score | Weight | Evidence |
| --- | ---: | ---: | --- |
| Visual design | 74 | 8% | Consistent warm surfaces, clear primary buttons, and recognizable status treatments. Repeated chrome, truncated rows, and instructional placeholder copy reduce polish. |
| User experience | 64 | 12% | Tenant request submission, request status, worker visit access, and owner rent history worked. Preview, first contact, paid-versus-demo expectations, and triage priority need work. |
| Mobile responsiveness | 71 | 10% | Role homes and inboxes reflowed across five widths without root-level horizontal overflow. Narrow staff tables and tabs still require sideways scrolling, and the short-height composer fell below the viewport. |
| Navigation | 57 | 10% | Role-scoped destinations and in-app Back exist. No persistent phone tabs, lost browser history on thread open, and inconsistent return destinations. |
| Home screen effectiveness | 67 | 14% | Four distinct homes with real data and task vocabulary. Tenant repair action is too low, owner and admin triage comes after stats, and the worker’s next job is hidden behind an expansion. |
| Chat and messaging | 43 | 19% | Office DMs, multi-party request threads, and persisted unread marks exist. Foreground updates, audience safety, first contact, history paging, and failed-send feedback need work. |
| Accessibility | 54 | 9% | Skip links, readable status text, named controls, and modal focus are present. Measured low contrast and small controls, inconsistent headings, and unverified native keyboard and assistive technology behavior. |
| Performance | 50 | 6% | Single initial bundle of about 406 kB gzip JavaScript plus 17.17 kB gzip CSS. Nonessential reads delay important dashboard content. |
| Code quality | 67 | 6% | Typed data paths, shared UI primitives, scoped policies, modular request detail, and substantial tests. Chat controllers, route lifetime, and duplicated data reads make behavior diverge. |
| Production readiness | 44 | 6% | Build and both TypeScript checks passed. Audience, foreground sync, tenant ledger scope, and device coverage remain launch gates. |

### Mobile viewport checks

The four role homes and four inboxes were captured at every size below. The tenant office thread and tenant request detail were also swept at all five sizes. Additional flows were visually checked at 390 px and the narrowest staff lists at 320 px. CSS widths refer to the in-app Chromium viewport. The width checks do not replicate a phone’s operating system chrome.

| CSS viewport | What held up | What changed user outcomes |
| --- | --- | --- |
| 320 × 568 | Home, inbox, and sampled tenant detail fit the page width. | The repair action fell below the first viewport. Owner and admin triage rows used single-line clipping. Admin Rent displayed 288 px of a 655 px table. |
| 375 × 667 | The same phone navigation and single-column lists held. | The tenant repair action remained below the first screen. The worker’s next-visit summary still required a separate expansion to open a job. |
| 390 × 844 | All four primary journeys were usable. Buttons, dialogs, notifications, and seeded content could be reached. | Tenant Inbox has two “Messages” headings plus “Inbox.” Admin still uses a drawer for Messages, with a separate account menu. |
| 414 × 896 | The owner attention and staff triage layouts gained some space. | The same IA, clipping rules, and message reliability problems persisted. |
| 430 × 932 | All role homes and inboxes still fit the page width. | Larger viewports helped scrolling depth. They did not change the message audience, delivery, or history behavior. |
| 390 × 420 | The owner thread header and history rendered. | After focusing the composer and shortening the viewport, its top was at y=716 and Send at y=728. Both fell below the visible area. [Short viewport](evidence/27b-landlord-chat-short-viewport-390.jpg) |

At 320 px, the staff People category strip showed 288 px of 439 px, and Leases showed 288 px of a 396 px table. Admin Maintenance uses a horizontal status strip. Its end tabs spill past the viewport at default scroll. Document pages and the captured primary phone routes avoided page-wide sideways scrolling. [320 px Rent](evidence/44-admin-rent-320.jpg) · [320 px People](evidence/40b-admin-people-tenants-320.jpg) · [320 px Maintenance](evidence/39-admin-maintenance-320.jpg)

### Accessibility and layout checks

I checked labels, heading order, named regions, visible keyboard interaction with an audience selector, modal close focus, touch-target geometry, and token contrast. Faint text `#9a9893` on white measures **2.88:1**, affecting enabled input placeholders and the account email treatment. Normal muted text measured **6.01:1** on white. Shared controls include 28–36 px targets, while the phone menu trigger and chat Send are 44 px. The web target-size criterion is 24 CSS px with exceptions. For frequent mobile interactions, use a 44–48 px hit area as a design target. [WCAG target size](https://www.w3.org/WAI/WCAG22/Understanding/target-size-minimum.html) · [WCAG contrast](https://www.w3.org/WAI/WCAG22/Understanding/contrast-minimum.html) · [WCAG reflow](https://www.w3.org/WAI/WCAG22/Understanding/reflow.html) · [Apple buttons](https://developer.apple.com/design/human-interface-guidelines/buttons) · [Android accessibility](https://developer.android.com/guide/topics/ui/accessibility/apps#large-simple-controls)

### Build and test checks

- The production build, application typecheck, and test typecheck passed. The independent default build produced a **1,464.88 kB** minified JS chunk (**405.79 kB gzip**), **17.17 kB gzip** CSS, and **63.26 kB** tenant illustration. The locally configured production build produced similar sizes. The build flagged that a static import prevents the dynamic import of the shared data module from splitting.
- Vitest completed with **1,622 passed, one failed, eight skipped, and ten todos**. The historical internal-comment audience check failed in the full run by withholding a note expected by the current worker, then passed in isolation. The previous-worker isolation assertion passed. Timing sensitivity is plausible from the fixture writes and equal-timestamp fallback. Hosted behavior requires a separate check. [tests/requirements/w0-hardening.test.ts:794–836](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/tests/requirements/w0-hardening.test.ts#L794-L836) · [supabase/migrations/20261201130100_w0_comment_audience_correction.sql:81–100](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/supabase/migrations/20261201130100_w0_comment_audience_correction.sql#L81-L100)
- The repository already has mobile home and calendar smoke coverage. A pre-launch gate should add full phone journeys for messages, touch, resize, route history, and device behavior. [playwright.config.ts:11–45](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/playwright.config.ts#L11-L45) · [tests/smoke/mobile-homes.spec.ts:7](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/tests/smoke/mobile-homes.spec.ts#L7) · [tests/smoke/mobile-calendar.spec.ts:23](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/tests/smoke/mobile-calendar.spec.ts#L23)

### Staging follow-up

Staging advanced to `7541ce1d66e3cb1cff9abaafef042e08ae246a2e` during the audit. I compared all 13 changed files, rebuilt the new commit, and ran its typecheck and **138 focused request-detail tests**, which passed. The merge centralizes request-detail permissions and guards two follow-up reads during a viewer transition. Those changes narrow part of A04 and give M03 a place to reuse the request permission decision. The wider chat and ledger launch gates remain. At 390 px, the assigned worker’s Start work control was enabled, and the completed tenant request still had a composer in Messages beside a closed Detail timeline. The five-width matrix and the full-suite result remain anchored to the baseline build. [Staging comparison](https://github.com/CharmZoned/Maintenance-App-Portal/compare/3fe8799c3dd59d6be4a847141c95a7607a787f88...7541ce1d66e3cb1cff9abaafef042e08ae246a2e) · [Central request permissions](https://github.com/CharmZoned/Maintenance-App-Portal/blob/7541ce1d66e3cb1cff9abaafef042e08ae246a2e/src/client/components/maintenance/request/role-visibility.ts#L112-L160) · [Assigned worker](evidence/61-current-assigned-job-actions-390.jpg) · [Completed timeline](evidence/60-current-closed-request-timeline-390.jpg) · [Composer on the completed request](evidence/60a-current-closed-request-composer-390.jpg)

### Limits that affect launch confidence

The source and browser review used synthetic records. Production hosting configuration, actual emergency contacts, hosted Supabase publication or policy state, permission revocation on live sessions, and field performance were outside the available evidence. Physical iOS Safari, Android Chrome, safe-area hardware, on-screen keyboards and IMEs, VoiceOver, TalkBack, app resume, sustained packet loss, lost acknowledgements, foreground/background pushes, and large production histories need device or release-environment verification. The HTTP error checks were one failed optional Home read and one pre-write message failure. I checked seeded document listings, the tenant Preview/Download entry, and a request photo lightbox. I did not verify live file downloads, upload failure and resume with large files, email delivery, or any real payments. The current payment initiation UI is a preview. Maintenance self-claim was off in the audited UI, so offer-policy edges are source-based. Secondary admin screens were inspected in representative states, without exhaustive CRUD or approval actions. This is a read-only application audit.

## B. Role-based home screen assessment

Routing accepts approved `admin`, `landlord`, `tenant`, and `maintenance` users. The latter three require the matching linked landlord, tenant, or staff record. The property-manager workflow uses the admin role and staff shell. There is no distinct property-manager role or dashboard to score. The UI gates navigation and rendering. Supabase policies and scoped operations enforce data rights. [src/client/types.supabase.ts:1](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/types.supabase.ts#L1) · [src/client/hooks/use-auth.ts:25–30](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/hooks/use-auth.ts#L25-L30) · [src/client/hooks/use-auth.ts:53–88](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/hooks/use-auth.ts#L53-L88) · [src/client/lib/safe-redirect.ts:24–90](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/safe-redirect.ts#L24-L90) · [src/client/app.tsx:437–634](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/app.tsx#L437-L634)

### Tenant

**Current experience.** `/home` ties the screen to the tenant’s unit. The greeting and illustrated property card come first, then balance and open-count tiles, repair and ledger actions, a second payments card, recent repairs, collapsed Messages, Documents, and Support. The available flows include tenant-scoped repair submission and updates, office and eligible request conversations, shared documents, and the unit ledger with a demo payment view. Reports on an owner-filed unit repair can be visible to the tenant with reduced write capability. [Home at 320 px](evidence/02-tenant-home-320.jpg) · [Home at 390 px](evidence/02-tenant-home-390.jpg) · [src/client/components/home/tenant-home-page.tsx:318–489](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/tenant-home-page.tsx#L318-L489) · [supabase/migrations/20261202120000_tenant_sees_landlord_requests.sql:117–168](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/supabase/migrations/20261202120000_tenant_sees_landlord_requests.sql#L117-L168)

**What works.** Unit identity, due amount and date, readable status labels, and direct links to repairs make the information useful. The full-screen request form labels required fields, supports photos and entry permission, and has an idempotent submission pattern. A synthetic request appeared in the list with its issued number and opened successfully. The shell exposes an unread bell and menu badge. [Submission sheet](evidence/04-tenant-submit-320.jpg) · [Saved request](evidence/05-tenant-request-submitted-390.jpg)

**Weaknesses and states.** The stock illustration and manager placeholder delay urgent action. Balance and navigation to the ledger repeat. The page can say all caught up while an eligible completed repair needs confirmation. A local document-count error left only an error and Retry in the Home body. Loading, no-unit, empty-request, and separate rent states exist. The no-unit state needs a usable office route. Rent’s unavailable and missing-lease states deserve distinct copy. [Home error](evidence/56a-tenant-home-document-count-error-390.jpg) · [src/client/components/home/tenant-home-page.tsx:94–150](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/tenant-home-page.tsx#L94-L150) · [src/client/components/home/tenant-home-page.tsx:196–220](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/tenant-home-page.tsx#L196-L220) · [src/client/components/maintenance/request/tenant-fix-check.tsx:20–25](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request/tenant-fix-check.tsx#L20-L25)

**Proposed top to bottom.** Compact property and unit → Request maintenance plus verified urgent-help action → active repair with next step and any eligible Confirm repair → unread conversations → one live balance and Ledger action → Documents and Support. Keep the key repair action in the first 320 × 568 viewport and place frequent destinations at thumb reach. Make the property image optional secondary content.

### Landlord / property owner

**Current experience.** `/home` shows the scoped portfolio, Report issue and Message office, four overview tiles, urgency-ranked attention, a six-row open activity preview, collapsed Messages, and Support. The owner can open owned properties, scoped maintenance, report an issue, view rent and payment history, and access relevant documents and conversations. Rent history is read-only and masks payment references in the observed rows. [Home at 320 px](evidence/16-landlord-home-320.jpg) · [Rent roll](evidence/23-landlord-rent-roll-390.jpg) · [Payment history](evidence/24-landlord-payment-history-390.jpg)

**What works.** Action labels are clear, stats link to relevant areas, and attention includes real property and issue context. The mobile menu includes working Rent and Recent activity destinations. Owner Home has loading, retry, partial-data, and no-portfolio states with Message office as an available action. [src/client/components/home/landlord-home-page.tsx:361–500](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/landlord-home-page.tsx#L361-L500) · [src/client/lib/portal-nav.ts:54–65](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/portal-nav.ts#L54-L65)

**Weaknesses and states.** Important owner tasks arrive after two KPI rows. Financial and repair lines truncate around one-line constraints. The checked overdue entries returned to the general property page, which makes the owner find the rent context again. Request details opened from Home returned to Maintenance. The activity preview pushes the full Messages entry down, and “Unread messages” actually counts conversations. The 0% tile can also stand in for a month without eligible charges. [Owner request detail](evidence/17-landlord-request-detail-390.jpg) · [src/client/components/home/landlord-home-page.tsx:764–820](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/landlord-home-page.tsx#L764-L820) · [src/client/components/home/landlord-home-page.tsx:1656–1675](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/landlord-home-page.tsx#L1656-L1675)

**Proposed top to bottom.** Compact portfolio context → Report issue and Message office → highest-priority repairs and late rent with direct destinations → action-linked rent, occupancy, and open-work summary → unread conversations and property/document shortcuts → shorter or collapsed Recent activity → Support. Reuse the current owner scoping, existing filtered Rent route, and existing Back helper. Retain an explicit handoff to the office when there is no portfolio.

### Maintenance personnel

**Current experience.** `/maintenance` is My jobs, with To handle, Upcoming, On hold, and Recently completed. Calendar and Messages are available from the menu. A technician sees assigned work, scheduled visits, assignment-related conversation, and the authorized job actions. Job offers are conditional on the self-claim flag. The audited Sam persona had upcoming and on-hold work and an empty To handle section. [My jobs at 320 px](evidence/28-worker-home-320.jpg) · [Upcoming job opened](evidence/28a-worker-upcoming-390.jpg) · [Job detail](evidence/30-worker-job-detail-390.jpg) · [src/client/components/maintenance/my-jobs-page.tsx:144–159](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/my-jobs-page.tsx#L144-L159)

**What works.** The home is a work queue. Job cards and detail show location, arrival window, authorization to enter, status, timeline, and an available next action. Calendar leads from a dated visit to the job. Loading, retry, and per-section empty states exist.

**Weaknesses and states.** The next visit duplicates its date in two places and leaves title, location and access behind an accordion. The default action preview can put urgent unscheduled jobs behind scheduled work in a busier data set, and a foregrounded screen can age past a visit boundary without reclassifying. Messages access starts at a top-menu dot. There is no need for portfolio metrics here. [src/client/components/maintenance/my-jobs-page.tsx:246–275](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/my-jobs-page.tsx#L246-L275) · [src/client/components/maintenance/my-jobs-page.tsx:360–479](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/my-jobs-page.tsx#L360-L479) · [src/client/components/maintenance/request-list-sort.ts:105–119](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request-list-sort.ts#L105-L119)

**Proposed top to bottom.** Direct linked next visit with address, unit, window and access, or an urgent/missed job when action takes precedence → first actionable jobs → Upcoming and Calendar → unread conversations → On hold → recently completed → eligible offers. Retain the sort control for the full list. Use a common clock for row status and counts.

### Property manager / administrator

**Current experience.** The admin `/dashboard` and root landing show New request and Quick add, four portfolio KPIs, a ranked attention list, Calendar, and collapsed Snapshot. Admin has operational access to Properties, Rent, People, Maintenance, Messages, Documents, listings, and settings. The local run also opened secondary admin routes. [Dashboard at 320 px](evidence/34-admin-home-320.jpg) · [Dashboard at 390 px](evidence/34-admin-home-390.jpg) · [Mobile drawer](evidence/34a-admin-drawer-320.jpg)

**What works.** The app has a dedicated mobile Dashboard component. Attention uses action-specific copy, the KPIs navigate, and there are useful refresh, partial and empty-state patterns. Calendar has an entry to the broader schedule. Preserve the current triage ranking logic and separate administrative permissions. [src/client/components/dashboard/mobile-admin-dashboard.tsx:13–42](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/dashboard/mobile-admin-dashboard.tsx#L13-L42) · [src/client/components/dashboard/dashboard-states.tsx:28–150](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/dashboard/dashboard-states.tsx#L28-L150) · [src/client/lib/admin-dashboard.ts:807–845](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/admin-dashboard.ts#L807-L845)

**Weaknesses and states.** On the 320 px screen the attention heading started at y=437 and most triage detail required scrolling. The Snapshot put messaging below the calendar. Attention and Assign links duplicate a destination and titles or units can be available only through truncation tooltips. Quick add’s New message leads to a Messages page whose New message action is a stub. Bootstrap plus secondary dashboard reads delay the critical list. [Admin New message](evidence/35a-admin-new-message-toast-390.jpg) · [src/client/components/dashboard/attention-card.tsx:82–114](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/dashboard/attention-card.tsx#L82-L114) · [src/client/components/dashboard/dashboard-page.tsx:72–105](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/dashboard/dashboard-page.tsx#L72-L105)

**Proposed top to bottom.** Compact identity → urgent or overdue action queue and reachable New request → today’s visits and approvals → unread inbox → rent and occupancy overview → expanded Snapshot on demand. Keep long labels wrapped and present one destination per attention row. Provide mobile shortcuts for the activities staff use on-site.

## C. Chat feature assessment

### Conversation model and current access

| Role | Direct conversation | Related request conversation |
| --- | --- | --- |
| Tenant | One private office thread, available before the first message. | Shared messages on the tenant’s requests. Certain visible owner-filed requests are read-only under the write policy. |
| Landlord | One private office thread. Request detail can open it prefilled about a repair. | Shared discussion on owned requests under the current policy. Internal discussion stays staff-scoped. |
| Maintenance | One private office thread. | Assigned-job shared messages and internal notes addressed to that technician under the current policy. Pooled job awareness has narrower discussion access. |
| Administrator | One office thread per eligible portal user, plus office-wide inbox visibility. First-contact UI is incomplete. | Role-authorized request discussion, including internal notes. The app treats other admins’ office replies as office activity under its current unread rule. |

This is two conversation types. The request thread is the multi-party experience, with role and request context deriving from assignments and policy. There is no arbitrary group creation. The strongest invariant to preserve is the participant scope for office threads and the distinct shared and internal audiences for request threads. Office inserts bind the actor and role to the signed-in identity. The more recent request-comment policies narrow internal worker visibility to the recorded audience and valid request access. Apply those same rules to any new chat history, attachments, or realtime path. Hosted parity remains a release check. [supabase/migrations/20261118190000_worker_job_pool.sql:1101–1113](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/supabase/migrations/20261118190000_worker_job_pool.sql#L1101-L1113) · [supabase/migrations/20261201120500_w0_internal_comment_audience_staff.sql:83–98](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/supabase/migrations/20261201120500_w0_internal_comment_audience_staff.sql#L83-L98) · [supabase/migrations/20261202120000_tenant_sees_landlord_requests.sql:117–168](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/supabase/migrations/20261202120000_tenant_sees_landlord_requests.sql#L117-L168)

### Interaction and technical assessment

- **Inbox.** Tenant has a separate introductory block. Owner and technician use a simpler list. Admin sees counterpart, request and direct-message labels. Rows have accessible unread names and a last-message preview, but no role has inbox search or an unread filter. Admin New message produced a coming-soon toast, and the People action for an approved owner with zero office history led to an unavailable conversation. [Tenant inbox](evidence/08-tenant-inbox-390.jpg) · [Admin inbox](evidence/35-admin-inbox-390.jpg) · [First-contact dead end](evidence/38a-admin-first-contact-unavailable-390.jpg)
- **Thread.** Role labels, time and request links are useful. Names and timestamps repeat on each bubble and same-role authors can be mislabeled “You” in request chat. There is no consistent day grouping, unread boundary, jump to latest, or cursor-driven history. The app has a usable request photo lightbox. Chat itself is text-only. The existing `Regarding` button is the low-complexity path to related material. [Worker request thread](evidence/32-worker-request-thread-390.jpg) · [Request photo viewer](evidence/37a-admin-request-photo-390.jpg)
- **Reliability.** Send waits for the database acknowledgement. In the 503 test it kept the mounted text and the second press sent it. The failure banner remained after success. No automatic retry, per-thread outbox/draft, idempotent message write, or per-message sending or failed indicator is evident. The open receiver remained stale until reload. The UI does not attach a realtime subscriber or backfill on reconnect. [Before refresh](evidence/15b-tenant-office-receiver-before-refresh-390.jpg) · [After refresh](evidence/15c-tenant-office-receiver-after-refresh-390.jpg) · [Retry after 503](evidence/57a-chat-manual-send-retry-390.jpg)
- **Read state and notifications.** Per-user read marks and a modal in-app feed exist, with both request and conversation deep links. A list or bell click can clear an unread state before a successful, visible history read. Counts are derived from limited windows and refresh paths differ by surface. There is no browser push, typing indicator, or recipient-visible read receipt. Build reliable unread and send states before adding those features. [Tenant bell](evidence/07-tenant-notifications-390.jpg) · [src/client/components/messages/notifications-host.tsx:108–155](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/notifications-host.tsx#L108-L155) · [src/client/lib/inbox.ts:395–416](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/inbox.ts#L395-L416)
- **Keyboard and links.** Phone composer geometry suffers when available height drops, Enter submits without an IME check, and a request opened from chat can take the user back to the repair queue. A with-request office prefill puts context inside text while its actual request association lives separately. Make group scope and context apparent at the point of send. [Linked office composer](evidence/27a-landlord-request-office-link-390.jpg) · [Short-height check](evidence/27b-landlord-chat-short-viewport-390.jpg)

### Mobile patterns to adopt

| Reference | Property-management application |
| --- | --- |
| [iMessage search and attachments](https://support.apple.com/en-us/111116) | Search by counterpart, property/unit, or request number. Use a predictable details entry for linked repair photos. Start with existing authorized file links. |
| [WhatsApp chat lists](https://faq.whatsapp.com/1470216183498937) | Use All and Unread. Introduce a Requests filter only if the mix of office and work threads makes it useful. |
| [Slack reading and unread behavior](https://slack.com/help/articles/201457107-Send-and-read-messages-in-Slack) | Make unread state visible in the list and accessible by label. Keep the last read location and a visible unread boundary. |
| [Microsoft Teams send and seen indicators](https://support.microsoft.com/en-us/teams/chat/use-read-receipts-for-messages-in-microsoft-teams) | Start with Sending, Sent, and Retry based on server confirmation. Consider participant read receipts only after research shows a support need and the privacy rules are agreed. |

### Proposed conversation list

1. One title, available unread summary, and a role-appropriate compose entry. Portal roles get a pinned **Message office** row. Admins get **New message** with an eligible recipient selector.
2. Search and All/Unread. Include role, property/unit or request ID, last author, one preview line, time, and an accessible unread signal per row.
3. Distinct empty and recoverable error states. Keep cached threads on refresh failure and label them as stale. Deep links can resolve an authorized thread outside the current page of results.
4. Restore filter, focus, and list scroll when returning from a conversation.

### Proposed conversation screen

1. Back to the previous list, a concise conversation title, and the relevant role, unit, or request. An authorized **Open request** action has a reciprocal return path.
2. One message-history scroller. Open near the latest or first unread, group by author and date, show an unread boundary, and offer **Jump to latest** if a new message arrives while reading older content.
3. Show connection and send status inline. A failed message or retained draft has a reachable Retry tied to one operation.
4. Use a safe-area-aware multiline composer with Send, a clearly labeled recipient audience, and a visible removable request chip. Start with existing request photos. Add chat attachments only with a consent and access model for sharing, storage, download, and cleanup.

## D. Detailed findings

Effort is relative to the scope of the change. **Small** covers a local change and regression check. **Medium** spans a few views or a shared component. **Large** changes cross-surface state, data contracts, or deployment checks.

### Role home screens

#### H01 — Tenant repair entry is below the first screen

**Screen and role.** Home · Tenant. **Category.** UX and UI. **Priority and effort.** P1 · Medium.

**Issue and impact.** The illustrated property card, unpublished manager copy, and two KPI tiles precede Request maintenance. Rent appears twice and at least three controls lead to the ledger. At 320 × 568 the repair CTA requires scrolling. The support accordion is near the end of the screen, after documents. The discovered first path for an urgent repair is slower than it needs to be.

**Evidence.** Verified at 320 and 375 px. At 320 px Request maintenance begins at y=661, the second payments section at y=734, and Maintenance at y=1002. All three are below the 568 px initial viewport. [320 px Tenant Home](evidence/02-tenant-home-320.jpg) · [src/client/components/home/tenant-home-page.tsx:323–489](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/tenant-home-page.tsx#L323-L489)

**Recommendation and acceptance.** Put compact property context, a reachable repair CTA, and the verified urgent contact path at the top. Deduplicate balance and Ledger links. At 320 × 568, Request maintenance is visible from the initial screen, opens the sheet with one tap, and the user can find the urgent action without pasting a phone number or reading placeholder copy.

#### H02 — An optional document read takes down Tenant Home

**Screen and role.** Home loading and recovery · Tenant. **Category.** Functionality. **Priority and effort.** P1 · Medium.

**Issue and impact.** Tenant Home awaits the document count in the same success block as essential unit and maintenance data. A document-count outage can hide repair, rent, Messages, and Support content even when those services responded normally. The no-unit state offers an instruction and needs an office action.

**Evidence.** Verified by returning HTTP 503 only for the document-count request. The Home body became “Supabase request failed” plus Retry. Restoring the count and pressing Retry brought the home back. [Populated home](evidence/56-tenant-home-recovered-390.jpg) · [Isolated failure](evidence/56a-tenant-home-document-count-error-390.jpg) · [src/client/components/home/tenant-home-page.tsx:94–151](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/tenant-home-page.tsx#L94-L151) · [src/client/components/home/tenant-home-page.tsx:196–220](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/tenant-home-page.tsx#L196-L220) · [src/client/lib/data.ts:2114–2121](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/data.ts#L2114-L2121)

**Recommendation and acceptance.** Load essential unit and request data independently. Show a section-level unavailable/retry state for Documents and distinct absent/error states for rent. In the same controlled fault case, Request maintenance, active history and the Messages shortcut remain usable. A tenant with no linked unit has an approved route to contact the office.

#### H03 — Pending repair confirmation is absent from Home

**Screen and role.** Home and completed request detail · Tenant. **Category.** UX and functionality. **Priority and effort.** P1 · Medium.

**Issue and impact.** Home loads only open requests. The existing “Is it fixed?” decision lives on eligible completed request detail, behind the completed filter. Home can present “All caught up” while a repair still awaits the tenant’s decision.

**Evidence.** Code-inferred for an outstanding confirmation. The completed fixture displayed an already-confirmed state, and the source shows how an eligible open confirmation is selected. [Completed request](evidence/10-tenant-closed-detail-390.jpg) · [src/client/components/home/tenant-home-page.tsx:102–105](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/tenant-home-page.tsx#L102-L105) · [src/client/components/home/tenant-home-page.tsx:318–359](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/tenant-home-page.tsx#L318-L359) · [src/client/components/maintenance/request/tenant-fix-check.tsx:20–25](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request/tenant-fix-check.tsx#L20-L25) · [src/client/components/maintenance/request/request-detail-view.tsx:362–371](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request/request-detail-view.tsx#L362-L371)

**Recommendation and acceptance.** Surface an action for eligible completed but unconfirmed requests, linking to the current repair confirmation. The item clears after confirmation or reopening. A visible owner-filed request with view-only permission never gets a confirmation action that it cannot complete.

#### H04 — Owner attention hides context and loses the rent destination

**Screen and role.** Home and Recent activity · Landlord. **Category.** UX and UI. **Priority and effort.** P1 · Medium.

**Issue and impact.** Four stats precede Needs attention, whose critical item and property text are limited to a line each. Both late-rent rows in the seeded portfolio went to the general property page. Lower activity pushes Messages down. A month without charges can read as 0% collected, making an empty period look delinquent.

**Evidence.** The order, narrow rows, and late-rent links were verified. The zero-charge case is code-inferred. At 320 px the attention heading started at y=413 and Messages at y=1391. [320 px Landlord Home](evidence/16-landlord-home-320.jpg) · [src/client/components/home/landlord-home-page.tsx:764–820](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/landlord-home-page.tsx#L764-L820) · [src/client/components/home/landlord-home-page.tsx:1656–1675](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/landlord-home-page.tsx#L1656-L1675) · [src/client/components/rent/landlord-rent-roll-page.tsx:32–53](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/rent/landlord-rent-roll-page.tsx#L32-L53)

**Recommendation and acceptance.** Move ranked attention above the broad metrics and put critical context in a wrapping row with a clear action. Route rent items to the current property/period Rent view. With a long title at 320 px, the issue and location are readable without hover. A no-charge month reads “No charges,” and a real unpaid charge reads 0%.

#### H05 — My Jobs makes the next visit slower to act on

**Screen and role.** My Jobs and Calendar · Maintenance. **Category.** UX and functionality. **Priority and effort.** P1 · Medium.

**Issue and impact.** The same date and window appear twice. The default next-visit summary has no job title, property, entry instruction, or direct link. The three-item preview can omit an urgent unscheduled job behind scheduled work. A memoized clock can also keep expired visits in an out-of-date bucket.

**Evidence.** The extra expand-and-select step and mid-word wrap of “Upcoming” in the 320 px count tile were verified. The busy-queue ordering and clock drift are code-inferred. [320 px My Jobs](evidence/28-worker-home-320.jpg) · [Expanded Upcoming](evidence/28a-worker-upcoming-390.jpg) · [src/client/components/maintenance/my-jobs-page.tsx:246–275](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/my-jobs-page.tsx#L246-L275) · [src/client/components/maintenance/my-jobs-page.tsx:360–479](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/my-jobs-page.tsx#L360-L479) · [src/client/components/maintenance/request-list-sort.ts:105–119](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request-list-sort.ts#L105-L119)

**Recommendation and acceptance.** Link the next visit to its job and show title, unit and entry window. Surface urgent or missed actionable jobs ahead of routine visits and use a shared current clock for grouping and row text. Starting from My Jobs a technician can open the next relevant job in one tap. An injected time advance past a visit boundary updates status and counts without a full page reload.

#### H06 — Admin triage comes after portfolio reporting

**Screen and role.** Mobile Dashboard · Administrator/property manager. **Category.** UX and UI. **Priority and effort.** P1 · Medium.

**Issue and impact.** Four tiles precede task triage. The Inbox lives in a collapsible Snapshot below Calendar. Nearby title and Assign controls often lead to the same request, while the title and context truncate. This hides which action to take during field work.

**Evidence.** Verified. Needs your attention started at y=437 and Snapshot at y=894 at 320 × 568. The full task identity was described by the element’s label while the row visually clipped text. [320 px Dashboard](evidence/34-admin-home-320.jpg) · [src/client/components/dashboard/mobile-admin-dashboard.tsx:13–42](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/dashboard/mobile-admin-dashboard.tsx#L13-L42) · [src/client/components/dashboard/attention-card.tsx:82–114](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/dashboard/attention-card.tsx#L82-L114) · [src/client/components/dashboard/dashboard-page.tsx:72–105](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/dashboard/dashboard-page.tsx#L72-L105)

**Recommendation and acceptance.** Lead with the most actionable items and a simple New request control. Give each row one destination, wrap the task and unit, and place a direct Inbox route above secondary reporting. At 320 × 568 the first high-priority row and its action are visible on initial load. Unavailable counts are distinguishable from zero.

### Messaging and notifications

#### M01 — A shared message audience carries into another request

**Screen and role.** Request thread in Messages and request Timeline · Administrator and maintenance, with consequences for tenants and owners. **Category.** Security and UX. **Priority and effort.** P0 · Medium.

**Issue and impact.** The selector belongs to page-level state that outlives the selected request. A previously shared audience can be reused inadvertently. Initial behavior also differs by composer because Messages starts Internal and the request timeline starts with the internal switch off.

**Evidence.** Verified by selecting “Visible to tenant” on the radiator thread, returning to the inbox, and opening the dishwasher thread. It stayed set. The check ended before sending. The staff/technician code uses the same state pattern. [First request](evidence/36a-admin-shared-audience-first-390.jpg) · [Next request](evidence/36b-admin-shared-audience-next-390.jpg) · [src/client/components/messages/admin-messages-page.tsx:92](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/admin-messages-page.tsx#L92) · [src/client/components/messages/admin-messages-page.tsx:418–425](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/admin-messages-page.tsx#L418-L425) · [src/client/components/messages/messages-page.tsx:71–74](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/messages-page.tsx#L71-L74) · [src/client/components/messages/messages-page.tsx:164–171](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/messages-page.tsx#L164-L171) · [src/client/components/maintenance/request/request-timeline.tsx:270–296](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request/request-timeline.tsx#L270-L296)

**Recommendation and acceptance.** Reuse one request-scoped audience model across both composers. Default staff-capable composers to Internal, surface the eligible shared audience distinctly, and require a new explicit shared selection for each request. Switching between two requests and opening one from a deep link always initializes the new request correctly. Audience options and stored visibility remain within current backend permissions.

#### M02 — An open conversation misses replies until reload

**Screen and role.** Inbox and thread · All. **Category.** Functionality. **Priority and effort.** P0 · Large.

**Issue and impact.** List and thread refresh paths rely on local window events and selection. The open thread has no remote event consumer or reconnect backfill. During an active repair the recipient can read stale information even after the sender successfully posts an update.

**Evidence.** Verified with two authenticated localhost sessions. Admin saw its own reply. The existing tenant thread did not show it during the 12-second check and showed it after reload. That check establishes foreground staleness, while reconnect behavior is code-inferred. [Receiver before reload](evidence/15b-tenant-office-receiver-before-refresh-390.jpg) · [Receiver after reload](evidence/15c-tenant-office-receiver-after-refresh-390.jpg) · [src/client/components/messages/use-portal-inbox.ts:127–138](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/use-portal-inbox.ts#L127-L138) · [src/client/components/messages/use-portal-inbox.ts:192–238](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/use-portal-inbox.ts#L192-L238) · [src/client/components/messages/admin-messages-page.tsx:192–256](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/admin-messages-page.tsx#L192-L256) · [src/client/lib/inbox.ts:23–30](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/inbox.ts#L23-L30)

**Recommendation and acceptance.** Use authenticated, audience-scoped invalidation or subscriptions with a fetch-based reconcile on resume and reconnect. Clean up on thread, role and viewer changes. On a healthy test connection, two foreground sessions see committed messages within 2 seconds. After reconnection the recipient receives all authorized missing messages once and stale subscriptions are removed. [Supabase Realtime documentation](https://supabase.com/docs/guides/realtime/subscribing-to-database-changes)

#### M03 — Read-only and completed requests have conflicting reply controls

**Screen and role.** Messages and request Detail · Tenant, maintenance, landlord, admin where applicable. **Category.** Functionality and authorization. **Priority and effort.** P1 · Medium.

**Issue and impact.** Messages renders a composer for some request entries that Detail describes as closed or makes view-only. This creates a false affordance and inconsistent expectations about who can reply. Existing owner-filed and technician-assignment restrictions still matter.

**Evidence.** Verified for the tenant’s completed disposal repair. Messages showed a composer, and Detail said “Messages are closed.” The read-only owner-filed and pooled technician cases are code-inferred. [Completed thread](evidence/09-tenant-closed-thread-390.jpg) · [Closed timeline](evidence/10a-tenant-closed-timeline-390.jpg) · [src/client/components/messages/tenant-messages-page.tsx:205–243](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/tenant-messages-page.tsx#L205-L243) · [src/client/components/messages/messages-page.tsx:80–172](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/messages-page.tsx#L80-L172) · [src/client/components/maintenance/request/request-detail-view.tsx:200–222](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request/request-detail-view.tsx#L200-L222) · [src/client/components/maintenance/request/request-detail-view.tsx:395–407](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request/request-detail-view.tsx#L395-L407) · [supabase/migrations/20261202120000_tenant_sees_landlord_requests.sql:117–138](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/supabase/migrations/20261202120000_tenant_sees_landlord_requests.sql#L117-L138)

**Recommendation and acceptance.** Share one server-derived read/write capability between both routes. Confirm the product rule for completed discussion and apply it consistently in both places and in server enforcement, preserving approved role scope. The assigned, view-only, pooled, and completed fixtures each present an action or plain-language read-only state matching the approved rule.

#### M04 — Admin cannot start a first conversation from the advertised paths

**Screen and role.** Admin Messages, Quick add and People › Landlords · Administrator. **Category.** Functionality and UX. **Priority and effort.** P1 · Medium.

**Issue and impact.** New message is a coming-soon toast. A linked landlord’s Message action resolves only if a matching thread is already in the derived inbox. The office cannot start a needed first contact from either path. No inbox has lightweight search or an unread filter.

**Evidence.** Verified with the New message action and the approved Oscar Elsewhere demo entry, which has no message history. [Admin toast](evidence/35a-admin-new-message-toast-390.jpg) · [New-contact dead end](evidence/38a-admin-first-contact-unavailable-390.jpg) · [src/client/components/messages/admin-messages-page.tsx:163–182](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/admin-messages-page.tsx#L163-L182) · [src/client/components/messages/admin-messages-page.tsx:437–450](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/admin-messages-page.tsx#L437-L450) · [src/client/components/people/landlord-row.tsx:123–131](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/people/landlord-row.tsx#L123-L131) · [src/client/lib/messages.ts:614–636](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/messages.ts#L614-L636)

**Recommendation and acceptance.** Resolve an eligible recipient independently of message history and show an empty sendable thread. Until it ships, use the truthful label Open Messages for a list-only action. Add All/Unread and property, recipient, or request search to the admin inbox first. An approved zero-history contact can receive one first message, and a filtered list finds seeded rows by name and request number.

#### M05 — Phone composer can fall below the height users can see

**Screen and role.** Phone request and office threads · All. **Category.** Accessibility and UX. **Priority and effort.** P1 · Medium.

**Issue and impact.** Nested scroll containers, viewport-height calculations, and page chrome leave the composer below a shortened viewport. Some conversation screens repeat titles and consume initial history space. Enter submits from the fixed-row composer without an explicit IME check, and the audience control is shorter than Send.

**Evidence.** Verified at 390 × 420 after focusing the owner office composer. Its top was y=716 and Send was y=728. This check does not simulate a native keyboard. The Enter and IME behavior is source-based. [Short viewport with focused composer](evidence/27b-landlord-chat-short-viewport-390.jpg) · [src/client/app.tsx:667–672](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/app.tsx#L667-L672) · [src/client/components/messages/message-composer.tsx:83–129](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/message-composer.tsx#L83-L129) · [src/client/components/messages/tenant-messages-page.tsx:210–243](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/tenant-messages-page.tsx#L210-L243) · [src/client/components/messages/admin-messages-page.tsx:348–425](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/admin-messages-page.tsx#L348-L425)

**Recommendation and acceptance.** Use one history scroller with a compact header and a safe-area-aware multiline composer. Keep the tail and Send reachable with the keyboard open. Test 320 px, a 390 × 420 available viewport, both physical platforms, rotation, and IME composition. Enter inserts a newline on touch and composing characters never submits a message. Keep stable scroll position when reading older messages.

#### M06 — Failed message feedback remains ambiguous after retry

**Screen and role.** Composer in Messages and request Timeline · All. **Category.** Functionality and code. **Priority and effort.** P1 · Large.

**Issue and impact.** A failed send retains the mounted draft and raises a global error. Retry is a second Send. A successful retry can leave the old failure banner visible. Moving to another thread clears the draft, and a retry after a lost acknowledgement has no durable operation ID to deduplicate. Limits also differ between office messages and request comments.

**Evidence.** Verified for retention and stale feedback using one simulated pre-write HTTP 503, followed by a successful manual send. Lost acknowledgement and multi-thread draft behavior are code-inferred. [Failure](evidence/57-chat-send-error-390.jpg) · [Successful manual retry](evidence/57a-chat-manual-send-retry-390.jpg) · [src/client/components/messages/message-composer.tsx:38–108](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/message-composer.tsx#L38-L108) · [src/client/lib/data.ts:2367–2396](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/data.ts#L2367-L2396) · [src/client/lib/data.ts:3744–3776](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/data.ts#L3744-L3776) · [src/client/lib/inbox.ts:547–560](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/inbox.ts#L547-L560)

**Recommendation and acceptance.** Keep per-thread drafts and a message-level Sending, Sent, and Retry state. Use the existing maintenance submission ID pattern as a reference for server deduplication. Preserve text and applicable audience during retry and clear stale failure feedback on success. With an intentionally lost acknowledgement, retry produces one persisted message. Long text gets consistent limits in the UI and database.

#### M07 — Inbox and history windows can omit older conversations

**Screen and role.** Inbox and history · All, largest impact for admin. **Category.** Performance and functionality. **Priority and effort.** P1 · Large.

**Issue and impact.** A shared inbox scan limits office messages to 500 and request comments to 1,000 across visible rows, then derives conversations and unread. Portal office history caps results at 200 without an older-page affordance. Other history readers fetch ascending without a cursor and can lose the newest rows at a server cap. Some office sends also fetch actor identity and role before inserting, increasing latency.

**Evidence.** Code-inferred for busy portfolios and long history. [src/client/lib/inbox.ts:244–246](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/inbox.ts#L244-L246) · [src/client/lib/inbox.ts:299–342](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/inbox.ts#L299-L342) · [src/client/lib/inbox.ts:531–539](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/inbox.ts#L531-L539) · [src/client/lib/data.ts:2347–2353](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/data.ts#L2347-L2353) · [src/client/lib/data.ts:3613–3615](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/data.ts#L3613-L3615) · [src/client/lib/data.ts:3715–3726](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/data.ts#L3715-L3726) · [src/client/lib/data.ts:3753–3776](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/data.ts#L3753-L3776)

**Recommendation and acceptance.** Provide authorized thread summaries, independent unread counts, and stable keyset cursors by time and ID. Load the newest slice predictably and preserve the viewport when loading older pages. With more than 500 office messages and 1,000 request comments, an older low-traffic unread conversation stays discoverable and can be opened from its deep link.

#### M08 — Unread can clear before the recipient sees a message

**Screen and role.** Message rows, bell, navigation badge and Timeline · All. **Category.** Functionality and accessibility. **Priority and effort.** P1 · Medium.

**Issue and impact.** Inbox/deep-link selection can mark an unread message before successfully loading or scrolling to it. Timeline reads follow a different path. Independent timestamp upserts may regress across surfaces and sessions, leaving counts stale or inconsistent.

**Evidence.** In the browser the thread count changed on opening before the thread history was visible. The write-order and alternate surface implications are code-inferred. [src/client/lib/inbox.ts:395–416](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/inbox.ts#L395-L416) · [src/client/lib/inbox.ts:483–526](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/inbox.ts#L483-L526) · [src/client/components/messages/notifications-host.tsx:140–155](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/notifications-host.tsx#L140-L155) · [src/client/components/maintenance/request/use-request-detail.ts:102–121](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request/use-request-detail.ts#L102-L121)

**Recommendation and acceptance.** Share one source of per-viewer unread counts and mark the successfully visible watermark. Merge it monotonically on the server, with an explicit Mark all read action if intended. A failed history load retains unread. Reading authorized messages through either timeline or thread updates all indicators, and a delayed older write cannot regress a newer mark.

#### M09 — Chat and maintenance lose the originating screen on Back

**Screen and role.** Inbox, thread, request detail and owner Home · All. **Category.** UX and routing. **Priority and effort.** P1 · Medium.

**Issue and impact.** Opening a thread replaces the inbox history entry. The Open request action and some owner Home/Activity links omit the origin supported by Request Detail. Filter, selected thread, and list position are lost.

**Evidence.** Verified Home → Messages → office thread → browser Back returned to Home. Opening the completed request from the tenant thread yielded a Back to Requests control. The owner attention link returned to Maintenance. [src/client/components/messages/use-portal-inbox.ts:240–257](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/use-portal-inbox.ts#L240-L257) · [src/client/components/messages/admin-messages-page.tsx:258–270](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/admin-messages-page.tsx#L258-L270) · [src/client/components/messages/admin-messages-page.tsx:368–375](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/admin-messages-page.tsx#L368-L375) · [src/client/components/messages/regarding-request.tsx:48–54](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/regarding-request.tsx#L48-L54) · [src/client/components/maintenance/request/role-visibility.ts:144–176](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request/role-visibility.ts#L144-L176) · [src/client/components/home/landlord-home-page.tsx:764–795](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/landlord-home-page.tsx#L764-L795)

**Recommendation and acceptance.** Create a real list-to-thread history entry, use the existing origin contract for related request links, and restore scroll/focus on return. Browser and in-app Back return to the exact list or thread (including search/filter if present). Home and Activity return correctly and repeated Back does not reopen the detail.

#### M10 — Participant identity and long messages are hard to scan

**Screen and role.** Message bubbles and request group header · All. **Category.** UI and accessibility. **Priority and effort.** P2 · Medium.

**Issue and impact.** The request bubble mapper can describe a different same-role author as “You.” Labels and timestamps repeat instead of grouping, the tenant description omits applicable owner participation, and long unbroken content has no reliable wrap. The associated request timeline shows stronger identity and photo context.

**Evidence.** Source shows same-role matching and layout rules. Repeated labels and lack of grouping were visible in seeded threads. [Worker thread](evidence/32-worker-request-thread-390.jpg) · [src/client/lib/messages.ts:484–503](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/messages.ts#L484-L503) · [src/client/components/messages/message-bubble.tsx:24–56](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/message-bubble.tsx#L24-L56) · [src/client/components/messages/tenant-messages-page.tsx:226–232](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/tenant-messages-page.tsx#L226-L232)

**Recommendation and acceptance.** Use authenticated author identity for “You,” reuse already-authorized display names, and group consecutive messages by author and date. Provide a useful participant summary and accessible incoming updates that do not steal focus. A second admin or technician never displays as “You.” A long URL wraps within 320 CSS px.

#### M11 — A request’s office-message context can outlive the draft text

**Screen and role.** Request detail into office DM · Landlord and other office-link entry points. **Category.** UX and privacy. **Priority and effort.** P2 · Medium.

**Issue and impact.** An authored subject is prefilled while the linked request lives in separate state that can survive clearing the text or going Back. Property and unit context can travel in the route query until resolved. People can send a message with an unexpected association or get a dead link when access changes.

**Evidence.** The prefill was verified opening the owner’s request link. Retained metadata and URL behavior are code-inferred. [Request-linked office composer](evidence/27a-landlord-request-office-link-390.jpg) · [src/client/components/messages/use-portal-inbox.ts:154–166](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/use-portal-inbox.ts#L154-L166) · [src/client/components/messages/use-portal-inbox.ts:251–257](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/use-portal-inbox.ts#L251-L257) · [src/client/components/messages/use-portal-inbox.ts:304–328](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/use-portal-inbox.ts#L304-L328) · [src/client/lib/messages.ts:333–346](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/messages.ts#L333-L346)

**Recommendation and acceptance.** Show a removable request chip and keep only the authorized identifier in the URL. Resolve names and unit descriptors after scope is checked. Removing the chip clears the association and reopening a different thread does not resurrect it. An unavailable request displays an explanation with no dead-end action.

#### M12 — Notification access needs a durable count and platform plan

**Screen and role.** Notification bell, feed and deep links · All. **Category.** Functionality. **Priority and effort.** P2 · Medium.

**Issue and impact.** The bell derives its dot from a capped feed. A backlog can leave inbox unread state and bell state out of sync. In-app deep links exist, with no registered platform push workflow. Off-app awareness requires a separate product decision and permissions model.

**Evidence.** Verified the seeded in-app feed. Count omission and absent push are source-based. [In-app notifications](evidence/07-tenant-notifications-390.jpg) · [src/client/lib/notifications.ts:308–342](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/notifications.ts#L308-L342) · [src/client/components/messages/notifications-host.tsx:108–155](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/messages/notifications-host.tsx#L108-L155)

**Recommendation and acceptance.** Drive the bell from the authorized unread source independently of feed pagination. A deep link returns to the permitted destination after sign-in or shows the existing unavailable state. If pilot data supports push, use opt-in, bounded notification text, authenticated links and preference controls. Ship after reliable foreground delivery and unread state.

### Navigation, forms, and secondary screens

#### U01 — Mobile primary navigation is out of thumb reach

**Screen and role.** Shell, Home and root lists · All. **Category.** UX and navigation. **Priority and effort.** P1 · Medium.

**Issue and impact.** Phone navigation is a top dropdown for external portal roles and a drawer for admin. There is no bottom bar. A person switching from a repair to chat generally opens the top menu and chooses a row, and the toolbar still has a separate bell and account trigger. The landlord menu has seven choices, including an Activity subview. The smaller phone layouts provide limited context outside the menu.

**Evidence.** Verified role menus and badge labels. The portal menu is used below the Tailwind `md` breakpoint and the admin drawer replaces the rail below `lg`. [Tenant menu](evidence/02a-tenant-menu-390.jpg) · [Owner menu](evidence/16a-landlord-menu-320.jpg) · [Admin drawer](evidence/34a-admin-drawer-320.jpg) · [src/client/components/chrome/portal-workspace.tsx:6–9](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/chrome/portal-workspace.tsx#L6-L9) · [src/client/components/chrome/portal-workspace.tsx:35–50](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/chrome/portal-workspace.tsx#L35-L50) · [src/client/components/chrome/admin-page-shell.tsx:47–81](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/chrome/admin-page-shell.tsx#L47-L81) · [src/client/lib/portal-nav.ts:42–107](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/portal-nav.ts#L42-L107)

**Recommendation and acceptance.** Pilot a labeled phone bottom bar. Tenant uses Home, Requests, Messages, Documents. Owner uses Home, Maintenance, Messages, and More for scoped portfolio tasks, with Rent direct from Home. Maintenance uses My Jobs, Calendar, Messages. Admin uses Dashboard, Maintenance, Messages, and More, adding People only if field use warrants it. Keep the bell and account in the header. The common Home-to-Messages path is one tap, active and unread states are announced, and detail screens retain a compact Back path.

#### U02 — Staff tables and filter bars depend on undisclosed sideways scrolling

**Screen and role.** Rent, Leases, People, Maintenance · Administrator. **Category.** UX and accessibility. **Priority and effort.** P1 · Medium.

**Issue and impact.** Desktop columns and lengthy tab labels stay in nested horizontal scrollers. At 320 px the rent table initially hides balance, status and row actions, and People and Maintenance can hide the last categories. Request filters compete for a small first viewport.

**Evidence.** Verified using scroll container geometry. Rent measured 655 px of content in 288 px, Leases 396 px in 288 px, People 439 px in 288 px. The page root still measured 320 px. [Rent](evidence/44-admin-rent-320.jpg) · [Leases](evidence/45-admin-leases-320.jpg) · [People](evidence/40b-admin-people-tenants-320.jpg) · [src/client/components/rent/rent-page.tsx:235–294](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/rent/rent-page.tsx#L235-L294) · [src/client/components/leases/leases-page.tsx:162–217](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/leases/leases-page.tsx#L162-L217) · [src/client/components/ui/table.tsx:4–11](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/ui/table.tsx#L4-L11) · [src/client/components/people/people-tab-bar.tsx:70–108](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/people/people-tab-bar.tsx#L70-L108) · [src/client/components/maintenance/maintenance-page.tsx:462–475](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/maintenance-page.tsx#L462-L475)

**Recommendation and acceptance.** Use phone summary rows for balance, status and the primary record action, with expandable supporting columns. Reuse the landlord rent cards where the staff action model permits. Add a visible selected filter or a labeled compact picker for categories. At 320 px and enlarged text the primary action and current filter are accessible without sideways scrolling. A semantic comparison table can remain available when appropriate.

#### U03 — Tap targets, contrast, headings, and insets vary across the shell

**Screen and role.** Page headers, forms, messages, Calendar and dialogs · All. **Category.** Accessibility and UI. **Priority and effort.** P1 · Medium.

**Issue and impact.** The phone portal’s bell and account controls are about 36 px, other shared controls can be 28–32 px, and the chat audience selector is 28 px. Faint text on white measures 2.88:1, and the very light input edge alone is weak as a control boundary. Several detail views use the Back destination as a main heading or add a second main heading. Safe-area and keyboard behavior has no complete shell-level contract. Dialog tests also emit some missing-description warnings.

**Evidence.** Sizing and markup were verified in source and compared with captured screens. The root has a `100dvh` rule, the app frame specifies `100vh`, and the page viewport lacks `viewport-fit=cover`. Physical device inset behavior is unverified. [Tenant request detail](evidence/06-tenant-request-detail-320.jpg) · [Phone account menu](evidence/14a-portal-account-menu-390.jpg) · [src/client/styles.css:23–33](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/styles.css#L23-L33) · [src/client/styles.css:478–501](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/styles.css#L478-L501) · [src/client/components/chrome/notification-bell.tsx:22–34](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/chrome/notification-bell.tsx#L22-L34) · [src/client/components/chrome/account-menu.tsx:40–63](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/chrome/account-menu.tsx#L40-L63) · [src/client/components/ui/button.tsx:34–44](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/ui/button.tsx#L34-L44) · [src/client/components/ui/input.tsx:8–18](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/ui/input.tsx#L8-L18) · [src/client/components/maintenance/request/request-detail-view.tsx:292–337](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request/request-detail-view.tsx#L292-L337) · [index.html:5](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/index.html#L5)

**Recommendation and acceptance.** Put mobile hit-target, text, contrast, and inset rules into shared primitives. Use the actual screen name as one h1, a separately named Back control, and restore focus after route and dialog actions. Frequent touch controls meet the 44–48 px design target, normal text meets 4.5:1, and important non-text control boundaries and focus meet 3:1 where applicable. Verify 200% text, 320 px reflow, keyboard focus, VoiceOver, TalkBack, bottom sheet scroll, and physical safe areas. [WCAG focus not obscured](https://www.w3.org/WAI/WCAG22/Understanding/focus-not-obscured-minimum.html)

#### U04 — Tenant document Preview leads to a placeholder below the list

**Screen and role.** Documents · Tenant. **Category.** UX and functionality. **Priority and effort.** P1 · Small.

**Issue and impact.** Preview selects a row and appends metadata after the list. It has no real preview and lacks focus or scroll handoff. Download sits after a large placeholder, so selecting the row can appear to do nothing.

**Evidence.** Verified by opening the building notice and scrolling down to “Preview unavailable” and Download. The code uses a short-lived document URL. Completion of the local browser download was not confirmed. [After Preview](evidence/11a-tenant-document-after-preview-390.jpg) · [Download position](evidence/11b-tenant-document-download-390.jpg) · [src/client/components/documents/tenant-documents-page.tsx:229–243](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/documents/tenant-documents-page.tsx#L229-L243) · [src/client/components/documents/tenant-documents-page.tsx:375–406](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/documents/tenant-documents-page.tsx#L375-L406) · [src/client/components/documents/tenant-documents-page.tsx:476–483](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/documents/tenant-documents-page.tsx#L476-L483) · [src/client/components/documents/tenant-documents-page.tsx:519–543](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/documents/tenant-documents-page.tsx#L519-L543)

**Recommendation and acceptance.** Make Download available per row, with optional accessible file details and concise loading/failure feedback. Preserve signed transport and document permissions. At 320 px the user can initiate a download directly from a row on a long list, see a useful result if the file is inaccessible, and return focus to that row.

#### U05 — A production-mode tenant route exposes simulated payment initiation

**Screen and role.** Home, Pay rent and Ledger · Tenant. **Category.** UX and functionality. **Priority and effort.** P1 · Medium.

**Issue and impact.** Home promotes “Pay rent · preview.” The route displays real scoped balance data alongside simulated card, ACH, and Zelle controls and a disabled authorization step. Users may follow an example recipient or think a payment failed to complete. The ledger and staff record-payment functionality are separate existing flows.

**Evidence.** Verified in the production-mode local UI. It clearly labels the demo but still runs through methods, an amount, and an unavailable confirmation. A fake recipient exists in the Zelle overlay source. [Payment preview](evidence/13-tenant-payment-preview-390.jpg) · [src/client/components/home/tenant-home-page.tsx:481–490](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/tenant-home-page.tsx#L481-L490) · [src/client/components/payments/pay-rent-view.tsx:221–271](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/payments/pay-rent-view.tsx#L221-L271) · [src/client/components/payments/overlays/zelle-overlay.tsx:55–76](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/payments/overlays/zelle-overlay.tsx#L55-L76) · [README.md:111–120](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/README.md#L111-L120)

**Recommendation and acceptance.** Gate initiation previews to demo environments. Show current authorized balance, ledger, and verified instructions in production. No example recipient or disabled authorization path appears in the live tenant portal. Admin payment recording and landlord read-only history retain their approved behavior. Online collection needs its own product and rollout decision.

#### U06 — Request photo recovery differs by role

**Screen and role.** Request submission, photos and tracking · Tenant and landlord. **Category.** Functionality and code. **Priority and effort.** P2 · Medium.

**Issue and impact.** Tenant creates the request first, then uses a single aggregate photo attempt. A partial transfer can leave the user uncertain which photos arrived and redirect them to detail to add photos again. The landlord form already has finer per-file results and retry, with a saved request reference.

**Evidence.** The basic tenant form and seeded request photo viewer worked. Partial upload behavior is code-inferred. [Request submission](evidence/04-tenant-submit-390.jpg) · [Photo viewer](evidence/37a-admin-request-photo-390.jpg) · [src/client/components/maintenance/tenant-submit-dialog.tsx:195–259](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/tenant-submit-dialog.tsx#L195-L259) · [src/client/components/maintenance/landlord-report-issue-page.tsx:224–259](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/landlord-report-issue-page.tsx#L224-L259)

**Recommendation and acceptance.** Reuse per-file status and retry with a direct link to the saved request. Keep completed uploads and the request ID if the client reconnects. With one of two uploads failing, the UI shows one saved request, one completed photo, one failed photo, and a retry that uploads only the failed photo.

#### U07 — Urgent guidance depends on verified configuration

**Screen and role.** Tenant Home, Requests, and new request form · Tenant. **Category.** Functionality and UX. **Priority and effort.** P1 · Small.

**Issue and impact.** The UI advises calling the office and after-hours line. When configuration is absent it shows “To be confirmed,” potentially leaving a tenant with no contact path for a time-sensitive repair.

**Evidence.** Verified in the local build with the contacts unset, which was an audit assumption. Live contact configuration was not available. [Requests and urgent notice](evidence/03-tenant-requests-390.jpg) · [New request sheet](evidence/04-tenant-submit-390.jpg) · [src/client/lib/support-contact.ts:40–70](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/support-contact.ts#L40-L70) · [src/client/components/patterns/support-contact-notice.tsx:39–72](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/patterns/support-contact-notice.tsx#L39-L72) · [.env.example:19–23](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/.env.example#L19-L23)

**Recommendation and acceptance.** Verify and publish supported emergency, office, and after-hours paths using the existing configuration. A pre-launch check validates the values and links on mobile, including a tenant without a configured unit. In a live release the user can reach the approved contact in one tap and the application has an actionable fallback when a line is unavailable.

### Frontend architecture and authorization

#### A01 — Tenant ledger uses broader row and field scope than Home

**Screen and role.** Tenant Ledger and transaction details · Tenant, including co-tenants. **Category.** Security and functionality. **Priority and effort.** P0 · Large.

**Issue and impact.** Source policy authorizes by current unit, and the ledger reads all rows visible to that policy. That can include charges from a previous or nonmember lease on that unit if such rows are present. The UI maps and displays payment references and free-text notes. Home instead scopes through lease membership and prefers active leases. This creates a code-supported confidentiality and balance-consistency risk, with deployed policy and historical records unverified.

**Evidence.** Code-inferred for prior/nonmember records. The seeded normal ledger confirmed the screen, not a live disclosure. The ledger explicitly describes shared balances and private payment details. [Tenant ledger](evidence/12-tenant-ledger-390.jpg) · [supabase/migrations/20261114203000_ledger_grants_and_deny_maintenance.sql:74–107](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/supabase/migrations/20261114203000_ledger_grants_and_deny_maintenance.sql#L74-L107) · [supabase/migrations/20261113210000_phase3_tenant_maintenance_status_history.sql:174–187](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/supabase/migrations/20261113210000_phase3_tenant_maintenance_status_history.sql#L174-L187) · [src/client/components/payments/load-tenant-payments.ts:105–127](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/payments/load-tenant-payments.ts#L105-L127) · [src/client/components/payments/load-tenant-payments.ts:146–163](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/payments/load-tenant-payments.ts#L146-L163) · [src/client/components/payments/payment-ledger-view.tsx:172–178](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/payments/payment-ledger-view.tsx#L172-L178) · [src/client/components/payments/payment-ledger-view.tsx:285–306](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/payments/payment-ledger-view.tsx#L285-L306) · [src/client/lib/data.ts:2062–2111](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/data.ts#L2062-L2111)

**Recommendation and acceptance.** Confirm the approved scope for current co-tenants, former members and their own history. Align server policy and a minimal tenant-facing projection with that decision. Home and Ledger use the same balance context, and references or staff notes are included only by explicit field policy. Release checks prove approved co-tenants retain shared totals, unrelated leases and internal fields stay out, authorized personal history still works, and staff recording/reconciliation retains existing rights.

#### A02 — All roles pay for a single initial JavaScript bundle

**Screen and role.** Sign-in and first route · All. **Category.** Performance and code. **Priority and effort.** P1 · Large.

**Issue and impact.** Static route imports include admin-only pages, all role views, and tools on the initial path. The lone JS file is 1,464.88 kB minified and 405.79 kB gzip in the default production build. This increases download and parse work on mobile. The dashboard’s dynamic imports cannot split a data module that is also statically imported.

**Evidence.** Verified production build output and import graph. No field timing was measured. [src/client/app.tsx:11–61](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/app.tsx#L11-L61) · [src/client/components/home/landlord-home-page.tsx:361–431](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/landlord-home-page.tsx#L361-L431) · [vite.config.ts:1–37](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/vite.config.ts#L1-L37)

**Recommendation and acceptance.** Split auth and role/route modules. Defer heavy history, documents, gallery and media code. Use a provisional first-route JS budget of 200 kB gzip and confirm tenant first load fetches zero admin-only route chunks. Compare cold and warm starts on a fixed Android profile and collect mobile field LCP, INP and CLS without including private page data in telemetry. [Core Web Vitals](https://web.dev/articles/vitals)

#### A03 — Dashboard bootstrap and count queries duplicate work

**Screen and role.** Admin Dashboard, owner Home and shared badges · Admin and landlord especially. **Category.** Performance and code. **Priority and effort.** P1 · Large.

**Issue and impact.** Admin bootstrap issues broad lookups, Dashboard waits for that gate, then it awaits 16 data sources. Landlord Home awaits a group of portfolio, history and inbox reads. Dashboard, navigation and bell can independently fetch overlapping inputs or recompute capped summaries. Context updates can rerender consumers above the active route. This increases perceived load time and creates opportunities for inconsistent counts.

**Evidence.** Code-inferred execution cost from the source dependency graph. The tenant optional-read failure was verified separately in H02. [src/client/hooks/use-app-state.ts:69–130](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/hooks/use-app-state.ts#L69-L130) · [src/client/lib/data.ts:212–238](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/data.ts#L212-L238) · [src/client/hooks/use-admin-dashboard.ts:31–78](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/hooks/use-admin-dashboard.ts#L31-L78) · [src/client/hooks/use-admin-dashboard.ts:155–207](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/hooks/use-admin-dashboard.ts#L155-L207) · [src/client/components/chrome/use-admin-nav-counts.ts:40–97](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/chrome/use-admin-nav-counts.ts#L40-L97) · [src/client/components/home/landlord-home-page.tsx:361–431](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/home/landlord-home-page.tsx#L361-L431) · [src/client/app.tsx:650–656](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/app.tsx#L650-L656)

**Recommendation and acceptance.** Split core triage and summary data from secondary feeds, key cached requests to the role and viewer, and share derived counts. Keep the last authorized model visible and labeled when refresh fails. A delayed calendar, history, or inbox call does not delay the primary queue. There is no more than one in-flight count query per viewer and resource, and empty, stale, and unavailable counts stay distinct.

#### A04 — Auth and bootstrap results can outlive a viewer transition

**Screen and role.** Sign-in, sign-out and shared state · All, especially shared phones and staff. **Category.** Security and code. **Priority and effort.** P1 · Medium.

**Issue and impact.** Initial session hydration and auth events can start overlapping role loads. Several central data, error, and notice states outlive sign-out. The keyed ViewerScopeProvider applies to descendants and does not guard earlier requests. A late result can theoretically update a subsequent viewer’s shell or display old data during a transition.

**Evidence.** Code-inferred. Local sign-in, sign-out and role routing worked on the checked accounts. The audited source did not establish a live cross-viewer disclosure. [src/client/hooks/use-auth.ts:53–88](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/hooks/use-auth.ts#L53-L88) · [src/client/hooks/use-auth.ts:97–112](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/hooks/use-auth.ts#L97-L112) · [src/client/hooks/use-app-state.ts:61–67](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/hooks/use-app-state.ts#L61-L67) · [src/client/hooks/use-app-state.ts:115–130](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/hooks/use-app-state.ts#L115-L130) · [src/client/app.tsx:650–655](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/app.tsx#L650-L655)

**Recommendation and acceptance.** Make auth and lookup updates latest-request-only, abort or ignore stale requests, and reset old data, unread state, and banners on identity or scope change. In a delayed-session regression, viewer A’s late response cannot affect the signed-out screen or viewer B’s shell and data. Keep RLS as the enforcement boundary.

#### A05 — A page failure can remove mobile navigation

**Screen and role.** Routed error recovery · All. **Category.** Functionality and code. **Priority and effort.** P1 · Medium.

**Issue and impact.** The persistent route boundary renders a fallback inside main. Page-level chrome also renders inside the boundary, and its failed state remains latched across route changes. A mobile user may be left with a reload action and lose independent navigation.

**Evidence.** Code-inferred for render exceptions. The browser’s network error state was a different path. [src/client/app.tsx:429–436](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/app.tsx#L429-L436) · [src/client/app.tsx:640–655](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/app.tsx#L640-L655) · [src/client/components/portal-error-boundary.tsx:16–45](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/portal-error-boundary.tsx#L16-L45) · [src/client/components/page-shell.tsx:49–87](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/page-shell.tsx#L49-L87)

**Recommendation and acceptance.** Keep essential chrome outside the route boundary and reset the content error at a safe route or viewer boundary. An injected error on one page leaves Home, Account, and navigation reachable. Moving to a working route renders it and clears the failed route state.

#### A06 — Missing backend configuration breaks startup before the auth UI

**Screen and role.** Production startup and sign-in · All. **Category.** Functionality and code. **Priority and effort.** P1 · Small.

**Issue and impact.** The module logs a warning, then constructs the Supabase client with empty values if config is absent. The installed SDK throws before Auth can show its intended configuration state. A build can succeed even if a mobile visitor gets a blank startup screen.

**Evidence.** Verified the SDK throws on missing URL using the installed package. The actual deployment variables were not tested. [src/client/lib/supabase.ts:4–23](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/lib/supabase.ts#L4-L23) · [src/client/hooks/use-auth.ts:90–95](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/hooks/use-auth.ts#L90-L95)

**Recommendation and acceptance.** Validate the required publishable client settings at release build or smoke time. Use a guarded runtime startup state if an invalid bundle is served. A missing/invalid URL or key fails the release check and produces a usable user-facing fallback in the app.

#### A07 — Launch-path phone coverage is optional and thin across engines

**Screen and role.** Release checks for all phone journeys · All. **Category.** Code and production readiness. **Priority and effort.** P1 · Medium.

**Issue and impact.** CI includes mobile-sized Home and Calendar smoke tests, plus broad unit/data coverage. The full 390 px touch project is opt-in. That leaves phone navigation, live messaging, failures, accessibility and keyboard regressions without a consistent required path.

**Evidence.** Verified from scripts and workflow. The existing suite result and one passing targeted rerun are documented in section A. [package.json:8–19](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/package.json#L8-L19) · [.github/workflows/ci.yml:91–100](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/.github/workflows/ci.yml#L91-L100) · [playwright.config.ts:11–45](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/playwright.config.ts#L11-L45) · [tests/README.md:15–21](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/tests/README.md#L15-L21)

**Recommendation and acceptance.** Require representative 320 px and 390 px checks in CI for the four homes, tenant repair, worker visit, owner documents and history, admin first contact, two-session messaging, and role scope. Add release verification on physical iOS/Android. Seed draft/retry and viewport-height regressions and make the historical audience test deterministic before using it as a release signal.

#### A08 — Request detail can retain asynchronous state across request IDs

**Screen and role.** Request detail and photo upload · All eligible roles. **Category.** Code and functionality. **Priority and effort.** P3 · Medium.

**Issue and impact.** The recent detail split is a useful reuse point. A change to the request ID within the same mounted detail can still leave local state or callback lifetimes alive. Photo retry and older upload completion do not consistently share the request-load generation guard. This could show the wrong thumbnail or status while rapidly switching authorized requests.

**Evidence.** Code-inferred. The seeded photo viewer worked on the checked request. [src/client/components/maintenance/request-detail-page.tsx:96–100](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request-detail-page.tsx#L96-L100) · [src/client/components/maintenance/request/use-request-detail.ts:68–78](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request/use-request-detail.ts#L68-L78) · [src/client/components/maintenance/request/use-request-detail.ts:135–150](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request/use-request-detail.ts#L135-L150) · [src/client/components/maintenance/request/use-request-photo-uploads.ts:55–65](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request/use-request-photo-uploads.ts#L55-L65) · [src/client/components/maintenance/request/use-request-photo-uploads.ts:86–109](https://github.com/CharmZoned/Maintenance-App-Portal/blob/3fe8799c3dd59d6be4a847141c95a7607a787f88/src/client/components/maintenance/request/use-request-photo-uploads.ts#L86-L109)

**Recommendation and acceptance.** Key request-scoped state and ignore late results from another request. Delaying the first request’s photo load or upload, then navigating to a second authorized request, never changes the second request’s thumbnails, state, or notices.

## E. Top 15 recommended changes

I ranked changes by the consequences of failure, frequency across core journeys, and effort. Small changes moved higher when they can remove a clear dead end quickly.

| Rank | Change | Why it ranks here | Priority · effort |
| ---: | --- | --- | --- |
| 1 | Reset and label the recipient audience on every request (M01). | Prevents an observable path to accidental disclosure in routine staff work. | P0 · Medium |
| 2 | Confirm and enforce tenant ledger row and field scope (A01). | Protects financial data while preserving authorized co-tenant balances. | P0 · Large |
| 3 | Sync active chats and reconcile on resume and reconnect (M02). | Both sides can act on the same repair update without a reload. | P0 · Large |
| 4 | Make both request composers follow the same write capability (M03). | Eliminates contradictory live and read-only states without changing role intent. | P1 · Medium |
| 5 | Put Request maintenance, urgent help, and repair follow-up first on Tenant Home (H01, H03, U07). | Improves the highest-stakes tenant task on the smallest screen. | P1 · Medium |
| 6 | Keep the mobile composer usable at reduced height (M05). | Unblocks typing and sending on smaller screens and with a keyboard. | P1 · Medium |
| 7 | Provide scoped phone navigation and correct Back paths (U01, M09). | Cuts repeated top-menu taps and keeps users in context. | P1 · Medium |
| 8 | Restore truthful failure and retry behavior for messages (M06). | Preserves work during bad connectivity and reduces duplicate sends. | P1 · Large |
| 9 | Make unread watermarks and long histories reliable (M07, M08). | Prevents old urgent conversations and unseen replies from silently disappearing. | P1 · Large |
| 10 | Make first-contact messaging work, with basic Admin search (M04). | Replaces two high-visibility dead ends with an existing office-DM workflow. | P1 · Medium |
| 11 | Put direct next-visit and highest-priority work on My Jobs (H05). | Reduces the time it takes technicians to find where to go and how to enter. | P1 · Medium |
| 12 | Prioritize owner and admin triage and convert narrow tables to task rows (H04, H06, U02). | Helps office and owner users act on field work at 320 px. | P1 · Medium |
| 13 | Release shared accessibility improvements (U03). | Fixes repeated target, contrast, heading, dialog, and inset issues across roles. | P1 · Medium |
| 14 | Separate critical loading, reduce bundle weight, and scope caches (H02, A02, A03, A04). | Keeps core actions available during partial failure and reduces mobile startup work. | P1 · Large |
| 15 | Give documents a direct Download and keep payment previews in demo (U04, U05). | Removes misleading calls to action while keeping useful document and ledger flows. | P1 · Medium |

## F. Implementation roadmap

### P0 — Critical launch blockers

- **Audience and scope first.** Agree the existing staff and recipient visibility rules and the approved tenant ledger sharing contract. Implement the per-request audience reset and explicit recipient labels early. Validate tenant-facing fields and membership on the server. Review the migrated release project using synthetic authorized fixtures before changing live access.
- **Foreground messaging next.** Establish a viewer- and thread-scoped refresh path with backfill and cleanup. Use a shared event or query contract that can support M07 and M08. Verify office and shared request conversations for each applicable role across two sessions.
- **Release condition.** All three P0 findings pass their defined criteria. Verify deployed auth configuration, authorized scopes and real urgent contact configuration as part of readiness, and resolve the full-suite historical audience flake before treating it as a green regression gate.

### P1 — Pre-launch improvements

1. **Quick wins.** Place tenant repair and verified urgent-help actions higher, expose direct document Download, wrap attention rows, relabel the Admin stub while first contact is being built, and fail fast on missing startup config. Address the stale error banner after a successful send.
2. **Shared mobile foundations.** Establish one phone page header and detail header, one safe-area-aware action/composer slot, consistent touch controls and colors, and route lifecycles for focus and Back. Use existing Radix primitives, role nav data and `withFrom` helpers. Keep independent chrome reachable during errors.
3. **Core role work.** Reshape homes around attention and next actions. Use shared summary row and empty/error components across owner and admin triage, worker visits and tenant request tracking. Replace the narrowest nested staff tables with mobile summaries and defer secondary sources.
4. **Chat follow-through.** First reconcile server write capability and a protected delivery state. Then ship stable summaries, cursor history, monotonic read marks, first contact and filters. Reuse the request submission ID behavior for message retries and the Request timeline’s stronger participant presentation. Verify role transitions and in-app links.
5. **Release verification.** Put selected phone journeys in required CI. Verify iOS and Android hardware for keyboard, safe areas, screen reader basics, slow/resumed connectivity, upload behavior, and device downloads. Compare bundle size and field metrics before and after route and query splitting.

### P2 — Post-launch enhancements

Improve bubble grouping and participant details. Add a visible removable request chip and more informative in-app feed states. Reuse safe photo links before considering native chat attachments. Expand per-file request upload recovery and accessible search. Consider opt-in push for repair and reply events after stable foreground delivery, durable read state and clean deep linking. Use pilot task data to decide whether filters beyond All and Unread or participant receipts will earn their place.

### P3 — Future optimization

Clean up request-scoped photo and route lifetimes, consolidate duplicate presentation and event code as adjacent work touches it, and revisit long chat list virtualization only if measured on-device memory or frame time warrants it. Keep active routes, permission semantics, and useful existing UI primitives.

## Evidence coverage by journey

| Step | Flow | Health and evidence |
| ---: | --- | --- |
| 1 | Sign-in and account recovery | **Working.** Sign-in and role routing worked for the four approved roles. Reset request, expired-link rendering, and pending approval appeared. Email completion remains unverified. [Sign-in](evidence/01-sign-in-390.jpg) · [Reset request](evidence/58-password-reset-request-390.jpg) · [Pending approval](evidence/59-pending-approval-390.jpg) |
| 2 | Tenant Home to repair submission and tracking | **Working with friction.** Synthetic repair saved and opened. The main CTA is too low and optional read failure blanks key Home content. [Tenant Home](evidence/02-tenant-home-320.jpg) · [Saved request](evidence/05-tenant-request-submitted-390.jpg) |
| 3 | Tenant documents, ledger, and payment preview | **Partial.** Document access and download entry are visible after extra scroll. Ledger is rendered, with a policy-scope gate. Payment methods are illustrative. [Documents](evidence/11-tenant-documents-390.jpg) · [Tenant ledger](evidence/12-tenant-ledger-390.jpg) |
| 4 | Owner home through attention, property, rent and documents | **Working with friction.** Report Issue and scoped portfolio routes render. Context truncates, late rent enters the generic property route, and Back can lose Home. [Owner Home](evidence/16-landlord-home-390.jpg) · [Owner history](evidence/24-landlord-payment-history-390.jpg) |
| 5 | Technician My Jobs, calendar and assigned detail | **Working with friction.** Upcoming expansion and dated calendar route provide visit context. The top next-visit summary lacks a direct task action. [My Jobs](evidence/28-worker-home-390.jpg) · [Job detail](evidence/30-worker-job-detail-390.jpg) |
| 6 | Admin Dashboard, triage and workspace | **Working with friction.** Operational screens and creation forms render. Important actions are lower on the dashboard, and transactional tables stay wide on narrow phones. [Admin Dashboard](evidence/34-admin-home-390.jpg) · [Narrow Rent](evidence/44-admin-rent-320.jpg) |
| 7 | Inbox, request discussion and office DMs across roles | **Launch blockers.** A committed reply needed reload, a staff audience carried across requests, and first contact dead-ended. Basic office sends and eligible seeded threads worked. [Before reload](evidence/15b-tenant-office-receiver-before-refresh-390.jpg) · [Audience](evidence/36b-admin-shared-audience-next-390.jpg) |
| 8 | Notification bell, Back and failure recovery | **Partial.** In-app feed appeared, and a 503 message draft survived retry. Browser Back left the inbox and error feedback could remain after success. [Bell](evidence/07-tenant-notifications-390.jpg) · [Retry](evidence/57a-chat-manual-send-retry-390.jpg) |

[Complete evidence index](Evidence%20Index.md)
