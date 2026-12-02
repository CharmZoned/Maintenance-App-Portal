-- Review fixes (PR #122, Wave 2 review):
-- 1. Must fix (mr_propose_change_order / mr_mark_work_complete / mr_resume /
--    mr_schedule_visit): put the request on hold with hold_kind = 'change_order'
--    on EVERY change-order proposal (including admin proposals), and refuse
--    complete, resume, and schedule while v2_change_order_pending(r.id) is true.
-- 2. Must fix (mr_decide_change_order / mr_worker_respond / v2_next_action /
--    v2_change_order_pending / v2_apply_approval): when an admin-proposed
--    change order changes worker comp, leave the version 'proposed' and the job
--    on hold until the worker accepts the open change-order offer. Return
--    respond_offer from v2_next_action for that open offer. Call
--    v2_approve_version or v2_request_approval only after the worker accepts;
--    on worker decline, withdraw the change order, reject the proposed version,
--    and keep the previous approved price.
-- 3. Nice to have (v2_next_action / list_my_offers / list_my_pending_approvals /
--    mr_resume): treat expires_at <= now() on open offers and pending approvals
--    as expired on read so workers/landlords stop seeing stale actions and
--    admin_workflow_queue('needs_office') surfaces price_and_offer /
--    review_landlord_response immediately (without relying on a mutating write
--    inside a raising RPC, which Postgres would roll back).
-- 4. Nice to have: use private.set_mr_v2_flow() in all updated RPCs and bump
--    row_version before transitioning a declined offer out of live status in
--    mr_worker_respond so protect_maintenance_request() strictly requires a
--    live offer status ('open', 'countered', 'info_requested', 'accepted').

-- ── 1. v2_change_order_pending ─────────────────────────────────────

CREATE OR REPLACE FUNCTION private.v2_change_order_pending(p_request_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
      SELECT 1 FROM public."MaintenanceChangeOrders"
      WHERE request_id = p_request_id AND status = 'proposed'
    )
    OR EXISTS (
      SELECT 1
      FROM public."MaintenanceChangeOrders" AS co
      JOIN public."MaintenanceJobOffers" AS offer
        ON offer.request_id = co.request_id
       AND offer.price_version_id = co.resulting_price_version_id
      WHERE co.request_id = p_request_id
        AND co.status = 'admin_accepted'
        AND (
          offer.status = 'info_requested'
          OR (offer.status = 'open' AND (offer.expires_at IS NULL OR offer.expires_at > now()))
        )
    )
    OR EXISTS (
      SELECT 1
      FROM public."LandlordApprovals" AS approval
      JOIN public."MaintenancePriceVersions" AS version ON version.id = approval.price_version_id
      WHERE approval.request_id = p_request_id
        AND version.kind = 'change_order'
        AND (
          approval.status IN ('info_requested', 'reconsideration_requested')
          OR (approval.status = 'pending' AND (approval.expires_at IS NULL OR approval.expires_at > now()))
        )
    )
$function$;

-- ── 2. v2_next_action ──────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.v2_next_action(p_request_id bigint, p_viewer_role text)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  r public."MaintenanceRequests";
  w public."MaintenanceRequestWorkflow";
  v_offer public."MaintenanceJobOffers";
  v_co_offer public."MaintenanceJobOffers";
  v_approval public."LandlordApprovals";
  v_actor text;
  v_action text;
  v_actor2 text;
  v_action2 text;
  v_ratify boolean;
  v_terminal boolean;
  v_my text;
  v_wait text;
BEGIN
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF NOT FOUND OR r.workflow_version <> 2 THEN
    RETURN jsonb_build_object('my_action', NULL, 'waiting_on', NULL);
  END IF;
  SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = p_request_id;
  SELECT * INTO v_offer FROM public."MaintenanceJobOffers"
  WHERE request_id = p_request_id ORDER BY id DESC LIMIT 1;

  v_terminal := r.work_stage IN ('closed', 'cancelled');
  v_ratify := EXISTS (
    SELECT 1 FROM public."LandlordApprovals"
    WHERE request_id = p_request_id AND status = 'emergency_pending_ratification'
  );

  CASE r.work_stage
    WHEN 'submitted' THEN
      v_actor := 'admin'; v_action := 'triage';
    WHEN 'reviewing' THEN
      IF w.info_requested_from IS NOT NULL THEN
        v_actor := w.info_requested_from; v_action := 'answer_info';
      ELSIF v_offer.id IS NULL
        OR v_offer.status IN ('withdrawn', 'expired', 'superseded')
        OR (v_offer.status = 'open' AND v_offer.expires_at IS NOT NULL AND v_offer.expires_at <= now())
      THEN
        v_actor := 'admin'; v_action := 'price_and_offer';
      ELSIF v_offer.status = 'open' THEN
        v_actor := 'worker'; v_action := 'respond_offer';
      ELSIF v_offer.status IN ('countered', 'declined', 'info_requested') THEN
        v_actor := 'admin'; v_action := 'review_worker_response';
      ELSE
        SELECT * INTO v_approval FROM public."LandlordApprovals"
        WHERE request_id = p_request_id AND price_version_id = v_offer.price_version_id
        ORDER BY id DESC LIMIT 1;
        IF v_approval.status = 'pending'
          AND (v_approval.expires_at IS NULL OR v_approval.expires_at > now())
        THEN
          v_actor := 'landlord'; v_action := 'approve_price';
        ELSIF v_approval.status IN ('rejected', 'info_requested', 'reconsideration_requested', 'expired')
          OR (v_approval.status = 'pending' AND v_approval.expires_at IS NOT NULL AND v_approval.expires_at <= now())
        THEN
          v_actor := 'admin'; v_action := 'review_landlord_response';
        ELSE
          v_actor := 'admin'; v_action := 'price_and_offer';
        END IF;
      END IF;
    WHEN 'authorized' THEN
      v_actor := 'admin'; v_action := 'schedule_visit';
    WHEN 'scheduled' THEN
      v_actor := 'worker'; v_action := 'start_work';
    WHEN 'in_progress' THEN
      v_actor := 'worker'; v_action := 'complete_work';
    WHEN 'on_hold' THEN
      IF r.hold_kind = 'change_order' THEN
        SELECT offer.* INTO v_co_offer
        FROM public."MaintenanceChangeOrders" AS co
        JOIN public."MaintenanceJobOffers" AS offer
          ON offer.request_id = co.request_id
         AND offer.price_version_id = co.resulting_price_version_id
        WHERE co.request_id = p_request_id
          AND co.status = 'admin_accepted'
        ORDER BY co.seq DESC, offer.id DESC
        LIMIT 1;

        IF v_co_offer.status = 'open'
          AND (v_co_offer.expires_at IS NULL OR v_co_offer.expires_at > now())
        THEN
          v_actor := 'worker'; v_action := 'respond_offer';
        ELSIF v_co_offer.status = 'info_requested' THEN
          v_actor := 'admin'; v_action := 'review_worker_response';
        ELSE
          SELECT * INTO v_approval FROM public."LandlordApprovals"
          WHERE request_id = p_request_id AND status <> 'emergency_pending_ratification'
          ORDER BY id DESC LIMIT 1;
          IF v_approval.status = 'pending'
            AND (v_approval.expires_at IS NULL OR v_approval.expires_at > now())
          THEN
            v_actor := 'landlord'; v_action := 'approve_price';
          ELSIF EXISTS (
            SELECT 1 FROM public."MaintenanceChangeOrders"
            WHERE request_id = p_request_id AND status = 'proposed'
          ) THEN
            v_actor := 'admin'; v_action := 'review_change_order';
          ELSIF (
              v_approval.status IN ('rejected', 'info_requested', 'reconsideration_requested', 'expired')
              OR (v_approval.status = 'pending' AND v_approval.expires_at IS NOT NULL AND v_approval.expires_at <= now())
            )
            AND EXISTS (
              SELECT 1 FROM public."MaintenanceChangeOrders" AS co
              WHERE co.request_id = p_request_id
                AND co.resulting_price_version_id = v_approval.price_version_id
                AND NOT EXISTS (
                  SELECT 1 FROM public."MaintenanceChangeOrders" AS later_co
                  WHERE later_co.request_id = p_request_id AND later_co.id > co.id
                )
            )
          THEN
            v_actor := 'admin'; v_action := 'review_landlord_response';
          ELSE
            v_actor := 'admin'; v_action := 'resolve_hold';
          END IF;
        END IF;
      ELSE
        v_actor := 'admin'; v_action := 'resolve_hold';
        v_actor2 := 'worker'; v_action2 := 'resume_work';
      END IF;
    WHEN 'work_completed' THEN
      SELECT * INTO v_approval FROM public."LandlordApprovals"
      WHERE request_id = p_request_id AND status <> 'emergency_pending_ratification'
      ORDER BY id DESC LIMIT 1;
      IF v_approval.status = 'pending'
        AND (v_approval.expires_at IS NULL OR v_approval.expires_at > now())
      THEN
        v_actor := 'landlord'; v_action := 'approve_price';
      ELSIF (
          v_approval.status IN ('rejected', 'info_requested', 'reconsideration_requested', 'expired')
          OR (v_approval.status = 'pending' AND v_approval.expires_at IS NOT NULL AND v_approval.expires_at <= now())
        )
        AND EXISTS (
          SELECT 1 FROM public."MaintenancePriceVersions"
          WHERE id = v_approval.price_version_id AND kind = 'final' AND status = 'proposed'
        )
      THEN
        v_actor := 'admin'; v_action := 'review_landlord_response';
      ELSE
        v_actor := 'admin'; v_action := 'verify_completion';
      END IF;
    ELSE
      v_actor := NULL; v_action := NULL;
  END CASE;

  IF p_viewer_role = 'admin' THEN
    v_my := CASE WHEN v_actor = 'admin' THEN v_action WHEN v_actor2 = 'admin' THEN v_action2 END;
    v_wait := CASE WHEN v_my IS NULL AND v_actor IN ('worker', 'landlord', 'tenant') THEN v_actor END;
  ELSIF p_viewer_role = 'worker' THEN
    v_my := CASE WHEN v_actor = 'worker' THEN v_action WHEN v_actor2 = 'worker' THEN v_action2 END;
    v_wait := CASE WHEN v_my IS NULL AND NOT v_terminal THEN 'office' END;
  ELSIF p_viewer_role = 'landlord' THEN
    v_my := CASE WHEN v_ratify THEN 'ratify_emergency' WHEN v_actor = 'landlord' THEN v_action END;
    v_wait := CASE
      WHEN v_my IS NOT NULL OR v_terminal THEN NULL
      WHEN v_actor = 'worker' AND r.work_stage IN ('scheduled', 'in_progress', 'on_hold') THEN 'worker'
      ELSE 'office'
    END;
  ELSIF p_viewer_role = 'tenant' THEN
    v_my := CASE
      WHEN v_actor = 'tenant' THEN v_action
      WHEN r.work_stage = 'work_completed' AND r.tenant_fix_response IS NULL THEN 'confirm_fix'
    END;
    v_wait := CASE
      WHEN v_my IS NOT NULL OR v_terminal THEN NULL
      WHEN r.work_stage IN ('scheduled', 'in_progress') THEN 'worker'
      WHEN r.work_stage = 'on_hold' AND r.hold_kind IS DISTINCT FROM 'change_order' THEN 'worker'
      ELSE 'office'
    END;
  END IF;

  RETURN jsonb_build_object('my_action', v_my, 'waiting_on', v_wait);
END;
$function$;

-- ── 3. Read RPCs: expire open/pending rows past expires_at ─────────

CREATE OR REPLACE FUNCTION public.list_my_offers()
RETURNS jsonb[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF private.v2_viewer_role() IS DISTINCT FROM 'worker' THEN
    RAISE EXCEPTION 'Only a worker has offers' USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE((
    SELECT array_agg(
      jsonb_build_object(
        'offer_id', offer.id,
        'request_id', request.id,
        'request_number', request.request_number,
        'title', request.title,
        'category', request.category,
        'area_label', concat_ws(', ', property.property_name, property.city),
        'worker_amount_cents', offer.worker_amount_cents,
        'status', CASE
          WHEN offer.status = 'open' AND offer.expires_at IS NOT NULL AND offer.expires_at <= now()
            THEN 'expired'
          ELSE offer.status
        END,
        'expires_at', offer.expires_at,
        'priority', request.priority
      )
      ORDER BY (
        offer.status IN ('open', 'countered', 'info_requested')
        AND NOT (offer.status = 'open' AND offer.expires_at IS NOT NULL AND offer.expires_at <= now())
      ) DESC, offer.created_at DESC, offer.id DESC
    )
    FROM public."MaintenanceJobOffers" AS offer
    JOIN public."MaintenanceRequests" AS request ON request.id = offer.request_id
    LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
    LEFT JOIN public."Properties" AS property ON property.id = COALESCE(request.property_id, unit.property_id)
    WHERE offer.staff_id = private.current_staff_id()
      AND (
        (
          offer.status IN ('open', 'countered', 'info_requested')
          AND NOT (offer.status = 'open' AND offer.expires_at IS NOT NULL AND offer.expires_at <= now())
        )
        OR COALESCE(
          CASE WHEN offer.status = 'open' AND offer.expires_at <= now() THEN offer.expires_at END,
          offer.responded_at,
          offer.updated_at
        ) > now() - interval '14 days'
      )
  ), ARRAY[]::jsonb[]);
END;
$function$;

CREATE OR REPLACE FUNCTION public.list_my_pending_approvals()
RETURNS jsonb[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF private.v2_viewer_role() IS DISTINCT FROM 'landlord' THEN
    RAISE EXCEPTION 'Only an owner has approvals' USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE((
    SELECT array_agg(
      jsonb_build_object(
        'approval_id', approval.id,
        'request_id', request.id,
        'request_number', request.request_number,
        'title', request.title,
        'property_name', property.property_name,
        'unit_name', unit.unit_label,
        'landlord_price_cents', approval.landlord_price_cents,
        'kind', private.v2_approval_kind(approval.id),
        'expires_at', approval.expires_at,
        'previous_approved_cents', private.v2_previous_approved_cents(approval.id)
      )
      ORDER BY approval.expires_at NULLS LAST, approval.id
    )
    FROM public."LandlordApprovals" AS approval
    JOIN public."MaintenanceRequests" AS request ON request.id = approval.request_id
    LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
    LEFT JOIN public."Properties" AS property ON property.id = COALESCE(request.property_id, unit.property_id)
    WHERE approval.landlord_id = private.current_landlord_id()
      AND (
        approval.status = 'emergency_pending_ratification'
        OR (approval.status = 'pending' AND (approval.expires_at IS NULL OR approval.expires_at > now()))
      )
  ), ARRAY[]::jsonb[]);
END;
$function$;

-- ── 4. v2_apply_approval ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.v2_apply_approval(p_approval_id bigint, p_note text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_approval public."LandlordApprovals";
  v_version public."MaintenancePriceVersions";
  r public."MaintenanceRequests";
  v_staff bigint;
BEGIN
  SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = p_approval_id;
  SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_approval.price_version_id;
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = v_approval.request_id;

  UPDATE public."LandlordApprovals"
  SET status = 'approved', responded_by = auth.uid(), responded_at = now(), response_note = p_note
  WHERE id = p_approval_id;

  PERFORM private.v2_approve_version(r.id, v_version.id);

  IF v_version.kind = 'change_order' THEN
    UPDATE public."MaintenanceChangeOrders"
    SET status = 'applied'
    WHERE request_id = r.id AND resulting_price_version_id = v_version.id AND status = 'admin_accepted';
    IF r.work_stage = 'on_hold' AND r.hold_kind = 'change_order'
      AND NOT private.v2_change_order_pending(r.id)
    THEN
      PERFORM private.v2_set_stage(
        r.id,
        CASE WHEN r.started_at IS NOT NULL THEN 'in_progress' ELSE 'scheduled' END,
        'Work resumed',
        jsonb_build_object('hold_kind', NULL, 'hold_reason', NULL, 'next_follow_up_date', NULL)
      );
    END IF;
  ELSIF v_version.kind = 'final' THEN
    NULL;  -- ratifies the final cost; the office still verifies and closes
  ELSE
    SELECT offer.staff_id INTO v_staff
    FROM public."MaintenanceJobOffers" AS offer
    WHERE offer.request_id = r.id AND offer.price_version_id = v_version.id AND offer.status = 'accepted'
    ORDER BY offer.id DESC
    LIMIT 1;
    IF v_staff IS NULL THEN
      PERFORM private.v2_fail('INVALID_TRANSITION', 'No worker has accepted this price');
    END IF;
    PERFORM private.v2_set_stage(r.id, 'authorized', 'Ready to schedule',
      jsonb_build_object('assigned_staff_id', v_staff));
  END IF;
END;
$function$;

-- ── 5. mr_propose_change_order ─────────────────────────────────────

CREATE OR REPLACE FUNCTION public.mr_propose_change_order(
  p_request_id bigint,
  p_scope_change text,
  p_worker_delta_cents bigint,
  p_materials_delta_cents bigint,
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
  c_rpc constant text := 'mr_propose_change_order';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'scope_change', p_scope_change,
                                        'worker_delta_cents', p_worker_delta_cents,
                                        'materials_delta_cents', p_materials_delta_cents, 'reason', p_reason,
                                        'expected_version', p_expected_version);
  v_replay jsonb;
  v_role text;
  r public."MaintenanceRequests";
  v_scope text := NULLIF(btrim(COALESCE(p_scope_change, '')), '');
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_id bigint;
BEGIN
  v_role := private.v2_require_role(ARRAY['admin', 'worker']);
  PERFORM private.v2_require_assigned(p_request_id, v_role);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.set_mr_v2_flow('v2_hold');
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF v_role = 'worker' AND r.assigned_staff_id IS DISTINCT FROM private.current_staff_id() THEN
    RAISE EXCEPTION 'This job is not assigned to you' USING ERRCODE = '42501';
  END IF;

  IF r.work_stage NOT IN ('in_progress', 'on_hold') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'A change order is raised while the work is under way');
  END IF;
  IF v_scope IS NULL OR char_length(v_scope) > 2000 THEN
    PERFORM private.v2_bad_input('p_scope_change', 'Describe the change (at most 2000 characters)');
  END IF;
  IF abs(COALESCE(p_worker_delta_cents, 0)) > 100000000000 THEN
    PERFORM private.v2_bad_input('p_worker_delta_cents', 'Amount out of range');
  END IF;
  IF abs(COALESCE(p_materials_delta_cents, 0)) > 100000000000 THEN
    PERFORM private.v2_bad_input('p_materials_delta_cents', 'Amount out of range');
  END IF;
  IF char_length(COALESCE(v_reason, '')) > 2000 THEN
    PERFORM private.v2_bad_input('p_reason', 'At most 2000 characters');
  END IF;
  IF private.v2_change_order_pending(r.id) THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'A change order is already waiting for a decision');
  END IF;

  INSERT INTO public."MaintenanceChangeOrders" (
    request_id, seq, staff_id, requested_by_role, requested_by, scope_change,
    worker_delta_cents, materials_delta_cents, reason
  )
  SELECT r.id, COALESCE(max(co.seq), 0) + 1, r.assigned_staff_id,
         CASE WHEN v_role = 'admin' THEN 'admin' ELSE 'maintenance' END, auth.uid(), v_scope,
         COALESCE(p_worker_delta_cents, 0), COALESCE(p_materials_delta_cents, 0), v_reason
  FROM public."MaintenanceChangeOrders" AS co
  WHERE co.request_id = r.id
  RETURNING id INTO v_id;

  -- Every change-order proposal (worker or admin) places the job on hold so
  -- the office queue shows review_change_order and work cannot complete over it.
  PERFORM private.v2_set_stage(r.id, 'on_hold', private.v2_hold_reason('change_order'), jsonb_build_object(
    'hold_kind', 'change_order',
    'hold_reason', private.v2_hold_reason('change_order'),
    'next_follow_up_date', COALESCE(r.next_follow_up_date, current_date + 1)
  ));

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('change_order_id', v_id),
    jsonb_build_object('event_type', 'change_order_proposed', 'axis', 'approval', 'from_state', r.work_stage,
                       'entity', 'MaintenanceChangeOrders', 'entity_id', v_id,
                       'payload', jsonb_build_object('worker_delta_cents', p_worker_delta_cents,
                                                     'materials_delta_cents', p_materials_delta_cents,
                                                     'scope_change', v_scope),
                       'reason', v_reason));
END;
$function$;

-- ── 6. mr_decide_change_order ──────────────────────────────────────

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
  v_version public."MaintenancePriceVersions";
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_mode jsonb;
  v_version_id bigint;
  v_material boolean;
  v_offer bigint;
  v_approval bigint;
  v_result jsonb;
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

  IF v_co.status = 'withdrawn' THEN
    PERFORM private.v2_fail('SUPERSEDED', 'This change order was withdrawn');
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
    v_material := private.v2_is_material(v_version.landlord_price_cents, v_base.landlord_price_cents, false);

    UPDATE public."MaintenanceChangeOrders"
    SET status = 'admin_accepted', is_material = v_material, resulting_price_version_id = v_version_id,
        decided_by = auth.uid(), decided_at = now()
    WHERE id = v_co.id;

    -- The office proposed a change that moves the worker's pay: wait for the
    -- worker to accept the new offer before approving or asking the landlord.
    IF v_co.requested_by_role = 'admin' AND v_version.worker_comp_cents <> v_base.worker_comp_cents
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

-- ── 7. mr_worker_respond ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.mr_worker_respond(
  p_offer_id bigint,
  p_action text,
  p_counter_cents bigint,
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
  c_rpc constant text := 'mr_worker_respond';
  v_payload jsonb := jsonb_build_object('offer_id', p_offer_id, 'action', p_action, 'counter_cents', p_counter_cents,
                                        'reason', p_reason, 'expected_version', p_expected_version);
  v_replay jsonb;
  v_offer public."MaintenanceJobOffers";
  v_version public."MaintenancePriceVersions";
  v_co public."MaintenanceChangeOrders";
  r public."MaintenanceRequests";
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_change_order boolean;
  v_mode jsonb;
  v_counter_version bigint;
  v_approval bigint;
  v_detail jsonb := '{}'::jsonb;
BEGIN
  PERFORM private.v2_require_role(ARRAY['worker']);
  SELECT * INTO v_offer FROM public."MaintenanceJobOffers" WHERE id = p_offer_id;
  IF NOT FOUND OR v_offer.staff_id IS DISTINCT FROM private.current_staff_id() THEN
    RAISE EXCEPTION 'Offer not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.v2_begin(v_offer.request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.set_mr_v2_flow(CASE WHEN p_action = 'accept' THEN 'v2_accept' ELSE 'v2_offer' END);

  SELECT * INTO v_offer FROM public."MaintenanceJobOffers" WHERE id = p_offer_id FOR UPDATE;
  SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_offer.price_version_id;
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = v_offer.request_id;

  IF v_offer.status = 'superseded' THEN
    PERFORM private.v2_fail('SUPERSEDED', 'This offer has been replaced by a newer one');
  ELSIF v_offer.status IN ('withdrawn', 'expired', 'accepted', 'declined') THEN
    PERFORM private.v2_fail('OFFER_CLOSED', 'This offer is no longer open');
  ELSIF v_offer.status = 'countered' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'The office is reviewing your counter');
  END IF;
  IF v_offer.expires_at IS NOT NULL AND v_offer.expires_at <= now() THEN
    PERFORM private.v2_fail('OFFER_CLOSED', 'This offer has expired');
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('accept', 'counter', 'decline', 'ask') THEN
    PERFORM private.v2_bad_input('p_action', 'Accept, counter, decline or ask');
  END IF;

  v_change_order := v_version.kind = 'change_order';
  IF v_change_order THEN
    IF r.work_stage NOT IN ('scheduled', 'in_progress', 'on_hold') THEN
      PERFORM private.v2_fail('INVALID_TRANSITION', 'This job is not in progress');
    END IF;
  ELSIF r.work_stage <> 'reviewing' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This job is no longer being offered');
  END IF;

  IF p_action = 'accept' THEN
    IF v_change_order THEN
      IF v_version.status IS DISTINCT FROM 'proposed' THEN
        PERFORM private.v2_fail('SUPERSEDED', 'This price has been replaced');
      END IF;
      SELECT * INTO v_co FROM public."MaintenanceChangeOrders"
      WHERE request_id = r.id AND resulting_price_version_id = v_version.id AND status = 'admin_accepted'
      ORDER BY id DESC LIMIT 1
      FOR UPDATE;
      IF v_co.id IS NULL THEN
        PERFORM private.v2_fail('SUPERSEDED', 'This change order is no longer active');
      END IF;
    END IF;

    UPDATE public."MaintenanceJobOffers" SET status = 'accepted', responded_at = now(), response_reason = v_reason
    WHERE id = v_offer.id;
    PERFORM private.v2_offer_event(v_offer.id, 'accept', v_offer.worker_amount_cents, v_reason);

    IF v_change_order THEN
      UPDATE public."MaintenanceJobOffers" SET status = 'superseded'
      WHERE request_id = r.id AND staff_id = v_offer.staff_id AND status = 'accepted' AND id <> v_offer.id;

      IF COALESCE(v_co.is_material, false) THEN
        v_approval := private.v2_request_approval(r.id, v_version.id, p_idempotency_key);
        v_detail := jsonb_build_object(
          'change_order_id', v_co.id, 'version_id', v_version.id, 'material', true, 'approval_id', v_approval
        );
      ELSE
        PERFORM private.v2_approve_version(r.id, v_version.id);
        UPDATE public."MaintenanceChangeOrders" SET status = 'applied' WHERE id = v_co.id;
        IF r.work_stage = 'on_hold' AND r.hold_kind = 'change_order' AND NOT private.v2_change_order_pending(r.id) THEN
          PERFORM private.set_mr_v2_flow('v2_resume');
          PERFORM private.v2_set_stage(
            r.id,
            CASE WHEN r.started_at IS NOT NULL THEN 'in_progress' ELSE 'scheduled' END,
            'Work resumed',
            jsonb_build_object('hold_kind', NULL, 'hold_reason', NULL, 'next_follow_up_date', NULL)
          );
        END IF;
        v_detail := jsonb_build_object(
          'change_order_id', v_co.id, 'version_id', v_version.id, 'material', false
        );
      END IF;
    ELSE
      v_detail := private.v2_on_offer_accepted(r.id, v_offer.id, p_idempotency_key);
    END IF;
  ELSIF p_action = 'counter' THEN
    IF v_change_order THEN
      PERFORM private.v2_fail('INVALID_TRANSITION', 'A change-order price is accepted or declined');
    END IF;
    IF p_counter_cents IS NULL OR p_counter_cents < 0 OR p_counter_cents > 100000000000 THEN
      PERFORM private.v2_bad_input('p_counter_cents', 'Enter the amount you would do the job for');
    END IF;
    IF v_reason IS NULL OR char_length(v_reason) > 2000 THEN
      PERFORM private.v2_bad_input('p_reason', 'Say why (at most 2000 characters)');
    END IF;
    IF v_version.status <> 'proposed' THEN
      PERFORM private.v2_fail('SUPERSEDED', 'This price has been replaced');
    END IF;
    v_mode := private.v2_markup_mode(v_version.id);
    v_counter_version := private.v2_new_version(
      r.id, 'worker_counter',
      private.v2_rescale_comp(private.v2_version_lines(v_version.id), p_counter_cents),
      (v_mode ->> 'bps')::integer, (v_mode ->> 'flat')::bigint, NULL, NULL,
      v_version.id, v_version.scope_text_worker, v_version.scope_text_landlord, p_idempotency_key,
      v_mode ->> 'source'
    );
    UPDATE public."MaintenanceJobOffers"
    SET status = 'countered', responded_at = now(), response_reason = v_reason
    WHERE id = v_offer.id;
    PERFORM private.v2_offer_event(v_offer.id, 'worker_counter', p_counter_cents, v_reason);
    v_detail := jsonb_build_object('counter_version_id', v_counter_version);
  ELSIF p_action = 'decline' THEN
    IF char_length(COALESCE(v_reason, '')) > 2000 THEN
      PERFORM private.v2_bad_input('p_reason', 'At most 2000 characters');
    END IF;
    -- Touch the request while the offer is still live so protect_maintenance_request()
    -- sees the open/info_requested offer and zz_mr_row_version bumps row_version once.
    UPDATE public."MaintenanceRequests" SET id = id WHERE id = r.id;

    UPDATE public."MaintenanceJobOffers"
    SET status = 'declined', responded_at = now(), response_reason = v_reason
    WHERE id = v_offer.id;
    PERFORM private.v2_offer_event(v_offer.id, 'decline', NULL, v_reason);

    IF v_change_order THEN
      UPDATE public."MaintenanceChangeOrders"
      SET status = 'withdrawn'
      WHERE request_id = r.id AND resulting_price_version_id = v_version.id AND status = 'admin_accepted';
      UPDATE public."MaintenancePriceVersions"
      SET status = 'rejected'
      WHERE id = v_version.id AND status = 'proposed';
    END IF;
  ELSE
    IF v_reason IS NULL OR char_length(v_reason) > 2000 THEN
      PERFORM private.v2_bad_input('p_reason', 'Write your question (at most 2000 characters)');
    END IF;
    UPDATE public."MaintenanceJobOffers"
    SET status = 'info_requested', responded_at = now(), response_reason = v_reason
    WHERE id = v_offer.id;
    PERFORM private.v2_offer_event(v_offer.id, 'info_request', NULL, v_reason);
    PERFORM private.v2_post_office(auth.uid(), v_reason, r.id);
  END IF;

  RETURN private.v2_finish(r.id, p_expected_version, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('offer_id', v_offer.id,
                       'status', (SELECT status FROM public."MaintenanceJobOffers" WHERE id = v_offer.id)),
    jsonb_build_object('event_type', 'offer_' || p_action, 'axis', 'approval', 'from_state', r.work_stage,
                       'entity', 'MaintenanceJobOffers', 'entity_id', v_offer.id,
                       'payload', v_detail || jsonb_build_object('counter_cents', p_counter_cents),
                       'reason', v_reason));
END;
$function$;

-- ── 8. mr_mark_work_complete ───────────────────────────────────────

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
  IF p_final_lines IS NOT NULL AND v_base.id IS NOT NULL
    AND private.v2_lines_key(p_final_lines) IS DISTINCT FROM private.v2_lines_key(private.v2_version_lines(v_base.id))
  THEN
    v_mode := private.v2_markup_mode(v_base.id);
    v_final_id := private.v2_new_version(
      r.id, 'final', p_final_lines, (v_mode ->> 'bps')::integer, (v_mode ->> 'flat')::bigint, NULL, NULL,
      v_base.id, v_base.scope_text_worker, v_base.scope_text_landlord, p_idempotency_key, v_mode ->> 'source'
    );
    SELECT * INTO v_final FROM public."MaintenancePriceVersions" WHERE id = v_final_id;
    v_material := private.v2_is_material(v_final.landlord_price_cents, v_base.landlord_price_cents, false);
    IF v_material AND NOT EXISTS (
      SELECT 1 FROM public."LandlordApprovals"
      WHERE request_id = r.id AND status = 'emergency_pending_ratification'
    ) THEN
      v_approval := private.v2_request_approval(r.id, v_final_id, p_idempotency_key);
    END IF;
  END IF;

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

-- ── 9. mr_resume & mr_schedule_visit ───────────────────────────────

CREATE OR REPLACE FUNCTION public.mr_resume(
  p_request_id bigint,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'mr_resume';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'expected_version', p_expected_version);
  v_replay jsonb;
  v_role text;
  r public."MaintenanceRequests";
  v_next text;
BEGIN
  v_role := private.v2_require_role(ARRAY['admin', 'worker']);
  PERFORM private.v2_require_assigned(p_request_id, v_role);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.set_mr_v2_flow('v2_resume');
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF v_role = 'worker' AND r.assigned_staff_id IS DISTINCT FROM private.current_staff_id() THEN
    RAISE EXCEPTION 'This job is not assigned to you' USING ERRCODE = '42501';
  END IF;

  IF r.work_stage <> 'on_hold' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This job is not on hold');
  END IF;
  IF private.v2_change_order_pending(r.id) THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'A change order is waiting for a decision');
  END IF;

  IF r.hold_kind = 'change_order'
    AND EXISTS (
      SELECT 1 FROM public."MaintenanceChangeOrders"
      WHERE request_id = r.id AND status = 'admin_accepted'
    )
  THEN
    IF v_role <> 'admin' THEN
      PERFORM private.v2_fail('INVALID_TRANSITION', 'Only the office can resolve an expired change-order hold');
    END IF;
    -- Clean up expired change-order offers/approvals and withdraw unapplied change orders.
    UPDATE public."MaintenanceJobOffers" AS offer
    SET status = 'expired'
    FROM public."MaintenanceChangeOrders" AS co
    WHERE co.request_id = r.id
      AND co.status = 'admin_accepted'
      AND offer.request_id = r.id
      AND offer.price_version_id = co.resulting_price_version_id
      AND offer.status = 'open'
      AND offer.expires_at IS NOT NULL
      AND offer.expires_at <= now();

    UPDATE public."LandlordApprovals" AS approval
    SET status = 'expired'
    FROM public."MaintenanceChangeOrders" AS co
    WHERE co.request_id = r.id
      AND co.status = 'admin_accepted'
      AND approval.request_id = r.id
      AND approval.price_version_id = co.resulting_price_version_id
      AND approval.status = 'pending'
      AND approval.expires_at IS NOT NULL
      AND approval.expires_at <= now();

    UPDATE public."MaintenancePriceVersions" AS version
    SET status = 'rejected'
    FROM public."MaintenanceChangeOrders" AS co
    WHERE co.request_id = r.id
      AND co.status = 'admin_accepted'
      AND version.id = co.resulting_price_version_id
      AND version.status = 'proposed';

    UPDATE public."MaintenanceChangeOrders"
    SET status = 'withdrawn'
    WHERE request_id = r.id AND status = 'admin_accepted';
  END IF;

  IF NOT private.v2_is_authorized(r.id) THEN
    PERFORM private.v2_fail('NEEDS_APPROVAL', 'This job has no approved price, so work cannot resume');
  END IF;

  v_next := CASE WHEN r.started_at IS NOT NULL THEN 'in_progress' ELSE 'scheduled' END;
  PERFORM private.v2_set_stage(r.id, v_next, 'Work resumed',
    jsonb_build_object('hold_kind', NULL, 'hold_reason', NULL, 'next_follow_up_date', NULL));
  PERFORM private.assert_mr_v2_authorized(r.id);

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'work_resumed', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('hold_kind', r.hold_kind)));
END;
$function$;

