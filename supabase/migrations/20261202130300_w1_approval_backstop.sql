-- Wave 1 / WS-1 (docs/plans/maintenance-workflow-v2.md §5.1 "Approval backstop",
-- §20 acceptance 4): a v2 job cannot be scheduled or worked without an approved
-- price or an active emergency authorization — for every role, admins, the
-- service role and the SQL editor included.
--
--   v2 row AND work_stage IN ('scheduled', 'in_progress')
--     ⇒ MaintenanceRequestWorkflow.approved_price_version_id IS NOT NULL
--       OR (emergency_version_id IS NOT NULL AND emergency_until > now())
--
-- A plain CHECK cannot see the side table (the pointers are kept off the
-- request row, §3 rule 1), so this is a pair of constraint triggers,
-- DEFERRABLE INITIALLY DEFERRED: a workflow RPC may write the stage and the
-- pointer in either order inside its transaction, and the rule is checked at
-- commit. A deferrable constraint can be made IMMEDIATE but never skipped.
--   * on MaintenanceRequests, after every insert or update of a v2 row;
--   * on MaintenanceRequestWorkflow, after an update or delete (clearing the
--     approval or the emergency of a job that is already scheduled).
-- now() is the transaction start, so an emergency window that has run out is
-- refused by the next write, not retroactively.
--
-- Refusal: SQLSTATE P0001, HINT NEEDS_APPROVAL (plan §10 error table).

CREATE OR REPLACE FUNCTION private.assert_mr_v2_authorized(p_request_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_version smallint;
  v_stage text;
BEGIN
  SELECT request.workflow_version, request.work_stage
  INTO v_version, v_stage
  FROM public."MaintenanceRequests" AS request
  WHERE request.id = p_request_id;

  IF NOT FOUND OR v_version <> 2 OR v_stage NOT IN ('scheduled', 'in_progress') THEN
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public."MaintenanceRequestWorkflow" AS workflow
    WHERE workflow.request_id = p_request_id
      AND (
        workflow.approved_price_version_id IS NOT NULL
        OR (workflow.emergency_version_id IS NOT NULL AND workflow.emergency_until > now())
      )
  ) THEN
    RAISE EXCEPTION 'This job has no approved price, so it cannot be scheduled or started'
      USING ERRCODE = 'P0001', HINT = 'NEEDS_APPROVAL';
  END IF;
END;
$function$;

COMMENT ON FUNCTION private.assert_mr_v2_authorized(bigint) IS
  'Approval backstop (plan §5.1): a v2 request in scheduled/in_progress needs an approved price version or an unexpired emergency authorization. P0001 / HINT NEEDS_APPROVAL.';

REVOKE ALL ON FUNCTION private.assert_mr_v2_authorized(bigint) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.mr_v2_approval_backstop()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'MaintenanceRequests' THEN
    PERFORM private.assert_mr_v2_authorized(NEW.id);
  ELSE
    PERFORM private.assert_mr_v2_authorized(OLD.request_id);
  END IF;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.mr_v2_approval_backstop() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS mr_v2_approval_backstop ON public."MaintenanceRequests";
CREATE CONSTRAINT TRIGGER mr_v2_approval_backstop
  AFTER INSERT OR UPDATE ON public."MaintenanceRequests"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.workflow_version = 2)
  EXECUTE FUNCTION private.mr_v2_approval_backstop();

DROP TRIGGER IF EXISTS workflow_approval_backstop ON public."MaintenanceRequestWorkflow";
CREATE CONSTRAINT TRIGGER workflow_approval_backstop
  AFTER UPDATE OR DELETE ON public."MaintenanceRequestWorkflow"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION private.mr_v2_approval_backstop();
