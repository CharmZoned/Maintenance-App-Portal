-- Wave 2 review round 3 fixes (PR #122):
--   1. has_open_offer_to_me: require unexpired open offers (expires_at IS NULL OR expires_at > now()).
--   2. mr_decide_change_order: require worker acceptance via an open offer whenever worker_comp_cents
--      changes from the approved version, regardless of whether admin or worker proposed the change order.
--   3. Track landlord_approved_version_id on MaintenanceRequestWorkflow (moved only by v2_apply_approval,
--      mr_ratify_emergency, and v2_do_reopen) and pass it into v2_is_material so chained in-band changes
--      cannot walk past the landlord-approved threshold.
--   4. v2_is_material: treat crossing maintenance_emergency_cap_cents ($500 default) or changing an
--      emergency baseline as material.
--   5. mr_verify_and_close: block with NEEDS_APPROVAL while any emergency_pending_ratification exists,
--      and approve a proposed final only when its latest approval is approved/ratified or there is no
--      approval and v2_is_material is false.
--   6. v2_do_reopen: withdraw open emergency ratifications, clear emergency workflow fields, and approve
--      the $0 warranty version cleanly before returning to authorized.
--   7. can_link_office_message: require a live unexpired worker offer or active assignment.
--   8. mr_provide_info: refresh expires_at TTL when restoring an offer to open or approval to pending
--      (and allow expires_at updates in job_offers_guard_update).
--   9. mr_landlord_decide / mr_ratify_emergency / mr_record_verbal_approval / list_my_pending_approvals:
--      enforce current property ownership (SUPERSEDED on stale pre-transfer approvals).
--  11. admin_workflow_queue: denormalize admin_my_action / admin_waiting_on / admin_action_expires_at on
--      MaintenanceRequestWorkflow with indexes, live expiry fallback, pagination (p_limit / p_offset),
--      and workflow.updated_at instead of scanning MaintenanceWorkflowEvents per row.
--  12. v2_has_money_text: also match dollar/dollars, usd, and amounts next to cent/cents.

-- ── 1. Workflow columns, backfill, indexes, and offer expires_at guard ────────

ALTER TABLE public."MaintenanceRequestWorkflow"
  ADD COLUMN IF NOT EXISTS landlord_approved_version_id bigint,
  ADD COLUMN IF NOT EXISTS admin_my_action text,
  ADD COLUMN IF NOT EXISTS admin_waiting_on text,
  ADD COLUMN IF NOT EXISTS admin_action_expires_at timestamptz;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'workflow_landlord_approved_fk'
      AND conrelid = 'public."MaintenanceRequestWorkflow"'::regclass
  ) THEN
    ALTER TABLE public."MaintenanceRequestWorkflow"
      ADD CONSTRAINT workflow_landlord_approved_fk
      FOREIGN KEY (landlord_approved_version_id, request_id)
      REFERENCES public."MaintenancePriceVersions"(id, request_id)
      ON DELETE CASCADE;
  END IF;
END
$$;

UPDATE public."MaintenanceRequestWorkflow" AS workflow
SET landlord_approved_version_id = COALESCE(
  (
    SELECT approval.price_version_id
    FROM public."LandlordApprovals" AS approval
    WHERE approval.request_id = workflow.request_id
      AND approval.status IN ('approved', 'ratified', 'auto_approved_nte', 'grandfathered')
    ORDER BY approval.id DESC
    LIMIT 1
  ),
  workflow.approved_price_version_id
)
WHERE workflow.landlord_approved_version_id IS NULL
  AND (
    workflow.approved_price_version_id IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM public."LandlordApprovals" AS approval
      WHERE approval.request_id = workflow.request_id
        AND approval.status IN ('approved', 'ratified', 'auto_approved_nte', 'grandfathered')
    )
  );

CREATE INDEX IF NOT EXISTS workflow_admin_my_action_idx
  ON public."MaintenanceRequestWorkflow" (admin_my_action, updated_at DESC)
  WHERE admin_my_action IS NOT NULL;

CREATE INDEX IF NOT EXISTS workflow_admin_waiting_on_idx
  ON public."MaintenanceRequestWorkflow" (admin_waiting_on, updated_at DESC)
  WHERE admin_waiting_on IS NOT NULL;

CREATE INDEX IF NOT EXISTS workflow_admin_action_expires_idx
  ON public."MaintenanceRequestWorkflow" (admin_action_expires_at)
  WHERE admin_action_expires_at IS NOT NULL;

