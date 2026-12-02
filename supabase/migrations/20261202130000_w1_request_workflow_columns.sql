-- Wave 1 / WS-1 (docs/plans/maintenance-workflow-v2.md §3 rules 4, 8, 10; §5.1; §8.1):
-- the operational axis on MaintenanceRequests, expand-only.
--
-- 1. New columns, all money-free and approval-free (the row is readable by the
--    tenant, landlord and workers, select("*") returns it, and Realtime
--    broadcasts it):
--      workflow_version  1 = legacy (every existing row), 2 = v2
--      work_stage        v2 stage (NULL on v1 rows)
--      hold_kind, cancel_code   coded reasons only; free text lives in the
--                        admin-only MaintenanceRequestWorkflow side table
--      admin_closed_at / admin_closed_by / cancelled_at
--      row_version       optimistic-concurrency counter, bumped on every UPDATE
--    The CHECKs are added NOT VALID (plan §9 R1); every existing row already
--    satisfies them (version 1, everything else NULL). R3 validates them.
--
--    admin_closed_by is a plain uuid (audit column) rather than a foreign key
--    to auth.users: an ON DELETE SET NULL action would rewrite a v2 row
--    outside the workflow (and the v2 guard would refuse it), and NO ACTION
--    would stop the office from ever deleting that login.
--
-- 2. private.legacy_status_for_stage(stage): the one mapping from v2 stage to
--    legacy status (§5.1). IMMUTABLE. v2 RPCs SET both columns from it (rule 10).
--
-- 3. Triggers on MaintenanceRequests (BEFORE triggers fire in name order, so
--    these are named to run after the existing ones, notably after
--    maintenance_requests_protect_fields):
--      zy_mr_workflow_defaults   BEFORE INSERT: forces workflow_version from the
--                                server setting maintenance_workflow_v2_enabled
--                                (missing or not 'true' => 1), work_stage
--                                'submitted' for v2, and clears every other v2
--                                column. No caller, admin or not, chooses them.
--      zz_mr_row_version         BEFORE UPDATE: row_version := OLD + 1.
--      zz_mr_v2_status_matches_stage  BEFORE INSERT OR UPDATE, validate only:
--                                on v2 rows status must equal
--                                legacy_status_for_stage(work_stage).
--      mr_v2_no_hard_delete      BEFORE DELETE: a v2 request is cancelled, never
--                                deleted (§8.4). v1 deletes are unchanged.
--
-- 4. Settings row maintenance_workflow_v2_enabled = 'false' (inserted only if
--    missing). While it is off, new requests are v1 and nothing changes for them.

-- ── 1. Columns ──────────────────────────────────────────────────────

ALTER TABLE public."MaintenanceRequests"
  ADD COLUMN IF NOT EXISTS workflow_version smallint NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS work_stage text,
  ADD COLUMN IF NOT EXISTS hold_kind text,
  ADD COLUMN IF NOT EXISTS cancel_code text,
  ADD COLUMN IF NOT EXISTS admin_closed_at timestamptz,
  ADD COLUMN IF NOT EXISTS admin_closed_by uuid,
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS row_version integer NOT NULL DEFAULT 0;

COMMENT ON COLUMN public."MaintenanceRequests".workflow_version IS
  '1 = legacy workflow, 2 = maintenance workflow v2. Set at insert from Settings.maintenance_workflow_v2_enabled; changed only by v2 workflow RPCs.';
COMMENT ON COLUMN public."MaintenanceRequests".work_stage IS
  'v2 operational stage (NULL on v1 rows). status is kept equal to private.legacy_status_for_stage(work_stage).';
COMMENT ON COLUMN public."MaintenanceRequests".hold_kind IS
  'v2 coded hold reason while work_stage = on_hold. Free text lives in MaintenanceRequestWorkflow.hold_note.';
COMMENT ON COLUMN public."MaintenanceRequests".cancel_code IS
  'v2 coded cancel reason when work_stage = cancelled. Free text lives in MaintenanceRequestWorkflow.cancel_note.';
