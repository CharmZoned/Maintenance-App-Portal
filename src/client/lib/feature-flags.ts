/**
 * Build-time feature flags. A flag is on only when its env var is exactly
 * "true" (case-insensitive); anything else, including unset, is off, so an
 * unfinished workflow can never appear by accident.
 *
 *   VITE_FEATURE_WORKER_SELF_CLAIM — technicians see Job offers and can Claim
 *   and Release jobs. Off at launch: admins assign work directly (audit UX-06).
 *
 *   VITE_FEATURE_STAFF_WORK_PROFILE — technicians can edit their work phone
 *   (Staff.phone, via update_staff_profile) in Account settings. Turn on only
 *   where the staff schema release (Staff.phone / services / active and the
 *   current update_staff_profile) is deployed. Production lacks it today.
 */

export type FeatureFlags = {
  workerSelfClaim: boolean;
  staffWorkProfile: boolean;
};

export type FeatureFlagEnv = {
  VITE_FEATURE_WORKER_SELF_CLAIM?: string;
  VITE_FEATURE_STAFF_WORK_PROFILE?: string;
};

function isOn(raw: string | undefined): boolean {
  return raw?.trim().toLowerCase() === "true";
}

export function resolveFeatureFlags(env: FeatureFlagEnv): FeatureFlags {
  return {
    workerSelfClaim: isOn(env.VITE_FEATURE_WORKER_SELF_CLAIM),
    staffWorkProfile: isOn(env.VITE_FEATURE_STAFF_WORK_PROFILE),
  };
}

export const FEATURES: FeatureFlags = resolveFeatureFlags(import.meta.env);
