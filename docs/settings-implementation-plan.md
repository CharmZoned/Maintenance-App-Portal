# Landlord Gopher settings implementation plan

Give tenants, landlords, maintenance staff, and admins one **Account settings** entry in the avatar menu. Use **Office settings** in the admin navigation for portfolio-wide configuration. The Figma file includes four mobile entry screens and one detail screen per role. Use the same sections in a left rail on desktop. [Settings screens](https://www.figma.com/design/g2CfrqFOY7V39M1zk0sBSl?node-id=3-95) · [Figma implementation spec](https://www.figma.com/design/g2CfrqFOY7V39M1zk0sBSl?node-id=2-3)

## Supabase verification

Read-only catalog, policy, and delivery-configuration checks on December 2, 2026. The product source was GitHub `staging` at `bafa874`. [Source revision](https://github.com/CharmZoned/Maintenance-App-Portal/commit/bafa874ff7ff958f0172895caa9a21ccfb59c723)

| **Capability** | **Staging** | **Production** | **Plan** |
| --- | --- | --- | --- |
| Four roles and linked records | `user_roles` links tenant, owner, and worker profiles. Protected reads use the approved role and its relationship. | The same role values and link columns are present. | Use the existing Auth gate and scoped lookups. Admin is the office role. |
| Tenant and owner phones | `Tenants.mobile_phone` and `Landlords.mobile_phone` exist. Tenant self-profile procedure exists. Landlord table edits are admin-scoped. | Same phone columns and tenant self-profile procedure. | Add narrow phone edits for each approved user’s own record. |
| Maintenance profile | `Staff.phone`, `services`, and `active` exist. `update_staff_profile` accepts a phone update and protects trade changes. | The current phone, trades, active columns and staff profile procedure have yet to be deployed. | Release the staff schema and procedure before offering work phone edits and trade details in production. |
| External notification preferences | Preferences, read markers and push registration are installed. Dispatcher and webhook functions are active. Both channels are `off` and both database live flags are `false`. | The new preference, read-marker and push schema and notification functions have yet to be deployed. | Reuse the staging implementation. Expose customer opt-ins after applying the release migrations and verifying delivery with allowlisted test accounts. |
| Office configuration | `Settings` has admin-only policies. The inspected office contact keys are absent. The app reads support numbers from deployment configuration. | Same `Settings` protection and office contact gap. | Keep rent and office contacts in the office scope. Add an approved-read, admin-write record for office contacts. |

## Shared account

- **Profile** shows display name, sign-in email, and the role’s contact number when its directory write is available. Use Supabase Auth for the display name and read-only sign-in email. Use the linked directory as the source of the operational phone. For an empty directory phone, offer the legacy Auth phone as a suggestion for the user to confirm and save.
- **Notifications** use the account UUID and the existing role-to-event mapping. In-app, email and phone are distinct. Email and phone preferences default off. For phone alerts, show browser permission, device registration, and delivery availability separately. A device enabled for push still needs an enabled category and an active delivery environment.
- **Password & sign-in** uses the current Auth password and recovery flows. **Help & support** shows the configured office contacts. **Sign out** stays in the account menu and is available from Account settings.
- Give each section a bookmarkable URL under `/account`, such as `?section=notifications`. Use a strict allowlist through sign-in redirects. Use a full-width form on mobile, with inline validation, a visible save failure and a retry. Load role-specific data independently so the whole screen remains usable if one section fails.

## Tenant

**My home** displays the current property and unit from the tenant relationship. Link to the current rent ledger, Documents, and the office. A tenant with no linked unit sees a message to contact the office. Staff manage the unit and lease links.

**Repair contact** edits `Tenants.mobile_phone`. The existing `update_tenant_profile` writes first and last name, phone, and emergency contact together. Add a phone-only operation against the approved tenant ID so a phone save preserves those other fields. Read the saved directory value back and check that the applicable repair workflow uses it.

**Alerts** cover request and visit updates plus messages. The notification sender uses its existing source and recipient permissions.

## Landlord

**My properties** links to the owner’s scoped property list and rent roll. **Owner contact** edits `Landlords.mobile_phone`. Add an owner-scoped contact operation that resolves the approved landlord link server-side and updates only the phone.

**Alerts** cover request updates, messages, and High or Urgent new requests for owned properties. The preference applies across the owner’s portfolio. Property details and rent policy edits are managed by the office.

## Maintenance

**Work profile** displays the office-assigned trades and links to My jobs and Calendar. Stage a phone-only call to `update_staff_profile` and use `Staff.phone` for dispatch contact. Label trades **Managed by the office** because they affect which pooled work is offered. Gate the profile controls on the production staff schema release.

**Alerts** cover assignments, visits, other request updates, and messages. Keep work eligibility tied to the dispatch model and the office-managed staff record.

## Admin

Personal Account settings cover display name, sign-in, and alerts for intake, request updates, and messages.

**Office settings** at `/settings` contains Rent defaults and a link to **People** for Vendors, Team, and Approvals. Reuse the existing rent form with server-side validation and one atomic save. Label rent due day and late fee as defaults for new leases. Display the configured currency read-only because current balances use it for formatting. Verify or implement the grace-days behavior before advertising it as a billing rule. The database check found no routine that reads the grace-days key.

**Office contact** is a proposed shared configuration for this deployment. Create a record for office phone, email, and after-hours phone with approved-account read and admin write access. Connect existing support and urgent-repair UI to the record and use the current environment values as an initial fallback. This design assumes one office for the deployment.

## Implementation and acceptance

1. **Build the layout and scoped reads.** Reuse the existing account page and role shells. Add role-aware sections, read-only relationship context, People links, and the signed-in and missing-link states. Keep Office settings behind the approved admin gate.
2. **Implement the contact and office writes.** Use server-side allowlists and approved caller checks. Derive directory IDs from the authenticated role. Apply additive migrations, regenerate the Supabase types, and verify self-service writes, saved values, and rejected access outside each role’s scope. Test failed and concurrent saves. Record actor and timestamp for office-wide changes.
3. **Verify a production-bound release on staging.** Test all four roles on phone and desktop, including direct links, reload, missing links and failed saves. Check that tenant emergency contact survives a phone edit and maintenance trades remain office-managed. Verify notification preferences across devices, push permission states, and a single allowlisted email and push test before switching on customer delivery. Check the release migrations against production.

### Engineering references

- Account currently writes profile name and phone into Auth metadata. [Account page](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/components/account/account-page.tsx#L67-L125)
- Tenant and maintenance profile semantics. [Tenant procedure](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/supabase/migrations/20261117090000_tenant_profile_update_rpc.sql#L5-L54) · [Staff procedure](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/supabase/migrations/20261201120100_w0_worker_services_admin_only.sql#L20-L78)
- Notification routing, default gates and rollout. [Role-to-event mapping](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/lib/notification-contract.ts#L60-L107) · [Delivery controls](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/docs/ops/notification-delivery.md#L52-L74)
- Office support and rent settings. [Support configuration](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/lib/support-contact.ts) · [Rent settings write](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/lib/data.ts#L1393-L1413)
