-- Wave 2 independent review, round 2 (PR #122): offer preview, who acts
-- next, re-opened questions, worker picker, money in text, the former owner
-- and the worker's current earnings.
--
-- M3. private.has_open_offer_to_me: an 'open' offer past expires_at (not yet
--     swept) no longer grants the preview (request row, photos, address,
--     get_request_workflow).
-- Minor 1. v2_next_action (reviewing): a live open offer is the worker's
--     respond_offer even while a question to the tenant / owner is
--     unanswered; the asked party keeps answer_info alongside.
-- Minor 2. A sale moves the property to another owner:
--     * list_my_pending_approvals lists only approvals on requests the caller
--       still owns (private.landlord_owns_request_location);
--     * v2_next_action treats a pending approval addressed to someone who is
--       no longer the owner like an expired one: the admin gets
--       review_landlord_response and re-requests it from the new owner with
--       mr_admin_reprice (20261203120200). The new owner does not inherit the
--       old owner's approval (their my_approval stays null until then), and
--       a ratification still addressed to the former owner is not offered to
--       the new one (ratify_emergency only for the addressee).
-- Minor 4. mr_provide_info (office answer): a re-opened approval gets a fresh
--     expires_at from the approval TTL; a re-opened offer is written as a new
--     open offer row (same version and amount, fresh expires_at from the
--     offer TTL) and the answered one superseded, because offer rows keep
--     their expires_at (W1 guard).
-- Minor 6. private.v2_is_bookable_worker also requires Staff.active.
-- Minor 8. private.can_link_office_message: a worker links only a request
--     they are assigned to or hold a live (unexpired open / countered /
--     info_requested) or accepted offer on.
-- Minor 10. private.v2_has_money_text also catches "USD 45", "45 USD",
--     "45 dollars", "45 bucks", "45.00", "€45" / "£45"; not "unit 4B",
--     "2 visits", "10.30 am".
-- M1 (client side). get_request_workflow (worker) adds my_comp_cents: the
--     assigned worker's comp on the price the job runs on (approved, else the
--     emergency version), so "You'll earn" follows every approved change,
--     including a worker-proposed change order that writes no offer.
--     Contract amendment 2.
--
-- Re-created from the LATEST body:
--   has_open_offer_to_me       20261203100000_w2_flow_plumbing
--   can_link_office_message    20261203100000_w2_flow_plumbing
--   v2_is_bookable_worker      20261203100100_w2_internals
--   v2_has_money_text          20261203100100_w2_internals
--   v2_next_action             20261203110500_w2_change_order_flow_and_expiry_fixes
--   list_my_pending_approvals  20261203110500_w2_change_order_flow_and_expiry_fixes
--   mr_provide_info            20261203100300_w2_mutation_rpcs
--   get_request_workflow       20261203100200_w2_read_rpcs
-- The diff against each is listed above the function.

