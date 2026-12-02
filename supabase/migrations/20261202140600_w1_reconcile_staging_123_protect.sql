-- Reconcile with staging #123 (20261201230500_rls_common_area_and_landlord_privacy).
--
-- #123 re-created private.protect_maintenance_request() from the pre-Wave-0 body to add a
-- property_id guard. Its timestamp sorts after part of this stack, so without this file the
-- stack's protections and #123's guard would overwrite each other.
--
-- Body: the latest definition in 20261202140100_w1_protect_v2_locks.sql, unchanged, plus #123's one addition:
--   AND NEW.property_id IS NOT DISTINCT FROM OLD.property_id
-- on the four legacy RPC flows (accept, release, tenant_fix, tenant_reopen).
-- The non-admin field lock already refuses property_id changes (W0 D3).
--
-- Also reconciled with staging #127 (20261202100000_landlord_request_reporter_and_guards),
-- which sorts before this file and adds MaintenanceRequests.submitted_by_landlord_id with
-- its own non-admin guard (private.protect_submitted_by_landlord, a separate trigger that
-- stays in place). The landlord reporter is a submission field like submitted_by_tenant_id,
-- so it joins the same two locks here:
--   * the v2 lock (W1 review M2: on a v2 request it changes only under a v2_* flow);
--   * the non-admin field lock.
-- It is not in W1's column-level UPDATE grant (20261202130500): it is set at INSERT
-- (table-level INSERT is unchanged) and no client path updates it.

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
  'W1: for every caller (admins, service role and SQL editor included), workflow_version never changes (except v1 to v2 under lg.mr_flow v2_adopt); v2 workflow columns, and the status / category / unit / property / tenant or landlord reporter / assignment / schedule / pool / free-text columns of a v2 request, change only under lg.mr_flow v2_*. Then, for non-admins: cannot rewrite submission fields (incl. priority, vendor, property, either reporter), schedule, pool or tenant-confirmation fields, nor touch a Closed request or move it to Open; started_at/closed_at are server-set; maintenance cannot reassign and needs a stored work photo to complete. accept/release/tenant_fix/tenant_reopen RPCs pass through shape-checked, and none of them may change property_id (staging #123).';
