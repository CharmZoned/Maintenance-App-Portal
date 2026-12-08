-- Wave 2 / WS-2: private helpers + public Ticket workflow RPCs
-- (docs/plans/maintenance-workflow-v2-rpc-contract.md including Amendment 1).

-- ═══════════════════════════════════════════════════════════════════
-- Private helpers
-- ═══════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION private.w2_require_feature()
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT private.maintenance_workflow_v2_enabled() THEN
    RAISE EXCEPTION 'The new maintenance workflow is not enabled'
      USING ERRCODE = 'P0001', HINT = 'FEATURE_OFF';
  END IF;
END;
$function$;

COMMENT ON FUNCTION private.w2_require_feature() IS
  'Raises P0001 HINT FEATURE_OFF when Settings.maintenance_workflow_v2_enabled is not true.';

REVOKE ALL ON FUNCTION private.w2_require_feature() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.w2_require_admin()
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT private.is_admin() THEN
    RAISE EXCEPTION 'Only the office can do this' USING ERRCODE = '42501';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.w2_require_admin() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.w2_lock_request(p_id bigint)
RETURNS public."MaintenanceRequests"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_row public."MaintenanceRequests";
BEGIN
  SELECT * INTO v_row
  FROM public."MaintenanceRequests" AS request
  WHERE request.id = p_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.workflow_version IS DISTINCT FROM 2 THEN
    RAISE EXCEPTION 'This request is not on the new workflow'
      USING ERRCODE = 'P0001', HINT = 'NOT_V2';
  END IF;
  RETURN v_row;
END;
$function$;

