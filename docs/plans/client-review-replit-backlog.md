# Client staging review — Replit UI backlog

**Status:** Spec for the Replit UI. Not built. Backend items need migrations in this repo first.
**Source:** Client notes from their December 2026 run-through of staging.
**Related:** [Replit Ticket UI contract](./replit-ticket-ui-contract.md), [master plan §5](../IMPLEMENTATION_PLAN.md#5-replit-ui-and-portal-wide-features), [schema notes](../supabase-schema.md), PR [#161](https://github.com/CharmZoned/Maintenance-App-Portal/pull/161).

The client's notes are split three ways:

- **Section 1:** done in the current portal by PR #161. The Replit UI must keep the same behavior.
- **Section 2:** not built. Owner decision (2026-12-16): build these in the Replit UI, not the current portal.
- **Section 3:** questions for the client.

As in the contract, this repo owns the data, access rules and RPCs. Replit owns screens and layout. Every item marked **Backend** needs a migration, RLS and tests in this repo, merged to `staging`, before the Replit screen can work against staging. Don't build these rules only in the Replit client.

## 1. Already in the current portal (PR #161): keep in Replit

| ID | Area | Behavior to keep |
|----|------|------------------|
| CR-P1 | Ticket page | Every date shows the time too: Reported line, every message and status change, photo captions, tenant fix check. List rows may use a shorter form. |
| CR-P2 | Leases | Column **Property Address**: street address with the unit underneath. |
| CR-P3 | Leases | **Landlord** column: person's name, else company name. |
| CR-P4 | Leases | Every tenant on the lease (`LeaseTenants`), one per line, primary first, each linking to the tenant. |
| CR-P5 | Leases | **Previous Tenants** tab holds ended and cancelled leases. Search also matches co-tenants, address and landlord. |
| CR-P6 | Calendar | No Rent Due, Lease Start or Lease End events, on the calendar page or the dashboard calendar card. |
| CR-P7 | Rent | No due date column. The due date still drives overdue status. |
| CR-P8 | Property page | Tickets grouped **Active** and **Completed**, completed rows visibly muted. |
| CR-P9 | Properties list | One search box matching address, city, state, ZIP, property name, landlord and current tenants. Every word must match. Search survives Back. |

PR #161 was open and unmerged on 2026-12-16. Check it is merged before treating these as live on staging.

## 2. New work for the Replit UI

### Ticket page

**CR-1 Tenant contact box.** A panel to the right of the ticket on desktop, and below the summary on phone, showing the tenant's first and last name, email and phone.
- **Backend:** none for the office. Read from `Tenants` through existing RLS.
- **Access:**
  - Office: always.
  - Technician: only while assigned an open job in that tenant's unit. This rule is already in RLS (`private.worker_has_open_job_for_tenant`).
  - Landlord: open question Q2. Don't show until answered.
  - Common-area tickets (no unit) show "Shared area" and no tenant.
- **Done when:** the office sees the box on every unit ticket. A technician loses email and phone once the job is closed or reassigned. A landlord sees whatever Q2 decides.

**CR-2 Door codes required.** Intake asks whether the home has a door, gate or lockbox code. If yes, the code is required before the tenant can submit.
- **Backend:** new private storage for entry codes. It must not be a column on `MaintenanceRequests`, which tenants, landlords and technicians can read. Options are in Q3: on the unit (reused on every ticket) or per ticket. A SECURITY DEFINER RPC to set it, and one to read it.
- **Access:**
  - Office: yes.
  - Assigned technician: only from scheduling to completion.
  - Tenant: can enter and update their own.
  - Landlord: open (Q3).
  - Never in notifications, previews, emails or chat.
- **Done when:**
  - Submitting with "yes" and no code is refused by the server, not only the form.
  - An unassigned technician, another tenant or a later tenant of the unit cannot read the code through any API.
  - The code disappears from the technician's view once the job is closed.

### Leases

**CR-3 Link to the lease document.** Each lease row links to its signed lease file.
- **Backend:** connect `Leases` to `PropertyDocuments` (category `lease`), for example a `lease_id` on the document or a join table. Admin sets the link when uploading. Download through the existing signed-URL path. Check access on both the metadata read and the download.
- **Access:** follows the document's audience. Leases default to office, the relevant landlord and the tenants on that lease. Technicians never.
- **Done when:** the office and the lease's landlord and tenants can open it. Another tenant in the same building and any technician get no row and no file.

### Calendar and compliance

**CR-4 Compliance dates on the calendar.** Show **Rental License**, **Lead Certification** and **Property Registration** due or expiry dates.
- **Backend:** new table, for example `PropertyCompliance`:
  - fields: property, optional unit, kind (`rental_license` / `lead_certificate` / `property_registration` / `state_inspection`), issued date, due or expiry date, certificate document link, notes
  - office writes; the owning landlord reads their own properties
- **Done when:** adding an expiry date makes it appear on the office calendar, and on the landlord's calendar if they get one. Each kind has its own filter chip. An expired item stands out.

**CR-5 Inspections page.** Laid out like the Leases page: one row per property or unit, with landlord, inspection type, last inspection, **next due**, status and a certificate link. Tabs for **Upcoming** and **Past**, and a filter for due within 30, 60 or 90 days.
- **Backend:** the same table as CR-4 (`state_inspection` kind, plus the other three if the client wants them on this page). Q4.
- **Done when:** the office can see every state inspection due in the next 60 days in one list. The same dates appear on the calendar.

### Rent

**CR-6 Monthly balance and running balance.** The office Rent table shows, for each tenant or lease and month:
- **Monthly Balance:** that month's charge minus payments applied to it.
- **Running Balance:** everything still owed up to and including that month.

A partial payment leaves a monthly balance, and the running balance carries earlier unpaid months.
- **Backend:** compute both on the server (a view or RPC) in integer cents. Don't sum paged rows in the browser. The tenant ledger already calculates a running balance (`payments-model.ts`). Match its rules, or move that calculation to the server and use it in both places.
- **Done when:** the case "$1,200 rent, $700 paid in November, nothing paid in December" shows $500 monthly / $500 running for November and $1,200 monthly / $1,700 running for December.

**CR-7 Ledgers by property.** A ledger view grouped by property, with units and tenants underneath. A landlord can see one ledger covering all their properties.
- **Backend:** a property-level ledger read (view or RPC). It reuses existing `RentCharges` and `Payments` RLS so a landlord sees only owned properties. Match the client's invoice PDF layout once it arrives (Q5).
- **Done when:** the office can open one property's ledger. A landlord sees a combined ledger for all their properties and cannot see another landlord's.

**CR-8 Remove a "Rent paid" box from the dashboard.** Blocked on Q1 (which box).

### FTPR requests

**CR-9 Landlord FTPR request.** "Failure to Pay Rent" filing request; confirm the meaning in Q6.
- **Landlord dashboard:** a **Request FTPR** action. The landlord picks the property, then the tenant (only tenants on a lease at that property), enters the amount, and picks the month or months. It is sent to the office.
- **Office:** an FTPR queue with statuses: Submitted → In Review → Filed / Declined. The landlord can withdraw while it is still Submitted.
- **Backend:**
  - new table, for example `FtprRequests`: landlord, property, unit, tenants, amount in cents, months, status, notes, who and when
  - landlord submit RPC that checks ownership and that the tenant is on a lease there
  - office status RPC that records actor and time
  - notification events for "submitted" and "status changed"
  - optional: prefill the amount and months from the property ledger (CR-7)
- **Done when:**
  - A landlord can file for their own tenant and sees its status.
  - Filing for another landlord's property or tenant is refused by the server.
  - Tenants never see FTPR requests.

### Properties

**CR-10 Filter and sort by jurisdiction.** A dropdown on the Properties list to filter or group by **Baltimore City, Baltimore County, Prince George's County, Howard County**, and others as needed.
- **Backend:** a `jurisdiction` column on `Properties` with a fixed list of values. The office fills it in for existing properties; suggest a value from city or ZIP, but have someone confirm it. Baltimore City and Baltimore County share a city name, so don't infer it from the city name alone. Final list in Q7.
- **Done when:** every property has a jurisdiction. Choosing "Prince George's County" shows only those properties. The choice survives Back like the search does.

### Users

**CR-11 One page per tenant.** Clicking a tenant on the Users page opens the full tenant detail page directly. Today there is a table page and then a second tenant page; the client prefers the second as the first stop.
- **Backend:** none.
- **Done when:** one click from the Users list lands on the tenant detail page. Back returns to the list with the same filters.

## 3. Questions for the client

| ID | Question | Blocks |
|----|----------|--------|
| Q1 | Which "Rent paid" box should be removed: the admin dashboard's **Rent collected** tile, the **Rent this month** card, or a landlord dashboard box? | CR-8 |
| Q2 | Should landlords see the tenant's email and phone on tickets? | CR-1 |
| Q3 | Should a door code be stored on the unit and reused, or entered per ticket? Should landlords see it? | CR-2 |
| Q4 | Should the Inspections page also list rental licenses, lead certificates and registrations, or only state inspections? | CR-5 |
| Q5 | Please send the invoice PDF. It sets the property ledger layout and the later maintenance invoice. | CR-7 |
| Q6 | Confirm FTPR means the Failure to Pay Rent court filing. Does the office need court dates, case numbers or a filing-fee field on the request? | CR-9 |
| Q7 | Full list of jurisdictions to offer (all Maryland counties, or only the ones you manage in)? | CR-10 |
| Q8 | Remove **Follow-Up Due** from the calendar? Technicians use it for jobs on hold. Options: remove for everyone, keep for technicians only, or keep. | Calendar |

## 4. Suggested order

1. **No backend, can start now:** CR-1 (office view), CR-11, and keeping CR-P1 to CR-P9.
2. **One migration each, independent of each other:**
   - CR-10 jurisdiction
   - CR-3 lease link
   - CR-4 + CR-5 compliance table
3. **After the client answers:** CR-2 (Q3), CR-6 + CR-7 (Q5), CR-9 (Q6), CR-8 (Q1).

Each backend item lands as its own PR into `staging` with migration, RLS, tests and a line in [schema notes](../supabase-schema.md). Then the Replit screen connects to it.
