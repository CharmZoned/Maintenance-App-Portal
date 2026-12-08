import { supabase } from './supabase'

const SETTING_KEY = 'maintenance_workflow_v2_enabled'

/**
 * Server switch for Ticket workflow v2.
 * Prefer Settings row; if a probe mutation returns FEATURE_OFF, treat as disabled.
 */
export async function isV2Enabled(): Promise<{
  enabled: boolean
  source: 'settings' | 'probe' | 'unknown'
  detail?: string
}> {
  const { data, error } = await supabase
    .from('Settings')
    .select('value')
    .eq('key', SETTING_KEY)
    .maybeSingle()

  if (!error && data) {
    const raw = (data as { value?: string | null }).value
    return {
      enabled: String(raw).toLowerCase() === 'true',
      source: 'settings',
      detail: raw ?? undefined,
    }
  }

  // Probe: call a cheap read; FEATURE_OFF only appears on mutations.
  // If Settings is unreadable, leave unknown so UI can still show read models.
  if (error) {
    return {
      enabled: false,
      source: 'unknown',
      detail: error.message,
    }
  }

  return { enabled: false, source: 'settings', detail: 'missing' }
}

/** True when an RPC error hint/message indicates the server switch is off. */
export function isFeatureOffError(err: Error | null | undefined): boolean {
  if (!err) return false
  return /FEATURE_OFF/i.test(err.message)
}
