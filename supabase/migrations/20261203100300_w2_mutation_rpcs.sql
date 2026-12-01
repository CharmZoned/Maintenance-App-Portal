-- Wave 2 / WS-2, group 4: the v2 workflow mutation RPCs
-- (docs/plans/maintenance-workflow-v2-rpc-contract.md §0, §3, §4, §6
-- amendment 1; plan §3, §5, §10, §14, §21).
--
-- Every RPC: SECURITY DEFINER, search_path '', the actor from the session
-- only. Order of checks:
--   1. server switch (FEATURE_OFF) and the caller's approved role (42501);
--   2. the caller may see the request / offer / approval / change order
--      (P0002 otherwise, so nothing reveals that a row exists);
--   3. private.v2_begin: row lock, idempotency (a replay returns the stored
--      envelope; a reused key with another payload is 22023), NOT_V2,
--      p_expected_version (SUPERSEDED);
--   4. business rules (INVALID_TRANSITION, OFFER_CLOSED, SUPERSEDED for a
--      stale offer / approval / version, NEEDS_APPROVAL, OVER_EMERGENCY_CAP)
--      and input checks (22023, HINT = the p_ parameter);
--   5. private.v2_finish: one MaintenanceWorkflowEvents row, row_version
--      moved, envelope {request_id, row_version, work_stage, result} stored.
-- Each sets one lg.mr_flow (see 20261203100000) before writing the request.
--
-- Decisions where the contract leaves room (listed in the WS-2 report):
--   * Offer rows keep their price version (W1 guard), so "the counter version
--     becomes the offer's version" (accept_counter) and "the offer re-opens"
--     (admin counter) supersede the old offer row and write a new one for the
--     same worker (accepted, resp. open). The worker's view shows their latest
--     offer with the negotiation events of all their offers on the request.
--   * A worker counter sets the worker's comp (labor + trip) to the counter:
--     trip lines are kept, labor becomes one line with the rest. The markup
--     mode of the offered version (percentage, flat amount) is kept; a
--     landlord-price override is not carried into a counter.
--   * mr_provide_info by the admin answers a worker's or landlord's question
--     (offer / approval info_requested → open / pending), posted to their
--     request-linked office thread.
--   * Accepting an offer when an approved version exists (after mr_reassign)
--     authorizes at once when the new landlord price is not higher than the
--     approved one; otherwise the owner approves again.
--   * The emergency version is 'proposed' until ratified; ratifying approves
--     it. While a ratification is pending no other approval can open (W1
--     index), so a material change order waits for it.
--   * mr_reopen: always to 'authorized' (amendment 1). The warranty version is
--     written 'proposed' at $0 and does not replace the approved price.
--   * mr_cancel with a fee writes an approved 'cancellation' version.
--   * Text a tenant reads (questions posted as tenant_visible comments,
--     completion notes on the request row) is refused when it contains an
--     amount (22023).

-- ── Private helpers ────────────────────────────────────────────────

-- May the calling role see this request at all (for P0002 decisions)?
CREATE OR REPLACE FUNCTION private.v2_can_see(p_request_id bigint, p_role text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT COALESCE((
    SELECT CASE p_role
      WHEN 'admin' THEN true
      WHEN 'tenant' THEN request.submitted_by_tenant_id = private.current_tenant_id()
      WHEN 'landlord' THEN private.landlord_owns_request_location(request.unit_id, request.property_id)
      WHEN 'worker' THEN request.assigned_staff_id = private.current_staff_id()
                         OR private.has_open_offer_to_me(request.id)
      ELSE false
    END
    FROM public."MaintenanceRequests" AS request
    WHERE request.id = p_request_id
  ), false)
$function$;

-- The assigned worker (or an admin) acts; another worker who can see the
-- request (an offer) gets 42501, anyone else P0002.
CREATE OR REPLACE FUNCTION private.v2_require_assigned(p_request_id bigint, p_role text)
RETURNS void
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF p_role = 'admin' THEN
    IF NOT EXISTS (SELECT 1 FROM public."MaintenanceRequests" WHERE id = p_request_id) THEN
      RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
    END IF;
    RETURN;
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."MaintenanceRequests"
    WHERE id = p_request_id AND assigned_staff_id = private.current_staff_id()
  ) THEN
    RETURN;
  END IF;
  IF private.v2_can_see(p_request_id, p_role) THEN
    RAISE EXCEPTION 'This job is not assigned to you' USING ERRCODE = '42501';
  END IF;
  RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
END;
$function$;

