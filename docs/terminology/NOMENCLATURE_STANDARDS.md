# Nomenclature standards

**Status** · All 40 decisions are approved. See the decision register for their scope.

**Applies to** · Portal UI, responsive web and installed web app, notifications, marketing handoffs, support, documentation and new code

Use the [Master data dictionary](MASTER_DATA_DICTIONARY.md) for definitions and technical mappings. Use the [decision register](TERMINOLOGY_DECISION_REGISTER.md) to approve changes. Approved names take effect at the scope recorded in their decision. Refer to the staging evidence when an existing label or identifier needs interpretation.

## Brand, roles and personas

| Concept | Display term | Scope and usage |
| --- | --- | --- |
| Product | Landlord Gopher | Use the full product name in app chrome, the browser tab and the installed app, including its short name. Use it in notifications and help. Use the full organization name where the website formally identifies the service provider. |
| `admin` | Administrator | Approved in D01 for the permission role in Account and role management. Use **office staff** when referring to the real-world team as a group. |
| `landlord` | Landlord | Approved in D02 for the portal role, **Landlord Portal** and the **Landlords** directory. A landlord record can exist before account linking. |
| `tenant` | Tenant | Existing portal role linked to a tenant record. Use **prospective renter** or **rental applicant** for the applicable public or screening context. |
| `maintenance` | Maintenance Technician | Approved in D03 for the maintenance access role. **Team Member** identifies a directory record that may represent a technician, contractor or office staff member. |
| Team directory | Landlord Gopher Team Directory | Approved in D01 as the directory title. **Team Member** names one record in the directory. |
| `Vendors` record | Vendor | Administrative provider reference. D07 approves **Select Vendor** on a request, **Create Vendor** for a new directory record and **Assignee** for the person linked through `assigned_staff_id`. |
| Support recipient | Landlord Gopher Team | Approved in D01 as the support contact name. Reserve **Property manager** for an identified property-specific contact. |
| Portal user | Portal account | Use for the signed-in identity and access process. Label the requested role, assigned role, linked record, email confirmation and approval as separate facts. |

