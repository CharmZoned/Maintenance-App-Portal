# Publish vacant homes from the Maintenance App

Approved admins can advertise a vacant home from the unit already in the portal. The same admin adds listing details and photos, previews the draft, and publishes it to the marketing site’s Current Listings page. Build and review the flow in staging using synthetic inventory.

## Admin screen and flow

Keep **Website listings** at `/listings` and open the editor at `/listings/:unitId` from a listing row or the existing Unit page. Search by property, address, or unit label. Show the cover photo if available, rent, readiness or availability, listing status, and the next action. [Portal listings screen](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/src/client/components/listings/listings-page.tsx) · [Phone reference](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/docs/ux-ui-plans/evidence/48-admin-listings-390.jpg)

| View | What the admin sees |
| --- | --- |
| Vacant to list | Vacant homes awaiting publication, with draft and missing-information indicators. |
| Live | Homes in the marketing feed, with **View listing**, **Edit listing**, and **Take down** actions. Show when an edit is saved as a draft. |
| Taken down | Previously published homes now off the site, with the removal reason and time. |

```mermaid
flowchart LR
  choose["Select a vacant unit"] --> details["Add details and photos"]
  details --> draft["Save draft and preview"]
  draft --> publish["Confirm Publish"]
  publish --> live["Live on Current Listings"]
  live -->|"Manual or marked occupied"| removed["Taken down"]
```