-- Work may proceed: an approved version, or an unexpired emergency on a live
-- emergency version (the backstop's rule, checked up front for a clean error).
CREATE OR REPLACE FUNCTION private.v2_is_authorized(p_request_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT (private.v2_approved_version(p_request_id)).id IS NOT NULL
      OR EXISTS (
        SELECT 1
        FROM public."MaintenanceRequestWorkflow" AS workflow
        JOIN public."MaintenancePriceVersions" AS emergency
          ON emergency.id = workflow.emergency_version_id
         AND emergency.kind = 'emergency'
         AND emergency.status NOT IN ('rejected', 'superseded')
        WHERE workflow.request_id = p_request_id
          AND workflow.emergency_until > now()
      )
$function$;

-- The markup mode of a version, to re-use it: {bps, flat, source}; all NULL
-- means "the resolved rule".
CREATE OR REPLACE FUNCTION private.v2_markup_mode(p_version_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN version.markup_source = 'custom_flat' AND NOT version.is_override
      THEN jsonb_build_object('bps', NULL, 'flat', version.markup_cents, 'source', 'custom_flat')
    WHEN version.markup_bps IS NOT NULL
      THEN jsonb_build_object('bps', version.markup_bps, 'flat', NULL, 'source', version.markup_source)
    ELSE jsonb_build_object('bps', NULL, 'flat', NULL, 'source', NULL)
  END
  FROM public."MaintenancePriceVersions" AS version
  WHERE version.id = p_version_id
$function$;

-- Lines compared without descriptions (kind, amount, markup flag), in order.
CREATE OR REPLACE FUNCTION private.v2_lines_key(p_lines jsonb)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT COALESCE(jsonb_agg(item ORDER BY item::text), '[]'::jsonb)
  FROM (
    SELECT jsonb_build_object(
      'kind', line ->> 'kind',
      'amount_cents', (line ->> 'amount_cents')::numeric,
      'markup_applies', COALESCE(
        CASE WHEN jsonb_typeof(line -> 'markup_applies') = 'boolean' THEN (line -> 'markup_applies')::boolean END,
        line ->> 'kind' IN ('labor', 'trip', 'materials')
      )
    ) AS item
    FROM jsonb_array_elements(COALESCE(p_lines, '[]'::jsonb)) AS line
  ) AS items
$function$;

-- A change order is still waiting for a decision (the hold is about it).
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
      FROM public."LandlordApprovals" AS approval
      JOIN public."MaintenancePriceVersions" AS version ON version.id = approval.price_version_id
      WHERE approval.request_id = p_request_id
        AND approval.status IN ('pending', 'info_requested', 'reconsideration_requested')
        AND version.kind = 'change_order'
    )
$function$;

CREATE OR REPLACE FUNCTION private.v2_hold_reason(p_kind text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT CASE p_kind
    WHEN 'parts' THEN 'Waiting for parts'
    WHEN 'access' THEN 'Waiting for access'
    WHEN 'change_order' THEN 'Scope change under review'
    ELSE 'On hold'
  END
$function$;

-- After a worker accepts (or the admin accepts the worker's counter): ask the
-- owner, or, when an approved price exists and the new landlord price is not
-- higher (a re-offer after a reassignment), authorize at once.
CREATE OR REPLACE FUNCTION private.v2_on_offer_accepted(p_request_id bigint, p_offer_id bigint, p_key uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_offer public."MaintenanceJobOffers";
  v_version public."MaintenancePriceVersions";
  v_approved public."MaintenancePriceVersions";
  v_approval bigint;
BEGIN
  SELECT * INTO v_offer FROM public."MaintenanceJobOffers" WHERE id = p_offer_id;
  SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_offer.price_version_id;
  IF v_version.status IS DISTINCT FROM 'proposed' THEN
    PERFORM private.v2_fail('SUPERSEDED', 'This price has been replaced');
  END IF;

  UPDATE public."MaintenanceRequestWorkflow"
  SET offered_staff_id = v_offer.staff_id
  WHERE request_id = p_request_id;

  v_approved := private.v2_approved_version(p_request_id);
  IF v_approved.id IS NOT NULL AND v_version.landlord_price_cents <= v_approved.landlord_price_cents THEN
    PERFORM private.v2_approve_version(p_request_id, v_version.id);
    PERFORM private.v2_set_stage(p_request_id, 'authorized', 'Ready to schedule',
      jsonb_build_object('assigned_staff_id', v_offer.staff_id));
    RETURN jsonb_build_object('auto_approved', true, 'version_id', v_version.id);
  END IF;

  v_approval := private.v2_request_approval(p_request_id, v_version.id, p_key);
  RETURN jsonb_build_object('auto_approved', false, 'approval_id', v_approval, 'version_id', v_version.id);
END;
$function$;

-- An approval is granted (by the landlord, or recorded verbally by the office).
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
      AND NOT EXISTS (SELECT 1 FROM public."MaintenanceChangeOrders" WHERE request_id = r.id AND status = 'proposed')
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

-- Reopen a completed request (admin, or the tenant's "not fixed"): a $0
-- warranty version, any pending final-cost approval withdrawn, the old visit
-- cleared; the stage goes to authorized (amendment 1) and the office
-- schedules a new visit. Returns the warranty version id.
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

  PERFORM private.v2_close_approvals(p_request_id, 'withdrawn', false);
  UPDATE public."MaintenanceVisits" SET status = 'cancelled'
  WHERE request_id = p_request_id AND status = 'planned';

  v_version := private.v2_new_version(
    p_request_id, 'warranty', '[]'::jsonb, NULL, NULL, NULL, NULL,
    COALESCE(w.approved_price_version_id, w.current_price_version_id), NULL, NULL, p_key
  );

  PERFORM private.v2_set_stage(p_request_id, 'authorized', 'Reopened', jsonb_build_object(
    'closed_at', NULL, 'admin_closed_at', NULL, 'admin_closed_by', NULL,
    'scheduled_for', NULL, 'scheduled_end_at', NULL
  ));
  RETURN v_version;
END;
$function$;

-- ── Triage and information (contract §3, §4) ───────────────────────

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
  c_rpc constant text := 'mr_triage';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'priority', p_priority,
                                        'category', p_category, 'expected_version', p_expected_version);
  v_replay jsonb;
  r public."MaintenanceRequests";
  v_set jsonb := '{}'::jsonb;
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_offer', true);
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;

  IF r.work_stage NOT IN ('submitted', 'reviewing') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only a new or reviewed request can be triaged');
  END IF;
  IF p_priority IS NOT NULL THEN
    IF p_priority NOT IN ('Low', 'Normal', 'High', 'Urgent') THEN
      PERFORM private.v2_bad_input('p_priority', 'Unknown priority');
    END IF;
    v_set := v_set || jsonb_build_object('priority', p_priority);
  END IF;
  IF p_category IS NOT NULL AND p_category IS DISTINCT FROM r.category THEN
    IF p_category NOT IN (
      'Plumbing', 'Electrical', 'Heating / AC', 'Appliance', 'Pest control', 'Locks / keys / doors',
      'Windows', 'Roof / leaks', 'Mold / water damage', 'Exterior / yard', 'General repair', 'Other'
    ) THEN
      PERFORM private.v2_bad_input('p_category', 'Unknown category');
    END IF;
    IF EXISTS (SELECT 1 FROM public."MaintenanceJobOffers" WHERE request_id = r.id) THEN
      PERFORM private.v2_fail('INVALID_TRANSITION',
        'The trade can change only before the job is offered; withdraw the offer and re-offer it');
    END IF;
    v_set := v_set || jsonb_build_object('category', p_category);
  END IF;

  PERFORM private.v2_set_stage(r.id, 'reviewing', 'Under review', v_set);

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'triaged', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('priority', p_priority, 'category', p_category,
                                                     'previous_priority', r.priority, 'previous_category', r.category)));
END;
$function$;

CREATE OR REPLACE FUNCTION public.mr_request_info(
  p_request_id bigint,
  p_from text,
  p_question text,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'mr_request_info';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'from', p_from,
                                        'question', p_question, 'expected_version', p_expected_version);
  v_replay jsonb;
  r public."MaintenanceRequests";
  v_question text := NULLIF(btrim(COALESCE(p_question, '')), '');
  v_staff bigint;
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_info', true);
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;

  IF r.work_stage NOT IN ('submitted', 'reviewing') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Questions are asked while the request is being reviewed');
  END IF;
  IF p_from IS NULL OR p_from NOT IN ('tenant', 'worker', 'landlord') THEN
    PERFORM private.v2_bad_input('p_from', 'Ask the tenant, the worker or the owner');
  END IF;
  IF v_question IS NULL OR char_length(v_question) > 2000 THEN
    PERFORM private.v2_bad_input('p_question', 'Write a question of at most 2000 characters');
  END IF;

  IF p_from = 'tenant' THEN
    IF r.submitted_by_tenant_id IS NULL THEN
      PERFORM private.v2_fail('INVALID_TRANSITION', 'This request has no tenant to ask');
    END IF;
    IF private.v2_has_money_text(v_question) THEN
      PERFORM private.v2_bad_input('p_question', 'A message the tenant sees cannot contain amounts');
    END IF;
    INSERT INTO public."MaintenanceRequestComments" (maintenance_request_id, author_user_id, author_role, body, visibility)
    VALUES (r.id, auth.uid(), 'admin'::public.app_role, v_question, 'tenant_visible');
  ELSIF p_from = 'worker' THEN
    SELECT offer.staff_id INTO v_staff
    FROM public."MaintenanceJobOffers" AS offer
    WHERE offer.request_id = r.id AND offer.status IN ('open', 'countered', 'info_requested', 'accepted')
    ORDER BY offer.id DESC
    LIMIT 1;
    v_staff := COALESCE(v_staff, r.assigned_staff_id);
    IF v_staff IS NULL THEN
      PERFORM private.v2_fail('INVALID_TRANSITION', 'No worker holds an offer on this request');
    END IF;
    PERFORM private.v2_post_office(private.v2_staff_user(v_staff), v_question, r.id);
  ELSE
    PERFORM private.v2_post_office(private.v2_landlord_user(private.v2_request_landlord(r.id)), v_question, r.id);
  END IF;

  UPDATE public."MaintenanceRequestWorkflow" SET info_requested_from = p_from WHERE request_id = r.id;
  PERFORM private.v2_set_stage(r.id, 'reviewing', 'Under review');

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'info_requested', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('from', p_from, 'staff_id', v_staff), 'reason', v_question));
END;
$function$;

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
  v_approval public."LandlordApprovals";
  v_answered text;
BEGIN
  v_role := private.v2_require_role(ARRAY['admin', 'worker', 'landlord', 'tenant']);
  IF NOT private.v2_can_see(p_request_id, v_role) THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_info', true);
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
      UPDATE public."MaintenanceJobOffers" SET status = 'open' WHERE id = v_offer.id;
      PERFORM private.v2_offer_event(v_offer.id, 'info_reply', NULL, v_answer);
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
      UPDATE public."LandlordApprovals" SET status = 'pending' WHERE id = v_approval.id;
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

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'info_provided', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('by', v_role, 'answered', v_answered,
                                                     'offer_id', v_offer.id, 'approval_id', v_approval.id),
                       'reason', v_answer));
END;
$function$;

