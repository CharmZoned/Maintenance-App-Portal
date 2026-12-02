/**
 * Website listing publishing: shared types and the pure rules the portal needs
 * around the database's own (supabase/migrations/20261202200000_website_listing_publishing.sql).
 *
 * The eligibility rule itself lives only in `private.unit_listing_blockers`.
 * The portal reads its result (blocker messages) through
 * `list_unit_listing_status` and `unit_listing_draft_blockers`; it never
 * re-implements the rule. What lives here is presentation (which blockers mean
 * "this home can't be listed at all" vs. "details still missing"), the photo
 * file limits the bucket enforces, and the publish path the RPC expects.
 */

export type ListingPhotoBucket = "listing-drafts" | "listing-photos";

/** Website type for a property classified as Other (`Units.listing_property_type`). */
export type ListingPropertyType = "apartment" | "townhome" | "single-family";

export const LISTING_PROPERTY_TYPES: ListingPropertyType[] = ["apartment", "townhome", "single-family"];

export const LISTING_PROPERTY_TYPE_LABELS: Record<ListingPropertyType, string> = {
  apartment: "Apartment",
  townhome: "Townhome",
  "single-family": "Single-family home",
};

/** One photo in a draft, in display order (`UnitListingDrafts.photos`). */
export interface ListingDraftPhoto {
  bucket: ListingPhotoBucket;
  path: string;
  alt_text: string;
  width: number;
  height: number;
  cover: boolean;
}

/** The editable listing fields (draft columns, minus photos). */
export interface ListingFields {
  headline: string | null;
  description: string | null;
  market_rent: number | null;
  neighborhood: string | null;
  available_on: string | null;
  listing_property_type: ListingPropertyType | null;
  inquiry_email: string | null;
  inquiry_phone: string | null;
}

export interface ListingDraft extends ListingFields {
  unit_id: number;
  revision: number;
  created_at: string;
  created_by: string | null;
  photos: ListingDraftPhoto[];
}

/** A photo as published (`UnitListingPhotos`, event snapshots). */
export interface PublishedListingPhoto {
  storage_path: string;
  alt_text: string;
  width: number;
  height: number;
  sort_order: number;
}

/** What is public for a unit right now (Units listing columns + photos). */
export interface PublishedListing extends ListingFields {
  unit_id: number;
  property_id: number;
  source_id: string;
  marketed: boolean;
  photos: PublishedListingPhoto[];
}

/** One row of `list_unit_listing_status()`. */
export interface UnitListingStatus {
  unit_id: number;
  source_id: string;
  /** `Units.currently_being_marketed`. */
  marketed: boolean;
  /** Marketed and no blockers: the home is in the public feed. */
  live: boolean;
  /** Blockers on the published state. */
  blockers: string[];
  draft_revision: number | null;
  draft_created_at: string | null;
  /** Blockers on the latest draft (the published state when there is none). */
  draft_blockers: string[];
  published_revision: number | null;
  last_event_type: "published" | "taken_down" | null;
  last_event_at: string | null;
  last_event_reason: string | null;
  published_cover_path: string | null;
  draft_cover_bucket: ListingPhotoBucket | null;
  draft_cover_path: string | null;
}

export type ListingEventType = "published" | "taken_down" | "restored_to_draft";

export interface UnitListingEvent {
  id: number;
  created_at: string;
  unit_id: number;
  event_type: ListingEventType;
  draft_revision: number | null;
  actor_user_id: string | null;
  reason: string | null;
  old_rent: number | null;
  new_rent: number | null;
  snapshot: Partial<ListingFields> & { photos?: PublishedListingPhoto[] };
}

export interface PublishResult {
  source_id: string;
  event_id: number;
  already_published: boolean;
  old_rent: number | null;
  new_rent: number | null;
}

// ── Blockers ─────────────────────────────────────────────────────────

/**
 * Blockers (exact messages from `private.unit_listing_blockers`) that no
 * listing detail can fix: the home itself can't be listed right now. A unit
 * with one of these is not in the "Vacant to list" queue.
 */
