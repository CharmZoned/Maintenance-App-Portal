-- Landlord wave A1 (delta on top of 20261130140000_landlord_create_maintenance_request):
--   * MaintenanceRequests.submitted_by_landlord_id + index + single-reporter CHECK.
--   * Require submitted_by_landlord_id = current_landlord_id() on landlord INSERT.
--   * Block non-admin updates to submitted_by_landlord_id and property_id
--     (common-area visibility goes through property_id).
--   * Extend landlord_can_see_staff and staff_assigned_to_property to common-area
--     requests (unit_id NULL).
--   * Keep 20261130140000's Open + unassigned photo upload limit for landlords,
--     scoped to requests they submitted (submitted_by_landlord_id = current_landlord_id()).
--   * Allow landlords to delete their own photo rows while can_upload_maintenance_photo
--     holds, while keeping 20261124120000's orphan-row cleanup branch intact.

-- ── Column and reporter check ───────────────────────────────────────

ALTER TABLE public."MaintenanceRequests"
  ADD COLUMN IF NOT EXISTS submitted_by_landlord_id bigint
    REFERENCES public."Landlords"(id) ON DELETE SET NULL;

COMMENT ON COLUMN public."MaintenanceRequests".submitted_by_landlord_id IS
  'Landlord who reported this request from the portal. NULL for tenant- or office-filed requests. At most one of submitted_by_tenant_id / submitted_by_landlord_id is set.';

CREATE INDEX IF NOT EXISTS maintenance_requests_submitted_by_landlord_idx
  ON public."MaintenanceRequests" (submitted_by_landlord_id);

ALTER TABLE public."MaintenanceRequests"
  DROP CONSTRAINT IF EXISTS requests_single_reporter;
ALTER TABLE public."MaintenanceRequests"
  ADD CONSTRAINT requests_single_reporter CHECK (
    num_nonnulls(submitted_by_tenant_id, submitted_by_landlord_id) <= 1
  );

-- ── Common-area visibility helpers ──────────────────────────────────

-- Landlord sees the worker on any request on their property (unit or common area).
CREATE OR REPLACE FUNCTION private.landlord_can_see_staff(target_staff bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public."MaintenanceRequests" AS request
    LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
    JOIN public."Properties" AS property
      ON property.id = COALESCE(unit.property_id, request.property_id)
    WHERE request.assigned_staff_id = target_staff
      AND property.landlord_id = (SELECT private.current_landlord_id())
  )
$function$;

-- The assigned worker can read the property row of a common-area job too.
CREATE OR REPLACE FUNCTION private.staff_assigned_to_property(target_property bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public."MaintenanceRequests" AS request
    LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
    WHERE COALESCE(unit.property_id, request.property_id) = target_property
      AND request.assigned_staff_id = (SELECT private.current_staff_id())
  )
$function$;

-- ── Landlord INSERT (requires submitted_by_landlord_id) ─────────────

DROP POLICY IF EXISTS maintenance_requests_insert_landlord ON public."MaintenanceRequests";
CREATE POLICY maintenance_requests_insert_landlord ON public."MaintenanceRequests"
  FOR INSERT TO authenticated
  WITH CHECK (
    ((SELECT private.current_role()) = 'landlord'::public.app_role)
    AND (SELECT private.current_landlord_id()) IS NOT NULL
    AND submitted_by_landlord_id = (SELECT private.current_landlord_id())
    AND submitted_by_tenant_id IS NULL
    AND (
      (
        unit_id IS NOT NULL
        AND (SELECT private.landlord_owns_unit(unit_id))
        AND (
          property_id IS NULL
          OR (SELECT private.landlord_owns_property(property_id))
        )
      )
      OR (
        unit_id IS NULL
        AND property_id IS NOT NULL
        AND (SELECT private.landlord_owns_property(property_id))
      )
    )
    AND status = 'Open'::text
    AND assigned_staff_id IS NULL
    AND started_at IS NULL
    AND closed_at IS NULL
    AND scheduled_for IS NULL
    AND hold_reason IS NULL
    AND next_follow_up_date IS NULL
    AND resolution_notes IS NULL
    AND vendor_id IS NULL
    AND offered_at IS NULL
    AND offered_by_user_id IS NULL
    AND accepted_at IS NULL
    AND released_at IS NULL
    AND released_by_staff_id IS NULL
    AND tenant_fix_response IS NULL
    AND is_test_data = false
  );

