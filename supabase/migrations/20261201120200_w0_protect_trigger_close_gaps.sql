-- Wave 0 / D3: close the worker field and status gaps in
-- private.protect_maintenance_request().
--
-- Re-creates the whole function. Base: 20261124120000_request_completion_fixes
-- (the latest definition). Admin callers and the accept / release /
-- tenant_fix / tenant_reopen RPC flows are unchanged. For every other
-- non-admin (in practice the assigned worker editing the row directly):
--
--   (a) priority, vendor_id and property_id join the fields that cannot be
--       changed (unit_id and category already were).
--   (b) A Closed request is frozen: no un-complete (Closed -> In Progress /
--       Open / On Hold) and no edits after close. The tenant's
--       confirm / "still a problem" RPCs pass through their flow checks above
--       this rule, and admins return before it.
--   (c) started_at and closed_at are server-set. The client value is ignored:
--         * moving into 'In Progress': started_at := COALESCE(OLD.started_at, now())
--           (a job that was started, put on hold and resumed keeps its first
--           start, so the duration is never shortened);
--         * moving into 'Closed': closed_at := GREATEST(now(), COALESCE(started_at, created_at))
--           (now() in practice; the GREATEST keeps requests_closed_after_started
--           valid even if an admin wrote a future start);
--         * otherwise both keep their stored values.
--       requests_started_after_created holds because now() >= created_at.
--
-- Unchanged: hold (needs hold_reason + next_follow_up_date) and complete
-- (needs resolution_notes and the worker's own stored work photo since they
-- took the job / it was last reopened).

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
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  v_role := private.current_role();

  IF v_role = 'admin'::public.app_role THEN
    RETURN NEW;
  END IF;

  v_flow := current_setting('lg.mr_flow', true);

  -- accept_maintenance_request(): claim a pooled job for the calling worker.
  IF v_flow = 'accept'
    AND v_role = 'maintenance'::public.app_role
    AND OLD.status = 'Open'
    AND OLD.offered_at IS NOT NULL
    AND OLD.assigned_staff_id IS NULL
    AND NEW.assigned_staff_id = private.current_staff_id()
    AND NEW.status = 'Scheduled'
    AND NEW.scheduled_for IS NOT DISTINCT FROM OLD.scheduled_for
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
  'Non-admins cannot rewrite submission fields (incl. priority, vendor, property), schedule, pool or tenant-confirmation fields, nor touch a Closed request; started_at/closed_at are server-set; maintenance cannot reassign and needs a stored work photo to complete. accept/release/tenant_fix/tenant_reopen RPCs pass through shape-checked.';