COMMENT ON COLUMN public."MaintenanceRequests".row_version IS
  'Optimistic-concurrency counter, bumped by trigger on every UPDATE. v2 RPCs take p_expected_version.';

ALTER TABLE public."MaintenanceRequests"
  ADD CONSTRAINT mr_workflow_version_check CHECK (workflow_version IN (1, 2)) NOT VALID,
  ADD CONSTRAINT mr_work_stage_check CHECK (
    work_stage IS NULL OR work_stage IN (
      'submitted', 'reviewing', 'authorized', 'scheduled', 'in_progress',
      'on_hold', 'work_completed', 'closed', 'cancelled'
    )
  ) NOT VALID,
  ADD CONSTRAINT mr_hold_kind_check CHECK (
    hold_kind IS NULL OR hold_kind IN ('parts', 'access', 'change_order', 'other')
  ) NOT VALID,
  ADD CONSTRAINT mr_cancel_code_check CHECK (
    cancel_code IS NULL OR cancel_code IN (
      'tenant_withdrew', 'duplicate', 'resolved_without_visit', 'landlord_declined', 'other'
    )
  ) NOT VALID,
  ADD CONSTRAINT mr_v2_stage_present CHECK (workflow_version = 1 OR work_stage IS NOT NULL) NOT VALID,
  ADD CONSTRAINT mr_v1_no_v2_fields CHECK (
    workflow_version = 2 OR (
      work_stage IS NULL AND hold_kind IS NULL AND cancel_code IS NULL
      AND admin_closed_at IS NULL AND admin_closed_by IS NULL AND cancelled_at IS NULL
    )
  ) NOT VALID,
  ADD CONSTRAINT mr_v2_hold_kind_on_hold CHECK (
    workflow_version = 1 OR ((work_stage = 'on_hold') = (hold_kind IS NOT NULL))
  ) NOT VALID,
  ADD CONSTRAINT mr_v2_cancel_details CHECK (
    workflow_version = 1
    OR ((work_stage = 'cancelled') = (cancel_code IS NOT NULL AND cancelled_at IS NOT NULL))
  ) NOT VALID,
  ADD CONSTRAINT mr_v2_closed_details CHECK (
    workflow_version = 1 OR work_stage <> 'closed' OR admin_closed_at IS NOT NULL
  ) NOT VALID,
  -- v2 never uses the legacy pool (§3 rule 8): offered_at keeps the legacy
  -- pool and price visibility paths inert for v2 rows.
  ADD CONSTRAINT mr_v2_no_pool CHECK (workflow_version = 1 OR offered_at IS NULL) NOT VALID;

CREATE INDEX IF NOT EXISTS maintenance_requests_v2_stage_idx
  ON public."MaintenanceRequests" (work_stage)
  WHERE workflow_version = 2;

-- ── 2. Stage → legacy status ───────────────────────────────────────

