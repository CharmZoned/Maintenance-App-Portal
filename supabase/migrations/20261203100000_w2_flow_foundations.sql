-- Wave 2 / slice 2.0 (docs/plans/maintenance-workflow-v2-wave2-plan.md §4 2.0;
-- docs/plans/maintenance-workflow-v2-rpc-contract.md §0 and Amendment 1):
-- foundations every v2 workflow RPC builds on. No public RPC is added here.
--
-- 1. Settings. maintenance_workflow_v2_actions_enabled (Amendment 1 item 3: the
--    switch that gates every v2 mutation, separate from the one that starts new
--    requests on v2) and the contract §0.3 defaults. Inserted only if missing.
--
-- 2. Per-flow rules for v2 writes to MaintenanceRequests.
--    W1 let any lg.mr_flow 'v2_*' value through the v2 lock, and a non-admin
--    caller then fell into the legacy checks (which refuse most v2 moves). Now
--    every v2 write is checked against one rule per flow,
--    private.mr_v2_flow_rule(flow):
--      roles    who may run it (admin / maintenance / landlord / tenant /
--               service = no signed-in user, i.e. the service role or SQL editor)
--      columns  the only columns it may change (status always may, and must
--               equal legacy_status_for_stage(work_stage): W1's validate trigger)
--      moves    {from_stage: [to_stage, ...]}; 'v1' is the from-key for adoption
--    plus who-may-act scoping (assigned technician, owning landlord, reporting
--    tenant) and server-set timestamps (started_at, closed_at, admin_closed_*,
--    cancelled_at). An unknown 'v2_*' flow is refused. 'v2_ops' is the repair
--    flow: service callers only, any column, any stage; CHECKs and the approval
--    backstop still apply. The check runs inside protect_maintenance_request()
--    for every caller, admins and the service role included, and returns before
--    the legacy non-admin checks: a v2 write is either a valid flow or refused.
--    Refusals: 42501 HINT V2_WORKFLOW (role, scope, column), P0001 HINT
--    INVALID_TRANSITION (stage move), P0001 HINT NOT_V2 (a v2 flow on a v1 row).
--
-- 3. keep_visit_window(): a v2 flow may set or clear the arrival window
--    (scheduling, reassign, reopen, adoption); the flow rules above decide who.
--
-- 4. Offer preview (plan §8.1, contract §2): private.has_open_offer_to_me(id).
--    A technician holding an open (or countered / info-requested, unexpired)
--    offer, or an accepted offer awaiting landlord approval, may read the
--    request row and its photos. Comments, status history, visits and tenant
--    records stay closed to them (those policies read
--    can_select_maintenance_request, which this does not change). The address
--    comes from list_my_offers / get_request_workflow (slice 2.1), not from the
--    Units / Properties tables.
--
-- 5. Private helpers for the RPCs (not callable by API roles):
--      mr_v2_begin(...)        switch, caller, row lock, idempotency replay,
--                              visibility, NOT_V2, row_version, sets lg.mr_flow
--      mr_v2_finish(...)       envelope + idem_store, clears the flow settings
--      mr_v2_event(...)        one MaintenanceWorkflowEvents row
--      mr_v2_history_note(...) a same-status history row with a system note
--      mr_v2_assert_money_free(text)  refuses text with an amount in it
--      mr_v2_actor_role(), mr_v2_setting_bigint(key, default)

-- ── 1. Settings ────────────────────────────────────────────────────

INSERT INTO public."Settings" (key, value) VALUES
  ('maintenance_workflow_v2_actions_enabled', 'false'),
  ('maintenance_offer_ttl_hours', '24'),
  ('maintenance_offer_ttl_hours_urgent', '4'),
  ('maintenance_approval_ttl_hours', '48'),
  ('maintenance_approval_ttl_hours_urgent', '4'),
  ('maintenance_reapproval_min_cents', '10000'),
  ('maintenance_reapproval_pct_bps', '1000'),
  ('maintenance_emergency_cap_cents', '50000'),
  ('maintenance_emergency_window_hours', '72')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION private.maintenance_workflow_v2_actions_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT COALESCE((
    SELECT lower(trim(setting.value)) = 'true'
    FROM public."Settings" AS setting
    WHERE setting.key = 'maintenance_workflow_v2_actions_enabled'
  ), false)
$function$;

COMMENT ON FUNCTION private.maintenance_workflow_v2_actions_enabled() IS
  'Server switch Settings.maintenance_workflow_v2_actions_enabled (missing or anything but ''true'' = off). Gates every v2 workflow mutation (contract Amendment 1 item 3).';

REVOKE ALL ON FUNCTION private.maintenance_workflow_v2_actions_enabled() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.maintenance_workflow_v2_actions_enabled() TO service_role;

CREATE OR REPLACE FUNCTION private.mr_v2_setting_bigint(p_key text, p_default bigint)
RETURNS bigint
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_raw text;
BEGIN
  SELECT trim(setting.value) INTO v_raw
  FROM public."Settings" AS setting
  WHERE setting.key = p_key;
  IF v_raw IS NULL OR v_raw !~ '^[0-9]{1,15}$' THEN
    RETURN p_default;
  END IF;
  RETURN v_raw::bigint;
END;
$function$;

COMMENT ON FUNCTION private.mr_v2_setting_bigint(text, bigint) IS
  'A whole-number workflow setting from Settings, or p_default when it is missing or not a plain non-negative integer.';

REVOKE ALL ON FUNCTION private.mr_v2_setting_bigint(text, bigint) FROM public, anon, authenticated;

-- ── Caller ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.mr_v2_actor_role()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN auth.uid() IS NULL THEN
      CASE WHEN COALESCE(auth.role(), '') IN ('anon', 'authenticated') THEN NULL ELSE 'service' END
    ELSE (SELECT private.current_role())::text
  END
$function$;

COMMENT ON FUNCTION private.mr_v2_actor_role() IS
  'Role of the caller for v2 workflow rules: the approved app role (admin / maintenance / landlord / tenant), ''service'' when no user is signed in and the JWT role is neither anon nor authenticated (service role, SQL editor, migrations), else NULL.';

REVOKE ALL ON FUNCTION private.mr_v2_actor_role() FROM public, anon, authenticated;

-- ── 4. Offer preview ───────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.has_open_offer_to_me(p_request_id bigint)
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
       WHERE offer.request_id = p_request_id
         AND offer.staff_id = (SELECT private.current_staff_id())
         AND request.workflow_version = 2
         AND (
           (
             offer.status IN ('open', 'countered', 'info_requested')
             AND (offer.expires_at IS NULL OR offer.expires_at > now())
           )
           OR (offer.status = 'accepted' AND request.work_stage = 'reviewing')
         )
     )