-- ── M3: offer preview ──────────────────────────────────────────────
-- Diff vs 20261203100000: AND NOT (open AND expires_at <= now()).
CREATE OR REPLACE FUNCTION private.has_open_offer_to_me(target_request bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT (SELECT private.is_approved_worker())
     AND EXISTS (
       SELECT 1
       FROM public."MaintenanceJobOffers" AS offer
       JOIN public."MaintenanceRequests" AS request ON request.id = offer.request_id
       WHERE offer.request_id = target_request
         AND offer.staff_id = (SELECT private.current_staff_id())
         AND offer.status IN ('open', 'countered', 'info_requested', 'accepted')
         AND NOT (offer.status = 'open' AND offer.expires_at IS NOT NULL AND offer.expires_at <= now())
         AND request.workflow_version = 2
         AND request.work_stage IN ('submitted', 'reviewing')
         AND request.assigned_staff_id IS NULL
     )
$function$;

COMMENT ON FUNCTION private.has_open_offer_to_me(bigint) IS
  'W2: the calling approved worker holds a live (unexpired open / countered / info_requested / accepted) offer on this unassigned v2 request in submitted/reviewing. Grants the limited preview: request row, photos, address; never comments or tenant contact.';

-- ── Minor 8: office-message links ──────────────────────────────────
-- Diff vs 20261203100000: the worker's offer must be live (unexpired open,
-- countered, info_requested) or accepted; withdrawn / declined / expired /
-- superseded offers no longer count.
CREATE OR REPLACE FUNCTION private.can_link_office_message(target_request bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT (SELECT private.is_admin())
    OR (
      (SELECT private.current_role()) = 'maintenance'::public.app_role
      AND (SELECT private.current_staff_id()) IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public."MaintenanceRequests" AS request
        WHERE request.id = target_request
          AND (
            request.assigned_staff_id = (SELECT private.current_staff_id())
            OR EXISTS (
              SELECT 1 FROM public."MaintenanceJobOffers" AS offer
              WHERE offer.request_id = request.id
                AND offer.staff_id = (SELECT private.current_staff_id())
                AND offer.status IN ('open', 'countered', 'info_requested', 'accepted')
                AND NOT (offer.status = 'open' AND offer.expires_at IS NOT NULL AND offer.expires_at <= now())
            )
          )
      )
    )
    OR (
      (SELECT private.current_role()) = 'landlord'::public.app_role
      AND (SELECT private.landlord_owns_request(target_request))
    )
$function$;

COMMENT ON FUNCTION private.can_link_office_message(bigint) IS
  'W2: may the caller link an OfficeMessages row to this request? Admin; the assigned worker or a worker with a live or accepted offer on it; the owning landlord.';

-- ── Minor 6: bookable worker ───────────────────────────────────────
-- Diff vs 20261203100100: the Staff row must be active.
CREATE OR REPLACE FUNCTION private.v2_is_bookable_worker(p_staff_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
      SELECT 1 FROM public."Staff" AS staff
      WHERE staff.id = p_staff_id AND staff.active
    )
    AND EXISTS (
      SELECT 1 FROM public.user_roles AS ur
      WHERE ur.staff_id = p_staff_id
        AND ur.role = 'maintenance'::public.app_role
        AND ur.account_status = 'approved'
    )
$function$;