-- ── Offers ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.mr_create_offer(
  p_request_id bigint,
  p_staff_id bigint,
  p_lines jsonb,
  p_markup_bps integer,
  p_markup_flat_cents bigint,
  p_landlord_override_cents bigint,
  p_note text,
  p_scope_worker text,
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
  c_rpc constant text := 'mr_create_offer';
  v_payload jsonb := jsonb_build_object(
    'request_id', p_request_id, 'staff_id', p_staff_id, 'lines', p_lines, 'markup_bps', p_markup_bps,
    'markup_flat_cents', p_markup_flat_cents, 'landlord_override_cents', p_landlord_override_cents,
    'note', p_note, 'scope_worker', p_scope_worker, 'scope_landlord', p_scope_landlord,
    'expires_at', p_expires_at, 'expected_version', p_expected_version);
  v_replay jsonb;
  r public."MaintenanceRequests";
  w public."MaintenanceRequestWorkflow";
  v_kind text;
  v_version public."MaintenancePriceVersions";
  v_version_id bigint;
  v_offer_id bigint;
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_offer', true);
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = p_request_id;

  IF r.work_stage NOT IN ('submitted', 'reviewing') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'A job is offered while the request is being reviewed');
  END IF;
  IF p_staff_id IS NULL OR NOT private.v2_is_bookable_worker(p_staff_id) THEN
    PERFORM private.v2_bad_input('p_staff_id', 'Choose an approved worker');
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    PERFORM private.v2_bad_input('p_lines', 'Add at least one price line');
  END IF;
  IF p_expires_at IS NOT NULL AND p_expires_at <= now() THEN
    PERFORM private.v2_bad_input('p_expires_at', 'The offer must expire in the future');
  END IF;
  IF char_length(COALESCE(p_scope_worker, '')) > 5000 THEN
    PERFORM private.v2_bad_input('p_scope_worker', 'The scope is too long');
  END IF;
  IF char_length(COALESCE(p_scope_landlord, '')) > 5000 THEN
    PERFORM private.v2_bad_input('p_scope_landlord', 'The scope is too long');
  END IF;

  v_kind := CASE WHEN EXISTS (SELECT 1 FROM public."MaintenanceJobOffers" WHERE request_id = r.id)
            THEN 'admin_counter' ELSE 'initial' END;

  PERFORM private.v2_close_offers(r.id, 'superseded', true);
  PERFORM private.v2_close_approvals(r.id, 'superseded', false);

  v_version_id := private.v2_new_version(
    r.id, v_kind, p_lines, p_markup_bps, p_markup_flat_cents, p_landlord_override_cents, p_note,
    w.current_price_version_id, NULLIF(btrim(p_scope_worker), ''), NULLIF(btrim(p_scope_landlord), ''),
    p_idempotency_key
  );
  SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_version_id;

  INSERT INTO public."MaintenanceJobOffers" (
    request_id, price_version_id, staff_id, worker_amount_cents, status, expires_at, idempotency_key, created_by
  ) VALUES (
    r.id, v_version_id, p_staff_id, v_version.worker_comp_cents, 'open',
    COALESCE(p_expires_at, now() + private.v2_ttl('offer', r.priority)), p_idempotency_key, auth.uid()
  )
  RETURNING id INTO v_offer_id;
  PERFORM private.v2_offer_event(v_offer_id, 'offer', v_version.worker_comp_cents, NULL);

  UPDATE public."MaintenanceRequestWorkflow"
  SET offered_staff_id = p_staff_id,
      info_requested_from = CASE WHEN info_requested_from = 'worker' THEN NULL ELSE info_requested_from END
  WHERE request_id = r.id;

  PERFORM private.v2_set_stage(r.id, 'reviewing', 'Under review');

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('version_id', v_version_id, 'offer_id', v_offer_id),
    jsonb_build_object('event_type', 'offer_created', 'axis', 'approval', 'from_state', r.work_stage,
                       'entity', 'MaintenanceJobOffers', 'entity_id', v_offer_id,
                       'payload', jsonb_build_object('version_id', v_version_id, 'staff_id', p_staff_id,
                                                     'kind', v_kind,
                                                     'worker_comp_cents', v_version.worker_comp_cents,
                                                     'landlord_price_cents', v_version.landlord_price_cents,
                                                     'markup_flag', v_version.markup_flag),
                       'reason', p_note));
END;
$function$;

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
  r public."MaintenanceRequests";
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_change_order boolean;
  v_mode jsonb;
  v_counter_version bigint;
  v_detail jsonb := '{}'::jsonb;
BEGIN
  PERFORM private.v2_require_role(ARRAY['worker']);
  SELECT * INTO v_offer FROM public."MaintenanceJobOffers" WHERE id = p_offer_id;
  IF NOT FOUND OR v_offer.staff_id IS DISTINCT FROM private.current_staff_id() THEN
    RAISE EXCEPTION 'Offer not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.v2_begin(v_offer.request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', CASE WHEN p_action = 'accept' THEN 'v2_accept' ELSE 'v2_offer' END, true);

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
    UPDATE public."MaintenanceJobOffers" SET status = 'accepted', responded_at = now(), response_reason = v_reason
    WHERE id = v_offer.id;
    PERFORM private.v2_offer_event(v_offer.id, 'accept', v_offer.worker_amount_cents, v_reason);
    IF v_change_order THEN
      UPDATE public."MaintenanceJobOffers" SET status = 'superseded'
      WHERE request_id = r.id AND staff_id = v_offer.staff_id AND status = 'accepted' AND id <> v_offer.id;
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
    UPDATE public."MaintenanceJobOffers"
    SET status = 'declined', responded_at = now(), response_reason = v_reason
    WHERE id = v_offer.id;
    PERFORM private.v2_offer_event(v_offer.id, 'decline', NULL, v_reason);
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

