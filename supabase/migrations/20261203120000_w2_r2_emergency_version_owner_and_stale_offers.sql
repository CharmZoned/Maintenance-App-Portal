-- Wave 2 independent review, round 2 (PR #122), rebased on Cursor's round 3
-- (20261203110600_w2_review_round3_fixes). Cursor's round 3 already fixed, and
-- this file keeps: materiality against the landlord-approved anchor
-- (workflow.landlord_approved_version_id, v2_materiality_baseline,
-- v2_is_material(..., p_baseline_is_emergency)), the emergency cap, worker
-- consent for any change order that changes the worker comp, the close rule,
-- and the warranty reopen's handling of a pending ratification.
--
-- Every function below is re-created from its 20261203110600 body (or, for
-- v2_close_open_versions, 20261203100100) with only these additions:
--
-- Minor 3 (emergency version). v2_close_open_versions does not supersede an
--    emergency version whose ratification is pending, and the "one open
--    version" index lets it sit beside one other open version (a final cost,
--    a warranty, a re-offer). mr_ratify_emergency approves it, keeps
--    current_price_version_id on the other open version, and sends a final
--    written meanwhile to the owner whether or not the emergency version was
--    still open (Cursor only did so when it had been superseded).
-- v2_do_reopen. Cursor approves the $0 warranty version on every reopen,
--    which replaces the approved price with $0. The plan (20261203100300
--    header) keeps the approved price; the warranty version is approved, and
--    becomes the landlord anchor, only when no approved price remains (the
--    job ran on an emergency that was never ratified). Cursor's withdrawal of
--    the pending ratification and the clearing of emergency_* are kept.
-- Minor 2 (former owner). mr_landlord_decide and mr_ratify_emergency: a
--    landlord who does not own the property now gets P0002 before the row
--    lock (Cursor: SUPERSEDED for the former owner, which reveals a request
--    they can no longer see). The current owner holding a former owner's
--    approval still gets Cursor's SUPERSEDED.
-- Minor 7 (stale change-order offers). private.v2_close_stale_co_offers
--    closes live offers on change-order versions that no longer wait on the
--    worker (expired past expires_at, else withdrawn). Called from
--    mr_decide_change_order, mr_landlord_decide (reject),
--    mr_mark_work_complete and mr_verify_and_close (which also withdraws any
--    change order still proposed / admin_accepted).

-- ── Index: the emergency version beside one other open version ─────

DROP INDEX IF EXISTS public.price_versions_one_open;
CREATE UNIQUE INDEX price_versions_one_open
  ON public."MaintenancePriceVersions" (request_id)
  WHERE status IN ('draft', 'proposed') AND kind <> 'emergency';
CREATE UNIQUE INDEX IF NOT EXISTS price_versions_one_open_emergency
  ON public."MaintenancePriceVersions" (request_id)
  WHERE status IN ('draft', 'proposed') AND kind = 'emergency';

