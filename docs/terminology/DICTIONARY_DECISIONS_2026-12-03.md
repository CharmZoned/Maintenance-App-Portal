# Dictionary decisions · December 3, 2026

The product owner approved all 40 register decisions, including the four amendments of December 3, 2026 to D11, D15, D20 and D36. 102 dictionary rows listed under those decisions were still **Pending**, because no approval named them exactly. This record decides each of them and lists where the app copy was changed to match. The [decision register](TERMINOLOGY_DECISION_REGISTER.md) stays the source for the 40 decisions. This file covers only these rows.

**Source** · Rows were selected by script: every `LG-…` ID in a section's "Dictionary terms" line of [TERMINOLOGY_CONFLICTS.md](TERMINOLOGY_CONFLICTS.md) whose Decision Status in [terminology-dictionary.csv](terminology-dictionary.csv) was not Approved. App behavior was read from the code on branch `claude/youthful-wright-rlge81` after commit `43e9726`.

**Outcome** · 102 rows decided: 42 kept as the app already showed them, 44 approved with a change applied to the app, 8 internal or gated with no user-facing copy, and 8 for the public website repo. The CSV and the [master dictionary](MASTER_DATA_DICTIONARY.md) were updated together. Both still have 434 rows and identical content.

## Decision principles

The first priority is that **users must not be confused**.

1. **Follow the approved decisions.** The roles are Administrator, Landlord, Maintenance Technician and Tenant. The support identity is the Landlord Gopher Team. User-facing copy never says "the office", "office", "staff", "Property owner" or "Owner". Other approved names: Maintenance Request(s), Messages, Technician (not worker), Available Job, Shared Area, Rent Management, Rent Summary, Tenant Payment History and Payment Ledger. Use the D29 measures and statuses and Device Notifications. Event titles use Title Case in D27 style, for example Visit Scheduled, Work Completed and Assignment Released.
2. **One concept, one label.** A concept has the same label across roles and screens, and different concepts never share a label. Read the handler, predicate or computation before naming a value. For example, the tenant's balance and the landlord's Outstanding Rent turned out to be the same computation, so they now share the label.
3. **Case.** Navigation, headings, buttons, chips, tabs, status values and form labels use Title Case. Helper text, toasts and notification bodies use sentence case. Only display copy changes. Database values, routes, IDs, keys and TypeScript identifiers stay as they are.
4. **Keep a clear label.** When the existing label is already clear and consistent, approve it as-is instead of rewording it. Labels for gated or unreleased features (workflow v2, self-claim) and internal-only document terms (D40) are decided here, with their scope marked.
5. **Choose the safest accurate wording.** Some rows need a product or policy decision that the code can't settle, such as a promise about delivery or money movement. Those rows get the safest accurate wording and are listed under [Needs owner confirmation](#needs-owner-confirmation).

## Decisions

The decision IDs from the conflict analysis follow each Term ID. "App change?" names the files whose visible copy changed, relative to `src/client/` unless shown otherwise. Matching test assertions were updated in the same commit.