CREATE OR REPLACE FUNCTION public.mr_admin_respond(
  p_offer_id bigint,
  p_action text,
  p_comp_cents bigint,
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
  c_rpc constant text := 'mr_admin_respond';
  v_payload jsonb := jsonb_build_object(
    'offer_id', p_offer_id, 'action', p_action, 'comp_cents', p_comp_cents, 'markup_bps', p_markup_bps,
    'markup_flat_cents', p_markup_flat_cents, 'override_cents', p_override_cents, 'reason', p_reason,
    'expected_version', p_expected_version);
  v_replay jsonb;
  v_offer public."MaintenanceJobOffers";
  v_counter public."MaintenancePriceVersions";
  v_base public."MaintenancePriceVersions";
  r public."MaintenanceRequests";
  w public."MaintenanceRequestWorkflow";
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_mode jsonb;
  v_new_offer bigint;
  v_version_id bigint;
  v_result jsonb := '{}'::jsonb;
  v_detail jsonb := '{}'::jsonb;
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  SELECT * INTO v_offer FROM public."MaintenanceJobOffers" WHERE id = p_offer_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Offer not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.v2_begin(v_offer.request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', CASE WHEN p_action = 'accept_counter' THEN 'v2_accept' ELSE 'v2_offer' END, true);

  SELECT * INTO v_offer FROM public."MaintenanceJobOffers" WHERE id = p_offer_id FOR UPDATE;
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = v_offer.request_id;
  SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = r.id;

  IF v_offer.status = 'superseded' THEN
    PERFORM private.v2_fail('SUPERSEDED', 'This offer has been replaced by a newer one');
  ELSIF v_offer.status IN ('withdrawn', 'expired', 'accepted', 'declined') THEN
    PERFORM private.v2_fail('OFFER_CLOSED', 'This offer is no longer open');
  ELSIF v_offer.status = 'open' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'The worker has not answered this offer yet');
  END IF;
  IF r.work_stage <> 'reviewing' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This job is no longer being offered');
  END IF;
  IF p_action IS NULL OR p_action NOT IN ('accept_counter', 'counter', 'reject_counter') THEN
    PERFORM private.v2_bad_input('p_action', 'Accept the counter, counter again or reject it');
  END IF;

  IF v_offer.status = 'countered' THEN
    SELECT * INTO v_counter FROM public."MaintenancePriceVersions"
    WHERE request_id = r.id AND kind = 'worker_counter' AND supersedes_id = v_offer.price_version_id
      AND status = 'proposed'
    ORDER BY id DESC LIMIT 1;
  END IF;

  IF p_action = 'accept_counter' THEN
    IF v_offer.status <> 'countered' THEN
      PERFORM private.v2_fail('INVALID_TRANSITION', 'There is no counter to accept');
    END IF;
    IF p_comp_cents IS NOT NULL THEN
      PERFORM private.v2_bad_input('p_comp_cents', 'Not used when accepting a counter');
    ELSIF p_markup_bps IS NOT NULL THEN
      PERFORM private.v2_bad_input('p_markup_bps', 'Not used when accepting a counter');
    ELSIF p_markup_flat_cents IS NOT NULL THEN
      PERFORM private.v2_bad_input('p_markup_flat_cents', 'Not used when accepting a counter');
    ELSIF p_override_cents IS NOT NULL THEN
      PERFORM private.v2_bad_input('p_override_cents', 'Not used when accepting a counter');
    END IF;
    IF v_counter.id IS NULL THEN
      PERFORM private.v2_fail('SUPERSEDED', 'This counter has been replaced');
    END IF;
    UPDATE public."MaintenanceJobOffers" SET status = 'superseded' WHERE id = v_offer.id;
    INSERT INTO public."MaintenanceJobOffers" (
      request_id, price_version_id, staff_id, worker_amount_cents, status, expires_at, responded_at,
      idempotency_key, created_by
    ) VALUES (
      r.id, v_counter.id, v_offer.staff_id, v_counter.worker_comp_cents, 'accepted', v_offer.expires_at, now(),
      p_idempotency_key, auth.uid()
    )
    RETURNING id INTO v_new_offer;
    PERFORM private.v2_offer_event(v_new_offer, 'accept', v_counter.worker_comp_cents, v_reason, 'admin');
    v_detail := private.v2_on_offer_accepted(r.id, v_new_offer, p_idempotency_key);
    v_version_id := v_counter.id;
    v_result := jsonb_build_object('version_id', v_counter.id);
  ELSIF p_action = 'counter' THEN
    IF p_comp_cents IS NULL OR p_comp_cents < 0 OR p_comp_cents > 100000000000 THEN
      PERFORM private.v2_bad_input('p_comp_cents', 'Enter the worker amount to offer');
    END IF;
    SELECT * INTO v_base FROM public."MaintenancePriceVersions"
    WHERE id = COALESCE(v_counter.id, v_offer.price_version_id);
    IF v_base.status <> 'proposed' THEN
      PERFORM private.v2_fail('SUPERSEDED', 'This price has been replaced');
    END IF;
    IF p_markup_bps IS NULL AND p_markup_flat_cents IS NULL THEN
      v_mode := private.v2_markup_mode(v_base.id);
    ELSE
      v_mode := jsonb_build_object('bps', p_markup_bps, 'flat', p_markup_flat_cents, 'source', NULL);
    END IF;
    v_version_id := private.v2_new_version(
      r.id, 'admin_counter', private.v2_rescale_comp(private.v2_version_lines(v_base.id), p_comp_cents),
      (v_mode ->> 'bps')::integer, (v_mode ->> 'flat')::bigint, p_override_cents, v_reason,
      v_base.id, v_base.scope_text_worker, v_base.scope_text_landlord, p_idempotency_key, v_mode ->> 'source'
    );
    UPDATE public."MaintenanceJobOffers" SET status = 'superseded' WHERE id = v_offer.id;
    INSERT INTO public."MaintenanceJobOffers" (
      request_id, price_version_id, staff_id, worker_amount_cents, status, expires_at, idempotency_key, created_by
    ) VALUES (
      r.id, v_version_id, v_offer.staff_id, p_comp_cents, 'open',
      now() + private.v2_ttl('offer', r.priority), p_idempotency_key, auth.uid()
    )
    RETURNING id INTO v_new_offer;
    PERFORM private.v2_offer_event(v_new_offer, 'admin_counter', p_comp_cents, v_reason);
    v_result := jsonb_build_object('version_id', v_version_id);
  ELSE
    UPDATE public."MaintenanceJobOffers"
    SET status = 'declined', responded_at = now(), response_reason = v_reason
    WHERE id = v_offer.id;
    PERFORM private.v2_offer_event(v_offer.id, 'decline', NULL, v_reason);
    IF v_counter.id IS NOT NULL THEN
      UPDATE public."MaintenancePriceVersions" SET status = 'rejected' WHERE id = v_counter.id;
    END IF;
  END IF;

  RETURN private.v2_finish(r.id, p_expected_version, c_rpc, p_idempotency_key, v_payload, v_result,
    jsonb_build_object('event_type', 'offer_admin_' || p_action, 'axis', 'approval', 'from_state', r.work_stage,
                       'entity', 'MaintenanceJobOffers', 'entity_id', COALESCE(v_new_offer, v_offer.id),
                       'payload', v_detail || jsonb_build_object('previous_offer_id', v_offer.id,
                                                                 'version_id', v_version_id,
                                                                 'comp_cents', p_comp_cents),
                       'reason', v_reason));
END;
$function$;

CREATE OR REPLACE FUNCTION public.mr_withdraw_offer(
  p_request_id bigint,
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
  c_rpc constant text := 'mr_withdraw_offer';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'reason', p_reason,
                                        'expected_version', p_expected_version);
  v_replay jsonb;
  r public."MaintenanceRequests";
  v_offers integer;
  v_approvals integer;
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_offer', true);
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;

  IF r.work_stage NOT IN ('submitted', 'reviewing') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only an offer under review can be withdrawn; reassign the job instead');
  END IF;
  v_offers := private.v2_close_offers(r.id, 'withdrawn', true);
  IF v_offers = 0 THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'There is no offer to withdraw');
  END IF;
  v_approvals := private.v2_close_approvals(r.id, 'withdrawn', false);
  UPDATE public."MaintenanceRequestWorkflow"
  SET offered_staff_id = NULL,
      info_requested_from = CASE WHEN info_requested_from = 'worker' THEN NULL ELSE info_requested_from END
  WHERE request_id = r.id;

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'offer_withdrawn', 'axis', 'approval', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('offers', v_offers, 'approvals', v_approvals),
                       'reason', p_reason));
END;
$function$;

-- ── Landlord decisions ─────────────────────────────────────────────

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
  IF NOT FOUND OR v_approval.landlord_id IS DISTINCT FROM private.current_landlord_id()
    OR v_approval.status = 'not_requested'
  THEN
    RAISE EXCEPTION 'Approval not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.v2_begin(v_approval.request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', CASE WHEN p_decision = 'approve' THEN 'v2_accept' ELSE 'v2_offer' END, true);

  SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = p_approval_id FOR UPDATE;
  SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_approval.price_version_id;
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = v_approval.request_id;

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