-- ── Minor 3: keep the emergency version awaiting ratification ──────
-- Diff vs 20261203100100: the emergency version with a pending ratification
-- row is not superseded.
CREATE OR REPLACE FUNCTION private.v2_close_open_versions(p_request_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  UPDATE public."MaintenancePriceVersions" AS version
  SET status = 'superseded'
  WHERE version.request_id = p_request_id
    AND version.status IN ('draft', 'proposed')
    AND NOT (
      version.kind = 'emergency'
      AND EXISTS (
        SELECT 1 FROM public."LandlordApprovals" AS approval
        WHERE approval.price_version_id = version.id
          AND approval.status = 'emergency_pending_ratification'
      )
    );
END;
$function$;

-- ── Minor 7: close change-order offers that no longer apply ────────

-- Live (open / countered / info_requested) offers on a change-order version
-- that is no longer proposed, whose change order is no longer waiting on the
-- worker (admin_accepted), or that expired unanswered.
CREATE OR REPLACE FUNCTION private.v2_close_stale_co_offers(p_request_id bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_offer record;
  v_count integer := 0;
  v_expired boolean;
BEGIN
  FOR v_offer IN
    SELECT offer.id, offer.status, offer.expires_at
    FROM public."MaintenanceJobOffers" AS offer
    JOIN public."MaintenancePriceVersions" AS version ON version.id = offer.price_version_id
    WHERE offer.request_id = p_request_id
      AND offer.status IN ('open', 'countered', 'info_requested')
      AND version.kind = 'change_order'
      AND (
        version.status <> 'proposed'
        OR NOT EXISTS (
          SELECT 1 FROM public."MaintenanceChangeOrders" AS co
          WHERE co.request_id = p_request_id
            AND co.resulting_price_version_id = version.id
            AND co.status = 'admin_accepted'
        )
        OR (offer.status = 'open' AND offer.expires_at IS NOT NULL AND offer.expires_at <= now())
      )
    ORDER BY offer.id
    FOR UPDATE OF offer
  LOOP
    v_expired := v_offer.status = 'open' AND v_offer.expires_at IS NOT NULL AND v_offer.expires_at <= now();
    UPDATE public."MaintenanceJobOffers"
    SET status = CASE WHEN v_expired THEN 'expired' ELSE 'withdrawn' END
    WHERE id = v_offer.id;
    PERFORM private.v2_offer_event(v_offer.id, CASE WHEN v_expired THEN 'expire' ELSE 'withdraw' END, NULL, NULL, 'system');
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$function$;

-- ── v2_do_reopen (diff vs 110600: approve the warranty only when no approved price remains)
CREATE OR REPLACE FUNCTION private.v2_do_reopen(p_request_id bigint, p_key uuid)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  w public."MaintenanceRequestWorkflow";
  v_version bigint;
BEGIN
  INSERT INTO public."MaintenanceRequestWorkflow" (request_id) VALUES (p_request_id)
  ON CONFLICT (request_id) DO NOTHING;
  SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = p_request_id;

  -- Withdraw open approvals including any unratified emergency ratification,
  -- and clear the emergency window so the return visit starts clean on $0 warranty.
  PERFORM private.v2_close_approvals(p_request_id, 'withdrawn', true);
  UPDATE public."MaintenanceRequestWorkflow"
  SET emergency_version_id = NULL,
      emergency_until = NULL,
      emergency_reason = NULL,
      emergency_declared_by = NULL,
      emergency_declared_at = NULL
  WHERE request_id = p_request_id;

  UPDATE public."MaintenanceVisits" SET status = 'cancelled'
  WHERE request_id = p_request_id AND status = 'planned';

  v_version := private.v2_new_version(
    p_request_id, 'warranty', '[]'::jsonb, NULL, NULL, NULL, NULL,
    COALESCE(w.approved_price_version_id, w.current_price_version_id), NULL, NULL, p_key
  );

  -- Plan decision (20261203100300 header): the $0 warranty version does not
  -- replace the approved price. It is approved (and becomes the landlord
  -- anchor) only when no approved price remains, e.g. the job ran on an
  -- emergency that was never ratified, so the reopened job can be scheduled.
  IF (private.v2_approved_version(p_request_id)).id IS NULL THEN
    PERFORM private.v2_approve_version(p_request_id, v_version);
    UPDATE public."MaintenanceRequestWorkflow"
    SET landlord_approved_version_id = v_version
    WHERE request_id = p_request_id;
  END IF;

  PERFORM private.v2_set_stage(p_request_id, 'authorized', 'Reopened', jsonb_build_object(
    'closed_at', NULL, 'admin_closed_at', NULL, 'admin_closed_by', NULL,
    'scheduled_for', NULL, 'scheduled_end_at', NULL
  ));
  PERFORM private.v2_sync_workflow_action(p_request_id);
  RETURN v_version;
END;
$function$;

-- ── mr_decide_change_order (diff vs 110600: v2_close_stale_co_offers before v2_finish)
CREATE OR REPLACE FUNCTION public.mr_decide_change_order(
  p_change_order_id bigint,
  p_action text,
  p_lines jsonb,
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
  c_rpc constant text := 'mr_decide_change_order';
  v_payload jsonb := jsonb_build_object(
    'change_order_id', p_change_order_id, 'action', p_action, 'lines', p_lines, 'markup_bps', p_markup_bps,
    'markup_flat_cents', p_markup_flat_cents, 'override_cents', p_override_cents, 'reason', p_reason,
    'expected_version', p_expected_version);
  v_replay jsonb;
  v_co public."MaintenanceChangeOrders";
  r public."MaintenanceRequests";
  v_base public."MaintenancePriceVersions";
  v_anchor public."MaintenancePriceVersions";
  v_mode jsonb;
  v_version_id bigint;
  v_version public."MaintenancePriceVersions";
  v_material boolean;
  v_approval bigint;
  v_offer bigint;
  v_result jsonb;
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  SELECT * INTO v_co FROM public."MaintenanceChangeOrders" WHERE id = p_change_order_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Change order not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.v2_begin(v_co.request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.set_mr_v2_flow('v2_hold');

  SELECT * INTO v_co FROM public."MaintenanceChangeOrders" WHERE id = p_change_order_id FOR UPDATE;
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = v_co.request_id;

  IF v_co.status IN ('withdrawn', 'applied') THEN
    PERFORM private.v2_fail('SUPERSEDED', 'This change order is no longer open');
  ELSIF v_co.status <> 'proposed' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This change order has already been decided');
  END IF;
  IF r.work_stage NOT IN ('in_progress', 'on_hold') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This job is not under way');
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('accept', 'reject') THEN
    PERFORM private.v2_bad_input('p_action', 'Accept or reject');
  END IF;

  IF p_action = 'reject' THEN
    UPDATE public."MaintenanceChangeOrders"
    SET status = 'rejected', decided_by = auth.uid(), decided_at = now()
    WHERE id = v_co.id;
    IF r.work_stage = 'on_hold' AND r.hold_kind = 'change_order' AND NOT private.v2_change_order_pending(r.id) THEN
      IF NOT private.v2_is_authorized(r.id) THEN
        PERFORM private.v2_fail('NEEDS_APPROVAL', 'This job has no approved price, so work cannot resume');
      END IF;
      PERFORM private.set_mr_v2_flow('v2_resume');
      PERFORM private.v2_set_stage(r.id, CASE WHEN r.started_at IS NOT NULL THEN 'in_progress' ELSE 'scheduled' END,
        'Work resumed', jsonb_build_object('hold_kind', NULL, 'hold_reason', NULL, 'next_follow_up_date', NULL));
    END IF;
    v_result := jsonb_build_object('change_order_id', v_co.id);
  ELSE
    IF EXISTS (
      SELECT 1 FROM public."LandlordApprovals"
      WHERE request_id = r.id AND status = 'emergency_pending_ratification'
    ) THEN
      PERFORM private.v2_fail('INVALID_TRANSITION', 'The owner must first ratify the emergency work');
    END IF;
    IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
      PERFORM private.v2_bad_input('p_lines', 'Give the full price lines after the change');
    END IF;
    v_base := private.v2_approved_version(r.id);
    IF v_base.id IS NULL THEN
      PERFORM private.v2_fail('INVALID_TRANSITION', 'This job has no approved price to change');
    END IF;
    v_anchor := private.v2_materiality_baseline(r.id);
    IF p_markup_bps IS NULL AND p_markup_flat_cents IS NULL THEN
      v_mode := private.v2_markup_mode(v_base.id);
    ELSE
      v_mode := jsonb_build_object('bps', p_markup_bps, 'flat', p_markup_flat_cents, 'source', NULL);
    END IF;
    v_version_id := private.v2_new_version(
      r.id, 'change_order', p_lines, (v_mode ->> 'bps')::integer, (v_mode ->> 'flat')::bigint, p_override_cents,
      v_reason, v_base.id, v_base.scope_text_worker, v_base.scope_text_landlord, p_idempotency_key, v_mode ->> 'source'
    );
    SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_version_id;
    v_material := private.v2_is_material(
      v_version.landlord_price_cents,
      v_anchor.landlord_price_cents,
      false,
      COALESCE(v_anchor.kind = 'emergency', false)
    );

    UPDATE public."MaintenanceChangeOrders"
    SET status = 'admin_accepted', is_material = v_material, resulting_price_version_id = v_version_id,
        decided_by = auth.uid(), decided_at = now()
    WHERE id = v_co.id;

    -- Whenever a change order changes the worker's pay (whether admin- or
    -- worker-proposed), send an open offer and hold until the worker accepts.
    IF v_version.worker_comp_cents <> v_base.worker_comp_cents
      AND r.assigned_staff_id IS NOT NULL
    THEN
      INSERT INTO public."MaintenanceJobOffers" (
        request_id, price_version_id, staff_id, worker_amount_cents, status, expires_at, idempotency_key, created_by
      ) VALUES (
        r.id, v_version_id, r.assigned_staff_id, v_version.worker_comp_cents, 'open',
        now() + private.v2_ttl('offer', r.priority), p_idempotency_key, auth.uid()
      )
      RETURNING id INTO v_offer;
      PERFORM private.v2_offer_event(v_offer, 'offer', v_version.worker_comp_cents, v_co.scope_change);

      IF NOT (r.work_stage = 'on_hold' AND r.hold_kind = 'change_order') THEN
        PERFORM private.v2_set_stage(r.id, 'on_hold', private.v2_hold_reason('change_order'), jsonb_build_object(
          'hold_kind', 'change_order',
          'hold_reason', private.v2_hold_reason('change_order'),
          'next_follow_up_date', COALESCE(r.next_follow_up_date, current_date + 1)
        ));
      END IF;
    ELSIF v_material THEN
      v_approval := private.v2_request_approval(r.id, v_version_id, p_idempotency_key);
      IF NOT (r.work_stage = 'on_hold' AND r.hold_kind = 'change_order') THEN
        PERFORM private.v2_set_stage(r.id, 'on_hold', private.v2_hold_reason('change_order'), jsonb_build_object(
          'hold_kind', 'change_order',
          'hold_reason', private.v2_hold_reason('change_order'),
          'next_follow_up_date', COALESCE(r.next_follow_up_date, current_date + 1)
        ));
      END IF;
    ELSE
      PERFORM private.v2_approve_version(r.id, v_version_id);
      UPDATE public."MaintenanceChangeOrders" SET status = 'applied' WHERE id = v_co.id;
      IF r.work_stage = 'on_hold' AND r.hold_kind = 'change_order' AND NOT private.v2_change_order_pending(r.id) THEN
        PERFORM private.set_mr_v2_flow('v2_resume');
        PERFORM private.v2_set_stage(r.id, CASE WHEN r.started_at IS NOT NULL THEN 'in_progress' ELSE 'scheduled' END,
          'Work resumed', jsonb_build_object('hold_kind', NULL, 'hold_reason', NULL, 'next_follow_up_date', NULL));
      END IF;
    END IF;
    v_result := jsonb_build_object('change_order_id', v_co.id, 'version_id', v_version_id, 'material', v_material);
  END IF;

  PERFORM private.v2_close_stale_co_offers(r.id);

  RETURN private.v2_finish(r.id, p_expected_version, c_rpc, p_idempotency_key, v_payload, v_result,
    jsonb_build_object('event_type', 'change_order_' || p_action, 'axis', 'approval', 'from_state', r.work_stage,
                       'entity', 'MaintenanceChangeOrders', 'entity_id', v_co.id,
                       'payload', jsonb_build_object('version_id', v_version_id, 'material', v_material,
                                                     'approval_id', v_approval, 'offer_id', v_offer,
                                                     'landlord_price_cents', v_version.landlord_price_cents,
                                                     'previous_landlord_price_cents', v_base.landlord_price_cents),
                       'reason', v_reason));
END;
$function$;

-- ── mr_mark_work_complete (diff vs 110600: v2_close_stale_co_offers before completing)
CREATE OR REPLACE FUNCTION public.mr_mark_work_complete(
  p_request_id bigint,
  p_notes text,
  p_final_lines jsonb,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'mr_mark_work_complete';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'notes', p_notes, 'final_lines', p_final_lines,
                                        'expected_version', p_expected_version);
  v_replay jsonb;
  v_role text;
  r public."MaintenanceRequests";
  v_notes text := NULLIF(btrim(COALESCE(p_notes, '')), '');
  v_since timestamptz;
  v_base public."MaintenancePriceVersions";
  v_anchor public."MaintenancePriceVersions";
  v_final public."MaintenancePriceVersions";
  v_mode jsonb;
  v_final_id bigint;
  v_material boolean;
  v_approval bigint;
BEGIN
  v_role := private.v2_require_role(ARRAY['worker']);
  PERFORM private.v2_require_assigned(p_request_id, v_role);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.set_mr_v2_flow('v2_complete');
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF r.assigned_staff_id IS DISTINCT FROM private.current_staff_id() THEN
    RAISE EXCEPTION 'This job is not assigned to you' USING ERRCODE = '42501';
  END IF;

  IF r.work_stage <> 'in_progress' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only a job in progress can be completed');
  END IF;
  IF private.v2_change_order_pending(r.id) THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'A change order is waiting for a decision');
  END IF;
  IF v_notes IS NULL OR char_length(v_notes) > 2000 THEN
    PERFORM private.v2_bad_input('p_notes', 'Say what was done (at most 2000 characters)');
  END IF;
  IF private.v2_has_money_text(v_notes) THEN
    PERFORM private.v2_bad_input('p_notes', 'The tenant reads these notes; leave amounts out');
  END IF;
  IF p_final_lines IS NOT NULL THEN
    IF jsonb_typeof(p_final_lines) <> 'array' OR jsonb_array_length(p_final_lines) = 0 OR EXISTS (
      SELECT 1 FROM jsonb_array_elements(p_final_lines) AS line
      WHERE jsonb_typeof(line) <> 'object'
         OR COALESCE(line ->> 'kind', '') NOT IN ('labor', 'trip', 'materials', 'pass_through')
    ) THEN
      PERFORM private.v2_bad_input('p_final_lines', 'Final cost lines are labor, trip, materials or pass-through');
    END IF;
    BEGIN
      PERFORM private.compute_maintenance_price(p_final_lines, 0, NULL, NULL, 0, 10000);
    EXCEPTION WHEN invalid_parameter_value THEN
      PERFORM private.v2_bad_input('p_final_lines', SQLERRM);
    END;
  END IF;

  SELECT GREATEST(
    COALESCE(private.work_photo_since(r.id), '-infinity'::timestamptz),
    COALESCE((SELECT max(visit.created_at) FROM public."MaintenanceVisits" AS visit
               WHERE visit.request_id = r.id AND visit.status IN ('planned', 'done')), '-infinity'::timestamptz)
  ) INTO v_since;
  IF NOT EXISTS (
    SELECT 1
    FROM public."MaintenanceRequestPhotos" AS photo
    WHERE photo.maintenance_request_id = r.id
      AND photo.uploaded_by_role = 'maintenance'::public.app_role
      AND photo.uploaded_by_user_id = auth.uid()
      AND photo.created_at > v_since
      AND private.maintenance_photo_stored(photo.storage_path)
  ) THEN
    RAISE EXCEPTION 'Add at least one photo of the finished work before completing this job'
      USING ERRCODE = 'P0001';
  END IF;

  v_base := private.v2_baseline_version(r.id);
  v_anchor := private.v2_materiality_baseline(r.id);
  IF p_final_lines IS NOT NULL AND v_base.id IS NOT NULL
    AND private.v2_lines_key(p_final_lines) IS DISTINCT FROM private.v2_lines_key(private.v2_version_lines(v_base.id))
  THEN
    v_mode := private.v2_markup_mode(v_base.id);
    v_final_id := private.v2_new_version(
      r.id, 'final', p_final_lines, (v_mode ->> 'bps')::integer, (v_mode ->> 'flat')::bigint, NULL, NULL,
      v_base.id, v_base.scope_text_worker, v_base.scope_text_landlord, p_idempotency_key, v_mode ->> 'source'
    );
    SELECT * INTO v_final FROM public."MaintenancePriceVersions" WHERE id = v_final_id;
    v_material := private.v2_is_material(
      v_final.landlord_price_cents,
      v_anchor.landlord_price_cents,
      false,
      COALESCE(v_anchor.kind = 'emergency', false)
    );
    IF v_material AND NOT EXISTS (
      SELECT 1 FROM public."LandlordApprovals"
      WHERE request_id = r.id AND status = 'emergency_pending_ratification'
    ) THEN
      v_approval := private.v2_request_approval(r.id, v_final_id, p_idempotency_key);
    END IF;
  END IF;

  PERFORM private.v2_close_stale_co_offers(r.id);

  UPDATE public."MaintenanceVisits" SET status = 'done' WHERE request_id = r.id AND status = 'planned';
  PERFORM private.v2_set_stage(r.id, 'work_completed', 'Work completed', jsonb_build_object(
    'resolution_notes', v_notes, 'closed_at', GREATEST(now(), COALESCE(r.started_at, r.created_at))
  ));

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'work_completed', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('final_version_id', v_final_id, 'final_material', v_material,
                                                     'approval_id', v_approval,
                                                     'final_landlord_price_cents', v_final.landlord_price_cents,
                                                     'final_worker_comp_cents', v_final.worker_comp_cents)));