- Show the unit’s address, label, beds, baths, and square footage as read-only facts. Prefill asking rent from the unit. The editor accepts a public headline, description, asking rent, optional neighborhood and availability date, plus a residential listing type when the property is classified as Other. The editor also shows the existing private inquiry email and phone (`Units.inquiry_email`, `Units.inquiry_phone`), prefilled from the unit and editable; they are routed to inquiries and never shown on the public page.
- Publishing an edited asking rent overwrites `Units.market_rent`, which also prefills rent in the lease dialog (`lease-dialog.tsx`). When the draft rent differs from the current market rent, the publish confirmation shows old and new rent and requires an explicit checkbox before **Publish**; the history event records both values.
- Accept one to three JPEG, PNG, or WebP photos up to 10 MiB each. Capture alt text and dimensions. Give each upload a progress and retry state, and allow photo removal, reordering, and cover selection. The marketing site displays the cover and up to two additional photos. [Public detail page](https://github.com/CharmZoned/landlordgopherwebsite_/blob/main/src/app/current-listings/%5Bid%5D/page.tsx)
- Save incomplete drafts. Preview the saved draft as a listing card and detail view, and show any blockers before **Publish**. Confirm the property and unit before making it public. After success, **View listing** opens the new or updated page. Warn about unsaved edits when leaving the editor.
- Add a **Website listings** page to the existing Figma file with a clickable queue, editor, preview, publish confirmation, and taken-down state. Use the portal’s admin shell at desktop 1440 px and phone 390 px. On phone, use a single-column editor with sticky actions. Include empty, loading, upload failure, and publish conflict states. [Figma foundations](https://www.figma.com/design/mx94NqyGDpnrTbilEWx3cr/LG-%E2%80%94-Maintenance-WO?node-id=8-99)

## Eligibility and changes

- The saved unit occupancy status (`Units.status`, `Vacant` or `Occupied`) controls listing eligibility. A unit marked **Vacant** can publish or stay live while a lease is on file. This deliberately changes today’s rule: `vacantUnlistedUnits` in `src/client/lib/listings-overview.ts` hides vacant units with an upcoming or active lease from Vacant to list and the dashboard. Update it, `tests/unit/listings-overview.test.ts`, and affected cases in `tests/unit/admin-dashboard.test.ts` to use the shared eligibility rule instead of lease status. Marking the unit **Occupied** takes it down automatically. Admins can also take it down manually. A subsequent vacancy returns the unit to the queue for an explicit publish with its saved listing details.
- Publish active, managed residential units with a complete address, supported property type, positive rent, headline, description, and at least one valid photo. A move-in-ready home can publish without an availability date. Turnover Needed and Turnover In Progress require a valid availability date. Rehab and commercial units are ineligible.
- Keep the current public version while an admin saves and previews edits. Record the actor, time, and reason for publish and takedown events. Retain published versions and allow an admin to restore a prior version as a draft for review.

## Supabase and website

- Reuse `Units`, `UnitListingPhotos`, and the service-role-only `website_listings` feed. Store a versioned draft per unit and its new files in a private Storage bucket. An approved admin is a user for whom `private.is_admin()` is true; that helper already requires `role = 'admin'` and `account_status = 'approved'`. Apply it in the portal and in every RLS policy, Storage policy, and RPC that reads drafts, uploads files, publishes, or takes down listings. [Current listing schema](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/supabase/migrations/20261114002715_public_unit_listings.sql) · [Supabase bucket access](https://supabase.com/docs/guides/storage/buckets/fundamentals)
- Add these objects in one new migration, following the existing naming in `supabase/migrations` (PascalCase tables, snake_case functions, kebab-case buckets):

| Object | Name | Notes |
| --- | --- | --- |
| Draft table | `public."UnitListingDrafts"` | One row per unit and `revision` (integer, increments on save). Holds the editor fields, inquiry contact, and an ordered photo list (private path, alt text, width, height, cover). Admin-only RLS. |
| History table | `public."UnitListingEvents"` | `event_type` (`published`, `taken_down`, `restored_to_draft`), unit, draft revision, actor, time, reason, old and new rent, and a snapshot of the published fields and photo paths. Admin read only; written by the RPCs and trigger. |
| Draft bucket | `listing-drafts` | Private, 10 MiB, JPEG/PNG/WebP. Storage policies allow select, insert, update, and delete only when `private.is_admin()`, with paths `<unitId>/<file>`. |
| Eligibility | `private.unit_listing_blockers(p_unit_id bigint)` | Returns a `text[]` of blockers; empty means eligible. The only copy of the rule. |
| Publish RPC | `public.publish_unit_listing(p_unit_id bigint, p_draft_revision integer)` | Security definer, rejects non-admins. |
| Take-down RPC | `public.take_down_unit_listing(p_unit_id bigint, p_reason text)` | Security definer, rejects non-admins; reason required. |
| Occupied trigger | `units_take_down_listing_on_occupied` → `private.take_down_listing_on_occupied()` | Before update of `status` on `Units`: clears `currently_being_marketed` and writes a `taken_down` event with reason `Marked occupied`. |

- Publish order: (1) the portal copies the draft’s files to new version-specific paths `<unitId>/v<revision>-<file>` in the existing public `listing-photos` bucket, which already matches its admin insert policy; (2) it calls `publish_unit_listing`, which in one transaction locks the unit, rejects a stale revision, applies the draft to `Units` and `UnitListingPhotos` (insert new rows before deleting old ones so `keep_last_listing_photo` passes), checks `unit_listing_blockers`, sets the marketing flag, and writes the event; (3) if the RPC fails, the portal deletes the copies it made in step 1. Before each publish, the portal also deletes objects under `<unitId>/` in `listing-photos` that no current photo row or `UnitListingEvents` snapshot references, which clears copies left by a closed tab. Repeating a publish for an already-published revision returns success without new copies or events. Published photo URLs remain public for version history and reuse. [Supabase Storage copy](https://supabase.com/docs/guides/storage/management/copy-move-objects)
- Use `unit_listing_blockers` for publishing, the portal’s Live status and dashboard count, and the public feed. The portal reads it through an admin-only `public.list_unit_listing_status()` RPC (unit, live, blockers) that replaces `listUnitMarketingFlags()`.
- Today `website_listings` does not filter on occupancy, and the Live view shows marketed occupied units (`liveDetail` in `listings-page.tsx`). Redefine the view in the new migration to require `currently_being_marketed` and an empty `unit_listing_blockers`, which includes `status = 'Vacant'`. Do not edit `20261114002715_public_unit_listings.sql`; it is a production history-parity file, and ADR-0009 makes this repo the only schema source. The same migration clears `currently_being_marketed` on any currently marketed Occupied unit and writes a `taken_down` event with reason `Occupied at migration`, so those homes leave the feed and the Live view on release. The listing routes read the feed on each server request through `force-dynamic` and `cache: "no-store"`. Use `Units.source_id` for the public detail URL. A removed listing is unavailable from its detail URL and property inquiry lookup. [Website repository](https://github.com/CharmZoned/landlordgopherwebsite_)
- The connected website currently returns `demoCatalog()` when `website_listings` maps to zero displayable homes. Change `fetchLiveListings()` to return the mapped live result even when it is empty. Current Listings will then display **No listings are posted right now** when the last live home is taken down. [Website listing source](https://github.com/CharmZoned/landlordgopherwebsite_/blob/main/src/lib/listings/source.ts) · [Current Listings empty state](https://github.com/CharmZoned/landlordgopherwebsite_/blob/main/src/app/current-listings/%28index%29/page.tsx)

## Staging and acceptance

Use the portal’s `staging` branch for the portal and database migration. Deploy the website changes to a protected Vercel feature-branch preview. Verify both environments target staging Supabase, that Vercel Authentication protects the previews, and that **View listing** opens the website preview. Add `VITE_MARKETING_SITE_URL` (the site origin, no trailing slash) to `.env.example` under its own comment; **View listing** opens `${VITE_MARKETING_SITE_URL}/current-listings/<source_id>`. When it is unset, hide **View listing** and show the preview only. It is a deploy setting per environment, not a Settings row. [Portal Vercel project](https://vercel.com/chrmstone/maintenance-app-portal) · [Website Vercel project](https://vercel.com/chrmstone/landlordgopherwebsite_) · [Staging Supabase](https://supabase.com/dashboard/project/gzwcegtwzzhtstgzphaw) · [Schema ownership](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/docs/adr/0009-schema-ownership.md) · [Preview policy](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/docs/adr/0008-pr-previews.md)

Staging currently contains three occupied demo units. The shared demo seed sets `is_test_data = true` on its usual properties and units. After that seed completes, extend the staging-target-guarded `scripts/staging/seed.ts` to add three separate, clearly labeled synthetic homes for a ready vacancy, a turnover vacancy, and an occupied control. Set `is_test_data = false` explicitly on each listing fixture’s property and unit so the regular `website_listings` filter can be exercised in staging. [Synthetic seed policy](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/docs/adr/0007-staging-data-and-seeding.md) · [Shared demo flags](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/tests/emulator/seed.ts#L409-L414) · [Public listing filter](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/supabase/migrations/20261114002715_public_unit_listings.sql)

- On desktop and phone, save and resume a draft, reorder photos, preview, publish, and verify the card and detail page show the expected details and cover. Save a live edit as a draft and verify the public version changes only after publishing it.
- Verify the turnover date requirement and occupied-unit block. Add an upcoming lease to a vacant live unit and verify it stays live. Mark the unit occupied and verify removal from the index, detail URL, and property inquiry flow. Mark it vacant again and confirm it can be republished explicitly.
- Starting with one live listing in the connected staging feed, take it down and reload Current Listings. Verify **No listings are posted right now** and zero sample cards.
- Verify non-admins cannot access the editor or listing mutations. Exercise oversized or unsupported files, an interrupted upload, a stale draft, and a repeated publish request. Confirm the draft can be retried and the current listing stays intact after a failed attempt.
- Run the portal’s `pnpm typecheck`, `pnpm build`, and `pnpm test` and the website’s `npm run check` for the implementation. Update the existing listings browser test to cover the new workflow. Regenerate `src/client/types.supabase.ts`, and document `website_listings`, `UnitListingPhotos`, and the new tables, bucket, and RPCs in `docs/supabase-schema.md`, which covers none of them today. [Portal browser test](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/tests/e2e/admin-documents-listings.spec.ts)

## Implementation order

1. Migration and types: the objects above, the view redefinition and occupied-unit cleanup, regenerated `types.supabase.ts`, and `docs/supabase-schema.md`.
2. Portal UI and tests: editor, queue views, `listings-overview.ts` rule change, `VITE_MARKETING_SITE_URL`, unit and browser tests.
3. A separate PR in `landlordgopherwebsite_` for the `fetchLiveListings()` empty-feed change. It needs no schema change.
4. Staging verification: run the acceptance steps above with both previews on staging Supabase.

## Out of scope and boundaries

- Rental application fees, deposits, and any payment collection are deferred to the Payments cycle (`docs/plans/stripe-payment-architecture-plan.md`, PR #149). Nothing here depends on payments.
- The Applications area under Listings in the nav is unchanged.
- This plan does not touch Account or Office settings (`docs/settings-implementation-plan.md`, PR #146) and does not depend on its `OfficeContact` table. Inquiry contact stays on `Units`, so both plans can be built in parallel.
