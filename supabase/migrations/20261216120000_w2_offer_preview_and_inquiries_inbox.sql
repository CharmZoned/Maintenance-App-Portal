-- Wave 2 follow-up: technician offer preview, quote media for offered
-- technicians, and an office inquiries inbox.
--
-- 1. private.w2_offered_to_me(request): the signed-in, approved technician has
--    been offered this v2 ticket (workflow pointer or an open job offer), it is
--    still in submitted/reviewing, and nobody is assigned yet.
-- 2. public.list_my_offers(p_request_id): the technician's "Quote requests"
--    inbox and single-ticket preview. No tenant name or contact, no money.
-- 3. Offered technicians may read the ticket's photos and upload quote
--    photos/videos before assignment (extra permissive policies plus
--    can_upload_maintenance_photo). Existing policies are unchanged.
-- 4. public.inquiries: the office (admin) can read website inquiries and set
--    their status. No other role gains access.

-- ── 1. Offered-to-me helper ─────────────────────────────────────────────
CREATE OR REPLACE FUNCTION private.w2_offered_to_me(p_request_id bigint)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT (SELECT private.is_approved_worker())
     AND EXISTS (
       SELECT 1
       FROM public."MaintenanceRequests" AS request
       WHERE request.id = p_request_id
         AND request.workflow_version = 2
         AND request.work_stage IN ('submitted', 'reviewing')
         AND request.assigned_staff_id IS NULL
         AND (
           EXISTS (
             SELECT 1 FROM public."MaintenanceRequestWorkflow" AS workflow
             WHERE workflow.request_id = request.id
               AND workflow.offered_staff_id = (SELECT private.current_staff_id())
           )
           OR EXISTS (
             SELECT 1 FROM public."MaintenanceJobOffers" AS offer
             WHERE offer.request_id = request.id
               AND offer.staff_id = (SELECT private.current_staff_id())
               AND offer.status IN ('open', 'countered', 'info_requested')
           )
         )
     )
$function$;

REVOKE ALL ON FUNCTION private.w2_offered_to_me(bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION private.w2_offered_to_me(bigint) TO authenticated;

-- ── 2. Technician offer inbox / preview ────────────────────────────────
CREATE OR REPLACE FUNCTION public.list_my_offers(p_request_id bigint DEFAULT NULL)
RETURNS jsonb
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_out jsonb;
BEGIN
  IF auth.uid() IS NULL OR NOT private.is_approved_worker() THEN
    RAISE EXCEPTION 'Only technicians can list their offers' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(jsonb_agg(row_json ORDER BY created_at DESC), '[]'::jsonb)
  INTO v_out
  FROM (
    SELECT
      request.created_at,
      jsonb_build_object(
        'request_id', request.id,
        'request_number', request.request_number,
        'title', request.title,
        'description', request.description,
        'category', request.category,
        'priority', request.priority,
        'work_stage', request.work_stage,
        'row_version', request.row_version,
        'location', request.location,
        'permission_to_enter', request.permission_to_enter,
        'address', concat_ws(', ',
          property.street_address,
          CASE WHEN unit.unit_label IS NOT NULL THEN 'Unit ' || unit.unit_label END,
          property.city),
        'area_label', concat_ws(', ', property.city, property.state),
        'created_at', request.created_at,
        'my_action', private.w2_compute_actions(request, workflow, 'maintenance') -> 'my_action',
        'quote_status', CASE
          WHEN (private.w2_compute_actions(request, workflow, 'maintenance') ->> 'my_action') = 'submit_quote'
            THEN 'needed'
          ELSE 'sent'
        END
      ) AS row_json
    FROM public."MaintenanceRequests" AS request
    LEFT JOIN public."MaintenanceRequestWorkflow" AS workflow
      ON workflow.request_id = request.id
    LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
    LEFT JOIN public."Properties" AS property
      ON property.id = COALESCE(request.property_id, unit.property_id)
    WHERE (p_request_id IS NULL OR request.id = p_request_id)
      AND private.w2_offered_to_me(request.id)
  ) AS offers;

  RETURN v_out;
END;
$function$;

REVOKE ALL ON FUNCTION public.list_my_offers(bigint) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.list_my_offers(bigint) TO authenticated;

-- ── 3. Quote media for offered technicians ─────────────────────────────
-- Upload: add the offered technician to the existing upload rule.
CREATE OR REPLACE FUNCTION private.can_upload_maintenance_photo(target_request bigint)
RETURNS boolean
LANGUAGE sql
STABLE SECURITY DEFINER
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
        OR (SELECT private.w2_offered_to_me(target_request))
      )
  );
$function$;

-- Read: an offered technician sees the ticket's photos (extra permissive
-- policies; the existing select policies are left as they are).
DROP POLICY IF EXISTS maintenance_photos_select_offered ON public."MaintenanceRequestPhotos";
CREATE POLICY maintenance_photos_select_offered
  ON public."MaintenanceRequestPhotos"
  FOR SELECT TO authenticated
  USING ((SELECT private.w2_offered_to_me("MaintenanceRequestPhotos".maintenance_request_id)));

DROP POLICY IF EXISTS maintenance_photos_storage_select_offered ON storage.objects;
CREATE POLICY maintenance_photos_storage_select_offered
  ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'maintenance-photos'
    AND name ~ '^[0-9]+/[^/]+$'
    AND (SELECT private.w2_offered_to_me(split_part(name, '/', 1)::bigint))
  );

-- ── 4. Office inquiries inbox ───────────────────────────────────────────
GRANT SELECT ON public.inquiries TO authenticated;
GRANT UPDATE (status) ON public.inquiries TO authenticated;

DROP POLICY IF EXISTS inquiries_admin_select ON public.inquiries;
CREATE POLICY inquiries_admin_select
  ON public.inquiries
  FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()));

DROP POLICY IF EXISTS inquiries_admin_update_status ON public.inquiries;
CREATE POLICY inquiries_admin_update_status
  ON public.inquiries
  FOR UPDATE TO authenticated
  USING ((SELECT private.is_admin()))
  WITH CHECK (
    (SELECT private.is_admin())
    AND status IN ('new', 'contacted', 'closed', 'spam')
  );
