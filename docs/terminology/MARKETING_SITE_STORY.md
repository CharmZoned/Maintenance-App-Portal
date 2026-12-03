# Marketing site terminology alignment

**Target repository** · [`CharmZoned/landlordgopherwebsite_`](https://github.com/CharmZoned/landlordgopherwebsite_). Evidence comes from the pinned revision [`6594161`][w-tree], as captured in this repository's terminology audit. The website repository was not available when this story was written. Items marked **verify in the website repo** could not be confirmed from in-repo evidence.

**Audience** · The website developer and the product reviewer.

## Story

As a prospective renter, a landlord, a tenant or a Landlord Gopher Team member using the public website, I want its links, buttons, badges and confirmations to use the approved Landlord Gopher names, so that I can tell what each action does, where each sign-in link leads, whether a listing is real, and whether my inquiry was received.

## Background

All 40 terminology decisions are approved in the [decision register](TERMINOLOGY_DECISION_REGISTER.md). The decisions that apply to the website are:

| Decision | Approved wording | Website scope |
| --- | --- | --- |
| [D33](TERMINOLOGY_CONFLICTS.md#d33) | **Sign in** (general, office and tenant links) | Owner-supplied wording, not one of the proposed options. Use identical visible text with a lowercase “i” on every sign-in link. When links appear together, put the audience context beside the link, not inside it. Preserve each link’s target, intent and fallback. |
| [D16](TERMINOLOGY_CONFLICTS.md#d16) | **Ask About This Home** / **Send Inquiry** | Listing inquiry entry and submit |
| [D34](TERMINOLOGY_CONFLICTS.md#d34) | **Contact Us About Property Management** / **Send Inquiry** / **Inquiry Received** | Management inquiry entry, submit and confirmation |
| [D32](TERMINOLOGY_CONFLICTS.md#d32) | **Rental Listings** / **Sample Listing** (also Marked for Marketing and Move-In Readiness, which apply to the portal only) | Public catalog name and sample badge. Publication claims must match the evidence the page has. |
| [D35](TERMINOLOGY_CONFLICTS.md#d35) | **Landlord Gopher** | Product name. Use of the full organization name in formal contexts is pending (`LG-WEB-001`). |
| [D39](TERMINOLOGY_CONFLICTS.md#d39) | **Property** / **Unit** / **Shared Area** / **Rental Listing** | Entity names where the site shows them |
| [D02](TERMINOLOGY_CONFLICTS.md#d02) | **Landlord** / **Landlord Record** | Use Landlord rather than Property owner or Owner when the text names the role |

The approved dictionary rows are `LG-WEB-008`, `-009`, `-010`, `-011`, `-012`, `-013`, `-025`, `-026`, `-031` and `LG-UI-001`, in the [CSV](terminology-dictionary.csv) and the [Markdown dictionary](MASTER_DATA_DICTIONARY.md#public-website-and-marketing-handoff). The 2026-12-03 amendments to D11, D15, D20 and D36 apply only to the portal. The [implementation plan](IMPLEMENTATION_PLAN.md) treats the marketing-site sign-in handoff as a release in a separate repository (section 4) and sets minimum regression coverage for the public website (section 7).

## Scope

**In scope** · Visible text, accessible names, page titles and metadata on these website surfaces: header (desktop), mobile menu, footer, the `/login` chooser in both configured and unconfigured states, Home, Contact, the listings index, listing detail, sample badges, the shared inquiry form and its success, duplicate and error states.

**Out of scope**

- The portal. Branch `claude/youthful-wright-rlge81` ships the portal side. This story requires no portal change.
- Form field names, the `POST /api/inquiry` payload, `inquiries` columns, `kind` values, `client_submission_id` handling, analytics event names, query parameters and route paths. None of these change unless a requirement below names the change. No requirement here names one.
- Strings that no approved decision covers. These are listed under [Open questions](#open-questions-not-covered-by-an-approved-decision).
- Office notification email subject and body (`inquiry_email_outbox`). The website supplies them. Verify in the website repo whether they repeat retired terms, and raise any changes separately.
- Service, pricing, About and privacy-policy copy (`LG-WEB-002`–`006`, `LG-WEB-033`).

## Portal handoff contract (read from this repository; do not change)

The website must keep producing links that match what the portal reads at branch `claude/youthful-wright-rlge81`.

| Contract | Portal behavior | Website obligation |
| --- | --- | --- |
| Sign-in entry | The portal shows its sign-in screen at any path while the visitor is signed out. It has no dedicated `/login` route ([`app.tsx`](../../src/client/app.tsx), [`use-router.ts`](../../src/client/hooks/use-router.ts)). | Keep the current portal target built from `NEXT_PUBLIC_PORTAL_URL` ([`portal.ts:27`][w-portal-27]). The exact path is **verify in the website repo**. |
| `?intent=` | The portal trims the value and ignores case. It accepts `tenant`, `landlord`, `staff` and `maintenance`. Card subtitles: `tenant` → “Tenant sign-in”, `landlord` → “Landlord sign-in”, `staff` → “Landlord Gopher Team sign-in”. Any other value, or no value, shows “Sign in to your portal”. The submit button reads “Sign in”. `landlord` also preselects **Landlord** under Requested Access in sign-up ([`safe-redirect.ts`](../../src/client/lib/safe-redirect.ts), [`login-page.tsx`](../../src/client/components/auth/login-page.tsx)). | Keep emitting `intent=staff` and `intent=tenant` on the audience links. Do not rename the values (for example to `office` or `team`). An unknown value silently falls back to the generic subtitle and landing. |
| Post-sign-in landing | Once the account is approved and linked, `intent` maps to a role home: `staff` → `/dashboard`, `maintenance` → `/maintenance`, `tenant` and `landlord` → `/home`. The result is then limited to the signed-in user’s actual role, so `intent` is a hint and grants no access. Pending and unapproved accounts stay on the gate screens. The portal removes `intent`, `redirect` and `as` from the URL after landing. | Do not describe the audience links as granting access to a role. |
| `?redirect=` | The portal accepts only same-origin paths its router recognizes. It rejects external URLs and protocol-relative hosts. | Optional. If the site does not use it today, it may not start using it under this story. |
| `?as=` | Staging-only quick sign-in, loaded only in staging and local builds | Never emit it. |
| Listing deep link | Portal **View listing** and the publish-success link open `${VITE_MARKETING_SITE_URL}/current-listings/${encodeURIComponent(source_id)}` ([`listing-publishing.ts`](../../src/client/lib/listing-publishing.ts), [`listings-page.tsx`](../../src/client/components/listings/listings-page.tsx)). | Keep the `/current-listings/[id]` route and keep resolving `[id]` by `source_id`. Renaming the label to Rental Listings must not change the path. |
| Listing property types | Stored values are `apartment`, `townhome` and `single-family`. Portal labels are “Apartment”, “Townhome” and “Single-family home” (`LISTING_PROPERTY_TYPE_LABELS`). The portal preview is headed “Card on Rental Listings” ([`listing-preview.tsx`](../../src/client/components/listings/listing-preview.tsx)). | Keep the `type` query values and option labels identical to the portal’s labels. |
| Inquiry record | `inquiries.kind` is `general` or `property`. Property rows carry `listing_id`, `listing_label` and `listing_sample`. `client_submission_id` is unique and makes repeats idempotent ([migration](../../supabase/migrations/20261114223920_inquiry_kinds_and_submission_ids.sql)). | No change. A copy change must not alter the stored kind, the listing fields or the retry identity. |

## Requirements

“Current” text is what the audit observed at `6594161`. Line numbers come from the audit and may have moved. Exact wording and casing are part of each requirement. Every label applies at all widths, and no surface may use a shortened variant.

### Sign-in links (D33)

| ID | Decision | Surface / component | Current → required | Notes |
| --- | --- | --- | --- | --- |
| WEB-R1 | D33 · `LG-WEB-008` | Header, desktop · [`SiteHeader.tsx:99`][w-header-99] / [`:106`][w-header-106] | “Portal Login” → **Sign in** | General link with no audience context. Keep the existing target. |
| WEB-R2 | D33 · `LG-WEB-008` | Mobile menu · `SiteHeader` mobile disclosure ([`:46`][w-header-46]) | Any portal login entry → **Sign in** | Exact location: **verify in the website repo**. Must match the desktop label exactly. |
| WEB-R3 | D33 · `LG-WEB-009` | Footer staff link · [`SiteFooter.tsx:55`][w-footer-55] (also [`:96`][w-footer-96]) | “Staff Login” → **Sign in**, with audience context beside it | Keep `?intent=staff`. For the context wording, see OQ-1. |
| WEB-R4 | D33 · `LG-WEB-010` | Footer tenant link · [`SiteFooter.tsx:61`][w-footer-61] (also [`:102`][w-footer-102]) | “Tenant Login” → **Sign in**, with audience context beside it | Keep `?intent=tenant`. |
| WEB-R5 | D33 · `LG-WEB-008`–`010` | `/login` chooser, configured · [`login/page.tsx:8`][w-login-8], [`:22`][w-login-22], [`:33`][w-login-33], [`:36`][w-login-36] | Page title and heading “Portal Login” / “Staff & tenant login” → **Sign in**. Each choice → **Sign in**, with audience context beside it. | Keep the `/login` route on the website. Each choice keeps its current intent. |
| WEB-R6 | D33 · `LG-WEB-008` | `/login` chooser, unconfigured fallback (no `NEXT_PUBLIC_PORTAL_URL`) | Any “Login” wording that names the action → **Sign in** | The fallback must still render and must not link to a missing portal URL. Fallback text is **verify in the website repo**. |
| WEB-R7 | D33 | All sign-in links | Accessible name = **Sign in** | Do not put the audience inside the link text or an `aria-label`. Associate the audience context through a group, list item or `aria-describedby`. |

### Listing inquiry (D16)

| ID | Decision | Surface / component | Current → required | Notes |
| --- | --- | --- | --- | --- |
| WEB-R8 | D16 · `LG-WEB-026` | Listing inquiry card entry buttons · [`ListingInquiryCard.tsx:28`][w-card-28], [`:50`][w-card-50], [`:54`][w-card-54] | “Request a tour” and “Ask a question” → **Ask About This Home** | Both buttons open the same form, so the card shows one control. Do not render two controls with the same name. Any analytics difference between the two buttons is covered by OQ-6. |
| WEB-R9 | D16 · `LG-WEB-026` | Card heading or prompt · same file | “Interested in this home?” → retired. If the card needs a heading, use **Ask About This Home**. | Avoid repeating the same text in a heading and a button directly below it. Layout: **verify in the website repo**. |
| WEB-R10 | D16 · `LG-WEB-026` | Card copy · [`ListingInquiryCard.tsx:40`][w-card-40] | “Send your request” → if it is a control, **Send Inquiry**. If it is a sentence, refer to an “inquiry”, not a “request”. | Do not promise a tour or appointment, because the form captures neither. |
| WEB-R11 | D16 · `LG-WEB-026` | Shared form submit, `kind=property` · [`InquiryForm.tsx:228`][w-form-228] | “Ask about this home” → **Send Inquiry** | Title Case. Keep the existing loading and disabled behavior. |
| WEB-R12 | D16 · `LG-WEB-026` | Listing context | No text change. The form keeps showing which listing is involved and submits `listing_id`, `listing_label` and `listing_sample` as it does today. | Regression guard for the D16 implementation-plan check |

### Management inquiry (D34)

| ID | Decision | Surface / component | Current → required | Notes |
| --- | --- | --- | --- | --- |
| WEB-R13 | D34 · `LG-WEB-025` | Home hero CTA · [`Hero.tsx:1`][w-hero-1] | “Get Your Property Rented” → **Contact Us About Property Management** | The link target stays the management inquiry, on Home or `/contact`. |
| WEB-R14 | D34 · `LG-WEB-025` | Inquiry section CTA, mobile · [`InquirySection.tsx:31`][w-section-31] | “Request an Assessment” → **Contact Us About Property Management** | Wrap at 320 px. Do not truncate or abbreviate. |
| WEB-R15 | D34 · `LG-WEB-007` | Any other control that opens the management inquiry form, such as a header CTA | → **Contact Us About Property Management** | General “Contact Us” navigation is not covered (see OQ-3). Inventory: **verify in the website repo**. |
| WEB-R16 | D34 · `LG-WEB-025` | Shared form submit, `kind=general` · [`InquiryForm.tsx:228`][w-form-228] | “Get Started” → **Send Inquiry** | Uses the same label as WEB-R11 |

### Inquiry outcome, both kinds (D34, D16)

| ID | Decision | Surface / component | Current → required | Notes |
| --- | --- | --- | --- | --- |
| WEB-R17 | D34 · `LG-WEB-031` | Success heading · [`InquirySuccessModal.tsx:82`][w-modal-82], [`InquiryForm.tsx:185`][w-form-185], [`:363`][w-form-363] | “Message sent” → **Inquiry Received** | Applies to accepted general and property inquiries. Move focus to the heading or announce it, as the modal does today. |
| WEB-R18 | D34 · `LG-WEB-031` | Success body and duplicate · [`InquirySuccessModal.tsx:87`][w-modal-87], [`:91`][w-modal-91] | “Your message has been received”, “Thanks — your request is on its way” → body text names the submission an **inquiry**. An acknowledged repeat (`duplicate`) also shows **Inquiry Received**, with its own body text (currently “We already received this inquiry”). | Exact body sentences: see OQ-5 |
| WEB-R19 | D34 | Error states · [`InquiryForm.tsx:23`][w-form-23], [`:197`][w-form-197] | No **Inquiry Received** appears on `invalid`, `bad_request`, `not_configured` or `delivery_failed`. The form keeps the entered values. A retry reuses the same `client_submission_id`. | Behavior guard. Error wording: see OQ-4. |

### Listings and sample data (D32, D39)

| ID | Decision | Surface / component | Current → required | Notes |
| --- | --- | --- | --- | --- |
| WEB-R20 | D32 · `LG-WEB-011` | Primary navigation, header, mobile menu and footer if present · [`site.ts:50`][w-site-50] | “Current Listings” → **Rental Listings** | The route stays `/current-listings`. |
| WEB-R21 | D32 · `LG-WEB-011` | Listings index heading, document title and SEO title · [`current-listings/(index)/page.tsx:22`][w-index-22], [`ListingsHero.tsx:15`][w-lhero-15] | “Current listings” / “Explore rentals” → **Rental Listings** | Applies wherever the catalog is named |
| WEB-R22 | D32 · `LG-WEB-011` | CTAs that link to the catalog · [`InquirySection.tsx:40`][w-section-40] | “Browse Current Listings” / “View Current Listings” → “Browse Rental Listings” / “View Rental Listings” | Replace only the catalog name and keep the verb. Inventory: **verify in the website repo**. |
| WEB-R23 | D32 · `LG-WEB-013` | Sample badge, card and detail · [`SampleBadge.tsx:6`][w-badge-6], [`:22`][w-badge-22], [`[id]/page.tsx:46`][w-detail-46] | “Sample listing” → **Sample Listing** | Title Case. Every sample appears with the badge on both the card and the detail page. Sample detail pages stay `noindex`. |
| WEB-R24 | D32 · `LG-WEB-013` | Publication claims · [`source.ts:88`][w-source-88], [`:118`][w-source-118] | Copy that calls listings available, live or current appears only for the live catalog (`website_listings`), not for sample mode. | Sample-mode supporting text: see OQ-7. |
| WEB-R25 | D39 · `LG-WEB-012`, `LG-WEB-023` | Listing entity labels and the property type filter · [`search.ts:48`][w-search-48], [`ListingsHero.tsx:16`][w-lhero-16], [`ListingSearchForm.tsx:215`][w-sform-215] | Where the site labels the published item as an entity (breadcrumb, section label, badge), use **Rental Listing** or **Rental Listings**. Keep the option labels “Apartment”, “Townhome” and “Single-family home”. | “home” stays acceptable in renter-facing prose and in the approved **Ask About This Home**. If the site labels `unit_label`, use **Unit**. Use **Shared Area**, never “Common area”, if it ever appears. Neither is known on the site: **verify in the website repo**. |

### Brand and role names (D35, D02)

| ID | Decision | Surface / component | Current → required | Notes |
| --- | --- | --- | --- | --- |
| WEB-R26 | D35 · `LG-UI-001` | Header brand, `site.name` and metadata · [`site.ts:24`][w-site-24], [`layout.tsx:1`][w-layout-1] | Any “LG”, “LG Portal” or “LG Maintenance Portal” in visible copy or metadata → **Landlord Gopher** | Leave the full organization name in place. Its formal-context use is OQ-2. |
| WEB-R27 | D02 | Any visible copy that names the role | “Property owner(s)” or “Owner(s)” → **Landlord(s)** | The pinned evidence records no occurrence: **verify in the website repo**. Exclude legal text on the privacy page and non-role uses. |

### Cross-cutting

| ID | Decision | Surface / component | Requirement | Notes |
| --- | --- | --- | --- | --- |
| WEB-R28 | All above | Every surface listed | Use the same label at 320, 390 and 430 px and at 1280 px. Text wraps without truncation or horizontal scroll, and the page has no width-specific abbreviations. | [Nomenclature standards](NOMENCLATURE_STANDARDS.md#navigation-and-labels): use the full approved label at both widths. |
| WEB-R29 | All above | Every control listed | The accessible name equals the visible text. Icon-only controls keep their existing names. | Meets WCAG 2.5.3, Label in Name |

## Acceptance criteria

**Sign in**

- **AC1** · Given the site on desktop at 1280 px, when the header renders, then exactly one sign-in link appears in the header and its visible text and accessible name are both exactly `Sign in`, with a lowercase “i”.
- **AC2** · Given widths of 320, 390 and 430 px, when the mobile menu is opened, then the sign-in entry reads exactly `Sign in` and works by keyboard and touch.
- **AC3** · Given the footer at any width, when both audience links render, then each reads exactly `Sign in`, each has visible audience context beside it rather than inside the link, and the context is programmatically associated with its link.
- **AC4** · Given `NEXT_PUBLIC_PORTAL_URL` is configured, when the staff link is activated in the footer or chooser, then the browser opens the portal with `intent=staff`, the portal card reads “Landlord Gopher Team sign-in”, and after an approved administrator signs in they land on `/dashboard`. An approved maintenance technician lands on `/maintenance`.
- **AC5** · Given the portal is configured, when the tenant link is activated, then the portal opens with `intent=tenant`, the card reads “Tenant sign-in”, and an approved tenant lands on `/home`.
- **AC6** · Given the portal is configured, when the general header link is activated, then the portal opens on its existing target, the card reads “Sign in to your portal” unless the existing link carries an intent, and each role lands on its role home.
- **AC7** · Given `NEXT_PUBLIC_PORTAL_URL` is not set, when `/login` and the header, footer and mobile sign-in links are used, then the unconfigured fallback renders as before with `Sign in` wording, no link points to an empty or missing URL, and no page shows “Login”.
- **AC8** · Given any sign-in link, when its URL is inspected, then it never contains `as=` and contains only the `intent` values `staff` or `tenant` it carried before.

**Listing inquiry**

- **AC9** · Given a live listing detail page, when the inquiry card renders, then it offers one control named exactly `Ask About This Home`, and “Request a tour”, “Ask a question”, “Interested in this home?” and “Send your request” do not appear.
- **AC10** · Given the listing inquiry form is open, when it renders, then the submit button reads exactly `Send Inquiry` and the form identifies the listing it concerns.
- **AC11** · Given a valid listing inquiry, when it is submitted, then the request body has the same fields and values as before the change, including `kind: "property"`, `listing_id`, `listing_label`, `listing_sample` and a `client_submission_id`. The success heading reads exactly `Inquiry Received`.
- **AC12** · Given a sample listing, when an inquiry is submitted from it, then `listing_sample` is `true` as before and the confirmation does not imply the home is available.

**Management inquiry**

- **AC13** · Given Home at all four widths, when the hero and inquiry section render, then every control that opens the management inquiry reads exactly `Contact Us About Property Management`, wraps without truncation, and leads where it led before.
- **AC14** · Given the management form, when it renders, then the submit button reads exactly `Send Inquiry`. When a valid inquiry is accepted, the heading reads exactly `Inquiry Received` and the body calls it an inquiry, not a message or request.
- **AC15** · Given a submission the server acknowledges as a duplicate, when the response arrives, then the heading reads `Inquiry Received` and the body states that the inquiry was already received. No second row is created.
- **AC16** · Given the API returns `invalid`, `bad_request`, `not_configured` or `delivery_failed`, when the response arrives, then `Inquiry Received` does not appear, an error is shown and announced, the entered values remain, and a retry sends the same `client_submission_id`.

**Listings, brand and roles**

- **AC17** · Given the header, mobile menu, footer and listings index, when they render, then the catalog is named `Rental Listings` in navigation, the heading, the document title and the catalog CTAs, while the URL stays `/current-listings` and portal links to `/current-listings/<source_id>` still open the matching listing.
- **AC18** · Given sample mode, which happens when there is no configured or publishable live catalog, when the index and a detail page render, then every sample card and detail page shows a badge reading exactly `Sample Listing` and no copy calls the samples current or live.
- **AC19** · Given the property type filter, when its options render, then they read “Apartment”, “Townhome” and “Single-family home” and submit the same `type` values as before.
- **AC20** · Given any page, when the document title, metadata and header brand are inspected, then the product is named `Landlord Gopher` and no “LG Portal” or “LG Maintenance Portal” appears.

**Retired terms and contracts**

- **AC21** · Given the surfaces listed in this story at 320, 390, 430 and 1280 px, when the rendered text and accessible names are scanned case-sensitively, then none of these appear: “Portal Login”, “Staff Login”, “Tenant Login”, “Login”, “Sign In”, “Request a tour”, “Ask a question”, “Interested in this home?”, “Send your request”, “Ask about this home” as a button label, “Get Your Property Rented”, “Request an Assessment”, “Get Started” as a submit label, “Message sent”, “Current Listings”, “Sample listing”, “LG Portal” and “LG Maintenance Portal”. “Property owner” and “Owner” appear only outside role-naming copy.
- **AC22** · Given the change set, when it is reviewed, then form field `name` attributes, the inquiry payload schema, analytics event names and parameters, route paths and query parameter names and values are unchanged. Any exception is listed in the PR and approved under an open question.

## Open questions (not covered by an approved decision)

Each recommendation is a proposal and needs owner approval before it becomes a requirement. Until then, keep the current string.

| # | Dictionary ID / source | Current text | Question | Recommended wording |
| --- | --- | --- | --- | --- |
| OQ-1 | D33 (audience context) | “Staff”, “Tenant” inside the link text | What context text appears beside the two footer and chooser links? | “Landlord Gopher Team” beside the staff link, matching D01 and the portal’s “Landlord Gopher Team sign-in”, and “Tenants” beside the tenant link. Decide whether landlords get their own `intent=landlord` link, which the portal supports, or keep using the general link. |
| OQ-2 | `LG-WEB-001` · [`site.ts:24`][w-site-24], [`privacy/page.tsx:36`][w-privacy-36] | “Landlord Gopher Investor Concierge Services” | Where should the full organization name appear? | Use the full name in formal contexts only (privacy policy, legal notices, copyright line) and **Landlord Gopher** elsewhere. Owner confirmation is required. |
| OQ-3 | `LG-WEB-007` · [`site.ts:51`][w-site-51], [`SiteHeader.tsx:97`][w-header-97] | “Contact Us” (general navigation) | Does general navigation keep “Contact Us” when it opens the management form? | Keep **Contact Us** for general navigation. Use **Contact Us About Property Management** only on controls that open the management inquiry. |
| OQ-4 | `LG-WEB-032` · [`InquiryForm.tsx:23`][w-form-23], [`:197`][w-form-197], [`api/inquiry/route.ts:1`][w-api-1] | “Couldn’t send your inquiry”; “Online inquiries aren’t connected yet”; “your message was not sent” | Error heading and text for each failure reason | Heading **Couldn’t send your inquiry**, with a reason line for each state. Replace “message” with “inquiry”. |
| OQ-5 | `LG-WEB-031` (body) · [`InquirySuccessModal.tsx:87`][w-modal-87], [`:91`][w-modal-91] | “Your message has been received”; “Thanks — your request is on its way”; “We already received this inquiry” | Exact body sentences under **Inquiry Received** | Accepted: “We received your inquiry.” Duplicate: keep “We already received this inquiry.” State a response time only if operations can meet it. |
| OQ-6 | D16 analytics · [`ListingInquiryCard.tsx`][w-card-28] | Separate tour and question buttons | Do the two buttons emit different analytics events or parameters? If so, what happens to them after the merge? | Keep the event name and parameters of the surviving control. Retiring the other event is an analytics change that needs its own approval. **Verify in the website repo**. |
| OQ-7 | `LG-WEB-013` supporting text · [`SampleBadge.tsx:22`][w-badge-22] | “Design preview”, “sample properties”, “sample homes” | Supporting sentence shown with sample data | “These are sample listings. No homes are listed right now.” |
| OQ-8 | `LG-WEB-027`–`030` · [`InquiryForm.tsx:246`][w-form-246], [`:262`][w-form-262], [`:274`][w-form-274], [`:290`][w-form-290], [`:305`][w-form-305], [`:317`][w-form-317], [`:331`][w-form-331] | “First name”, “Last name”, “Phone number”, “Email”, “How did you hear about us?”, “What would you like to know?”, “What should we know about your property or portfolio?” | Field labels and casing. The dictionary proposes sentence case, while the [standards](NOMENCLATURE_STANDARDS.md#navigation-and-labels) call for Title Case on form labels. | Labels: First Name, Last Name, Phone Number, Email Address. Questions: “How did you hear about us?”. Prompts: “What would you like to know?” for listings and “Tell us about your property” for management. Only the visible labels change. Field names and values do not. |
| OQ-9 | `LG-WEB-014`, `LG-WEB-015` · [`(index)/page.tsx:35`][w-index-35], [`:36`][w-index-36] | “No listings are posted right now”; “No homes match your search” | Empty-state wording | “No rental listings right now”; “No listings match your search” |
| OQ-10 | `LG-WEB-016`–`024` · [`ListingSearchForm.tsx`][w-sform-215], [`ListingSort.tsx:33`][w-sort-33] | “Search”, “Max rent”, “Square feet”, “Sort by”, and others | Search and filter labels | Follow the dictionary proposals (Search Listings, Clear Filters, Maximum Monthly Rent, Minimum Bathrooms, Minimum Size (sq ft), Sort by Rent). Filter semantics stay unchanged. |
| OQ-11 | `LG-UI-007`, `LG-UI-012` · [`SiteHeader.tsx:46`][w-header-46], [`(index)/error.tsx:1`][w-error-1] | “Open menu”; retry | Menu button name and retry label | **Open Navigation Menu**; **Try Again** |
| OQ-12 | `LG-WEB-033` · [`SiteFooter.tsx:73`][w-footer-73] | “Privacy” (footer), “Privacy Policy” | Footer link and page name | **Privacy Policy**, pending policy review |

## Test notes

**Manual (product reviewer)**

1. Run a deployment with the portal configured and another without it. In each, check the header, mobile menu, footer and `/login` at 320, 390, 430 and 1280 px.
2. Use synthetic staging accounts only. Follow each sign-in link and record the portal subtitle and landing path for an administrator, a maintenance technician, a tenant and a landlord, plus a pending account, which should stay on the gate.
3. On Home and Contact, submit one management inquiry and one listing inquiry from a live listing and from a sample listing. Then resubmit with the same submission to trigger a duplicate. Force each failure reason and confirm a retry works.
4. Check with a screen reader and keyboard: the link names, the audience context announcement, focus on success and error, and that duplicate “Sign in” links are distinguishable by their context.
5. Run a 200% text zoom pass on the longest label, **Contact Us About Property Management**.

**Automated (suggested, in the website repo)**

- Playwright, at each width: `getByRole('link', { name: 'Sign in', exact: true })` returns the expected count per region. Assert each `href` and its `intent` value, and assert that no `as=` appears.
- Playwright, with the API stubbed: return `ok`, `duplicate`, `invalid`, `bad_request`, `not_configured` and `delivery_failed`. Assert the heading text, the error announcement, that entered values are kept, and that the retry `client_submission_id` equals the first.
- Payload snapshot: capture the inquiry request body for each kind before and after the change and assert the two are equal.
- Analytics snapshot: record emitted event names and parameters across the inquiry flows before and after, and assert they are equal, apart from any OQ-6 decision.
- Retired-term check: run a case-sensitive scan of the source and rendered text for the AC21 list, limited to the listed components, with explicit exceptions for legal text.
- Unit test: catalog links and portal deep links still resolve `/current-listings/<source_id>`.
- On the portal side, `tests/unit/safe-redirect.test.ts` already covers the intent labels and landing defaults this story depends on.

## Dependencies

- **Portal** · Branch `claude/youthful-wright-rlge81` ships the portal side: the intent subtitles, Landlord in sign-up Requested Access, and Rental Listings in the administrator views. It does not change the accepted parameters or routes, so the website can release before or after it. Run the cross-site checks (AC4–AC6) against a portal build that includes the branch.
- **Configuration** · The website needs `NEXT_PUBLIC_PORTAL_URL` and the portal needs `VITE_MARKETING_SITE_URL`. Production hostnames and the deployed website revision are unverified.
- **Owner decisions** · OQ-1 blocks the final footer and chooser layout. WEB-R3–R5 can ship with the context text kept as plain words beside the link while OQ-1 is pending. The other open questions do not block this story.
- **Not a dependency** · D06, the approval-email promise, is portal-only and unrelated.

## Definition of done

- [ ] WEB-R1–R29 are implemented in `landlordgopherwebsite_`, and the PR cites the decision ID for each change.
- [ ] AC1–AC22 pass. Screenshots at 320, 390, 430 and 1280 px are attached for the header, mobile menu, footer, `/login` (configured and unconfigured), Home, Contact, the listings index, a live listing, a sample listing, and the success, duplicate and error states.
- [ ] Payload, analytics and route snapshots show no change, or each change is listed and approved.
- [ ] Every “verify in the website repo” item is resolved in the PR description.
- [ ] Open questions are approved and recorded in the [decision register](TERMINOLOGY_DECISION_REGISTER.md), or left as current text and noted.
- [ ] After merge, the `LG-WEB-*` locations in [`terminology-dictionary.csv`](terminology-dictionary.csv) and [`MASTER_DATA_DICTIONARY.md`](MASTER_DATA_DICTIONARY.md) are updated to the new website revision, as a portal-repo follow-up.

[Back to terminology audit](README.md)

[w-tree]: https://github.com/CharmZoned/landlordgopherwebsite_/tree/659416129d52a98259cadd9b95d19dd715fe8c3d
[w-header-46]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/SiteHeader.tsx#L46
[w-header-97]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/SiteHeader.tsx#L97
[w-header-99]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/SiteHeader.tsx#L99
[w-header-106]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/SiteHeader.tsx#L106
[w-footer-55]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/SiteFooter.tsx#L55
[w-footer-61]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/SiteFooter.tsx#L61
[w-footer-73]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/SiteFooter.tsx#L73
[w-footer-96]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/SiteFooter.tsx#L96
[w-footer-102]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/SiteFooter.tsx#L102
[w-login-8]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/app/login/page.tsx#L8
[w-login-22]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/app/login/page.tsx#L22
[w-login-33]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/app/login/page.tsx#L33
[w-login-36]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/app/login/page.tsx#L36
[w-portal-27]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/lib/portal.ts#L27
[w-card-28]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/ListingInquiryCard.tsx#L28
[w-card-40]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/ListingInquiryCard.tsx#L40
[w-card-50]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/ListingInquiryCard.tsx#L50
[w-card-54]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/ListingInquiryCard.tsx#L54
[w-form-23]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L23
[w-form-185]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L185
[w-form-197]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L197
[w-form-228]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L228
[w-form-246]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L246
[w-form-262]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L262
[w-form-274]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L274
[w-form-290]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L290
[w-form-305]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L305
[w-form-317]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L317
[w-form-331]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L331
[w-form-363]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquiryForm.tsx#L363
[w-modal-82]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquirySuccessModal.tsx#L82
[w-modal-87]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquirySuccessModal.tsx#L87
[w-modal-91]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquirySuccessModal.tsx#L91
[w-hero-1]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/Hero.tsx#L1
[w-section-31]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquirySection.tsx#L31
[w-section-40]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/InquirySection.tsx#L40
[w-site-24]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/content/site.ts#L24
[w-site-50]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/content/site.ts#L50
[w-site-51]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/content/site.ts#L51
[w-layout-1]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/app/layout.tsx#L1
[w-privacy-36]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/app/privacy/page.tsx#L36
[w-lhero-15]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/ListingsHero.tsx#L15
[w-lhero-16]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/ListingsHero.tsx#L16
[w-index-22]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/app/current-listings/%28index%29/page.tsx#L22
[w-index-35]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/app/current-listings/%28index%29/page.tsx#L35
[w-index-36]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/app/current-listings/%28index%29/page.tsx#L36
[w-error-1]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/app/current-listings/%28index%29/error.tsx#L1
[w-detail-46]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/app/current-listings/%5Bid%5D/page.tsx#L46
[w-badge-6]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/SampleBadge.tsx#L6
[w-badge-22]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/SampleBadge.tsx#L22
[w-source-88]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/lib/listings/source.ts#L88
[w-source-118]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/lib/listings/source.ts#L118
[w-search-48]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/lib/listings/search.ts#L48
[w-sform-215]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/ListingSearchForm.tsx#L215
[w-sort-33]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/components/listings/ListingSort.tsx#L33
[w-api-1]: https://github.com/CharmZoned/landlordgopherwebsite_/blob/659416129d52a98259cadd9b95d19dd715fe8c3d/src/app/api/inquiry/route.ts#L1
