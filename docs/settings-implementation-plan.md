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
| Office configuration | `Settings` has admin-only policies. The inspected office contact keys are absent. The app reads support numbers from deployment configuration. | Same `Settings` protection and office contact gap. | Keep the existing admin-only `Settings` policies. Store office phone, email, and after-hours phone in a dedicated `OfficeContact` table with approved-account reads and admin-only writes. |

## Shared account

- **Profile** shows display name, read-only sign-in email, and the role’s contact number when its directory write is available. Once that write is available, send only `full_name` in the Auth metadata update and save the operational phone through the linked directory. Use `user_metadata.phone` as a one-time prefill for an empty directory phone and require the user to confirm the value before saving. Track completion of that prefill so a later deliberate clear stays blank.
- **Notifications** use the account UUID and the existing role-to-event mapping. Provide Email and Phone preference switches, both off by default. The in-app bell has its own event sources. Phone delivery also requires browser permission, device registration, an enabled category, and an active delivery environment.
- **Password & sign-in** uses the current Auth password and recovery flows. **Help & support** shows the configured office contacts. **Sign out** stays in the account menu and is available from Account settings.
- Give each section a bookmarkable URL under `/account`, such as `?section=notifications`. Use a strict allowlist through sign-in redirects. Use a full-width form on mobile, with inline validation, a visible save failure and a retry. Load role-specific data independently so the whole screen remains usable if one section fails.

## Tenant

**My home** displays the current property and unit from the tenant relationship. Link to the tenant ledger at `/payments/ledger`, Documents, and the office. A tenant with no linked unit sees a message to contact the office. Staff manage the unit and lease links.

**Repair contact** edits `Tenants.mobile_phone`. The existing `update_tenant_profile` writes first and last name, phone, and emergency contact together. Add a phone-only operation against the approved tenant ID so a phone save preserves those other fields. Read the saved directory value back and check that the applicable repair workflow uses it.

**Alerts** cover request and visit updates plus messages. The notification sender uses its existing source and recipient permissions.

## Landlord

**My properties** links to the owner’s scoped property list and rent roll at `/rent`. **Owner contact** edits `Landlords.mobile_phone`. Add an owner-scoped contact operation that resolves the approved landlord link server-side and updates only the phone.

**Alerts** cover request updates, messages, and new High or Emergency requests on owned properties. For the last category, Email and Phone settings map to `request.urgent`. The UI displays stored `Urgent` as **Emergency**. The bell derives `urgent:<requestId>` directly from recent authorized maintenance requests. Capture sets `in_app_mode` to `none` for this landlord presentation, so it creates zero `NotificationActivity` rows for the owner’s urgent event. The preference applies across the owner’s portfolio. The office manages property details and rent policy.

## Maintenance

**Work profile** displays the office-assigned trades and links to My jobs and Calendar. Stage a phone-only call to `update_staff_profile` and use `Staff.phone` for dispatch contact. Label trades **Managed by the office** because they affect which pooled work is offered. Gate the profile controls on the production staff schema release.

**Alerts** cover assignments, visits, other request updates, and messages. Keep work eligibility tied to the dispatch model and the office-managed staff record.

## Admin

Personal Account settings cover display name, sign-in, and alerts for intake, request updates, and messages.

**Office settings** at `/settings` contains Rent defaults and links to **People** for Vendors, Team, and Approvals. Limit the editable fields and the atomic, server-validated save payload to `default_rent_due_day` and `late_fee_amount`. Both provide defaults for new leases. Display currency read-only because the current ledger uses it to format existing balances. Preserve the stored `late_fee_grace_days` key for future billing support. The lease form copies due day and late fee, and the database check found zero routines that read the grace-days key.

**Office contact** uses a dedicated singleton `OfficeContact` table for office phone, email, and after-hours phone. Enable row-level security with reads for approved accounts and writes for admins. Keep all four `settings_admin_*` policies on `public."Settings"` so access to rent defaults stays admin-only. Feed the shared support and urgent-repair components from `OfficeContact`. Fall back to the corresponding `VITE_SUPPORT_*` values when the row or a field is empty. This design assumes one office for the deployment.

## Implementation and acceptance

1. **Build the layout and scoped reads.** Reuse the account page and role shells. Add role-aware sections, read-only relationship context, People links, and the signed-in and missing-link states. Confirm the tenant ledger opens at `/payments/ledger` and the landlord rent roll opens at `/rent`. Keep Office settings behind the approved admin gate.
2. **Implement the contact and office writes.** Use server-side field allowlists and derive directory IDs from the approved account. Apply additive migrations, regenerate Supabase types, and test failed and concurrent saves. Verify a phone edit changes the linked directory only, preserves the tenant emergency contact, and leaves maintenance trades under office control. Verify approved non-admins can read `OfficeContact`, admins can write it, and existing `Settings` policies deny access outside the admin role. Test the contact fallback. Confirm a rent-default save updates the due day and late fee together and preserves the stored grace-days value. Record actor and timestamp for office-wide changes.
3. **Verify a production-bound release on staging.** Test all four roles on phone and desktop, including direct links, missing links, reload, and failed saves. In a controlled fixture, create an eligible High or Emergency request as another user and verify the landlord sees a single derived bell item and zero `NotificationActivity` rows for that owner and creation event. Changing the Email or Phone preference should affect external delivery and leave the bell item visible. Verify preferences across devices, push permission states, and an allowlisted email and push test before enabling customer delivery. Check release migration parity with production.

### Engineering references

- Account currently writes profile name and phone into Auth metadata. [Account page](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/components/account/account-page.tsx#L67-L125)
- Tenant and maintenance profile semantics. [Tenant procedure](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/supabase/migrations/20261117090000_tenant_profile_update_rpc.sql#L5-L54) · [Staff procedure](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/supabase/migrations/20261201120100_w0_worker_services_admin_only.sql#L20-L78)
- Notification routing, default gates and rollout. [Role-to-event mapping](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/lib/notification-contract.ts#L60-L107) · [Delivery controls](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/docs/ops/notification-delivery.md#L52-L74)
- Office support, rent settings, and lease defaults. [Support configuration](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/lib/support-contact.ts) · [Admin-only settings policies](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/supabase/migrations/20261114060000_settings_admin_only_rls.sql#L5-L27) · [Rent settings write](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/lib/data.ts#L1393-L1413) · [Lease defaults](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/components/leases/lease-dialog.tsx#L49-L83)

- Role-specific rent destinations and urgent notification behavior. [Tenant ledger and owner roll](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/app.tsx#L451-L495) · [Landlord bell query](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/lib/notifications.ts#L622-L632) · [Notification capture](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/supabase/migrations/20261202170200_notification_capture.sql#L241-L262)
