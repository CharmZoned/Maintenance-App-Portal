import type { Property } from "@/types";

/**
 * Search on the admin Properties page (client review, Dec 2026): one box that
 * matches the property's address, its landlord's name, or a current tenant's
 * name. Pure, so the matching is unit-tested without rendering.
 */

/** The search text lives in the URL as `?q=` (like `?owner=`), so Back restores it. */
export const SEARCH_PARAM = "q";

export function parseSearchParam(search: string): string {
  return new URLSearchParams(search).get(SEARCH_PARAM) ?? "";
}

/** `search` with `?q=` set (or removed when blank), other params kept. */
export function withSearchParam(search: string, query: string): string {
  const params = new URLSearchParams(search);
  if (query.trim()) params.set(SEARCH_PARAM, query);
  else params.delete(SEARCH_PARAM);
  const next = params.toString();
  return next ? `?${next}` : "";
}

/** Case-insensitive; every word must appear somewhere (address, landlord, or a tenant). */
export function propertyMatchesSearch(
  property: Pick<Property, "name" | "address" | "city" | "state" | "zip">,
  ownerName: string,
  tenantNames: readonly string[],
  query: string,
): boolean {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const haystack = [
    property.name,
    property.address,
    property.city,
    property.state,
    property.zip,
    ownerName,
    ...tenantNames,
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}
