-- Wave 0 / D5: landlords own property-level maintenance requests too.
--
-- A request names a unit, or only a property (maintenance_requests_unit_or_property:
-- common areas, the roof, the yard). Landlord ownership of a request was
-- resolved through private.landlord_owns_unit(unit_id) only, and
-- landlord_owns_unit(NULL) is false, so the owning landlord could not see a
-- property-level request, its photos, its messages, its history or its price.
--
-- New single rule, private.landlord_owns_request_location(unit_id, property_id):
--   * unit_id set:  the landlord owns the unit's property (landlord_owns_unit,
--                   unchanged);
--   * unit_id NULL: the landlord owns property_id (Properties.landlord_id).
-- Both go through private.current_landlord_id(), which requires an approved
-- landlord login (role = landlord, account_status = approved).
--
-- Every request-ownership check for landlords now uses it:
--   * maintenance_requests_select (request rows);
--   * private.can_select_maintenance_request, which drives photos (rows and
--     storage files), comments (read, and the landlord tenant_visible comment
--     insert from 20261130120000), status history, staff-notes and thread-read
--     rows;
--   * private.landlord_owns_request, which drives the landlord price table.
-- Writes stay as they were: landlords remain read-only on requests
-- (can_update_maintenance_request has no landlord branch).

CREATE OR REPLACE FUNCTION private.landlord_owns_request_location(
  target_unit bigint,
  target_property bigint
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN target_unit IS NOT NULL THEN (SELECT private.landlord_owns_unit(target_unit))
    WHEN target_property IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public."Properties" AS property
      WHERE property.id = target_property
        AND property.landlord_id = (SELECT private.current_landlord_id())
    )
  END
$function$;

COMMENT ON FUNCTION private.landlord_owns_request_location(bigint, bigint) IS
  'True when an approved landlord owns a request at this location: the unit''s property, or (unit NULL) the property itself.';

REVOKE ALL ON FUNCTION private.landlord_owns_request_location(bigint, bigint) FROM public, anon;
GRANT EXECUTE ON FUNCTION private.landlord_owns_request_location(bigint, bigint) TO authenticated, service_role;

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
      AND private.landlord_owns_request_location(request.unit_id, request.property_id)
  )
$function$;

COMMENT ON FUNCTION private.landlord_owns_request(bigint) IS
  'True when an approved landlord owns the request (through its unit, or its property when it has no unit).';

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
        OR private.landlord_owns_request_location(request.unit_id, request.property_id)
      )
  );
$function$;

COMMENT ON FUNCTION private.can_select_maintenance_request(bigint) IS
  'Admin, submitting tenant, assigned staff, or owning landlord (unit or property-level). Base read rule for photos, comments, history and thread reads.';

DROP POLICY IF EXISTS maintenance_requests_select ON public."MaintenanceRequests";
CREATE POLICY maintenance_requests_select ON public."MaintenanceRequests"
  FOR SELECT TO authenticated
  USING (
    ((SELECT private.current_role()) = 'admin'::public.app_role)
    OR (submitted_by_tenant_id = (SELECT private.current_tenant_id()))
    OR (assigned_staff_id = (SELECT private.current_staff_id()))
    OR (SELECT private.landlord_owns_request_location("MaintenanceRequests".unit_id, "MaintenanceRequests".property_id))
    OR (
      status = 'Open'
      AND offered_at IS NOT NULL
      AND assigned_staff_id IS NULL
      AND (SELECT private.job_available_to_me("MaintenanceRequests".id))
    )
  );