CREATE INDEX IF NOT EXISTS mr_v2_open_queue_idx
  ON public."MaintenanceRequests" (id)
  WHERE workflow_version = 2 AND work_stage NOT IN ('closed', 'cancelled');

DROP TRIGGER IF EXISTS job_offers_guard_update ON public."MaintenanceJobOffers";
CREATE TRIGGER job_offers_guard_update
  BEFORE UPDATE ON public."MaintenanceJobOffers"
  FOR EACH ROW EXECUTE FUNCTION private.w1_guard_update(
    '["status", "responded_at", "response_reason", "expires_at", "updated_at"]',
    '{"open": ["accepted", "countered", "declined", "info_requested", "withdrawn", "expired", "superseded"],
      "info_requested": ["open", "accepted", "countered", "declined", "withdrawn", "expired", "superseded"],
      "countered": ["accepted", "declined", "info_requested", "withdrawn", "expired", "superseded"],
      "accepted": ["withdrawn", "superseded"]}',
    'Job offer'
  );

-- ── 2. RLS / access helpers: expire open offers cleanly ───────────────────────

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
         AND (
           offer.status IN ('countered', 'info_requested', 'accepted')
           OR (offer.status = 'open' AND (offer.expires_at IS NULL OR offer.expires_at > now()))
         )
         AND request.workflow_version = 2
         AND request.work_stage IN ('submitted', 'reviewing')
         AND request.assigned_staff_id IS NULL
     )
$function$;

REVOKE ALL ON FUNCTION private.has_open_offer_to_me(bigint) FROM public, anon;
GRANT EXECUTE ON FUNCTION private.has_open_offer_to_me(bigint) TO authenticated, service_role;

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
                AND (
                  offer.status IN ('countered', 'info_requested', 'accepted')
                  OR (offer.status = 'open' AND (offer.expires_at IS NULL OR offer.expires_at > now()))
                )
            )
          )
      )
    )
    OR (
      (SELECT private.current_role()) = 'landlord'::public.app_role
      AND (SELECT private.landlord_owns_request(target_request))
    )
$function$;

REVOKE ALL ON FUNCTION private.can_link_office_message(bigint) FROM public, anon;
GRANT EXECUTE ON FUNCTION private.can_link_office_message(bigint) TO authenticated, service_role;

-- ── 3. Money text check & materiality helpers ─────────────────────────────────

