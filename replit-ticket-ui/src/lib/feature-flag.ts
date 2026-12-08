import { supabase } from './supabase'

/**
 * Server switch for Ticket workflow v2.
 * Settings is admin-only RLS — use SECURITY DEFINER read for all roles.
 */
export async function isV2Enabled(): Promise<{
  enabled: boolean
  source: 'rpc' | 'unknown'
  detail?: string
}> {
  const { data, error } = await supabase.rpc('get_maintenance_workflow_v2_enabled')

  if (!error && typeof data === 'boolean') {
    return {
      enabled: data,
      source: 'rpc',
      detail: data ? 'true' : 'false',
    }
  }

  return {
    enabled: false,
    source: 'unknown',
    detail: error?.message ?? 'unavailable',
  }
}

/** True when an RPC error hint/message indicates the server switch is off. */
export function isFeatureOffError(err: Error | null | undefined): boolean {
  if (!err) return false
  return /FEATURE_OFF/i.test(err.message)
}
