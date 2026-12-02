# Nomenclature standards

**Status** · Naming review in progress. See the decision register for approved scope.

**Applies to** · Portal UI, responsive web and installed web app, notifications, marketing handoffs, support, documentation and new code

Use the [Master data dictionary](MASTER_DATA_DICTIONARY.md) for definitions and technical mappings. Use the [decision register](TERMINOLOGY_DECISION_REGISTER.md) to approve changes. Approved names take effect at the scope recorded in their decision. Refer to the staging evidence when an existing label or identifier needs interpretation.

## Brand, roles and personas

| Concept | Display term | Scope and usage |
| --- | --- | --- |
| Product | Landlord Gopher | App chrome, browser title, installed experience, notifications and help. Use the full organization name where the website formally identifies the service provider. |
| `admin` | Administrator | Approved in D01 for the permission role in Account and role management. Use **office staff** when referring to the real-world team as a group. |
| `landlord` | Landlord | Approved in D02 for the portal role, **Landlord portal** and the **Landlords** directory. A **Landlord record** can exist before account linking. |
| `tenant` | Tenant | Approved portal role linked to a tenant record. Use **prospective renter** or **rental applicant** for the applicable public or screening context. |
| `maintenance` | Maintenance technician | Approved in D03 for the maintenance access role. **Team member** identifies a directory record that may represent a technician, contractor or office staff member. |
| Team directory | Landlord Gopher Team Directory | Approved in D01 as the directory title. **Team member** names one record in the directory. |
| `Vendors` record | Vendor | Administrative provider reference. D07 approves **Select vendor** on a request, **Create vendor** for a new directory record and **Assignee** for the person linked through `assigned_staff_id`. |
| Support recipient | Landlord Gopher Team | Approved in D01 as the support contact name. Reserve **Property manager** for an identified property-specific contact. |
| Portal user | Portal account | Use for the signed-in identity and access process. Label the requested role, assigned role, linked record, email confirmation and approval as separate facts. |

