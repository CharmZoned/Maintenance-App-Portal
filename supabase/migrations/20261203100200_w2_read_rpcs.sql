-- Wave 2 / WS-2, group 3: read RPCs (docs/plans/maintenance-workflow-v2-rpc-contract.md
-- §1, §2, §5; amendment 1 items 2, 4, 6).
--
--   get_request_workflow(p_request_id)          role-shaped view of one request
--   list_my_offers()                            worker: own offers, open + closed in 14 days
--   list_my_pending_approvals()                 landlord: own approvals awaiting a decision
--   admin_workflow_queue(p_filter)              admin: one row per v2 request
--
-- Each role-shaped object carries exactly the contract's keys. Reads keep
-- working when the server switch is off (contract §0). A caller with no
-- approved role gets 42501; a request the caller cannot see gets P0002.
-- Money appears only where the contract puts it: the admin view (everything),
-- the worker's own offer amounts and own change-order deltas, and the
-- landlord's sent landlord price (plus the previously approved one).
-- Lists return [] (never NULL).

-- ── get_request_workflow ───────────────────────────────────────────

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
      )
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
  'W2 (contract §2): role-shaped workflow view of one request. Common keys for every party; admin adds versions/offers/approvals/change orders/events/markup rule; a worker (assigned or holding a live offer) adds own offer, own change orders, authorized; the owning landlord adds own approval and the approved landlord price; the tenant nothing. v1 requests: {request_id, workflow_version: 1}.';

-- ── list_my_offers ─────────────────────────────────────────────────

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
        'status', offer.status,
        'expires_at', offer.expires_at,
        'priority', request.priority
      )
      ORDER BY (offer.status IN ('open', 'countered', 'info_requested')) DESC, offer.created_at DESC, offer.id DESC
    )
    FROM public."MaintenanceJobOffers" AS offer
    JOIN public."MaintenanceRequests" AS request ON request.id = offer.request_id
    LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
    LEFT JOIN public."Properties" AS property ON property.id = COALESCE(request.property_id, unit.property_id)
    WHERE offer.staff_id = private.current_staff_id()
      AND (
        offer.status IN ('open', 'countered', 'info_requested')
        OR COALESCE(offer.responded_at, offer.updated_at) > now() - interval '14 days'
      )
  ), ARRAY[]::jsonb[]);
END;
$function$;

COMMENT ON FUNCTION public.list_my_offers() IS
  'W2 (contract §2): the calling worker''s offers, open ones plus those closed in the last 14 days. Own comp only; area_label is property name and city (no tenant).';

-- ── list_my_pending_approvals ──────────────────────────────────────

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
      AND approval.status IN ('pending', 'emergency_pending_ratification')
  ), ARRAY[]::jsonb[]);
END;
$function$;

COMMENT ON FUNCTION public.list_my_pending_approvals() IS
  'W2 (contract §2): the calling landlord''s approvals awaiting a decision (pending, or an emergency awaiting ratification). Landlord price only.';

-- ── admin_workflow_queue ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.admin_workflow_queue(p_filter text DEFAULT 'needs_office')
RETURNS jsonb[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_filter text := COALESCE(p_filter, 'needs_office');
BEGIN
  IF private.v2_viewer_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only the office has a workflow queue' USING ERRCODE = '42501';
  END IF;
  IF v_filter NOT IN ('needs_office', 'waiting_worker', 'waiting_landlord', 'all_open') THEN
    RAISE EXCEPTION 'Unknown queue filter' USING ERRCODE = '22023', HINT = 'p_filter';
  END IF;

  RETURN COALESCE((
    SELECT array_agg(row_json ORDER BY sort_at DESC, request_id DESC)
    FROM (
      SELECT request.id AS request_id,
             next.updated_at AS sort_at,
             jsonb_build_object(
               'request_id', request.id,
               'request_number', request.request_number,
               'title', request.title,
               'work_stage', request.work_stage,
               'my_action', next.action -> 'my_action',
               'waiting_on', next.action -> 'waiting_on',
               'priority', request.priority,
               'is_emergency', COALESCE(workflow.emergency_version_id IS NOT NULL AND workflow.emergency_until > now(), false),
               'current_landlord_price_cents', current_version.landlord_price_cents,
               'markup_flag', current_version.markup_flag,
               'updated_at', next.updated_at
             ) AS row_json,
             next.action
      FROM public."MaintenanceRequests" AS request
      LEFT JOIN public."MaintenanceRequestWorkflow" AS workflow ON workflow.request_id = request.id
      LEFT JOIN public."MaintenancePriceVersions" AS current_version
        ON current_version.id = workflow.current_price_version_id
      CROSS JOIN LATERAL (
        SELECT private.v2_next_action(request.id, 'admin') AS action,
               GREATEST(
                 request.created_at,
                 workflow.updated_at,
                 (SELECT max(event.created_at) FROM public."MaintenanceWorkflowEvents" AS event
                   WHERE event.request_id = request.id)
               ) AS updated_at
      ) AS next
      WHERE request.workflow_version = 2
        AND request.work_stage NOT IN ('closed', 'cancelled')
    ) AS queue
    WHERE CASE v_filter
      WHEN 'needs_office' THEN queue.action ->> 'my_action' IS NOT NULL
      WHEN 'waiting_worker' THEN queue.action ->> 'waiting_on' = 'worker'
      WHEN 'waiting_landlord' THEN queue.action ->> 'waiting_on' = 'landlord'
      ELSE true
    END
  ), ARRAY[]::jsonb[]);
END;
$function$;

COMMENT ON FUNCTION public.admin_workflow_queue(text) IS
  'W2 (contract §2): admin queue, one row per open v2 request; filters needs_office | waiting_worker | waiting_landlord | all_open (22023 otherwise).';
