/**
 * Build-time feature flags. A flag is on only when its env var is exactly
 * "true" (case-insensitive); anything else, including unset, is off, so an
 * unfinished workflow can never appear by accident.
 *
 *   VITE_FEATURE_WORKER_SELF_CLAIM — technicians see Job offers and can Claim
 *   and Release jobs. Off at launch: admins assign work directly (audit UX-06).
 *
 *   VITE_FEATURE_MAINTENANCE_V2 — maintenance workflow v2 screens (offers,
 *   landlord approval, who-acts-next banner). Off: the request page makes no
 *   workflow calls and every request keeps the legacy UI. On: a request the
 *   server reports as v2 gets the v2 cards; v1 requests are unchanged.
 */

export type FeatureFlags = {
  workerSelfClaim: boolean;
  maintenanceV2: boolean;
};

export type FeatureFlagEnv = {
  VITE_FEATURE_WORKER_SELF_CLAIM?: string;
  VITE_FEATURE_MAINTENANCE_V2?: string;
};

function isOn(raw: string | undefined): boolean {
  return raw?.trim().toLowerCase() === "true";
}

export function resolveFeatureFlags(env: FeatureFlagEnv): FeatureFlags {
  return {
    workerSelfClaim: isOn(env.VITE_FEATURE_WORKER_SELF_CLAIM),
    maintenanceV2: isOn(env.VITE_FEATURE_MAINTENANCE_V2),
  };
}

// `import.meta.env` is Vite's; outside Vite (Playwright specs importing shared modules
// under plain Node) it is undefined, and every flag is off.
export const FEATURES: FeatureFlags = resolveFeatureFlags(import.meta.env ?? {});
