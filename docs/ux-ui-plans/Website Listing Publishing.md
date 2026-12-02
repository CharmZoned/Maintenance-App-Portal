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

- Show the unit’s address, label, beds, baths, and square footage as read-only facts. Prefill asking rent from the unit. The editor accepts a public headline, description, asking rent, optional neighborhood and availability date, plus a residential listing type when the property is classified as Other. Publishing an edited asking rent updates the unit’s market rent.
- Accept one to three JPEG, PNG, or WebP photos up to 10 MiB each. Capture alt text and dimensions. Give each upload a progress and retry state, and allow photo removal, reordering, and cover selection. The marketing site displays the cover and up to two additional photos. [Public detail page](https://github.com/CharmZoned/landlordgopherwebsite_/blob/main/src/app/current-listings/%5Bid%5D/page.tsx)
- Save incomplete drafts. Preview the saved draft as a listing card and detail view, and show any blockers before **Publish**. Confirm the property and unit before making it public. After success, **View listing** opens the new or updated page. Warn about unsaved edits when leaving the editor.
- Add a **Website listings** page to the existing Figma file with a clickable queue, editor, preview, publish confirmation, and taken-down state. Use the portal’s admin shell at desktop 1440 px and phone 390 px. On phone, use a single-column editor with sticky actions. Include empty, loading, upload failure, and publish conflict states. [Figma foundations](https://www.figma.com/design/mx94NqyGDpnrTbilEWx3cr/LG-%E2%80%94-Maintenance-WO?node-id=8-99)

## Eligibility and changes

- The saved unit occupancy status controls listing eligibility. A unit marked **Vacant** can publish or stay live while a lease is on file. Marking the unit **Occupied** takes it down automatically. Admins can also take it down manually. A subsequent vacancy returns the unit to the queue for an explicit publish with its saved listing details.
- Publish active, managed residential units with a complete address, supported property type, positive rent, headline, description, and at least one valid photo. A move-in-ready home can publish without an availability date. Turnover Needed and Turnover In Progress require a valid availability date. Rehab and commercial units are ineligible.
- Keep the current public version while an admin saves and previews edits. Record the actor, time, and reason for publish and takedown events. Retain published versions and allow an admin to restore a prior version as a draft for review.

## Supabase and website

- Reuse `Units`, `UnitListingPhotos`, and the service-role-only `website_listings` feed. Store a versioned draft per unit and its new files in a private Storage bucket. Apply the approved-admin check in the portal and in the Supabase operations that read drafts, upload files, publish, and take down listings. [Current listing schema](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/supabase/migrations/20261114002715_public_unit_listings.sql) · [Supabase bucket access](https://supabase.com/docs/guides/storage/buckets/fundamentals)
- Publish by unit ID and the reviewed draft revision. Copy the selected private files to version-specific paths in the existing public `listing-photos` bucket. In one database transaction, lock the unit, check eligibility and draft freshness, then update the public fields, ordered photo rows, marketing flag, and history. Keep the draft and prior public version if an operation fails. Make retries idempotent and clean up failed copies once they are confirmed to be unreferenced. Published photo URLs remain public for version history and reuse. [Supabase Storage copy](https://supabase.com/docs/guides/storage/management/copy-move-objects)
- Use a shared database eligibility rule for publishing, the portal’s Live status and dashboard count, and the public feed. Clear the marketing flag and record the takedown when a unit changes to Occupied. The listing routes read the feed on each server request through `force-dynamic` and `cache: "no-store"`. Use `Units.source_id` for the public detail URL. A removed listing is unavailable from its detail URL and property inquiry lookup. [Website repository](https://github.com/CharmZoned/landlordgopherwebsite_)
- The connected website currently returns `demoCatalog()` when `website_listings` maps to zero displayable homes. Change `fetchLiveListings()` to return the mapped live result even when it is empty. Current Listings will then display **No listings are posted right now** when the last live home is taken down. [Website listing source](https://github.com/CharmZoned/landlordgopherwebsite_/blob/main/src/lib/listings/source.ts) · [Current Listings empty state](https://github.com/CharmZoned/landlordgopherwebsite_/blob/main/src/app/current-listings/%28index%29/page.tsx)

## Staging and acceptance

Use the portal’s `staging` branch for the portal and database migration. Deploy the website changes to a protected Vercel feature-branch preview. Verify both environments target staging Supabase, that Vercel Authentication protects the previews, and that the portal’s configured marketing URL sends **View listing** to the website preview. [Portal Vercel project](https://vercel.com/chrmstone/maintenance-app-portal) · [Website Vercel project](https://vercel.com/chrmstone/landlordgopherwebsite_) · [Staging Supabase](https://supabase.com/dashboard/project/gzwcegtwzzhtstgzphaw) · [Schema ownership](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/docs/adr/0009-schema-ownership.md) · [Preview policy](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/docs/adr/0008-pr-previews.md)

Staging currently contains three occupied demo units. Add a clearly labeled synthetic ready vacancy, turnover vacancy, and occupied control through the staging-target-guarded seed. Set `is_test_data = false` on the dedicated synthetic properties and units exclusively inside staging so the normal listing feed can be tested with the same filters used in production. [Synthetic seed policy](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/docs/adr/0007-staging-data-and-seeding.md)

- On desktop and phone, save and resume a draft, reorder photos, preview, publish, and verify the card and detail page show the expected details and cover. Save a live edit as a draft and verify the public version changes only after publishing it.
- Verify the turnover date requirement and occupied-unit block. Add an upcoming lease to a vacant live unit and verify it stays live. Mark the unit occupied and verify removal from the index, detail URL, and property inquiry flow. Mark it vacant again and confirm it can be republished explicitly.
- Starting with one live listing in the connected staging feed, take it down and reload Current Listings. Verify **No listings are posted right now** and zero sample cards.
- Verify non-admins cannot access the editor or listing mutations. Exercise oversized or unsupported files, an interrupted upload, a stale draft, and a repeated publish request. Confirm the draft can be retried and the current listing stays intact after a failed attempt.
- Run the portal’s `pnpm typecheck`, `pnpm build`, and `pnpm test` and the website’s `npm run check` for the implementation. Update the existing listings browser test to cover the new workflow. [Portal browser test](https://github.com/CharmZoned/Maintenance-App-Portal/blob/staging/tests/e2e/admin-documents-listings.spec.ts)