CREATE OR REPLACE FUNCTION private.v2_has_money_text(p_text text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT COALESCE(
    p_text ~* '(\$\s?[0-9]|[0-9]\s?\$|\mdollars?\M|\musd\M|[0-9]\s*cents?\M|\mcents?\M\s*[0-9])',
    false
  )
$function$;

REVOKE ALL ON FUNCTION private.v2_has_money_text(text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.v2_materiality_baseline(p_request_id bigint)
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
      workflow.landlord_approved_version_id,
      (
        SELECT approved.id
        FROM public."MaintenancePriceVersions" AS approved
        WHERE approved.id = workflow.approved_price_version_id
          AND approved.status = 'approved'
      ),
      workflow.emergency_version_id
    )
  WHERE workflow.request_id = p_request_id
$function$;

REVOKE ALL ON FUNCTION private.v2_materiality_baseline(bigint) FROM public, anon, authenticated;

DROP FUNCTION IF EXISTS private.v2_is_material(bigint, bigint, boolean);

CREATE OR REPLACE FUNCTION private.v2_is_material(
  p_new_landlord_cents bigint,
  p_last_approved_cents bigint,
  p_category_changed boolean,
  p_baseline_is_emergency boolean DEFAULT false
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_new bigint := COALESCE(p_new_landlord_cents, 0);
  v_last bigint := COALESCE(p_last_approved_cents, 0);
  v_increase bigint := v_new - v_last;
  v_min bigint := private.v2_setting_bigint('maintenance_reapproval_min_cents', 10000);
  v_pct bigint := private.v2_setting_bigint('maintenance_reapproval_pct_bps', 1000);
  v_cap bigint := private.v2_setting_bigint('maintenance_emergency_cap_cents', 50000);
BEGIN
  IF COALESCE(p_category_changed, false) THEN
    RETURN true;
  END IF;
  IF COALESCE(p_baseline_is_emergency, false) THEN
    RETURN true;
  END IF;
  IF v_last <= v_cap AND v_new > v_cap THEN
    RETURN true;
  END IF;
  -- "more than max(min, pct of last)": above both bounds. Exact integer test
  -- for the percentage: increase / last > pct / 10000.
  RETURN v_increase > v_min AND v_increase * 10000 > v_last * v_pct;
END;
$function$;

REVOKE ALL ON FUNCTION private.v2_is_material(bigint, bigint, boolean, boolean) FROM public, anon, authenticated;

-- ── 4. v2_next_action, denormalized queue sync, and v2_finish ─────────────────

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
BEGIN
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF NOT FOUND OR r.workflow_version <> 2 THEN
    RETURN jsonb_build_object('my_action', NULL, 'waiting_on', NULL);
  END IF;
  SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = p_request_id;
  v_owner := private.v2_request_landlord(p_request_id);
  v_terminal := r.work_stage IN ('closed', 'cancelled');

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

REVOKE ALL ON FUNCTION private.v2_next_action(bigint, text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.v2_sync_workflow_action(p_request_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_act jsonb;
  v_my text;
  v_wait text;
  v_exp timestamptz;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."MaintenanceRequests"
    WHERE id = p_request_id AND workflow_version = 2
  ) THEN
    RETURN;
  END IF;

  INSERT INTO public."MaintenanceRequestWorkflow" (request_id)
  VALUES (p_request_id)
  ON CONFLICT (request_id) DO NOTHING;

  v_act := private.v2_next_action(p_request_id, 'admin');
  v_my := v_act ->> 'my_action';
  v_wait := v_act ->> 'waiting_on';

  IF v_my IS NULL AND v_wait = 'worker' THEN
    SELECT min(offer.expires_at) INTO v_exp
    FROM public."MaintenanceJobOffers" AS offer
    WHERE offer.request_id = p_request_id
      AND offer.status = 'open'
      AND offer.expires_at IS NOT NULL;
  ELSIF v_my IS NULL AND v_wait = 'landlord' THEN
    SELECT min(approval.expires_at) INTO v_exp
    FROM public."LandlordApprovals" AS approval
    WHERE approval.request_id = p_request_id
      AND approval.status = 'pending'
      AND approval.expires_at IS NOT NULL;
  ELSE
    v_exp := NULL;
  END IF;

  UPDATE public."MaintenanceRequestWorkflow"
  SET admin_my_action = v_my,
      admin_waiting_on = v_wait,
      admin_action_expires_at = v_exp
  WHERE request_id = p_request_id;
END;
$function$;

REVOKE ALL ON FUNCTION private.v2_sync_workflow_action(bigint) FROM public, anon, authenticated;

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

  PERFORM private.v2_sync_workflow_action(p_request_id);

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

REVOKE ALL ON FUNCTION private.v2_finish(bigint, integer, text, uuid, jsonb, jsonb, jsonb) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.v2_sync_workflow_on_expiry_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  PERFORM private.v2_sync_workflow_action(NEW.request_id);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.v2_sync_workflow_on_expiry_change() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS job_offers_sync_workflow_expiry ON public."MaintenanceJobOffers";
CREATE TRIGGER job_offers_sync_workflow_expiry
  AFTER UPDATE OF expires_at ON public."MaintenanceJobOffers"
  FOR EACH ROW
  WHEN (NEW.expires_at IS DISTINCT FROM OLD.expires_at)
  EXECUTE FUNCTION private.v2_sync_workflow_on_expiry_change();

DROP TRIGGER IF EXISTS landlord_approvals_sync_workflow_expiry ON public."LandlordApprovals";
CREATE TRIGGER landlord_approvals_sync_workflow_expiry
  AFTER UPDATE OF expires_at ON public."LandlordApprovals"
  FOR EACH ROW
  WHEN (NEW.expires_at IS DISTINCT FROM OLD.expires_at)
  EXECUTE FUNCTION private.v2_sync_workflow_on_expiry_change();

CREATE OR REPLACE FUNCTION private.v2_sync_workflow_on_property_owner_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_req_id bigint;
BEGIN
  FOR v_req_id IN
    SELECT request.id
    FROM public."MaintenanceRequests" AS request
    LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
    WHERE request.workflow_version = 2
      AND request.work_stage IN ('reviewing', 'on_hold', 'work_completed')
      AND COALESCE(request.property_id, unit.property_id) = NEW.id
  LOOP
    PERFORM private.v2_sync_workflow_action(v_req_id);
  END LOOP;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.v2_sync_workflow_on_property_owner_change() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS properties_sync_workflow_owner ON public."Properties";
CREATE TRIGGER properties_sync_workflow_owner
  AFTER UPDATE OF landlord_id ON public."Properties"
  FOR EACH ROW
  WHEN (NEW.landlord_id IS DISTINCT FROM OLD.landlord_id)
  EXECUTE FUNCTION private.v2_sync_workflow_on_property_owner_change();

-- ── 5. Read RPCs: pending approvals ownership & optimized admin_workflow_queue ─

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
      AND property.landlord_id = approval.landlord_id
      AND (
        approval.status = 'emergency_pending_ratification'
        OR (approval.status = 'pending' AND (approval.expires_at IS NULL OR approval.expires_at > now()))
      )
  ), ARRAY[]::jsonb[]);
END;
$function$;

REVOKE ALL ON FUNCTION public.list_my_pending_approvals() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.list_my_pending_approvals() TO authenticated, service_role;

DROP FUNCTION IF EXISTS public.admin_workflow_queue(text);

CREATE OR REPLACE FUNCTION public.admin_workflow_queue(
  p_filter text DEFAULT 'needs_office',
  p_limit integer DEFAULT 200,
  p_offset integer DEFAULT 0
)
RETURNS jsonb[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_filter text := COALESCE(p_filter, 'needs_office');
  v_limit integer := COALESCE(p_limit, 200);
  v_offset integer := COALESCE(p_offset, 0);
BEGIN
  IF private.v2_viewer_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'Only an office user can view the workflow queue' USING ERRCODE = '42501';
  END IF;
  IF v_filter NOT IN ('needs_office', 'waiting_worker', 'waiting_landlord', 'all_open') THEN
    PERFORM private.v2_bad_input('p_filter', 'Unknown queue filter');
  END IF;
  IF v_limit < 1 OR v_limit > 500 THEN
    PERFORM private.v2_bad_input('p_limit', 'p_limit must be between 1 and 500');
  END IF;
  IF v_offset < 0 THEN
    PERFORM private.v2_bad_input('p_offset', 'p_offset must be non-negative');
  END IF;

  RETURN COALESCE((
    SELECT array_agg(page.row_json ORDER BY page.sort_at DESC, page.request_id DESC)
    FROM (
      SELECT jsonb_build_object(
               'request_id', resolved.request_id,
               'request_number', resolved.request_number,
               'title', resolved.title,
               'work_stage', resolved.work_stage,
               'my_action', resolved.my_action,
               'waiting_on', resolved.waiting_on,
               'priority', resolved.priority,
               'is_emergency', resolved.is_emergency,
               'current_landlord_price_cents', resolved.current_landlord_price_cents,
               'markup_flag', resolved.markup_flag,
               'updated_at', resolved.sort_at
             ) AS row_json,
             resolved.request_id,
             resolved.sort_at
      FROM (
        SELECT request.id AS request_id,
               request.request_number,
               request.title,
               request.work_stage,
               request.priority,
               COALESCE(workflow.emergency_version_id IS NOT NULL AND workflow.emergency_until > now(), false) AS is_emergency,
               current_version.landlord_price_cents AS current_landlord_price_cents,
               current_version.markup_flag,
               GREATEST(request.created_at, COALESCE(workflow.updated_at, request.created_at)) AS sort_at,
               CASE
                 WHEN workflow.request_id IS NULL THEN
                   CASE WHEN request.work_stage = 'submitted' THEN 'triage'
                        ELSE (private.v2_next_action(request.id, 'admin') ->> 'my_action') END
                 WHEN workflow.admin_action_expires_at IS NOT NULL AND workflow.admin_action_expires_at <= now() THEN
                   live_action.action ->> 'my_action'
                 ELSE workflow.admin_my_action
               END AS my_action,
               CASE
                 WHEN workflow.request_id IS NULL THEN
                   CASE WHEN request.work_stage = 'submitted' THEN NULL
                        ELSE (private.v2_next_action(request.id, 'admin') ->> 'waiting_on') END
                 WHEN workflow.admin_action_expires_at IS NOT NULL AND workflow.admin_action_expires_at <= now() THEN
                   live_action.action ->> 'waiting_on'
                 ELSE workflow.admin_waiting_on
               END AS waiting_on
        FROM public."MaintenanceRequests" AS request
        LEFT JOIN public."MaintenanceRequestWorkflow" AS workflow ON workflow.request_id = request.id
        LEFT JOIN public."MaintenancePriceVersions" AS current_version
          ON current_version.id = workflow.current_price_version_id
        LEFT JOIN LATERAL (
          SELECT private.v2_next_action(request.id, 'admin') AS action
          WHERE workflow.request_id IS NOT NULL
            AND workflow.admin_action_expires_at IS NOT NULL
            AND workflow.admin_action_expires_at <= now()
        ) AS live_action ON true
        WHERE request.workflow_version = 2
          AND request.work_stage NOT IN ('closed', 'cancelled')
          AND CASE v_filter
            WHEN 'needs_office' THEN
              workflow.request_id IS NULL
              OR workflow.admin_my_action IS NOT NULL
              OR (workflow.admin_action_expires_at IS NOT NULL AND workflow.admin_action_expires_at <= now())
            WHEN 'waiting_worker' THEN
              workflow.admin_waiting_on = 'worker'
              AND (workflow.admin_action_expires_at IS NULL OR workflow.admin_action_expires_at > now())
            WHEN 'waiting_landlord' THEN
              workflow.admin_waiting_on = 'landlord'
              AND (workflow.admin_action_expires_at IS NULL OR workflow.admin_action_expires_at > now())
            ELSE true
          END
      ) AS resolved
      WHERE CASE v_filter
        WHEN 'needs_office' THEN resolved.my_action IS NOT NULL
        WHEN 'waiting_worker' THEN resolved.waiting_on = 'worker'
        WHEN 'waiting_landlord' THEN resolved.waiting_on = 'landlord'
        ELSE true
      END
      ORDER BY resolved.sort_at DESC, resolved.request_id DESC
      LIMIT v_limit OFFSET v_offset
    ) AS page
  ), ARRAY[]::jsonb[]);
END;
$function$;

COMMENT ON FUNCTION public.admin_workflow_queue(text, integer, integer) IS
  'W2 (contract §2): paginated admin queue backed by denormalized MaintenanceRequestWorkflow action columns with live expiry fallback; filters needs_office | waiting_worker | waiting_landlord | all_open (22023 otherwise).';

REVOKE ALL ON FUNCTION public.admin_workflow_queue(text, integer, integer) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.admin_workflow_queue(text, integer, integer) TO authenticated, service_role;

-- ── 6. Internal mutation helpers: landlord anchor & warranty reopen ───────────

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
  v_anchor public."MaintenancePriceVersions";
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
  v_anchor := private.v2_materiality_baseline(p_request_id);
  IF v_approved.id IS NOT NULL
    AND v_anchor.id IS NOT NULL
    AND v_anchor.kind <> 'emergency'
    AND v_version.landlord_price_cents <= v_anchor.landlord_price_cents
  THEN
    PERFORM private.v2_approve_version(p_request_id, v_version.id);
    PERFORM private.v2_set_stage(p_request_id, 'authorized', 'Ready to schedule',
      jsonb_build_object('assigned_staff_id', v_offer.staff_id));
    RETURN jsonb_build_object('auto_approved', true, 'version_id', v_version.id);
  END IF;

  v_approval := private.v2_request_approval(p_request_id, v_version.id, p_key);
  RETURN jsonb_build_object('auto_approved', false, 'approval_id', v_approval, 'version_id', v_version.id);
END;
$function$;

REVOKE ALL ON FUNCTION private.v2_on_offer_accepted(bigint, bigint, uuid) FROM public, anon, authenticated;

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

  UPDATE public."MaintenanceRequestWorkflow"
  SET landlord_approved_version_id = v_version.id
  WHERE request_id = r.id;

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

REVOKE ALL ON FUNCTION private.v2_apply_approval(bigint, text) FROM public, anon, authenticated;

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

  PERFORM private.v2_approve_version(p_request_id, v_version);
  UPDATE public."MaintenanceRequestWorkflow"
  SET landlord_approved_version_id = v_version
  WHERE request_id = p_request_id;

  PERFORM private.v2_set_stage(p_request_id, 'authorized', 'Reopened', jsonb_build_object(
    'closed_at', NULL, 'admin_closed_at', NULL, 'admin_closed_by', NULL,
    'scheduled_for', NULL, 'scheduled_end_at', NULL
  ));
  PERFORM private.v2_sync_workflow_action(p_request_id);
  RETURN v_version;
END;
$function$;

REVOKE ALL ON FUNCTION private.v2_do_reopen(bigint, uuid) FROM public, anon, authenticated;

-- ── 7. Mutation RPCs ──────────────────────────────────────────────────────────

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
  PERFORM private.set_mr_v2_flow('v2_info');
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = p_request_id;

  IF v_answer IS NULL OR char_length(v_answer) > 2000 THEN
    PERFORM private.v2_bad_input('p_answer', 'Write an answer of at most 2000 characters');
  END IF;

  IF v_role = 'admin' THEN
    SELECT * INTO v_offer FROM public."MaintenanceJobOffers"
    WHERE request_id = r.id AND status = 'info_requested'
    ORDER BY id DESC LIMIT 1
    FOR UPDATE;
    IF v_offer.id IS NOT NULL THEN
      PERFORM private.v2_post_office(private.v2_staff_user(v_offer.staff_id), v_answer, r.id);
      UPDATE public."MaintenanceJobOffers"
      SET status = 'open',
          expires_at = now() + private.v2_ttl('offer', r.priority)
      WHERE id = v_offer.id;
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
      UPDATE public."LandlordApprovals"
      SET status = 'pending',
          expires_at = now() + private.v2_ttl('approval', r.priority)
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

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'info_provided', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('by', v_role, 'answered', v_answered,
                                                     'offer_id', v_offer.id, 'approval_id', v_approval.id),
                       'reason', v_answer));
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
  IF NOT FOUND
    OR v_approval.status = 'not_requested'
    OR (
      v_approval.landlord_id IS DISTINCT FROM private.current_landlord_id()
      AND NOT private.landlord_owns_request(v_approval.request_id)
    )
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
  PERFORM private.set_mr_v2_flow('v2_accept');

  SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = p_approval_id FOR UPDATE;
  SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_approval.price_version_id;
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = v_approval.request_id;

  IF v_note IS NULL OR char_length(v_note) > 2000 THEN
    PERFORM private.v2_bad_input('p_note', 'Note who approved and how (at most 2000 characters)');
  END IF;
  IF v_approval.landlord_id IS DISTINCT FROM private.v2_request_landlord(r.id) THEN
    PERFORM private.v2_fail('SUPERSEDED', 'Ownership of this property has changed; send a new approval to the current owner');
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
  IF NOT FOUND
    OR v_approval.status = 'not_requested'
    OR (
      v_approval.landlord_id IS DISTINCT FROM private.current_landlord_id()
      AND NOT private.landlord_owns_request(v_approval.request_id)
    )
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
      PERFORM private.v2_approve_version(r.id, v_version.id);
    END IF;
    UPDATE public."MaintenanceRequestWorkflow"
    SET landlord_approved_version_id = v_version.id
    WHERE request_id = r.id;

    IF v_version.status <> 'proposed' THEN
      SELECT * INTO v_final FROM public."MaintenancePriceVersions"
      WHERE request_id = r.id AND kind = 'final' AND status = 'proposed'
      ORDER BY id DESC LIMIT 1;
      IF v_final.id IS NOT NULL
        AND private.v2_is_material(v_final.landlord_price_cents, v_version.landlord_price_cents, false, true)
        AND NOT EXISTS (SELECT 1 FROM public."LandlordApprovals" WHERE price_version_id = v_final.id)
      THEN
        PERFORM private.v2_request_approval(r.id, v_final.id, p_idempotency_key);
      END IF;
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
  PERFORM private.v2_close_open_versions(r.id);

  PERFORM private.v2_set_stage(r.id, 'closed', 'Verified and closed',
    jsonb_build_object('admin_closed_at', now(), 'admin_closed_by', auth.uid()));

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'closed', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('final_version_id', v_final.id), 'reason', p_note));
END;
$function$;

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
    PERFORM private.v2_sync_workflow_action(p_request_id);
  END IF;

  RETURN v_request;
END;
$function$;

-- ── 8. Backfill denormalized queue columns for existing v2 requests ───────────

DO $$
DECLARE
  v_req_id bigint;
BEGIN
  FOR v_req_id IN
    SELECT id FROM public."MaintenanceRequests" WHERE workflow_version = 2
  LOOP
    PERFORM private.v2_sync_workflow_action(v_req_id);
  END LOOP;
END
$$;