const STRUCTURAL_BLOCKERS = new Set([
  "This home no longer exists",
  "Test records are never listed",
  "Mark the home vacant to list it",
  "The home is not under active management",
  "Homes in rehab cannot be listed",
  "Commercial properties cannot be listed",
  "This property type cannot be listed",
]);

export function isStructuralBlocker(blocker: string): boolean {
  return STRUCTURAL_BLOCKERS.has(blocker);
}

/** Blockers the admin can fix in the editor ("missing information"). */
export function missingInformation(blockers: readonly string[]): string[] {
  return blockers.filter((b) => !isStructuralBlocker(b));
}

// ── Photos ───────────────────────────────────────────────────────────

export const MAX_LISTING_PHOTOS = 3;
export const MAX_LISTING_PHOTO_BYTES = 10 * 1024 * 1024;
export const LISTING_PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

const EXTENSION_BY_TYPE: Record<(typeof LISTING_PHOTO_TYPES)[number], string> = {
  "image/jpeg": "jpg",
  "image/png": "png",
  "image/webp": "webp",
};

/** Why a file can't be a listing photo, or null when it can. */
export function listingPhotoFileProblem(file: { type: string; size: number }): string | null {
  if (!(LISTING_PHOTO_TYPES as readonly string[]).includes(file.type)) {
    return "Use a JPEG, PNG or WebP photo.";
  }
  if (file.size > MAX_LISTING_PHOTO_BYTES) {
    return "Photos can be up to 10 MB each.";
  }
  if (file.size === 0) return "This file is empty.";
  return null;
}

/** File extension for an accepted photo type. */
export function listingPhotoExtension(type: string): string {
  return EXTENSION_BY_TYPE[type as keyof typeof EXTENSION_BY_TYPE] ?? "jpg";
}

/**
 * Where a draft photo is published. Mirrors `private.listing_photo_publish_path`:
 * an already-public file keeps its path; a draft upload `<unitId>/<file>` is
 * copied to `<unitId>/v<revision>-<file>` in listing-photos.
 */
export function listingPhotoPublishPath(unitId: number, revision: number, photo: Pick<ListingDraftPhoto, "bucket" | "path">): string {
  if (photo.bucket === "listing-photos") return photo.path;
  const file = photo.path.split("/")[1] ?? "";
  return `${unitId}/v${revision}-${file}`;
}

/** Cover first, then the rest in the admin's order — the order the website shows. */
export function photosInPublishOrder<T extends { cover: boolean }>(photos: readonly T[]): T[] {
  const cover = photos.find((p) => p.cover);
  return cover ? [cover, ...photos.filter((p) => p !== cover)] : [...photos];
}

/** Make sure exactly one photo is the cover (the first, when none is). */
export function withOneCover<T extends { cover: boolean }>(photos: readonly T[]): T[] {
  if (photos.length === 0) return [];
  const index = Math.max(0, photos.findIndex((p) => p.cover));
  return photos.map((p, i) => ({ ...p, cover: i === index }));
}

// ── Fields ───────────────────────────────────────────────────────────

export const EMPTY_LISTING_FIELDS: ListingFields = {
  headline: null,
  description: null,
  market_rent: null,
  neighborhood: null,
  available_on: null,
  listing_property_type: null,
  inquiry_email: null,
  inquiry_phone: null,
};

function blankToNull(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  return trimmed === "" ? null : trimmed;
}

/** Trimmed fields, blanks as null — what a save stores. */
export function normalizeListingFields(fields: ListingFields): ListingFields {
  const rent = fields.market_rent;
  return {
    headline: blankToNull(fields.headline),
    description: blankToNull(fields.description),
    market_rent: rent == null || Number.isNaN(rent) ? null : Math.round(rent * 100) / 100,
    neighborhood: blankToNull(fields.neighborhood),
    available_on: blankToNull(fields.available_on),
    listing_property_type: fields.listing_property_type ?? null,
    inquiry_email: blankToNull(fields.inquiry_email),
    inquiry_phone: blankToNull(fields.inquiry_phone),
  };
}