Use **Requested Access**, **Portal Role** and **Link Profile** in account review, as approved in D04. Use a task-oriented question such as **Which portal do you need?** in public sign-up. D05 approves **Pending Approval**, **Approved**, **Rejected** and **Suspended** for the account states. Display **No Matching Account** when the directory search yields no match by ID or email. Use **Confirm Your Email** for the confirmation step. D06 approves **We’ll email you once approved** with a [delivery verification requirement](IMPLEMENTATION_PLAN.md#approved-wording-and-rollout).

## Business entities and scoped views

- **Maintenance Request** is the record across creation, assignment, visits, work, completion and reopening. **My Jobs** is the technician’s view of assigned work. Use the same request number and canonical status when referring to the record across roles.
- **Visit** is the scheduled attendance on a request. **Arrival Window** gives the start and end. **Follow-Up Date** is the checkpoint for a held request. Show the assignee and visit as separate details. Use **Visit Scheduled** for the notification event.
- **Property** is the managed asset. **Unit** is the rentable space. **Home** may describe a specific rental unit to its tenant or a public visitor. **Shared Area** identifies a property-level request location. **Rental Listing** is the public publication of an eligible unit. **Sample Listing** labels sample inventory. Use **Rental Listings** for the public catalog, **Marked for Marketing** for the internal marketing flag and **Move-In Readiness** for the unit condition field.
- **Lease** is the tenancy agreement. **Rental application** is a prospective renter's screening record. **Management inquiry** and **Listing inquiry** are public contact submissions with different subjects. Use **Ask About This Home** to open the listing inquiry form and **Send Inquiry** to submit it. **Account approval** grants portal access when the other access requirements are satisfied.
- **Rent charge** is a billed ledger obligation. **Payment Attempt** tracks initiation. **Awaiting Payment Verification** describes a reported Zelle transfer. Use **Confirm Payment Received** for the confirmation action and **Recorded Payment** for a posted transaction. A payment receipt documents that transaction. Use **Preview Rent Payment** to enter the tenant preview and **Payment Ledger** for the tenant's recorded transactions. Use **Rent Management** for the administrator workspace, **Rent Summary** for the landlord’s monthly overview and **Tenant Payment History** for the landlord’s selected-tenant view.
- **Maintenance Amounts** names the administrator panel. Use **Technician Pay** and **Landlord Price** for the respective amounts. Use **Completed Maintenance Amount** for the landlord amount shown on a completed request and **Completed Maintenance Total** for the sum of those amounts.
- **Document type** describes purpose, such as lease or addendum. **File format** describes the file, such as PDF. Use **Shared With** for the audience, **Entire Property** for the property-wide scope and **Administrators Only** for the administrator-only option.
- **Messages** is the approved visible label for the destination, conversation list, office conversation, request conversation and request history. Use the recipient or request details as context. An office conversation is between a portal user and the Landlord Gopher Team. A request conversation follows a specific maintenance request, and its history also shows status events. The unread count measures conversations with new qualifying messages. Use **Unread Conversations** wherever this count appears.
- **Available Job** names a self-claim offer. **Technician Offer** names a targeted offer and **Landlord Approval** names pricing approval in the gated workflow.

## Documents and calendar

Use **Document Type** for the business category and **File Format** for formats such as PDF. Use **Shared with Me** and **Shared by Landlords** for the two sharing filters. Use **View Details** for the tenant action that opens document metadata.

Use **Scheduled Visit**, **Follow-Up Due**, **Lease Start**, **Lease End**, **Rent Due** and **Desired Move-In Date** for calendar entries. **Follow-Up Date** names the field where the date is set.

## Accounts, sign-in and inquiries

Use **Portal Accounts** for the account list, **Account Approvals** for pending reviews, **Rental Applications** for renter screening and **Inquiries** for public submissions. Use **Taking New Work** for team availability and **Active Lease** for the agreement state. Label the account profile number **Account Phone** and the team directory number **Contact Phone**.

Use **Sign in** exactly as written on the general, office and tenant sign-in links. Place audience context beside the action when two links appear together. Use **Contact Us About Property Management** to open the management inquiry, **Send Inquiry** to submit it and **Inquiry Received** after acceptance.

## Navigation and labels

Use the same destination label in primary navigation, mobile menus, breadcrumbs, accessibility names and support directions for the same audience. Use the canonical entity as the page title. Use the full approved label at both widths. Record any owner-approved exception with its surface and exact wording. Use role-specific destination names where the view, action or audience changes, as with **My Jobs** for the technician’s assigned-work view. Apply the same policy on mobile and desktop.

Use one visible label for the same function across roles and screens. Compare the destination, target record, operation, permissions and data scope. Show the recipient, request or workflow context near the control when it helps identify the action.

Use a singular noun for an entity, detail page or field. Use plurals for collections and navigation, such as **Maintenance Requests**, **Properties**, **Documents** and **Messages**. Use Title Case for navigation, headings, buttons, status chips and form labels. Capitalize major words and use lowercase for short articles, conjunctions and prepositions within labels. Use sentence case for explanatory copy, instructions and complete notification bodies. Preserve exact approved wording and casing, proper names and the platform’s **Add to Home Screen** wording. Use the singular form for one result and plural for other counts. Let the number describe its unit, such as **1 unread conversation**, **2 unread conversations** or **3 requests need assignment**.

Use visible text as the basis for the accessible name. Include the action and object in icon-only names, such as **Open Navigation Menu**, **Close Notifications** and **Download Document**. Use a persistent label and supplementary placeholder or hint on forms. Give empty, loading, denied, error and stale-data states their own text and use an appropriate announcement for dynamic updates.

| UI pattern | Proposed usage |
| --- | --- |
| Open intake | **Request Maintenance** for tenant, landlord and administrator entry points. |
| Commit intake | **Submit Maintenance Request** for tenant, landlord and administrator submission. |
| Entry permission | **Permission to Enter** for the field, **Schedule Entry with Tenant** when entry needs arranging and **Shared Area** for a property-wide request location. |
| Assign and schedule | **Assign Technician** for assignment alone and **Schedule Visit** for scheduling alone. Apply combined-action wording when submission requires both. Check the handler and required fields. |
| Management action | **Add Property** on the button that opens the form and **Save Property** on the button that submits it, **Delete Property** for property deletion, **Select Vendor** for a request association, **Create Vendor** for a vendor record, **Save Changes** for editing. |
| Close or cancel | **Close** dismisses a surface, including a submitted request that is still processing. **Cancel** abandons the current draft when that is the actual consequence. |
| Destructive operation | Repeat the object in the confirmation and button, such as **Delete Request**. Explain the actual effect in the body. |
| Recoverable failure | Name the failed operation and give **Try Again** where the operation can safely repeat. |
| Success | State the completed action, such as **Maintenance request submitted**. Report partial success when a request saves and photo uploads fail. |

## Statuses, categories and events

| Context | Stored or derived basis | Proposed display |
| --- | --- | --- |
| Request awaiting dispatch | `Open` and no assigned Staff record | New |
| Request taken for work | `Scheduled`, or `Open` with `assigned_staff_id` | Assigned |
| Work underway | `In Progress` | In Progress |
| Paused | `On Hold` with reason and follow-up | On Hold |
| Legacy completion | `Closed` | Completed |
| Request list buckets | All non-completed requests, or stored `Open` with no assignee | **Open Requests** for the inclusive list and **Needs Assignment** for the unassigned intake queue. Identify the scope of narrower counts. |
| Visit | Scoped date or time window with scheduling criteria | See D27 for notification event labels and D38 for Calendar surfaces. |
| Follow-up | Date attached to hold or follow-up event | Follow-Up Date |
| Tenant result | `tenant_fix_response` after completion | **Tenant Feedback** / Yes, it’s fixed / Still a problem |
| Priority | `Low`, `Normal`, `High`, `Urgent` | Low, Normal, **High Priority**, **Emergency** |
| Urgent repair guidance | Support contact instructions and immediate-danger guidance | **Urgent Maintenance Help** |
| Portal access | `pending`, `approved`, `rejected`, `suspended` | Pending Approval, Approved, Rejected, Suspended |
| Payment charge | `open`, `partial`, `paid`, `overdue`, `waived` | Use **Unpaid**, **Partially Paid**, **Paid**, **Overdue** and **Waived** for individual charges. Preserve each view’s existing derivation and precedence. |
| Payment Attempt | `zelle_reported` | Awaiting Payment Verification |
| Team availability | `Staff.active` | Taking New Work |
| Workflow v2 | `workflow_version`, `work_stage` and separate offer, approval and visit state | Apply its own approved labels after the feature gate and rollout have been validated. |

Use business terms for actions and state transitions. Use **Start Work** for the action and **In Progress** for the resulting state. Use **Mark Completed** on the completion action with supporting dialog context. Use **Work Summary** and **Completion Photo** for the completion evidence fields. Use **Completed** for the state badge. Use **Work Completed** for the event. A legacy history row containing only `Open` requires context before a display label implies assignment. Use **Reopened** when the recorded event establishes reopening. Render role-specific pronouns and context without changing the underlying transition meaning. Keep captioned category mappings aligned with request intake and the technician's trade selection.

## Messages and notifications

Identify the audience beside a compose control and in the displayed message. Use **Shared Message** with eligibility-aware supporting copy. Use **Internal Message** with a precise explanation of the office and designated technician audience for that message. Use **Landlord Gopher Notes** for the separate office notes field. These three labels use the casing approved in D10. Use **Messaging unavailable in this request** when the completed-request detail composer is disabled.

Use **Message the Landlord Gopher Team** for the office contact button and **Landlord Gopher Team** for the sender label.

Use **Notifications** for the bell panel and **Mark All as Read** for the bulk action. Use **Device Notifications** for the setting, **Enable Device Notifications** for setup and “You have a new notification.” for the lock screen. Use **New Maintenance Requests** for administrator intake alerts and **High-Priority and Emergency Requests** for landlord alerts about owned properties. The event titles are **Visit Scheduled**, **Work Completed** and **Assignment Released**. Keep browser permission, device registration, account preferences and delivery status independently understandable. The bell marks loaded unread conversations and advances the event read point through the newest displayed event.

Use a short, specific event sentence in the signed-in app with dates, times and property context as authorized. Use stable event names across app and email. Use a generic lock-screen message that can cover all eligible events. The application opens a scoped view via its existing links. Verify provider configuration before any promise of approval follow-up, delivery time or successful send.

## Rent totals and balances

Use **Rent Charged** for administrator gross charges, **Expected Rent** for the landlord’s non-waived charges, **Rent Collected** for applied amounts within each view’s scope and **Overdue Rent** for the overdue amount. Use **Ledger Balance** for the administrator period net, **Outstanding Rent** for the landlord’s remaining total, **Charge Balance** for one charge and **Running Balance** for the tenant balance after an entry. Display the period, property or unit beside the measure where needed.

## Current and historical documentation

Use approved labels in current guides and identify the staging revision checked. Keep original terms searchable in historical documents and add a dated note with the current wording. For example, a historical plan that says “Chat” can carry this note: “December 3, 2026 · The approved label is **Messages** (D23).” Link to the decision. Current guides must distinguish verified staging behavior from wording approved for rollout.

## Technical identifiers and abbreviations

| Layer | Naming rule |
| --- | --- |
| UI copy | Use the approved dictionary spelling, capitalization and plural rules. Existing role, priority and status mapping functions are the starting point. |
| TypeScript | Use PascalCase for types, camelCase for values and functions, and existing repo casing for constants. Use entity-specific names for new contracts and explicit adapters for persisted values. |
| SQL and APIs | Record exact identifiers, casing and semantics in the dictionary. Use established schema conventions for new fields and functions, including snake_case columns and RPC names. Existing quoted Postgres names have exact case. |
| Routes and events | Design stable, lowercase paths and event IDs. Track URL, query, event and feature flag compatibility separately from visible copy. |
| Abbreviations | Expand uncommon initials the first time, such as **bank transfer (ACH)** and **row-level security (RLS)**. Retain familiar file formats such as PDF and standard units such as sq ft with meaningful accessible text. |
| Internal shorthand | Use `MR-` as part of the existing request reference. Keep `WO`, `RLS`, `RPC`, internal environment keys and event tokens in technical contexts. |

When a new label needs approval, reference its definition, audience, affected surfaces, persisted mapping and proposed wording in the decision register. Record newly approved terms in both dictionary formats as part of that doc change. Treat existing quoted copy, archived history and external platform terminology according to their source context.

[Back to terminology audit](README.md)