-- ── Minor 10: money in text ────────────────────────────────────────
-- Diff vs 20261203100100: adds currency words / codes next to a number and
-- amounts with two decimals (not a clock time).
CREATE OR REPLACE FUNCTION private.v2_has_money_text(p_text text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT COALESCE(
    p_text ~ '[$€£]\s?[0-9]|[0-9]\s?[$€£]'
    OR p_text ~* '\m(usd|us\$)\s?[0-9]'
    OR p_text ~* '[0-9]\s?(usd|dollars?|bucks)\M'
    OR p_text ~* '(^|[^0-9.,])[0-9][0-9,]*\.[0-9]{2}(?![0-9.])(?!\s?(am|pm|a\.m|p\.m)\M)',
    false
  )
$function$;

REVOKE ALL ON FUNCTION private.v2_has_money_text(text) FROM public, anon, authenticated;

-- ── Minors 1 and 2: who acts next ──────────────────────────────────
-- Diff vs 20261203110500:
--   * v_owner = the request's current owner; an approval is "live" only when
--     pending, unexpired AND addressed to v_owner; a pending approval that is
--     expired or addressed to a former owner gives the admin
--     review_landlord_response (reviewing, change-order hold, work_completed);
--   * reviewing: a live open offer (respond_offer) is checked before
--     info_requested_from;
--   * v_info: the party asked a question in review keeps answer_info as their
--     own action even when another party acts first;
--   * the landlord's ratify_emergency only when the pending ratification is
--     addressed to the calling landlord.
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
  v_owner bigint;
  v_live boolean;
  v_stale boolean;
  v_info text;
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
  v_owner := private.v2_request_landlord(p_request_id);

  v_terminal := r.work_stage IN ('closed', 'cancelled');
  v_info := CASE WHEN r.work_stage IN ('submitted', 'reviewing') THEN w.info_requested_from END;
  v_ratify := p_viewer_role = 'landlord' AND EXISTS (
    SELECT 1 FROM public."LandlordApprovals"
    WHERE request_id = p_request_id AND status = 'emergency_pending_ratification'
      AND landlord_id = private.current_landlord_id()
  );

  CASE r.work_stage
    WHEN 'submitted' THEN
      v_actor := 'admin'; v_action := 'triage';
    WHEN 'reviewing' THEN
      IF v_offer.status = 'open' AND (v_offer.expires_at IS NULL OR v_offer.expires_at > now()) THEN
        v_actor := 'worker'; v_action := 'respond_offer';
      ELSIF w.info_requested_from IS NOT NULL THEN
        v_actor := w.info_requested_from; v_action := 'answer_info';
      ELSIF v_offer.id IS NULL OR v_offer.status IN ('withdrawn', 'expired', 'superseded', 'open') THEN
        v_actor := 'admin'; v_action := 'price_and_offer';
      ELSIF v_offer.status IN ('countered', 'declined', 'info_requested') THEN
        v_actor := 'admin'; v_action := 'review_worker_response';
      ELSE
        SELECT * INTO v_approval FROM public."LandlordApprovals"
        WHERE request_id = p_request_id AND price_version_id = v_offer.price_version_id
        ORDER BY id DESC LIMIT 1;
        v_live := v_approval.status = 'pending'
          AND (v_approval.expires_at IS NULL OR v_approval.expires_at > now())
          AND v_approval.landlord_id IS NOT DISTINCT FROM v_owner;
        v_stale := v_approval.status = 'pending' AND NOT v_live;
        IF v_live THEN
          v_actor := 'landlord'; v_action := 'approve_price';
        ELSIF v_approval.status IN ('rejected', 'info_requested', 'reconsideration_requested', 'expired') OR v_stale THEN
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
          v_live := v_approval.status = 'pending'
            AND (v_approval.expires_at IS NULL OR v_approval.expires_at > now())
            AND v_approval.landlord_id IS NOT DISTINCT FROM v_owner;
          v_stale := v_approval.status = 'pending' AND NOT v_live;
          IF v_live THEN
            v_actor := 'landlord'; v_action := 'approve_price';
          ELSIF EXISTS (
            SELECT 1 FROM public."MaintenanceChangeOrders"
            WHERE request_id = p_request_id AND status = 'proposed'
          ) THEN
            v_actor := 'admin'; v_action := 'review_change_order';
          ELSIF (
              v_approval.status IN ('rejected', 'info_requested', 'reconsideration_requested', 'expired')
              OR v_stale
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
      v_live := v_approval.status = 'pending'
        AND (v_approval.expires_at IS NULL OR v_approval.expires_at > now())
        AND v_approval.landlord_id IS NOT DISTINCT FROM v_owner;
      v_stale := v_approval.status = 'pending' AND NOT v_live;
      IF v_live THEN
        v_actor := 'landlord'; v_action := 'approve_price';
      ELSIF (
          v_approval.status IN ('rejected', 'info_requested', 'reconsideration_requested', 'expired')
          OR v_stale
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
    v_my := CASE
      WHEN v_actor = 'worker' THEN v_action
      WHEN v_actor2 = 'worker' THEN v_action2
      WHEN v_info = 'worker' THEN 'answer_info'
    END;
    v_wait := CASE WHEN v_my IS NULL AND NOT v_terminal THEN 'office' END;
  ELSIF p_viewer_role = 'landlord' THEN
    v_my := CASE
      WHEN v_ratify THEN 'ratify_emergency'
      WHEN v_actor = 'landlord' THEN v_action
      WHEN v_info = 'landlord' THEN 'answer_info'
    END;
    v_wait := CASE
      WHEN v_my IS NOT NULL OR v_terminal THEN NULL
      WHEN v_actor = 'worker' AND r.work_stage IN ('scheduled', 'in_progress', 'on_hold') THEN 'worker'
      ELSE 'office'
    END;
  ELSIF p_viewer_role = 'tenant' THEN
    v_my := CASE
      WHEN v_actor = 'tenant' THEN v_action
      WHEN v_info = 'tenant' THEN 'answer_info'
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

-- ── Minor 2: a former owner's list ─────────────────────────────────
-- Diff vs 20261203110500: AND private.landlord_owns_request_location(...).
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
      AND private.landlord_owns_request_location(request.unit_id, request.property_id)
      AND (
        approval.status = 'emergency_pending_ratification'
        OR (approval.status = 'pending' AND (approval.expires_at IS NULL OR approval.expires_at > now()))
      )
  ), ARRAY[]::jsonb[]);
END;
$function$;

-- ── Minor 4: re-opened questions get a fresh expiry ────────────────
-- Diff vs 20261203100300 (office answer only):
--   * an info_requested offer is superseded and a new open offer row written
--     for the same worker, version and amount with
--     expires_at = now() + v2_ttl('offer', priority); the info_reply event is
--     on the new row;
--   * an info_requested approval goes back to pending with
--     expires_at = now() + v2_ttl('approval', priority);
--   * the result carries the new offer id; set_mr_v2_flow('v2_info').
CREATE OR REPLACE FUNCTION public.mr_provide_info(
  p_request_id bigint,
  p_answer text,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'mr_provide_info';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'answer', p_answer,
                                        'expected_version', p_expected_version);
  v_replay jsonb;
  v_role text;
  r public."MaintenanceRequests";
  w public."MaintenanceRequestWorkflow";
  v_answer text := NULLIF(btrim(COALESCE(p_answer, '')), '');
  v_offer public."MaintenanceJobOffers";
  v_new_offer bigint;
  v_approval public."LandlordApprovals";
  v_answered text;
BEGIN
  v_role := private.v2_require_role(ARRAY['admin', 'worker', 'landlord', 'tenant']);
  IF NOT private.v2_can_see(p_request_id, v_role) THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.set_mr_v2_flow('v2_info');
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = p_request_id;

  IF v_answer IS NULL OR char_length(v_answer) > 2000 THEN
    PERFORM private.v2_bad_input('p_answer', 'Write an answer of at most 2000 characters');
  END IF;

  IF v_role = 'admin' THEN
    -- The office answers a worker's or an owner's question.
    SELECT * INTO v_offer FROM public."MaintenanceJobOffers"
    WHERE request_id = r.id AND status = 'info_requested'
    ORDER BY id DESC LIMIT 1
    FOR UPDATE;
    IF v_offer.id IS NOT NULL THEN
      PERFORM private.v2_post_office(private.v2_staff_user(v_offer.staff_id), v_answer, r.id);
      UPDATE public."MaintenanceJobOffers" SET status = 'superseded' WHERE id = v_offer.id;
      INSERT INTO public."MaintenanceJobOffers" (
        request_id, price_version_id, staff_id, worker_amount_cents, status, expires_at, idempotency_key, created_by
      ) VALUES (
        r.id, v_offer.price_version_id, v_offer.staff_id, v_offer.worker_amount_cents, 'open',
        now() + private.v2_ttl('offer', r.priority), p_idempotency_key, auth.uid()
      )
      RETURNING id INTO v_new_offer;
      PERFORM private.v2_offer_event(v_new_offer, 'info_reply', NULL, v_answer);
      v_answered := 'worker';
    ELSE
      SELECT * INTO v_approval FROM public."LandlordApprovals"
      WHERE request_id = r.id AND status = 'info_requested'
      ORDER BY id DESC LIMIT 1
      FOR UPDATE;
      IF v_approval.id IS NULL THEN
        PERFORM private.v2_fail('INVALID_TRANSITION', 'Nobody is waiting for an answer from the office');
      END IF;
      PERFORM private.v2_post_office(private.v2_landlord_user(v_approval.landlord_id), v_answer, r.id);
      UPDATE public."LandlordApprovals"
      SET status = 'pending', expires_at = now() + private.v2_ttl('approval', r.priority)
      WHERE id = v_approval.id;
      v_answered := 'landlord';
    END IF;
  ELSE
    IF w.info_requested_from IS DISTINCT FROM v_role THEN
      PERFORM private.v2_fail('INVALID_TRANSITION', 'The office is not waiting for an answer from you');
    END IF;
    IF v_role = 'tenant' THEN
      INSERT INTO public."MaintenanceRequestComments" (
        maintenance_request_id, author_user_id, author_role, author_tenant_id, body, visibility
      ) VALUES (
        r.id, auth.uid(), 'tenant'::public.app_role, private.current_tenant_id(), v_answer, 'tenant_visible'
      );
    ELSE
      PERFORM private.v2_post_office(auth.uid(), v_answer, r.id);
    END IF;
    UPDATE public."MaintenanceRequestWorkflow" SET info_requested_from = NULL WHERE request_id = r.id;
    v_answered := v_role;
  END IF;

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload,
    CASE WHEN v_new_offer IS NOT NULL THEN jsonb_build_object('offer_id', v_new_offer) ELSE '{}'::jsonb END,
    jsonb_build_object('event_type', 'info_provided', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('by', v_role, 'answered', v_answered,
                                                     'offer_id', v_offer.id, 'new_offer_id', v_new_offer,
                                                     'approval_id', v_approval.id),
                       'reason', v_answer));
