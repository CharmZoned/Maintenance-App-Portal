-- LP-B1 / D1: landlords may create Open maintenance requests on properties they own.
-- Also fixes landlord SELECT/photo upload for property-level requests (unit_id NULL).

-- ── Ownership helpers ───────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.landlord_owns_property(target_property bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public."Properties" AS property
    WHERE property.id = target_property
      AND property.landlord_id = (SELECT private.current_landlord_id())
  );
$function$;

COMMENT ON FUNCTION private.landlord_owns_property(bigint) IS
  'True when an approved landlord owns the property (via current_landlord_id).';

REVOKE ALL ON FUNCTION private.landlord_owns_property(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.landlord_owns_property(bigint) TO authenticated, service_role;

-- Unit-scoped OR property-level (common area / whole property) requests.
CREATE OR REPLACE FUNCTION private.landlord_owns_request(target_request bigint)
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
        (
          request.unit_id IS NOT NULL
          AND (SELECT private.landlord_owns_unit(request.unit_id))
        )
        OR (
          request.unit_id IS NULL
          AND request.property_id IS NOT NULL
          AND (SELECT private.landlord_owns_property(request.property_id))
        )
      )
  );
$function$;

COMMENT ON FUNCTION private.landlord_owns_request(bigint) IS
  'True when an approved landlord owns the request unit, or the property when unit_id is null.';

-- SELECT helper used by photos/comments/storage — include property-level ownership.
CREATE OR REPLACE FUNCTION private.can_select_maintenance_request(target_request bigint)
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
        (SELECT private.current_role()) = 'admin'::public.app_role
        OR request.submitted_by_tenant_id = (SELECT private.current_tenant_id())
        OR request.assigned_staff_id = (SELECT private.current_staff_id())
        OR (SELECT private.landlord_owns_request(target_request))
      )
  );
$function$;

COMMENT ON FUNCTION private.can_select_maintenance_request(bigint) IS
  'True when caller may read the request: admin, reporting tenant, assigned staff, or owning landlord.';

-- Landlords may attach photos only to a draft they created: a request they own
-- that no tenant submitted, still Open and unassigned. Tenant-submitted rows,
-- and anything a worker has picked up, stay read-only for the landlord.
-- Still no landlord UPDATE on the request row itself.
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
          AND (SELECT private.landlord_owns_request(target_request))
          AND request.submitted_by_tenant_id IS NULL
          AND request.status = 'Open'
          AND request.assigned_staff_id IS NULL
        )
      )
  );
$function$;

COMMENT ON FUNCTION private.can_upload_maintenance_photo(bigint) IS
  'True when caller may upload a photo: can_update_maintenance_request, submitting tenant, or owning landlord on their own Open, unassigned, non-tenant draft.';

-- List SELECT: property-level (null unit) via landlord_owns_property.
-- Use column predicates — not landlord_owns_request(id) — so INSERT…RETURNING
-- works (a nested SELECT of the new row is invisible during the insert).
DROP POLICY IF EXISTS maintenance_requests_select ON public."MaintenanceRequests";
CREATE POLICY maintenance_requests_select ON public."MaintenanceRequests"
  FOR SELECT TO authenticated
  USING (
    ((SELECT private.current_role()) = 'admin'::public.app_role)
    OR (submitted_by_tenant_id = (SELECT private.current_tenant_id()))
    OR (assigned_staff_id = (SELECT private.current_staff_id()))
    OR (
      "MaintenanceRequests".unit_id IS NOT NULL
      AND (SELECT private.landlord_owns_unit("MaintenanceRequests".unit_id))
    )
    OR (
      "MaintenanceRequests".unit_id IS NULL
      AND "MaintenanceRequests".property_id IS NOT NULL
      AND (SELECT private.landlord_owns_property("MaintenanceRequests".property_id))
    )
    OR (
      status = 'Open'
      AND offered_at IS NOT NULL
      AND assigned_staff_id IS NULL
      AND (SELECT private.job_available_to_me("MaintenanceRequests".id))
    )
  );