CREATE OR REPLACE FUNCTION private.legacy_status_for_stage(p_stage text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path TO ''
AS $function$
  SELECT CASE p_stage
    WHEN 'submitted' THEN 'Open'
    WHEN 'reviewing' THEN 'Open'
    WHEN 'authorized' THEN 'Open'
    WHEN 'scheduled' THEN 'Scheduled'
    WHEN 'in_progress' THEN 'In Progress'
    WHEN 'on_hold' THEN 'On Hold'
    WHEN 'work_completed' THEN 'Closed'
    WHEN 'closed' THEN 'Closed'
    WHEN 'cancelled' THEN 'Closed'
  END
$function$;

COMMENT ON FUNCTION private.legacy_status_for_stage(text) IS
  'v2 work_stage → legacy MaintenanceRequests.status (plan §5.1). NULL for an unknown stage. Every v2 RPC sets both columns from this.';

REVOKE ALL ON FUNCTION private.legacy_status_for_stage(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION private.legacy_status_for_stage(text) TO authenticated, service_role;

-- ── 3. Server setting ──────────────────────────────────────────────

INSERT INTO public."Settings" (key, value)
VALUES ('maintenance_workflow_v2_enabled', 'false')
ON CONFLICT (key) DO NOTHING;

CREATE OR REPLACE FUNCTION private.maintenance_workflow_v2_enabled()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT COALESCE((
    SELECT lower(trim(setting.value)) = 'true'
    FROM public."Settings" AS setting
    WHERE setting.key = 'maintenance_workflow_v2_enabled'
  ), false)
$function$;

COMMENT ON FUNCTION private.maintenance_workflow_v2_enabled() IS
  'Server flag Settings.maintenance_workflow_v2_enabled (missing or anything but ''true'' = off). Decides the workflow_version of new requests; v2 RPCs check it too.';

REVOKE ALL ON FUNCTION private.maintenance_workflow_v2_enabled() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.maintenance_workflow_v2_enabled() TO service_role;

-- ── 4. Triggers ────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.mr_workflow_defaults()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  -- Nobody chooses these at insert: not the tenant or the landlord (#111,
  -- 20261130140000; neither INSERT policy constrains new columns), not an
  -- admin, not the service role.
  NEW.row_version := 0;
  NEW.hold_kind := NULL;
  NEW.cancel_code := NULL;
  NEW.admin_closed_at := NULL;
  NEW.admin_closed_by := NULL;
  NEW.cancelled_at := NULL;

  IF private.maintenance_workflow_v2_enabled() THEN
    NEW.workflow_version := 2;
    NEW.work_stage := 'submitted';
    -- A v2 request starts unassigned and outside the legacy pool. Assignment
    -- happens only at authorization, through the workflow (§8.1).
    IF NEW.assigned_staff_id IS NOT NULL
      OR NEW.scheduled_for IS NOT NULL
      OR NEW.offered_at IS NOT NULL
    THEN
      RAISE EXCEPTION 'A new request starts unassigned; assign and schedule it through the workflow'
        USING ERRCODE = '22023', HINT = 'V2_WORKFLOW';
    END IF;
  ELSE
    NEW.workflow_version := 1;
    NEW.work_stage := NULL;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.mr_workflow_defaults() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS zy_mr_workflow_defaults ON public."MaintenanceRequests";
CREATE TRIGGER zy_mr_workflow_defaults
  BEFORE INSERT ON public."MaintenanceRequests"
  FOR EACH ROW EXECUTE FUNCTION private.mr_workflow_defaults();

CREATE OR REPLACE FUNCTION private.mr_bump_row_version()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  NEW.row_version := OLD.row_version + 1;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.mr_bump_row_version() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS zz_mr_row_version ON public."MaintenanceRequests";
CREATE TRIGGER zz_mr_row_version
  BEFORE UPDATE ON public."MaintenanceRequests"
  FOR EACH ROW EXECUTE FUNCTION private.mr_bump_row_version();

CREATE OR REPLACE FUNCTION private.mr_v2_status_matches_stage()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NEW.workflow_version = 2
    AND NEW.status IS DISTINCT FROM private.legacy_status_for_stage(NEW.work_stage)
  THEN
    RAISE EXCEPTION 'Status % does not match workflow stage %', NEW.status, NEW.work_stage
      USING ERRCODE = '23514', HINT = 'STATUS_STAGE_MISMATCH';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.mr_v2_status_matches_stage() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS zz_mr_v2_status_matches_stage ON public."MaintenanceRequests";
CREATE TRIGGER zz_mr_v2_status_matches_stage
  BEFORE INSERT OR UPDATE ON public."MaintenanceRequests"
  FOR EACH ROW EXECUTE FUNCTION private.mr_v2_status_matches_stage();

CREATE OR REPLACE FUNCTION private.mr_v2_no_hard_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF OLD.workflow_version = 2 THEN
    RAISE EXCEPTION 'A request on the new workflow cannot be deleted; cancel it instead'
      USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
  END IF;
  RETURN OLD;
END;
$function$;

REVOKE ALL ON FUNCTION private.mr_v2_no_hard_delete() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS mr_v2_no_hard_delete ON public."MaintenanceRequests";
CREATE TRIGGER mr_v2_no_hard_delete
  BEFORE DELETE ON public."MaintenanceRequests"
  FOR EACH ROW EXECUTE FUNCTION private.mr_v2_no_hard_delete();
