-- Wave 2 independent review, round 2 (PR #122), minor 5: re-price the
-- landlord side without a worker step (plan §4 / §14 "absorb";
-- docs/plans/maintenance-workflow-v2-rpc-contract.md amendment 2).
--
-- public.mr_admin_reprice(p_request_id, p_markup_bps, p_markup_flat_cents,
--                         p_override_cents, p_reason, p_expected_version,
--                         p_idempotency_key)
--
-- Admin only, in review, when the worker has accepted the current version
-- and the owner's approval of it is rejected, info_requested,
-- reconsideration_requested or expired, or still pending but past its
-- expiry or addressed to a former owner (a sale; see 20261203120100). It
-- writes a 'reconsideration' version with the SAME lines (so the same worker
-- comp) and the given markup (a percentage, a flat amount, or, when both are
-- NULL, the current version's markup mode) and optional landlord-price
-- override, moves the worker's accepted offer onto it (the old row
-- superseded, a new 'accepted' row for the same worker and amount, no offer
-- event: the worker is not asked anything), and asks the current owner to
-- approve it (v2_request_approval; any open approval superseded). No new
-- offer is made.
--
-- Errors: 42501 not an approved admin; P0002 no such request; FEATURE_OFF;
-- NOT_V2; SUPERSEDED (row_version); INVALID_TRANSITION (not in review, no
-- accepted offer on the current version, or no landlord response to absorb;
-- an emergency ratification still pending); 22023 (p_markup_bps with
-- p_markup_flat_cents, a bad amount, p_reason over 2000 characters).
-- Result: {version_id, approval_id}.

CREATE OR REPLACE FUNCTION public.mr_admin_reprice(
  p_request_id bigint,
  p_markup_bps integer,
  p_markup_flat_cents bigint,
  p_override_cents bigint,
  p_reason text,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'mr_admin_reprice';
  v_payload jsonb := jsonb_build_object(
    'request_id', p_request_id, 'markup_bps', p_markup_bps, 'markup_flat_cents', p_markup_flat_cents,
    'override_cents', p_override_cents, 'reason', p_reason, 'expected_version', p_expected_version);
  v_replay jsonb;
  r public."MaintenanceRequests";
  w public."MaintenanceRequestWorkflow";
  v_current public."MaintenancePriceVersions";
  v_version public."MaintenancePriceVersions";
  v_offer public."MaintenanceJobOffers";
  v_approval public."LandlordApprovals";
  v_owner bigint;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_mode jsonb;
  v_version_id bigint;
  v_new_offer bigint;
  v_new_approval bigint;
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.set_mr_v2_flow('v2_offer');
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = p_request_id;

  IF r.work_stage <> 'reviewing' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only a price under review can be re-priced');
  END IF;
  IF char_length(COALESCE(v_reason, '')) > 2000 THEN
    PERFORM private.v2_bad_input('p_reason', 'At most 2000 characters');
  END IF;
  IF p_override_cents IS NOT NULL AND (p_override_cents < 0 OR p_override_cents > 100000000000) THEN
    PERFORM private.v2_bad_input('p_override_cents', 'Amount out of range');
  END IF;
  IF p_markup_flat_cents IS NOT NULL AND (p_markup_flat_cents < 0 OR p_markup_flat_cents > 100000000000) THEN
    PERFORM private.v2_bad_input('p_markup_flat_cents', 'Amount out of range');
  END IF;
  IF p_markup_bps IS NOT NULL AND p_markup_flat_cents IS NOT NULL THEN
    PERFORM private.v2_bad_input('p_markup_bps', 'Give a markup percentage or a flat markup, not both');
  END IF;
  IF p_markup_bps IS NOT NULL AND (p_markup_bps < 0 OR p_markup_bps > 10000) THEN
    PERFORM private.v2_bad_input('p_markup_bps', 'The markup is between 0% and 100%');
  END IF;

  SELECT * INTO v_current FROM public."MaintenancePriceVersions" WHERE id = w.current_price_version_id;
  SELECT * INTO v_offer FROM public."MaintenanceJobOffers"
  WHERE request_id = r.id AND price_version_id = v_current.id AND status = 'accepted'
  ORDER BY id DESC LIMIT 1
  FOR UPDATE;
  IF v_current.id IS NULL OR v_offer.id IS NULL THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'The worker has not accepted the current price');
  END IF;

  SELECT * INTO v_approval FROM public."LandlordApprovals"
  WHERE request_id = r.id AND price_version_id = v_current.id
  ORDER BY id DESC LIMIT 1
  FOR UPDATE;
  v_owner := private.v2_request_landlord(r.id);
  IF NOT (
    v_approval.status IN ('rejected', 'info_requested', 'reconsideration_requested', 'expired')
    OR (
      v_approval.status = 'pending'
      AND (
        (v_approval.expires_at IS NOT NULL AND v_approval.expires_at <= now())
        OR v_approval.landlord_id IS DISTINCT FROM v_owner
      )
    )
  ) THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'There is no landlord response to re-price');
  END IF;

  IF p_markup_bps IS NULL AND p_markup_flat_cents IS NULL THEN
    v_mode := private.v2_markup_mode(v_current.id);
  ELSE
    v_mode := jsonb_build_object('bps', p_markup_bps, 'flat', p_markup_flat_cents, 'source', NULL);
  END IF;
  v_version_id := private.v2_new_version(
    r.id, 'reconsideration', private.v2_version_lines(v_current.id),
    (v_mode ->> 'bps')::integer, (v_mode ->> 'flat')::bigint, p_override_cents, v_reason,
    v_current.id, v_current.scope_text_worker, v_current.scope_text_landlord, p_idempotency_key, v_mode ->> 'source'
  );
  SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_version_id;
  IF v_version.worker_comp_cents IS DISTINCT FROM v_current.worker_comp_cents THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'A re-price keeps the worker''s amount');
  END IF;

  -- The worker's acceptance carries over: same worker, same amount.
  UPDATE public."MaintenanceJobOffers" SET status = 'superseded' WHERE id = v_offer.id;
  INSERT INTO public."MaintenanceJobOffers" (
    request_id, price_version_id, staff_id, worker_amount_cents, status, expires_at, responded_at,
    idempotency_key, created_by
  ) VALUES (
    r.id, v_version_id, v_offer.staff_id, v_offer.worker_amount_cents, 'accepted', v_offer.expires_at, now(),
    p_idempotency_key, auth.uid()
  )
  RETURNING id INTO v_new_offer;

  v_new_approval := private.v2_request_approval(r.id, v_version_id, p_idempotency_key);

  RETURN private.v2_finish(r.id, p_expected_version, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('version_id', v_version_id, 'approval_id', v_new_approval),
    jsonb_build_object('event_type', 'landlord_repriced', 'axis', 'approval', 'from_state', r.work_stage,
                       'entity', 'MaintenancePriceVersions', 'entity_id', v_version_id,
                       'payload', jsonb_build_object('version_id', v_version_id,
                                                     'previous_version_id', v_current.id,
                                                     'previous_approval_id', v_approval.id,
                                                     'previous_approval_status', v_approval.status,
                                                     'approval_id', v_new_approval,
                                                     'offer_id', v_new_offer,
                                                     'worker_comp_cents', v_version.worker_comp_cents,
                                                     'landlord_price_cents', v_version.landlord_price_cents,
                                                     'previous_landlord_price_cents', v_current.landlord_price_cents),
                       'reason', v_reason));
END;
$function$;

REVOKE ALL ON FUNCTION public.mr_admin_reprice(bigint, integer, bigint, bigint, text, integer, uuid)
  FROM public, anon, service_role;
GRANT EXECUTE ON FUNCTION public.mr_admin_reprice(bigint, integer, bigint, bigint, text, integer, uuid)
  TO authenticated;

COMMENT ON FUNCTION public.mr_admin_reprice(bigint, integer, bigint, bigint, text, integer, uuid) IS
  'W2 contract amendment 2: admin re-prices the landlord side only (same lines and worker comp, new markup / override) after the owner rejected, asked, asked to reconsider or let the approval expire (or the property changed hands); the worker''s acceptance carries over and the current owner is asked again. No new offer.';