$function$;

COMMENT ON FUNCTION private.has_open_offer_to_me(bigint) IS
  'True when the calling approved technician holds a live offer on this v2 request: open / countered / info_requested and not expired, or accepted while the request still waits for landlord approval (reviewing). Gives a limited preview: the request row and its photos only.';

REVOKE ALL ON FUNCTION private.has_open_offer_to_me(bigint) FROM public, anon;
GRANT EXECUTE ON FUNCTION private.has_open_offer_to_me(bigint) TO authenticated, service_role;

DROP POLICY IF EXISTS maintenance_requests_select ON public."MaintenanceRequests";
CREATE POLICY maintenance_requests_select ON public."MaintenanceRequests"
  FOR SELECT TO authenticated
  USING (
    ((SELECT private.current_role()) = 'admin'::public.app_role)
    OR (submitted_by_tenant_id = (SELECT private.current_tenant_id()))
    OR (
      submitted_by_landlord_id IS NOT NULL
      AND unit_id = (SELECT private.current_tenant_unit_id())
    )
    OR (assigned_staff_id = (SELECT private.current_staff_id()))
    OR (SELECT private.landlord_owns_request_location("MaintenanceRequests".unit_id, "MaintenanceRequests".property_id))
    OR (
      status = 'Open'
      AND offered_at IS NOT NULL
      AND assigned_staff_id IS NULL
      AND (SELECT private.job_available_to_me("MaintenanceRequests".id))
    )
    -- W2: limited preview for the technician holding a live v2 offer.
    OR (
      workflow_version = 2
      AND assigned_staff_id IS NULL
      AND (SELECT private.has_open_offer_to_me("MaintenanceRequests".id))
    )
  );

DROP POLICY IF EXISTS maintenance_photos_select ON public."MaintenanceRequestPhotos";
CREATE POLICY maintenance_photos_select ON public."MaintenanceRequestPhotos"
  FOR SELECT TO authenticated
  USING (
    (SELECT private.can_select_maintenance_request("MaintenanceRequestPhotos".maintenance_request_id))
    OR (SELECT private.job_available_to_me("MaintenanceRequestPhotos".maintenance_request_id))
    OR (SELECT private.has_open_offer_to_me("MaintenanceRequestPhotos".maintenance_request_id))
  );

DROP POLICY IF EXISTS maintenance_photos_storage_select ON storage.objects;
CREATE POLICY maintenance_photos_storage_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'maintenance-photos'
    AND (
      (SELECT private.can_select_maintenance_request(NULLIF(split_part(objects.name, '/', 1), '')::bigint))
      OR (SELECT private.job_available_to_me(NULLIF(split_part(objects.name, '/', 1), '')::bigint))
      OR (SELECT private.has_open_offer_to_me(NULLIF(split_part(objects.name, '/', 1), '')::bigint))
    )
  );

