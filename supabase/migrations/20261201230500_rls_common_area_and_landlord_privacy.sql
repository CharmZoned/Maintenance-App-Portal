-- Database access fixes extracted for common-area maintenance requests and
-- landlord contact privacy:
--
-- 1. Block non-admin UPDATE on MaintenanceRequests.property_id.
--    20261130140000 exposed common-area requests (unit_id IS NULL) to landlords
--    through property_id, and maintenance_request_property_matches_unit returns
--    early when unit_id IS NULL. Guarding property_id in
--    private.protect_maintenance_request() prevents an assigned worker from
--    re-pointing a common-area job onto another landlord's property.
--    Baseline: body is 20261124120000_request_completion_fixes.sql (including
--    the completion-photo window kept in step with private.work_photo_since in
--    20261124130000_work_photo_cap_per_visit.sql), plus
--    NEW.property_id IS NOT DISTINCT FROM OLD.property_id on the four RPC flows
--    (accept, release, tenant_fix, tenant_reopen) and
--    OR NEW.property_id IS DISTINCT FROM OLD.property_id in the field lock.
--
-- 2. Common-area visibility in private.landlord_can_see_staff() and
--    private.staff_assigned_to_property().
--    Baseline: 20261114233000_visibility_helpers_require_approved.sql. Both
--    helpers previously INNER JOINed "Units", hiding the assigned worker from
--    the landlord and hiding the property from the assigned worker on
--    common-area requests (unit_id IS NULL). Split each helper into a
--    unit-scoped EXISTS branch and a common-area (unit_id IS NULL) EXISTS
--    branch backed by a partial index on (assigned_staff_id, property_id).
--
-- 3. Remove tenant_can_see_landlord() from landlords_select and revoke its
--    EXECUTE grant from authenticated.
--    Tenants have no UI path that reads public."Landlords" directly; removing
--    that branch closes landlord contact fields (email, phone, notes) to
--    tenants, matching how 20261119090000 closed them to workers.

-- ── 1. Block non-admin UPDATE on MaintenanceRequests.property_id ────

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

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.request_number IS DISTINCT FROM OLD.request_number
    OR NEW.unit_id IS DISTINCT FROM OLD.unit_id
    OR NEW.property_id IS DISTINCT FROM OLD.property_id
    OR NEW.submitted_by_tenant_id IS DISTINCT FROM OLD.submitted_by_tenant_id
    OR NEW.title IS DISTINCT FROM OLD.title
    OR NEW.description IS DISTINCT FROM OLD.description
    OR NEW.category IS DISTINCT FROM OLD.category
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
  'Non-admins cannot rewrite submission fields (including property_id), schedule, pool or tenant-confirmation fields; maintenance cannot reassign and needs a stored work photo to complete. accept/release/tenant_fix/tenant_reopen RPCs pass through shape-checked.';

-- ── 2. Common-area visibility helpers (unit + common-area branches) ──

CREATE INDEX IF NOT EXISTS maintenance_requests_common_area_staff_idx
  ON public."MaintenanceRequests" (assigned_staff_id, property_id)
  WHERE unit_id IS NULL;

CREATE OR REPLACE FUNCTION private.landlord_can_see_staff(target_staff bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT
    EXISTS (
      SELECT 1
      FROM public."MaintenanceRequests" AS request
      JOIN public."Units" AS unit ON unit.id = request.unit_id
      JOIN public."Properties" AS property ON property.id = unit.property_id
      WHERE request.assigned_staff_id = target_staff
        AND property.landlord_id = (SELECT private.current_landlord_id())
    )
    OR EXISTS (
      SELECT 1
      FROM public."MaintenanceRequests" AS request
      JOIN public."Properties" AS property ON property.id = request.property_id
      WHERE request.assigned_staff_id = target_staff
        AND request.unit_id IS NULL
        AND property.landlord_id = (SELECT private.current_landlord_id())
    )
$function$;

COMMENT ON FUNCTION private.landlord_can_see_staff(bigint) IS
  'True when an approved landlord owns the property for a work order (unit or common-area) assigned to that staff (via current_landlord_id()).';

CREATE OR REPLACE FUNCTION private.staff_assigned_to_property(target_property bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT
    EXISTS (
      SELECT 1
      FROM public."MaintenanceRequests" AS request
      JOIN public."Units" AS unit ON unit.id = request.unit_id
      WHERE unit.property_id = target_property
        AND request.assigned_staff_id = (SELECT private.current_staff_id())
    )
    OR EXISTS (
      SELECT 1
      FROM public."MaintenanceRequests" AS request
      WHERE request.unit_id IS NULL
        AND request.property_id = target_property
        AND request.assigned_staff_id = (SELECT private.current_staff_id())
    )
$function$;

COMMENT ON FUNCTION private.staff_assigned_to_property(bigint) IS
  'True when an approved maintenance user is assigned to a work order (unit or common-area) on the property (via current_staff_id()).';

-- ── 3. Close Landlords contact record to tenants ────────────────────

DROP POLICY IF EXISTS landlords_select ON public."Landlords";
CREATE POLICY landlords_select ON public."Landlords"
  FOR SELECT TO authenticated
  USING (
    ((SELECT private.current_role()) = 'admin'::public.app_role)
    OR (id = (SELECT private.current_landlord_id()))
  );

REVOKE EXECUTE ON FUNCTION private.tenant_can_see_landlord(bigint) FROM authenticated;

COMMENT ON FUNCTION private.tenant_can_see_landlord(bigint) IS
  'Unused since 20261201230500 (EXECUTE revoked from authenticated): tenants no longer read Landlords rows so landlord contact fields stay private.';

NOTIFY pgrst, 'reload schema';
