/**
 * Typed wrappers for Ticket lifecycle SECURITY DEFINER RPCs.
 * Contract: ../docs/plans/replit-ticket-ui-contract.md
 * Signatures: ../docs/plans/maintenance-workflow-v2-rpc-contract.md
 *
 * Every mutation sends p_expected_version + p_idempotency_key.
 * On success, refetch getRequestWorkflow for display.
 */

import { supabase } from './supabase'

export type Json = string | number | boolean | null | { [key: string]: Json | undefined } | Json[]

export type MutationEnvelope = {
  request_id: number
  row_version: number
  work_stage: string
  result: Json
}

export type QuoteLine = {
  kind: string
  description: string
  amount_cents: number
  markup_applies?: boolean
}

export type MutationBase = {
  expectedVersion: number
  idempotencyKey?: string
}

function newIdempotencyKey(provided?: string): string {
  return provided ?? crypto.randomUUID()
}

async function rpc<T = Json>(
  name: string,
  args: Record<string, unknown>,
): Promise<{ data: T | null; error: Error | null }> {
  const { data, error } = await supabase.rpc(name, args)
  if (error) {
    return { data: null, error: new Error(error.message + (error.hint ? ` [${error.hint}]` : '')) }
  }
  return { data: data as T, error: null }
}

/** Read model — any entitled party. */
export async function getRequestWorkflow(id: number) {
  return rpc<Json>('get_request_workflow', { p_request_id: id })
}

/** Normalize UI priority to RPC title-case (Low|Normal|High|Urgent). */
export function toRpcPriority(priority: string): string {
  const trimmed = priority.trim()
  if (!trimmed) return trimmed
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1).toLowerCase()
}

/** Admin triage + priority (non-admins never set priority). */
export async function mrTriage(
  requestId: number,
  priority: string,
  category: string,
  { expectedVersion, idempotencyKey }: MutationBase,
) {
  return rpc<MutationEnvelope>('mr_triage', {
    p_request_id: requestId,
    p_priority: toRpcPriority(priority),
    p_category: category,
    p_expected_version: expectedVersion,
    p_idempotency_key: newIdempotencyKey(idempotencyKey),
  })
}

/** Admin offers a technician for the Amendment 1 quote path (workflow.offered_staff_id). */
export async function mrOfferTechnician(
  requestId: number,
  staffId: number,
  { expectedVersion, idempotencyKey }: MutationBase,
) {
  return rpc<MutationEnvelope>('mr_offer_technician', {
    p_request_id: requestId,
    p_staff_id: staffId,
    p_expected_version: expectedVersion,
    p_idempotency_key: newIdempotencyKey(idempotencyKey),
  })
}

/** Technician submits quote lines + notes + media ids. */
export async function mrTechnicianSubmitQuote(
  requestId: number,
  lines: QuoteLine[],
  note: string,
  photoIds: number[],
  scopeText: string,
  { expectedVersion, idempotencyKey }: MutationBase,
) {
  return rpc<MutationEnvelope>('mr_technician_submit_quote', {
    p_request_id: requestId,
    p_lines: lines,
    p_note: note,
    p_photo_ids: photoIds,
    p_scope_text: scopeText,
    p_expected_version: expectedVersion,
    p_idempotency_key: newIdempotencyKey(idempotencyKey),
  })
}

/** Admin approve/reject technician compensation. */
export async function mrAdminApproveTechQuote(
  requestId: number,
  versionId: number,
  decision: 'approve' | 'reject',
  reason: string,
  { expectedVersion, idempotencyKey }: MutationBase,
) {
  return rpc<MutationEnvelope>('mr_admin_approve_tech_quote', {
    p_request_id: requestId,
    p_version_id: versionId,
    p_decision: decision,
    p_reason: reason,
    p_expected_version: expectedVersion,
    p_idempotency_key: newIdempotencyKey(idempotencyKey),
  })
}

/** Admin packages landlord quote — admin sets margin (markup_bps). */
export async function mrAdminPackageLandlordQuote(
  requestId: number,
  versionId: number,
  opts: {
    markupBps: number | null
    markupFlatCents?: number | null
    landlordOverrideCents?: number | null
    note?: string
    scopeLandlord?: string
    expiresAt?: string | null
  },
  { expectedVersion, idempotencyKey }: MutationBase,
) {
  return rpc<MutationEnvelope>('mr_admin_package_landlord_quote', {
    p_request_id: requestId,
    p_version_id: versionId,
    p_markup_bps: opts.markupBps,
    p_markup_flat_cents: opts.markupFlatCents ?? null,
    p_landlord_override_cents: opts.landlordOverrideCents ?? null,
    p_note: opts.note ?? null,
    p_scope_landlord: opts.scopeLandlord ?? null,
    p_expires_at: opts.expiresAt ?? null,
    p_expected_version: expectedVersion,
    p_idempotency_key: newIdempotencyKey(idempotencyKey),
  })
}

export type LandlordUiDecision = 'approve' | 'reject' | 'ask' | 'reconsider'

/** Map UI shorthand to mr_landlord_decide SQL tokens. */
export function toRpcLandlordDecision(
  decision: LandlordUiDecision,
): 'approve' | 'reject' | 'info_requested' | 'reconsideration_requested' {
  switch (decision) {
    case 'ask':
      return 'info_requested'
    case 'reconsider':
      return 'reconsideration_requested'
    default:
      return decision
  }
}