Use **Requested access**, **Portal role** and **Link profile** in account review, as approved in D04. Use a task-oriented question such as **Which portal do you need?** in public sign-up. D05 approves **Pending approval**, **Approved**, **Rejected** and **Suspended** for the account states. Display **No matching account** when the directory search yields no match by ID or email. Use **Confirm your email** for the confirmation step. D06 approves **We’ll email you once approved** with a [delivery verification requirement](IMPLEMENTATION_PLAN.md#approved-wording-and-rollout).

## Business entities and scoped views

- **Maintenance request** is the record across creation, assignment, visits, work, completion and reopening. **My jobs** is the technician’s view of assigned work. Use the same request number and canonical status when referring to the record across roles.
- **Visit** is the scheduled attendance on a request. **Arrival window** gives the start and end. **Follow-up date** is the checkpoint for a held request. Lead with **Assigned** for the person and **Visit scheduled** for the appointment event.
- **Property** is the managed asset. **Unit** is the rentable space. **Home** may describe a specific rental unit to its tenant or a public visitor. **Common area** identifies a property-level request location. **Rental listing** is the public publication of an eligible unit. **Sample listing** labels a preview.
- **Lease** is the tenancy agreement. **Rental application** is a prospective renter's screening record. **Management inquiry** and **Listing inquiry** are public contact submissions with different subjects. Use **Ask about this home** to open the listing inquiry form and **Send inquiry** to submit it. **Account approval** grants portal access when the other access requirements are satisfied.
- **Rent charge** is a billed ledger obligation. **Payment attempt** tracks initiation. **Awaiting payment verification** describes a reported Zelle transfer. Use **Confirm payment received** for the confirmation action and **Recorded payment** for a posted transaction. A **Payment receipt** documents that transaction. Use **Preview rent payment** to enter the tenant preview and **Payment ledger** for the tenant's recorded transactions. **Rent roll** is the landlord's period view, **Rent ledger** the office's posting view and **Payment history** the landlord's tenant or unit history.
- **Maintenance amounts** names the administrator panel. Use **Technician pay** and **Landlord price** for the respective amounts. Use **Completed maintenance amount** for the landlord amount shown on a completed request and **Completed maintenance total** for the sum of those amounts.
- **Document type** describes purpose, such as lease or addendum. **File format** describes the file, such as PDF. Use **Shared with** for the audience, **Entire property** for the property-wide scope and **Office administrators** for the administrator-only option.
- **Messages** is the approved visible label for the destination, conversation list, office conversation, request conversation and request history. Use the recipient or request details as context. An office conversation is between a portal user and the Landlord Gopher Team. A request conversation follows a specific maintenance request, and its history also shows status events. **Unread conversations** counts groups with new qualifying messages.
- **Available Job** names a self-claim offer. **Technician Offer** names a targeted offer and **Landlord Approval** names pricing approval in the gated workflow.

## Navigation and labels

Use the same destination label in primary navigation, mobile menus, breadcrumbs, accessibility names and support directions for the same audience. Use the canonical entity as the page title. An approved shorter menu label may retain context in its accessible name and page heading. Use role-specific destination names where the view, action or audience changes, as with **My jobs**, **Rent roll** or **Rent ledger**. Apply the same policy on mobile and desktop.

Use one visible label for the same function across roles and screens. Give users the recipient, request or workflow context they need to distinguish occurrences of the function.

Use a singular noun for an entity, detail page or field. Use plurals for collections and navigation, such as **Maintenance requests**, **Properties**, **Documents** and **Messages**. Use sentence case for navigation, headings, buttons, status chips and form labels. Preserve proper names and the platform's exact **Add to Home Screen** wording. Use the singular form for one result and plural for other counts. Let the number describe its unit, such as **1 unread conversation**, **2 unread conversations** or **3 requests need assignment**.

Use visible text as the basis for the accessible name. Include the action and object in icon-only names, such as **Open navigation menu**, **Close notifications** and **Download document**. Use a persistent label and supplementary placeholder or hint on forms. Give empty, loading, denied, error and stale-data states their own text and use an appropriate announcement for dynamic updates.

| UI pattern | Proposed usage |
| --- | --- |
| Open intake | **Request Maintenance** for tenant, landlord and administrator entry points. |
| Commit intake | **Submit Maintenance Request** for tenant, landlord and administrator submission. |
| Entry permission | **Permission to enter** for the field, **Schedule entry with tenant** when entry needs arranging and **Shared area** for a property-wide request location. |
| Assign and schedule | **Assign technician**, **Schedule visit** and **Reschedule visit** for individual steps. **Assign and schedule** for a combined submission. |
| Management action | **Add property** for a new property, **Select vendor** for a request association, **Create vendor** for a vendor record, **Save changes** for editing. |
| Close or cancel | **Close** dismisses a surface, including a submitted request that is still processing. **Cancel** abandons the current draft when that is the actual consequence. |
| Destructive operation | Repeat the object in the confirmation and button, such as **Delete request**. Explain the actual effect in the body. |
| Recoverable failure | Name the failed operation and give **Try again** where the operation can safely repeat. |
| Success | State the completed action, such as **Maintenance request submitted**. Report partial success when a request saves and photo uploads fail. |

## Statuses, categories and events

| Context | Stored or derived basis | Proposed display |
| --- | --- | --- |
| Request awaiting dispatch | `Open` and no assigned Staff record | New |
| Request taken for work | `Scheduled`, or `Open` with `assigned_staff_id` | Assigned |
| Work underway | `In Progress` | In progress |
| Paused | `On Hold` with reason and follow-up | On hold |
| Legacy completion | `Closed` | Completed |
| Request list buckets | All non-completed requests, or open requests with no assignee | **Open requests** for the inclusive list and **Needs assignment** for open requests with no assignee. Identify the scope of narrower counts. |
| Visit | Scoped date or time window with scheduling criteria | Visit scheduled / Visit rescheduled / Missed visit |
| Follow-up | Date attached to hold or follow-up event | Follow-up date |
| Tenant result | `tenant_fix_response` after completion | **Tenant Feedback** / Yes, it’s fixed / Still a problem |
| Priority | `Low`, `Normal`, `High`, `Urgent` | Low, Normal, **High priority**, **Emergency** |
| Urgent repair guidance | Support contact instructions and immediate-danger guidance | **Urgent maintenance help** |
| Portal access | `pending`, `approved`, `rejected`, `suspended` | Pending approval, Approved, Rejected, Suspended |
| Payment charge | `open`, `partial`, `paid`, `overdue`, `waived` | Unpaid, Partially paid, Paid, Overdue, Waived |
| Payment attempt | `zelle_reported` | Awaiting payment verification |
| Team availability | `Staff.active` | Taking new work |
| Workflow v2 | `workflow_version`, `work_stage` and separate offer, approval and visit state | Apply its own approved labels after the feature gate and rollout have been validated. |

Use business terms for actions and state transitions. Use **Start work** for the action and **In progress** for the resulting state. Use **Completed** on the completion action with supporting dialog context. Use **Work Summary** and **Completion Photo** for the completion evidence fields. Use **Work completed** for the event and **Completed** for the state badge. A legacy history row containing only `Open` requires context before a display label implies assignment. Use **Reopened** when the recorded event establishes reopening. Render role-specific pronouns and context without changing the underlying transition meaning. Keep captioned category mappings aligned with request intake and the technician's trade selection.

## Messages and notifications

Identify the audience beside a compose control and in the displayed message. Use **Shared Message** with eligibility-aware supporting copy. Use **Internal Message** with a precise explanation of the office and designated technician audience for that message. Use **Landlord Gopher Notes** for the separate office notes field. These three labels use the casing approved in D10. Use **Messaging unavailable in this timeline** when the completed-request detail composer is disabled.

Use **Message the Landlord Gopher Team** for the office contact button and **Landlord Gopher Team** for the sender label.

Use **Notifications** for the bell and panel and **Notification preferences** for account settings. Use **In-app notifications**, **Email notifications** and **Device notifications** for channels. Keep browser permission, device registration, account preferences and delivery status independently understandable. Use **Mark all as read** for the bounded bell action. Use **New requests** for office intake and **High-priority and emergency requests** for the owner setting.

Use a short, specific event sentence in the signed-in app with dates, times and property context as authorized. Use stable event names across app and email. Use generic lock-screen text, such as **You have a new notification.** The application opens a scoped view via its existing links. Verify provider configuration before any promise of approval follow-up, delivery time or successful send.

## Technical identifiers and abbreviations

| Layer | Naming rule |
| --- | --- |
| UI copy | Use the approved dictionary spelling, sentence case and plural rules. Existing role, priority and status mapping functions are the starting point. |
| TypeScript | Use PascalCase for types, camelCase for values and functions, and existing repo casing for constants. Use entity-specific names for new contracts and explicit adapters for persisted values. |
| SQL and APIs | Record exact identifiers, casing and semantics in the dictionary. Use established schema conventions for new fields and functions, including snake_case columns and RPC names. Existing quoted Postgres names have exact case. |
| Routes and events | Design stable, lowercase paths and event IDs. Track URL, query, event and feature flag compatibility separately from visible copy. |
| Abbreviations | Expand uncommon initials the first time, such as **bank transfer (ACH)** and **row-level security (RLS)**. Retain familiar file formats such as PDF and standard units such as sq ft with meaningful accessible text. |
| Internal shorthand | Use `MR-` as part of the existing request reference. Keep `WO`, `RLS`, `RPC`, internal environment keys and event tokens in technical contexts. |

When a new label needs approval, reference its definition, audience, affected surfaces, persisted mapping and proposed wording in the decision register. Record newly approved terms in both dictionary formats as part of that doc change. Treat existing quoted copy, archived history and external platform terminology according to their source context.

[Back to terminology audit](README.md)