/** Field problems the database would reject on save (length limits, rent range). */
export function listingFieldProblems(fields: ListingFields): Partial<Record<keyof ListingFields, string>> {
  const out: Partial<Record<keyof ListingFields, string>> = {};
  const f = normalizeListingFields(fields);
  if (f.headline && f.headline.length > 140) out.headline = "Keep the headline to 140 characters.";
  if (f.description && f.description.length > 5000) out.description = "Keep the description to 5,000 characters.";
  if (f.neighborhood && f.neighborhood.length > 80) out.neighborhood = "Keep the neighborhood to 80 characters.";
  if (f.market_rent != null && (f.market_rent < 0 || f.market_rent >= 1_000_000)) {
    out.market_rent = "Enter a monthly rent between $0 and $999,999.";
  }
  if (f.inquiry_email && (f.inquiry_email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.inquiry_email))) {
    out.inquiry_email = "Enter an email address like leasing@example.com.";
  }
  if (f.inquiry_phone && f.inquiry_phone.length > 40) out.inquiry_phone = "Keep the phone number to 40 characters.";
  return out;
}

/** Fields and photos of a published listing, as a starting draft (max three photos). */
export function draftFromPublished(published: PublishedListing): { fields: ListingFields; photos: ListingDraftPhoto[] } {
  const photos = [...published.photos]
    .sort((a, b) => a.sort_order - b.sort_order)
    .slice(0, MAX_LISTING_PHOTOS)
    .map((p, i) => ({
      bucket: "listing-photos" as const,
      path: p.storage_path,
      alt_text: p.alt_text,
      width: p.width,
      height: p.height,
      cover: i === 0,
    }));
  return {
    fields: normalizeListingFields({
      headline: published.headline,
      description: published.description,
      market_rent: published.market_rent,
      neighborhood: published.neighborhood,
      available_on: published.available_on,
      listing_property_type: published.listing_property_type,
      inquiry_email: published.inquiry_email,
      inquiry_phone: published.inquiry_phone,
    }),
    photos,
  };
}

/** True when two drafts would save the same thing. */
export function sameListingContent(
  a: { fields: ListingFields; photos: readonly ListingDraftPhoto[] },
  b: { fields: ListingFields; photos: readonly ListingDraftPhoto[] },
): boolean {
  return (
    JSON.stringify(normalizeListingFields(a.fields)) === JSON.stringify(normalizeListingFields(b.fields)) &&
    JSON.stringify(a.photos.map(photoKey)) === JSON.stringify(b.photos.map(photoKey))
  );
}

function photoKey(p: ListingDraftPhoto) {
  return [p.bucket, p.path, p.alt_text.trim(), p.width, p.height, p.cover];
}

/** The rent publishing would change, or null when it stays the same. */
export function rentChange(currentRent: number | null | undefined, draftRent: number | null): { from: number; to: number } | null {
  if (draftRent == null) return null;
  const from = Number(currentRent ?? 0);
  return Math.round(from * 100) === Math.round(draftRent * 100) ? null : { from, to: draftRent };
}

// ── Errors and links ─────────────────────────────────────────────────

/** Someone saved or published a newer draft since this one was loaded. */
export class ListingConflictError extends Error {
  constructor(message = "Someone else saved a newer version of this listing. Reload to see it.") {
    super(message);
    this.name = "ListingConflictError";
  }
}

/** Database error text for a stale draft revision. */
export function isListingConflictMessage(message: string): boolean {
  return /listing draft is out of date|unit_listing_drafts_unit_revision_key/i.test(message);
}

/**
 * The public page for a listing on the marketing site, or null when the site
 * origin is not configured (`VITE_MARKETING_SITE_URL`).
 */
export function marketingListingUrl(siteOrigin: string | null | undefined, sourceId: string): string | null {
  const origin = siteOrigin?.trim().replace(/\/+$/, "");
  if (!origin || !sourceId) return null;
  try {
    const url = new URL(origin);
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  } catch {
    return null;
  }
  return `${origin}/current-listings/${encodeURIComponent(sourceId)}`;
}

export const MARKETING_SITE_URL: string | null =
  (import.meta.env?.VITE_MARKETING_SITE_URL as string | undefined)?.trim() || null;
