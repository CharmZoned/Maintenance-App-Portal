-- Wave 2 / WS-2, group 2: shared internals of the v2 workflow RPCs
-- (docs/plans/maintenance-workflow-v2-rpc-contract.md §0, §1; plan §3 rules
-- 3-5, 9, 10; §5.2; §11).
--
-- Every function here is in the private schema, SECURITY DEFINER with
-- search_path '', and not executable by anon or authenticated: only the public
-- v2 RPCs (and the database) call them.
--
--   v2_fail(hint, message)               P0001 with a contract HINT
--   v2_bad_input(param, message)         22023 with HINT = the p_ parameter name
--   v2_setting_bigint(key, default)      Settings value as bigint (default when missing/garbled)
--   v2_require_role(roles)               switch first (FEATURE_OFF), then the caller's
--                                        approved role (42501); returns admin|worker|landlord|tenant
--   v2_viewer_role()                     the same mapping, no switch check, NULL when none
--   v2_begin(request, expected_version, rpc, key, payload)
--                                        switch → row lock (FOR UPDATE; P0002 if missing) →
--                                        idempotency lookup (stored response on a replay;
--                                        22023 on a reused key) → NOT_V2 → version check
--                                        (SUPERSEDED). Returns the stored response or NULL.
--                                        The lock is taken before the lookup so a duplicate
--                                        that waited on the first call's lock reads its
--                                        committed response instead of a stale version.
--                                        Callers have already checked the role (42501) and
--                                        that the caller may see the request (P0002).
--   v2_finish(request, expected_version, rpc, key, payload, result, event)
--                                        bumps row_version if the RPC did not write the row,
--                                        writes exactly one MaintenanceWorkflowEvents row,
--                                        builds the envelope {request_id, row_version,
--                                        work_stage, result} and stores it for replays.
--   v2_set_stage(request, stage, note, set)
--                                        sets work_stage and status (legacy_status_for_stage)
--                                        in one UPDATE with the extra columns in `set`; when
--                                        the stage moves but status does not, writes the
--                                        history row itself. Notes are money-free and
--                                        role-neutral; a landlord's step is recorded without
--                                        the landlord's id or role, so the tenant's timeline
--                                        never shows an owner.
--   v2_next_action(request, viewer_role) {my_action, waiting_on} per contract §1, role-safe:
--                                        a tenant waits on office|worker|null, a worker on
--                                        office|null (amendment 1), never landlord.
--   v2_is_material(new, last_approved, category_changed)
--                                        plan §5.2 / decision #5: more than
--                                        max(maintenance_reapproval_min_cents,
--                                        last × maintenance_reapproval_pct_bps) over the last
--                                        approved landlord price, or a category change.
-- and smaller helpers for the RPCs (versions, offers, approvals, messages).