CREATE OR REPLACE FUNCTION public.mr_record_verbal_approval(
  p_approval_id bigint,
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
  c_rpc constant text := 'mr_record_verbal_approval';
  v_payload jsonb := jsonb_build_object('approval_id', p_approval_id, 'note', p_note,
                                        'expected_version', p_expected_version);
  v_replay jsonb;
  v_approval public."LandlordApprovals";
  v_version public."MaintenancePriceVersions";
  r public."MaintenanceRequests";
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = p_approval_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Approval not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.v2_begin(v_approval.request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_accept', true);

  SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = p_approval_id FOR UPDATE;
  SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_approval.price_version_id;
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = v_approval.request_id;

  IF v_note IS NULL OR char_length(v_note) > 2000 THEN
    PERFORM private.v2_bad_input('p_note', 'Note who approved and how (at most 2000 characters)');
  END IF;
  IF v_approval.status IN ('superseded', 'withdrawn', 'expired') THEN
    PERFORM private.v2_fail('SUPERSEDED', 'This approval request has been replaced');
  ELSIF v_approval.status NOT IN ('pending', 'info_requested') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This approval request has already been answered');
  END IF;
  IF NOT (
    (v_version.kind = 'change_order' AND r.work_stage = 'on_hold')
    OR (v_version.kind = 'final' AND r.work_stage = 'work_completed')
    OR (v_version.kind NOT IN ('change_order', 'final') AND r.work_stage = 'reviewing')
  ) THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This approval request no longer applies');
  END IF;

  PERFORM private.v2_apply_approval(v_approval.id, v_note);

  RETURN private.v2_finish(r.id, p_expected_version, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('approval_id', v_approval.id, 'status', 'approved'),
    jsonb_build_object('event_type', 'landlord_approve', 'axis', 'approval', 'from_state', r.work_stage,
                       'entity', 'LandlordApprovals', 'entity_id', v_approval.id,
                       'payload', jsonb_build_object('verbal', true, 'recorded_by', auth.uid(),
                                                     'version_id', v_version.id,
                                                     'landlord_price_cents', v_approval.landlord_price_cents),
                       'reason', v_note));
END;
$function$;

-- ── Reassign ───────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.mr_reassign(
  p_request_id bigint,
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
  c_rpc constant text := 'mr_reassign';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'reason', p_reason,
                                        'expected_version', p_expected_version);
  v_replay jsonb;
  r public."MaintenanceRequests";
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_reassign', true);
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;

  IF r.work_stage NOT IN ('authorized', 'scheduled', 'in_progress', 'on_hold') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only an assigned job can be reassigned');
  END IF;
  IF v_reason IS NULL OR char_length(v_reason) > 2000 THEN
    PERFORM private.v2_bad_input('p_reason', 'Say why (at most 2000 characters)');
  END IF;

  PERFORM private.v2_close_offers(r.id, 'withdrawn', true);
  PERFORM private.v2_close_approvals(r.id, 'withdrawn', false);
  UPDATE public."MaintenanceVisits" SET status = 'cancelled' WHERE request_id = r.id AND status = 'planned';
  UPDATE public."MaintenanceChangeOrders" SET status = 'withdrawn'
  WHERE request_id = r.id AND status IN ('proposed', 'admin_accepted');
  UPDATE public."MaintenanceRequestWorkflow"
  SET offered_staff_id = NULL, info_requested_from = NULL
  WHERE request_id = r.id;

  PERFORM private.v2_set_stage(r.id, 'reviewing', 'Being reassigned', jsonb_build_object(
    'assigned_staff_id', NULL, 'scheduled_for', NULL, 'scheduled_end_at', NULL, 'started_at', NULL,
    'hold_kind', NULL, 'hold_reason', NULL, 'next_follow_up_date', NULL
  ));

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'reassigned', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('previous_staff_id', r.assigned_staff_id),
                       'reason', v_reason));
END;
$function$;

-- ── Emergency ──────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.mr_declare_emergency(
  p_request_id bigint,
  p_reason text,
  p_staff_id bigint,
  p_lines jsonb,
  p_until timestamptz,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'mr_declare_emergency';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'reason', p_reason, 'staff_id', p_staff_id,
                                        'lines', p_lines, 'until', p_until, 'expected_version', p_expected_version);
  v_replay jsonb;
  r public."MaintenanceRequests";
  w public."MaintenanceRequestWorkflow";
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_until timestamptz;
  v_rule record;
  v_price jsonb;
  v_version public."MaintenancePriceVersions";
  v_version_id bigint;
  v_landlord bigint;
  v_approval bigint;
  v_offer bigint;
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_emergency', true);
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = p_request_id;

  IF r.work_stage NOT IN ('submitted', 'reviewing') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'An emergency is declared before work is arranged');
  END IF;
  IF v_reason IS NULL OR char_length(v_reason) > 2000 THEN
    PERFORM private.v2_bad_input('p_reason', 'Say what the emergency is (at most 2000 characters)');
  END IF;
  IF p_staff_id IS NULL OR NOT private.v2_is_bookable_worker(p_staff_id) THEN
    PERFORM private.v2_bad_input('p_staff_id', 'Choose an approved worker');
  END IF;
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' OR jsonb_array_length(p_lines) = 0 THEN
    PERFORM private.v2_bad_input('p_lines', 'Add at least one price line');
  END IF;
  v_until := COALESCE(
    p_until,
    now() + make_interval(hours => LEAST(private.v2_setting_bigint('maintenance_emergency_window_hours', 72), 72)::integer)
  );
  IF v_until <= now() OR v_until > now() + interval '72 hours' THEN
    PERFORM private.v2_bad_input('p_until', 'The emergency window ends within 72 hours from now');
  END IF;

  SELECT * INTO v_rule FROM private.resolve_markup_rule(r.id);
  BEGIN
    v_price := private.compute_maintenance_price(p_lines, v_rule.markup_bps, NULL, NULL,
                                                 v_rule.band_min_bps, v_rule.band_max_bps);
  EXCEPTION WHEN invalid_parameter_value THEN
    PERFORM private.v2_bad_input('p_lines', SQLERRM);
  END;
  IF (v_price ->> 'landlord_price')::bigint > private.v2_setting_bigint('maintenance_emergency_cap_cents', 50000) THEN
    PERFORM private.v2_fail('OVER_EMERGENCY_CAP', 'Emergency work is limited to the make-safe cap');
  END IF;
  v_landlord := private.v2_request_landlord(r.id);
  IF v_landlord IS NULL THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This property has no owner to ratify the work');
  END IF;

  PERFORM private.v2_close_offers(r.id, 'superseded', true);
  PERFORM private.v2_close_approvals(r.id, 'superseded', true);
  v_version_id := private.v2_new_version(r.id, 'emergency', p_lines, NULL, NULL, NULL, NULL,
                                         w.current_price_version_id, NULL, NULL, p_idempotency_key);
  SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_version_id;

  UPDATE public."MaintenanceRequestWorkflow"
  SET emergency_version_id = v_version_id,
      emergency_until = v_until,
      emergency_reason = v_reason,
      emergency_declared_by = auth.uid(),
      offered_staff_id = p_staff_id,
      info_requested_from = NULL
  WHERE request_id = r.id;

  INSERT INTO public."LandlordApprovals" (
    request_id, price_version_id, landlord_id, landlord_price_cents, scope_text, status,
    requested_at, expires_at, idempotency_key, created_by
  ) VALUES (
    r.id, v_version_id, v_landlord, v_version.landlord_price_cents, NULL, 'emergency_pending_ratification',
    now(), now() + private.v2_ttl('approval', r.priority), p_idempotency_key, auth.uid()
  )
  RETURNING id INTO v_approval;

  INSERT INTO public."MaintenanceJobOffers" (
    request_id, price_version_id, staff_id, worker_amount_cents, status, responded_at, idempotency_key, created_by
  ) VALUES (
    r.id, v_version_id, p_staff_id, v_version.worker_comp_cents, 'accepted', now(), p_idempotency_key, auth.uid()
  )
  RETURNING id INTO v_offer;
  PERFORM private.v2_offer_event(v_offer, 'offer', v_version.worker_comp_cents, NULL);

  PERFORM private.v2_set_stage(r.id, 'authorized', 'Urgent work authorized',
    jsonb_build_object('assigned_staff_id', p_staff_id));

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('version_id', v_version_id, 'approval_id', v_approval),
    jsonb_build_object('event_type', 'emergency_declared', 'axis', 'approval', 'from_state', r.work_stage,
                       'entity', 'MaintenancePriceVersions', 'entity_id', v_version_id,
                       'payload', jsonb_build_object('staff_id', p_staff_id, 'until', v_until,
                                                     'landlord_price_cents', v_version.landlord_price_cents,
                                                     'approval_id', v_approval, 'offer_id', v_offer),
                       'reason', v_reason));