| Term ID | Decision | Current term | Decided label(s) and scope | Rationale | App change? |
| --- | --- | --- | --- | --- | --- |
| LG-ACC-007 (D01) | Approved as-is | Property manager | Landlord Gopher Team (tenant Home contact card heading). "Property manager" is not a visible label | D01 names the support contact; no property-manager record exists to name a person. | no (already in tenant-home-page.tsx) |
| LG-OPS-027 (D02) | Approved, app updated | Filter properties by owner | Landlords · N (filter heading) / All Landlords (reset tile) / Filter properties by landlord (group name) / Show all landlords / Landlord not set | D02 retires Owner; the filter is the Landlord relationship. | yes: properties/owner-filter.tsx, properties-list.tsx, property-card.tsx, property-owners.ts |
| LG-OPS-029 (D02, D36) | Approved as-is | Add landlord | Add Landlord (open form) / Save Landlord (submit) / Edit Landlord / Delete Landlord | Matches D02 and the D36 open/submit split. | no |
| LG-ACC-009 (D03) | Approved, app updated | Trades / services | Trades (Team Member dialog and Account › Work Profile) | One field, one label; Account already said Trades. | yes: people/team-member-dialog.tsx |
| LG-OPS-015 (D03) | Approved as-is | Add team member | Add Team Member (open form) / Save Team Member (submit); dialog intro no longer says "office staff" | D03 Team Member record; D01 retires office wording. | yes (intro only): people/team-member-dialog.tsx |
| LG-ACC-017 (D04) | Approved, app updated | No role yet | No Portal Role (Portal Accounts role picker placeholder) | Pairs with the approved Portal Role field label. | yes: users/users-page.tsx |
| LG-ACC-018 (D04) | Approved, app updated | Not linked yet | Not Linked Yet (status under the [Role] Record heading); blocked-screen hints name Tenant Record / Landlord Record / Team Member Record | Same record names everywhere; status keeps its existing words. | yes: users/users-page.tsx, app.tsx |
| LG-ACC-021 (D05) | Approved, app updated | Ask the office for an invite | Maintenance Technician? Contact the Landlord Gopher Team before you sign up. (sign-up guidance; no invitation is promised) | D01/D03 names; the app sends no invites, so none is promised. | yes: auth/login-page.tsx |
| LG-ACC-038 (D06) | Approved, app updated | Check again | Check Again (button on pending, unlinked and not-set-up screens; hints say "select Check Again") | Button Title Case; the action re-reads approval and link. | yes: app.tsx |
| LG-ACC-008 (D07) | Approved as-is | Vendor | Vendor (People directory record; actions Create Vendor / Select Vendor per D07) | Already consistent with D07. | no |
| LG-OPS-108 (D07) | Approved as-is | Unassigned | Unassigned (assignee value when no team member is assigned) | Names the assignee field value; Needs Assignment stays the queue (D08). | no |
| LG-OPS-109 (D07, D19) | Approved, app updated | Assign and schedule | Assign Technician and Schedule Visit (combined action at every entry point) / "Assign a technician" (next-step text) | D19 names both halves; the row menu said "Assign and schedule". | yes: maintenance/maintenance-request-row.tsx, lib/admin-dashboard.ts |
| LG-REQ-072 (D07) | Approved as-is | Vendor | Vendor (request field) with Select Vendor action | Already consistent with D07. | no |
| LG-REQ-040 (D08) | Approved as-is | New | New (status: stored Open with no assignee) | Shared status map, all roles. | no |
| LG-REQ-041 (D08) | Approved as-is | Assigned | Assigned (status) | Shared status map, all roles. | no |
| LG-REQ-042 (D08) | Approved, app updated | In progress | In Progress (status chip, filters and menus, all roles) | Status values use Title Case like D29 charge statuses. | yes: lib/request-status.ts and consumers |
| LG-REQ-043 (D08) | Approved, app updated | On hold | On Hold (status chip, filters and menus, all roles) | Status values use Title Case like D29 charge statuses. | yes: lib/request-status.ts and consumers |
| LG-OPS-103 (D08) | Approved as-is | Active | Active (administrator request-queue tab: Open Requests that are past Needs Assignment) | Bare Active no longer labels accounts (D05) or availability (D31), so the tab is unambiguous. | no |
| LG-OPS-105 (D08) | Approved, app updated | On hold | On Hold (landlord queue tab and summary card) | Same status label as LG-REQ-043. | yes: maintenance/landlord-maintenance-page.tsx |
| LG-OPS-106 (D08) | Approved as-is | Completed | Completed (status chip and queue tab) | D20 keeps Completed as the badge. | no |
| LG-REQ-022 (D09) | Approved as-is | Priority | Priority (field label) | Clear and consistent. | no |
| LG-REQ-023 (D09) | Approved as-is | Low | Low (priority value) | Only High needs qualifying, to separate it from Emergency (D09). | no |
| LG-REQ-024 (D09) | Approved as-is | Normal | Normal (priority value) | Only High needs qualifying, to separate it from Emergency (D09). | no |
| LG-NOT-028 (D09, D27) | Approved as-is | High-priority maintenance request | High-Priority or Emergency Maintenance Request (email subject) / "Emergency request" or "High Priority request" (Notifications row, by priority) | Matches D09 and D27. | no |
| LG-ACC-077 (D12) | Approved (internal scope) | Unknown legacy cost | Technician Pay Not Recorded (if ever displayed). Never shown as $0 | D12 names the amount; a missing value must not read as zero. | no (no visible copy) |
| LG-ACC-055 (D13) | Approved (internal scope) | Payment receipt | Payment Receipt (record and file name) | Receipts are not generated for users yet. | no |
| LG-REQ-135 (D13) | Approved, app updated | Bank confirmation reference (optional) | Bank Confirmation Reference (optional) | Form label Title Case; the optional marker stays lowercase. | yes: payments/overlays/zelle-overlay.tsx |
| LG-REQ-103 (D14) | Approved, app updated | Payments | Rent & Payments (tenant page title, breadcrumb and Home card heading) | The page and its Home card held two names for one destination. | yes: payments/payments-page.tsx, home/tenant-home-page.tsx |
| LG-REQ-105 (D14) | Approved, app updated | Test data · no money moves | Preview only · No money is sent from the portal (banner on Preview Rent Payment and Payment Ledger; tenant Home footnote) | "Test data" was wrong on the live ledger; D14 calls the pay screen a preview. | yes: payments/payments-chrome.tsx, home/tenant-home-page.tsx |
| LG-REQ-115 (D14) | Approved, app updated | Pending payments | Awaiting Payment Verification (tenant balance card; shows "—" and "Not shown here yet" until wired) | D13 names reported, unconfirmed payments; "Pending payments" was a second label. | yes: payments/balance-summary-card.tsx |
| LG-REQ-139 (D14) | Approved, app updated | Receipt · unavailable | Receipt Unavailable (disabled button until receipts ship; then Download Receipt) | Says why the button is disabled; Title Case button. | yes: payments/payment-ledger-view.tsx |
| LG-OPS-135 (D15) | Approved, app updated | Landlord can see | Landlord and Administrators (administrator views) / You and the Landlord Gopher Team (landlord views) | One audience, one label per viewer; retires "can see" and "(+ …)" forms. | yes: documents/admin-documents-page.tsx, admin-upload-document-dialog.tsx, properties/property-documents-panel.tsx, units/unit-page.tsx |
| LG-OPS-136 (D15) | Approved, app updated | Tenant can see | Tenants, Landlord and Administrators (administrator views) / Tenants, You and the Landlord Gopher Team (landlord rows and share picker) | Names every audience that can open the file; scope stays in Entire Property / Unit. | yes: same files plus lib/landlord-documents.ts, documents/landlord-share-document-dialog.tsx |
| LG-WEB-030 (D16, D34) | Approved (website repo) | What would you like to know? | What would you like to know? (listing inquiry) / Tell us about your property (management inquiry) | One stored field; the prompt fits each form. | no (website repo) |
| LG-REQ-038 (D17) | Approved as-is | Request number | Request Number (label); value #MR-000000 | Clear and shared by all roles. | no |
| LG-OPS-019 (D17) | Approved, app updated | Open jobs | N open requests (per team member: non-completed requests assigned to them) | Administrators see Maintenance Requests (D17); My Jobs is the technician view. | yes: people/people-page.tsx |
| LG-REQ-031 (D18) | Approved, app updated | Request submitted. Staff will update status in the portal. | Maintenance request submitted. The Landlord Gopher Team will review it. ("…with photos." variant; tenant and landlord) | Same toast for both roles; retires "Staff" and the "shortly" promise. | yes: maintenance/tenant-submit-dialog.tsx, landlord-report-issue-page.tsx |
| LG-REQ-032 (D18) | Approved, app updated | Request submitted, but the photos didn’t upload. Open the request to add them. | Maintenance request submitted, but the photos didn’t upload. Open the request to add them. (tenant) / Your maintenance request #MR-… was submitted, but N photos didn’t upload. (landlord) | Uses the D18 verb; landlord copy said "saved". | yes: maintenance/tenant-submit-dialog.tsx, landlord-report-issue-page.tsx |
| LG-REQ-033 (D18) | Approved, app updated | We couldn’t send your request. Check your connection and try again. | We couldn’t submit your maintenance request. Check your connection and try again. | Mirrors Submit Maintenance Request (D18). | yes: maintenance/tenant-submit-dialog.tsx, landlord-report-issue-page.tsx |
| LG-REQ-051 (D19) | Approved, app updated | Scheduled | Scheduled Visit (details field and My Jobs column header); "Not scheduled yet" when empty | D38 Scheduled Visit; the column said "Scheduled". | yes: maintenance/request-list-row.tsx |
| LG-OPS-122 (D19) | Approved as-is | Missed visits | N missed visits (count chip) / "(missed)" after a visit time | Clear; status chip counts stay sentence case. | no |
| LG-REQ-086 (D20) | Approved, app updated | Yes, it’s fixed | Yes, It’s Fixed (Tenant Feedback button) | Button Title Case; wording kept. | yes: maintenance/request/tenant-fix-check.tsx |
| LG-REQ-087 (D20) | Approved, app updated | Still a problem | Still a Problem (Tenant Feedback button) | Button Title Case; wording kept. | yes: maintenance/request/tenant-fix-check.tsx |
| LG-REQ-088 (D20) | Approved, app updated | Reopen | Reopen Request (administrator button); toast "Request reopened." | Names the object like Delete Maintenance Request. | yes: maintenance/request/request-timeline.tsx |
| LG-REQ-029 (D21) | Approved, app updated | Yes, if no one home | OK to Enter if No One Is Home (Permission to Enter value; pair: Schedule Entry with Tenant) | The picker and the details card used two labels for one value. | yes: maintenance/tenant-submit-dialog.tsx, request/request-details-card.tsx, request/dialogs/edit-details-dialog.tsx, my-jobs-page.tsx, landlord-report-issue-page.tsx |
| LG-OPS-129 (D21) | Approved as-is | Where is the issue? | Where is the issue? (landlord intake question; choices Unit … / Shared Area) | Plain question; choices already use D21 Shared Area. | no |
| LG-REQ-068 (D22) | Approved, app updated | Accept job | Accept Job (technician, on an Available Job; gated by workerSelfClaim) | Button Title Case; job is the technician view (D17). | yes: maintenance/request/request-actions-panel.tsx, phone-action-bar.tsx |
| LG-REQ-069 (D22) | Approved, app updated | Release job | Release Job (technician; dialog "Release this job?"; administrator event Assignment Released; gated) | Button Title Case; D27 names the event. | yes: maintenance/request/request-actions-panel.tsx, dialogs/release-dialog.tsx |
| LG-ACC-061 (D22) | Approved (internal scope) | Workflow version | Workflow Version (internal v1/v2 marker; never shown to users) | Engineering term only. | no |
| LG-ACC-062 (D22) | Approved (internal scope) | Work stage | Work Stage (internal, workflow v2 only; gated) | Not released; users see the D08 statuses. | no |
| LG-MSG-009 (D24) | Approved as-is | Regarding #MR-… | Regarding #MR-000000 / Regarding a request (number not available) | Short, clear link under a Landlord Gopher Team message. | no |
| LG-NOT-003 (D25) | Approved as-is | You’re all caught up | You’re all caught up. (empty Notifications) | Clear and friendly; errors and loading never show it. | no |
| LG-NOT-004 (D25) | Approved as-is | Couldn’t refresh | Couldn’t refresh. Showing the last loaded notifications. | Already says what is shown. | no |
| LG-NOT-005 (D26) | Approved, app updated | Notification preferences | Notification Preferences (Account › Notifications heading) | Heading Title Case. | yes: account/notification-preferences-card.tsx |
| LG-NOT-006 (D26) | Approved as-is | In-app alerts | In-app notifications (helper text); the bell and panel are Notifications (D25) | No separate In-app alerts label is shown. | no |
| LG-NOT-007 (D26) | Approved as-is | Email | Email (channel toggle beside Device Notifications) | Clear channel name. | no |
| LG-NOT-013 (D26) | Approved, app updated | Disable this device | Disable on This Device | Says it only affects this device; Title Case button. | yes: account/phone-notifications-setup.tsx |
| LG-NOT-014 (D26) | Approved, app updated | Remove | Remove Device | Names what is removed. | yes: account/phone-notifications-setup.tsx |
| LG-NOT-015 (D26) | Approved as-is | Saved to your account | Saved to your account (device row helper) | Clear. | no |
| LG-NOT-016 (D26) | Approved, app updated | Send test notification | Send Test Notification | Button Title Case. | yes: account/phone-notifications-setup.tsx |
| LG-NOT-017 (D26) | Approved, app updated | Add Landlord Gopher to your Home Screen | Add Landlord Gopher to Your Home Screen (iPhone and iPad guidance heading) / "Add Landlord Gopher to your Home Screen first" (status) | Brand name (D35) instead of "this site"; heading Title Case. | yes: lib/push-platform.ts, account/phone-notifications-setup.tsx |
| LG-NOT-018 (D26) | Approved as-is | Notifications are blocked on this device | Notifications are blocked on this device (status line) | Clear status sentence. | no |
| LG-NOT-009 (D27) | Approved as-is | Request updates | Request Updates (preference category) | Already Title Case and D27 style. | no |
| LG-NOT-010 (D27) | Approved as-is | New messages | New Messages (preference category) | Already Title Case and D27 style. | no |
| LG-NOT-020 (D27) | Approved as-is | New maintenance request | New Maintenance Request (event title) | Matches D27. | no |
| LG-NOT-021 (D27) | Approved as-is | Maintenance request assigned | Maintenance Request Assigned (event title) | Matches D27 style. | no |
| LG-NOT-023 (D27) | Approved as-is | Visit rescheduled | Visit Rescheduled (event title) | Pairs with Visit Scheduled. | no |
| LG-NOT-024 (D27) | Approved as-is | Work started | Work Started (event title) | Pairs with Work Completed. | no |
| LG-NOT-026 (D27) | Approved as-is | Request reopened | Maintenance Request Reopened (event title); toast "Request reopened." | Matches D27 style. | no |
| LG-NOT-029 (D27) | Approved as-is | New message | New Message (event title) | Matches D27 style. | no |
| LG-OPS-065 (D29) | Approved as-is | Rent charge | Rent Charge (one charge record; "rent charges" in sentences). The period measure is Rent Charged | Record noun stays distinct from the D29 measure. | no |
| LG-REQ-107 (D29) | Approved, app updated | Outstanding balance | Outstanding Rent (tenant balance card, Home tile and full-amount pay option) | Same computation as the landlord Outstanding Rent: unpaid remainder of non-waived charges. | yes: payments/balance-summary-card.tsx, pay-rent-view.tsx, payments-model.ts, home/tenant-home-page.tsx |
| LG-REQ-110 (D29) | Approved as-is | Paid up | Paid (status, D29) / "Paid in full" (balance helper line) | "Paid up" no longer appears. | no |
| LG-ACC-012 (D30) | Approved, app updated | Account | Account (each person’s own Account Settings) / Portal Account (administrator record, D30) | Page title now Title Case: Account Settings. | yes: account/account-page.tsx |
| LG-ACC-048 (D30) | Approved as-is | Rental application | Rental Application | Matches D30. | no |
| LG-OPS-093 (D30) | Approved, app updated | Applicant | Rental Applicant (person on a Rental Application) / New Sign-Up (portal account waiting for a role and approval) | One label was naming two different people. | yes: lib/admin-dashboard.ts, lib/calendar-events.ts |
| LG-ACC-011 (D31) | Approved, app updated | Gets new-request alerts | New Maintenance Request Alerts (Team Member flag; row shows ": On" / ": Off") | Uses the D27 category name. | yes: people/team-member-dialog.tsx, team-row.tsx |
| LG-ACC-041 (D31) | Approved, app updated | Profile | Profile (Account section). Sibling sections: My Home, My Properties, Work Profile, Notifications, Password & Sign-In, Help & Support | Navigation Title Case. | yes: lib/account-sections.ts |
| LG-ACC-050 (D32) | Approved (internal scope) | Listing publication | Rental Listing (published item); Marked for Marketing (the flag) | Matches D32 and D39. | no |
| LG-OPS-098 (D32) | Approved as-is | Website listings | Rental Listings (nav and page title) | Already applied for D32. | no |
| LG-OPS-100 (D32) | Approved, app updated | Vacant, not on your website | Vacant to List (tab and count); "vacant, not listed" in sentences; sibling tab Taken Down | Tab Title Case; no "your website" claim. | yes: listings/listings-page.tsx |
| LG-OPS-101 (D32) | Approved as-is | Publishing listings from the portal is coming soon | Retired. Rental Listings publishes now, so no "coming soon" copy remains | Nothing to show. | no |
| LG-OPS-039 (D32, D39) | Approved as-is | Occupancy | Occupancy (unit field: Vacant / Occupied; property and portfolio rate in %) | Clear in both places. | no |
| LG-OPS-041 (D32, D39) | Approved, app updated | Readiness | Move-In Readiness (field) / Ready for Move-In, Turnover Needed, Turnover in Progress, Rehab Needed, Rehab in Progress (values) | One value had four labels (Ready, Ready for move-in, Ready to lease, Ready · not marketed). | yes: types.ts, properties/unit-dialog.tsx, listings/listing-editor-page.tsx, listings-page.tsx, lib/admin-dashboard.ts, lib/landlord-rent.ts, lib/landlord-properties.ts |
| LG-ACC-031 (D33) | Approved as-is | Sign in | Sign in (button and links; D33 approved this casing) | D33 selected "Sign in". | no |
| LG-WEB-007 (D34) | Approved (website repo) | Contact Us | Contact Us About Property Management (links that open the management inquiry) / Contact Us (general navigation) | D34 settles the inquiry entry; general help stays Contact Us. | no (website repo) |
| LG-WEB-027 (D34) | Approved (website repo) | First name / Last name | First Name / Last Name | Form labels in Title Case. | no (website repo) |
| LG-WEB-028 (D34) | Approved (website repo) | Phone number / Email | Phone Number / Email Address, with helper "Enter a phone number or email address." | Names both fields and the either/or rule. | no (website repo) |
| LG-WEB-029 (D34) | Approved (website repo) | How did you hear about us? | How did you hear about us? | Plain question; keep. | no (website repo) |
| LG-WEB-032 (D34) | Approved (website repo) | Couldn’t send your inquiry | Couldn’t send your inquiry | Matches Send Inquiry (D16/D34); keep. | no (website repo) |
| LG-WEB-001 (D35) | Approved (website repo) | Landlord Gopher Investor Concierge Services | Landlord Gopher Investor Concierge Services (legal, privacy and formal contexts) / Landlord Gopher (everywhere else) | D35 brand plus a formal legal name. | no (website repo) |
| LG-OPS-038 (D36) | Approved as-is | Add unit | Add Unit / Save Unit / Save Changes / Delete Unit | Already applied for D36. | no |
| LG-OPS-047 (D36) | Approved, app updated | Add tenant | Add Tenant (People, dialog and Quick Add menu) / Save Tenant | The Quick Add menu still said "Add tenant"; its siblings now use Title Case too. | yes: dashboard/quick-add-menu.tsx |
| LG-OPS-051 (D36) | Approved as-is | New lease | Add Lease / Save Lease / Save Changes / Delete Lease | Already applied for D36. | no |
| LG-OPS-114 (D36) | Approved, app updated | Delete this request? | Delete Maintenance Request (confirm button); dialog title "Delete this maintenance request?" | D36 Delete [Record] with the D17 record name. | yes: maintenance/request/dialogs/delete-request-dialog.tsx |
| LG-OPS-140 (D37) | Approved, app updated | Addendum | Addendum (Document Type value). Types everywhere: Lease / Addendum / Notice / Other | Landlords picked Addendum but saw Other; tenants saw a third set of names. | yes: lib/landlord-documents.ts, documents/tenant-documents-page.tsx |
| LG-OPS-119 (D38) | Approved as-is | Calendar | Calendar | Clear. | no |
| LG-OPS-031 (D39) | Approved, app updated | Type | Property Type (property form field) | Was the bare label "Type". | yes: properties/property-dialog.tsx |
| LG-WEB-023 (D39) | Approved (website repo) | Property type | Property Type (search filter); options Apartment / Townhome / Single-Family Home | Same label as the portal field. | no (website repo) |
| LG-UI-015 (D40) | Approved (internal scope) | Portal data model | Staging Data Model (current guides cite the staging revision checked) | D40 documentation rule. | no (docs only) |
| LG-UI-016 (D40) | Approved (internal scope) | Maintenance workflow v2 | Maintenance Workflow v2 (internal planning name; gated) | D40 keeps planning names searchable. | no (docs only) |
| LG-UI-017 (D40) | Approved (internal scope) | Production | Production (main branch); "master" only in dated historical notes | D40 historical-name rule. | no (docs only) |