-- ── Landlord INSERT ─────────────────────────────────────────────────

DROP POLICY IF EXISTS maintenance_requests_insert_landlord ON public."MaintenanceRequests";
CREATE POLICY maintenance_requests_insert_landlord ON public."MaintenanceRequests"
  FOR INSERT TO authenticated
  WITH CHECK (
    ((SELECT private.current_role()) = 'landlord'::public.app_role)
    AND (SELECT private.current_landlord_id()) IS NOT NULL
    AND property_id IS NOT NULL
    AND (SELECT private.landlord_owns_property(property_id))
    AND (
      unit_id IS NULL
      OR (SELECT private.landlord_owns_unit(unit_id))
    )
    AND submitted_by_tenant_id IS NULL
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

COMMENT ON TABLE public."MaintenanceRequests" IS
  'Work orders. SELECT: admin / submitter tenant / assigned staff / owning landlord. INSERT: admin, scoped tenant, or owning landlord (Open, unassigned). UPDATE: admin or assigned maintenance (landlords cannot edit). DELETE: admin.';

-- ── Storage: landlords may replace or delete only files they uploaded ──
-- Same as 20261114120000_maintenance_photos_storage_path_bind.sql, but the
-- landlord arm is split from maintenance and also requires
-- photo.uploaded_by_user_id = auth.uid().

DROP POLICY IF EXISTS maintenance_photos_storage_update ON storage.objects;
CREATE POLICY maintenance_photos_storage_update
  ON storage.objects
  FOR UPDATE
  TO authenticated
  USING (
    bucket_id = 'maintenance-photos'
    AND EXISTS (
      SELECT 1
      FROM public."MaintenanceRequestPhotos" AS photo
      WHERE photo.storage_path = name
        AND (
          (SELECT private.current_role()) = 'admin'::public.app_role
          OR (
            (SELECT private.current_role()) = 'maintenance'::public.app_role
            AND (SELECT private.can_upload_maintenance_photo(photo.maintenance_request_id))
          )
          OR (
            (SELECT private.current_role()) = 'landlord'::public.app_role
            AND photo.uploaded_by_user_id = (SELECT auth.uid())
            AND (SELECT private.can_upload_maintenance_photo(photo.maintenance_request_id))
          )
        )
    )
  )
  WITH CHECK (
    bucket_id = 'maintenance-photos'
    AND name ~ '^[0-9]+/[^/]+$'
    AND EXISTS (
      SELECT 1
      FROM public."MaintenanceRequestPhotos" AS photo
      WHERE photo.storage_path = name
        AND (
          (SELECT private.current_role()) = 'admin'::public.app_role
          OR (
            (SELECT private.current_role()) = 'maintenance'::public.app_role
            AND (SELECT private.can_upload_maintenance_photo(photo.maintenance_request_id))
          )
          OR (
            (SELECT private.current_role()) = 'landlord'::public.app_role
            AND photo.uploaded_by_user_id = (SELECT auth.uid())
            AND (SELECT private.can_upload_maintenance_photo(photo.maintenance_request_id))
          )
        )
    )
  );

DROP POLICY IF EXISTS maintenance_photos_storage_delete ON storage.objects;
CREATE POLICY maintenance_photos_storage_delete
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'maintenance-photos'
    AND EXISTS (
      SELECT 1
      FROM public."MaintenanceRequestPhotos" AS photo
      WHERE photo.storage_path = name
        AND (
          (SELECT private.current_role()) = 'admin'::public.app_role
          OR (
            (SELECT private.current_role()) IN (
              'tenant'::public.app_role,
              'landlord'::public.app_role
            )
            AND photo.uploaded_by_user_id = (SELECT auth.uid())
            AND (SELECT private.can_upload_maintenance_photo(photo.maintenance_request_id))
          )
          OR (
            (SELECT private.current_role()) = 'maintenance'::public.app_role
            AND (SELECT private.can_upload_maintenance_photo(photo.maintenance_request_id))
          )
        )
    )
  );