END;
$function$;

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
  r public."MaintenanceRequests";
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_status text;
BEGIN
  PERFORM private.v2_require_role(ARRAY['landlord']);
  SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = p_approval_id;
  IF NOT FOUND OR v_approval.landlord_id IS DISTINCT FROM private.current_landlord_id()
    OR v_approval.status = 'not_requested'
  THEN
    RAISE EXCEPTION 'Approval not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.v2_begin(v_approval.request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_emergency', true);

  SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = p_approval_id FOR UPDATE;
  SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_approval.price_version_id;
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = v_approval.request_id;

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
      PERFORM private.v2_approve_version(r.id, v_version.id);
    ELSE
      -- The emergency version was replaced by a final cost while waiting: a
      -- material final cost now goes to the owner like any other.
      SELECT * INTO v_final FROM public."MaintenancePriceVersions"
      WHERE request_id = r.id AND kind = 'final' AND status = 'proposed'
      ORDER BY id DESC LIMIT 1;
      IF v_final.id IS NOT NULL
        AND private.v2_is_material(v_final.landlord_price_cents, v_version.landlord_price_cents, false)
        AND NOT EXISTS (SELECT 1 FROM public."LandlordApprovals" WHERE price_version_id = v_final.id)
      THEN
        PERFORM private.v2_request_approval(r.id, v_final.id, p_idempotency_key);
      END IF;
    END IF;
  ELSE
    UPDATE public."LandlordApprovals"
    SET status = 'disputed', responded_by = auth.uid(), responded_at = now(), response_note = v_note
    WHERE id = v_approval.id;
  END IF;

  SELECT status INTO v_status FROM public."LandlordApprovals" WHERE id = v_approval.id;
  RETURN private.v2_finish(r.id, p_expected_version, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('approval_id', v_approval.id, 'status', v_status),
    jsonb_build_object('event_type', 'emergency_' || p_decision, 'axis', 'approval', 'from_state', r.work_stage,
                       'entity', 'LandlordApprovals', 'entity_id', v_approval.id,
                       'payload', jsonb_build_object('version_id', v_version.id), 'reason', v_note));
END;
$function$;

-- ── Visit and work ─────────────────────────────────────────────────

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
  PERFORM set_config('lg.mr_flow', 'v2_schedule', true);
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
  IF r.work_stage = 'on_hold' AND r.hold_kind = 'change_order' AND private.v2_change_order_pending(r.id) THEN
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
  c_rpc constant text := 'mr_start_work';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'expected_version', p_expected_version);
  v_replay jsonb;
  v_role text;
  r public."MaintenanceRequests";
BEGIN
  v_role := private.v2_require_role(ARRAY['admin', 'worker']);
  PERFORM private.v2_require_assigned(p_request_id, v_role);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_start', true);
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF v_role = 'worker' AND r.assigned_staff_id IS DISTINCT FROM private.current_staff_id() THEN
    RAISE EXCEPTION 'This job is not assigned to you' USING ERRCODE = '42501';
  END IF;

  IF r.work_stage <> 'scheduled' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only a scheduled job can be started');
  END IF;
  IF NOT private.v2_is_authorized(r.id) THEN
    PERFORM private.v2_fail('NEEDS_APPROVAL', 'This job has no approved price, so it cannot be started');
  END IF;

  PERFORM private.v2_set_stage(r.id, 'in_progress', 'Work started',
    jsonb_build_object('started_at', GREATEST(now(), r.created_at)));
  PERFORM private.assert_mr_v2_authorized(r.id);

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'work_started', 'axis', 'operational', 'from_state', r.work_stage));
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
  c_rpc constant text := 'mr_hold';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'hold_kind', p_hold_kind, 'note', p_note,
                                        'follow_up', p_follow_up, 'expected_version', p_expected_version);
  v_replay jsonb;
  v_role text;
  r public."MaintenanceRequests";
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
BEGIN
  v_role := private.v2_require_role(ARRAY['admin', 'worker']);
  PERFORM private.v2_require_assigned(p_request_id, v_role);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_hold', true);
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF v_role = 'worker' AND r.assigned_staff_id IS DISTINCT FROM private.current_staff_id() THEN
    RAISE EXCEPTION 'This job is not assigned to you' USING ERRCODE = '42501';
  END IF;

  IF r.work_stage NOT IN ('scheduled', 'in_progress') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only a scheduled or started job can be put on hold');
  END IF;
  IF p_hold_kind IS NULL OR p_hold_kind NOT IN ('parts', 'access', 'other') THEN
    PERFORM private.v2_bad_input('p_hold_kind', 'Choose parts, access or other');
  END IF;
  IF p_follow_up IS NOT NULL AND p_follow_up < current_date THEN
    PERFORM private.v2_bad_input('p_follow_up', 'The follow-up date cannot be in the past');
  END IF;
  IF char_length(COALESCE(v_note, '')) > 2000 THEN
    PERFORM private.v2_bad_input('p_note', 'At most 2000 characters');
  END IF;

  UPDATE public."MaintenanceRequestWorkflow" SET hold_note = v_note WHERE request_id = r.id;
  PERFORM private.v2_set_stage(r.id, 'on_hold', private.v2_hold_reason(p_hold_kind), jsonb_build_object(
    'hold_kind', p_hold_kind,
    'hold_reason', private.v2_hold_reason(p_hold_kind),
    'next_follow_up_date', COALESCE(p_follow_up, current_date + 1)
  ));

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'work_held', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('hold_kind', p_hold_kind, 'follow_up', p_follow_up),
                       'reason', v_note));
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
  PERFORM set_config('lg.mr_flow', 'v2_resume', true);
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF v_role = 'worker' AND r.assigned_staff_id IS DISTINCT FROM private.current_staff_id() THEN
    RAISE EXCEPTION 'This job is not assigned to you' USING ERRCODE = '42501';
  END IF;

  IF r.work_stage <> 'on_hold' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This job is not on hold');
  END IF;
  IF r.hold_kind = 'change_order' AND private.v2_change_order_pending(r.id) THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'A change order is waiting for a decision');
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

-- ── Change orders ──────────────────────────────────────────────────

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
  PERFORM set_config('lg.mr_flow', 'v2_hold', true);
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
  IF EXISTS (SELECT 1 FROM public."MaintenanceChangeOrders" WHERE request_id = r.id AND status = 'proposed') THEN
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

  IF v_role = 'worker' THEN
    PERFORM private.v2_set_stage(r.id, 'on_hold', private.v2_hold_reason('change_order'), jsonb_build_object(
      'hold_kind', 'change_order',
      'hold_reason', private.v2_hold_reason('change_order'),
      'next_follow_up_date', COALESCE(r.next_follow_up_date, current_date + 1)
    ));
  END IF;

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
  PERFORM set_config('lg.mr_flow', 'v2_hold', true);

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
      PERFORM set_config('lg.mr_flow', 'v2_resume', true);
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

    -- The office proposed a change that moves the worker's pay: the worker
    -- accepts it through a new offer.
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
    END IF;

    IF v_material THEN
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
        PERFORM set_config('lg.mr_flow', 'v2_resume', true);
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