END;
$function$;

-- ── mr_verify_and_close (diff vs 110600: withdraw waiting change orders; close stale CO offers)
CREATE OR REPLACE FUNCTION public.mr_verify_and_close(
  p_request_id bigint,
  p_note text,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'mr_verify_and_close';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'note', p_note,
                                        'expected_version', p_expected_version);
  v_replay jsonb;
  r public."MaintenanceRequests";
  v_final public."MaintenancePriceVersions";
  v_anchor public."MaintenancePriceVersions";
  v_approval public."LandlordApprovals";
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.set_mr_v2_flow('v2_close');
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;

  IF r.work_stage <> 'work_completed' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only completed work can be verified and closed');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."LandlordApprovals"
    WHERE request_id = r.id AND status = 'emergency_pending_ratification'
  ) THEN
    PERFORM private.v2_fail('NEEDS_APPROVAL', 'The owner must ratify the emergency work before closing');
  END IF;

  SELECT * INTO v_final FROM public."MaintenancePriceVersions"
  WHERE request_id = r.id AND kind = 'final' AND status = 'proposed'
  ORDER BY id DESC LIMIT 1;
  IF v_final.id IS NOT NULL THEN
    SELECT * INTO v_approval FROM public."LandlordApprovals"
    WHERE price_version_id = v_final.id ORDER BY id DESC LIMIT 1;
    IF v_approval.id IS NOT NULL THEN
      IF v_approval.status NOT IN ('approved', 'ratified') THEN
        PERFORM private.v2_fail('NEEDS_APPROVAL', 'The owner must approve the final cost first');
      END IF;
    ELSE
      v_anchor := private.v2_materiality_baseline(r.id);
      IF private.v2_is_material(
        v_final.landlord_price_cents,
        v_anchor.landlord_price_cents,
        false,
        COALESCE(v_anchor.kind = 'emergency', false)
      ) THEN
        PERFORM private.v2_fail('NEEDS_APPROVAL', 'The owner must approve the final cost first');
      END IF;
    END IF;
    PERFORM private.v2_approve_version(r.id, v_final.id);
  END IF;

  -- Prices are locked: nothing stays open on a closed job.
  UPDATE public."MaintenanceChangeOrders" SET status = 'withdrawn'
  WHERE request_id = r.id AND status IN ('proposed', 'admin_accepted');
  PERFORM private.v2_close_open_versions(r.id);
  PERFORM private.v2_close_stale_co_offers(r.id);

  PERFORM private.v2_set_stage(r.id, 'closed', 'Verified and closed',
    jsonb_build_object('admin_closed_at', now(), 'admin_closed_by', auth.uid()));

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'closed', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('final_version_id', v_final.id), 'reason', p_note));
END;
$function$;

