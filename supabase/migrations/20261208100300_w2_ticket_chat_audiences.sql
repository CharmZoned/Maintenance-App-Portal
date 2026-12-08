-- Wave 2 / Agent 3: Ticket chat audiences on MaintenanceRequestComments.
-- audience NULL = legacy visibility mapping; when set, RLS filters by audience.

ALTER TABLE public."MaintenanceRequestComments"
  ADD COLUMN IF NOT EXISTS audience text;

ALTER TABLE public."MaintenanceRequestComments"
  DROP CONSTRAINT IF EXISTS maintenance_comments_audience_check;

ALTER TABLE public."MaintenanceRequestComments"
  ADD CONSTRAINT maintenance_comments_audience_check
  CHECK (
    audience IS NULL
    OR audience = ANY (ARRAY[
      'office'::text,
      'office_tenant'::text,
      'office_landlord'::text,
      'office_tenant_landlord'::text,
      'office_worker'::text,
      'office_all_ops'::text
    ])
  );

COMMENT ON COLUMN public."MaintenanceRequestComments".audience IS
  'Optional Ticket chat audience. NULL = legacy visibility (tenant_visible/internal). When set, RLS filters by role.';

CREATE OR REPLACE FUNCTION private.w2_can_see_comment_audience(p_audience text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT
    CASE
      WHEN p_audience IS NULL THEN true
      WHEN private.is_admin() THEN true
      WHEN private.current_role() = 'tenant'::public.app_role
        AND p_audience = ANY (ARRAY[
          'office_tenant'::text,
          'office_tenant_landlord'::text,
          'office_all_ops'::text
        ])
      THEN true
      WHEN private.current_role() = 'landlord'::public.app_role
        AND p_audience = ANY (ARRAY[
          'office_landlord'::text,
          'office_tenant_landlord'::text,
          'office_all_ops'::text
        ])
      THEN true
      WHEN private.current_role() = 'maintenance'::public.app_role
        AND p_audience = ANY (ARRAY[
          'office_worker'::text,
          'office_all_ops'::text
        ])
      THEN true
      ELSE false
    END
$function$;

COMMENT ON FUNCTION private.w2_can_see_comment_audience(text) IS
  'Audience ACL for Ticket chat: tenant/landlord/worker see their channels; admin sees all; NULL audience = legacy.';

REVOKE ALL ON FUNCTION private.w2_can_see_comment_audience(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION private.w2_can_see_comment_audience(text) TO authenticated, service_role;

-- Replace SELECT policy: keep W0 D6 for legacy rows (audience NULL); apply
-- Ticket chat audience ACL when audience is set. Landlords never see internal.
DROP POLICY IF EXISTS maintenance_comments_select ON public."MaintenanceRequestComments";
CREATE POLICY maintenance_comments_select
  ON public."MaintenanceRequestComments"
  FOR SELECT
  TO authenticated
  USING (
    (SELECT private.can_select_maintenance_request(maintenance_request_id))
    AND (
      (
        audience IS NOT NULL
        AND (SELECT private.w2_can_see_comment_audience(audience))
      )
      OR (
        audience IS NULL
        AND (
          visibility = 'tenant_visible'
          OR (SELECT private.current_role()) = 'admin'::public.app_role
          OR (
            visibility = 'internal'
            AND (SELECT private.current_role()) = 'maintenance'::public.app_role
            AND audience_staff_id = (SELECT private.current_staff_id())
          )
        )
      )
    )
  );

-- Non-admins cannot set audience on INSERT (must use mr_ticket_chat_send).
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
      audience IS NULL
      OR (SELECT private.is_admin())
    )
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

CREATE OR REPLACE FUNCTION private.w2_guard_comment_audience()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NEW.audience IS NOT NULL AND NOT private.is_admin() THEN
    RAISE EXCEPTION 'Only the office can set Ticket chat audiences'
      USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.w2_guard_comment_audience() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS trg_w2_guard_comment_audience ON public."MaintenanceRequestComments";
CREATE TRIGGER trg_w2_guard_comment_audience
  BEFORE INSERT OR UPDATE OF audience ON public."MaintenanceRequestComments"
  FOR EACH ROW
  EXECUTE FUNCTION private.w2_guard_comment_audience();

CREATE OR REPLACE FUNCTION public.mr_ticket_chat_send(
  p_request_id bigint,
  p_audience text,
  p_body text,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_hash text;
  v_cached jsonb;
  v_visibility text;
  v_id bigint;
  v_out jsonb;
BEGIN
  IF NOT private.is_admin() THEN
    RAISE EXCEPTION 'Only the office can send Ticket chat to a custom audience'
      USING ERRCODE = '42501';
  END IF;

  PERFORM set_config('lg.mr_flow', 'v2_ticket_chat', true);

  IF p_audience IS NULL OR p_audience NOT IN (
    'office', 'office_tenant', 'office_landlord', 'office_tenant_landlord',
    'office_worker', 'office_all_ops'
  ) THEN
    RAISE EXCEPTION 'Invalid audience' USING ERRCODE = '22023', HINT = 'p_audience';
  END IF;

  IF p_body IS NULL OR length(trim(p_body)) = 0 THEN
    RAISE EXCEPTION 'Message body is required' USING ERRCODE = '22023', HINT = 'p_body';
  END IF;

  IF NOT private.can_select_maintenance_request(p_request_id) THEN
    RAISE EXCEPTION 'not found' USING ERRCODE = 'P0002';
  END IF;

  v_hash := private.idem_request_hash(jsonb_build_object(
    'request_id', p_request_id,
    'audience', p_audience,
    'body', p_body
  ));
  v_cached := private.idem_lookup('mr_ticket_chat_send', p_idempotency_key, v_hash);
  IF v_cached IS NOT NULL THEN RETURN v_cached; END IF;

  v_visibility := CASE
    WHEN p_audience IN ('office_tenant', 'office_tenant_landlord', 'office_all_ops')
      THEN 'tenant_visible'
    ELSE 'internal'
  END;

  INSERT INTO public."MaintenanceRequestComments" (
    maintenance_request_id,
    author_user_id,
    author_role,
    body,
    visibility,
    audience
  ) VALUES (
    p_request_id,
    auth.uid(),
    'admin'::public.app_role,
    trim(p_body),
    v_visibility,
    p_audience
  )
  RETURNING id INTO v_id;

  v_out := jsonb_build_object(
    'comment_id', v_id,
    'request_id', p_request_id,
    'audience', p_audience,
    'visibility', v_visibility
  );
  RETURN private.idem_store('mr_ticket_chat_send', p_idempotency_key, v_hash, v_out);
END;
$function$;

COMMENT ON FUNCTION public.mr_ticket_chat_send(bigint, text, text, uuid) IS
  'Admin-only Ticket chat send with custom audience; maps to visibility + audience columns.';

REVOKE ALL ON FUNCTION public.mr_ticket_chat_send(bigint, text, text, uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.mr_ticket_chat_send(bigint, text, text, uuid) TO authenticated, service_role;
