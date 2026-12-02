/**
 * Typed Supabase client for notification tables/RPCs (Agent A names).
 * Keep call sites on this export so a missing RPC fails typecheck.
 */
import { isMissingBackend } from "./notification-contract";

export { supabase as notificationBackend } from "./supabase";

const missingRelations = new Set<string>();

/** True after a table/RPC 404'd as not deployed; skip further calls this session. */
export function notificationRelationUnavailable(name: string): boolean {
  return missingRelations.has(name);
}

/** Remember a missing-schema error so the next load does not 404 again. */
export function markNotificationRelationMissing(
  name: string,
  error: { code?: string; message?: string } | null | undefined,
): boolean {
  if (!isMissingBackend(error)) return false;
  missingRelations.add(name);
  return true;
}

/** Test-only. */
export function resetNotificationBackendAvailability(): void {
  missingRelations.clear();
}