END;
$function$;

-- ── M1 client side: the worker's current comp ──────────────────────
-- Diff vs 20261203100200: the worker object adds my_comp_cents (the
-- assigned worker's own comp on v2_baseline_version; NULL when not assigned
-- or cancelled). Nothing else changes.
CREATE OR REPLACE FUNCTION public.get_request_workflow(p_request_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_role text := private.v2_viewer_role();
  r public."MaintenanceRequests";
  w public."MaintenanceRequestWorkflow";
  v_visible boolean;
  v_next jsonb;
  v_visit jsonb;
  v_out jsonb;
  v_me bigint;
  v_offer public."MaintenanceJobOffers";
  v_approval public."LandlordApprovals";
  v_rule record;
BEGIN
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'This account cannot do this' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
  END IF;

  v_visible := CASE v_role
    WHEN 'admin' THEN true
    WHEN 'tenant' THEN r.submitted_by_tenant_id = private.current_tenant_id()
    WHEN 'landlord' THEN private.landlord_owns_request_location(r.unit_id, r.property_id)
    WHEN 'worker' THEN
      r.assigned_staff_id = private.current_staff_id()
      OR (r.workflow_version = 2 AND private.has_open_offer_to_me(r.id))
      OR (r.workflow_version = 1 AND private.job_available_to_me(r.id))
    ELSE false
  END;
  IF NOT COALESCE(v_visible, false) THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
  END IF;

  IF r.workflow_version <> 2 THEN
    RETURN jsonb_build_object('request_id', r.id, 'workflow_version', 1);
  END IF;

  SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = r.id;
  v_next := private.v2_next_action(r.id, v_role);

  SELECT jsonb_build_object(
           'visit_no', visit.visit_no,
           'window_start', visit.window_start,
           'window_end', visit.window_end,
           'status', visit.status
         )
  INTO v_visit
  FROM public."MaintenanceVisits" AS visit
  WHERE visit.request_id = r.id AND visit.status = 'planned'
  ORDER BY visit.visit_no DESC
  LIMIT 1;

  v_out := jsonb_build_object(
    'request_id', r.id,
    'workflow_version', 2,
    'work_stage', r.work_stage,
    'row_version', r.row_version,
    'viewer_role', v_role,
    'my_action', v_next -> 'my_action',
    'waiting_on', v_next -> 'waiting_on',
    'hold_kind', r.hold_kind,
    'is_emergency', COALESCE(w.emergency_version_id IS NOT NULL AND w.emergency_until > now(), false),
    'visit', v_visit
  );

  IF v_role = 'admin' THEN
    SELECT * INTO v_rule FROM private.resolve_markup_rule(r.id);
    v_out := v_out || jsonb_build_object(
      'current_version_id', w.current_price_version_id,
      'approved_version_id', w.approved_price_version_id,
      'info_requested_from', w.info_requested_from,
      'emergency', CASE WHEN w.emergency_version_id IS NOT NULL THEN jsonb_build_object(
        'version_id', w.emergency_version_id,
        'until', w.emergency_until,
        'reason', w.emergency_reason
      ) END,
      'versions', COALESCE((
        SELECT jsonb_agg(
          to_jsonb(version) || jsonb_build_object(
            'lines', COALESCE((
              SELECT jsonb_agg(to_jsonb(line) ORDER BY line.line_no)
              FROM public."MaintenancePriceLines" AS line
              WHERE line.version_id = version.id
            ), '[]'::jsonb),
            'margin_bps', CASE WHEN version.cost_known AND version.landlord_price_cents IS NOT NULL THEN
              private.v2_round_div(version.gross_profit_cents * 10000, version.landlord_price_cents - version.tax_cents)
            END,
            'effective_markup_bps', CASE WHEN version.cost_known AND version.markup_cents IS NOT NULL THEN
              private.v2_round_div((version.markup_cents - version.discount_cents) * 10000, version.markup_base_cents)
            END,
            'markup_flag', version.markup_flag
          )
          ORDER BY version.version_no DESC
        )
        FROM public."MaintenancePriceVersions" AS version
        WHERE version.request_id = r.id
      ), '[]'::jsonb),
      'offers', COALESCE((
        SELECT jsonb_agg(
          to_jsonb(offer) || jsonb_build_object(
            'events', COALESCE((
              SELECT jsonb_agg(to_jsonb(event) ORDER BY event.seq)
              FROM public."MaintenanceOfferEvents" AS event
              WHERE event.offer_id = offer.id
            ), '[]'::jsonb)
          )
          ORDER BY offer.id DESC
        )
        FROM public."MaintenanceJobOffers" AS offer
        WHERE offer.request_id = r.id
      ), '[]'::jsonb),
      'approvals', COALESCE((
        SELECT jsonb_agg(
          to_jsonb(approval) || jsonb_build_object('kind', private.v2_approval_kind(approval.id))
          ORDER BY approval.id DESC
        )
        FROM public."LandlordApprovals" AS approval
        WHERE approval.request_id = r.id
      ), '[]'::jsonb),
      'change_orders', COALESCE((
        SELECT jsonb_agg(to_jsonb(change_order) ORDER BY change_order.seq DESC)
        FROM public."MaintenanceChangeOrders" AS change_order
        WHERE change_order.request_id = r.id
      ), '[]'::jsonb),
      'events', COALESCE((
        SELECT jsonb_agg(to_jsonb(recent) ORDER BY recent.id DESC)
        FROM (
          SELECT event.*
          FROM public."MaintenanceWorkflowEvents" AS event
          WHERE event.request_id = r.id
          ORDER BY event.id DESC
          LIMIT 100
        ) AS recent
      ), '[]'::jsonb),
      'markup_rule', jsonb_build_object(
        'bps', v_rule.markup_bps,
        'min_bps', v_rule.band_min_bps,
        'max_bps', v_rule.band_max_bps,
        'source', v_rule.markup_source
      )
    );
  ELSIF v_role = 'worker' THEN
    v_me := private.current_staff_id();
    SELECT * INTO v_offer
    FROM public."MaintenanceJobOffers" AS offer
    WHERE offer.request_id = r.id AND offer.staff_id = v_me
    ORDER BY offer.id DESC
    LIMIT 1;

    v_out := v_out || jsonb_build_object(
      'my_offer', CASE WHEN v_offer.id IS NOT NULL THEN jsonb_build_object(
        'offer_id', v_offer.id,
        'status', v_offer.status,
        'worker_amount_cents', v_offer.worker_amount_cents,
        'expires_at', v_offer.expires_at,
        'scope_text', (SELECT version.scope_text_worker FROM public."MaintenancePriceVersions" AS version
                        WHERE version.id = v_offer.price_version_id),
        'events', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'kind', event.kind,
                   'worker_amount_cents', event.worker_amount_cents,
                   'reason', event.reason,
                   'actor_role', event.actor_role,
                   'created_at', event.created_at
                 ) ORDER BY event.created_at, event.offer_id, event.seq)
          FROM public."MaintenanceOfferEvents" AS event
          JOIN public."MaintenanceJobOffers" AS mine ON mine.id = event.offer_id
          WHERE mine.request_id = r.id AND mine.staff_id = v_me
        ), '[]'::jsonb)
      ) END,
      'my_change_orders', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', change_order.id,
                 'status', change_order.status,
                 'scope_change', change_order.scope_change,
                 'worker_delta_cents', change_order.worker_delta_cents,
                 'materials_delta_cents', change_order.materials_delta_cents,
                 'reason', change_order.reason
               ) ORDER BY change_order.seq)
        FROM public."MaintenanceChangeOrders" AS change_order
        WHERE change_order.request_id = r.id AND change_order.staff_id = v_me
      ), '[]'::jsonb),
      'authorized', COALESCE(
        r.assigned_staff_id = v_me
        AND r.work_stage NOT IN ('cancelled')
        AND (
          (private.v2_approved_version(r.id)).id IS NOT NULL
          OR (w.emergency_version_id IS NOT NULL AND w.emergency_until > now())
        ),
        false
      ),
      'my_comp_cents', CASE
        WHEN r.assigned_staff_id = v_me AND r.work_stage <> 'cancelled'
          THEN (private.v2_baseline_version(r.id)).worker_comp_cents
      END
    );
  ELSIF v_role = 'landlord' THEN
    SELECT * INTO v_approval
    FROM public."LandlordApprovals" AS approval
    WHERE approval.request_id = r.id
      AND approval.landlord_id = private.current_landlord_id()
      AND approval.status <> 'not_requested'
    ORDER BY approval.id DESC
    LIMIT 1;

    v_out := v_out || jsonb_build_object(
      'my_approval', CASE WHEN v_approval.id IS NOT NULL THEN jsonb_build_object(
        'approval_id', v_approval.id,
        'status', v_approval.status,
        'kind', private.v2_approval_kind(v_approval.id),
        'landlord_price_cents', v_approval.landlord_price_cents,
        'previous_approved_cents', private.v2_previous_approved_cents(v_approval.id),
        'scope_text', v_approval.scope_text,
        'expires_at', v_approval.expires_at
      ) END,
      'approved_price_cents', (private.v2_approved_version(r.id)).landlord_price_cents
    );
  END IF;

  RETURN v_out;
END;
$function$;

COMMENT ON FUNCTION public.get_request_workflow(bigint) IS
  'W2 (contract §2, amendment 2): role-shaped workflow view of one request. Common keys for every party; admin adds versions/offers/approvals/change orders/events/markup rule; a worker (assigned or holding a live offer) adds own offer, own change orders, authorized and my_comp_cents (own comp on the price the job runs on); the owning landlord adds own approval and the approved landlord price; the tenant nothing. v1 requests: {request_id, workflow_version: 1}.';