-- ── Completion and close ───────────────────────────────────────────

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
  PERFORM set_config('lg.mr_flow', 'v2_complete', true);
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF r.assigned_staff_id IS DISTINCT FROM private.current_staff_id() THEN
    RAISE EXCEPTION 'This job is not assigned to you' USING ERRCODE = '42501';
  END IF;

  IF r.work_stage <> 'in_progress' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only a job in progress can be completed');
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

  -- Same stored-photo rule as the legacy completion: this worker's own photo,
  -- whose file reached storage, taken in the current visit (since the visit
  -- was booked, and since the last reopen).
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

  -- Final cost differs from the price the job ran on: a 'final' version for
  -- the office; a material increase also goes to the owner.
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
  v_base public."MaintenancePriceVersions";
  v_approval public."LandlordApprovals";
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_close', true);
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;

  IF r.work_stage <> 'work_completed' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only completed work can be verified and closed');
  END IF;

  SELECT * INTO v_final FROM public."MaintenancePriceVersions"
  WHERE request_id = r.id AND kind = 'final' AND status = 'proposed'
  ORDER BY id DESC LIMIT 1;
  IF v_final.id IS NOT NULL THEN
    SELECT * INTO v_approval FROM public."LandlordApprovals"
    WHERE price_version_id = v_final.id ORDER BY id DESC LIMIT 1;
    IF v_approval.status IN ('pending', 'info_requested', 'reconsideration_requested') THEN
      PERFORM private.v2_fail('NEEDS_APPROVAL', 'The owner must approve the final cost first');
    END IF;
    v_base := private.v2_baseline_version(r.id);
    IF v_approval.id IS NULL
      AND private.v2_is_material(v_final.landlord_price_cents, v_base.landlord_price_cents, false)
    THEN
      PERFORM private.v2_fail('NEEDS_APPROVAL', 'The owner must approve the final cost first');
    END IF;
    PERFORM private.v2_approve_version(r.id, v_final.id);
  END IF;

  -- Prices are locked: nothing stays open on a closed job.
  PERFORM private.v2_close_open_versions(r.id);

  PERFORM private.v2_set_stage(r.id, 'closed', 'Verified and closed',
    jsonb_build_object('admin_closed_at', now(), 'admin_closed_by', auth.uid()));

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'closed', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('final_version_id', v_final.id), 'reason', p_note));
END;
$function$;

-- ── Reopen and cancel ──────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.mr_reopen(
  p_request_id bigint,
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
  c_rpc constant text := 'mr_reopen';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'reason', p_reason,
                                        'expected_version', p_expected_version);
  v_replay jsonb;
  r public."MaintenanceRequests";
  v_reason text := NULLIF(btrim(COALESCE(p_reason, '')), '');
  v_version bigint;
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_reopen', true);
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;

  IF r.work_stage NOT IN ('work_completed', 'closed') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only completed work can be reopened; a cancelled request never');
  END IF;
  IF v_reason IS NULL OR char_length(v_reason) > 2000 THEN
    PERFORM private.v2_bad_input('p_reason', 'Say why (at most 2000 characters)');
  END IF;

  v_version := private.v2_do_reopen(r.id, p_idempotency_key);

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('version_id', v_version),
    jsonb_build_object('event_type', 'reopened', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('warranty_version_id', v_version), 'reason', v_reason));
END;
$function$;

CREATE OR REPLACE FUNCTION public.mr_cancel(
  p_request_id bigint,
  p_cancel_code text,
  p_note text,
  p_fee_cents bigint,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'mr_cancel';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'cancel_code', p_cancel_code, 'note', p_note,
                                        'fee_cents', p_fee_cents, 'expected_version', p_expected_version);
  v_replay jsonb;
  v_role text;
  r public."MaintenanceRequests";
  w public."MaintenanceRequestWorkflow";
  v_note text := NULLIF(btrim(COALESCE(p_note, '')), '');
  v_version bigint;
BEGIN
  v_role := private.v2_require_role(ARRAY['admin', 'tenant']);
  IF NOT private.v2_can_see(p_request_id, v_role) THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM set_config('lg.mr_flow', 'v2_cancel', true);
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = p_request_id;

  IF r.work_stage NOT IN ('submitted', 'reviewing', 'authorized', 'scheduled', 'in_progress', 'on_hold') THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This request can no longer be cancelled');
  END IF;
  IF p_cancel_code IS NULL
    OR p_cancel_code NOT IN ('tenant_withdrew', 'duplicate', 'resolved_without_visit', 'landlord_declined', 'other')
  THEN
    PERFORM private.v2_bad_input('p_cancel_code', 'Choose a cancellation reason');
  END IF;
  IF v_role = 'tenant' THEN
    IF r.work_stage NOT IN ('submitted', 'reviewing') THEN
      PERFORM private.v2_fail('INVALID_TRANSITION', 'Work is already arranged; ask the office to cancel');
    END IF;
    IF p_cancel_code <> 'tenant_withdrew' THEN
      PERFORM private.v2_bad_input('p_cancel_code', 'A tenant withdraws the request');
    END IF;
    IF p_fee_cents IS NOT NULL THEN
      PERFORM private.v2_bad_input('p_fee_cents', 'Only the office sets a cancellation fee');
    END IF;
  END IF;
  IF p_fee_cents IS NOT NULL AND (p_fee_cents < 0 OR p_fee_cents > 100000000000) THEN
    PERFORM private.v2_bad_input('p_fee_cents', 'Fee out of range');
  END IF;
  IF char_length(COALESCE(v_note, '')) > 2000 THEN
    PERFORM private.v2_bad_input('p_note', 'At most 2000 characters');
  END IF;

  PERFORM private.v2_close_offers(r.id, 'withdrawn', true);
  PERFORM private.v2_close_approvals(r.id, 'withdrawn', true);
  UPDATE public."MaintenanceVisits" SET status = 'cancelled' WHERE request_id = r.id AND status = 'planned';
  UPDATE public."MaintenanceChangeOrders" SET status = 'withdrawn'
  WHERE request_id = r.id AND status IN ('proposed', 'admin_accepted');

  IF COALESCE(p_fee_cents, 0) > 0 THEN
    v_version := private.v2_new_version(
      r.id, 'cancellation',
      jsonb_build_array(jsonb_build_object('kind', 'cancellation_fee', 'description', 'Cancellation fee',
                                           'amount_cents', p_fee_cents)),
      NULL, NULL, NULL, NULL, w.current_price_version_id, NULL, NULL, p_idempotency_key
    );
    PERFORM private.v2_approve_version(r.id, v_version);
  ELSE
    PERFORM private.v2_close_open_versions(r.id);
  END IF;

  UPDATE public."MaintenanceRequestWorkflow"
  SET cancel_note = v_note, info_requested_from = NULL, offered_staff_id = NULL
  WHERE request_id = r.id;

  PERFORM private.v2_set_stage(r.id, 'cancelled', 'Cancelled', jsonb_build_object(
    'cancel_code', p_cancel_code,
    'cancelled_at', now(),
    'closed_at', GREATEST(now(), COALESCE(r.started_at, r.created_at)),
    'resolution_notes', CASE p_cancel_code
      WHEN 'tenant_withdrew' THEN 'Cancelled: withdrawn by the tenant'
      WHEN 'duplicate' THEN 'Cancelled: duplicate request'
      WHEN 'resolved_without_visit' THEN 'Cancelled: resolved without a visit'
      ELSE 'Cancelled'
    END,
    'hold_kind', NULL, 'hold_reason', NULL, 'next_follow_up_date', NULL
  ));

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload,
    CASE WHEN v_version IS NOT NULL THEN jsonb_build_object('version_id', v_version) ELSE '{}'::jsonb END,
    jsonb_build_object('event_type', 'cancelled', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('cancel_code', p_cancel_code, 'fee_cents', p_fee_cents,
                                                     'by', v_role, 'version_id', v_version),
                       'reason', v_note));
END;
$function$;

-- ── Legacy tenant RPCs: v2 branches (contract §3 mr_reopen) ────────

-- Re-created from the latest body (20261124120000_request_completion_fixes)
-- with one addition: a v2 block right after the row is locked and the
-- existing checks (tenant, note, completed, not confirmed). A v2 request is
-- reopened only from work_completed, or from closed within 30 days of the
-- office closing it; never cancelled. The note is still saved as a
-- tenant-visible message, then private.v2_do_reopen runs (warranty version,
-- stage authorized) and one workflow event is written. The legacy path for v1
-- requests is byte-for-byte the same.
CREATE OR REPLACE FUNCTION public.reopen_maintenance_request_not_fixed(
  p_request_id bigint,
  p_note text
)
RETURNS public."MaintenanceRequests"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_tenant bigint;
  v_note text;
  v_next_status text;
  v_request public."MaintenanceRequests";
  v_from_stage text;
  v_version bigint;