-- ── Errors ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.v2_fail(p_hint text, p_message text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  RAISE EXCEPTION '%', p_message USING ERRCODE = 'P0001', HINT = p_hint;
END;
$function$;

CREATE OR REPLACE FUNCTION private.v2_bad_input(p_param text, p_message text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  RAISE EXCEPTION '%', p_message USING ERRCODE = '22023', HINT = p_param;
END;
$function$;

-- Money in text a tenant can read (contract §5): "$12", "12 $", "$ 1,200".
CREATE OR REPLACE FUNCTION private.v2_has_money_text(p_text text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT COALESCE(p_text ~ '\$\s?[0-9]|[0-9]\s?\$', false)
$function$;

-- ── Settings ───────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.v2_setting_bigint(p_key text, p_default bigint)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT COALESCE((
    SELECT CASE WHEN trim(setting.value) ~ '^[0-9]{1,15}$' THEN trim(setting.value)::bigint END
    FROM public."Settings" AS setting
    WHERE setting.key = p_key
  ), p_default)
$function$;

-- Offer / approval time to live: urgent requests get the *_urgent setting.
CREATE OR REPLACE FUNCTION private.v2_ttl(p_what text, p_priority text)
RETURNS interval
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT make_interval(hours => private.v2_setting_bigint(
    'maintenance_' || p_what || '_ttl_hours' || CASE WHEN p_priority = 'Urgent' THEN '_urgent' ELSE '' END,
    CASE
      WHEN p_what = 'offer' AND p_priority = 'Urgent' THEN 4
      WHEN p_what = 'offer' THEN 24
      WHEN p_priority = 'Urgent' THEN 4
      ELSE 48
    END
  )::integer)
$function$;

-- ── Who is calling ─────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.v2_viewer_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT CASE private.current_role()
    WHEN 'admin'::public.app_role THEN 'admin'
    WHEN 'maintenance'::public.app_role THEN
      CASE WHEN private.current_staff_id() IS NOT NULL THEN 'worker' END
    WHEN 'landlord'::public.app_role THEN
      CASE WHEN private.current_landlord_id() IS NOT NULL THEN 'landlord' END
    WHEN 'tenant'::public.app_role THEN
      CASE WHEN private.current_tenant_id() IS NOT NULL THEN 'tenant' END
  END
$function$;

CREATE OR REPLACE FUNCTION private.v2_require_role(p_roles text[])
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_role text;
BEGIN
  IF NOT private.maintenance_workflow_v2_enabled() THEN
    PERFORM private.v2_fail('FEATURE_OFF', 'The new maintenance workflow is switched off');
  END IF;
  v_role := private.v2_viewer_role();
  IF v_role IS NULL OR NOT (v_role = ANY (p_roles)) THEN
    RAISE EXCEPTION 'This account cannot do this' USING ERRCODE = '42501';
  END IF;
  RETURN v_role;
END;
$function$;

-- ── Begin / finish ─────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.v2_begin(
  p_request_id bigint,
  p_expected_version integer,
  p_rpc text,
  p_key uuid,
  p_payload jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_request public."MaintenanceRequests";
  v_stored jsonb;
BEGIN
  IF NOT private.maintenance_workflow_v2_enabled() THEN
    PERFORM private.v2_fail('FEATURE_OFF', 'The new maintenance workflow is switched off');
  END IF;
  IF p_key IS NULL THEN
    PERFORM private.v2_bad_input('p_idempotency_key', 'An idempotency key is required');
  END IF;

  SELECT * INTO v_request
  FROM public."MaintenanceRequests" AS request
  WHERE request.id = p_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
  END IF;

  v_stored := private.idem_lookup(p_rpc, p_key, private.idem_request_hash(p_payload));
  IF v_stored IS NOT NULL THEN
    RETURN v_stored;
  END IF;

  IF v_request.workflow_version <> 2 THEN
    PERFORM private.v2_fail('NOT_V2', 'This request is on the earlier workflow');
  END IF;
  IF p_expected_version IS NULL THEN
    PERFORM private.v2_bad_input('p_expected_version', 'The expected version is required');
  END IF;
  IF v_request.row_version <> p_expected_version THEN
    PERFORM private.v2_fail('SUPERSEDED', 'This request has changed since you loaded it');
  END IF;

  -- The request's 1:1 workflow row exists from the first v2 action on.
  INSERT INTO public."MaintenanceRequestWorkflow" (request_id)
  VALUES (p_request_id)
  ON CONFLICT (request_id) DO NOTHING;

  RETURN NULL;
END;
$function$;

CREATE OR REPLACE FUNCTION private.v2_finish(
  p_request_id bigint,
  p_expected_version integer,
  p_rpc text,
  p_key uuid,
  p_payload jsonb,
  p_result jsonb,
  p_event jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_request public."MaintenanceRequests";
  v_envelope jsonb;
BEGIN
  SELECT * INTO v_request FROM public."MaintenanceRequests" WHERE id = p_request_id;

  -- Every mutation moves row_version, so a client holding the old version is
  -- told SUPERSEDED. (A touch changes no column; the protect trigger allows it
  -- under the RPC's flow.)
  IF v_request.row_version = p_expected_version THEN
    UPDATE public."MaintenanceRequests"
    SET work_stage = work_stage
    WHERE id = p_request_id
    RETURNING * INTO v_request;
  END IF;

  INSERT INTO public."MaintenanceWorkflowEvents" (
    request_id, event_type, axis, from_state, to_state, entity, entity_id,
    actor_user_id, actor_role, payload, reason
  ) VALUES (
    p_request_id,
    p_event ->> 'event_type',
    COALESCE(p_event ->> 'axis', 'operational'),
    p_event ->> 'from_state',
    COALESCE(p_event ->> 'to_state', v_request.work_stage),
    p_event ->> 'entity',
    (p_event ->> 'entity_id')::bigint,
    auth.uid(),
    private.current_role()::text,
    COALESCE(p_event -> 'payload', '{}'::jsonb) || jsonb_build_object('rpc', p_rpc, 'args', p_payload),
    p_event ->> 'reason'
  );

  v_envelope := jsonb_build_object(
    'request_id', p_request_id,
    'row_version', v_request.row_version,
    'work_stage', v_request.work_stage,
    'result', COALESCE(p_result, '{}'::jsonb)
  );

  PERFORM private.idem_store(p_rpc, p_key, private.idem_request_hash(p_payload), v_envelope);
  RETURN v_envelope;
END;
$function$;

-- ── Stage ──────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.v2_set_stage(
  p_request_id bigint,
  p_stage text,
  p_note text,
  p_set jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_old public."MaintenanceRequests";
  v_new public."MaintenanceRequests";
  v_last_history bigint;
  v_landlord boolean := private.current_role() = 'landlord'::public.app_role;
  s jsonb := COALESCE(p_set, '{}'::jsonb);
BEGIN
  SELECT * INTO v_old FROM public."MaintenanceRequests" WHERE id = p_request_id;
  SELECT COALESCE(max(id), 0) INTO v_last_history
  FROM public."MaintenanceRequestStatusHistory" WHERE maintenance_request_id = p_request_id;

  PERFORM set_config('lg.mr_history_note', COALESCE(p_note, ''), true);
  UPDATE public."MaintenanceRequests"
  SET work_stage = p_stage,
      status = private.legacy_status_for_stage(p_stage),
      priority = CASE WHEN s ? 'priority' THEN s ->> 'priority' ELSE priority END,
      category = CASE WHEN s ? 'category' THEN s ->> 'category' ELSE category END,
      assigned_staff_id = CASE WHEN s ? 'assigned_staff_id' THEN (s ->> 'assigned_staff_id')::bigint ELSE assigned_staff_id END,
      scheduled_for = CASE WHEN s ? 'scheduled_for' THEN (s ->> 'scheduled_for')::timestamptz ELSE scheduled_for END,
      scheduled_end_at = CASE WHEN s ? 'scheduled_end_at' THEN (s ->> 'scheduled_end_at')::timestamptz ELSE scheduled_end_at END,
      started_at = CASE WHEN s ? 'started_at' THEN (s ->> 'started_at')::timestamptz ELSE started_at END,
      closed_at = CASE WHEN s ? 'closed_at' THEN (s ->> 'closed_at')::timestamptz ELSE closed_at END,
      hold_kind = CASE WHEN s ? 'hold_kind' THEN s ->> 'hold_kind' ELSE hold_kind END,
      hold_reason = CASE WHEN s ? 'hold_reason' THEN s ->> 'hold_reason' ELSE hold_reason END,
      next_follow_up_date = CASE WHEN s ? 'next_follow_up_date' THEN (s ->> 'next_follow_up_date')::date ELSE next_follow_up_date END,
      resolution_notes = CASE WHEN s ? 'resolution_notes' THEN s ->> 'resolution_notes' ELSE resolution_notes END,
      cancel_code = CASE WHEN s ? 'cancel_code' THEN s ->> 'cancel_code' ELSE cancel_code END,
      cancelled_at = CASE WHEN s ? 'cancelled_at' THEN (s ->> 'cancelled_at')::timestamptz ELSE cancelled_at END,
      admin_closed_at = CASE WHEN s ? 'admin_closed_at' THEN (s ->> 'admin_closed_at')::timestamptz ELSE admin_closed_at END,
      admin_closed_by = CASE WHEN s ? 'admin_closed_by' THEN (s ->> 'admin_closed_by')::uuid ELSE admin_closed_by END
  WHERE id = p_request_id
  RETURNING * INTO v_new;
  PERFORM set_config('lg.mr_history_note', '', true);

  -- Same status, new stage (e.g. work_completed → closed, reviewing →
  -- authorized): the history trigger saw no status change, so record the step.
  IF v_old.status IS NOT DISTINCT FROM v_new.status
    AND v_old.work_stage IS DISTINCT FROM v_new.work_stage
  THEN
    INSERT INTO public."MaintenanceRequestStatusHistory" (
      maintenance_request_id, from_status, to_status, changed_by_user_id, changed_by_role, note
    ) VALUES (
      p_request_id, v_old.status, v_new.status,
      CASE WHEN v_landlord THEN NULL ELSE auth.uid() END,
      CASE WHEN v_landlord THEN NULL ELSE private.current_role() END,
      p_note
    );
  END IF;

  -- The tenant reads the history: an owner's step is recorded as a system step.
  IF v_landlord THEN
    UPDATE public."MaintenanceRequestStatusHistory"
    SET changed_by_user_id = NULL, changed_by_role = NULL
    WHERE maintenance_request_id = p_request_id
      AND id > v_last_history;
  END IF;
END;
$function$;

-- ── Materiality (plan §5.2, decision #5) ───────────────────────────

CREATE OR REPLACE FUNCTION private.v2_is_material(
  p_new_landlord_cents bigint,
  p_last_approved_cents bigint,
  p_category_changed boolean
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_last bigint := COALESCE(p_last_approved_cents, 0);
  v_increase bigint := COALESCE(p_new_landlord_cents, 0) - COALESCE(p_last_approved_cents, 0);
  v_min bigint := private.v2_setting_bigint('maintenance_reapproval_min_cents', 10000);
  v_pct bigint := private.v2_setting_bigint('maintenance_reapproval_pct_bps', 1000);
BEGIN
  IF COALESCE(p_category_changed, false) THEN
    RETURN true;
  END IF;
  -- "more than max(min, pct of last)": above both bounds. Exact integer test
  -- for the percentage: increase / last > pct / 10000.
  RETURN v_increase > v_min AND v_increase * 10000 > v_last * v_pct;
END;
$function$;

-- ── Arithmetic for reads ───────────────────────────────────────────

-- round(num / den) half away from zero; NULL when den = 0 or an input is NULL.
CREATE OR REPLACE FUNCTION private.v2_round_div(p_num bigint, p_den bigint)
RETURNS bigint
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $function$
DECLARE
  v_num bigint := p_num;
  v_den bigint := p_den;
  v_q bigint;
BEGIN
  IF v_num IS NULL OR v_den IS NULL OR v_den = 0 THEN
    RETURN NULL;
  END IF;
  IF v_den < 0 THEN
    v_num := -v_num;
    v_den := -v_den;
  END IF;
  v_q := (2 * abs(v_num) + v_den) / (2 * v_den);
  RETURN CASE WHEN v_num < 0 THEN -v_q ELSE v_q END;
END;
$function$;

-- ── Parties ────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.v2_staff_user(p_staff_id bigint)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT ur.user_id FROM public.user_roles AS ur
  WHERE ur.staff_id = p_staff_id AND ur.role = 'maintenance'::public.app_role
  ORDER BY (ur.account_status = 'approved') DESC
  LIMIT 1
$function$;

CREATE OR REPLACE FUNCTION private.v2_landlord_user(p_landlord_id bigint)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT ur.user_id FROM public.user_roles AS ur
  WHERE ur.landlord_id = p_landlord_id AND ur.role = 'landlord'::public.app_role
  ORDER BY (ur.account_status = 'approved') DESC
  LIMIT 1
$function$;

CREATE OR REPLACE FUNCTION private.v2_request_landlord(p_request_id bigint)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT property.landlord_id
  FROM public."MaintenanceRequests" AS request
  LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
  JOIN public."Properties" AS property ON property.id = COALESCE(request.property_id, unit.property_id)
  WHERE request.id = p_request_id
$function$;

-- A Staff row with an approved maintenance login (a worker who can answer).
CREATE OR REPLACE FUNCTION private.v2_is_bookable_worker(p_staff_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.user_roles AS ur
    WHERE ur.staff_id = p_staff_id
      AND ur.role = 'maintenance'::public.app_role
      AND ur.account_status = 'approved'
  )
$function$;

-- A message in a user's private office thread, linked to the request.
CREATE OR REPLACE FUNCTION private.v2_post_office(
  p_thread_user uuid,
  p_body text,
  p_request_id bigint
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF p_thread_user IS NULL THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'That person has no login to message');
  END IF;
  INSERT INTO public."OfficeMessages" (thread_user_id, author_user_id, author_role, body, maintenance_request_id)
  VALUES (p_thread_user, auth.uid(), private.current_role(), left(p_body, 5000), p_request_id);
END;
$function$;

-- ── Offers ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.v2_offer_event(
  p_offer_id bigint,
  p_kind text,
  p_amount bigint,
  p_reason text,
  p_actor_role text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  INSERT INTO public."MaintenanceOfferEvents" (offer_id, seq, kind, actor_role, actor_user_id, worker_amount_cents, reason)
  SELECT p_offer_id,
         COALESCE(max(event.seq), 0) + 1,
         p_kind,
         COALESCE(p_actor_role, CASE private.current_role()
           WHEN 'admin'::public.app_role THEN 'admin'
           WHEN 'maintenance'::public.app_role THEN 'maintenance'
           ELSE 'system'
         END),
         auth.uid(),
         p_amount,
         p_reason
  FROM public."MaintenanceOfferEvents" AS event
  WHERE event.offer_id = p_offer_id;
END;
$function$;

-- Close the live offers of a request (open / countered / info_requested, and
-- accepted ones too when asked). p_status: 'superseded' or 'withdrawn'.
CREATE OR REPLACE FUNCTION private.v2_close_offers(
  p_request_id bigint,
  p_status text,
  p_include_accepted boolean
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_offer record;
  v_count integer := 0;
BEGIN
  FOR v_offer IN
    SELECT offer.id
    FROM public."MaintenanceJobOffers" AS offer
    WHERE offer.request_id = p_request_id
      AND (
        offer.status IN ('open', 'countered', 'info_requested')
        OR (p_include_accepted AND offer.status = 'accepted')
      )
    ORDER BY offer.id
    FOR UPDATE
  LOOP
    UPDATE public."MaintenanceJobOffers" SET status = p_status WHERE id = v_offer.id;
    IF p_status = 'withdrawn' THEN
      PERFORM private.v2_offer_event(v_offer.id, 'withdraw', NULL, NULL);
    END IF;
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$function$;

-- Close the open landlord approvals of a request. The emergency ratification
-- is kept unless p_include_emergency.
CREATE OR REPLACE FUNCTION private.v2_close_approvals(
  p_request_id bigint,
  p_status text,
  p_include_emergency boolean
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_count integer;
BEGIN
  UPDATE public."LandlordApprovals"
  SET status = p_status
  WHERE request_id = p_request_id
    AND (
      status IN ('not_requested', 'pending', 'info_requested', 'reconsideration_requested')
      OR (p_include_emergency AND status = 'emergency_pending_ratification')
    );
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

-- ── Versions ───────────────────────────────────────────────────────

-- The lines of a version, in the p_lines shape create_price_version takes.
CREATE OR REPLACE FUNCTION private.v2_version_lines(p_version_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT COALESCE(
    jsonb_agg(
      jsonb_strip_nulls(jsonb_build_object(
        'kind', line.kind,
        'description', line.description,
        'amount_cents', line.amount_cents,
        'markup_applies', line.markup_applies
      ))
      ORDER BY line.line_no
    ),
    '[]'::jsonb
  )
  FROM public."MaintenancePriceLines" AS line
  WHERE line.version_id = p_version_id
$function$;

-- Lines with the worker's comp (labor + trip) set to p_comp: trip lines are
-- kept while they fit, every labor line is replaced by one labor line with
-- the rest; other lines are unchanged.
CREATE OR REPLACE FUNCTION private.v2_rescale_comp(p_lines jsonb, p_comp bigint)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $function$
DECLARE
  v_trip bigint;
  v_labor_desc text;
  v_labor_applies jsonb;
  v_others jsonb;
BEGIN
  SELECT COALESCE(sum((line ->> 'amount_cents')::bigint), 0)
  INTO v_trip
  FROM jsonb_array_elements(p_lines) AS line
  WHERE line ->> 'kind' = 'trip';

  SELECT line ->> 'description', line -> 'markup_applies'
  INTO v_labor_desc, v_labor_applies
  FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS l(line, ord)
  WHERE line ->> 'kind' = 'labor'
  ORDER BY ord
  LIMIT 1;

  SELECT COALESCE(jsonb_agg(line ORDER BY ord), '[]'::jsonb)
  INTO v_others
  FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS l(line, ord)
  WHERE line ->> 'kind' NOT IN ('labor', 'trip')
     OR (line ->> 'kind' = 'trip' AND v_trip <= p_comp);

  IF v_trip > p_comp THEN
    v_trip := 0;
  END IF;

  RETURN jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
    'kind', 'labor',
    'description', COALESCE(v_labor_desc, 'Labor'),
    'amount_cents', p_comp - v_trip,
    'markup_applies', v_labor_applies
  ))) || v_others;
END;
$function$;

-- Supersede the draft / proposed versions of a request (the "one open
-- version" slot), so a new one can be written.
CREATE OR REPLACE FUNCTION private.v2_close_open_versions(p_request_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  UPDATE public."MaintenancePriceVersions"
  SET status = 'superseded'
  WHERE request_id = p_request_id
    AND status IN ('draft', 'proposed');
END;
$function$;

-- Write a new proposed version (after closing the open one) and point the
-- workflow's current version at it. Markup: a percentage (source 'override'),
-- a flat amount ('custom_flat'), or, when both are NULL, the resolved rule.
CREATE OR REPLACE FUNCTION private.v2_new_version(
  p_request_id bigint,
  p_kind text,
  p_lines jsonb,
  p_markup_bps integer,
  p_markup_flat_cents bigint,
  p_override_cents bigint,
  p_note text,
  p_supersedes_id bigint,
  p_scope_worker text,
  p_scope_landlord text,
  p_key uuid,
  p_markup_source text DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_rule record;
  v_bps integer := p_markup_bps;
  v_source text;
  v_id bigint;
BEGIN
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
    PERFORM private.v2_bad_input('p_lines', 'Price lines must be a list');
  END IF;
  IF p_markup_bps IS NOT NULL AND p_markup_flat_cents IS NOT NULL THEN
    PERFORM private.v2_bad_input('p_markup_bps', 'Give a markup percentage or a flat markup, not both');
  END IF;

  SELECT * INTO v_rule FROM private.resolve_markup_rule(p_request_id);
  IF p_markup_flat_cents IS NOT NULL THEN
    v_source := 'custom_flat';
  ELSIF p_markup_bps IS NOT NULL THEN
    -- Re-using an earlier version's percentage keeps its source (rule:<id>,
    -- system_default); a percentage the admin typed is an 'override'.
    v_source := CASE
      WHEN p_markup_source ~ '^rule:[0-9]+$' OR p_markup_source = 'system_default' THEN p_markup_source
      ELSE 'override'
    END;
  ELSE
    v_bps := v_rule.markup_bps;
    v_source := v_rule.markup_source;
  END IF;

  -- Validate first, so a bad price is a field error and not a rolled-back write.
  BEGIN
    PERFORM private.compute_maintenance_price(
      p_lines, v_bps, p_markup_flat_cents, p_override_cents, v_rule.band_min_bps, v_rule.band_max_bps
    );
  EXCEPTION WHEN invalid_parameter_value THEN
    PERFORM private.v2_bad_input('p_lines', SQLERRM);
  END;

  PERFORM private.v2_close_open_versions(p_request_id);

  v_id := private.create_price_version(
    p_request_id, p_kind, 'proposed', p_lines, v_bps, p_markup_flat_cents, p_override_cents, v_source,
    CASE WHEN p_override_cents IS NOT NULL THEN p_note END,
    p_supersedes_id, p_scope_worker, p_scope_landlord, p_key,
    v_rule.band_min_bps, v_rule.band_max_bps
  );

  UPDATE public."MaintenanceRequestWorkflow"
  SET current_price_version_id = v_id
  WHERE request_id = p_request_id;

  RETURN v_id;
END;
$function$;

-- The approved version, when the pointer names one that is still approved.
CREATE OR REPLACE FUNCTION private.v2_approved_version(p_request_id bigint)
RETURNS public."MaintenancePriceVersions"
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT version.*
  FROM public."MaintenanceRequestWorkflow" AS workflow
  JOIN public."MaintenancePriceVersions" AS version
    ON version.id = workflow.approved_price_version_id AND version.status = 'approved'
  WHERE workflow.request_id = p_request_id
$function$;

-- The price the job runs on: the approved version, else the emergency one.
CREATE OR REPLACE FUNCTION private.v2_baseline_version(p_request_id bigint)
RETURNS public."MaintenancePriceVersions"
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT version.*
  FROM public."MaintenanceRequestWorkflow" AS workflow
  JOIN public."MaintenancePriceVersions" AS version
    ON version.id = COALESCE(
      (SELECT approved.id FROM public."MaintenancePriceVersions" AS approved
        WHERE approved.id = workflow.approved_price_version_id AND approved.status = 'approved'),
      workflow.emergency_version_id
    )
  WHERE workflow.request_id = p_request_id
$function$;

-- Approve a proposed version: the previously approved one is superseded, and
-- both workflow pointers name the new one.
CREATE OR REPLACE FUNCTION private.v2_approve_version(p_request_id bigint, p_version_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  UPDATE public."MaintenancePriceVersions"
  SET status = 'superseded'
  WHERE request_id = p_request_id AND status = 'approved' AND id <> p_version_id;

  UPDATE public."MaintenancePriceVersions"
  SET status = 'approved', approved_at = now()
  WHERE id = p_version_id AND request_id = p_request_id AND status = 'proposed';
  IF NOT FOUND THEN
    PERFORM private.v2_fail('SUPERSEDED', 'This price has been replaced');
  END IF;

  UPDATE public."MaintenanceRequestWorkflow"
  SET approved_price_version_id = p_version_id,
      current_price_version_id = p_version_id
  WHERE request_id = p_request_id;
END;
$function$;

-- Approval kind for display (contract §2): from the version it approves.
CREATE OR REPLACE FUNCTION private.v2_approval_kind(p_approval_id bigint)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN version.kind = 'emergency'
      OR approval.status IN ('emergency_pending_ratification', 'ratified', 'disputed') THEN 'emergency_ratification'
    WHEN version.kind IN ('change_order', 'final') THEN 'change_order'
    ELSE 'initial'
  END
  FROM public."LandlordApprovals" AS approval
  JOIN public."MaintenancePriceVersions" AS version ON version.id = approval.price_version_id
  WHERE approval.id = p_approval_id
$function$;

-- The landlord price approved before this approval was asked for (re-approvals).
CREATE OR REPLACE FUNCTION private.v2_previous_approved_cents(p_approval_id bigint)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT earlier.landlord_price_cents
  FROM public."LandlordApprovals" AS approval
  JOIN public."LandlordApprovals" AS earlier
    ON earlier.request_id = approval.request_id
   AND earlier.id < approval.id
   AND earlier.status IN ('approved', 'ratified')
  WHERE approval.id = p_approval_id
  ORDER BY earlier.id DESC
  LIMIT 1
$function$;

-- Ask the owning landlord to approve a version (sequential: after the worker
-- accepted, or a material change). Any other open approval is superseded; an
-- emergency ratification still pending blocks a new approval.
CREATE OR REPLACE FUNCTION private.v2_request_approval(p_request_id bigint, p_version_id bigint, p_key uuid)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_version public."MaintenancePriceVersions";
  v_landlord bigint;
  v_priority text;
  v_id bigint;
BEGIN
  IF EXISTS (
    SELECT 1 FROM public."LandlordApprovals"
    WHERE request_id = p_request_id AND status = 'emergency_pending_ratification'
  ) THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'The owner must first ratify the emergency work');
  END IF;

  SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = p_version_id;
  v_landlord := COALESCE(private.v2_request_landlord(p_request_id), v_version.landlord_id_snapshot);
  IF v_landlord IS NULL THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This property has no owner to approve the price');
  END IF;
  SELECT priority INTO v_priority FROM public."MaintenanceRequests" WHERE id = p_request_id;

  PERFORM private.v2_close_approvals(p_request_id, 'superseded', false);

  INSERT INTO public."LandlordApprovals" (
    request_id, price_version_id, landlord_id, landlord_price_cents, scope_text, status,
    requested_at, expires_at, idempotency_key, created_by
  ) VALUES (
    p_request_id, p_version_id, v_landlord, v_version.landlord_price_cents, v_version.scope_text_landlord, 'pending',
    now(), now() + private.v2_ttl('approval', v_priority), p_key, auth.uid()
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

-- ── Who acts next (contract §1) ────────────────────────────────────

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
      ELSIF v_offer.id IS NULL OR v_offer.status IN ('withdrawn', 'expired', 'superseded') THEN
        v_actor := 'admin'; v_action := 'price_and_offer';
      ELSIF v_offer.status = 'open' THEN
        v_actor := 'worker'; v_action := 'respond_offer';
      ELSIF v_offer.status IN ('countered', 'declined', 'info_requested') THEN
        v_actor := 'admin'; v_action := 'review_worker_response';
      ELSE
        SELECT * INTO v_approval FROM public."LandlordApprovals"
        WHERE request_id = p_request_id AND price_version_id = v_offer.price_version_id
        ORDER BY id DESC LIMIT 1;
        IF v_approval.status = 'pending' THEN
          v_actor := 'landlord'; v_action := 'approve_price';
        ELSIF v_approval.status IN ('rejected', 'info_requested', 'reconsideration_requested', 'expired') THEN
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
        SELECT * INTO v_approval FROM public."LandlordApprovals"
        WHERE request_id = p_request_id AND status <> 'emergency_pending_ratification'
        ORDER BY id DESC LIMIT 1;
        IF v_approval.status = 'pending' THEN
          v_actor := 'landlord'; v_action := 'approve_price';
        ELSIF EXISTS (
          SELECT 1 FROM public."MaintenanceChangeOrders"
          WHERE request_id = p_request_id AND status = 'proposed'
        ) THEN
          v_actor := 'admin'; v_action := 'review_change_order';
        ELSIF v_approval.status IN ('rejected', 'info_requested', 'reconsideration_requested', 'expired')
          AND EXISTS (
            SELECT 1 FROM public."MaintenanceChangeOrders"
            WHERE request_id = p_request_id AND resulting_price_version_id = v_approval.price_version_id
          )
        THEN
          v_actor := 'admin'; v_action := 'review_landlord_response';
        ELSE
          v_actor := 'admin'; v_action := 'resolve_hold';
        END IF;
      ELSE
        v_actor := 'admin'; v_action := 'resolve_hold';
        v_actor2 := 'worker'; v_action2 := 'resume_work';
      END IF;
    WHEN 'work_completed' THEN
      IF EXISTS (
        SELECT 1 FROM public."LandlordApprovals"
        WHERE request_id = p_request_id AND status = 'pending'
      ) THEN
        v_actor := 'landlord'; v_action := 'approve_price';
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

-- ── Lock down ──────────────────────────────────────────────────────

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'private.v2_fail(text, text)',
    'private.v2_bad_input(text, text)',
    'private.v2_has_money_text(text)',
    'private.v2_setting_bigint(text, bigint)',
    'private.v2_ttl(text, text)',
    'private.v2_viewer_role()',
    'private.v2_require_role(text[])',
    'private.v2_begin(bigint, integer, text, uuid, jsonb)',
    'private.v2_finish(bigint, integer, text, uuid, jsonb, jsonb, jsonb)',
    'private.v2_set_stage(bigint, text, text, jsonb)',
    'private.v2_is_material(bigint, bigint, boolean)',
    'private.v2_round_div(bigint, bigint)',
    'private.v2_staff_user(bigint)',
    'private.v2_landlord_user(bigint)',
    'private.v2_request_landlord(bigint)',
    'private.v2_is_bookable_worker(bigint)',
    'private.v2_post_office(uuid, text, bigint)',
    'private.v2_offer_event(bigint, text, bigint, text, text)',
    'private.v2_close_offers(bigint, text, boolean)',
    'private.v2_close_approvals(bigint, text, boolean)',
    'private.v2_version_lines(bigint)',
    'private.v2_rescale_comp(jsonb, bigint)',
    'private.v2_close_open_versions(bigint)',
    'private.v2_new_version(bigint, text, jsonb, integer, bigint, bigint, text, bigint, text, text, uuid, text)',
    'private.v2_approved_version(bigint)',
    'private.v2_baseline_version(bigint)',
    'private.v2_approve_version(bigint, bigint)',
    'private.v2_approval_kind(bigint)',
    'private.v2_previous_approved_cents(bigint)',
    'private.v2_request_approval(bigint, bigint, uuid)',
    'private.v2_next_action(bigint, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public, anon, authenticated', f);
  END LOOP;
END;
$$;

COMMENT ON FUNCTION private.v2_begin(bigint, integer, text, uuid, jsonb) IS
  'W2: start of every v2 mutation: switch (FEATURE_OFF), row lock, idempotency lookup (returns the stored envelope on a replay; 22023 on a reused key), NOT_V2, version check (SUPERSEDED). Ensures the workflow row exists.';
COMMENT ON FUNCTION private.v2_finish(bigint, integer, text, uuid, jsonb, jsonb, jsonb) IS
  'W2: end of every v2 mutation: bumps row_version if untouched, writes one MaintenanceWorkflowEvents row, stores and returns the envelope {request_id, row_version, work_stage, result}.';
COMMENT ON FUNCTION private.v2_set_stage(bigint, text, text, jsonb) IS
  'W2: sets work_stage and status together (plan §3 rule 10) plus the given columns, writes the history row itself when status does not change, and records a landlord''s step without their id or role.';
COMMENT ON FUNCTION private.v2_next_action(bigint, text) IS
  'W2: {my_action, waiting_on} for a viewer role (contract §1). Tenants wait on office/worker only, workers on office only; nobody but the admin waits on the landlord.';
COMMENT ON FUNCTION private.v2_is_material(bigint, bigint, boolean) IS
  'W2: plan §5.2 material change: landlord price up by more than max(maintenance_reapproval_min_cents, maintenance_reapproval_pct_bps of the last approved), or the category changed.';