/** Landlord approve / reject / ask / reconsider. */
export async function mrLandlordDecide(
  approvalId: number,
  decision: LandlordUiDecision,
  note: string | null,
  targetCents: number | null,
  { expectedVersion, idempotencyKey }: MutationBase,
) {
  return rpc<MutationEnvelope>('mr_landlord_decide', {
    p_approval_id: approvalId,
    p_decision: toRpcLandlordDecision(decision),
    p_note: note,
    p_target_cents: targetCents,
    p_expected_version: expectedVersion,
    p_idempotency_key: newIdempotencyKey(idempotencyKey),
  })
}

/** Admin schedule visit window. */
export async function mrScheduleVisit(
  requestId: number,
  windowStart: string,
  windowEnd: string,
  { expectedVersion, idempotencyKey }: MutationBase,
) {
  return rpc<MutationEnvelope>('mr_schedule_visit', {
    p_request_id: requestId,
    p_window_start: windowStart,
    p_window_end: windowEnd,
    p_expected_version: expectedVersion,
    p_idempotency_key: newIdempotencyKey(idempotencyKey),
  })
}

/** Worker or admin starts work. */
export async function mrStartWork(
  requestId: number,
  { expectedVersion, idempotencyKey }: MutationBase,
) {
  return rpc<MutationEnvelope>('mr_start_work', {
    p_request_id: requestId,
    p_expected_version: expectedVersion,
    p_idempotency_key: newIdempotencyKey(idempotencyKey),
  })
}

/** Hold work (parts | access | other). */
export async function mrHold(
  requestId: number,
  holdKind: 'parts' | 'access' | 'other',
  note: string,
  followUp: string | null,
  { expectedVersion, idempotencyKey }: MutationBase,
) {
  return rpc<MutationEnvelope>('mr_hold', {
    p_request_id: requestId,
    p_hold_kind: holdKind,
    p_note: note,
    p_follow_up: followUp,
    p_expected_version: expectedVersion,
    p_idempotency_key: newIdempotencyKey(idempotencyKey),
  })
}

/** Resume from hold. */
export async function mrResume(
  requestId: number,
  { expectedVersion, idempotencyKey }: MutationBase,
) {
  return rpc<MutationEnvelope>('mr_resume', {
    p_request_id: requestId,
    p_expected_version: expectedVersion,
    p_idempotency_key: newIdempotencyKey(idempotencyKey),
  })
}

/** Worker marks work complete. */
export async function mrMarkWorkComplete(
  requestId: number,
  notes: string,
  finalLines: QuoteLine[] | null,
  { expectedVersion, idempotencyKey }: MutationBase,
) {
  return rpc<MutationEnvelope>('mr_mark_work_complete', {
    p_request_id: requestId,
    p_notes: notes,
    p_final_lines: finalLines,
    p_expected_version: expectedVersion,
    p_idempotency_key: newIdempotencyKey(idempotencyKey),
  })
}

/** Admin verify completion and close. */
export async function mrVerifyAndClose(
  requestId: number,
  note: string,
  { expectedVersion, idempotencyKey }: MutationBase,
) {
  return rpc<MutationEnvelope>('mr_verify_and_close', {
    p_request_id: requestId,
    p_note: note,
    p_expected_version: expectedVersion,
    p_idempotency_key: newIdempotencyKey(idempotencyKey),
  })
}

/**
 * Ticket chat send with audience selection.
 * Server audiences: office | office_tenant | office_landlord | office_tenant_landlord |
 * office_worker | office_all_ops. Idempotency only (no row_version on comments).
 */
export async function mrTicketChatSend(
  requestId: number,
  audience: string,
  body: string,
  { idempotencyKey }: Pick<MutationBase, 'idempotencyKey'> & { expectedVersion?: number },
) {
  return rpc<Json>('mr_ticket_chat_send', {
    p_request_id: requestId,
    p_audience: audience,
    p_body: body,
    p_idempotency_key: newIdempotencyKey(idempotencyKey),
  })
}

/**
 * Create ticket via mr_create_request when present, else PostgREST insert.
 * Never send priority from non-admin clients.
 */
export async function createTicket(input: {
  title: string
  description: string
  category?: string
  unitId?: number | null
  propertyId?: number | null
  clientSubmissionId?: string
}) {
  const submissionId = input.clientSubmissionId ?? crypto.randomUUID()

  const viaRpc = await rpc<Json>('mr_create_request', {
    p_title: input.title,
    p_description: input.description,
    p_category: input.category ?? null,
    p_unit_id: input.unitId ?? null,
    p_property_id: input.propertyId ?? null,
    p_client_submission_id: submissionId,
  })

  if (!viaRpc.error) return viaRpc

  // Fallback: PostgREST insert (no priority column from client)
  const { data, error } = await supabase
    .from('MaintenanceRequests')
    .insert({
      title: input.title,
      description: input.description,
      category: input.category ?? null,
      unit_id: input.unitId ?? null,
      property_id: input.propertyId ?? null,
      client_submission_id: submissionId,
    })
    .select('id')
    .single()

  if (error) return { data: null, error: new Error(error.message) }
  return { data: data as Json, error: null }
}
