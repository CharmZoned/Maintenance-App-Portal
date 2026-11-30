/**
 * Small FE gates for property-document mutate actions.
 *
 * Kept tiny and shared so LP-B1 / LP-B2 edits to `use-app-state` stay
 * conflict-aware (prefer helpers over duplicating role checks inline).
 *
 * RLS / RPCs remain the source of truth; these only stop the landlord/tenant
 * shells from calling staff-only paths by accident.
 */

export type DocumentActorFlags = {
  isAdmin?: boolean;
  isLandlord?: boolean;
  isTenant?: boolean;
};

/** Admin (office) or landlord sharing on own properties. Tenants use their RPC path separately. */
export function canUploadPropertyDocument(flags: DocumentActorFlags): boolean {
  return Boolean(flags.isAdmin || flags.isLandlord);
}

/** Admin-only: widen/narrow staff | landlord | tenant after upload. */
export function canChangePropertyDocumentVisibility(flags: DocumentActorFlags): boolean {
  return Boolean(flags.isAdmin);
}

/**
 * Admin manages any document. Landlords may delete their own uploads only
 * (RLS); the FE still routes delete through the same helper so tenants stay blocked.
 */
export function canDeletePropertyDocument(flags: DocumentActorFlags): boolean {
  return Boolean(flags.isAdmin || flags.isLandlord);
}