-- ── 2. Per-flow rules ──────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.mr_v2_flow_rule(p_flow text)
RETURNS jsonb
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO ''
AS $function$
  SELECT (CASE p_flow
    WHEN 'v2_triage' THEN '{
      "roles": ["admin"],
      "columns": ["work_stage", "priority", "category"],
      "moves": {"submitted": ["reviewing"], "reviewing": ["reviewing"]}}'
    WHEN 'v2_info' THEN '{
      "roles": ["admin", "maintenance", "landlord", "tenant"],
      "columns": ["work_stage"],
      "moves": {"submitted": ["reviewing"], "reviewing": ["reviewing"]}}'
    WHEN 'v2_offer' THEN '{
      "roles": ["admin", "maintenance"],
      "columns": ["work_stage"],
      "moves": {"submitted": ["reviewing"], "reviewing": ["reviewing"]}}'
    WHEN 'v2_authorize' THEN '{
      "roles": ["admin", "landlord"],
      "columns": ["work_stage", "assigned_staff_id"],
      "moves": {"reviewing": ["authorized"]}}'
    WHEN 'v2_emergency' THEN '{
      "roles": ["admin"],
      "columns": ["work_stage", "assigned_staff_id"],
      "moves": {"submitted": ["authorized"], "reviewing": ["authorized"], "authorized": ["authorized"]}}'
    WHEN 'v2_schedule' THEN '{
      "roles": ["admin"],
      "columns": ["work_stage", "scheduled_for", "scheduled_end_at", "hold_kind", "hold_reason", "next_follow_up_date"],
      "moves": {"authorized": ["scheduled"], "scheduled": ["scheduled"], "on_hold": ["scheduled"]}}'
    WHEN 'v2_start' THEN '{
      "roles": ["admin", "maintenance"],
      "columns": ["work_stage", "started_at"],
      "moves": {"scheduled": ["in_progress"]}}'
    WHEN 'v2_hold' THEN '{
      "roles": ["admin", "maintenance"],
      "columns": ["work_stage", "hold_kind", "hold_reason", "next_follow_up_date"],
      "moves": {"scheduled": ["on_hold"], "in_progress": ["on_hold"], "on_hold": ["on_hold"]}}'
    WHEN 'v2_resume' THEN '{
      "roles": ["admin", "maintenance", "landlord"],
      "columns": ["work_stage", "hold_kind", "hold_reason", "next_follow_up_date", "started_at"],
      "moves": {"on_hold": ["in_progress", "scheduled"]}}'
    WHEN 'v2_change_order' THEN '{
      "roles": ["admin", "maintenance"],
      "columns": ["work_stage", "hold_kind", "hold_reason", "next_follow_up_date"],
      "moves": {"in_progress": ["on_hold", "in_progress"], "on_hold": ["on_hold"]}}'
    WHEN 'v2_complete' THEN '{
      "roles": ["maintenance"],
      "columns": ["work_stage", "closed_at", "resolution_notes"],
      "moves": {"in_progress": ["work_completed"]}}'
    WHEN 'v2_close' THEN '{
      "roles": ["admin"],
      "columns": ["work_stage", "admin_closed_at", "admin_closed_by"],
      "moves": {"work_completed": ["closed"]}}'
    WHEN 'v2_reopen' THEN '{
      "roles": ["admin", "tenant"],
      "columns": ["work_stage", "closed_at", "admin_closed_at", "admin_closed_by", "scheduled_for", "scheduled_end_at"],
      "moves": {"work_completed": ["authorized", "scheduled"], "closed": ["authorized", "scheduled"]}}'
    WHEN 'v2_reassign' THEN '{
      "roles": ["admin"],
      "columns": ["work_stage", "assigned_staff_id", "scheduled_for", "scheduled_end_at", "hold_kind", "hold_reason", "next_follow_up_date"],
      "moves": {"authorized": ["reviewing"], "scheduled": ["reviewing"], "in_progress": ["reviewing"], "on_hold": ["reviewing"]}}'
    WHEN 'v2_cancel' THEN '{
      "roles": ["admin", "tenant"],
      "columns": ["work_stage", "cancel_code", "cancelled_at", "closed_at", "resolution_notes", "hold_kind", "hold_reason", "next_follow_up_date"],
      "moves": {"submitted": ["cancelled"], "reviewing": ["cancelled"], "authorized": ["cancelled"],
                "scheduled": ["cancelled"], "in_progress": ["cancelled"], "on_hold": ["cancelled"]}}'
    WHEN 'v2_adopt' THEN '{
      "roles": ["admin", "service"],
      "columns": ["workflow_version", "work_stage", "hold_kind", "offered_at", "offered_by_user_id"],
      "moves": {"v1": ["submitted", "authorized", "scheduled", "in_progress", "on_hold"]}}'
    WHEN 'v2_ops' THEN '{"roles": ["service"], "columns": "*", "moves": "*"}'
  END)::jsonb
$function$;

COMMENT ON FUNCTION private.mr_v2_flow_rule(text) IS
  'The rule for one v2 workflow flow (lg.mr_flow): roles that may run it, the MaintenanceRequests columns it may change (status always may), and its legal stage moves ({from: [to]}, from-key ''v1'' for adoption). NULL for an unknown flow. v2_ops (service only) is the repair flow: any column, any move.';

