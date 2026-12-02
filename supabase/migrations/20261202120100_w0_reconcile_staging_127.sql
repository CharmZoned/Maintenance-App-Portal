-- Reconcile Wave 0 with staging #127 (landlord follow-ups):
--   20261202100000_landlord_request_reporter_and_guards.sql
--   20261202120000_tenant_sees_landlord_requests.sql
--
-- Those files sort after the W0 files that define the same objects, so without this
-- file they would silently drop W0 behaviour. Each object below is re-created as the
-- union of both sides; nothing either side intended is removed.
--
-- 1. maintenance_photos_delete (photo rows)
--    W0 (#128 review, 20261201235950): the tenant uploader cannot delete a photo row
--      once the request is Closed (private.maintenance_request_is_closed); admin always can.
--    #127 (20261202100000): a landlord uploader may delete their own photo row while
--      private.can_upload_maintenance_photo holds (their own Open, unassigned request).
--    Union: admin; tenant OR landlord uploader while can_upload_maintenance_photo holds
--    AND the request is not Closed; the failed-upload branch (20261124120000) unchanged.
--    For landlords the Closed check never bites (can_upload already requires Open), it
--    is there so the freeze reads as one rule for every non-admin.
--    The storage policies (maintenance_photos_storage_*, W0 20261201120000 /
--    20261201130000 / 20261201235950) are not touched by #127 and stay as W0 wrote them.
--
-- 2. private.can_select_maintenance_request and maintenance_requests_select
--    W0 D5 (20261201120400): landlord ownership goes through the single rule
--      private.landlord_owns_request_location(unit_id, property_id).
--    #127 (20261202120000): the current tenant of a unit also reads landlord-filed
--      requests on that unit (submitted_by_landlord_id IS NOT NULL), view only.
--    #127's bodies already meant the same landlord rule (landlord_owns_request, and
--      landlord_owns_unit / landlord_owns_property in the policy), so behaviour does not
--      change here; they are restated so D5's single helper is the one definition again.
--    The W2 offer-preview branch on the select policy is added by W2 on top of this.
--
-- Not redefined (no overlap, or #127's definition already is the union):
--   * private.can_upload_maintenance_photo (#127): W0 never redefined it.
--   * maintenance_comments_insert / office_messages_insert (#127): W0 never redefined
--     them. W0 D6 scopes internal comments in maintenance_comments_select
--     (20261201120500), which still reads can_select_maintenance_request, so a unit
--     tenant who can now read a landlord-filed request sees its tenant_visible
--     comments only, never internal ones.
--   * private.protect_submitted_by_landlord + its trigger (#127): a separate BEFORE
--     UPDATE trigger that sits alongside private.protect_maintenance_request; W0's
--     Closed freeze compares whole rows, so it covers the new column too.

-- ── 1. Photo rows ───────────────────────────────────────────────────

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
      AND NOT (SELECT private.maintenance_request_is_closed("MaintenanceRequestPhotos".maintenance_request_id))
    )
    OR (
      -- Failed upload: the row was written but the file never arrived.
      uploaded_by_user_id = (SELECT auth.uid())
      AND (SELECT private.can_upload_maintenance_photo("MaintenanceRequestPhotos".maintenance_request_id))
      AND NOT private.maintenance_photo_stored("MaintenanceRequestPhotos".storage_path)
    )
  );

-- ── 2. Who reads a request ──────────────────────────────────────────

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
        OR private.landlord_owns_request_location(request.unit_id, request.property_id)
      )
  );
$function$;

COMMENT ON FUNCTION private.can_select_maintenance_request(bigint) IS
  'True when caller may read the request: admin, reporting tenant, the unit''s current tenant for landlord-filed unit requests (#127), assigned staff, or owning landlord (unit or property-level, W0 D5). Base read rule for photos, comments, history and thread reads.';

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
    OR (SELECT private.landlord_owns_request_location("MaintenanceRequests".unit_id, "MaintenanceRequests".property_id))
    OR (
      status = 'Open'
      AND offered_at IS NOT NULL
      AND assigned_staff_id IS NULL
      AND (SELECT private.job_available_to_me("MaintenanceRequests".id))
    )
  );

NOTIFY pgrst, 'reload schema';
