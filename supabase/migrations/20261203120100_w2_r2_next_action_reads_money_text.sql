-- Wave 2 independent review, round 2 (PR #122), rebased on Cursor's round 3
-- (20261203110600_w2_review_round3_fixes). Round 3 already fixed, and this
-- file does not re-create: the expired-offer preview (has_open_offer_to_me,
-- M3), office-message links (can_link_office_message, minor 8), the former
-- owner's list (list_my_pending_approvals, minor 2) and the fresh TTL on an
-- answered question (mr_provide_info, minor 4).
--
-- Re-created here:
--   v2_is_bookable_worker   from 20261203100100: also requires Staff.active (minor 6).
--   v2_has_money_text       from 20261203110600: Cursor's patterns plus more (minor 10).
--   v2_next_action          from 20261203110600: a live open offer is the
--                           worker's respond_offer even while a question to
--                           the tenant / owner is unanswered; the asked party
--                           keeps answer_info alongside (minor 1).
--   get_request_workflow    from 20261203100200 (not re-created since): the
--                           worker object adds my_comp_cents, the assigned
--                           worker's comp on the price the job runs on, so
--                           "You'll earn" follows every approved change
--                           (M1 client side; contract amendment 2).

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
-- Diff vs 20261203110600: Cursor's patterns (a "$" next to a number, the
-- words dollar(s) / usd, a number next to cent(s)) plus: €/£ next to a
-- number, "us$", "bucks" after a number, and amounts with two decimals that
-- are not a clock time ("45.00", "1,200.50"; not "10.30 am").
CREATE OR REPLACE FUNCTION private.v2_has_money_text(p_text text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT COALESCE(
    p_text ~* '(\$\s?[0-9]|[0-9]\s?\$|\mdollars?\M|\musd\M|[0-9]\s*cents?\M|\mcents?\M\s*[0-9])'
    OR p_text ~ '[€£]\s?[0-9]|[0-9]\s?[€£]'
    OR p_text ~* '\mus\$\s?[0-9]|[0-9]\s?bucks\M'
    OR p_text ~* '(^|[^0-9.,])[0-9][0-9,]*\.[0-9]{2}(?![0-9.])(?!\s?(am|pm|a\.m|p\.m)\M)',
    false
  )
$function$;

REVOKE ALL ON FUNCTION private.v2_has_money_text(text) FROM public, anon, authenticated;

-- ── Minor 1: who acts next (diff vs 20261203110600 above the reviewing branch and the role mapping)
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
  v_ratify boolean;
  v_ratify_any boolean;
  v_actor text;
  v_action text;
  v_actor2 text;
  v_action2 text;
  v_my text;
  v_wait text;
  v_terminal boolean;
  v_info text;
BEGIN
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF NOT FOUND OR r.workflow_version <> 2 THEN
    RETURN jsonb_build_object('my_action', NULL, 'waiting_on', NULL);
  END IF;
  SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = p_request_id;
  v_owner := private.v2_request_landlord(p_request_id);
  v_terminal := r.work_stage IN ('closed', 'cancelled');
  -- The party asked a question in review keeps answer_info as their own action.
  v_info := CASE WHEN r.work_stage IN ('submitted', 'reviewing') THEN w.info_requested_from END;

  SELECT * INTO v_offer FROM public."MaintenanceJobOffers"
  WHERE request_id = p_request_id ORDER BY id DESC LIMIT 1;

  v_ratify_any := EXISTS (
    SELECT 1 FROM public."LandlordApprovals"
    WHERE request_id = p_request_id AND status = 'emergency_pending_ratification'
  );
  v_ratify := v_ratify_any AND EXISTS (
    SELECT 1 FROM public."LandlordApprovals"
    WHERE request_id = p_request_id
      AND status = 'emergency_pending_ratification'
      AND landlord_id = v_owner
  );

  CASE r.work_stage
    WHEN 'submitted' THEN
      v_actor := 'admin'; v_action := 'triage';
    WHEN 'reviewing' THEN
      -- Review r2 minor 1: a live open offer is the worker's to answer even
      -- while a question to the tenant / owner is unanswered.
      IF v_offer.status = 'open' AND (v_offer.expires_at IS NULL OR v_offer.expires_at > now()) THEN
        v_actor := 'worker'; v_action := 'respond_offer';
      ELSIF w.info_requested_from IS NOT NULL THEN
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
          AND v_approval.landlord_id = v_owner
          AND (v_approval.expires_at IS NULL OR v_approval.expires_at > now())
        THEN
          v_actor := 'landlord'; v_action := 'approve_price';
        ELSIF v_approval.status IN ('rejected', 'info_requested', 'reconsideration_requested', 'expired')
          OR (
            v_approval.status = 'pending'
            AND (
              v_approval.landlord_id IS DISTINCT FROM v_owner
              OR (v_approval.expires_at IS NOT NULL AND v_approval.expires_at <= now())
            )
          )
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
            AND v_approval.landlord_id = v_owner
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
              OR (
                v_approval.status = 'pending'
                AND (
                  v_approval.landlord_id IS DISTINCT FROM v_owner
                  OR (v_approval.expires_at IS NOT NULL AND v_approval.expires_at <= now())
                )
              )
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
        AND v_approval.landlord_id = v_owner
        AND (v_approval.expires_at IS NULL OR v_approval.expires_at > now())
      THEN
        v_actor := 'landlord'; v_action := 'approve_price';
      ELSIF (
          v_approval.status IN ('rejected', 'info_requested', 'reconsideration_requested', 'expired')
          OR (
            v_approval.status = 'pending'
            AND (
              v_approval.landlord_id IS DISTINCT FROM v_owner
              OR (v_approval.expires_at IS NOT NULL AND v_approval.expires_at <= now())
            )
          )
        )
        AND EXISTS (
          SELECT 1 FROM public."MaintenancePriceVersions"
          WHERE id = v_approval.price_version_id AND kind = 'final' AND status = 'proposed'
        )
      THEN
        v_actor := 'admin'; v_action := 'review_landlord_response';
      ELSIF v_ratify THEN
        v_actor := 'landlord'; v_action := 'ratify_emergency';
      ELSIF v_ratify_any THEN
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

REVOKE ALL ON FUNCTION private.v2_next_action(bigint, text) FROM public, anon, authenticated;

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

-- v2_next_action changed above: refresh the admin action that
-- 20261203110600 stores on each workflow row for admin_workflow_queue.
DO $$
DECLARE
  v_id bigint;
BEGIN
  FOR v_id IN
    SELECT request.id FROM public."MaintenanceRequests" AS request
    WHERE request.workflow_version = 2
      AND EXISTS (SELECT 1 FROM public."MaintenanceRequestWorkflow" AS w WHERE w.request_id = request.id)
  LOOP
    PERFORM private.v2_sync_workflow_action(v_id);
  END LOOP;
END;
$$;