CREATE OR REPLACE FUNCTION public.mr_schedule_visit(
  p_request_id bigint,
  p_window_start timestamptz,
  p_window_end timestamptz,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'mr_schedule_visit';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'window_start', p_window_start,
                                        'window_end', p_window_end, 'expected_version', p_expected_version);
  v_replay jsonb;
  r public."MaintenanceRequests";
  v_visit public."MaintenanceVisits";
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.set_mr_v2_flow('v2_schedule');
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;

  IF r.work_stage NOT IN ('authorized', 'scheduled', 'on_hold') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only an authorized job can be scheduled');
  END IF;
  IF p_window_start IS NULL THEN
    PERFORM private.v2_bad_input('p_window_start', 'Choose when the visit starts');
  END IF;
  IF p_window_end IS NOT NULL
    AND (p_window_end <= p_window_start OR p_window_end > p_window_start + interval '24 hours')
  THEN
    PERFORM private.v2_bad_input('p_window_end', 'The arrival window must end after it starts, within 24 hours');
  END IF;
  IF r.assigned_staff_id IS NULL THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Assign a worker before scheduling');
  END IF;
  IF private.v2_change_order_pending(r.id) THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'A change order is waiting for a decision');
  END IF;
  IF NOT private.v2_is_authorized(r.id) THEN
    PERFORM private.v2_fail('NEEDS_APPROVAL', 'This job has no approved price, so it cannot be scheduled');
  END IF;

  SELECT * INTO v_visit FROM public."MaintenanceVisits"
  WHERE request_id = r.id AND status = 'planned'
  FOR UPDATE;
  IF v_visit.id IS NOT NULL THEN
    UPDATE public."MaintenanceVisits"
    SET window_start = p_window_start, window_end = p_window_end, staff_id = r.assigned_staff_id
    WHERE id = v_visit.id
    RETURNING * INTO v_visit;
  ELSE
    INSERT INTO public."MaintenanceVisits" (request_id, visit_no, staff_id, window_start, window_end, status, scheduled_by)
    SELECT r.id, COALESCE(max(visit.visit_no), 0) + 1, r.assigned_staff_id, p_window_start, p_window_end, 'planned', auth.uid()
    FROM public."MaintenanceVisits" AS visit
    WHERE visit.request_id = r.id
    RETURNING * INTO v_visit;
  END IF;

  PERFORM private.v2_set_stage(r.id, 'scheduled', 'Visit scheduled', jsonb_build_object(
    'scheduled_for', p_window_start, 'scheduled_end_at', p_window_end,
    'hold_kind', NULL, 'hold_reason', NULL, 'next_follow_up_date', NULL
  ));
  PERFORM private.assert_mr_v2_authorized(r.id);

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('visit_no', v_visit.visit_no),
    jsonb_build_object('event_type', 'visit_scheduled', 'axis', 'operational', 'from_state', r.work_stage,
                       'entity', 'MaintenanceVisits', 'entity_id', v_visit.id,
                       'payload', jsonb_build_object('visit_no', v_visit.visit_no, 'window_start', p_window_start,
                                                     'window_end', p_window_end, 'staff_id', r.assigned_staff_id)));
END;
$function$;
