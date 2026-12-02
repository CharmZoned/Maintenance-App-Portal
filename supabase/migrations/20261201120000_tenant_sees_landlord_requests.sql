-- Landlord wave A3 (delta on top of staging through 20261130190000):
--   * Current unit tenant sees landlord-filed unit requests, view only (D3).
--   * Tenant write paths (comments, office request_id) require tenant_reported_request.
--   * Preserves 20261130120000's landlord tenant_visible comment insert branch.
--   * Closes Landlords SELECT to tenants; exposes reporter display name only via
--     public.list_request_reporter_names().

-- ── Helpers ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.tenant_reported_request(target_request bigint)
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
      AND request.submitted_by_tenant_id = (SELECT private.current_tenant_id())
  )
$function$;

COMMENT ON FUNCTION private.tenant_reported_request(bigint) IS
  'True when the calling approved tenant submitted this request (submitted_by_tenant_id = current_tenant_id()).';

REVOKE ALL ON FUNCTION private.tenant_reported_request(bigint) FROM public, anon;
GRANT EXECUTE ON FUNCTION private.tenant_reported_request(bigint) TO authenticated, service_role;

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
        OR (
          request.submitted_by_landlord_id IS NOT NULL
          AND request.unit_id = (SELECT private.current_tenant_unit_id())
        )
        OR request.assigned_staff_id = (SELECT private.current_staff_id())
        OR (SELECT private.landlord_owns_request(target_request))
      )
  );
$function$;

COMMENT ON FUNCTION private.can_select_maintenance_request(bigint) IS
  'True when caller may read the request: admin, reporting tenant, unit tenant for landlord-filed unit requests, assigned staff, or owning landlord.';

CREATE OR REPLACE FUNCTION private.tenant_can_see_staff(target_staff bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public."MaintenanceRequests" AS request
    WHERE request.assigned_staff_id = target_staff
      AND (
        request.submitted_by_tenant_id = (SELECT private.current_tenant_id())
        OR (
          request.submitted_by_landlord_id IS NOT NULL
          AND request.unit_id = (SELECT private.current_tenant_unit_id())
        )
      )
  )
$function$;

COMMENT ON FUNCTION private.tenant_can_see_staff(bigint) IS
  'True when an approved tenant can see a work order assigned to that staff: one they submitted, or a landlord-filed one on their current unit.';

-- ── Who reads a request ─────────────────────────────────────────────

DROP POLICY IF EXISTS maintenance_requests_select ON public."MaintenanceRequests";
CREATE POLICY maintenance_requests_select ON public."MaintenanceRequests"
  FOR SELECT TO authenticated
  USING (
    ((SELECT private.current_role()) = 'admin'::public.app_role)
    OR (submitted_by_tenant_id = (SELECT private.current_tenant_id()))
    OR (
      submitted_by_landlord_id IS NOT NULL
      AND unit_id = (SELECT private.current_tenant_unit_id())
    )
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

COMMENT ON TABLE public."MaintenanceRequests" IS
  'Work orders. SELECT: admin / submitter tenant / the unit''s current tenant for landlord-filed unit requests / assigned staff / owning landlord (unit, or property for common-area rows) / pooled-job workers. INSERT: admin, scoped tenant, or owning landlord (fresh Open rows only). UPDATE: admin or assigned maintenance (landlords and tenants read-only; cannot close). DELETE: admin.';

-- ── Tenant writes stay with the reporter; landlords keep tenant_visible comments ──

DROP POLICY IF EXISTS maintenance_comments_insert ON public."MaintenanceRequestComments";
CREATE POLICY maintenance_comments_insert ON public."MaintenanceRequestComments"
  FOR INSERT TO authenticated
  WITH CHECK (
    (visibility = ANY (ARRAY['tenant_visible'::text, 'internal'::text]))
    AND (author_user_id = (SELECT auth.uid()))
    AND NOT (author_role IS DISTINCT FROM (SELECT private.current_role()))
    AND NOT (author_staff_id IS DISTINCT FROM (SELECT private.current_staff_id()))
    AND NOT (author_tenant_id IS DISTINCT FROM (SELECT private.current_tenant_id()))
    AND (
      (SELECT private.can_update_maintenance_request("MaintenanceRequestComments".maintenance_request_id))
      OR (
        ((SELECT private.current_role()) = 'tenant'::public.app_role)
        AND (visibility = 'tenant_visible'::text)
        AND (SELECT private.tenant_reported_request("MaintenanceRequestComments".maintenance_request_id))
      )
      OR (
        ((SELECT private.current_role()) = 'landlord'::public.app_role)
        AND (visibility = 'tenant_visible'::text)
        AND (SELECT private.can_select_maintenance_request("MaintenanceRequestComments".maintenance_request_id))
      )
    )
  );

DROP POLICY IF EXISTS office_messages_insert ON public."OfficeMessages";
CREATE POLICY office_messages_insert ON public."OfficeMessages"
  FOR INSERT TO authenticated
  WITH CHECK (
    author_user_id = (SELECT auth.uid())
    AND NOT (author_role IS DISTINCT FROM (SELECT private.current_role()))
    AND (
      (
        (SELECT private.is_admin())
        AND (SELECT private.is_office_thread_user(thread_user_id))
      )
      OR (
        (SELECT private.current_role()) <> 'admin'::public.app_role
        AND thread_user_id = (SELECT auth.uid())
      )
    )
    AND (
      request_id IS NULL
      OR (SELECT private.is_admin())
      OR (
        (SELECT private.can_select_maintenance_request(request_id))
        AND (
          (SELECT private.current_role()) IS DISTINCT FROM 'tenant'::public.app_role
          OR (SELECT private.tenant_reported_request(request_id))
        )
      )
    )
  );

-- ── Landlord contact record: closed to tenants ──────────────────────

DROP POLICY IF EXISTS landlords_select ON public."Landlords";
CREATE POLICY landlords_select ON public."Landlords"
  FOR SELECT TO authenticated
  USING (
    ((SELECT private.current_role()) = 'admin'::public.app_role)
    OR (id = (SELECT private.current_landlord_id()))
  );

COMMENT ON FUNCTION private.tenant_can_see_landlord(bigint) IS
  'Unused since 20261201120000: tenants no longer read Landlords rows. Reporter names come from public.list_request_reporter_names().';

-- ── "Reported by <landlord name>" ───────────────────────────────────

CREATE OR REPLACE FUNCTION public.list_request_reporter_names(p_request_ids bigint[])
RETURNS TABLE (request_id bigint, landlord_name text)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT
    request.id AS request_id,
    COALESCE(
      NULLIF(btrim(landlord.company_name), ''),
      NULLIF(btrim(concat_ws(' ', btrim(landlord.first_name), btrim(landlord.last_name))), '')
    ) AS landlord_name
  FROM public."MaintenanceRequests" AS request
  JOIN public."Landlords" AS landlord ON landlord.id = request.submitted_by_landlord_id
  WHERE request.id = ANY (COALESCE(p_request_ids, ARRAY[]::bigint[]))
    AND (SELECT private.current_role()) IS NOT NULL
    AND private.can_select_maintenance_request(request.id)
$function$;

COMMENT ON FUNCTION public.list_request_reporter_names(bigint[]) IS
  'Display name of the landlord who filed each given request, for requests the caller can see. Name only; never email, phone or notes.';

REVOKE ALL ON FUNCTION public.list_request_reporter_names(bigint[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.list_request_reporter_names(bigint[]) TO authenticated, service_role;

NOTIFY pgrst, 'reload schema';