## Needs owner confirmation

- **LG-REQ-105 · money promise.** The banner says "Preview only · No money is sent from the portal". Please confirm that no portal flow moves money today. Reporting a Zelle payment records a payment attempt, and the transfer itself happens in the tenant's bank. Earlier copy said "Test data" and "Demo views", which was wrong on the live Payment Ledger.
- **LG-REQ-115 · Awaiting Payment Verification on the tenant balance card.** The card always shows "—" with "Not shown here yet". Decide whether to connect it to the tenant's reported payments, which administrators already see as Awaiting Payment Verification, or to remove it.
- **LG-ACC-011 · New Maintenance Request Alerts.** The Team Member flag (`Staff.gets_request_alerts`) is saved but nothing reads it for delivery. New-request alerts go to administrators according to their own notification preferences. The dialog now says so. Decide whether to connect the flag or retire it.
- **LG-OPS-136 · "Tenants" document audience.** The label says Tenants, plural, because a property-wide document reaches every tenant at the property. Please confirm that the eligibility rule matches what landlords expect: current leases only, or also past tenants.

## Website repo

These rows apply to the public website repository. The wording is decided here, and no code changed in this repo.

| Term ID | Decided wording |
| --- | --- |
| LG-WEB-001 | Landlord Gopher Investor Concierge Services in legal, privacy and formal contexts; Landlord Gopher everywhere else |
| LG-WEB-007 | Contact Us About Property Management for links that open the management inquiry; Contact Us for general navigation |
| LG-WEB-023 | Property Type (search filter); options Apartment / Townhome / Single-Family Home |
| LG-WEB-027 | First Name / Last Name |
| LG-WEB-028 | Phone Number / Email Address, with helper “Enter a phone number or email address.” |
| LG-WEB-029 | How did you hear about us? |
| LG-WEB-030 | What would you like to know? (listing inquiry) / Tell us about your property (management inquiry) |
| LG-WEB-032 | Couldn’t send your inquiry |

## Seen outside these rows (not changed)

These follow-ups fall outside the 102 rows, so the copy was left as it is:

- The administrator page title "Office Settings" and the Account link "Rent defaults and office contact" still use "office" (`components/settings/settings-page.tsx`, `components/account/account-page.tsx`).
- The administrator Dashboard calendar shows "Office report" for a request with no tenant (`lib/admin-dashboard.ts`, `tenantOrOffice`).
- Two screens show raw stored values: the blocked screen's "Your account status is “…”" (`app.tsx`), and the Payment Ledger details line "Status partial" (`components/payments/payment-ledger-view.tsx`). Both should use the D05 and D29 labels.
- The request buttons "Change status" and "Put on hold" still use sentence case.

[Back to terminology audit](README.md)