-- ── Guard submitted_by_landlord_id and property_id against non-admin UPDATE ──

CREATE OR REPLACE FUNCTION private.protect_submitted_by_landlord()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF auth.uid() IS NULL OR private.current_role() = 'admin'::public.app_role THEN
    RETURN NEW;
  END IF;
  IF NEW.submitted_by_landlord_id IS DISTINCT FROM OLD.submitted_by_landlord_id
    OR NEW.property_id IS DISTINCT FROM OLD.property_id
  THEN
    RAISE EXCEPTION 'These request fields cannot be changed from this account';
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION private.protect_submitted_by_landlord() IS
  'Non-admins cannot change MaintenanceRequests.submitted_by_landlord_id or property_id (landlord visibility of common-area rows goes through property_id).';

DROP TRIGGER IF EXISTS maintenance_requests_protect_landlord_reporter ON public."MaintenanceRequests";
CREATE TRIGGER maintenance_requests_protect_landlord_reporter
  BEFORE UPDATE OF submitted_by_landlord_id, property_id ON public."MaintenanceRequests"
  FOR EACH ROW
  EXECUTE FUNCTION private.protect_submitted_by_landlord();

-- ── Photos (keeps 20261130140000 Open + unassigned limit) ───────────

CREATE OR REPLACE FUNCTION private.can_upload_maintenance_photo(target_request bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public."MaintenanceRequests" AS request
    WHERE request.id = target_request
      AND (
        (SELECT private.can_update_maintenance_request(target_request))
        OR (
          (SELECT private.current_role()) = 'tenant'::public.app_role
          AND request.submitted_by_tenant_id = (SELECT private.current_tenant_id())
        )
        OR (
          (SELECT private.current_role()) = 'landlord'::public.app_role
          AND request.submitted_by_landlord_id = (SELECT private.current_landlord_id())
          AND (SELECT private.landlord_owns_request(target_request))
          AND request.submitted_by_tenant_id IS NULL
          AND request.status = 'Open'
          AND request.assigned_staff_id IS NULL
        )
      )
  );
$function$;

COMMENT ON FUNCTION private.can_upload_maintenance_photo(bigint) IS
  'True when caller may upload a photo: can_update_maintenance_request, submitting tenant, or submitting landlord on their own Open, unassigned request.';

-- Keep 20261124120000's orphan-row cleanup branch and allow landlords to delete
-- their own photo rows while can_upload_maintenance_photo holds.
DROP POLICY IF EXISTS maintenance_photos_delete ON public."MaintenanceRequestPhotos";
CREATE POLICY maintenance_photos_delete ON public."MaintenanceRequestPhotos"
  FOR DELETE
  TO authenticated
  USING (
    ((SELECT private.current_role()) = 'admin'::public.app_role)
    OR (
      ((SELECT private.current_role()) IN ('tenant'::public.app_role, 'landlord'::public.app_role))
      AND uploaded_by_user_id = (SELECT auth.uid())
      AND (SELECT private.can_upload_maintenance_photo("MaintenanceRequestPhotos".maintenance_request_id))
    )
    OR (
      -- Failed upload: the row was written but the file never arrived.
      uploaded_by_user_id = (SELECT auth.uid())
      AND (SELECT private.can_upload_maintenance_photo("MaintenanceRequestPhotos".maintenance_request_id))
      AND NOT private.maintenance_photo_stored("MaintenanceRequestPhotos".storage_path)
    )
  );