REVOKE ALL ON FUNCTION private.w2_lock_request(bigint) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.w2_envelope(
  p_request_id bigint,
  p_row_version integer,
  p_work_stage text,
  p_result jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO ''
AS $function$
  SELECT jsonb_build_object(
    'request_id', p_request_id,
    'row_version', p_row_version,
    'work_stage', p_work_stage,
    'result', COALESCE(p_result, '{}'::jsonb)
  )
$function$;

REVOKE ALL ON FUNCTION private.w2_envelope(bigint, integer, text, jsonb) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.w2_write_event(
  p_request_id bigint,
  p_event_type text,
  p_axis text,
  p_from_state text,
  p_to_state text,
  p_entity text DEFAULT NULL,
  p_entity_id bigint DEFAULT NULL,
  p_payload jsonb DEFAULT '{}'::jsonb,
  p_reason text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  INSERT INTO public."MaintenanceWorkflowEvents" (
    request_id, event_type, axis, from_state, to_state,
    entity, entity_id, actor_user_id, actor_role, payload, reason
  ) VALUES (
    p_request_id, p_event_type, p_axis, p_from_state, p_to_state,
    p_entity, p_entity_id, auth.uid(), private.current_role()::text,
    COALESCE(p_payload, '{}'::jsonb), p_reason
  );
END;
$function$;

REVOKE ALL ON FUNCTION private.w2_write_event(bigint, text, text, text, text, text, bigint, jsonb, text)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.w2_ensure_workflow_row(p_request_id bigint)
RETURNS public."MaintenanceRequestWorkflow"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_row public."MaintenanceRequestWorkflow";
BEGIN
  INSERT INTO public."MaintenanceRequestWorkflow" (request_id)
  VALUES (p_request_id)
  ON CONFLICT (request_id) DO NOTHING;

  SELECT * INTO v_row
  FROM public."MaintenanceRequestWorkflow" AS workflow
  WHERE workflow.request_id = p_request_id
  FOR UPDATE;
  RETURN v_row;
END;
$function$;

REVOKE ALL ON FUNCTION private.w2_ensure_workflow_row(bigint) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.w2_assert_version(
  p_row public."MaintenanceRequests",
  p_expected_version integer
)
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
BEGIN
  IF p_expected_version IS NULL OR p_row.row_version IS DISTINCT FROM p_expected_version THEN
    RAISE EXCEPTION 'This request changed; refresh and try again'
      USING ERRCODE = 'P0001', HINT = 'SUPERSEDED';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.w2_assert_version(public."MaintenanceRequests", integer)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.w2_can_see_request(p_request_id bigint)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF private.can_select_maintenance_request(p_request_id) THEN
    RETURN true;
  END IF;
  -- Worker with an open offer (limited preview path).
  IF private.current_role() = 'maintenance'::public.app_role
    AND EXISTS (
      SELECT 1
      FROM public."MaintenanceJobOffers" AS offer
      WHERE offer.request_id = p_request_id
        AND offer.staff_id = private.current_staff_id()
        AND offer.status IN ('open', 'countered', 'info_requested')
    )
  THEN
    RETURN true;
  END IF;
  -- Offered via workflow pointer (technician-first path before a price exists).
  IF private.current_role() = 'maintenance'::public.app_role
    AND EXISTS (
      SELECT 1
      FROM public."MaintenanceRequestWorkflow" AS workflow
      WHERE workflow.request_id = p_request_id
        AND workflow.offered_staff_id = private.current_staff_id()
    )
  THEN
    RETURN true;
  END IF;
  RETURN false;
END;
$function$;

REVOKE ALL ON FUNCTION private.w2_can_see_request(bigint) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.w2_worker_may_quote(p_request_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT
    private.current_role() = 'maintenance'::public.app_role
    AND private.current_staff_id() IS NOT NULL
    AND (
      EXISTS (
        SELECT 1 FROM public."MaintenanceRequests" AS request
        WHERE request.id = p_request_id
          AND request.assigned_staff_id = private.current_staff_id()
      )
      OR EXISTS (
        SELECT 1 FROM public."MaintenanceJobOffers" AS offer
        WHERE offer.request_id = p_request_id
          AND offer.staff_id = private.current_staff_id()
          AND offer.status IN ('open', 'countered', 'info_requested')
      )
      OR EXISTS (
        SELECT 1 FROM public."MaintenanceRequestWorkflow" AS workflow
        WHERE workflow.request_id = p_request_id
          AND workflow.offered_staff_id = private.current_staff_id()
      )
    )
$function$;

REVOKE ALL ON FUNCTION private.w2_worker_may_quote(bigint) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.w2_setting_int(p_key text, p_default integer)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT COALESCE(
    (
      SELECT NULLIF(trim(setting.value), '')::integer
      FROM public."Settings" AS setting
      WHERE setting.key = p_key
    ),
    p_default
  )
$function$;

REVOKE ALL ON FUNCTION private.w2_setting_int(text, integer) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.w2_copy_quote_media(
  p_from_version_id bigint,
  p_to_version_id bigint
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  INSERT INTO public."MaintenanceQuoteMedia" (price_version_id, photo_id, sort_no)
  SELECT p_to_version_id, media.photo_id, media.sort_no
  FROM public."MaintenanceQuoteMedia" AS media
  WHERE media.price_version_id = p_from_version_id
  ON CONFLICT (price_version_id, photo_id) DO NOTHING;
END;
$function$;

REVOKE ALL ON FUNCTION private.w2_copy_quote_media(bigint, bigint) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.w2_set_stage(
  p_id bigint,
  p_stage text,
  p_extra text DEFAULT NULL
)
RETURNS public."MaintenanceRequests"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_row public."MaintenanceRequests";
  v_sql text;
BEGIN
  v_sql := format(
    'UPDATE public."MaintenanceRequests" SET work_stage = $1, status = private.legacy_status_for_stage($1)%s WHERE id = $2 RETURNING *',
    COALESCE(p_extra, '')
  );
  EXECUTE v_sql INTO v_row USING p_stage, p_id;
  RETURN v_row;
END;
$function$;

REVOKE ALL ON FUNCTION private.w2_set_stage(bigint, text, text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.w2_compute_actions(
  p_request public."MaintenanceRequests",
  p_workflow public."MaintenanceRequestWorkflow",
  p_role text
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_my_action text := NULL;
  v_waiting_on text := NULL;
  v_pending_approval boolean := false;
  v_landlord_response boolean := false;
  v_tech_approved boolean := false;
  v_has_proposed boolean := false;
  v_open_offer boolean := false;
BEGIN
  SELECT EXISTS (
    SELECT 1 FROM public."LandlordApprovals" AS approval
    WHERE approval.request_id = p_request.id AND approval.status = 'pending'
  ) INTO v_pending_approval;

  -- Latest landlord decision needs office follow-up (reject / ask / reconsider).
  SELECT EXISTS (
    SELECT 1
    FROM public."LandlordApprovals" AS approval
    WHERE approval.request_id = p_request.id
      AND approval.status IN ('rejected', 'info_requested', 'reconsideration_requested')
      AND NOT EXISTS (
        SELECT 1
        FROM public."LandlordApprovals" AS newer
        WHERE newer.request_id = p_request.id
          AND newer.id > approval.id
          AND newer.status IN ('pending', 'approved')
      )
  ) INTO v_landlord_response;

  -- Tech approval is an event on the technician version, not the current
  -- pointer (packaging replaces current_price_version_id with the landlord package).
  SELECT EXISTS (
    SELECT 1
    FROM public."MaintenanceWorkflowEvents" AS event
    WHERE event.request_id = p_request.id
      AND event.event_type = 'tech_quote_approved'
      AND NOT EXISTS (
        SELECT 1
        FROM public."MaintenanceWorkflowEvents" AS later
        WHERE later.request_id = p_request.id
          AND later.event_type = 'tech_quote_rejected'
          AND later.entity_id IS NOT DISTINCT FROM event.entity_id
          AND later.id > event.id
      )
  ) INTO v_tech_approved;

  SELECT EXISTS (
    SELECT 1 FROM public."MaintenancePriceVersions" AS version
    WHERE version.request_id = p_request.id AND version.status = 'proposed'
  ) INTO v_has_proposed;

  SELECT EXISTS (
    SELECT 1 FROM public."MaintenanceJobOffers" AS offer
    WHERE offer.request_id = p_request.id
      AND offer.status IN ('open', 'countered', 'info_requested')
  ) INTO v_open_offer;

  CASE p_request.work_stage
    WHEN 'submitted' THEN
      IF p_role = 'admin' THEN v_my_action := 'triage'; END IF;
      IF p_role = 'tenant' THEN v_waiting_on := 'office'; END IF;
    WHEN 'reviewing' THEN
      IF v_pending_approval THEN
        IF p_role = 'landlord' THEN v_my_action := 'approve_price'; END IF;
        IF p_role = 'admin' THEN v_waiting_on := 'landlord'; END IF;
        IF p_role IN ('tenant', 'maintenance', 'worker') THEN v_waiting_on := 'office'; END IF;
      ELSIF v_landlord_response THEN
        IF p_role = 'admin' THEN v_my_action := 'review_landlord_response'; END IF;
        IF p_role = 'tenant' THEN v_waiting_on := 'office'; END IF;
        IF p_role = 'landlord' THEN v_waiting_on := 'office'; END IF;
      ELSIF v_tech_approved THEN
        IF p_role = 'admin' THEN v_my_action := 'package_landlord_quote'; END IF;
        IF p_role = 'tenant' THEN v_waiting_on := 'office'; END IF;
      ELSIF v_has_proposed AND p_workflow.current_price_version_id IS NOT NULL THEN
        IF p_role = 'admin' THEN v_my_action := 'review_tech_quote'; END IF;
        IF p_role = 'tenant' THEN v_waiting_on := 'office'; END IF;
      ELSIF p_workflow.offered_staff_id IS NOT NULL OR v_open_offer THEN
        IF p_role = 'admin' THEN
          v_my_action := 'await_tech_quote';
          v_waiting_on := 'worker';
        END IF;
        IF p_role = 'maintenance' THEN v_my_action := 'submit_quote'; END IF;
        IF p_role = 'tenant' THEN v_waiting_on := 'office'; END IF;
      ELSE
        IF p_role = 'admin' THEN v_my_action := 'price_and_offer'; END IF;
        IF p_role = 'tenant' THEN v_waiting_on := 'office'; END IF;
      END IF;
    WHEN 'authorized' THEN
      IF p_role = 'admin' THEN v_my_action := 'schedule_visit'; END IF;
      IF p_role = 'tenant' THEN v_waiting_on := 'office'; END IF;
    WHEN 'scheduled' THEN
      IF p_role = 'maintenance' THEN v_my_action := 'start_work'; END IF;
      IF p_role = 'tenant' THEN v_waiting_on := 'worker'; END IF;
    WHEN 'in_progress' THEN
      IF p_role = 'maintenance' THEN v_my_action := 'complete_work'; END IF;
      IF p_role = 'tenant' THEN v_waiting_on := 'worker'; END IF;
    WHEN 'on_hold' THEN
      IF p_role = 'admin' THEN v_my_action := 'resolve_hold'; END IF;
      IF p_role = 'maintenance' THEN v_my_action := 'resume_work'; END IF;
      IF p_role = 'tenant' THEN v_waiting_on := 'worker'; END IF;
    WHEN 'work_completed' THEN
      IF p_role = 'admin' THEN v_my_action := 'verify_completion'; END IF;
      IF p_role = 'tenant' THEN
        IF p_request.tenant_fix_response IS NULL THEN
          v_my_action := 'confirm_fix';
        END IF;
      END IF;
    ELSE
      NULL;
  END CASE;

  -- Role-safety: tenant/worker never see waiting_on = landlord.
  IF p_role IN ('tenant', 'maintenance', 'worker') AND v_waiting_on = 'landlord' THEN
    v_waiting_on := 'office';
  END IF;

  RETURN jsonb_build_object('my_action', to_jsonb(v_my_action), 'waiting_on', to_jsonb(v_waiting_on));
END;
$function$;

REVOKE ALL ON FUNCTION private.w2_compute_actions(public."MaintenanceRequests", public."MaintenanceRequestWorkflow", text)
  FROM public, anon, authenticated;

-- ═══════════════════════════════════════════════════════════════════
-- get_request_workflow (read; works when flag off for existing v2 rows)
-- ═══════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.get_request_workflow(p_request_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_request public."MaintenanceRequests";
  v_workflow public."MaintenanceRequestWorkflow";
  v_role text;
  v_actions jsonb;
  v_out jsonb;
  v_visit jsonb;
  v_approval record;
  v_version record;
BEGIN
  IF auth.uid() IS NULL OR private.current_role() IS NULL THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT * INTO v_request
  FROM public."MaintenanceRequests" AS request
  WHERE request.id = p_request_id;
  IF NOT FOUND OR NOT private.w2_can_see_request(p_request_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;

  IF v_request.workflow_version IS DISTINCT FROM 2 THEN
    RETURN jsonb_build_object(
      'request_id', v_request.id,
      'workflow_version', COALESCE(v_request.workflow_version, 1)
    );
  END IF;

  v_role := private.current_role()::text;
  SELECT * INTO v_workflow
  FROM public."MaintenanceRequestWorkflow" AS workflow
  WHERE workflow.request_id = p_request_id;

  v_actions := private.w2_compute_actions(v_request, v_workflow, v_role);

  SELECT jsonb_build_object(
    'visit_no', visit.visit_no,
    'window_start', visit.window_start,
    'window_end', visit.window_end,
    'status', visit.status
  )
  INTO v_visit
  FROM public."MaintenanceVisits" AS visit
  WHERE visit.request_id = p_request_id AND visit.status = 'planned'
  ORDER BY visit.visit_no DESC
  LIMIT 1;

  v_out := jsonb_build_object(
    'request_id', v_request.id,
    'workflow_version', 2,
    'work_stage', v_request.work_stage,
    'row_version', v_request.row_version,
    'viewer_role', v_role,
    'my_action', v_actions -> 'my_action',
    'waiting_on', v_actions -> 'waiting_on',
    'hold_kind', to_jsonb(v_request.hold_kind),
    'is_emergency', (
      v_workflow.emergency_version_id IS NOT NULL
      AND v_workflow.emergency_until IS NOT NULL
      AND v_workflow.emergency_until > now()
    ),
    'visit', COALESCE(v_visit, 'null'::jsonb)
  );

  IF v_role = 'admin' THEN
    v_out := v_out || jsonb_build_object(
      'current_version_id', v_workflow.current_price_version_id,
      'approved_version_id', v_workflow.approved_price_version_id,
      'info_requested_from', v_workflow.info_requested_from,
      'emergency', CASE
        WHEN v_workflow.emergency_version_id IS NULL THEN NULL
        ELSE jsonb_build_object(
          'version_id', v_workflow.emergency_version_id,
          'until', v_workflow.emergency_until,
          'reason', v_workflow.emergency_reason
        )
      END,
      'versions', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', version.id,
          'version_no', version.version_no,
          'kind', version.kind,
          'status', version.status,
          'worker_comp_cents', version.worker_comp_cents,
          'materials_cents', version.materials_cents,
          'markup_bps', version.markup_bps,
          'markup_cents', version.markup_cents,
          'landlord_price_cents', version.landlord_price_cents,
          'markup_flag', version.markup_flag,
          'created_at', version.created_at
        ) ORDER BY version.version_no DESC)
        FROM public."MaintenancePriceVersions" AS version
        WHERE version.request_id = p_request_id
      ), '[]'::jsonb),
      'approvals', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', approval.id,
          'status', approval.status,
          'landlord_price_cents', approval.landlord_price_cents,
          'expires_at', approval.expires_at,
          'price_version_id', approval.price_version_id
        ) ORDER BY approval.id DESC)
        FROM public."LandlordApprovals" AS approval
        WHERE approval.request_id = p_request_id
      ), '[]'::jsonb),
      'events', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
          'id', event.id,
          'event_type', event.event_type,
          'from_state', event.from_state,
          'to_state', event.to_state,
          'created_at', event.created_at
        ) ORDER BY event.id DESC)
        FROM (
          SELECT * FROM public."MaintenanceWorkflowEvents" AS event
          WHERE event.request_id = p_request_id
          ORDER BY event.id DESC
          LIMIT 100
        ) AS event
      ), '[]'::jsonb)
    );
  ELSIF v_role = 'maintenance' THEN
    v_out := v_out || jsonb_build_object(
      'authorized', v_request.work_stage IN (
        'authorized', 'scheduled', 'in_progress', 'on_hold', 'work_completed', 'closed'
      ),
      'my_offer', (
        SELECT jsonb_build_object(
          'offer_id', offer.id,
          'status', offer.status,
          'worker_amount_cents', offer.worker_amount_cents,
          'expires_at', offer.expires_at,
          'scope_text', NULL
        )
        FROM public."MaintenanceJobOffers" AS offer
        WHERE offer.request_id = p_request_id
          AND offer.staff_id = private.current_staff_id()
        ORDER BY offer.id DESC
        LIMIT 1
      )
    );
  ELSIF v_role = 'landlord' THEN
    SELECT approval.id, approval.status, approval.landlord_price_cents,
           approval.scope_text, approval.expires_at, approval.price_version_id
    INTO v_approval
    FROM public."LandlordApprovals" AS approval
    WHERE approval.request_id = p_request_id
      AND approval.landlord_id = private.current_landlord_id()
      AND approval.status <> 'not_requested'
    ORDER BY approval.id DESC
    LIMIT 1;

    SELECT version.landlord_price_cents INTO v_version
    FROM public."MaintenancePriceVersions" AS version
    WHERE version.id = v_workflow.approved_price_version_id;

    v_out := v_out || jsonb_build_object(
      'my_approval', CASE
        WHEN v_approval.id IS NULL THEN NULL
        ELSE jsonb_build_object(
          'approval_id', v_approval.id,
          'status', v_approval.status,
          'kind', 'initial',
          'landlord_price_cents', v_approval.landlord_price_cents,
          'previous_approved_cents', NULL,
          'scope_text', v_approval.scope_text,
          'expires_at', v_approval.expires_at
        )
      END,
      'approved_price_cents', v_version.landlord_price_cents
    );
  END IF;
  -- tenant: no extra money keys

  RETURN v_out;
