# Landlord Gopher settings implementation plan

Give tenants, landlords, maintenance staff, and admins one **Account settings** entry in the avatar menu. Use **Office settings** in the admin navigation for portfolio-wide configuration. The Figma file includes four mobile entry screens and one detail screen per role. Use the same sections in a left rail on desktop. [Settings screens](https://www.figma.com/design/g2CfrqFOY7V39M1zk0sBSl?node-id=3-95) · [Figma implementation spec](https://www.figma.com/design/g2CfrqFOY7V39M1zk0sBSl?node-id=2-3)

## Supabase verification

Read-only catalog, policy, and delivery-configuration checks on December 2, 2026. The product source was GitHub `staging` at `bafa874`. [Source revision](https://github.com/CharmZoned/Maintenance-App-Portal/commit/bafa874ff7ff958f0172895caa9a21ccfb59c723) Rechecked against `staging` at `984ba1a`: the only later change grants read on maintenance status history, so the findings below still hold.

| **Capability** | **Staging** | **Production** | **Plan** |
| --- | --- | --- | --- |
| Four roles and linked records | `user_roles` links tenant, owner, and worker profiles. Protected reads use the approved role and its relationship. | The same role values and link columns are present. | Use the existing Auth gate and scoped lookups. Admin is the office role. |
| Tenant and owner phones | `Tenants.mobile_phone` and `Landlords.mobile_phone` exist. Tenant self-profile procedure exists. Landlord table edits are admin-scoped. | Same phone columns and tenant self-profile procedure. | Add narrow phone edits for each approved user’s own record. |
| Maintenance profile | `Staff.phone`, `services`, and `active` exist. `update_staff_profile` accepts a phone update and protects trade changes. | The current phone, trades, active columns and staff profile procedure have yet to be deployed. | Release the staff schema and procedure before offering work phone edits and trade details in production. |
| External notification preferences | Preferences, read markers and push registration are installed. Dispatcher and webhook functions are active. Both channels are `off` and both database live flags are `false`. | The new preference, read-marker and push schema and notification functions have yet to be deployed. | Reuse the staging implementation. Expose customer opt-ins after applying the release migrations and verifying delivery with allowlisted test accounts. |
| Office configuration | `Settings` has admin-only policies. The inspected office contact keys are absent. The app reads support numbers from deployment configuration. | Same `Settings` protection and office contact gap. | Keep the existing admin-only `Settings` policies. Store office phone, email, and after-hours phone in a dedicated `OfficeContact` table with approved-account reads and admin-only writes. |

## Shared account

- **Profile** shows display name, read-only sign-in email, and the role’s contact number when its directory write is available. Once that write is available, send only `full_name` in the Auth metadata update and save the operational phone through the linked directory. Use `user_metadata.phone` as a one-time prefill for an empty directory phone and require the user to confirm the value before saving. Track completion with `user_metadata.phone_prefilled_at` (ISO timestamp). Offer the prefill only when the directory phone is empty, `user_metadata.phone` is non-empty, and the flag is absent. Set the flag in a follow-up `full_name`-preserving Auth update after the first successful directory save, or when the user dismisses the prefill, so a later deliberate clear stays blank. Leave `user_metadata.phone` in place.
- **Notifications** use the account UUID and the existing role-to-event mapping. Provide Email and Phone preference switches, both off by default. The in-app bell has its own event sources. Phone delivery also requires browser permission, device registration, an enabled category, and an active delivery environment.
- **Password & sign-in** uses the current Auth password and recovery flows. **Help & support** shows the configured office contacts. **Sign out** stays in the account menu and is available from Account settings.
- Give each section a bookmarkable URL under `/account`, such as `?section=notifications`. Use a strict allowlist through sign-in redirects. Use a full-width form on mobile, with inline validation, a visible save failure and a retry. Load role-specific data independently so the whole screen remains usable if one section fails.

## Tenant

**My home** displays the current property and unit from the tenant relationship. Link to the tenant ledger at `/payments/ledger`, Documents, and the office. A tenant with no linked unit sees a message to contact the office. Staff manage the unit and lease links.

**Repair contact** edits `Tenants.mobile_phone`. The existing `update_tenant_profile` writes first and last name, phone, and emergency contact together. Add `public.update_tenant_phone(p_mobile_phone text)`, which updates only `private.tenants.mobile_phone` for `private.current_tenant_id()` so a phone save preserves those other fields. Read the saved directory value back and check that the applicable repair workflow uses it.

**Alerts** cover request and visit updates plus messages. The notification sender uses its existing source and recipient permissions.

## Landlord

**My properties** links to the owner’s scoped property list and rent roll at `/rent`. **Owner contact** edits `Landlords.mobile_phone`. Add `public.update_landlord_phone(p_mobile_phone text)`, which resolves `private.current_landlord_id()` server-side and updates only `Landlords.mobile_phone`. `Landlords` has admin-only update policies today, so the procedure is the only owner write path.

**Alerts** cover request updates, messages, and new High or Emergency requests on owned properties. For the last category, Email and Phone settings map to `request.urgent`. The UI displays stored `Urgent` as **Emergency**. The bell derives `urgent:<requestId>` directly from recent authorized maintenance requests. Capture sets `in_app_mode` to `none` for this landlord presentation, so it creates zero `NotificationActivity` rows for the owner’s urgent event. The preference applies across the owner’s portfolio. The office manages property details and rent policy.

## Maintenance

**Work profile** displays the office-assigned trades and links to My jobs and Calendar. Stage a phone-only call to `update_staff_profile` and use `Staff.phone` for dispatch contact. Label trades **Managed by the office** because they affect which pooled work is offered. Gate the profile controls on the production staff schema release.

**Alerts** cover assignments, visits, other request updates, and messages. Keep work eligibility tied to the dispatch model and the office-managed staff record.

## Admin

Personal Account settings cover display name, sign-in, and alerts for intake, request updates, and messages.

**Office settings** at `/settings` contains Rent defaults, Office contact, and links to **People** for Vendors, Team, and Approvals. Rename the admin nav label in `portal-nav.ts` and the page title from **Settings** to **Office settings**. The nav `id` and the `/settings` route stay the same.

**Rent defaults** edits only `default_rent_due_day` (integer 1–31) and `late_fee_amount` (number ≥ 0, two decimals). Both provide defaults for new leases. Remove the **Grace days** and **Currency** inputs from `settings-page.tsx`. Preserve the stored `late_fee_grace_days` and `currency` keys, and show currency read-only because the ledger uses it to format existing balances. The lease form copies due day and late fee, and the database check found zero routines that read the grace-days key.

**Vendors** move out of `settings-page.tsx`. The People › Vendors tab lists vendors but cannot create or edit them. Move the existing vendor list actions and `VendorDialog` there unchanged: an **Add vendor** header action and row-click edit for `canMutatePortfolio`, then reload the tab’s list after a save or delete. The `Vendors` table is deprecated in favor of `Staff` rows, so add no new vendor features.

**Office contact** uses a dedicated singleton `public."OfficeContact"` table, assuming one office for the deployment:

| **Column** | **Type** |
| --- | --- |
| `id` | `boolean` primary key, default `true`, `CHECK (id)` |
| `office_phone`, `after_hours_phone` | `text` null, at most 40 characters |
| `office_email` | `text` null, at most 254 characters, basic email check |
| `updated_at`, `updated_by` | `timestamptz` not null default `now()`, `uuid` references `auth.users` |

Enable and force row-level security. Add one SELECT policy for `authenticated` using `private.current_role() IS NOT NULL`, which returns a role only when `user_roles.account_status = 'approved'`. Grant no table DML to clients. Pending, rejected, and suspended users cannot read the table and see the `VITE_SUPPORT_*` values. Feed the shared support and urgent-repair components from `OfficeContact`, falling back field by field to the matching `VITE_SUPPORT_*` value when the row, a field, or the read is missing. Keep all four `settings_admin_*` policies on `public."Settings"` so rent defaults stay admin-only.

**Office writes** go through two procedures, matching the `admin_*` naming in the migrations:

- `public.admin_update_rent_defaults(p_default_rent_due_day integer, p_late_fee_amount numeric)` validates both values and upserts both `Settings` keys in one transaction. It replaces the key-by-key client upsert in `data.updateSettings` for this form.
- `public.admin_update_office_contact(p_office_phone text, p_office_email text, p_after_hours_phone text)` trims, validates, and upserts the singleton row, setting `updated_by` from `auth.uid()`.

Both are `SECURITY DEFINER` with `SET search_path TO ''`, raise `42501` unless `private.is_admin()`, and are executable by `authenticated` only. The tenant and landlord phone procedures follow the same pattern with IDs derived from the approved account. There is no general audit table today, so add `private.office_settings_audit` (`id bigint` identity, `changed_at timestamptz default now()`, `changed_by uuid`, `area text` checked to `rent_defaults` or `office_contact`, `old_values jsonb`, `new_values jsonb`). Only the two admin procedures insert rows, and no client role can read it.

## Implementation and acceptance

Build in this order.

1. **Migrations.** Add `OfficeContact`, `private.office_settings_audit`, and the four procedures as additive migrations. Apply them to staging and leave existing `Settings` policies untouched.
2. **Types and data layer.** Regenerate Supabase types. Add `data.ts` wrappers for the four procedures and an `OfficeContact` read. Update `docs/supabase-schema.md` with the new table, audit table, procedures, and policies.
3. **UI.** Reuse the account page and role shells. Add role-aware sections, read-only relationship context, People links, and the signed-in and missing-link states. Confirm the tenant ledger opens at `/payments/ledger` and the landlord rent roll opens at `/rent`. Keep Office settings behind the approved admin gate, rename its label, remove the grace-days and currency inputs, and move vendor editing to People.
4. **Verify a production-bound release on staging.** Test all four roles on phone and desktop, including direct links, missing links, reload, and failed and concurrent saves. Verify a phone edit changes the linked directory only, preserves the tenant emergency contact, and leaves maintenance trades under office control. Verify approved non-admins can read `OfficeContact`, pending users cannot and see the fallback, only admins can call the write procedures, and existing `Settings` policies deny access outside the admin role. Confirm a rent-default save updates the due day and late fee together, preserves the stored grace-days and currency values, and writes one audit row. In a controlled fixture, create an eligible High or Emergency request as another user and verify the landlord sees a single derived bell item and zero `NotificationActivity` rows for that owner and creation event. Changing the Email or Phone preference should affect external delivery and leave the bell item visible. Verify preferences across devices, push permission states, and an allowlisted email and push test before enabling customer delivery. Check release migration parity with production.

## Out of scope and boundaries

- Payment and billing screens stay under `/payments` and `/rent`. Settings adds no billing or payment screens and does not depend on payments work.
- Currency handling, `late_fee_grace_days` consumption, and payment notification categories are deferred to the Payments cycle. See `docs/plans/stripe-payment-architecture-plan.md` in PR #149.
- The `docs/deferred-work.md` item on staff money UI using the default USD currency stays open. This plan adds no currency read for staff.
- This plan does not touch `/listings`, `Units` listing fields, or the website listing work in PR #147. Those can be built in parallel.

### Engineering references

- Account currently writes profile name and phone into Auth metadata. [Account page](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/components/account/account-page.tsx#L67-L125)
- Tenant and maintenance profile semantics. [Tenant procedure](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/supabase/migrations/20261117090000_tenant_profile_update_rpc.sql#L5-L54) · [Staff procedure](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/supabase/migrations/20261201120100_w0_worker_services_admin_only.sql#L20-L78)
- Notification routing, default gates and rollout. [Role-to-event mapping](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/lib/notification-contract.ts#L60-L107) · [Delivery controls](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/docs/ops/notification-delivery.md#L52-L74)
- Office support, rent settings, and lease defaults. [Support configuration](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/lib/support-contact.ts) · [Admin-only settings policies](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/supabase/migrations/20261114060000_settings_admin_only_rls.sql#L5-L27) · [Rent settings write](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/lib/data.ts#L1393-L1413) · [Lease defaults](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/components/leases/lease-dialog.tsx#L49-L83)

- Role-specific rent destinations and urgent notification behavior. [Tenant ledger and owner roll](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/app.tsx#L451-L495) · [Landlord bell query](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/src/client/lib/notifications.ts#L622-L632) · [Notification capture](https://github.com/CharmZoned/Maintenance-App-Portal/blob/bafa874ff7ff958f0172895caa9a21ccfb59c723/supabase/migrations/20261202170200_notification_capture.sql#L241-L262)
