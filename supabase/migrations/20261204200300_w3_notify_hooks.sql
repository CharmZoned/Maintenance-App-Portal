-- Wave 3 / WS-6: where the fan-out is called (contract §2.2).
--
-- 1. private.v2_finish — re-created from its LATEST body (20261203110600_w2_review_round3_fixes,
--    the last definition; 20261203120000..20261203190000 do not redefine it).
--    Diff vs 20261203110600, exactly:
--      + DECLARE v_event_id bigint;
--      + the event INSERT gets "RETURNING id INTO v_event_id";
--      + after PERFORM private.v2_sync_workflow_action(p_request_id):
--          PERFORM private.fanout_workflow_event_safe(v_event_id);
--    Same transaction as the workflow action; a replay returns from v2_begin before
--    v2_finish, so a retried RPC never fans out twice (and the dedupe would stop it anyway).
-- 2. Two tenant RPCs write their own event row instead of calling v2_finish:
--    reopen_maintenance_request_not_fixed ('reopened') and confirm_maintenance_request_fixed
--    ('tenant_confirmed_fixed' / 'tenant_not_fixed'). Rather than re-create those bodies, an
--    AFTER INSERT trigger on MaintenanceWorkflowEvents fans out exactly the rows whose
--    payload.rpc names one of them. Every other event is fanned out by its writer.
-- 3. Request submitted (plan §12: admins with Staff.gets_request_alerts; the owner when the
--    priority is High or Urgent). Wave 2 writes no workflow event on insert, so an AFTER
--    INSERT trigger on MaintenanceRequests (v2 rows only) writes NotificationRecipients with
--    event_id NULL and dedupe_key 'submitted:<id>'. Never the creator; no admin when an admin
--    filed it (one office voice). A failure is logged to private.notification_failures and
--    never blocks the insert.

-- ── 1. v2_finish ────────────────────────────────────────────────────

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
  v_event_id bigint;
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
  )
  RETURNING id INTO v_event_id;

  PERFORM private.v2_sync_workflow_action(p_request_id);

  -- W3 (WS-6): notifications for this event, in this transaction.
  PERFORM private.fanout_workflow_event_safe(v_event_id);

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

-- ── 2. Tenant RPC events ────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.notify_on_tenant_workflow_event()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  PERFORM private.fanout_workflow_event_safe(NEW.id);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.notify_on_tenant_workflow_event() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS workflow_events_notify_tenant_rpcs ON public."MaintenanceWorkflowEvents";
CREATE TRIGGER workflow_events_notify_tenant_rpcs
  AFTER INSERT ON public."MaintenanceWorkflowEvents"
  FOR EACH ROW
  WHEN (NEW.payload ->> 'rpc' IN ('reopen_maintenance_request_not_fixed', 'confirm_maintenance_request_fixed'))
  EXECUTE FUNCTION private.notify_on_tenant_workflow_event();

-- ── 3. Request submitted ────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.notify_request_submitted()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_key text := 'submitted:' || NEW.id;
  v_payload jsonb := jsonb_build_object('title', NEW.title, 'number', NEW.request_number, 'priority', NEW.priority);
  v_href text := '/maintenance/' || NEW.id;
  v_actor uuid := auth.uid();
  v_role text := private.current_role()::text;
BEGIN
  BEGIN
    PERFORM private.notify_admins(NULL, v_key, 'request_submitted', v_payload, v_href, v_actor, v_role, true);
    IF NEW.priority IN ('High', 'Urgent') THEN
      PERFORM private.notify_deliver(
        NULL, v_key, private.v2_landlord_user(private.v2_request_landlord(NEW.id)), 'landlord',
        'request_submitted', v_payload, v_href, v_actor
      );
    END IF;
  EXCEPTION
    WHEN serialization_failure OR deadlock_detected OR lock_not_available OR query_canceled THEN
      RAISE;
    WHEN OTHERS THEN
      RAISE WARNING 'request-submitted notification failed for request %: % (%)', NEW.id, SQLERRM, SQLSTATE;
      PERFORM private.log_notification_failure('request_submitted', NULL, NEW.id, SQLSTATE, SQLERRM);
  END;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.notify_request_submitted() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS zz_mr_notify_submitted ON public."MaintenanceRequests";
CREATE TRIGGER zz_mr_notify_submitted
  AFTER INSERT ON public."MaintenanceRequests"
  FOR EACH ROW
  WHEN (NEW.workflow_version = 2)
  EXECUTE FUNCTION private.notify_request_submitted();