REVOKE ALL ON FUNCTION private.mr_v2_flow_rule(text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.mr_v2_flow_rule(text) TO service_role;

CREATE OR REPLACE FUNCTION private.mr_v2_apply_flow(
  p_old public."MaintenanceRequests",
  p_new public."MaintenanceRequests",
  p_flow text
)
RETURNS public."MaintenanceRequests"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_rule jsonb := private.mr_v2_flow_rule(p_flow);
  v_role text := private.mr_v2_actor_role();
  v_new public."MaintenanceRequests" := p_new;
  v_from text;
  v_bad text;
BEGIN
  IF v_rule IS NULL THEN
    RAISE EXCEPTION 'Unknown workflow action'
      USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
  END IF;

  IF v_role IS NULL OR NOT (v_rule -> 'roles') ? v_role THEN
    RAISE EXCEPTION 'This account cannot take this workflow action'
      USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
  END IF;

  IF p_flow = 'v2_ops' THEN
    RETURN v_new;
  END IF;

  -- Adoption is the only flow that runs on a v1 row; every other flow needs v2.
  IF p_flow = 'v2_adopt' THEN
    IF p_old.workflow_version <> 1 OR p_new.workflow_version <> 2 THEN
      RAISE EXCEPTION 'Only a request on the old workflow can be moved onto the new one'
        USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
    END IF;
    IF p_new.status IS DISTINCT FROM p_old.status THEN
      RAISE EXCEPTION 'Moving a request onto the new workflow keeps its status'
        USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
    END IF;
    IF p_new.offered_at IS NOT NULL OR p_new.offered_by_user_id IS NOT NULL THEN
      RAISE EXCEPTION 'Moving a request onto the new workflow withdraws any open job offer'
        USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
    END IF;
    v_from := 'v1';
  ELSE
    IF p_old.workflow_version <> 2 THEN
      RAISE EXCEPTION 'This request is on the old workflow'
        USING ERRCODE = 'P0001', HINT = 'NOT_V2';
    END IF;
    v_from := p_old.work_stage;
  END IF;

  -- Who may act on this request, by role (defence in depth: the RPCs check too).
  IF v_role = 'maintenance' THEN
    IF p_flow IN ('v2_offer', 'v2_info') THEN
      IF NOT (
        p_old.assigned_staff_id IS NOT DISTINCT FROM private.current_staff_id()
        OR private.has_open_offer_to_me(p_old.id)
      ) THEN
        RAISE EXCEPTION 'This job is not offered or assigned to you'
          USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
      END IF;
    ELSIF p_old.assigned_staff_id IS DISTINCT FROM private.current_staff_id() THEN
      RAISE EXCEPTION 'This job is not assigned to you'
        USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
    END IF;
  ELSIF v_role = 'landlord' THEN
    IF NOT private.landlord_owns_request_location(p_old.unit_id, p_old.property_id) THEN
      RAISE EXCEPTION 'This request is not on your property'
        USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
    END IF;
  ELSIF v_role = 'tenant' THEN
    IF p_old.submitted_by_tenant_id IS DISTINCT FROM private.current_tenant_id() THEN
      RAISE EXCEPTION 'Only the tenant who reported this request can do this'
        USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
    END IF;
    IF p_flow = 'v2_cancel' AND (
      v_from NOT IN ('submitted', 'reviewing')
      OR p_new.cancel_code IS DISTINCT FROM 'tenant_withdrew'
    ) THEN
      RAISE EXCEPTION 'A tenant can withdraw a request only before it is approved'
        USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
    END IF;
  END IF;

  -- Columns: only the flow's own (and status, which W1 keeps equal to the stage).
  SELECT string_agg(n.key, ', ' ORDER BY n.key)
  INTO v_bad
  FROM jsonb_each(to_jsonb(p_new)) AS n
  WHERE n.value IS DISTINCT FROM (to_jsonb(p_old) -> n.key)
    AND n.key <> 'status'
    AND NOT (v_rule -> 'columns') ? n.key;
  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION 'This workflow action cannot change: %', v_bad
      USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
  END IF;

  -- Stage move.
  IF v_from IS NULL
    OR p_new.work_stage IS NULL
    OR NOT COALESCE((v_rule -> 'moves' -> v_from) ? p_new.work_stage, false)
  THEN
    RAISE EXCEPTION 'This request cannot move from % to % this way', COALESCE(v_from, 'none'), COALESCE(p_new.work_stage, 'none')
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  -- Shape checks the columns alone do not express.
  IF p_flow IN ('v2_authorize', 'v2_emergency') AND p_new.assigned_staff_id IS NULL THEN
    RAISE EXCEPTION 'An approved job needs an assignee'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;
  IF p_flow = 'v2_reassign' AND p_new.assigned_staff_id IS NOT NULL THEN
    RAISE EXCEPTION 'Reassigning a job clears its assignee until the new offer is approved'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;
  IF p_flow = 'v2_hold' AND p_new.hold_kind = 'change_order' THEN
    RAISE EXCEPTION 'A change-order hold is set only by the change-order actions'
      USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
  END IF;

  -- Server-set times: whatever the writer sent is replaced.
  IF p_flow IN ('v2_start', 'v2_resume') THEN
    v_new.started_at := CASE
      WHEN p_new.work_stage = 'in_progress' THEN COALESCE(p_old.started_at, now())
      ELSE p_old.started_at
    END;
  END IF;
  IF p_flow = 'v2_complete' THEN
    v_new.closed_at := GREATEST(now(), COALESCE(p_old.started_at, p_old.created_at));
  END IF;
  IF p_flow = 'v2_close' THEN
    v_new.admin_closed_at := now();
    v_new.admin_closed_by := auth.uid();
  END IF;
  IF p_flow = 'v2_cancel' THEN
    v_new.cancelled_at := now();
    v_new.closed_at := GREATEST(now(), COALESCE(p_old.started_at, p_old.created_at));
  END IF;
  IF p_flow = 'v2_reopen' THEN
    v_new.closed_at := NULL;
    v_new.admin_closed_at := NULL;
    v_new.admin_closed_by := NULL;
  END IF;

  RETURN v_new;
END;
$function$;

COMMENT ON FUNCTION private.mr_v2_apply_flow(public."MaintenanceRequests", public."MaintenanceRequests", text) IS
  'Checks one v2 write against private.mr_v2_flow_rule(flow): role, who-may-act scope, changed columns, stage move and shape; then sets the server-owned times. Called by protect_maintenance_request() for every lg.mr_flow ''v2_*'' write.';

REVOKE ALL ON FUNCTION private.mr_v2_apply_flow(public."MaintenanceRequests", public."MaintenanceRequests", text)
  FROM public, anon, authenticated;

-- ── 2b. protect_maintenance_request ────────────────────────────────
-- Re-created from its latest definition (20261202140600_w1_reconcile_staging_123_protect)
-- with one addition: the W2 branch below, placed after the workflow_version
-- check and before W1's v2 lock. Nothing else changes (a line diff against the
-- 20261202140600 body shows only the added block and the COMMENT).
CREATE OR REPLACE FUNCTION private.protect_maintenance_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_role public.app_role;
  v_flow text;
  v_photo_since timestamptz;
