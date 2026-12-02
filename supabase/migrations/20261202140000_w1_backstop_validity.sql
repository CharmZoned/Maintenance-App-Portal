-- Wave 1 review fix M1: the approval backstop checks that the pointers are
-- VALID, not merely present (docs/plans/maintenance-workflow-v2.md §5.1).
--
-- 20261202100300 accepted any non-NULL approved_price_version_id (a proposed,
-- rejected or superseded version passed), did not re-check when the approved
-- version was later superseded, and accepted any version as the emergency one
-- with an unbounded emergency_until. Now, for a v2 request in scheduled /
-- in_progress:
--   * approved_price_version_id must name a version whose status = 'approved'; or
--   * emergency_version_id must name a version with kind = 'emergency' whose
--     status is not rejected / superseded, and emergency_until > now().
-- A third deferred constraint trigger, on MaintenancePriceVersions status
-- changes, re-runs the check for that version's request at commit, so
-- superseding or rejecting the approved/emergency version of a job that is
-- already scheduled or in progress is refused unless the same transaction
-- also re-points the workflow.
--
-- Emergency window cap (owner-level default, tunable by a later migration that
-- replaces the CHECK): emergency_until <= emergency_declared_at + 72 hours.
-- emergency_declared_at is server-set: whenever emergency_version_id is set or
-- changed, it becomes now(), so the window cannot be widened by back- or
-- forward-dating the declaration. Extending emergency_until on the same
-- declaration stays inside the original 72 hours.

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
        EXISTS (
          SELECT 1
          FROM public."MaintenancePriceVersions" AS approved
          WHERE approved.id = workflow.approved_price_version_id
            AND approved.request_id = p_request_id
            AND approved.status = 'approved'
        )
        OR (
          workflow.emergency_until > now()
          AND EXISTS (
            SELECT 1
            FROM public."MaintenancePriceVersions" AS emergency
            WHERE emergency.id = workflow.emergency_version_id
              AND emergency.request_id = p_request_id
              AND emergency.kind = 'emergency'
              AND emergency.status NOT IN ('rejected', 'superseded')
          )
        )
      )
  ) THEN
    RAISE EXCEPTION 'This job has no approved price, so it cannot be scheduled or started'
      USING ERRCODE = 'P0001', HINT = 'NEEDS_APPROVAL';
  END IF;
END;
$function$;

COMMENT ON FUNCTION private.assert_mr_v2_authorized(bigint) IS
  'Approval backstop (plan §5.1): a v2 request in scheduled/in_progress needs approved_price_version_id on a version with status approved, or an unexpired emergency on a kind = emergency version that is not rejected/superseded. P0001 / HINT NEEDS_APPROVAL.';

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
  ELSIF TG_TABLE_NAME = 'MaintenancePriceVersions' THEN
    PERFORM private.assert_mr_v2_authorized(NEW.request_id);
  ELSE
    PERFORM private.assert_mr_v2_authorized(OLD.request_id);
  END IF;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.mr_v2_approval_backstop() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS price_versions_approval_backstop ON public."MaintenancePriceVersions";
CREATE CONSTRAINT TRIGGER price_versions_approval_backstop
  AFTER UPDATE OF status ON public."MaintenancePriceVersions"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  WHEN (NEW.status IS DISTINCT FROM OLD.status)
  EXECUTE FUNCTION private.mr_v2_approval_backstop();

-- The workflow side: the declaration time is the server's, and caps the window.
CREATE OR REPLACE FUNCTION private.workflow_row_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.request_id IS DISTINCT FROM OLD.request_id THEN
    RAISE EXCEPTION 'A workflow row belongs to one request' USING ERRCODE = '42501', HINT = 'IMMUTABLE';
  END IF;
  IF TG_OP = 'INSERT' AND NOT EXISTS (
    SELECT 1 FROM public."MaintenanceRequests" AS request
    WHERE request.id = NEW.request_id AND request.workflow_version = 2
  ) THEN
    RAISE EXCEPTION 'Only a request on the new workflow has a workflow row'
      USING ERRCODE = '22023', HINT = 'V2_WORKFLOW';
  END IF;
  -- W1 review M1: a (re)declared emergency is declared now.
  IF NEW.emergency_version_id IS NOT NULL AND (
    TG_OP = 'INSERT' OR NEW.emergency_version_id IS DISTINCT FROM OLD.emergency_version_id
  ) THEN
    NEW.emergency_declared_at := now();
  ELSIF TG_OP = 'UPDATE' AND NEW.emergency_version_id IS NOT NULL THEN
    NEW.emergency_declared_at := OLD.emergency_declared_at;
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.workflow_row_guard() FROM public, anon, authenticated;

ALTER TABLE public."MaintenanceRequestWorkflow"
  ADD CONSTRAINT workflow_emergency_window_cap CHECK (
    emergency_version_id IS NULL
    OR (
      emergency_declared_at IS NOT NULL
      AND emergency_until <= emergency_declared_at + interval '72 hours'
    )
  );

COMMENT ON CONSTRAINT workflow_emergency_window_cap ON public."MaintenanceRequestWorkflow" IS
  'An emergency authorizes work for at most 72 hours from its (server-set) declaration. Owner-level default; change it by replacing this CHECK in a new migration.';