END;
$function$;

COMMENT ON FUNCTION public.get_request_workflow(bigint) IS
  'Role-shaped v2 workflow view. Money only for entitled roles. v1 rows return workflow_version: 1 only.';

REVOKE ALL ON FUNCTION public.get_request_workflow(bigint) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.get_request_workflow(bigint) TO authenticated, service_role;

-- ═══════════════════════════════════════════════════════════════════
-- Mutations
-- ═══════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.mr_triage(
  p_request_id bigint,
  p_priority text,
  p_category text,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_hash text;
  v_cached jsonb;
  v_row public."MaintenanceRequests";
  v_from text;
  v_out jsonb;
BEGIN
  PERFORM private.w2_require_feature();
  PERFORM private.w2_require_admin();

  v_hash := private.idem_request_hash(jsonb_build_object(
    'request_id', p_request_id,
    'priority', p_priority,
    'category', p_category,
    'expected_version', p_expected_version
  ));
  v_cached := private.idem_lookup('mr_triage', p_idempotency_key, v_hash);
  IF v_cached IS NOT NULL THEN RETURN v_cached; END IF;

  v_row := private.w2_lock_request(p_request_id);
  PERFORM private.w2_assert_version(v_row, p_expected_version);
  PERFORM private.w2_ensure_workflow_row(p_request_id);

  IF v_row.work_stage NOT IN ('submitted', 'reviewing') THEN
    RAISE EXCEPTION 'This request cannot be triaged from its current stage'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  IF p_priority IS NOT NULL THEN
    p_priority := initcap(lower(trim(p_priority)));
    IF p_priority NOT IN ('Low', 'Normal', 'High', 'Urgent') THEN
      RAISE EXCEPTION 'Invalid priority' USING ERRCODE = '22023', HINT = 'priority';
    END IF;
  END IF;

  v_from := v_row.work_stage;
  PERFORM set_config('lg.mr_flow', 'v2_triage', true);

  UPDATE public."MaintenanceRequests" AS request
  SET
    work_stage = 'reviewing',
    status = private.legacy_status_for_stage('reviewing'),
    priority = COALESCE(p_priority, request.priority),
    category = COALESCE(p_category, request.category)
  WHERE request.id = p_request_id
  RETURNING * INTO v_row;

  PERFORM private.w2_write_event(
    p_request_id, 'triaged', 'operational', v_from, 'reviewing',
    'request', p_request_id,
    jsonb_build_object('priority', v_row.priority, 'category', v_row.category),
    NULL
  );

  v_out := private.w2_envelope(v_row.id, v_row.row_version, v_row.work_stage, '{}'::jsonb);
  RETURN private.idem_store('mr_triage', p_idempotency_key, v_hash, v_out);
END;
$function$;

CREATE OR REPLACE FUNCTION public.mr_technician_submit_quote(
  p_request_id bigint,
  p_lines jsonb,
  p_note text,
  p_photo_ids bigint[],
  p_scope_text text,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_hash text;
  v_cached jsonb;
  v_row public."MaintenanceRequests";
  v_workflow public."MaintenanceRequestWorkflow";
  v_version_id bigint;
  v_open_id bigint;
  v_photo_id bigint;
  v_sort int := 0;
  v_out jsonb;
BEGIN
  PERFORM private.w2_require_feature();

  IF NOT private.w2_worker_may_quote(p_request_id) THEN
    RAISE EXCEPTION 'Only the assigned or offered technician can submit a quote'
      USING ERRCODE = '42501';
  END IF;

  v_hash := private.idem_request_hash(jsonb_build_object(
    'request_id', p_request_id,
    'lines', p_lines,
    'note', p_note,
    'photo_ids', to_jsonb(p_photo_ids),
    'scope_text', p_scope_text,
    'expected_version', p_expected_version
  ));
  v_cached := private.idem_lookup('mr_technician_submit_quote', p_idempotency_key, v_hash);
  IF v_cached IS NOT NULL THEN RETURN v_cached; END IF;

  v_row := private.w2_lock_request(p_request_id);
  PERFORM private.w2_assert_version(v_row, p_expected_version);
  v_workflow := private.w2_ensure_workflow_row(p_request_id);

  IF v_row.work_stage NOT IN ('submitted', 'reviewing') THEN
    RAISE EXCEPTION 'A quote cannot be submitted from this stage'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) < 1 THEN
    RAISE EXCEPTION 'Quote lines are required' USING ERRCODE = '22023', HINT = 'p_lines';
  END IF;

  -- Supersede any open proposed version so the unique open-version index allows a new one.
  UPDATE public."MaintenancePriceVersions" AS version
  SET status = 'superseded'
  WHERE version.request_id = p_request_id
    AND version.status IN ('draft', 'proposed');

  PERFORM set_config('lg.mr_flow', 'v2_tech_quote', true);

  v_version_id := private.create_price_version(
    p_request_id,
    'initial',
    'proposed',
    p_lines,
    0,          -- markup_bps: tech quote is cost-only
    NULL,       -- markup_flat
    NULL,       -- override
    'override',
    NULL,
    NULL,
    p_scope_text,
    NULL,
    p_idempotency_key
  );

  IF p_photo_ids IS NOT NULL THEN
    FOREACH v_photo_id IN ARRAY p_photo_ids LOOP
      IF NOT EXISTS (
        SELECT 1 FROM public."MaintenanceRequestPhotos" AS photo
        WHERE photo.id = v_photo_id AND photo.maintenance_request_id = p_request_id
      ) THEN
        RAISE EXCEPTION 'Photo does not belong to this request'
          USING ERRCODE = '22023', HINT = 'p_photo_ids';
      END IF;
      v_sort := v_sort + 1;
      INSERT INTO public."MaintenanceQuoteMedia" (price_version_id, photo_id, sort_no)
      VALUES (v_version_id, v_photo_id, v_sort)
      ON CONFLICT (price_version_id, photo_id) DO NOTHING;
    END LOOP;
  END IF;

  UPDATE public."MaintenanceRequestWorkflow" AS workflow
  SET
    current_price_version_id = v_version_id,
    offered_staff_id = COALESCE(workflow.offered_staff_id, private.current_staff_id())
  WHERE workflow.request_id = p_request_id;

  IF v_row.work_stage = 'submitted' THEN
    UPDATE public."MaintenanceRequests" AS request
    SET work_stage = 'reviewing', status = private.legacy_status_for_stage('reviewing')
    WHERE request.id = p_request_id
    RETURNING * INTO v_row;
  ELSE
    -- Touch to bump row_version even when stage stays reviewing.
    UPDATE public."MaintenanceRequests" AS request
    SET work_stage = 'reviewing', status = private.legacy_status_for_stage('reviewing')
    WHERE request.id = p_request_id
    RETURNING * INTO v_row;
  END IF;

  PERFORM private.w2_write_event(
    p_request_id, 'tech_quote_submitted', 'approval', v_row.work_stage, 'reviewing',
    'price_version', v_version_id,
    jsonb_build_object('version_id', v_version_id, 'note', p_note),
    p_note
  );

  v_out := private.w2_envelope(
    v_row.id, v_row.row_version, v_row.work_stage,
    jsonb_build_object('version_id', v_version_id)
  );
  RETURN private.idem_store('mr_technician_submit_quote', p_idempotency_key, v_hash, v_out);
END;
$function$;

CREATE OR REPLACE FUNCTION public.mr_admin_approve_tech_quote(
  p_request_id bigint,
  p_version_id bigint,
  p_decision text,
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
  v_hash text;
  v_cached jsonb;
  v_row public."MaintenanceRequests";
  v_workflow public."MaintenanceRequestWorkflow";
  v_version public."MaintenancePriceVersions";
  v_out jsonb;
BEGIN
  PERFORM private.w2_require_feature();
  PERFORM private.w2_require_admin();

  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject') THEN
    RAISE EXCEPTION 'Decision must be approve or reject'
      USING ERRCODE = '22023', HINT = 'p_decision';
  END IF;

  v_hash := private.idem_request_hash(jsonb_build_object(
    'request_id', p_request_id,
    'version_id', p_version_id,
    'decision', p_decision,
    'reason', p_reason,
    'expected_version', p_expected_version
  ));
  v_cached := private.idem_lookup('mr_admin_approve_tech_quote', p_idempotency_key, v_hash);
  IF v_cached IS NOT NULL THEN RETURN v_cached; END IF;

  v_row := private.w2_lock_request(p_request_id);
  PERFORM private.w2_assert_version(v_row, p_expected_version);
  v_workflow := private.w2_ensure_workflow_row(p_request_id);

  IF v_row.work_stage <> 'reviewing' THEN
    RAISE EXCEPTION 'Tech quote review is only available while reviewing'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  SELECT * INTO v_version
  FROM public."MaintenancePriceVersions" AS version
  WHERE version.id = p_version_id AND version.request_id = p_request_id
  FOR UPDATE;
  IF NOT FOUND OR v_version.status <> 'proposed' THEN
    RAISE EXCEPTION 'This quote is no longer available'
      USING ERRCODE = 'P0001', HINT = 'SUPERSEDED';
  END IF;

  PERFORM set_config('lg.mr_flow', 'v2_tech_quote_review', true);

  IF p_decision = 'reject' THEN
    UPDATE public."MaintenancePriceVersions"
    SET status = 'rejected'
    WHERE id = p_version_id;

    UPDATE public."MaintenanceRequestWorkflow"
    SET current_price_version_id = NULL
    WHERE request_id = p_request_id
      AND current_price_version_id = p_version_id;

    PERFORM private.w2_write_event(
      p_request_id, 'tech_quote_rejected', 'approval', 'reviewing', 'reviewing',
      'price_version', p_version_id, jsonb_build_object('version_id', p_version_id), p_reason
    );
  ELSE
    -- Approve: status stays proposed; pointer + event mark admin acceptance.
    UPDATE public."MaintenanceRequestWorkflow"
    SET current_price_version_id = p_version_id
    WHERE request_id = p_request_id;

    PERFORM private.w2_write_event(
      p_request_id, 'tech_quote_approved', 'approval', 'reviewing', 'reviewing',
      'price_version', p_version_id, jsonb_build_object('version_id', p_version_id), p_reason
    );
  END IF;

  UPDATE public."MaintenanceRequests"
  SET work_stage = 'reviewing', status = private.legacy_status_for_stage('reviewing')
  WHERE id = p_request_id
  RETURNING * INTO v_row;

  v_out := private.w2_envelope(
    v_row.id, v_row.row_version, v_row.work_stage,
    jsonb_build_object('decision', p_decision, 'version_id', p_version_id)
  );
  RETURN private.idem_store('mr_admin_approve_tech_quote', p_idempotency_key, v_hash, v_out);
END;
$function$;

CREATE OR REPLACE FUNCTION public.mr_admin_package_landlord_quote(
  p_request_id bigint,
  p_version_id bigint,
  p_markup_bps integer,
  p_markup_flat_cents bigint,
  p_landlord_override_cents bigint,
  p_note text,
  p_scope_landlord text,
  p_expires_at timestamptz,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_hash text;
  v_cached jsonb;
  v_row public."MaintenanceRequests";
  v_workflow public."MaintenanceRequestWorkflow";
  v_tech public."MaintenancePriceVersions";
  v_lines jsonb;
  v_new_id bigint;
  v_landlord_id bigint;
  v_price bigint;
  v_approval_id bigint;
  v_expires timestamptz;
  v_ttl_hours integer;
  v_out jsonb;
  v_bps integer;
  v_flat bigint;
  v_source text;
  v_rule record;
BEGIN
  PERFORM private.w2_require_feature();
  PERFORM private.w2_require_admin();

  v_hash := private.idem_request_hash(jsonb_build_object(
    'request_id', p_request_id,
    'version_id', p_version_id,
    'markup_bps', p_markup_bps,
    'markup_flat_cents', p_markup_flat_cents,
    'landlord_override_cents', p_landlord_override_cents,
    'note', p_note,
    'scope_landlord', p_scope_landlord,
    'expires_at', p_expires_at,
    'expected_version', p_expected_version
  ));
  v_cached := private.idem_lookup('mr_admin_package_landlord_quote', p_idempotency_key, v_hash);
  IF v_cached IS NOT NULL THEN RETURN v_cached; END IF;

  v_row := private.w2_lock_request(p_request_id);
  PERFORM private.w2_assert_version(v_row, p_expected_version);
  v_workflow := private.w2_ensure_workflow_row(p_request_id);

  IF v_row.work_stage <> 'reviewing' THEN
    RAISE EXCEPTION 'Landlord packaging is only available while reviewing'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public."MaintenanceWorkflowEvents" AS event
    WHERE event.request_id = p_request_id
      AND event.event_type = 'tech_quote_approved'
      AND event.entity_id = p_version_id
  ) THEN
    RAISE EXCEPTION 'Approve the technician quote before packaging for the landlord'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  SELECT * INTO v_tech
  FROM public."MaintenancePriceVersions" AS version
  WHERE version.id = p_version_id AND version.request_id = p_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Quote version not found' USING ERRCODE = 'P0002';
  END IF;

  SELECT COALESCE(jsonb_agg(jsonb_build_object(
    'kind', line.kind,
    'description', line.description,
    'amount_cents', line.amount_cents,
    'markup_applies', line.markup_applies
  ) ORDER BY line.line_no), '[]'::jsonb)
  INTO v_lines
  FROM public."MaintenancePriceLines" AS line
  WHERE line.version_id = p_version_id;

  SELECT property.landlord_id INTO v_landlord_id
  FROM public."MaintenanceRequests" AS request
  LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
  LEFT JOIN public."Properties" AS property
    ON property.id = COALESCE(request.property_id, unit.property_id)
  WHERE request.id = p_request_id;
  IF v_landlord_id IS NULL THEN
    RAISE EXCEPTION 'This request has no landlord' USING ERRCODE = '22023';
  END IF;

  -- Free the open-version slot: supersede the approved tech quote.
  UPDATE public."MaintenancePriceVersions"
  SET status = 'superseded'
  WHERE id = p_version_id AND status = 'proposed';

  -- Withdraw any open approvals.
  UPDATE public."LandlordApprovals"
  SET status = 'superseded'
  WHERE request_id = p_request_id
    AND status IN ('not_requested', 'pending', 'info_requested', 'reconsideration_requested');

  PERFORM set_config('lg.mr_flow', 'v2_landlord_package', true);

  v_bps := p_markup_bps;
  v_flat := p_markup_flat_cents;
  IF v_bps IS NULL AND v_flat IS NULL AND p_landlord_override_cents IS NULL THEN
    SELECT * INTO v_rule FROM private.resolve_markup_rule(p_request_id);
    v_bps := v_rule.markup_bps;
    v_source := COALESCE(v_rule.markup_source, 'rule:' || v_rule.rule_id::text);
  ELSIF p_landlord_override_cents IS NOT NULL THEN
    v_source := 'override';
    IF v_bps IS NULL AND v_flat IS NULL THEN
      v_bps := 0;
    END IF;
  ELSIF v_flat IS NOT NULL THEN
    v_source := 'custom_flat';
    v_bps := NULL;
  ELSE
    v_source := 'override';
  END IF;

  v_new_id := private.create_price_version(
    p_request_id,
    'initial',
    'proposed',
    v_lines,
    v_bps,
    v_flat,
    p_landlord_override_cents,
    v_source,
    p_note,
    p_version_id,
    v_tech.scope_text_worker,
    p_scope_landlord,
    p_idempotency_key
  );

  PERFORM private.w2_copy_quote_media(p_version_id, v_new_id);

  SELECT version.landlord_price_cents INTO v_price
  FROM public."MaintenancePriceVersions" AS version
  WHERE version.id = v_new_id;

  IF v_row.priority = 'Urgent' THEN
    v_ttl_hours := private.w2_setting_int('maintenance_approval_ttl_hours_urgent', 4);
  ELSE
    v_ttl_hours := private.w2_setting_int('maintenance_approval_ttl_hours', 48);
  END IF;
  v_expires := COALESCE(p_expires_at, now() + make_interval(hours => v_ttl_hours));

  INSERT INTO public."LandlordApprovals" (
    request_id, price_version_id, landlord_id, landlord_price_cents,
    scope_text, status, requested_at, expires_at, created_by, idempotency_key
  ) VALUES (
    p_request_id, v_new_id, v_landlord_id, v_price,
    p_scope_landlord, 'pending', now(), v_expires, auth.uid(), p_idempotency_key
  )
  RETURNING id INTO v_approval_id;

  UPDATE public."MaintenanceRequestWorkflow"
  SET current_price_version_id = v_new_id
  WHERE request_id = p_request_id;

  UPDATE public."MaintenanceRequests"
  SET work_stage = 'reviewing', status = private.legacy_status_for_stage('reviewing')
  WHERE id = p_request_id
  RETURNING * INTO v_row;

  PERFORM private.w2_write_event(
    p_request_id, 'landlord_quote_packaged', 'approval', 'reviewing', 'reviewing',
    'landlord_approval', v_approval_id,
    jsonb_build_object(
      'version_id', v_new_id,
      'approval_id', v_approval_id,
      'supersedes_version_id', p_version_id
    ),
    p_note
  );

  v_out := private.w2_envelope(
    v_row.id, v_row.row_version, v_row.work_stage,
    jsonb_build_object('version_id', v_new_id, 'approval_id', v_approval_id)
  );
  RETURN private.idem_store('mr_admin_package_landlord_quote', p_idempotency_key, v_hash, v_out);
END;
$function$;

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
  v_hash text;
  v_cached jsonb;
  v_approval public."LandlordApprovals";
  v_row public."MaintenanceRequests";
  v_workflow public."MaintenanceRequestWorkflow";
  v_staff_id bigint;
  v_out jsonb;
BEGIN
  PERFORM private.w2_require_feature();

  IF private.current_role() IS DISTINCT FROM 'landlord'::public.app_role THEN
    RAISE EXCEPTION 'Only the landlord can decide on an approval' USING ERRCODE = '42501';
  END IF;

  IF p_decision IS NULL OR p_decision NOT IN ('approve', 'reject', 'info_requested', 'reconsideration_requested') THEN
    RAISE EXCEPTION 'Invalid decision' USING ERRCODE = '22023', HINT = 'p_decision';
  END IF;

  v_hash := private.idem_request_hash(jsonb_build_object(
    'approval_id', p_approval_id,
    'decision', p_decision,
    'note', p_note,
    'target_cents', p_target_cents,
    'expected_version', p_expected_version
  ));
  v_cached := private.idem_lookup('mr_landlord_decide', p_idempotency_key, v_hash);
  IF v_cached IS NOT NULL THEN RETURN v_cached; END IF;

  SELECT * INTO v_approval
  FROM public."LandlordApprovals" AS approval
  WHERE approval.id = p_approval_id
  FOR UPDATE;
  IF NOT FOUND OR v_approval.landlord_id IS DISTINCT FROM private.current_landlord_id() THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_approval.status <> 'pending' THEN
    RAISE EXCEPTION 'This approval is no longer pending'
      USING ERRCODE = 'P0001', HINT = 'SUPERSEDED';
  END IF;
  IF v_approval.expires_at IS NOT NULL AND v_approval.expires_at <= now() THEN
    RAISE EXCEPTION 'This approval has expired'
      USING ERRCODE = 'P0001', HINT = 'EXPIRED';
  END IF;

  v_row := private.w2_lock_request(v_approval.request_id);
  PERFORM private.w2_assert_version(v_row, p_expected_version);
  v_workflow := private.w2_ensure_workflow_row(v_approval.request_id);

  PERFORM set_config('lg.mr_flow', 'v2_accept', true);

  IF p_decision = 'approve' THEN
    UPDATE public."LandlordApprovals"
    SET status = 'approved', responded_by = auth.uid(), responded_at = now(), response_note = p_note
    WHERE id = p_approval_id;

    UPDATE public."MaintenancePriceVersions"
    SET status = 'approved', approved_at = now()
    WHERE id = v_approval.price_version_id AND status = 'proposed';

    v_staff_id := COALESCE(
      v_workflow.offered_staff_id,
      (
        SELECT offer.staff_id
        FROM public."MaintenanceJobOffers" AS offer
        WHERE offer.request_id = v_approval.request_id
          AND offer.status IN ('open', 'accepted', 'countered', 'info_requested')
        ORDER BY offer.id DESC
        LIMIT 1
      ),
      v_row.assigned_staff_id
    );

    UPDATE public."MaintenanceRequestWorkflow"
    SET
      approved_price_version_id = v_approval.price_version_id,
      current_price_version_id = v_approval.price_version_id,
      offered_staff_id = COALESCE(offered_staff_id, v_staff_id)
    WHERE request_id = v_approval.request_id;

    UPDATE public."MaintenanceRequests"
    SET
      work_stage = 'authorized',
      status = private.legacy_status_for_stage('authorized'),
      assigned_staff_id = v_staff_id
    WHERE id = v_approval.request_id
    RETURNING * INTO v_row;

    -- Mark matching open offer accepted when present.
    UPDATE public."MaintenanceJobOffers"
    SET status = 'accepted', responded_at = now()
    WHERE request_id = v_approval.request_id
      AND status IN ('open', 'countered', 'info_requested')
      AND (staff_id IS NULL OR staff_id = v_staff_id);

    PERFORM private.w2_write_event(
      v_approval.request_id, 'landlord_approved', 'approval', 'reviewing', 'authorized',
      'landlord_approval', p_approval_id,
      jsonb_build_object('approval_id', p_approval_id, 'version_id', v_approval.price_version_id),
      p_note
    );
  ELSIF p_decision = 'reject' THEN
    UPDATE public."LandlordApprovals"
    SET status = 'rejected', responded_by = auth.uid(), responded_at = now(), response_note = p_note
    WHERE id = p_approval_id;

    UPDATE public."MaintenancePriceVersions"
    SET status = 'rejected'
    WHERE id = v_approval.price_version_id AND status = 'proposed';

    UPDATE public."MaintenanceRequests"
    SET work_stage = 'reviewing', status = private.legacy_status_for_stage('reviewing')
    WHERE id = v_approval.request_id
    RETURNING * INTO v_row;

    PERFORM private.w2_write_event(
      v_approval.request_id, 'landlord_rejected', 'approval', 'reviewing', 'reviewing',
      'landlord_approval', p_approval_id, jsonb_build_object('approval_id', p_approval_id), p_note
    );
  ELSIF p_decision = 'reconsideration_requested' THEN
    IF p_target_cents IS NULL OR p_note IS NULL OR length(trim(p_note)) = 0 THEN
      RAISE EXCEPTION 'A target and note are required to reconsider'
        USING ERRCODE = '22023';
    END IF;
    UPDATE public."LandlordApprovals"
    SET
      status = 'reconsideration_requested',
      responded_by = auth.uid(),
      responded_at = now(),
      response_note = p_note,
      reconsider_target_cents = p_target_cents
    WHERE id = p_approval_id;

    UPDATE public."MaintenanceRequests"
    SET work_stage = 'reviewing', status = private.legacy_status_for_stage('reviewing')
    WHERE id = v_approval.request_id
    RETURNING * INTO v_row;

    PERFORM private.w2_write_event(
      v_approval.request_id, 'landlord_reconsider', 'approval', 'reviewing', 'reviewing',
      'landlord_approval', p_approval_id, jsonb_build_object('approval_id', p_approval_id), p_note
    );
  ELSE
    IF p_note IS NULL OR length(trim(p_note)) = 0 THEN
      RAISE EXCEPTION 'A note is required to ask for information' USING ERRCODE = '22023';
    END IF;
    UPDATE public."LandlordApprovals"
    SET status = 'info_requested', responded_by = auth.uid(), responded_at = now(), response_note = p_note
    WHERE id = p_approval_id;

    UPDATE public."MaintenanceRequestWorkflow"
    SET info_requested_from = 'landlord'
    WHERE request_id = v_approval.request_id;

    UPDATE public."MaintenanceRequests"
    SET work_stage = 'reviewing', status = private.legacy_status_for_stage('reviewing')
    WHERE id = v_approval.request_id
    RETURNING * INTO v_row;

    PERFORM private.w2_write_event(
      v_approval.request_id, 'landlord_info_requested', 'approval', 'reviewing', 'reviewing',
      'landlord_approval', p_approval_id, jsonb_build_object('approval_id', p_approval_id), p_note
    );
  END IF;

  v_out := private.w2_envelope(
    v_row.id, v_row.row_version, v_row.work_stage,
    jsonb_build_object('decision', p_decision, 'approval_id', p_approval_id)
  );
  RETURN private.idem_store('mr_landlord_decide', p_idempotency_key, v_hash, v_out);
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
  v_hash text;
  v_cached jsonb;
  v_row public."MaintenanceRequests";
  v_workflow public."MaintenanceRequestWorkflow";
  v_visit_no integer;
  v_visit_id bigint;
  v_from text;
  v_out jsonb;
BEGIN
  PERFORM private.w2_require_feature();
  PERFORM private.w2_require_admin();

  IF p_window_start IS NULL OR p_window_end IS NULL OR p_window_end <= p_window_start THEN
    RAISE EXCEPTION 'A valid visit window is required' USING ERRCODE = '22023';
  END IF;
  IF p_window_end > p_window_start + interval '24 hours' THEN
    RAISE EXCEPTION 'The visit window cannot exceed 24 hours' USING ERRCODE = '22023';
  END IF;

  v_hash := private.idem_request_hash(jsonb_build_object(
    'request_id', p_request_id,
    'window_start', p_window_start,
    'window_end', p_window_end,
    'expected_version', p_expected_version
  ));
  v_cached := private.idem_lookup('mr_schedule_visit', p_idempotency_key, v_hash);
  IF v_cached IS NOT NULL THEN RETURN v_cached; END IF;

  v_row := private.w2_lock_request(p_request_id);
  PERFORM private.w2_assert_version(v_row, p_expected_version);
  v_workflow := private.w2_ensure_workflow_row(p_request_id);

  IF v_row.work_stage NOT IN ('authorized', 'scheduled', 'on_hold') THEN
    RAISE EXCEPTION 'Scheduling is not available from this stage'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  -- Backstop: need approved price (or active emergency) before scheduled.
  IF v_workflow.approved_price_version_id IS NULL
    AND (v_workflow.emergency_version_id IS NULL OR v_workflow.emergency_until IS NULL OR v_workflow.emergency_until <= now())
  THEN
    RAISE EXCEPTION 'This job has no approved price, so it cannot be scheduled'
      USING ERRCODE = 'P0001', HINT = 'NEEDS_APPROVAL';
  END IF;

  v_from := v_row.work_stage;
  PERFORM set_config('lg.mr_flow', 'v2_schedule', true);

  UPDATE public."MaintenanceVisits"
  SET status = 'cancelled'
  WHERE request_id = p_request_id AND status = 'planned';

  SELECT COALESCE(max(visit.visit_no), 0) + 1 INTO v_visit_no
  FROM public."MaintenanceVisits" AS visit
  WHERE visit.request_id = p_request_id;

  INSERT INTO public."MaintenanceVisits" (
    request_id, visit_no, staff_id, window_start, window_end, status, scheduled_by
  ) VALUES (
    p_request_id, v_visit_no, v_row.assigned_staff_id, p_window_start, p_window_end, 'planned', auth.uid()
  )
  RETURNING id INTO v_visit_id;

  UPDATE public."MaintenanceRequests"
  SET
    work_stage = 'scheduled',
    status = private.legacy_status_for_stage('scheduled'),
    scheduled_for = p_window_start,
    scheduled_end_at = p_window_end,
    hold_kind = NULL,
    hold_reason = NULL
  WHERE id = p_request_id
  RETURNING * INTO v_row;

  PERFORM private.w2_write_event(
    p_request_id, 'visit_scheduled', 'operational', v_from, 'scheduled',
    'visit', v_visit_id,
    jsonb_build_object('visit_id', v_visit_id, 'window_start', p_window_start, 'window_end', p_window_end),
    NULL
  );

  v_out := private.w2_envelope(
    v_row.id, v_row.row_version, v_row.work_stage,
    jsonb_build_object('visit_id', v_visit_id, 'visit_no', v_visit_no)
  );
  RETURN private.idem_store('mr_schedule_visit', p_idempotency_key, v_hash, v_out);
END;
$function$;

CREATE OR REPLACE FUNCTION public.mr_start_work(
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
  v_hash text;
  v_cached jsonb;
  v_row public."MaintenanceRequests";
  v_workflow public."MaintenanceRequestWorkflow";
  v_out jsonb;
BEGIN
  PERFORM private.w2_require_feature();

  v_hash := private.idem_request_hash(jsonb_build_object(
    'request_id', p_request_id,
    'expected_version', p_expected_version
  ));
  v_cached := private.idem_lookup('mr_start_work', p_idempotency_key, v_hash);
  IF v_cached IS NOT NULL THEN RETURN v_cached; END IF;

  v_row := private.w2_lock_request(p_request_id);
  PERFORM private.w2_assert_version(v_row, p_expected_version);
  v_workflow := private.w2_ensure_workflow_row(p_request_id);

  IF NOT (
    private.is_admin()
    OR (
      private.current_role() = 'maintenance'::public.app_role
      AND v_row.assigned_staff_id = private.current_staff_id()
    )
  ) THEN
    RAISE EXCEPTION 'Only the assigned worker or the office can start work' USING ERRCODE = '42501';
  END IF;

  IF v_row.work_stage <> 'scheduled' THEN
    RAISE EXCEPTION 'Work can only start from scheduled'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  IF v_workflow.approved_price_version_id IS NULL
    AND (v_workflow.emergency_version_id IS NULL OR v_workflow.emergency_until IS NULL OR v_workflow.emergency_until <= now())
  THEN
    RAISE EXCEPTION 'This job has no approved price, so it cannot be started'
      USING ERRCODE = 'P0001', HINT = 'NEEDS_APPROVAL';
  END IF;

  PERFORM set_config('lg.mr_flow', 'v2_start', true);

  UPDATE public."MaintenanceRequests"
  SET
    work_stage = 'in_progress',
    status = private.legacy_status_for_stage('in_progress'),
    started_at = COALESCE(started_at, now())
  WHERE id = p_request_id
  RETURNING * INTO v_row;

  PERFORM private.w2_write_event(
    p_request_id, 'work_started', 'operational', 'scheduled', 'in_progress',
    'request', p_request_id, '{}'::jsonb, NULL
  );

  v_out := private.w2_envelope(v_row.id, v_row.row_version, v_row.work_stage, '{}'::jsonb);
  RETURN private.idem_store('mr_start_work', p_idempotency_key, v_hash, v_out);
END;
$function$;

CREATE OR REPLACE FUNCTION public.mr_hold(
  p_request_id bigint,
  p_hold_kind text,
  p_note text,
  p_follow_up date,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_hash text;
  v_cached jsonb;
  v_row public."MaintenanceRequests";
  v_from text;
  v_reason text;
  v_out jsonb;
BEGIN
  PERFORM private.w2_require_feature();

  IF p_hold_kind IS NULL OR p_hold_kind NOT IN ('parts', 'access', 'other') THEN
    RAISE EXCEPTION 'Hold kind must be parts, access, or other'
      USING ERRCODE = '22023', HINT = 'p_hold_kind';
  END IF;

  v_hash := private.idem_request_hash(jsonb_build_object(
    'request_id', p_request_id,
    'hold_kind', p_hold_kind,
    'note', p_note,
    'follow_up', p_follow_up,
    'expected_version', p_expected_version
  ));
  v_cached := private.idem_lookup('mr_hold', p_idempotency_key, v_hash);
  IF v_cached IS NOT NULL THEN RETURN v_cached; END IF;

  v_row := private.w2_lock_request(p_request_id);
  PERFORM private.w2_assert_version(v_row, p_expected_version);

  IF NOT (
    private.is_admin()
    OR (
      private.current_role() = 'maintenance'::public.app_role
      AND v_row.assigned_staff_id = private.current_staff_id()
    )
  ) THEN
    RAISE EXCEPTION 'Only the assigned worker or the office can hold a job' USING ERRCODE = '42501';
  END IF;

  IF v_row.work_stage NOT IN ('scheduled', 'in_progress') THEN
    RAISE EXCEPTION 'A hold is not available from this stage'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  v_from := v_row.work_stage;
  v_reason := CASE p_hold_kind
    WHEN 'parts' THEN 'Waiting on parts'
    WHEN 'access' THEN 'Waiting on access'
    ELSE 'On hold'
  END;

  PERFORM set_config('lg.mr_flow', 'v2_hold', true);

  UPDATE public."MaintenanceRequests"
  SET
    work_stage = 'on_hold',
    status = private.legacy_status_for_stage('on_hold'),
    hold_kind = p_hold_kind,
    hold_reason = v_reason,
    next_follow_up_date = p_follow_up
  WHERE id = p_request_id
  RETURNING * INTO v_row;

  UPDATE public."MaintenanceRequestWorkflow"
  SET hold_note = p_note
  WHERE request_id = p_request_id;

  PERFORM private.w2_write_event(
    p_request_id, 'held', 'operational', v_from, 'on_hold',
    'request', p_request_id,
    jsonb_build_object('hold_kind', p_hold_kind),
    p_note
  );

  v_out := private.w2_envelope(v_row.id, v_row.row_version, v_row.work_stage, '{}'::jsonb);
  RETURN private.idem_store('mr_hold', p_idempotency_key, v_hash, v_out);
END;
$function$;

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
  v_hash text;
  v_cached jsonb;
  v_row public."MaintenanceRequests";
  v_to text;
  v_out jsonb;
BEGIN
  PERFORM private.w2_require_feature();

  v_hash := private.idem_request_hash(jsonb_build_object(
    'request_id', p_request_id,
    'expected_version', p_expected_version
  ));
  v_cached := private.idem_lookup('mr_resume', p_idempotency_key, v_hash);
  IF v_cached IS NOT NULL THEN RETURN v_cached; END IF;

  v_row := private.w2_lock_request(p_request_id);
  PERFORM private.w2_assert_version(v_row, p_expected_version);

  IF NOT (
    private.is_admin()
    OR (
      private.current_role() = 'maintenance'::public.app_role
      AND v_row.assigned_staff_id = private.current_staff_id()
    )
  ) THEN
    RAISE EXCEPTION 'Only the assigned worker or the office can resume a job' USING ERRCODE = '42501';
  END IF;

  IF v_row.work_stage <> 'on_hold' THEN
    RAISE EXCEPTION 'Only a held job can be resumed'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  IF v_row.hold_kind = 'change_order' THEN
    RAISE EXCEPTION 'A material change order must be resolved before resuming'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  v_to := CASE WHEN v_row.started_at IS NULL THEN 'scheduled' ELSE 'in_progress' END;

  PERFORM set_config('lg.mr_flow', 'v2_resume', true);

  UPDATE public."MaintenanceRequests"
  SET
    work_stage = v_to,
    status = private.legacy_status_for_stage(v_to),
    hold_kind = NULL,
    hold_reason = NULL
  WHERE id = p_request_id
  RETURNING * INTO v_row;

  UPDATE public."MaintenanceRequestWorkflow"
  SET hold_note = NULL
  WHERE request_id = p_request_id;

  PERFORM private.w2_write_event(
    p_request_id, 'resumed', 'operational', 'on_hold', v_to,
    'request', p_request_id, '{}'::jsonb, NULL
  );

  v_out := private.w2_envelope(v_row.id, v_row.row_version, v_row.work_stage, '{}'::jsonb);
  RETURN private.idem_store('mr_resume', p_idempotency_key, v_hash, v_out);
END;
$function$;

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
  v_hash text;
  v_cached jsonb;
  v_row public."MaintenanceRequests";
  v_photo_since timestamptz;
  v_out jsonb;
BEGIN
  PERFORM private.w2_require_feature();

  v_hash := private.idem_request_hash(jsonb_build_object(
    'request_id', p_request_id,
    'notes', p_notes,
    'final_lines', p_final_lines,
    'expected_version', p_expected_version
  ));
  v_cached := private.idem_lookup('mr_mark_work_complete', p_idempotency_key, v_hash);
  IF v_cached IS NOT NULL THEN RETURN v_cached; END IF;

  v_row := private.w2_lock_request(p_request_id);
  PERFORM private.w2_assert_version(v_row, p_expected_version);

  IF NOT (
    private.current_role() = 'maintenance'::public.app_role
    AND v_row.assigned_staff_id = private.current_staff_id()
  ) THEN
    RAISE EXCEPTION 'Only the assigned worker can mark work complete' USING ERRCODE = '42501';
  END IF;

  IF v_row.work_stage <> 'in_progress' THEN
    RAISE EXCEPTION 'Work can only be completed from in_progress'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  -- Same stored-photo rule as protect_maintenance_request.
  SELECT GREATEST(
    COALESCE(v_row.accepted_at, '-infinity'::timestamptz),
    COALESCE(v_row.released_at, '-infinity'::timestamptz),
    COALESCE(v_row.started_at, '-infinity'::timestamptz),
    COALESCE(
      (
        SELECT max(history.created_at)
        FROM public."MaintenanceRequestStatusHistory" AS history
        WHERE history.maintenance_request_id = p_request_id
          AND history.from_status = 'Closed'
          AND history.to_status <> 'Closed'
      ),
      '-infinity'::timestamptz
    )
  ) INTO v_photo_since;

  IF NOT EXISTS (
    SELECT 1
    FROM public."MaintenanceRequestPhotos" AS photo
    WHERE photo.maintenance_request_id = p_request_id
      AND photo.uploaded_by_role = 'maintenance'::public.app_role
      AND photo.uploaded_by_user_id = auth.uid()
      AND photo.created_at > v_photo_since
      AND private.maintenance_photo_stored(photo.storage_path)
  ) THEN
    RAISE EXCEPTION 'Add at least one photo of the finished work before completing this job'
      USING ERRCODE = 'P0001';
  END IF;

  PERFORM set_config('lg.mr_flow', 'v2_complete', true);

  -- work_completed maps to Closed for legacy status; stage stays work_completed.
  UPDATE public."MaintenanceRequests"
  SET
    work_stage = 'work_completed',
    status = private.legacy_status_for_stage('work_completed'),
    resolution_notes = p_notes,
    closed_at = COALESCE(closed_at, GREATEST(now(), COALESCE(started_at, created_at)))
  WHERE id = p_request_id
  RETURNING * INTO v_row;

  -- Final cost lines strand verify-and-close until an accept-final RPC exists.
  IF p_final_lines IS NOT NULL AND jsonb_typeof(p_final_lines) = 'array' AND jsonb_array_length(p_final_lines) > 0 THEN
    RAISE EXCEPTION 'Final cost lines are not accepted until the accept-final path ships'
      USING ERRCODE = 'P0001', HINT = 'UNSUPPORTED';
  END IF;

  PERFORM private.w2_write_event(
    p_request_id, 'work_completed', 'operational', 'in_progress', 'work_completed',
    'request', p_request_id, '{}'::jsonb, p_notes
  );

  v_out := private.w2_envelope(v_row.id, v_row.row_version, v_row.work_stage, '{}'::jsonb);
  RETURN private.idem_store('mr_mark_work_complete', p_idempotency_key, v_hash, v_out);
END;
$function$;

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
  v_hash text;
  v_cached jsonb;
  v_row public."MaintenanceRequests";
  v_out jsonb;
BEGIN
  PERFORM private.w2_require_feature();
  PERFORM private.w2_require_admin();

  v_hash := private.idem_request_hash(jsonb_build_object(
    'request_id', p_request_id,
    'note', p_note,
    'expected_version', p_expected_version
  ));
  v_cached := private.idem_lookup('mr_verify_and_close', p_idempotency_key, v_hash);
  IF v_cached IS NOT NULL THEN RETURN v_cached; END IF;

  v_row := private.w2_lock_request(p_request_id);
  PERFORM private.w2_assert_version(v_row, p_expected_version);

  IF v_row.work_stage <> 'work_completed' THEN
    RAISE EXCEPTION 'Only completed work can be verified and closed'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."MaintenancePriceVersions" AS version
    WHERE version.request_id = p_request_id
      AND version.kind = 'final'
      AND version.status = 'proposed'
  ) THEN
    RAISE EXCEPTION 'Accept the final price version before closing'
      USING ERRCODE = 'P0001', HINT = 'NEEDS_APPROVAL';
  END IF;

  PERFORM set_config('lg.mr_flow', 'v2_close', true);

  UPDATE public."MaintenanceRequests"
  SET
    work_stage = 'closed',
    status = private.legacy_status_for_stage('closed'),
    admin_closed_at = now(),
    admin_closed_by = auth.uid()
  WHERE id = p_request_id
  RETURNING * INTO v_row;

  -- Same legacy status (Closed→Closed): insert a money-free history note.
  INSERT INTO public."MaintenanceRequestStatusHistory" (
    maintenance_request_id, from_status, to_status, changed_by_user_id, changed_by_role, note
  ) VALUES (
    p_request_id, 'Closed', 'Closed', auth.uid(), 'admin'::public.app_role, 'Verified and closed'
  );

  PERFORM private.w2_write_event(
    p_request_id, 'verified_closed', 'operational', 'work_completed', 'closed',
    'request', p_request_id, '{}'::jsonb, p_note
  );

  v_out := private.w2_envelope(v_row.id, v_row.row_version, v_row.work_stage, '{}'::jsonb);
  RETURN private.idem_store('mr_verify_and_close', p_idempotency_key, v_hash, v_out);
END;
$function$;

-- ── Offer technician (Amendment 1: triage + offer before tech quote) ─

CREATE OR REPLACE FUNCTION public.mr_offer_technician(
  p_request_id bigint,
  p_staff_id bigint,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_hash text;
  v_cached jsonb;
  v_row public."MaintenanceRequests";
  v_from text;
  v_out jsonb;
BEGIN
  PERFORM private.w2_require_feature();
  PERFORM private.w2_require_admin();

  IF p_staff_id IS NULL THEN
    RAISE EXCEPTION 'Staff id is required' USING ERRCODE = '22023', HINT = 'p_staff_id';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public."Staff" AS staff
    WHERE staff.id = p_staff_id
  ) THEN
    RAISE EXCEPTION 'Staff not found' USING ERRCODE = 'P0002', HINT = 'p_staff_id';
  END IF;

  v_hash := private.idem_request_hash(jsonb_build_object(
    'request_id', p_request_id,
    'staff_id', p_staff_id,
    'expected_version', p_expected_version
  ));
  v_cached := private.idem_lookup('mr_offer_technician', p_idempotency_key, v_hash);
  IF v_cached IS NOT NULL THEN RETURN v_cached; END IF;

  v_row := private.w2_lock_request(p_request_id);
  PERFORM private.w2_assert_version(v_row, p_expected_version);
  PERFORM private.w2_ensure_workflow_row(p_request_id);

  IF v_row.work_stage NOT IN ('submitted', 'reviewing') THEN
    RAISE EXCEPTION 'Technician can only be offered while submitted or reviewing'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  v_from := v_row.work_stage;
  PERFORM set_config('lg.mr_flow', 'v2_offer', true);

  UPDATE public."MaintenanceRequestWorkflow"
  SET offered_staff_id = p_staff_id
  WHERE request_id = p_request_id;

  -- Keep stage reviewing after triage; if still submitted, move into reviewing.
  IF v_from = 'submitted' THEN
    UPDATE public."MaintenanceRequests"
    SET
      work_stage = 'reviewing',
      status = private.legacy_status_for_stage('reviewing')
    WHERE id = p_request_id
    RETURNING * INTO v_row;
  ELSE
    SELECT * INTO v_row FROM public."MaintenanceRequests" WHERE id = p_request_id;
  END IF;

  PERFORM private.w2_write_event(
    p_request_id, 'technician_offered', 'operational',
    v_from, v_row.work_stage,
    'staff', p_staff_id,
    jsonb_build_object('staff_id', p_staff_id),
    NULL
  );

  v_out := private.w2_envelope(
    v_row.id, v_row.row_version, v_row.work_stage,
    jsonb_build_object('offered_staff_id', p_staff_id)
  );
  RETURN private.idem_store('mr_offer_technician', p_idempotency_key, v_hash, v_out);
END;
$function$;

COMMENT ON FUNCTION public.mr_offer_technician(bigint, bigint, integer, uuid) IS
  'Admin offers a technician for Amendment 1 quote path via MaintenanceRequestWorkflow.offered_staff_id (no priced job offer yet).';

-- Authenticated roles can read the server switch (Settings is admin-only RLS).
CREATE OR REPLACE FUNCTION public.get_maintenance_workflow_v2_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT private.maintenance_workflow_v2_enabled();
$function$;

COMMENT ON FUNCTION public.get_maintenance_workflow_v2_enabled() IS
  'Returns Settings.maintenance_workflow_v2_enabled for any authenticated caller.';

-- ── Grants ─────────────────────────────────────────────────────────

DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'get_request_workflow(bigint)',
    'get_maintenance_workflow_v2_enabled()',
    'mr_triage(bigint, text, text, integer, uuid)',
    'mr_offer_technician(bigint, bigint, integer, uuid)',
    'mr_technician_submit_quote(bigint, jsonb, text, bigint[], text, integer, uuid)',
    'mr_admin_approve_tech_quote(bigint, bigint, text, text, integer, uuid)',
    'mr_admin_package_landlord_quote(bigint, bigint, integer, bigint, bigint, text, text, timestamptz, integer, uuid)',
    'mr_landlord_decide(bigint, text, text, bigint, integer, uuid)',
    'mr_schedule_visit(bigint, timestamptz, timestamptz, integer, uuid)',
    'mr_start_work(bigint, integer, uuid)',
    'mr_hold(bigint, text, text, date, integer, uuid)',
    'mr_resume(bigint, integer, uuid)',
    'mr_mark_work_complete(bigint, text, jsonb, integer, uuid)',
    'mr_verify_and_close(bigint, text, integer, uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM public, anon', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated, service_role', fn);
  END LOOP;
END;
$$;
