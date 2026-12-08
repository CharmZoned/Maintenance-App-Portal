import type { WorkOrderStatus } from "@/types";
import { PRIORITY_OPTIONS, statusOptions } from "@/lib/request-status";
import { centsToDollars, parseMoneyToCents, toCents } from "@/lib/money";

/**
 * Status and priority LABELS come from `@/lib/request-status` (the one shared
 * mapping). This module keeps photo / price helpers and the picker option lists
 * built from that mapping. Stored values are unchanged.
 */

/** Priority picker options — DB 'urgent' reads "Emergency" (never "Urgent"). */
export const PRIORITIES = PRIORITY_OPTIONS;

/** Admin status picker: all five stored values, shared labels (New … Completed). */
export const ADMIN_STATUSES: { value: WorkOrderStatus; label: string }[] = statusOptions();

/** Cap shared by create / edit / media upload file pickers (matches DB trigger). */
export const MAX_MAINTENANCE_PHOTOS = 5;

/**
 * Exact text the server raises (require_worker_price_for_assignment migration).
 * Matched, never shown: do not reword it here without changing the migration.
 */
export const WORKER_PRICE_REQUIRED_SERVER_ERROR = "Add a worker price before assigning this request.";

/** What the office sees for that refusal (terminology D12: "Technician Pay"). */
export const WORKER_PRICE_REQUIRED = "Add technician pay before assigning this request.";

/**
 * The DB keeps two caps of MAX_MAINTENANCE_PHOTOS per request: photos uploaded by
 * the worker, and photos from everyone else. A tenant's photos must not use up
 * the room a worker needs for the required completion photo.
 *
 * Work photos count only for the current visit: those taken after `workSince`
 * (ms; the latest of accepted, released and last reopened, as in
 * completionPhotoSince). Older work photos stay as history, so a job reopened
 * with five photos still has room for the new proof. Mirrors
 * private.enforce_maintenance_photo_cap.
 */
export function photoSlotsLeft(
  photos: { uploaded_by_role: string | null; created_at?: string | null }[],
  uploaderIsWorker: boolean,
  workSince: number | null = null,
): number {
  const used = photos.filter((p) => {
    if ((p.uploaded_by_role === "maintenance") !== uploaderIsWorker) return false;
    if (!uploaderIsWorker || workSince == null) return true;
    const t = p.created_at ? Date.parse(p.created_at) : NaN;
    return Number.isNaN(t) || t > workSince;
  }).length;
  return Math.max(0, MAX_MAINTENANCE_PHOTOS - used);
}

/**
 * Parse a price field into dollars. Blank means "no price". The text is read
 * exactly as integer cents by parseMoneyToCents (D8): an optional "$",
 * thousands commas and up to two decimals are fine ("$1,234.56"); negatives,
 * exponents ("1e3"), more than two decimals ("12.345") and stray text ("12abc")
 * are rejected, never silently saved as something else.
 */
export function parsePriceInput(raw: string): { ok: true; value: number | null } | { ok: false } {
  if (raw.trim() === "") return { ok: true, value: null };
  const cents = parseMoneyToCents(raw);
  return cents === null ? { ok: false } : { ok: true, value: centsToDollars(cents) };
}

/**
 * The price fields to send on save: only the ones whose value differs from what
 * is stored. An untouched field is never sent, so saving a work order cannot
 * delete a price by accident. Throws when a field holds an invalid value.
 */
export function changedPriceFields(
  fields: { workerPrice: string; landlordPrice: string },
  stored: { worker_price: number | null; landlord_price: number | null },
): { worker_price?: number | null; landlord_price?: number | null } {
  const out: { worker_price?: number | null; landlord_price?: number | null } = {};
  const worker = parsePriceInput(fields.workerPrice);
  if (!worker.ok) throw new Error("Technician pay must be a number of 0 or more, like 140 or 140.50.");
  const landlord = parsePriceInput(fields.landlordPrice);
  if (!landlord.ok) throw new Error("Landlord price must be a number of 0 or more, like 190 or 190.50.");
  // Compare in cents, so "140.50" against a stored 140.5 (or "140.50") is no change.
  if (!sameCents(worker.value, stored.worker_price)) out.worker_price = worker.value;
  if (!sameCents(landlord.value, stored.landlord_price)) out.landlord_price = landlord.value;
  return out;
}

function sameCents(a: number | null, b: number | string | null): boolean {
  if (a == null || b == null) return a == null && b == null;
  return toCents(a) === toCents(b);
}

/** Take up to `remaining` files (default full cap). Use remaining slots when adding after existing photos. */
export function takePhotoFiles(
  files: FileList | File[] | null | undefined,
  remaining: number = MAX_MAINTENANCE_PHOTOS,
): File[] {
  return Array.from(files ?? []).slice(0, Math.max(0, remaining));
}

/** Staff status dropdown — include In progress when work can start (assigned or already past Open). */
export function staffStatusOptions(canStartWork: boolean): { value: WorkOrderStatus; label: string }[] {
  return canStartWork
    ? statusOptions(["open", "in_progress", "on_hold", "closed"])
    : statusOptions(["open", "on_hold", "closed"]);
}