BEGIN
  v_tenant := private.current_tenant_id();
  IF v_tenant IS NULL OR private.current_role() IS DISTINCT FROM 'tenant'::public.app_role THEN
    RAISE EXCEPTION 'Only the tenant who reported the request can reopen it' USING ERRCODE = '42501';
  END IF;

  v_note := NULLIF(btrim(COALESCE(p_note, '')), '');
  IF v_note IS NULL THEN
    RAISE EXCEPTION 'Say what is still wrong';
  END IF;
  IF char_length(v_note) > 1000 THEN
    RAISE EXCEPTION 'The note must be at most 1000 characters';
  END IF;

  SELECT * INTO v_request
  FROM public."MaintenanceRequests"
  WHERE id = p_request_id
  FOR UPDATE;
  IF NOT FOUND OR v_request.submitted_by_tenant_id IS DISTINCT FROM v_tenant THEN
    RAISE EXCEPTION 'Only the tenant who reported the request can reopen it' USING ERRCODE = '42501';
  END IF;
  IF v_request.status <> 'Closed' THEN
    RAISE EXCEPTION 'This request is not completed yet';
  END IF;
  IF v_request.tenant_fix_response = 'confirmed' THEN
    RAISE EXCEPTION 'You already confirmed this is fixed. Report a new problem instead';
  END IF;

  -- W2: a v2 request reopens through the workflow.
  IF v_request.workflow_version = 2 THEN
    IF NOT private.maintenance_workflow_v2_enabled() THEN
      RAISE EXCEPTION 'The new maintenance workflow is switched off' USING ERRCODE = 'P0001', HINT = 'FEATURE_OFF';
    END IF;
    IF NOT (
      v_request.work_stage = 'work_completed'
      OR (v_request.work_stage = 'closed' AND v_request.admin_closed_at > now() - interval '30 days')
    ) THEN
      RAISE EXCEPTION 'This request can no longer be reopened; report a new problem instead'
        USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
    END IF;
    v_from_stage := v_request.work_stage;

    INSERT INTO public."MaintenanceRequestComments" (
      maintenance_request_id, author_user_id, author_role, author_tenant_id, body, visibility
    ) VALUES (
      p_request_id, auth.uid(), 'tenant'::public.app_role, v_tenant,
      'Still a problem: ' || v_note, 'tenant_visible'
    );

    PERFORM set_config('lg.mr_flow', 'v2_reopen', true);
    v_version := private.v2_do_reopen(p_request_id, NULL);
    PERFORM set_config('lg.mr_flow', '', true);

    INSERT INTO public."MaintenanceWorkflowEvents" (
      request_id, event_type, axis, from_state, to_state, actor_user_id, actor_role, payload, reason
    ) VALUES (
      p_request_id, 'reopened', 'operational', v_from_stage, 'authorized', auth.uid(), 'tenant',
      jsonb_build_object('rpc', 'reopen_maintenance_request_not_fixed', 'warranty_version_id', v_version),
      v_note
    );

    SELECT * INTO v_request FROM public."MaintenanceRequests" WHERE id = p_request_id;
    RETURN v_request;
  END IF;

  -- The note is a normal request message: the worker, the office and the
  -- tenant see it in the timeline.
  INSERT INTO public."MaintenanceRequestComments" (
    maintenance_request_id, author_user_id, author_role, author_tenant_id, body, visibility
  ) VALUES (
    p_request_id, auth.uid(), 'tenant'::public.app_role, v_tenant,
    'Still a problem: ' || v_note, 'tenant_visible'
  );

  v_next_status := CASE
    WHEN v_request.assigned_staff_id IS NOT NULL AND v_request.scheduled_for IS NOT NULL THEN 'Scheduled'
    ELSE 'Open'
  END;

  PERFORM set_config('lg.mr_flow', 'tenant_reopen', true);
  PERFORM set_config('lg.mr_history_note', 'Tenant says it is not fixed', true);
  UPDATE public."MaintenanceRequests"
  SET status = v_next_status,
      closed_at = NULL
  WHERE id = p_request_id
  RETURNING * INTO v_request;
  PERFORM set_config('lg.mr_flow', '', true);
  PERFORM set_config('lg.mr_history_note', '', true);

  RETURN v_request;
END;
$function$;

COMMENT ON FUNCTION public.reopen_maintenance_request_not_fixed(bigint, text) IS
  'Reporting tenant: the completed fix did not hold. Saves the note as a request message and reopens the request (Scheduled with its worker, or Open). W2: a v2 request reopens through the workflow (from work_completed, or closed within 30 days; never cancelled) to authorized with a $0 warranty version.';

-- Re-created from the latest body (20261118190000_worker_job_pool) with one
-- addition: on a v2 request the answer is accepted only from work_completed
-- or closed (a cancelled request is Closed too, but there is nothing to
-- confirm), and one workflow event is written. v1 behaviour is unchanged.
CREATE OR REPLACE FUNCTION public.confirm_maintenance_request_fixed(
  p_request_id bigint,
  p_fixed boolean,
  p_note text DEFAULT NULL
)
RETURNS public."MaintenanceRequests"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_tenant bigint;
  v_note text;
  v_request public."MaintenanceRequests";
BEGIN
  v_tenant := private.current_tenant_id();
  IF v_tenant IS NULL OR private.current_role() IS DISTINCT FROM 'tenant'::public.app_role THEN
    RAISE EXCEPTION 'Only the tenant who reported the request can confirm the fix' USING ERRCODE = '42501';
  END IF;
  IF p_fixed IS NULL THEN
    RAISE EXCEPTION 'Say whether the problem is fixed';
  END IF;

  v_note := NULLIF(btrim(COALESCE(p_note, '')), '');
  IF v_note IS NOT NULL AND char_length(v_note) > 1000 THEN
    RAISE EXCEPTION 'The note must be at most 1000 characters';
  END IF;

  SELECT * INTO v_request
  FROM public."MaintenanceRequests"
  WHERE id = p_request_id
  FOR UPDATE;
  IF NOT FOUND OR v_request.submitted_by_tenant_id IS DISTINCT FROM v_tenant THEN
    RAISE EXCEPTION 'Only the tenant who reported the request can confirm the fix' USING ERRCODE = '42501';
  END IF;
  IF v_request.status <> 'Closed' THEN
    RAISE EXCEPTION 'This request is not completed yet';
  END IF;
  -- W2: only completed work is confirmed.
  IF v_request.workflow_version = 2 AND v_request.work_stage NOT IN ('work_completed', 'closed') THEN
    RAISE EXCEPTION 'This request is not completed yet' USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  PERFORM set_config('lg.mr_flow', 'tenant_fix', true);
  UPDATE public."MaintenanceRequests"
  SET tenant_fix_response = CASE WHEN p_fixed THEN 'confirmed' ELSE 'not_fixed' END,
      tenant_fix_responded_at = now(),
      tenant_fix_note = v_note
  WHERE id = p_request_id
  RETURNING * INTO v_request;
  PERFORM set_config('lg.mr_flow', '', true);

  INSERT INTO public."MaintenanceRequestStatusHistory" (
    maintenance_request_id, from_status, to_status, changed_by_user_id, changed_by_role, note
  ) VALUES (
    p_request_id, 'Closed', 'Closed', auth.uid(), 'tenant'::public.app_role,
    CASE WHEN p_fixed THEN 'Tenant confirmed it is fixed' ELSE 'Tenant says it is not fixed' END
  );

  IF v_request.workflow_version = 2 THEN
    INSERT INTO public."MaintenanceWorkflowEvents" (
      request_id, event_type, axis, from_state, to_state, actor_user_id, actor_role, payload, reason
    ) VALUES (
      p_request_id, CASE WHEN p_fixed THEN 'tenant_confirmed_fixed' ELSE 'tenant_not_fixed' END, 'operational',
      v_request.work_stage, v_request.work_stage, auth.uid(), 'tenant',
      jsonb_build_object('rpc', 'confirm_maintenance_request_fixed'), v_note
    );
  END IF;

  RETURN v_request;
END;
$function$;