BEGIN
  v_flow := current_setting('lg.mr_flow', true);

  -- W1 review (minor 1): workflow_version never changes after insert, for any
  -- caller under any flow, except a v1 request being adopted onto v2 by the
  -- one adoption flow (plan §10 mr_v2_adopt). A v2 request is never demoted.
  IF NEW.workflow_version IS DISTINCT FROM OLD.workflow_version
    AND NOT (OLD.workflow_version = 1 AND NEW.workflow_version = 2 AND v_flow = 'v2_adopt')
  THEN
    RAISE EXCEPTION 'The workflow version of a request cannot change'
      USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
  END IF;

  -- W2 (slice 2.0): a v2 workflow write is checked against its flow's rule
  -- (private.mr_v2_flow_rule: role, scope, columns, stage move, server-set
  -- times) and then accepted; the legacy checks below never see it. An unknown
  -- 'v2_*' flow is refused there.
  IF COALESCE(v_flow, '') LIKE 'v2\_%' THEN
    RETURN private.mr_v2_apply_flow(OLD, NEW, v_flow);
  END IF;

  -- W1 (plan §3 rule 8): v2 workflow columns, and the operational columns of a
  -- v2 request, change only inside a v2 workflow RPC (lg.mr_flow 'v2_*').
  -- Checked before every early return, so it binds admins, the service role
  -- and the SQL editor too. Legacy (v1) rows only lose direct writes to the
  -- new columns, which no legacy path ever makes.
  IF COALESCE(v_flow, '') NOT LIKE 'v2\_%' THEN
    IF NEW.workflow_version IS DISTINCT FROM OLD.workflow_version
      OR NEW.work_stage IS DISTINCT FROM OLD.work_stage
      OR NEW.hold_kind IS DISTINCT FROM OLD.hold_kind
      OR NEW.cancel_code IS DISTINCT FROM OLD.cancel_code
      OR NEW.admin_closed_at IS DISTINCT FROM OLD.admin_closed_at
      OR NEW.admin_closed_by IS DISTINCT FROM OLD.admin_closed_by
      OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
      OR NEW.row_version IS DISTINCT FROM OLD.row_version
    THEN
      RAISE EXCEPTION 'Workflow fields change only through the workflow actions'
        USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
    END IF;

    IF OLD.workflow_version = 2 AND (
      NEW.status IS DISTINCT FROM OLD.status
      -- W1 review M2: trade, place and tenant decide who approves and pays.
      OR NEW.category IS DISTINCT FROM OLD.category
      OR NEW.unit_id IS DISTINCT FROM OLD.unit_id
      OR NEW.property_id IS DISTINCT FROM OLD.property_id
      OR NEW.submitted_by_tenant_id IS DISTINCT FROM OLD.submitted_by_tenant_id
      OR NEW.submitted_by_landlord_id IS DISTINCT FROM OLD.submitted_by_landlord_id
      OR NEW.assigned_staff_id IS DISTINCT FROM OLD.assigned_staff_id
      OR NEW.scheduled_for IS DISTINCT FROM OLD.scheduled_for
      OR NEW.scheduled_end_at IS DISTINCT FROM OLD.scheduled_end_at
      OR NEW.started_at IS DISTINCT FROM OLD.started_at
      OR NEW.closed_at IS DISTINCT FROM OLD.closed_at
      OR NEW.hold_reason IS DISTINCT FROM OLD.hold_reason
      OR NEW.next_follow_up_date IS DISTINCT FROM OLD.next_follow_up_date
      OR NEW.resolution_notes IS DISTINCT FROM OLD.resolution_notes
      OR NEW.offered_at IS DISTINCT FROM OLD.offered_at
      OR NEW.offered_by_user_id IS DISTINCT FROM OLD.offered_by_user_id
      OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
      OR NEW.released_at IS DISTINCT FROM OLD.released_at
      OR NEW.released_by_staff_id IS DISTINCT FROM OLD.released_by_staff_id
    ) THEN
      RAISE EXCEPTION 'This request is on the new workflow; change its status, trade, place, tenant, assignment and schedule through the workflow actions'
        USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
    END IF;
  END IF;

  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  v_role := private.current_role();

  IF v_role = 'admin'::public.app_role THEN
    RETURN NEW;
  END IF;

  -- accept_maintenance_request(): claim a pooled job for the calling worker.
  IF v_flow = 'accept'
    AND v_role = 'maintenance'::public.app_role
    AND OLD.status = 'Open'
    AND OLD.offered_at IS NOT NULL
    AND OLD.assigned_staff_id IS NULL
    AND NEW.assigned_staff_id = private.current_staff_id()
    AND NEW.status = 'Scheduled'
    AND NEW.scheduled_for IS NOT DISTINCT FROM OLD.scheduled_for
    AND NEW.property_id IS NOT DISTINCT FROM OLD.property_id
  THEN
    RETURN NEW;
  END IF;

  -- release_maintenance_request(): the assigned worker hands the job back.
  IF v_flow = 'release'
    AND v_role = 'maintenance'::public.app_role
    AND OLD.assigned_staff_id = private.current_staff_id()
    AND OLD.status <> 'Closed'
    AND NEW.assigned_staff_id IS NULL
    AND NEW.status = 'Open'
    AND NEW.offered_at IS NULL
    AND NEW.scheduled_for IS NOT DISTINCT FROM OLD.scheduled_for
    AND NEW.property_id IS NOT DISTINCT FROM OLD.property_id
  THEN
    RETURN NEW;
  END IF;

  -- confirm_maintenance_request_fixed(): the reporting tenant answers.
  IF v_flow = 'tenant_fix'
    AND v_role = 'tenant'::public.app_role
    AND OLD.submitted_by_tenant_id = private.current_tenant_id()
    AND OLD.status = 'Closed'
    AND NEW.status = 'Closed'
    AND NEW.assigned_staff_id IS NOT DISTINCT FROM OLD.assigned_staff_id
    AND NEW.scheduled_for IS NOT DISTINCT FROM OLD.scheduled_for
    AND NEW.offered_at IS NOT DISTINCT FROM OLD.offered_at
    AND NEW.property_id IS NOT DISTINCT FROM OLD.property_id
  THEN
    RETURN NEW;
  END IF;

  -- reopen_maintenance_request_not_fixed(): the reporting tenant reopens a
  -- completed request. Only the status (and closed_at) moves; it goes back to
  -- the same worker and date, or to New when nobody is assigned.
  IF v_flow = 'tenant_reopen'
    AND v_role = 'tenant'::public.app_role
    AND OLD.submitted_by_tenant_id = private.current_tenant_id()
    AND OLD.status = 'Closed'
    -- (Parenthesised: an IF condition otherwise ends at the CASE's THEN.)
    AND NEW.status = (CASE
      WHEN OLD.assigned_staff_id IS NOT NULL AND OLD.scheduled_for IS NOT NULL THEN 'Scheduled'
      ELSE 'Open'
    END)
    AND NEW.closed_at IS NULL
    AND NEW.assigned_staff_id IS NOT DISTINCT FROM OLD.assigned_staff_id
    AND NEW.scheduled_for IS NOT DISTINCT FROM OLD.scheduled_for
    AND NEW.offered_at IS NOT DISTINCT FROM OLD.offered_at
    AND NEW.accepted_at IS NOT DISTINCT FROM OLD.accepted_at
    AND NEW.released_at IS NOT DISTINCT FROM OLD.released_at
    AND NEW.title IS NOT DISTINCT FROM OLD.title
    AND NEW.description IS NOT DISTINCT FROM OLD.description
    AND NEW.resolution_notes IS NOT DISTINCT FROM OLD.resolution_notes
    AND NEW.property_id IS NOT DISTINCT FROM OLD.property_id
  THEN
    RETURN NEW;
  END IF;

  -- W0 (D3b): a completed request is frozen for everyone but admins and the
  -- tenant flows above. Compared as jsonb so every column counts, including
  -- ones added later.
  IF OLD.status = 'Closed' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'This request is completed. Only the office can reopen or change it'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.request_number IS DISTINCT FROM OLD.request_number
    OR NEW.unit_id IS DISTINCT FROM OLD.unit_id
    OR NEW.property_id IS DISTINCT FROM OLD.property_id
    OR NEW.submitted_by_tenant_id IS DISTINCT FROM OLD.submitted_by_tenant_id
    OR NEW.submitted_by_landlord_id IS DISTINCT FROM OLD.submitted_by_landlord_id
    OR NEW.title IS DISTINCT FROM OLD.title
    OR NEW.description IS DISTINCT FROM OLD.description
    OR NEW.category IS DISTINCT FROM OLD.category
    OR NEW.priority IS DISTINCT FROM OLD.priority
    OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.is_test_data IS DISTINCT FROM OLD.is_test_data
    OR NEW.location IS DISTINCT FROM OLD.location
    OR NEW.permission_to_enter IS DISTINCT FROM OLD.permission_to_enter
    OR NEW.client_submission_id IS DISTINCT FROM OLD.client_submission_id
  THEN
    RAISE EXCEPTION 'These request fields cannot be changed from this account';
  END IF;

  IF v_role = 'maintenance'::public.app_role
    AND NEW.assigned_staff_id IS DISTINCT FROM OLD.assigned_staff_id
  THEN
    RAISE EXCEPTION 'Assigned staff cannot be changed from this account';
  END IF;

  IF NEW.offered_at IS DISTINCT FROM OLD.offered_at
    OR NEW.offered_by_user_id IS DISTINCT FROM OLD.offered_by_user_id
    OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
    OR NEW.released_at IS DISTINCT FROM OLD.released_at
    OR NEW.released_by_staff_id IS DISTINCT FROM OLD.released_by_staff_id
  THEN
    RAISE EXCEPTION 'Jobs are offered, accepted and released through the job actions, not by editing the request';
  END IF;

  IF NEW.tenant_fix_response IS DISTINCT FROM OLD.tenant_fix_response
    OR NEW.tenant_fix_responded_at IS DISTINCT FROM OLD.tenant_fix_responded_at
    OR NEW.tenant_fix_note IS DISTINCT FROM OLD.tenant_fix_note
  THEN
    RAISE EXCEPTION 'Only the tenant who reported the request can confirm the fix';
  END IF;

  -- W0 review: a worker cannot move a job back to New (Open) by editing it,
  -- which would leave it assigned but looking unassigned. Handing a job back
  -- goes through release_maintenance_request() (the 'release' flow above).
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status = 'Open' THEN
    RAISE EXCEPTION 'To hand a job back, release it; only the office can move a request to New'
      USING ERRCODE = '42501';
  END IF;

  -- Date and time are admin-only; workers get a schedule by accepting a pooled job.
  IF NEW.scheduled_for IS DISTINCT FROM OLD.scheduled_for
    OR (
      NEW.status IS DISTINCT FROM OLD.status
      AND NEW.status = 'Scheduled'
    )
  THEN
    RAISE EXCEPTION 'Only admins can Accept & schedule maintenance requests';
  END IF;

  -- W0 (D3c): server-set work timestamps. Whatever the client sent is ignored.
  IF NEW.status = 'In Progress' AND OLD.status IS DISTINCT FROM 'In Progress' THEN
    NEW.started_at := COALESCE(OLD.started_at, now());
  ELSE
    NEW.started_at := OLD.started_at;
  END IF;

  IF NEW.status = 'Closed' AND OLD.status IS DISTINCT FROM 'Closed' THEN
    NEW.closed_at := GREATEST(now(), COALESCE(NEW.started_at, NEW.created_at));
  ELSE
    NEW.closed_at := OLD.closed_at;
  END IF;

  -- A worker proves the fix with a photo before completing: their own photo,
  -- uploaded since they took the job and since it was last reopened, whose
  -- file actually reached storage. A previous worker's photo, one from before
  -- a reopen, or a row whose upload failed does not count.
  IF v_role = 'maintenance'::public.app_role
    AND NEW.status = 'Closed'
    AND OLD.status IS DISTINCT FROM 'Closed'
  THEN
    SELECT GREATEST(
      COALESCE(OLD.accepted_at, '-infinity'::timestamptz),
      COALESCE(OLD.released_at, '-infinity'::timestamptz),
      COALESCE(
        (
          SELECT max(history.created_at)
          FROM public."MaintenanceRequestStatusHistory" AS history
          WHERE history.maintenance_request_id = NEW.id
            AND history.from_status = 'Closed'
            AND history.to_status <> 'Closed'
        ),
        '-infinity'::timestamptz
      )
    ) INTO v_photo_since;

    IF NOT EXISTS (
      SELECT 1
      FROM public."MaintenanceRequestPhotos" AS photo
      WHERE photo.maintenance_request_id = NEW.id
        AND photo.uploaded_by_role = 'maintenance'::public.app_role
        AND photo.uploaded_by_user_id = auth.uid()
        AND photo.created_at > v_photo_since
        AND private.maintenance_photo_stored(photo.storage_path)
    ) THEN
      RAISE EXCEPTION 'Add at least one photo of the finished work before completing this job';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION private.protect_maintenance_request() IS
  'W2: every lg.mr_flow ''v2_*'' write is checked by private.mr_v2_apply_flow (per-flow role, scope, columns, stage move, server-set times) for every caller, then accepted without the legacy checks. W1: for every caller (admins, service role and SQL editor included), workflow_version never changes (except v1 to v2 under lg.mr_flow v2_adopt); v2 workflow columns, and the status / category / unit / property / tenant or landlord reporter / assignment / schedule / pool / free-text columns of a v2 request, change only under lg.mr_flow v2_*. Then, for non-admins: cannot rewrite submission fields (incl. priority, vendor, property, either reporter), schedule, pool or tenant-confirmation fields, nor touch a Closed request or move it to Open; started_at/closed_at are server-set; maintenance cannot reassign and needs a stored work photo to complete. accept/release/tenant_fix/tenant_reopen RPCs pass through shape-checked, and none of them may change property_id (staging #123).';

-- ── 3. keep_visit_window ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.keep_visit_window()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  -- Only admins (or the database itself) set the window. A v2 workflow flow has
  -- already been checked by protect_maintenance_request() (W2), which decides
  -- who may schedule, reassign, reopen or adopt.
  IF auth.uid() IS NOT NULL
    AND NOT private.is_admin()
    AND COALESCE(current_setting('lg.mr_flow', true), '') NOT LIKE 'v2\_%'
  THEN
    IF TG_OP = 'INSERT' AND NEW.scheduled_end_at IS NOT NULL THEN
      RAISE EXCEPTION 'Only admins can Accept & schedule maintenance requests';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.scheduled_end_at IS DISTINCT FROM OLD.scheduled_end_at THEN
      RAISE EXCEPTION 'Only admins can Accept & schedule maintenance requests';
    END IF;
  END IF;

  IF NEW.scheduled_for IS NULL THEN
    NEW.scheduled_end_at := NULL;
  ELSIF TG_OP = 'UPDATE'
    AND NEW.scheduled_for IS DISTINCT FROM OLD.scheduled_for
    AND NEW.scheduled_end_at IS NOT DISTINCT FROM OLD.scheduled_end_at
  THEN
    NEW.scheduled_end_at := NULL;
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION private.keep_visit_window() IS
  'Visit window: admin-only outside a v2 workflow flow (W2: v2 flows are checked by protect_maintenance_request); cleared when scheduled_for is cleared or moved without a new end.';

-- ── 5. RPC helpers ─────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.mr_v2_assert_money_free(p_text text)
RETURNS void
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $function$
BEGIN
  IF p_text ~* '\$\s*[0-9]|[0-9]\s*\$|[0-9][0-9,.]*\s*(usd|dollars?|bucks)\M' THEN
    RAISE EXCEPTION 'This text is shown to everyone on the request, so it cannot contain an amount'
      USING ERRCODE = '22023', HINT = 'MONEY_IN_TEXT';
  END IF;
END;
$function$;

COMMENT ON FUNCTION private.mr_v2_assert_money_free(text) IS
  'Refuses (22023, HINT MONEY_IN_TEXT) text that names an amount: a $ next to a digit, or a number followed by USD / dollar(s) / bucks. Used for anything v2 writes where tenants, landlords or other technicians can read it (contract §0, §5).';

REVOKE ALL ON FUNCTION private.mr_v2_assert_money_free(text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.mr_v2_begin(
  p_request_id bigint,
  p_rpc_name text,
  p_flow text,
  p_args jsonb,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_role text := private.mr_v2_actor_role();
  v_request public."MaintenanceRequests";
  v_stored jsonb;
BEGIN
  IF p_flow IS NULL OR private.mr_v2_flow_rule(p_flow) IS NULL OR p_flow = 'v2_ops' THEN
    RAISE EXCEPTION 'Unknown workflow action' USING ERRCODE = '22023';
  END IF;

  IF NOT private.maintenance_workflow_v2_actions_enabled() THEN
    RAISE EXCEPTION 'Workflow actions are turned off'
      USING ERRCODE = 'P0001', HINT = 'FEATURE_OFF';
  END IF;

  IF v_role IS NULL THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;

  IF p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'An idempotency key is required' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_request
  FROM public."MaintenanceRequests" AS request
  WHERE request.id = p_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
  END IF;

  -- A retry of a call that already succeeded gets its original answer, even if
  -- the caller can no longer see the request or the version has moved on.
  v_stored := private.idem_lookup(
    p_rpc_name,
    p_idempotency_key,
    private.idem_request_hash(jsonb_build_object('request_id', p_request_id, 'args', COALESCE(p_args, '{}'::jsonb)))
  );
  IF v_stored IS NOT NULL THEN
    RETURN v_stored;
  END IF;

  IF v_role NOT IN ('admin', 'service')
    AND NOT private.can_select_maintenance_request(p_request_id)
    AND NOT private.has_open_offer_to_me(p_request_id)
  THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
  END IF;

  IF p_flow = 'v2_adopt' THEN
    IF v_request.workflow_version <> 1 THEN
      RAISE EXCEPTION 'This request is already on the new workflow'
        USING ERRCODE = 'P0001', HINT = 'INVALID_TRANSITION';
    END IF;
  ELSIF v_request.workflow_version <> 2 THEN
    RAISE EXCEPTION 'This request is on the old workflow'
      USING ERRCODE = 'P0001', HINT = 'NOT_V2';
  END IF;

  IF p_expected_version IS DISTINCT FROM v_request.row_version THEN
    RAISE EXCEPTION 'This request changed since you opened it'
      USING ERRCODE = 'P0001', HINT = 'SUPERSEDED';
  END IF;

  PERFORM set_config('lg.mr_flow', p_flow, true);
  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION private.mr_v2_begin(bigint, text, text, jsonb, integer, uuid) IS
  'Opens a v2 workflow mutation (contract §0): actions switch (FEATURE_OFF), caller (42501), key required (22023), FOR UPDATE lock (P0002), idempotency replay (returns the stored response; the caller returns it at once), visibility (P0002), NOT_V2 (or not-v1 for adoption), row_version (SUPERSEDED); then sets lg.mr_flow for this transaction. Returns NULL when the RPC should proceed.';

REVOKE ALL ON FUNCTION private.mr_v2_begin(bigint, text, text, jsonb, integer, uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.mr_v2_finish(
  p_request_id bigint,
  p_rpc_name text,
  p_args jsonb,
  p_idempotency_key uuid,
  p_result jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_envelope jsonb;
BEGIN
  SELECT jsonb_build_object(
    'request_id', request.id,
    'row_version', request.row_version,
    'work_stage', request.work_stage,
    'result', COALESCE(p_result, '{}'::jsonb)
  )
  INTO v_envelope
  FROM public."MaintenanceRequests" AS request
  WHERE request.id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
  END IF;

  PERFORM private.idem_store(
    p_rpc_name,
    p_idempotency_key,
    private.idem_request_hash(jsonb_build_object('request_id', p_request_id, 'args', COALESCE(p_args, '{}'::jsonb))),
    v_envelope
  );

  -- Nothing later in this transaction runs as a workflow action by accident.
  PERFORM set_config('lg.mr_flow', '', true);
  PERFORM set_config('lg.mr_history_note', '', true);
  RETURN v_envelope;
END;
$function$;

COMMENT ON FUNCTION private.mr_v2_finish(bigint, text, jsonb, uuid, jsonb) IS
  'Closes a v2 workflow mutation: builds the envelope {request_id, row_version, work_stage, result} (contract §0.1), stores it for idempotent replay, and clears lg.mr_flow / lg.mr_history_note.';

REVOKE ALL ON FUNCTION private.mr_v2_finish(bigint, text, jsonb, uuid, jsonb) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.mr_v2_event(
  p_request_id bigint,
  p_event_type text,
  p_axis text DEFAULT 'operational',
  p_from_state text DEFAULT NULL,
  p_to_state text DEFAULT NULL,
  p_entity text DEFAULT NULL,
  p_entity_id bigint DEFAULT NULL,
  p_payload jsonb DEFAULT '{}'::jsonb,
  p_reason text DEFAULT NULL
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_id bigint;
BEGIN
  INSERT INTO public."MaintenanceWorkflowEvents" (
    request_id, event_type, axis, from_state, to_state, entity, entity_id,
    actor_user_id, actor_role, payload, reason
  ) VALUES (
    p_request_id, p_event_type, p_axis, p_from_state, p_to_state, p_entity, p_entity_id,
    auth.uid(), COALESCE(private.mr_v2_actor_role(), 'system'), COALESCE(p_payload, '{}'::jsonb), p_reason
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

COMMENT ON FUNCTION private.mr_v2_event(bigint, text, text, text, text, text, bigint, jsonb, text) IS
  'Writes one MaintenanceWorkflowEvents row (admin-only audit and notification source) with the caller as actor. payload and reason may hold full admin detail.';

REVOKE ALL ON FUNCTION private.mr_v2_event(bigint, text, text, text, text, text, bigint, jsonb, text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.mr_v2_history_note(p_request_id bigint, p_note text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_status text;
BEGIN
  IF p_note IS NULL OR length(trim(p_note)) = 0 THEN
    RAISE EXCEPTION 'A history note is required' USING ERRCODE = '22023';
  END IF;
  PERFORM private.mr_v2_assert_money_free(p_note);

  SELECT request.status INTO v_status
  FROM public."MaintenanceRequests" AS request
  WHERE request.id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
  END IF;

  INSERT INTO public."MaintenanceRequestStatusHistory" (
    maintenance_request_id, from_status, to_status, changed_by_user_id, changed_by_role, note
  ) VALUES (
    p_request_id, v_status, v_status, auth.uid(), private.current_role(), p_note
  );
END;
$function$;

COMMENT ON FUNCTION private.mr_v2_history_note(bigint, text) IS
  'Records a v2 step that does not change status (e.g. work_completed → closed) as a status-history row from = to = current status, with a money-free, role-neutral system note (contract §0 "Same stage, new step").';

REVOKE ALL ON FUNCTION private.mr_v2_history_note(bigint, text) FROM public, anon, authenticated;

NOTIFY pgrst, 'reload schema';
