# Terminology conflicts

These findings describe the portal at the [pinned staging revision](https://github.com/CharmZoned/Maintenance-App-Portal/commit/984ba1a0cb90cce5e4e0179b33962a00e8a0711a). Evidence from the separate public website is labeled with its own source revision. Equivalent labels appear together when they refer to the same action or object. Where a term is overloaded, the functional finding identifies the relevant scope, fields or side effects. Dictionary entries include additional locations and low-risk labels. The [decision register](TERMINOLOGY_DECISION_REGISTER.md) records the selected wording and scope. All 40 decisions are approved. The original recommendations below retain the starting point, and each D25–D40 section and the amended D11, D15, D20 and D36 sections record the approved wording.

- [P0 · Resolve before rollout](#p0--resolve-before-rollout)
- [P1 · Resolve for the main copy rollout](#p1--resolve-for-the-main-copy-rollout)
- [P2 · Align during component and documentation cleanup](#p2--align-during-component-and-documentation-cleanup)

## P0 · Resolve before rollout

<a id="d01"></a>
### D01 · Administrator role and office identity

**Roles and access** · Dictionary terms `LG-ACC-001`, `LG-ACC-005`, `LG-ACC-007`, `LG-UI-008`.

#### Observed variations

- “Admin” in Account and demo. [`src/client/lib/portal-nav.ts:142`](../../src/client/lib/portal-nav.ts#L142) · [`src/client/lib/demo-accounts.ts:1`](../../src/client/lib/demo-accounts.ts#L1)
- “Admin workspace” in sidebar. [`src/client/components/chrome/admin-sidebar.tsx:73`](../../src/client/components/chrome/admin-sidebar.tsx#L73)
- staff audience in login routing. [`src/client/lib/safe-redirect.ts:22`](../../src/client/lib/safe-redirect.ts#L22)
- “Property manager” tenant contact. [`src/client/components/home/tenant-home-page.tsx:421`](../../src/client/components/home/tenant-home-page.tsx#L421)

#### Functional finding

Admin and Administrator refer to the privilege role. Staff is a route audience or directory term. The office is the shared contact and sender. Property manager is a contact persona with an unavailable placeholder on tenant Home.

#### Original recommendation

**Administrator role / the office contact / Team member directory**. Gives each audience an accurate word without translating a persona into a permission.

#### Alternatives and impact

Other options include Admin role / Management office contact / Team member directory or Portal administrator role / Property management office contact / Team directory. High. Role labels, Account, sign-in, support and People. Confirm who qualifies as a property manager before promising a named contact.

<a id="d02"></a>
### D02 · Property owner role and record

**Roles and access** · Dictionary terms `LG-ACC-002`, `LG-OPS-011`, `LG-OPS-012`, `LG-OPS-027`, `LG-OPS-028`, `LG-OPS-029`.

#### Observed variations

- “Property owner” in sign-up. [`src/client/components/auth/login-page.tsx:25`](../../src/client/components/auth/login-page.tsx#L25)
- “Property owner sign-in”. [`src/client/lib/safe-redirect.ts:40`](../../src/client/lib/safe-redirect.ts#L40)
- “Landlord” in Account and record chooser. [`src/client/lib/portal-nav.ts:144`](../../src/client/lib/portal-nav.ts#L144) · [`src/client/components/people/account-labels.ts:4`](../../src/client/components/people/account-labels.ts#L4)
- “Owner” on role review and “Owners” filter. [`src/client/components/people/account-labels.ts:7`](../../src/client/components/people/account-labels.ts#L7) · [`src/client/components/properties/owner-filter.tsx:49`](../../src/client/components/properties/owner-filter.tsx#L49)
- “Landlord portal” in Home. [`src/client/components/home/landlord-home-page.tsx:534`](../../src/client/components/home/landlord-home-page.tsx#L534)

#### Functional finding

Same owner role and ownership relationship. A Landlords directory record can exist before a linked login. The filter and breadcrumb express different uses of the same relationship.

#### Original recommendation

**Property owner / Property owner record**. Already used in public self-identification and names the relationship clearly.

#### Alternatives and impact

Other options include Landlord / Landlord record or Owner / Owner record. High. Update chrome, role review, property form and public handoff through the role-label map. Ownership and FK scope are compatibility contracts.

<a id="d03"></a>
### D03 · Maintenance role and Team directory

**Roles and access** · Dictionary terms `LG-ACC-004`, `LG-ACC-005`, `LG-ACC-009`, `LG-OPS-015`.

#### Observed variations

- “Maintenance” in Account. [`src/client/lib/portal-nav.ts:148`](../../src/client/lib/portal-nav.ts#L148)
- “Team member” in role chooser and directory mapping. [`src/client/components/people/account-labels.ts:8`](../../src/client/components/people/account-labels.ts#L8)
- “Maintenance technician” in login guidance. [`src/client/components/auth/login-page.tsx:237`](../../src/client/components/auth/login-page.tsx#L237)
- “Maintenance professionals and office staff” in Team dialog. [`src/client/components/people/team-member-dialog.tsx:146`](../../src/client/components/people/team-member-dialog.tsx#L146)
- “Technician” in request workflow. [`src/client/components/maintenance/admin-new-request-dialog.tsx:352`](../../src/client/components/maintenance/admin-new-request-dialog.tsx#L352)

#### Functional finding

The maintenance role is an access role. Team member is a Staff profile that can represent office staff, a contractor or a technician and can precede account linking. Unmatched pending sign-ups may carry the technical maintenance token with no assigned Staff link.

#### Original recommendation

**Maintenance technician role / Team member record**. Uses the job-facing term already present in sign-in. The Team label names a wider directory.

#### Alternatives and impact

Other options include Maintenance worker role / Team member record or Maintenance team member role / Team member record. High. Preserve role enum and recorded Staff IDs. Verify unlinked pending accounts, assignable contractors and office staff.

<a id="d04"></a>
### D04 · Requested role, assigned role and link

**Roles and access** · Dictionary terms `LG-ACC-015`, `LG-ACC-016`, `LG-ACC-017`, `LG-ACC-018`, `LG-ACC-019`.

#### Observed variations

- “Account type” on sign-up. [`src/client/components/auth/login-page.tsx:225`](../../src/client/components/auth/login-page.tsx#L225)
- “Their choice,” “Signed up as” in review. [`src/client/components/people/assign-account-dialog.tsx:275`](../../src/client/components/people/assign-account-dialog.tsx#L275)
- “Role,” “No role yet,” “Not linked yet” in user administration. [`src/client/components/users/users-page.tsx:328`](../../src/client/components/users/users-page.tsx#L328) · [`src/client/components/people/account-labels.ts:31`](../../src/client/components/people/account-labels.ts#L31)
- “Link…” in account actions. [`src/client/components/users/users-page.tsx:375`](../../src/client/components/users/users-page.tsx#L375)

#### Functional finding

Advisory intent metadata, granted role and directory association are three facts. An administrator may assign and link together. Sign-in eligibility then depends on account approval and the linked record for applicable roles.

#### Original recommendation

**Requested portal role / Assigned portal role / Link record**. Names what the user requested and what the office granted.

#### Alternatives and impact

Other options include Requested access / Portal role / Link profile or Sign-up role / Granted role / Associate record. High. Prevent ambiguous permission claims in onboarding and correction workflows.

<a id="d05"></a>
### D05 · Approval, verification and invitation

**Roles and access** · Dictionary terms `LG-ACC-020`, `LG-ACC-021`, `LG-ACC-022`, `LG-ACC-023`, `LG-ACC-024`, `LG-ACC-025`, `LG-ACC-029`.

#### Observed variations

- “Pending” and “Approved” in Users. [`src/client/components/users/users-page.tsx:38`](../../src/client/components/users/users-page.tsx#L38)
- “Pending approval,” “Active,” “Not invited” in People. [`src/client/components/people/portal-status.tsx:10`](../../src/client/components/people/portal-status.tsx#L10)
- “Confirm your email” and review messages. [`src/client/app.tsx:339`](../../src/client/app.tsx#L339)
- “Ask the office for an invite” in sign-up. [`src/client/components/auth/login-page.tsx:237`](../../src/client/components/auth/login-page.tsx#L237)

#### Functional finding

Identical account stage can surface as Approved or Active. Email confirmation, account review, directory match and invitation delivery are independent. The People chip called Not invited comes from the absence of a matching account by link or email.

#### Original recommendation

**Pending approval / Approved / Rejected / Suspended, plus No matching account and Confirm your email**. States the operation or condition the system actually reads.

#### Alternatives and impact

Other options include Awaiting review / Access approved / Rejected / Access suspended, plus No portal account and Verify email. High. Review the invitation instruction and permission outcomes. Preserve existing account state tokens.

<a id="d06"></a>
### D06 · Account approval follow-up

**Roles and access** · Dictionary terms `LG-ACC-029`, `LG-ACC-030`, `LG-ACC-038`.

#### Observed variations

- “We’ll email you once you’re approved” at sign-up. [`src/client/components/auth/login-page.tsx:130`](../../src/client/components/auth/login-page.tsx#L130)
- “within one business day” and check status in gate. [`src/client/app.tsx:343`](../../src/client/app.tsx#L343)
- approval card confirmation. [`src/client/components/people/approval-card.tsx:27`](../../src/client/components/people/approval-card.tsx#L27)
- staged event vocabulary. [`supabase/migrations/20261202170000_notification_tables.sql:12`](../../supabase/migrations/20261202170000_notification_tables.sql#L12)

#### Functional finding

The staged account flow requires email verification and office approval. Application notification events cover maintenance and messages. Hosted Auth templates and any manual approval email service remain unverified.

#### Original recommendation

**Sign in to check your approval status**. Describes the known way to check status before making a service promise.

#### Alternatives and impact

Other options include We’ll contact you after review, with a verified support process or We’ll email you once approved, with a verified delivery workflow. High. Public onboarding expectations and support effort. Confirmation/reset provider templates need separate verification.

<a id="d07"></a>
### D07 · Vendor association versus an assigned person

**Maintenance and dispatch** · Dictionary terms `LG-ACC-008`, `LG-OPS-023`, `LG-OPS-107`, `LG-OPS-108`, `LG-OPS-109`, `LG-OPS-111`, `LG-REQ-072`.

#### Observed variations

- “Vendor,” “Add vendor,” “Change vendor” on request. [`src/client/components/maintenance/request/request-actions-panel.tsx:242`](../../src/client/components/maintenance/request/request-actions-panel.tsx#L242)
- “Add vendor” in Settings. [`src/client/components/settings/settings-page.tsx:76`](../../src/client/components/settings/settings-page.tsx#L76)
- “Assign to,” “Choose a person” in dispatch. [`src/client/components/maintenance/request/dialogs/assign-dialog.tsx:40`](../../src/client/components/maintenance/request/dialogs/assign-dialog.tsx#L40)
- assignee fallback to vendor name. [`src/client/components/maintenance/maintenance-list.ts:145`](../../src/client/components/maintenance/maintenance-list.ts#L145)

#### Functional finding

Vendor association, vendor creation and a Staff assignment use different writes. A vendor-only list row can show a provider name while the queue still requires a Staff assignment.

#### Original recommendation

**Link vendor / Add vendor / Assigned team member**. Makes record creation, association and accountable assignment visible.

#### Alternatives and impact

Other options include Select vendor / Create vendor / Assignee or Vendor association / Add vendor / Assigned person. High. Test vendor-only historical rows, Staff assignments and conditional assignee controls before changing display logic.

<a id="d08"></a>
### D08 · Current status versus request queue

**Maintenance and dispatch** · Dictionary terms `LG-REQ-040`, `LG-REQ-041`, `LG-REQ-042`, `LG-REQ-043`, `LG-REQ-044`, `LG-REQ-045`, `LG-OPS-102`, `LG-OPS-103`, `LG-OPS-104`, `LG-OPS-105`, `LG-OPS-106`, `LG-OPS-076`.

#### Observed variations

- “New,” “Assigned,” “In progress,” “On hold,” “Completed”. [`src/client/lib/request-status.ts:21`](../../src/client/lib/request-status.ts#L21)
- “Needs action,” “Active” on admin list. [`src/client/components/maintenance/maintenance-page.tsx:470`](../../src/client/components/maintenance/maintenance-page.tsx#L470)
- “Open” tenant filter. [`src/client/components/maintenance/tenant-requests-page.tsx:1`](../../src/client/components/maintenance/tenant-requests-page.tsx#L1)
- “Open requests” owner filter and group subtitle. [`src/client/components/maintenance/landlord-queue.ts:143`](../../src/client/components/maintenance/landlord-queue.ts#L143) · [`src/client/components/maintenance/landlord-queue.ts:232`](../../src/client/components/maintenance/landlord-queue.ts#L232)
- “Open work orders” property KPI. [`src/client/components/properties/property-page.tsx:136`](../../src/client/components/properties/property-page.tsx#L136)

#### Functional finding

Open is stored state, inclusive filter and narrower subtitle. Staff assignment changes the status projection. Admin Active includes non-closed rows outside Needs action. Owner top-level Open includes holds, while grouped open excludes holds.

#### Original recommendation

**Shared status map / Open requests / Needs assignment / narrower named counts**. Discloses state, assignment and aggregation scope independently.

#### Alternatives and impact

Other options include Shared status map / Unresolved requests / Awaiting assignment or New, Assigned and other badges / All open / Unassigned requests. High. Preserve predicates and stored tokens. Verify history without assignment context and counts in every role.

<a id="d09"></a>
### D09 · Priority and urgent assistance

**Maintenance and dispatch** · Dictionary terms `LG-REQ-022`, `LG-REQ-023`, `LG-REQ-024`, `LG-REQ-025`, `LG-REQ-026`, `LG-UI-011`, `LG-NOT-028`.

#### Observed variations

- “Urgent help,” tenant picker urgent value. [`src/client/components/maintenance/tenant-submit-dialog.tsx:36`](../../src/client/components/maintenance/tenant-submit-dialog.tsx#L36)
- “Emergency” and “High” priority mapping. [`src/client/lib/request-status.ts:414`](../../src/client/lib/request-status.ts#L414)
- “Urgent repair?” support. [`src/client/components/patterns/support-contact-notice.tsx:69`](../../src/client/components/patterns/support-contact-notice.tsx#L69)
- “Emergency request” and “High-priority request” bell. [`src/client/lib/notifications.ts:290`](../../src/client/lib/notifications.ts#L290)

#### Functional finding

Tenant urgent selection persists High. Stored Urgent renders Emergency. Assistance copy is a contact/safety instruction. The owner preference covers both high-priority classes.

#### Original recommendation

**High / Emergency / Urgent repair support**. Keeps the severity ladder recognizable and calls out how to obtain assistance.

#### Alternatives and impact

Other options include High priority / Emergency / Urgent maintenance help. High. Confirm support copy, event scopes, picker mappings and priority badge semantics.

<a id="d10"></a>
### D10 · Shared and internal message audiences

**Communications** · Dictionary terms `LG-MSG-010`, `LG-MSG-011`, `LG-MSG-012`.

#### Observed variations

- “Visible to tenant,” “Internal,” “Staff only” in inbox composer. [`src/client/components/messages/message-composer.tsx:121`](../../src/client/components/messages/message-composer.tsx#L121)
- “Internal only,” “Internal note” on Timeline. [`src/client/components/maintenance/request/request-timeline.tsx:252`](../../src/client/components/maintenance/request/request-timeline.tsx#L252) · [`src/client/components/maintenance/request/request-timeline.tsx:301`](../../src/client/components/maintenance/request/request-timeline.tsx#L301)
- “Staff notes” field. [`src/client/lib/data.ts:1418`](../../src/client/lib/data.ts#L1418)
- internal scope. [`supabase/migrations/20261201120500_w0_internal_comment_audience_staff.sql:18`](../../supabase/migrations/20261201120500_w0_internal_comment_audience_staff.sql#L18) · [`supabase/migrations/20261201130100_w0_comment_audience_correction.sql:116`](../../supabase/migrations/20261201130100_w0_comment_audience_correction.sql#L116)

#### Functional finding

Shared comments can reach eligible owner, tenant, office and technician. Internal messages may reach the office and a specifically scoped technician. Office notes use their own field. Admin inbox defaults to Internal, and request Timeline starts with the internal switch off.

#### Original recommendation

**Shared with request participants / Internal message / Office notes**. Explicit audience copy reflects the separate storage and write paths.

#### Alternatives and impact

Other options include Request participants / Office and designated technician / Office notes or Shared message / Restricted message / Office record notes. High. Validate allowed readers, composer defaults and accessible labels before rollout.

<a id="d11"></a>
### D11 · Messaging on completed requests

**Communications** · Dictionary terms `LG-MSG-019`, `LG-REQ-044`.

#### Observed variations

- “This request is completed. Messages are closed” in Request Detail. [`src/client/components/maintenance/request/request-detail-view.tsx:406`](../../src/client/components/maintenance/request/request-detail-view.tsx#L406)
- active composer paths in Inbox. [`src/client/components/messages/tenant-messages-page.tsx:235`](../../src/client/components/messages/tenant-messages-page.tsx#L235) · [`src/client/components/messages/messages-page.tsx:164`](../../src/client/components/messages/messages-page.tsx#L164) · [`src/client/components/messages/admin-messages-page.tsx:418`](../../src/client/components/messages/admin-messages-page.tsx#L418)

#### Functional finding

The detail composer and inbox composer apply different eligibility checks. A broad closed-message claim exceeds the observed detail behavior.

#### Original recommendation

**Messaging unavailable in this timeline, with inbox policy reviewed**. A surface-scoped label describes the control the user sees while product resolves workflow intent.

**Approved** · **Messaging unavailable in this request**. Amended 2026-12-03: the approved text said “in this timeline”, and D23 retires Timeline as a visible term.

#### Alternatives and impact

Other options include Request conversation closed, with a separately approved global closure policy or Continue in Messages, with inbox eligibility validated per role. High. Product must resolve messaging policy and completion/reopen parity before making global claims.

<a id="d12"></a>
### D12 · Worker pay, owner price and billed display

**Properties and finance** · Dictionary terms `LG-OPS-115`, `LG-OPS-116`, `LG-OPS-117`, `LG-OPS-118`, `LG-REQ-092`, `LG-ACC-077`.

#### Observed variations

- “Cost,” “Add cost,” “Edit cost,” “Worker price,” “Landlord price”. [`src/client/components/maintenance/request/dialogs/cost-dialog.tsx:36`](../../src/client/components/maintenance/request/dialogs/cost-dialog.tsx#L36) · [`src/client/components/maintenance/request/request-actions-panel.tsx:183`](../../src/client/components/maintenance/request/request-actions-panel.tsx#L183) · [`src/client/components/maintenance/request/request-actions-panel.tsx:250`](../../src/client/components/maintenance/request/request-actions-panel.tsx#L250)
- “Billed”. [`src/client/components/maintenance/landlord-maintenance-page.tsx:334`](../../src/client/components/maintenance/landlord-maintenance-page.tsx#L334) · [`src/client/components/maintenance/request/request-money.ts:36`](../../src/client/components/maintenance/request/request-money.ts#L36)
- computed spend. [`src/client/lib/billed-spend.ts:26`](../../src/client/lib/billed-spend.ts#L26)
- proposed invoiced spend. [`docs/plans/maintenance-workflow-v2.md:1001`](../../docs/plans/maintenance-workflow-v2.md#L1001)

#### Functional finding

Office edits two scoped amounts. Worker-facing Cost is compensation. Owner Billed uses closed requests with recorded owner prices. That calculation tracks a different fact from invoice issuance, payment or disbursement.

#### Original recommendation

**Maintenance pricing / Worker pay / Property owner price / Maintenance amount (detail) / Completed maintenance total (aggregate)**. Names the two amounts and describes the current completed-request projection.

#### Alternatives and impact

Other options include Maintenance amounts / Technician pay / Landlord price / Completed maintenance amount or Pricing / Worker price / Owner price / Recorded maintenance amount. High. Scope by role, preserve amount isolation and confirm accounting basis before financial claims.

<a id="d13"></a>
### D13 · Ledger entry versus payment attempt

**Properties and finance** · Dictionary terms `LG-ACC-052`, `LG-ACC-055`, `LG-OPS-079`, `LG-OPS-086`, `LG-OPS-087`, `LG-REQ-111`, `LG-REQ-135`.

#### Observed variations

- “Payment,” “Paid,” “Payment ledger” in tenant view. [`src/client/components/payments/payment-ledger-view.tsx:167`](../../src/client/components/payments/payment-ledger-view.tsx#L167)
- “Awaiting verification,” “Verify,” “Confirm payment”. [`src/client/components/rent/zelle-verification.tsx:197`](../../src/client/components/rent/zelle-verification.tsx#L197) · [`src/client/components/rent/zelle-verification.tsx:322`](../../src/client/components/rent/zelle-verification.tsx#L322) · [`src/client/components/rent/zelle-verification.tsx:469`](../../src/client/components/rent/zelle-verification.tsx#L469)
- Zelle intent reader. [`src/client/lib/data.ts:3473`](../../src/client/lib/data.ts#L3473)
- receipt metadata. [`supabase/functions/generate-payment-receipt/index.ts:59`](../../supabase/functions/generate-payment-receipt/index.ts#L59)

#### Functional finding

Zelle reported is an unverified external transfer on an intent. Confirmation writes a Payment. A paid charge, recorded payment, reference and receipt carry separate meanings.

#### Original recommendation

**Payment attempt / Awaiting payment verification / Confirm payment received / Recorded payment**. Plain terms describe the transition from attempt to ledger entry.

#### Alternatives and impact

Other options include Payment in progress / Transfer reported / Verify Zelle payment / Payment posted. High. Reconcile amount and scope, use capture fixtures, verify idempotency and receipt availability.

<a id="d14"></a>
### D14 · Rent preview versus a live ledger

**Properties and finance** · Dictionary terms `LG-REQ-103`, `LG-REQ-104`, `LG-REQ-105`, `LG-REQ-106`, `LG-REQ-115`, `LG-REQ-122`, `LG-REQ-139`.

#### Observed variations

- “Pay rent,” “Authorize & pay · unavailable,” “Test data · no money moves”. [`src/client/components/payments/pay-rent-view.tsx:1`](../../src/client/components/payments/pay-rent-view.tsx#L1) · [`src/client/components/payments/payments-chrome.tsx:1`](../../src/client/components/payments/payments-chrome.tsx#L1)
- “Payment ledger”. [`src/client/components/payments/payment-ledger-view.tsx:167`](../../src/client/components/payments/payment-ledger-view.tsx#L167)
- “Pending payments”. [`src/client/components/payments/balance-summary-card.tsx:1`](../../src/client/components/payments/balance-summary-card.tsx#L1)

#### Functional finding

The initiation UI is a disconnected preview and the ledger reads scoped charges and payments. Pending total availability and reported Zelle have different sources.

#### Original recommendation

**Preview rent payment / Payment ledger**. Sets an accurate expectation about what will happen on click.

#### Alternatives and impact

Other options include Rent payment preview / Transaction history or View payment options / Payment ledger, with preview state beside the action. High. A live-pay label requires separate end-to-end settlement and launch approval.

<a id="d15"></a>
### D15 · Document audience and property scope

**Properties and finance** · Dictionary terms `LG-OPS-133`, `LG-OPS-134`, `LG-OPS-135`, `LG-OPS-136`, `LG-OPS-137`, `LG-ACC-049`.

#### Observed variations

- “Who can see it,” “Staff only,” “Landlord (+ staff),” “Tenant (+ landlord + staff)”. [`src/client/components/documents/admin-upload-document-dialog.tsx:173`](../../src/client/components/documents/admin-upload-document-dialog.tsx#L173)
- “Visibility”. [`src/client/components/properties/property-documents-panel.tsx:148`](../../src/client/components/properties/property-documents-panel.tsx#L148)
- “Shared with,” “You and Landlord Gopher”. [`src/client/components/documents/landlord-share-document-dialog.tsx:218`](../../src/client/components/documents/landlord-share-document-dialog.tsx#L218)
- “Whole building” and “Whole property”. [`src/client/components/documents/landlord-share-document-dialog.tsx:193`](../../src/client/components/documents/landlord-share-document-dialog.tsx#L193) · [`src/client/components/documents/admin-upload-document-dialog.tsx:142`](../../src/client/components/documents/admin-upload-document-dialog.tsx#L142)

#### Functional finding

Null unit scopes to the whole property. Audience is a separate choice. Admin, scoped owner and eligible tenants have access under policy, with a personal uploader exception. Maintenance role has no document access from that scope.

#### Original recommendation

**Who can see this document? / Whole property / Office only**. Shows who can see the file and which unit scope applies.

**Approved** · **Shared With / Entire Property / Administrators Only**. Amended 2026-12-03: the approved text said “Office Administrators”, and D01, D10 and D24 replaced office wording with Landlord Gopher Team wording.

#### Alternatives and impact

Other options include Document audience / Property-wide / Administrators only or Shared with / Entire property / Office administrators. High. Confirm effective policy, owner perspective, units, uploads and audit copy.

<a id="d16"></a>
### D16 · Listing and tour inquiry promises

**Public website** · Dictionary terms `LG-WEB-012`, `LG-WEB-026`, `LG-WEB-030`.

#### Observed variations

- “Request a tour,” “Ask a question,” “Interested in this home?”. [`website:src/components/listings/ListingInquiryCard.tsx:28`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/ListingInquiryCard.tsx#L28) · [`website:src/components/listings/ListingInquiryCard.tsx:50`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/ListingInquiryCard.tsx#L50) · [`website:src/components/listings/ListingInquiryCard.tsx:54`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/ListingInquiryCard.tsx#L54)
- “Ask about this home” submit. [`website:src/components/InquiryForm.tsx:228`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L228)
- “Send your request” in same card. [`website:src/components/listings/ListingInquiryCard.tsx:40`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/ListingInquiryCard.tsx#L40)

#### Functional finding

Both entry buttons open the same property inquiry form. Stored kind is property with listing context. Tour intent and an appointment are absent from the captured fields.

#### Original recommendation

**Ask about this home / Send inquiry**. Describes the shared inquiry and preserves the actual next step.

#### Alternatives and impact

Other options include Inquire about this listing / Submit inquiry or Ask about availability / Send a question. High. Review lead routing, analytics and tour expectations before adding a distinct tour action.

## P1 · Resolve for the main copy rollout

<a id="d17"></a>
### D17 · Request entity and technician job

**Maintenance and dispatch** · Dictionary terms `LG-REQ-001`, `LG-REQ-038`, `LG-REQ-058`, `LG-UI-002`, `LG-OPS-019`.

#### Observed variations

- “Maintenance requests” on property and admin views. [`src/client/components/properties/property-page.tsx:202`](../../src/client/components/properties/property-page.tsx#L202)
- “Work orders” KPI and HTML metadata. [`src/client/components/properties/property-page.tsx:136`](../../src/client/components/properties/property-page.tsx#L136) · [`index.html:7`](../../index.html#L7)
- “My jobs” in worker nav. [`src/client/lib/portal-nav.ts:68`](../../src/client/lib/portal-nav.ts#L68)
- WorkOrder in TypeScript. [`src/client/types.ts:223`](../../src/client/types.ts#L223)

#### Functional finding

Current application views map to the same MaintenanceRequests row. A job label describes an actionable worker view. A targeted job offer is a distinct gated v2 entity.

#### Original recommendation

**Maintenance request / My jobs for the technician’s view**. Gives users a stable shared record while retaining a task-oriented technician destination.

#### Alternatives and impact

Other options include Maintenance request / My assignments or Request / Assigned jobs. Medium. Apply to headings, list names, mobile nav, request numbers and documentation. Trace technical identifiers separately.

<a id="d18"></a>
### D18 · Maintenance intake action

**Maintenance and dispatch** · Dictionary terms `LG-REQ-002`, `LG-REQ-003`, `LG-REQ-004`, `LG-REQ-005`, `LG-REQ-031`, `LG-REQ-032`, `LG-REQ-033`.

#### Observed variations

- Tenant “Request maintenance”. [`src/client/components/home/tenant-home-page.tsx:335`](../../src/client/components/home/tenant-home-page.tsx#L335) · [`src/client/components/maintenance/tenant-submit-dialog.tsx:341`](../../src/client/components/maintenance/tenant-submit-dialog.tsx#L341)
- “Report a problem” desktop/mobile/empty. [`src/client/components/maintenance/tenant-requests-page.tsx:254`](../../src/client/components/maintenance/tenant-requests-page.tsx#L254) · [`src/client/components/maintenance/tenant-requests-page.tsx:288`](../../src/client/components/maintenance/tenant-requests-page.tsx#L288) · [`src/client/components/maintenance/tenant-requests-page.tsx:325`](../../src/client/components/maintenance/tenant-requests-page.tsx#L325)
- owner “Report issue” and “Report an issue”. [`src/client/components/home/landlord-home-page.tsx:839`](../../src/client/components/home/landlord-home-page.tsx#L839) · [`src/client/components/home/landlord-home-page.tsx:860`](../../src/client/components/home/landlord-home-page.tsx#L860)
- final “Submit,” “Send request,” “Create request”. [`src/client/components/maintenance/tenant-submit-dialog.tsx:535`](../../src/client/components/maintenance/tenant-submit-dialog.tsx#L535) · [`src/client/components/maintenance/landlord-report-issue-page.tsx:636`](../../src/client/components/maintenance/landlord-report-issue-page.tsx#L636) · [`src/client/components/maintenance/admin-new-request-dialog.tsx:760`](../../src/client/components/maintenance/admin-new-request-dialog.tsx#L760)

#### Functional finding

Same tenant dialog from Home and Requests. Owner form uses property and location context and submits the same entity. Administrative intake creates a request on behalf of a reporter through a separate action.

#### Original recommendation

**Request maintenance / Submit request / New request and Create request for office intake**. Pairs clear entry and commit wording with the actual role scope.

#### Alternatives and impact

Other options include Report a maintenance issue / Submit maintenance request / New request and Create request or Report an issue / Send request / Add request and Create request. High frequency. Check initialized context, helper labels, disabled copy, success and retry.

<a id="d19"></a>
### D19 · Assignment, visit, and follow-up

**Maintenance and dispatch** · Dictionary terms `LG-REQ-049`, `LG-REQ-051`, `LG-OPS-109`, `LG-OPS-120`, `LG-OPS-121`, `LG-OPS-122`, `LG-OPS-123`.

#### Observed variations

- “Assign and schedule” and “Assign to”. [`src/client/components/maintenance/request/dialogs/assign-dialog.tsx:40`](../../src/client/components/maintenance/request/dialogs/assign-dialog.tsx#L40)
- “Scheduled”. [`src/client/components/maintenance/request/request-details-card.tsx:54`](../../src/client/components/maintenance/request/request-details-card.tsx#L54)
- “Visit,” “Follow-up”. [`src/client/lib/calendar-events.ts:30`](../../src/client/lib/calendar-events.ts#L30)
- “Arrival window”. [`src/client/components/maintenance/visit-window-fields.tsx:61`](../../src/client/components/maintenance/visit-window-fields.tsx#L61)
- “Missed visits”. [`src/client/components/dashboard/mobile-admin-dashboard.tsx:65`](../../src/client/components/dashboard/mobile-admin-dashboard.tsx#L65)
- “booked” notifications. [`src/client/lib/notifications.ts:238`](../../src/client/lib/notifications.ts#L238)

#### Functional finding

Assignment identifies who does the work. Scheduling records attendance and time. A held request's follow-up is a checkpoint. Missed is derived from elapsed visit timing and work state.

#### Original recommendation

**Assign technician / Schedule visit / Arrival window / Follow-up date**. Uses different action/state names for distinct work and timing facts.

#### Alternatives and impact

Other options include Assign team member / Book visit / Visit window / Follow-up due. Medium. Validate calendar, accessible labels, timezone/date-only events and missed windows.

<a id="d20"></a>
### D20 · Completion and tenant confirmation

**Maintenance and dispatch** · Dictionary terms `LG-REQ-044`, `LG-REQ-067`, `LG-REQ-078`, `LG-REQ-080`, `LG-REQ-085`, `LG-REQ-086`, `LG-REQ-087`, `LG-REQ-088`.

#### Observed variations

- “Mark completed,” “What fixed it?,” “Photo of the finished work”. [`src/client/components/maintenance/request/complete-job-dialog.tsx:95`](../../src/client/components/maintenance/request/complete-job-dialog.tsx#L95) · [`src/client/components/maintenance/request/complete-job-dialog.tsx:107`](../../src/client/components/maintenance/request/complete-job-dialog.tsx#L107) · [`src/client/components/maintenance/request/complete-job-dialog.tsx:160`](../../src/client/components/maintenance/request/complete-job-dialog.tsx#L160)
- “Completed” badge. [`src/client/lib/request-status.ts:21`](../../src/client/lib/request-status.ts#L21)
- “Tenant check,” “Yes, it’s fixed,” “Still a problem”. [`src/client/components/maintenance/request/tenant-fix-check.tsx:1`](../../src/client/components/maintenance/request/tenant-fix-check.tsx#L1)
- “Reopen”. [`src/client/components/maintenance/request/request-timeline.tsx:1`](../../src/client/components/maintenance/request/request-timeline.tsx#L1)

#### Functional finding

Recorded completion, evidence and tenant feedback are separate. Eligible tenant response can reopen the same request. Shared owner-filed tenant access has different eligibility.

#### Original recommendation

**Mark completed / Resolution summary / Completion photo / Tenant confirmation**. Tells the office and tenant which milestone was recorded.

**Approved** · **Mark Completed** for the completion action, **Completed** for the status badge, **Work Summary**, **Completion Photo** and **Tenant Feedback**, keeping “Yes, it’s fixed” and “Still a problem”. Amended 2026-12-03: the approved text used Completed for the action, and action labels use verbs as in D18 and D36.

#### Alternatives and impact

Other options include Complete work / Work summary / After photo / Tenant feedback. High around reopening and evidence; verify actor and completed timestamps.

<a id="d21"></a>
### D21 · Entry permission and reported location

**Maintenance and dispatch** · Dictionary terms `LG-REQ-028`, `LG-REQ-029`, `LG-REQ-030`, `LG-REQ-037`, `LG-OPS-128`, `LG-OPS-129`.

#### Observed variations

- “Permission to enter,” “Yes, if no one home,” “No — please schedule first”. [`src/client/components/maintenance/tenant-submit-dialog.tsx:1`](../../src/client/components/maintenance/tenant-submit-dialog.tsx#L1)
- “Tenant should be contacted to arrange entry”. [`src/client/components/maintenance/landlord-report-issue-page.tsx:1`](../../src/client/components/maintenance/landlord-report-issue-page.tsx#L1)
- “Common area,” “Where is the issue?”. [`src/client/components/maintenance/landlord-report-issue-page.tsx:302`](../../src/client/components/maintenance/landlord-report-issue-page.tsx#L302) · [`src/client/components/maintenance/admin-new-request-dialog.tsx:1`](../../src/client/components/maintenance/admin-new-request-dialog.tsx#L1)

#### Functional finding

Permission is the recorded access decision. Contact/arrange entry expresses a condition before entry. Common area is the property-level location and may have no unit. Some forms offer different consent paths.

#### Original recommendation

**Entry permission / Arrange entry first / Common area**. Names the user's actual consent and keeps it distinct from an assigned visit.

#### Alternatives and impact

Other options include Permission to enter / Schedule entry with tenant / Shared area. High. Verify occupied, common-area and no-unit variants and behavior on edit.

<a id="d22"></a>
### D22 · Gated offers and pricing workflow

**Maintenance and dispatch** · Dictionary terms `LG-REQ-061`, `LG-REQ-068`, `LG-REQ-069`, `LG-ACC-061`, `LG-ACC-062`, `LG-ACC-069`, `LG-ACC-071`.

#### Observed variations

- “Job offers,” “Accept job,” “Release job”. [`src/client/components/maintenance/my-jobs-page.tsx:143`](../../src/client/components/maintenance/my-jobs-page.tsx#L143) · [`src/client/components/maintenance/request-detail-page.tsx:184`](../../src/client/components/maintenance/request-detail-page.tsx#L184)
- v2 “work stage,” targeted offer, approval and price revision. [`docs/plans/maintenance-workflow-v2.md:349`](../../docs/plans/maintenance-workflow-v2.md#L349) · [`supabase/migrations/20261202130000_w1_request_workflow_columns.sql:108`](../../supabase/migrations/20261202130000_w1_request_workflow_columns.sql#L108) · [`supabase/migrations/20261202130200_w1_pricing_tables.sql:739`](../../supabase/migrations/20261202130200_w1_pricing_tables.sql#L739)

#### Functional finding

Legacy self-claim is frontend-flagged. New v2 rows have an independent server gate defaulting off. Targeted offers, owner approval, visits and price versions have separate records.

#### Original recommendation

**Job offer for legacy / Targeted job offer / Property owner approval for v2**. Makes current and future workflows understandable when they coexist.

#### Alternatives and impact

Other options include Available job / Technician offer / Owner authorization. High. Approve stage vocabulary separately from copy rollout and audit each flag setting.

<a id="d23"></a>
### D23 · Messages, inbox and conversation

**Communications** · Dictionary terms `LG-MSG-001`, `LG-MSG-002`, `LG-MSG-003`, `LG-MSG-004`, `LG-MSG-008`, `LG-MSG-020`.

#### Observed variations

- “Messages” in all role nav. [`src/client/lib/portal-nav.ts:51`](../../src/client/lib/portal-nav.ts#L51) · [`src/client/lib/portal-nav.ts:95`](../../src/client/lib/portal-nav.ts#L95)
- “Inbox,” “Conversation” in tenant screen. [`src/client/components/messages/tenant-messages-page.tsx:77`](../../src/client/components/messages/tenant-messages-page.tsx#L77) · [`src/client/components/messages/tenant-messages-page.tsx:210`](../../src/client/components/messages/tenant-messages-page.tsx#L210)
- “Chat / messaging,” “Office DM,” “request thread” in docs. [`docs/plans/chat-hardening-plan.md:1`](../../docs/plans/chat-hardening-plan.md#L1) · [`docs/plans/chat-hardening-plan.md:19`](../../docs/plans/chat-hardening-plan.md#L19)
- “Timeline” on request detail. [`src/client/components/maintenance/request/request-timeline.tsx:10`](../../src/client/components/maintenance/request/request-timeline.tsx#L10)

#### Functional finding

Destination and inbox list serve both conversation kinds. Office DM and request conversation have distinct row stores and audiences. Timeline also includes request history.

#### Original recommendation

**Messages / Inbox / Office conversation / Request conversation / Request timeline**. Uses familiar terms with a clear level and audience for each.

#### Alternatives and impact

Other options include Conversations / Conversation list / Office messages / Request messages / Request activity or Messages / Conversations / Direct office thread / Request thread / Request history. Medium. Share names across Messages, request detail, sender labels and help, and retain old link IDs.

<a id="d24"></a>
### D24 · Office contact action and sender

**Communications** · Dictionary terms `LG-MSG-004`, `LG-MSG-005`, `LG-MSG-006`, `LG-MSG-009`.

#### Observed variations

- “Message office” and “Message Landlord Gopher” on owner Home. [`src/client/components/home/landlord-home-page.tsx:839`](../../src/client/components/home/landlord-home-page.tsx#L839) · [`src/client/components/home/landlord-home-page.tsx:860`](../../src/client/components/home/landlord-home-page.tsx#L860)
- “Message the office about this request”. [`src/client/components/maintenance/request/request-detail-view.tsx:345`](../../src/client/components/maintenance/request/request-detail-view.tsx#L345)
- “You · Landlord Gopher office”. [`src/client/components/messages/tenant-messages-page.tsx:227`](../../src/client/components/messages/tenant-messages-page.tsx#L227)
- “Regarding #MR-…”. [`src/client/components/messages/regarding-request.tsx:38`](../../src/client/components/messages/regarding-request.tsx#L38)

#### Functional finding

Same own-office thread from all CTA variants. A request association tags the office message while its audience stays with that conversation.

#### Original recommendation

**Message the office / Landlord Gopher office**. Clear recipient and action with concise responsive copy.

#### Alternatives and impact

Other options include Message Landlord Gopher / Landlord Gopher or Contact the office / Management office. Medium. Check deep-link draft, attached context and sender attribution.

<a id="d25"></a>
### D25 · Unread unit, bell and mark-all

**Communications** · Dictionary terms `LG-MSG-013`, `LG-NOT-001`, `LG-NOT-002`, `LG-NOT-003`, `LG-NOT-004`.

#### Observed variations

- “Unread messages” on dashboard. [`src/client/lib/admin-dashboard.ts:783`](../../src/client/lib/admin-dashboard.ts#L783) · [`src/client/components/home/landlord-home-page.tsx:781`](../../src/client/components/home/landlord-home-page.tsx#L781)
- “Unread conversations” owner disclosure. [`src/client/components/home/landlord-home-page.tsx:809`](../../src/client/components/home/landlord-home-page.tsx#L809)
- “Mark all as read” and “Mark all read”. [`src/client/components/messages/notifications-panel.tsx:203`](../../src/client/components/messages/notifications-panel.tsx#L203) · [`src/client/components/messages/notifications-panel.tsx:342`](../../src/client/components/messages/notifications-panel.tsx#L342)
- “Notifications,” “alerts”. [`src/client/components/messages/notifications-panel.tsx:182`](../../src/client/components/messages/notifications-panel.tsx#L182) · [`src/client/components/messages/notifications-panel.tsx:310`](../../src/client/components/messages/notifications-panel.tsx#L310)

#### Functional finding

Navigation and dashboard counts count unread inbox conversations. The bell’s mark-all action marks every unread conversation in its loaded inbox, including rows beyond the bell’s message cap. It advances the event read point through the newest displayed event. Newer messages and events remain unread. [Read behavior](../../src/client/lib/notifications.ts#L707)

#### Recommendation

**Unread Conversations / Notifications / Mark All as Read**

**Approved (2026-12-03)** · **Unread Conversations / Notifications / Mark All as Read**.

#### Alternative and verification

**Conversations with New Messages / Notifications / Mark All Read**

Use the same count label wherever the underlying unit is a conversation and pair the action with its actual scope. Verify the capped bell list, concurrent arrivals and failed writes.

<a id="d26"></a>
### D26 · External notification channels and settings

**Communications** · Dictionary terms `LG-NOT-005`, `LG-NOT-006`, `LG-NOT-007`, `LG-NOT-008`, `LG-NOT-012`, `LG-NOT-013`, `LG-NOT-014`, `LG-NOT-015`, `LG-NOT-016`, `LG-NOT-017`, `LG-NOT-018`, `LG-NOT-019`.

#### Observed variations

- “Phone,” “phone alerts” in preferences/setup. [`src/client/components/account/notification-preferences-card.tsx:134`](../../src/client/components/account/notification-preferences-card.tsx#L134) · [`src/client/components/account/phone-notifications-setup.tsx:169`](../../src/client/components/account/phone-notifications-setup.tsx#L169)
- “Enable browser notifications”. [`src/client/lib/push-platform.ts:115`](../../src/client/lib/push-platform.ts#L115)
- “Disable this device,” “Remove”. [`src/client/components/account/phone-notifications-setup.tsx:198`](../../src/client/components/account/phone-notifications-setup.tsx#L198) · [`src/client/components/account/phone-notifications-setup.tsx:235`](../../src/client/components/account/phone-notifications-setup.tsx#L235)
- “You have a maintenance update” lock screen. [`public/sw.js:6`](../../public/sw.js#L6)

#### Functional finding

Account channel preference, browser permission and device subscription are separate facts. Supported desktop and mobile browsers use Web Push. The generic lock-screen text also covers office and request messages.

#### Recommendation

**Device Notifications / Enable Device Notifications / “You have a new notification.”**

**Approved (2026-12-03)** · **Device Notifications / Enable Device Notifications / “You have a new notification.”**

#### Alternative and verification

**Push Notifications / Turn On Notifications / “Open Landlord Gopher for an update.”**

Give the current-device action its own label. Check supported, blocked and unsupported states and test push on actual devices.

<a id="d27"></a>
### D27 · Event vocabulary and new request preference

**Communications** · Dictionary terms `LG-NOT-009`, `LG-NOT-010`, `LG-NOT-011`, `LG-NOT-020`, `LG-NOT-021`, `LG-NOT-022`, `LG-NOT-023`, `LG-NOT-024`, `LG-NOT-025`, `LG-NOT-026`, `LG-NOT-027`, `LG-NOT-028`, `LG-NOT-029`.

#### Observed variations

- “New requests” category for admin and owner. [`src/client/lib/notification-contract.ts:81`](../../src/client/lib/notification-contract.ts#L81) · [`src/client/lib/notification-contract.ts:105`](../../src/client/lib/notification-contract.ts#L105)
- “Visit scheduled” and “A visit was booked”. [`supabase/functions/_shared/notifications/templates.ts:15`](../../supabase/functions/_shared/notifications/templates.ts#L15) · [`src/client/lib/notifications.ts:318`](../../src/client/lib/notifications.ts#L318)
- “Work completed” and “A request was completed”. [`supabase/functions/_shared/notifications/templates.ts:27`](../../supabase/functions/_shared/notifications/templates.ts#L27) · [`src/client/lib/notifications.ts:321`](../../src/client/lib/notifications.ts#L321)
- “Job released” / “A worker released a job”. [`supabase/functions/_shared/notifications/templates.ts:35`](../../supabase/functions/_shared/notifications/templates.ts#L35) · [`src/client/lib/notifications.ts:322`](../../src/client/lib/notifications.ts#L322)

#### Functional finding

Administrator intake uses `request.created`. For landlords, the category maps to `request.urgent` for new High or Emergency requests on owned properties. Visit, completion and release are separate events. Assignment release is displayed to administrators.

#### Recommendation

**New Maintenance Requests / High-Priority and Emergency Requests / Visit Scheduled / Work Completed / Assignment Released**

**Approved (2026-12-03)** · **New Maintenance Requests / High-Priority and Emergency Requests / Visit Scheduled / Work Completed / Assignment Released**, with the same event labels in the app and email.

#### Alternative and verification

**New Requests / New High-Priority and Emergency Requests / Visit Booked / Request Completed / Technician Released Assignment**

Check the in-app and email label for each event and preserve recipient routing and preference keys.

<a id="d28"></a>
### D28 · Rent destination titles

**Properties and finance** · Dictionary terms `LG-OPS-062`, `LG-OPS-063`, `LG-OPS-064`, `LG-REQ-106`.

#### Observed variations

- “Rent” in admin and landlord nav. [`src/client/lib/portal-nav.ts:58`](../../src/client/lib/portal-nav.ts#L58) · [`src/client/lib/portal-nav.ts:86`](../../src/client/lib/portal-nav.ts#L86)
- “Rent ledger”. [`src/client/components/rent/rent-page.tsx:152`](../../src/client/components/rent/rent-page.tsx#L152)
- “View rent roll”. [`src/client/components/home/landlord-home-page.tsx:1103`](../../src/client/components/home/landlord-home-page.tsx#L1103)
- “Payment history”. [`src/client/components/rent/landlord-payment-history-page.tsx:276`](../../src/client/components/rent/landlord-payment-history-page.tsx#L276)
- “Payment ledger”. [`src/client/components/payments/payment-ledger-view.tsx:167`](../../src/client/components/payments/payment-ledger-view.tsx#L167)

#### Functional finding

The administrator and landlord share the `/rent` route but see different views. The office workspace posts charges and records or verifies payments. The landlord `/rent` page is a monthly rollup, and landlord payment history groups a tenant’s charges by period. Tenant **Payment Ledger** lists charge and payment transactions for the authorized unit.

#### Recommendation

**Rent Ledger / Rent Roll / Payment History**

**Approved (2026-12-03)** · **Rent Management / Rent Summary / Tenant Payment History**. Tenant view keeps **Payment Ledger** (D14). The approval comment said “option A” but listed this wording, which is the alternative below; the option order in the comment was mislabeled, and the repository owner confirmed the listed wording on 2026-12-03.

#### Alternative and verification

**Rent Management / Rent Summary / Tenant Payment History**

Verify the three labels on their normal entry points, including the landlord’s mobile shortcut and the selected-tenant context.

<a id="d29"></a>
### D29 · Rent measures and charge status

**Properties and finance** · Dictionary terms `LG-OPS-065`, `LG-OPS-069`, `LG-OPS-070`, `LG-OPS-071`, `LG-OPS-072`, `LG-OPS-073`, `LG-OPS-074`, `LG-OPS-075`, `LG-OPS-076`, `LG-OPS-077`, `LG-OPS-078`, `LG-REQ-107`, `LG-REQ-110`.

#### Observed variations

- “Charged,” “Collected,” “Outstanding,” “Overdue” office summary. [`src/client/components/rent/rent-page.tsx:187`](../../src/client/components/rent/rent-page.tsx#L187) · [`src/client/components/rent/rent-page.tsx:340`](../../src/client/components/rent/rent-page.tsx#L340)
- “Expected,” “Outstanding,” “Partial” on owner roll. [`src/client/lib/landlord-rent.ts:260`](../../src/client/lib/landlord-rent.ts#L260) · [`src/client/lib/landlord-rent.ts:563`](../../src/client/lib/landlord-rent.ts#L563) · [`src/client/lib/landlord-rent.ts:622`](../../src/client/lib/landlord-rent.ts#L622)
- “Late,” “Paid up” on home surfaces. [`src/client/components/home/landlord-home-page.tsx:1431`](../../src/client/components/home/landlord-home-page.tsx#L1431) · [`src/client/components/home/tenant-home-page.tsx:38`](../../src/client/components/home/tenant-home-page.tsx#L38)
- running balance. [`src/client/components/payments/payment-ledger-view.tsx:167`](../../src/client/components/payments/payment-ledger-view.tsx#L167)

#### Functional finding

The administrator charged and collected KPIs sum all included rows. Its outstanding KPI is the positive part of aggregate charges minus applied payments. The landlord metrics exclude waived charges and sum each charge’s nonnegative remaining amount. An individual charge balance is a separate calculation. The tenant running balance is the account balance after each ledger entry. Overdue can come from the stored charge status or a past-due balance.

#### Recommendation

**Rent Charged / Expected Rent / Rent Collected / Ledger Balance / Outstanding Rent / Overdue Rent / Charge Balance / Running Balance / Unpaid, Partially Paid, Paid, Overdue, Waived**

**Approved (2026-12-03)** · **Rent Charged / Expected Rent / Rent Collected / Ledger Balance / Outstanding Rent / Overdue Rent / Charge Balance / Running Balance / Unpaid, Partially Paid, Paid, Overdue, Waived**.

#### Alternative and verification

**Total Charges / Collectible Rent / Applied Payments / Period Balance / Remaining Rent / Past-Due Rent / Charge Balance / Balance After Entry / Open, Partial, Paid, Past Due, Waived**

Keep the landlord and administrator totals distinguishable. Verify waived and overpaid charges, partial and overdue precedence, future-due charges and the tenant mobile and desktop ledger.

<a id="d30"></a>
### D30 · Account, rental application and website inquiry

**Roles and access** · Dictionary terms `LG-ACC-012`, `LG-ACC-013`, `LG-ACC-014`, `LG-ACC-048`, `LG-ACC-051`, `LG-OPS-092`, `LG-OPS-093`, `LG-WEB-025`, `LG-WEB-026`.

#### Observed variations

- “Users,” “Portal logins”. [`src/client/components/users/users-page.tsx:192`](../../src/client/components/users/users-page.tsx#L192)
- “Approvals”. [`src/client/components/people/people-tab-bar.tsx:7`](../../src/client/components/people/people-tab-bar.tsx#L7)
- “Applicant pipeline,” “Rental applications”. [`src/client/components/applications/applications-page.tsx:104`](../../src/client/components/applications/applications-page.tsx#L104)
- “Inquiry”. [`website:src/lib/inquiry.ts:4`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/lib/inquiry.ts#L4)

#### Functional finding

A portal account is an identity. Rental applications are for prospective tenant screening. Website inquiries are contact records. The records and decisions belong to different tasks.

#### Recommendation

**Portal accounts / Account approvals / Rental applications / Inquiries**. Each label describes a business object or review path.

**Approved (2026-12-03)** · **Portal Accounts / Account Approvals / Rental Applications / Inquiries**.

#### Alternatives and impact

Other options include Users / Portal approvals / Rental applicants / Website inquiries. Medium. Keep navigation, reporting, tenancy and permission actions accurate.

<a id="d31"></a>
### D31 · Staff availability and personal profile

**Roles and access** · Dictionary terms `LG-ACC-010`, `LG-ACC-011`, `LG-ACC-023`, `LG-ACC-041`, `LG-ACC-042`, `LG-OPS-059`.

#### Observed variations

- “Active” team toggle. [`src/client/components/people/team-member-dialog.tsx:217`](../../src/client/components/people/team-member-dialog.tsx#L217)
- “Active” account chip. [`src/client/components/people/portal-status.tsx:18`](../../src/client/components/people/portal-status.tsx#L18)
- “Active” lease. [`src/client/components/leases/leases-page.tsx:1`](../../src/client/components/leases/leases-page.tsx#L1)
- “Phone” in Account and Team. [`src/client/components/account/account-page.tsx:181`](../../src/client/components/account/account-page.tsx#L181) · [`src/client/components/people/team-member-dialog.tsx:173`](../../src/client/components/people/team-member-dialog.tsx#L173)

#### Functional finding

`Staff.active` describes work availability and filters technician recipients when capture looks them up by Staff ID. New-request intake uses the approved-admin lookup, and high-priority and emergency alerts use the scoped property owner lookup. `Staff.gets_request_alerts` is the separate flag displayed in the team directory. The assignment picker uses linked-account rules, retains the current assignee and can include unlinked staff. Account approval is an access state. Active lease describes the lease lifecycle. Auth-profile phone and directory phone are separate values. [Staff recipient lookup](../../supabase/migrations/20261202170200_notification_capture.sql#L115) · [New-request routing](../../supabase/migrations/20261202170200_notification_capture.sql#L241) · [Assignment picker](../../src/client/components/maintenance/request/request-helpers.ts#L53)

#### Recommendation

**Taking new work / Approved / Active lease / Account phone and Contact phone**. Qualifies the overloaded labels by domain.

**Approved (2026-12-03)** · **Taking New Work / Approved / Active Lease / Account Phone and Contact Phone**.

#### Alternatives and impact

Other options include Team member availability / Approved access / Current lease / Profile phone and Directory phone. Medium. Do not imply assignment filtering or synchronization without verifying readers and writers.

<a id="d32"></a>
### D32 · Publishing status, occupancy and readiness

**Public website** · Dictionary terms `LG-ACC-050`, `LG-OPS-098`, `LG-OPS-099`, `LG-OPS-100`, `LG-OPS-101`, `LG-OPS-039`, `LG-OPS-041`, `LG-WEB-011`, `LG-WEB-013`.

#### Observed variations

- “Homes live online” on admin dashboard. [`src/client/lib/admin-dashboard.ts:790`](../../src/client/lib/admin-dashboard.ts#L790)
- “Live on your website,” “Vacant, not on your website,” “coming soon”. [`src/client/components/listings/listings-page.tsx:115`](../../src/client/components/listings/listings-page.tsx#L115) · [`src/client/components/listings/listings-page.tsx:141`](../../src/client/components/listings/listings-page.tsx#L141) · [`src/client/components/listings/listings-page.tsx:161`](../../src/client/components/listings/listings-page.tsx#L161)
- “Ready for move-in”. [`src/client/components/listings/listings-page.tsx:52`](../../src/client/components/listings/listings-page.tsx#L52)
- “Current Listings” and “Sample listing”. [`website:src/content/site.ts:50`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/content/site.ts#L50) · [`website:src/components/listings/SampleBadge.tsx:6`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/SampleBadge.tsx#L6)

#### Functional finding

Portal overview uses marketing flags and role/lease logic. Public projection has additional publication gates and a labeled sample fallback. Occupancy and readiness are independent facts.

#### Recommendation

**Rental listings / Marked for marketing / Sample listing / Move-in readiness**. Keeps public publication claims tied to the evidence each view has.

**Approved (2026-12-03)** · **Rental Listings / Marked for Marketing / Sample Listing / Move-In Readiness**.

#### Alternatives and impact

Other options include Current listings / Marketed units / Design preview / Readiness. High. Reconcile source conditions and public display before changing publication claims.

<a id="d33"></a>
### D33 · Public sign-in handoff

**Public website** · Dictionary terms `LG-WEB-008`, `LG-WEB-009`, `LG-WEB-010`, `LG-ACC-031`.

#### Observed variations

- “Portal Login”. [`website:src/components/SiteHeader.tsx:106`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/SiteHeader.tsx#L106)
- “Staff Login” and “Tenant Login” in footer and configured chooser. [`website:src/components/SiteFooter.tsx:55`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/SiteFooter.tsx#L55) · [`website:src/components/SiteFooter.tsx:61`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/SiteFooter.tsx#L61) · [`website:src/app/login/page.tsx:22`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/app/login/page.tsx#L22)
- “Staff and admin sign-in,” “Property owner sign-in”. [`src/client/lib/safe-redirect.ts:38`](../../src/client/lib/safe-redirect.ts#L38)

#### Functional finding

Marketing currently names staff and tenant choices, emitted as intent hints. Portal supports four roles with access controlled independently. The observed website chooser shows unconfigured fallback.

#### Recommendation

**Portal sign-in / Office sign-in and Tenant sign-in for scoped links**. Matches the portal action and separates hint copy from eligibility.

**Approved (2026-12-03)** · **Sign in**, owner-supplied wording. Use identical visible text on the general, office and tenant links and put audience context beside the link.

#### Alternatives and impact

Other options include Sign in / Office portal and Tenant portal or Portal sign-in with a single shared entry. High. Confirm supported entry choices, deployment URL and same-Auth redirects.

<a id="d34"></a>
### D34 · Management inquiry and confirmation

**Public website** · Dictionary terms `LG-WEB-007`, `LG-WEB-025`, `LG-WEB-027`, `LG-WEB-028`, `LG-WEB-029`, `LG-WEB-030`, `LG-WEB-031`, `LG-WEB-032`.

#### Observed variations

- “Get Your Property Rented” on home. [`website:src/components/Hero.tsx:1`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/Hero.tsx#L1)
- “Request an Assessment” on mobile. [`website:src/components/InquirySection.tsx:31`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquirySection.tsx#L31)
- “Get Started” final action. [`website:src/components/InquiryForm.tsx:228`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L228)
- “Message sent,” “your request,” “inquiry,” “message” across success. [`website:src/components/InquirySuccessModal.tsx:82`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquirySuccessModal.tsx#L82) · [`website:src/components/InquiryForm.tsx:363`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L363)

#### Functional finding

Navigation leads to general management inquiry form. Submission stores a general inquiry. Success confirms receipt or an idempotent repeat.

#### Recommendation

**Contact us about management / Send inquiry / Inquiry received**. Names the action and object without implying appointment scheduling or maintenance intake.

**Approved (2026-12-03)** · **Contact Us About Property Management / Send Inquiry / Inquiry Received**. Marketing-site copy in `landlordgopherwebsite_`.

#### Alternatives and impact

Other options include Request a management consultation / Submit inquiry / Inquiry submitted or Get help managing your property / Contact Landlord Gopher / We received your inquiry. Medium. Cross-site copy, lead pipeline, confirmation and data validation.

## P2 · Align during component and documentation cleanup

<a id="d35"></a>
### D35 · Product and repository names

**Shared presentation** · Dictionary terms `LG-UI-001`, `LG-WEB-001`.

#### Observed variations

- “LG Maintenance Portal” browser title and README. [`index.html:6`](../../index.html#L6) · [`README.md:3`](../../README.md#L3)
- “LG Portal” install short name. [`public/manifest.webmanifest:4`](../../public/manifest.webmanifest#L4)
- “Landlord Gopher” chrome. [`src/client/lib/portal-nav.ts:31`](../../src/client/lib/portal-nav.ts#L31)
- full company name. [`website:src/content/site.ts:25`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/content/site.ts#L25)

#### Functional finding

Product brand, repository name, installed short name and company name are different naming contexts.

#### Recommendation

**Landlord Gopher for product / full organization name where formal**. Matches established brand and clarifies the role of narrower labels.

**Approved (2026-12-03)** · **Landlord Gopher** in app chrome, the browser tab title and the installed app name and short name.

#### Alternatives and impact

Other options include Landlord Gopher portal / full organization name or Landlord Gopher / LG Portal only for constrained OS surfaces. Medium. Metadata, installed app evidence, sender name, doc title.

<a id="d36"></a>
### D36 · Add, create, save and destructive labels

**Shared presentation** · Dictionary terms `LG-OPS-026`, `LG-OPS-029`, `LG-OPS-038`, `LG-OPS-047`, `LG-OPS-051`, `LG-OPS-114`.

#### Observed variations

- “Add property,” “New property”. [`src/client/components/dashboard/quick-add-menu.tsx:18`](../../src/client/components/dashboard/quick-add-menu.tsx#L18) · [`src/client/components/properties/property-dialog.tsx:102`](../../src/client/components/properties/property-dialog.tsx#L102)
- “New unit”. [`src/client/components/properties/property-page.tsx:144`](../../src/client/components/properties/property-page.tsx#L144)
- “New lease”. [`src/client/components/leases/lease-dialog.tsx:152`](../../src/client/components/leases/lease-dialog.tsx#L152)
- “Delete this request?” action. [`src/client/components/maintenance/request/dialogs/delete-request-dialog.tsx:1`](../../src/client/components/maintenance/request/dialogs/delete-request-dialog.tsx#L1)

#### Functional finding

Record entry, committing a workflow, saving edits and deleting are separate action types. Shared verbs should reflect the stage of the action.

#### Recommendation

**Add [record] / Save changes / Delete [record]**. Predictable action words and objects help people scan and confirm.

**Approved (2026-12-03)** · **Add [Record]** opens the form, **Save Property** submits a new property, **Save Changes** commits edits and **Delete [Record]** deletes. Amended 2026-12-03: the approved text reused Add Property for submit; Save Property mirrors the D18 open and submit split.

#### Alternatives and impact

Other options include New [record] / Save / Delete [record] or Create [record] / Save changes / Remove [record], where removal is accurate. Low-to-medium. Verify dialog titles, cancellation, deletion copy and selectors.

<a id="d37"></a>
### D37 · Document type, format and share filters

**Shared presentation** · Dictionary terms `LG-OPS-138`, `LG-OPS-139`, `LG-OPS-140`, `LG-OPS-141`, `LG-REQ-100`.

#### Observed variations

- “Kind,” “Addendum,” “Other”. [`src/client/components/documents/landlord-share-document-dialog.tsx:237`](../../src/client/components/documents/landlord-share-document-dialog.tsx#L237)
- “Other” fallback and format badges. [`src/client/lib/landlord-documents.ts:76`](../../src/client/lib/landlord-documents.ts#L76) · [`src/client/lib/landlord-documents.ts:97`](../../src/client/lib/landlord-documents.ts#L97)
- “Shared with me” / “I shared”. [`src/client/components/documents/landlord-documents-page.tsx:138`](../../src/client/components/documents/landlord-documents-page.tsx#L138)
- tenant “Preview”. [`src/client/components/documents/tenant-documents-page.tsx:1`](../../src/client/components/documents/tenant-documents-page.tsx#L1)

#### Functional finding

Category is document purpose. Badge mapping summarizes some stored and inferred categories. Format is the file representation. The I shared filter uses role provenance. Tenant Preview opens metadata and download controls.

#### Recommendation

**Document type / File format / Shared by property owners / View details**. Makes purpose, source and action explicit.

**Approved (2026-12-03)** · **Document Type / File Format / Shared with Me / Shared by Landlords / View Details**.

#### Alternatives and impact

Other options include Document category / Format / Owner-shared / View document details. Medium. Validate grouping and history before replacing inference or narrowing internal filters.

<a id="d38"></a>
### D38 · Calendar and dated property records

**Shared presentation** · Dictionary terms `LG-OPS-119`, `LG-OPS-120`, `LG-OPS-123`, `LG-OPS-124`, `LG-OPS-125`, `LG-OPS-126`, `LG-OPS-097`.

#### Observed variations

- “Scheduled visit,” “Follow-up due”. [`src/client/components/dashboard/calendar-card.tsx:48`](../../src/client/components/dashboard/calendar-card.tsx#L48)
- “Lease starts,” “Lease ends,” “Rent due,” “Desired move-in”. [`src/client/lib/calendar-events.ts:30`](../../src/client/lib/calendar-events.ts#L30)
- “Desired move-in” in application. [`src/client/components/applications/application-dialog.tsx:113`](../../src/client/components/applications/application-dialog.tsx#L113)

#### Functional finding

Calendar combines job visits, follow-up checkpoints, lease and rent dates, and a prospective occupant's requested move date. Worker calendar scopes work events.

#### Recommendation

**Scheduled visit / Follow-up due / Lease start / Lease end / Rent due / Desired move-in date**. Short, descriptive types preserve the event differences inside a shared calendar.

**Approved (2026-12-03)** · **Scheduled Visit / Follow-Up Due / Lease Start / Lease End / Rent Due / Desired Move-In Date**. The request field stays **Follow-Up Date** (D19).

#### Alternatives and impact

Other options include Visit / Follow-up / Lease begins / Lease ends / Rent due date / Requested move-in. Low-to-medium. Date labels and mobile calendar filters, accessible event summaries.

<a id="d39"></a>
### D39 · Property, unit and saleable listing labels

**Shared presentation** · Dictionary terms `LG-OPS-025`, `LG-OPS-031`, `LG-OPS-037`, `LG-OPS-039`, `LG-OPS-041`, `LG-REQ-037`, `LG-WEB-012`, `LG-WEB-023`.

#### Observed variations

- “Property type,” “Unit,” “Common area”. [`src/client/components/properties/property-dialog.tsx:1`](../../src/client/components/properties/property-dialog.tsx#L1) · [`src/client/components/properties/unit-dialog.tsx:29`](../../src/client/components/properties/unit-dialog.tsx#L29) · [`src/client/components/maintenance/landlord-report-issue-page.tsx:302`](../../src/client/components/maintenance/landlord-report-issue-page.tsx#L302)
- website “home,” “Apartment,” “Townhome,” “Single-family home”. [`website:src/lib/listings/search.ts:48`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/lib/listings/search.ts#L48) · [`website:src/components/listings/ListingsHero.tsx:16`](https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/ListingsHero.tsx#L16)
- portal physical readiness categories. [`src/client/types.ts:96`](../../src/client/types.ts#L96)

#### Functional finding

Property can contain units. Occupancy describes a unit. Listing is a public projection, with public property types mapped to the shape of a rental.

#### Recommendation

**Property / Unit / Common area / Rental listing**. Keeps known relationships legible in administrative and public contexts.

**Approved (2026-12-03)** · **Property / Unit / Shared Area / Rental Listing**. Shared Area follows D21.

#### Alternatives and impact

Other options include Building or property, as scoped / Rental unit / Shared area / Listing. Medium. Validate ownership, location, lease and availability contexts.

<a id="d40"></a>
### D40 · Repository, technical and historical terminology

**Shared presentation** · Dictionary terms `LG-UI-015`, `LG-UI-016`, `LG-UI-017`.

#### Observed variations

- “Live” cost column and staff terms in schema summary. [`docs/supabase-schema.md:130`](../../docs/supabase-schema.md#L130) · [`docs/supabase-schema.md:150`](../../docs/supabase-schema.md#L150)
- “Chat” and past role scope. [`docs/plans/chat-hardening-plan.md:71`](../../docs/plans/chat-hardening-plan.md#L71)
- earlier stub claims. [`docs/staging/CLICK_THROUGH.md:220`](../../docs/staging/CLICK_THROUGH.md#L220)
- “master” in historical docs. [`docs/IMPLEMENTATION_PLAN.md:32`](../../docs/IMPLEMENTATION_PLAN.md#L32)

#### Functional finding

Historical docs describe earlier branches or proposed behavior. Current staging mappings use separate price tables, current inbox scope and a current deployment model.

#### Recommendation

**Current staging labels with revision and dated historical notes**. Source revision and applicability prevent stale documentation from becoming current state.

**Approved (2026-12-03)** · **Current staging labels with revision and dated historical notes** (option A).

#### Alternatives and impact

Other options include Current app glossary with archived plan terms or Staging/production vocabulary notes per runbook. Medium. Update references and keep historical identifiers searchable.

[Back to terminology audit](README.md)