-- ── mr_landlord_decide (diff vs 110600: P0002 pre-check for a non-owner; stale CO offers on reject)
CREATE OR REPLACE FUNCTION public.mr_landlord_decide(
  p_approval_id bigint,
  p_decision text,
  p_note text,
  p_target_cents bigint,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'mr_landlord_decide';
  v_payload jsonb := jsonb_build_object('approval_id', p_approval_id, 'decision', p_decision, 'note', p_note,
                                        'target_cents', p_target_cents, 'expected_version', p_expected_version);
  v_replay jsonb;
  v_approval public."LandlordApprovals";
  v_version public."MaintenancePriceVersions";
  r public."MaintenanceRequests";
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_status text;
BEGIN
  PERFORM private.v2_require_role(ARRAY['landlord']);
  SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = p_approval_id;
  -- Review r2 minor 2: a landlord who does not own the property now (a
  -- former owner after a sale, or a stranger) gets P0002 before the row lock,
  -- like any request they cannot see. The current owner holding a former
  -- owner's approval gets SUPERSEDED below.
  IF NOT FOUND
    OR v_approval.status = 'not_requested'
    OR NOT private.landlord_owns_request(v_approval.request_id)
  THEN
    RAISE EXCEPTION 'Approval not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.v2_begin(v_approval.request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.set_mr_v2_flow(CASE WHEN p_decision = 'approve' THEN 'v2_accept' ELSE 'v2_offer' END);

  SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = p_approval_id FOR UPDATE;
  SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_approval.price_version_id;
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = v_approval.request_id;

  IF v_approval.landlord_id IS DISTINCT FROM private.v2_request_landlord(r.id)
    OR v_approval.landlord_id IS DISTINCT FROM private.current_landlord_id()
    OR NOT private.landlord_owns_request(r.id)
  THEN
    PERFORM private.v2_fail('SUPERSEDED', 'Ownership of this property has changed; the office must send a new approval');
  END IF;
  IF v_approval.status IN ('superseded', 'withdrawn', 'expired') THEN
    PERFORM private.v2_fail('SUPERSEDED', 'This approval request has been replaced');
  ELSIF v_approval.status NOT IN ('pending', 'info_requested') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This approval request has already been answered');
  END IF;
  IF v_approval.expires_at IS NOT NULL AND v_approval.expires_at <= now() THEN
    PERFORM private.v2_fail('SUPERSEDED', 'This approval request has expired');
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject', 'ask', 'reconsider') THEN
    PERFORM private.v2_bad_input('p_decision', 'Approve, reject, ask or reconsider');
  END IF;
  IF NOT (
    (v_version.kind = 'change_order' AND r.work_stage = 'on_hold')
    OR (v_version.kind = 'final' AND r.work_stage = 'work_completed')
    OR (v_version.kind NOT IN ('change_order', 'final') AND r.work_stage = 'reviewing')
  ) THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This approval request no longer applies');
  END IF;
  IF char_length(COALESCE(v_note, '')) > 2000 THEN
    PERFORM private.v2_bad_input('p_note', 'At most 2000 characters');
  END IF;

  IF p_decision = 'approve' THEN
    PERFORM private.v2_apply_approval(v_approval.id, v_note);
  ELSIF p_decision = 'reject' THEN
    UPDATE public."LandlordApprovals"
    SET status = 'rejected', responded_by = auth.uid(), responded_at = now(), response_note = v_note
    WHERE id = v_approval.id;
    UPDATE public."MaintenancePriceVersions" SET status = 'rejected'
    WHERE id = v_version.id AND status = 'proposed';
    UPDATE public."MaintenanceChangeOrders" SET status = 'withdrawn'
    WHERE request_id = r.id AND resulting_price_version_id = v_version.id AND status = 'admin_accepted';
    PERFORM private.v2_close_stale_co_offers(r.id);
  ELSIF p_decision = 'ask' THEN
    IF v_note IS NULL THEN
      PERFORM private.v2_bad_input('p_note', 'Write your question');
    END IF;
    UPDATE public."LandlordApprovals"
    SET status = 'info_requested', responded_by = auth.uid(), responded_at = now(), response_note = v_note
    WHERE id = v_approval.id;
    PERFORM private.v2_post_office(auth.uid(), v_note, r.id);
  ELSE
    IF p_target_cents IS NULL OR p_target_cents < 0 OR p_target_cents > 100000000000 THEN
      PERFORM private.v2_bad_input('p_target_cents', 'Enter the price you would approve');
    END IF;
    IF v_note IS NULL THEN
      PERFORM private.v2_bad_input('p_note', 'Say why');
    END IF;
    UPDATE public."LandlordApprovals"
    SET status = 'reconsideration_requested', responded_by = auth.uid(), responded_at = now(),
        response_note = v_note, reconsider_target_cents = p_target_cents
    WHERE id = v_approval.id;
    PERFORM private.v2_post_office(auth.uid(), v_note, r.id);
  END IF;

  SELECT status INTO v_status FROM public."LandlordApprovals" WHERE id = v_approval.id;
  RETURN private.v2_finish(r.id, p_expected_version, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('approval_id', v_approval.id, 'status', v_status),
    jsonb_build_object('event_type', 'landlord_' || p_decision, 'axis', 'approval', 'from_state', r.work_stage,
                       'entity', 'LandlordApprovals', 'entity_id', v_approval.id,
                       'payload', jsonb_build_object('version_id', v_version.id, 'target_cents', p_target_cents,
                                                     'landlord_price_cents', v_approval.landlord_price_cents),
                       'reason', v_note));
END;
$function$;

-- ── mr_ratify_emergency (diff vs 110600: P0002 pre-check for a non-owner; emergency version kept open; final sent either way)
CREATE OR REPLACE FUNCTION public.mr_ratify_emergency(
  p_approval_id bigint,
  p_decision text,
  p_note text,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'mr_ratify_emergency';
  v_payload jsonb := jsonb_build_object('approval_id', p_approval_id, 'decision', p_decision, 'note', p_note,
                                        'expected_version', p_expected_version);
  v_replay jsonb;
  v_approval public."LandlordApprovals";
  v_version public."MaintenancePriceVersions";
  v_final public."MaintenancePriceVersions";
  v_open bigint;
  r public."MaintenanceRequests";
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_status text;
BEGIN
  PERFORM private.v2_require_role(ARRAY['landlord']);
  SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = p_approval_id;
  -- Review r2 minor 2: a landlord who does not own the property now (a
  -- former owner after a sale, or a stranger) gets P0002 before the row lock,
  -- like any request they cannot see. The current owner holding a former
  -- owner's approval gets SUPERSEDED below.
  IF NOT FOUND
    OR v_approval.status = 'not_requested'
    OR NOT private.landlord_owns_request(v_approval.request_id)
  THEN
    RAISE EXCEPTION 'Approval not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.v2_begin(v_approval.request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.set_mr_v2_flow('v2_emergency');

  SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = p_approval_id FOR UPDATE;
  SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_approval.price_version_id;
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = v_approval.request_id;

  IF v_approval.landlord_id IS DISTINCT FROM private.v2_request_landlord(r.id)
    OR v_approval.landlord_id IS DISTINCT FROM private.current_landlord_id()
    OR NOT private.landlord_owns_request(r.id)
  THEN
    PERFORM private.v2_fail('SUPERSEDED', 'Ownership of this property has changed; the office must send a new approval');
  END IF;
  IF v_approval.status IN ('superseded', 'withdrawn') THEN
    PERFORM private.v2_fail('SUPERSEDED', 'This emergency has been replaced');
  ELSIF v_approval.status <> 'emergency_pending_ratification' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'There is no emergency waiting for you');
  END IF;
  IF p_decision IS NULL OR p_decision NOT IN ('ratify', 'dispute') THEN
    PERFORM private.v2_bad_input('p_decision', 'Ratify or dispute');
  END IF;
  IF char_length(COALESCE(v_note, '')) > 2000 THEN
    PERFORM private.v2_bad_input('p_note', 'At most 2000 characters');
  END IF;

  IF p_decision = 'ratify' THEN
    UPDATE public."LandlordApprovals"
    SET status = 'ratified', responded_by = auth.uid(), responded_at = now(), response_note = v_note
    WHERE id = v_approval.id;
    IF v_version.status = 'proposed' THEN
      -- Minor 3: the emergency version stayed open beside a final cost /
      -- warranty / re-offer written meanwhile (v2_close_open_versions keeps
      -- it); approving it keeps the current pointer on that other version.
      SELECT id INTO v_open FROM public."MaintenancePriceVersions"
      WHERE request_id = r.id AND status IN ('draft', 'proposed') AND id <> v_version.id
      ORDER BY id DESC LIMIT 1;
      PERFORM private.v2_approve_version(r.id, v_version.id);
      IF v_open IS NOT NULL THEN
        UPDATE public."MaintenanceRequestWorkflow"
        SET current_price_version_id = v_open
        WHERE request_id = r.id;
      END IF;
    END IF;
    UPDATE public."MaintenanceRequestWorkflow"
    SET landlord_approved_version_id = v_version.id
    WHERE request_id = r.id;

    -- A final cost written while the ratification was pending goes to the
    -- owner when material (against the emergency baseline: always), whether
    -- or not the emergency version was still open.
    SELECT * INTO v_final FROM public."MaintenancePriceVersions"
    WHERE request_id = r.id AND kind = 'final' AND status = 'proposed'
    ORDER BY id DESC LIMIT 1;
    IF v_final.id IS NOT NULL
      AND private.v2_is_material(v_final.landlord_price_cents, v_version.landlord_price_cents, false, true)
      AND NOT EXISTS (SELECT 1 FROM public."LandlordApprovals" WHERE price_version_id = v_final.id)
    THEN
      PERFORM private.v2_request_approval(r.id, v_final.id, p_idempotency_key);
    END IF;
  ELSE
    IF v_note IS NULL THEN
      PERFORM private.v2_bad_input('p_note', 'Say why you are disputing this');
    END IF;
    UPDATE public."LandlordApprovals"
    SET status = 'disputed', responded_by = auth.uid(), responded_at = now(), response_note = v_note
    WHERE id = v_approval.id;
    PERFORM private.v2_post_office(auth.uid(), v_note, r.id);
  END IF;

  SELECT status INTO v_status FROM public."LandlordApprovals" WHERE id = v_approval.id;
  RETURN private.v2_finish(r.id, p_expected_version, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('approval_id', v_approval.id, 'status', v_status),
    jsonb_build_object('event_type', 'emergency_' || p_decision, 'axis', 'approval', 'from_state', r.work_stage,
                       'entity', 'LandlordApprovals', 'entity_id', v_approval.id,
                       'payload', jsonb_build_object('version_id', v_version.id,
                                                     'landlord_price_cents', v_approval.landlord_price_cents),
                       'reason', v_note));
END;
$function$;

REVOKE ALL ON FUNCTION private.v2_close_stale_co_offers(bigint) FROM public, anon, authenticated;
COMMENT ON FUNCTION private.v2_close_stale_co_offers(bigint) IS
  'W2 review r2 (minor 7): closes live offers on change-order versions that no longer wait on the worker (version not proposed, change order not admin_accepted, or expired): expired past expires_at, else withdrawn.';
