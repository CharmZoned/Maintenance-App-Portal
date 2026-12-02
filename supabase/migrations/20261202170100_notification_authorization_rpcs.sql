-- Notification authorization helpers, preference/device RPCs, activity RLS,
-- and service-role delivery claim/ack. Capture/fanout is the next migration.
--
-- Privileged helpers take an explicit user id (never auth.uid() under
-- service_role). RLS-facing helpers wrap those with auth.uid().

-- ── Explicit-user identity ──────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.notification_user_role(p_user_id uuid)
RETURNS public.app_role
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT role
  FROM public.user_roles
  WHERE user_id = p_user_id
    AND account_status = 'approved'
$function$;

COMMENT ON FUNCTION private.notification_user_role(uuid) IS
  'Approved app role for a user id, or null. Does not use auth.uid().';

REVOKE ALL ON FUNCTION private.notification_user_role(uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_user_tenant_id(p_user_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT tenant_id
  FROM public.user_roles
  WHERE user_id = p_user_id
    AND role = 'tenant'::public.app_role
    AND account_status = 'approved'
$function$;

REVOKE ALL ON FUNCTION private.notification_user_tenant_id(uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_user_staff_id(p_user_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT staff_id
  FROM public.user_roles
  WHERE user_id = p_user_id
    AND role = 'maintenance'::public.app_role
    AND account_status = 'approved'
$function$;

REVOKE ALL ON FUNCTION private.notification_user_staff_id(uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_user_landlord_id(p_user_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT landlord_id
  FROM public.user_roles
  WHERE user_id = p_user_id
    AND role = 'landlord'::public.app_role
    AND account_status = 'approved'
$function$;

REVOKE ALL ON FUNCTION private.notification_user_landlord_id(uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_user_tenant_unit_id(p_user_id uuid)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT tenant.unit_id
  FROM public.user_roles AS ur
  JOIN public."Tenants" AS tenant ON tenant.id = ur.tenant_id
  WHERE ur.user_id = p_user_id
    AND ur.role = 'tenant'::public.app_role
    AND ur.account_status = 'approved'
$function$;

REVOKE ALL ON FUNCTION private.notification_user_tenant_unit_id(uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_worker_is_active(p_user_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.user_roles AS ur
    JOIN public."Staff" AS staff ON staff.id = ur.staff_id
    WHERE ur.user_id = p_user_id
      AND ur.role = 'maintenance'::public.app_role
      AND ur.account_status = 'approved'
      AND staff.active
  );
$function$;

REVOKE ALL ON FUNCTION private.notification_worker_is_active(uuid) FROM public, anon, authenticated;

-- ── Request authorization for an explicit user ──────────────────────

CREATE OR REPLACE FUNCTION private.notification_user_owns_request_location(
  p_user_id uuid,
  p_unit_id bigint,
  p_property_id bigint
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN p_unit_id IS NOT NULL THEN EXISTS (
      SELECT 1
      FROM public."Units" AS unit
      JOIN public."Properties" AS property ON property.id = unit.property_id
      WHERE unit.id = p_unit_id
        AND property.landlord_id = private.notification_user_landlord_id(p_user_id)
    )
    WHEN p_property_id IS NULL THEN false
    ELSE EXISTS (
      SELECT 1
      FROM public."Properties" AS property
      WHERE property.id = p_property_id
        AND property.landlord_id = private.notification_user_landlord_id(p_user_id)
    )
  END;
$function$;

REVOKE ALL ON FUNCTION private.notification_user_owns_request_location(uuid, bigint, bigint)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_user_can_see_request(
  p_user_id uuid,
  p_request_id bigint
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public."MaintenanceRequests" AS request
    WHERE request.id = p_request_id
      AND (
        private.notification_user_role(p_user_id) = 'admin'::public.app_role
        OR request.submitted_by_tenant_id = private.notification_user_tenant_id(p_user_id)
        OR (
          request.submitted_by_landlord_id IS NOT NULL
          AND request.unit_id = private.notification_user_tenant_unit_id(p_user_id)
        )
        OR request.assigned_staff_id = private.notification_user_staff_id(p_user_id)
        OR private.notification_user_owns_request_location(
          p_user_id, request.unit_id, request.property_id
        )
      )
  );
$function$;

COMMENT ON FUNCTION private.notification_user_can_see_request(uuid, bigint) IS
  'Reproduces can_select_maintenance_request for an explicit user. Service workers must pass the recipient id, not rely on auth.uid().';

REVOKE ALL ON FUNCTION private.notification_user_can_see_request(uuid, bigint)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_activity_row_visible(p_event_id uuid)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_request bigint;
  v_type text;
  v_uid uuid;
BEGIN
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL THEN
    RETURN false;
  END IF;
  SELECT request_id, event_type INTO v_request, v_type
  FROM private.notification_events
  WHERE id = p_event_id;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  IF v_type = 'system.test' THEN
    RETURN private.notification_user_role(v_uid) IS NOT NULL;
  END IF;
  IF v_request IS NULL THEN
    RETURN false;
  END IF;
  RETURN private.notification_user_can_see_request(v_uid, v_request);
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_activity_row_visible(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION private.notification_activity_row_visible(uuid) TO authenticated, service_role;

DROP POLICY IF EXISTS notification_activity_select ON public."NotificationActivity";
CREATE POLICY notification_activity_select ON public."NotificationActivity"
  FOR SELECT TO authenticated
  USING (
    recipient_user_id = (SELECT auth.uid())
    AND (SELECT private.current_role()) IS NOT NULL
    AND (SELECT private.notification_activity_row_visible(event_id))
  );

-- ── Preferences ─────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.notification_category_event_types(p_category text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT CASE p_category
    WHEN 'request_updates' THEN ARRAY[
      'request.assigned', 'visit.scheduled', 'visit.rescheduled',
      'work.started', 'work.completed', 'request.reopened', 'request.released'
    ]::text[]
    WHEN 'new_messages' THEN ARRAY[
      'office.message', 'request.message',
      'chat.office_message', 'chat.request_comment'
    ]::text[]
    WHEN 'new_requests' THEN ARRAY['request.created', 'request.urgent']::text[]
    WHEN 'documents' THEN ARRAY['document.uploaded', 'document.reviewed']::text[]
    WHEN 'payments' THEN ARRAY['payment.succeeded', 'payment.failed', 'payment.receipt_ready']::text[]
    ELSE NULL
  END;
$function$;

REVOKE ALL ON FUNCTION private.notification_category_event_types(text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_preference_enabled(
  p_user_id uuid,
  p_event_type text,
  p_channel text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT COALESCE(
    (
      SELECT pref.enabled
      FROM public."NotificationPreferences" AS pref
      WHERE pref.user_id = p_user_id
        AND pref.channel = p_channel
        AND (
          pref.event_type = p_event_type
          OR (p_event_type = 'office.message' AND pref.event_type = 'chat.office_message')
          OR (p_event_type = 'chat.office_message' AND pref.event_type = 'office.message')
          OR (p_event_type = 'request.message' AND pref.event_type = 'chat.request_comment')
          OR (p_event_type = 'chat.request_comment' AND pref.event_type = 'request.message')
        )
      ORDER BY
        CASE WHEN pref.event_type = p_event_type THEN 0 ELSE 1 END,
        pref.enabled DESC
      LIMIT 1
    ),
    false
  );
$function$;

COMMENT ON FUNCTION private.notification_preference_enabled(uuid, text, text) IS
  'Email/push gate. Missing row is false. office.message aliases chat.office_message; request.message aliases chat.request_comment.';

REVOKE ALL ON FUNCTION private.notification_preference_enabled(uuid, text, text)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.list_notification_preferences()
RETURNS TABLE (event_type text, channel text, enabled boolean, updated_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT types.event_type,
         channels.channel,
         COALESCE(prefs.enabled, false) AS enabled,
         prefs.updated_at
  FROM unnest(private.notification_event_types()) AS types(event_type)
  CROSS JOIN unnest(private.notification_channels()) AS channels(channel)
  LEFT JOIN public."NotificationPreferences" AS prefs
    ON prefs.user_id = (SELECT auth.uid())
   AND prefs.event_type = types.event_type
   AND prefs.channel = channels.channel
  WHERE (SELECT private.current_role()) IS NOT NULL
    AND (SELECT auth.uid()) IS NOT NULL;
$function$;

COMMENT ON FUNCTION public.list_notification_preferences() IS
  'Own preferences with missing rows coalesced to disabled. Authenticated, approved accounts only.';

REVOKE ALL ON FUNCTION public.list_notification_preferences() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.list_notification_preferences() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_notification_preference(
  p_event_type text,
  p_channel text,
  p_enabled boolean
)
RETURNS public."NotificationPreferences"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_row public."NotificationPreferences";
BEGIN
  IF (SELECT auth.uid()) IS NULL OR (SELECT private.current_role()) IS NULL THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_event_type IS NULL OR NOT (p_event_type = ANY (private.notification_event_types())) THEN
    RAISE EXCEPTION 'Unknown notification event' USING ERRCODE = '22023';
  END IF;
  IF p_channel IS NULL OR NOT (p_channel = ANY (private.notification_channels())) THEN
    RAISE EXCEPTION 'Unknown notification channel' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public."NotificationPreferences" (user_id, event_type, channel, enabled, updated_at)
  VALUES ((SELECT auth.uid()), p_event_type, p_channel, COALESCE(p_enabled, false), now())
  ON CONFLICT (user_id, event_type, channel)
  DO UPDATE SET enabled = EXCLUDED.enabled, updated_at = now()
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$function$;

REVOKE ALL ON FUNCTION public.set_notification_preference(text, text, boolean) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_notification_preference(text, text, boolean)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.set_notification_preference_category(
  p_category text,
  p_channel text,
  p_enabled boolean
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_types text[];
  v_type text;
  v_count integer := 0;
BEGIN
  v_types := private.notification_category_event_types(p_category);
  IF v_types IS NULL THEN
    RAISE EXCEPTION 'Unknown notification category' USING ERRCODE = '22023';
  END IF;
  FOREACH v_type IN ARRAY v_types LOOP
    PERFORM public.set_notification_preference(v_type, p_channel, p_enabled);
    v_count := v_count + 1;
  END LOOP;
  RETURN v_count;
END;
$function$;

COMMENT ON FUNCTION public.set_notification_preference_category(text, text, boolean) IS
  'Maps Account categories (request_updates, new_messages, new_requests, documents, payments) onto event types.';

REVOKE ALL ON FUNCTION public.set_notification_preference_category(text, text, boolean)
  FROM public, anon;
GRANT EXECUTE ON FUNCTION public.set_notification_preference_category(text, text, boolean)
  TO authenticated, service_role;

-- ── Channel kill switches ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.notification_channel_mode(p_channel text)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT mode FROM private.notification_channel_config WHERE channel = p_channel
$function$;

REVOKE ALL ON FUNCTION private.notification_channel_mode(text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_channel_allows_user(
  p_channel text,
  p_user_id uuid
)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_cfg private.notification_channel_config;
BEGIN
  SELECT * INTO v_cfg FROM private.notification_channel_config WHERE channel = p_channel;
  IF NOT FOUND THEN
    RETURN 'channel_disabled';
  END IF;
  IF v_cfg.mode = 'off' THEN
    RETURN 'channel_disabled';
  END IF;
  IF v_cfg.mode = 'capture' THEN
    RETURN 'capture';
  END IF;
  IF v_cfg.mode = 'allowlist' THEN
    IF p_user_id = ANY (v_cfg.allowlist_user_ids) THEN
      RETURN NULL;
    END IF;
    RETURN 'not_allowlisted';
  END IF;
  IF v_cfg.mode = 'live' THEN
    RETURN NULL;
  END IF;
  RETURN 'channel_disabled';
END;
$function$;

COMMENT ON FUNCTION private.notification_channel_allows_user(text, uuid) IS
  'Send-time kill switch. NULL = may send; capture = record without provider send; other text = skip reason.';

REVOKE ALL ON FUNCTION private.notification_channel_allows_user(text, uuid)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.notification_channel_modes()
RETURNS TABLE (channel text, mode text, updated_at timestamptz)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT cfg.channel, cfg.mode, cfg.updated_at
  FROM private.notification_channel_config AS cfg
  WHERE current_setting('role', true) = 'service_role'
$function$;

COMMENT ON FUNCTION public.notification_channel_modes() IS
  'Dispatcher/ops: current email/push modes. service_role only. Does not return allowlisted user ids.';

REVOKE ALL ON FUNCTION public.notification_channel_modes() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_channel_modes() TO service_role;

-- ── Push endpoint validation + device RPCs ──────────────────────────

CREATE OR REPLACE FUNCTION private.notification_push_endpoint_allowed(p_endpoint text)
RETURNS boolean
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $function$
DECLARE
  v_host text;
BEGIN
  IF p_endpoint IS NULL OR p_endpoint !~ '^https://' THEN
    RETURN false;
  END IF;
  IF position('@' IN p_endpoint) > 0 THEN
    RETURN false;
  END IF;
  v_host := lower(substring(p_endpoint FROM '^https://([^/?:]+)'));
  IF v_host IS NULL OR v_host = '' THEN
    RETURN false;
  END IF;
  IF v_host IN ('localhost', '127.0.0.1', '::1', '[::1]') THEN
    RETURN false;
  END IF;
  IF v_host ~ '^[0-9.]+$' THEN
    RETURN false;
  END IF;
  IF v_host ~ '^\[?[0-9a-f:]+\]?$' THEN
    RETURN false;
  END IF;
  IF v_host IN (
    'fcm.googleapis.com',
    'fcmregistrations.googleapis.com',
    'android.googleapis.com',
    'updates.push.services.mozilla.com',
    'web.push.apple.com'
  ) THEN
    RETURN true;
  END IF;
  IF v_host LIKE '%.push.apple.com'
     OR v_host LIKE '%.notify.windows.com'
     OR v_host LIKE '%.push.services.mozilla.com' THEN
    RETURN true;
  END IF;
  RETURN false;
END;
$function$;

COMMENT ON FUNCTION private.notification_push_endpoint_allowed(text) IS
  'Rejects http, credentials-in-URL, loopback, raw IPs, and unknown hosts so the sender cannot become an arbitrary proxy.';

REVOKE ALL ON FUNCTION private.notification_push_endpoint_allowed(text)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.register_push_subscription(
  p_endpoint text,
  p_p256dh text,
  p_auth text,
  p_vapid_key_version text,
  p_device_label text DEFAULT NULL,
  p_user_agent text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid;
  v_id uuid;
  v_existing private.push_subscriptions;
  v_label text;
BEGIN
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL OR (SELECT private.current_role()) IS NULL THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF NOT private.notification_push_endpoint_allowed(p_endpoint) THEN
    RAISE EXCEPTION 'This push endpoint is not allowed' USING ERRCODE = '22023';
  END IF;
  IF p_p256dh IS NULL OR btrim(p_p256dh) = '' OR p_auth IS NULL OR btrim(p_auth) = '' THEN
    RAISE EXCEPTION 'Push subscription keys are required' USING ERRCODE = '22023';
  END IF;
  IF p_vapid_key_version IS NULL OR btrim(p_vapid_key_version) = '' THEN
    RAISE EXCEPTION 'VAPID key version is required' USING ERRCODE = '22023';
  END IF;
  v_label := NULLIF(btrim(COALESCE(p_device_label, '')), '');
  IF v_label IS NOT NULL AND char_length(v_label) > 80 THEN
    RAISE EXCEPTION 'Device label is too long' USING ERRCODE = '22023';
  END IF;

  SELECT * INTO v_existing
  FROM private.push_subscriptions
  WHERE endpoint = p_endpoint
    AND revoked_at IS NULL
    AND expired_at IS NULL
  FOR UPDATE;

  IF FOUND THEN
    IF v_existing.user_id IS DISTINCT FROM v_uid THEN
      RAISE EXCEPTION 'This device is already registered to another account' USING ERRCODE = '42501';
    END IF;
    UPDATE private.push_subscriptions
    SET p256dh = btrim(p_p256dh),
        auth_secret = btrim(p_auth),
        vapid_key_version = btrim(p_vapid_key_version),
        device_label = v_label,
        user_agent = NULLIF(btrim(COALESCE(p_user_agent, '')), ''),
        updated_at = now(),
        revoked_at = NULL,
        expired_at = NULL
    WHERE id = v_existing.id
    RETURNING id INTO v_id;
    RETURN v_id;
  END IF;

  INSERT INTO private.push_subscriptions (
    user_id, endpoint, p256dh, auth_secret, vapid_key_version, device_label, user_agent
  ) VALUES (
    v_uid, p_endpoint, btrim(p_p256dh), btrim(p_auth), btrim(p_vapid_key_version),
    v_label, NULLIF(btrim(COALESCE(p_user_agent, '')), '')
  )
  RETURNING id INTO v_id;
  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION public.register_push_subscription(text, text, text, text, text, text)
  FROM public, anon;
GRANT EXECUTE ON FUNCTION public.register_push_subscription(text, text, text, text, text, text)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.revoke_push_subscription(p_subscription_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid;
BEGIN
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL OR (SELECT private.current_role()) IS NULL THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE private.push_subscriptions
  SET revoked_at = COALESCE(revoked_at, now()),
      revoked_reason = COALESCE(revoked_reason, 'user'),
      updated_at = now()
  WHERE id = p_subscription_id
    AND user_id = v_uid
    AND revoked_at IS NULL;
  RETURN FOUND;
END;
$function$;

REVOKE ALL ON FUNCTION public.revoke_push_subscription(uuid) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.revoke_push_subscription(uuid) TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.revoke_push_subscription_by_endpoint(p_endpoint text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid;
BEGIN
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  UPDATE private.push_subscriptions
  SET revoked_at = COALESCE(revoked_at, now()),
      revoked_reason = COALESCE(revoked_reason, 'user'),
      updated_at = now()
  WHERE endpoint = p_endpoint
    AND user_id = v_uid
    AND revoked_at IS NULL;
  RETURN FOUND;
END;
$function$;

COMMENT ON FUNCTION public.revoke_push_subscription_by_endpoint(text) IS
  'Logout/account-switch cleanup. Owner is always auth.uid(); callers cannot name another user.';

REVOKE ALL ON FUNCTION public.revoke_push_subscription_by_endpoint(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.revoke_push_subscription_by_endpoint(text)
  TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.list_push_devices()
RETURNS TABLE (
  id uuid,
  device_label text,
  user_agent text,
  vapid_key_version text,
  created_at timestamptz,
  updated_at timestamptz,
  revoked_at timestamptz
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT sub.id,
         sub.device_label,
         sub.user_agent,
         sub.vapid_key_version,
         sub.created_at,
         sub.updated_at,
         sub.revoked_at
  FROM private.push_subscriptions AS sub
  WHERE sub.user_id = (SELECT auth.uid())
    AND (SELECT private.current_role()) IS NOT NULL
    AND sub.expired_at IS NULL
  ORDER BY sub.created_at DESC;
$function$;

COMMENT ON FUNCTION public.list_push_devices() IS
  'Metadata-only device list. Never returns endpoints or encryption keys.';

REVOKE ALL ON FUNCTION public.list_push_devices() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.list_push_devices() TO authenticated, service_role;

-- ── Delivery claim / ack (service_role only) ────────────────────────

CREATE OR REPLACE FUNCTION private.notification_require_service_role()
RETURNS void
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
BEGIN
  IF current_setting('role', true) IS DISTINCT FROM 'service_role' THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_require_service_role() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_next_attempt_at(p_attempts integer)
RETURNS timestamptz
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT now()
    + (interval '30 seconds' * power(2, GREATEST(p_attempts, 0)))
    + (random() * interval '5 seconds');
$function$;

REVOKE ALL ON FUNCTION private.notification_next_attempt_at(integer)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_message_already_read(
  p_user_id uuid,
  p_event private.notification_events
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_at timestamptz;
  v_thread uuid;
  v_request bigint;
  v_visibility text;
  v_read timestamptz;
BEGIN
  IF p_event.event_type IN ('office.message', 'chat.office_message') THEN
    SELECT created_at, thread_user_id INTO v_at, v_thread
    FROM public."OfficeMessages"
    WHERE id = p_event.office_message_id;
    IF NOT FOUND THEN
      RETURN true;
    END IF;
    SELECT last_read_at INTO v_read
    FROM public."OfficeThreadReads"
    WHERE user_id = p_user_id
      AND thread_user_id = v_thread;
    RETURN v_read IS NOT NULL AND v_read >= v_at;
  END IF;

  IF p_event.event_type IN ('request.message', 'chat.request_comment') THEN
    SELECT created_at, maintenance_request_id, visibility
      INTO v_at, v_request, v_visibility
    FROM public."MaintenanceRequestComments"
    WHERE id = p_event.comment_id;
    IF NOT FOUND THEN
      RETURN true;
    END IF;
    SELECT last_read_at INTO v_read
    FROM public."MaintenanceThreadReads"
    WHERE user_id = p_user_id
      AND maintenance_request_id = v_request
      AND thread = CASE WHEN v_visibility = 'internal' THEN 'office' ELSE 'shared' END;
    RETURN v_read IS NOT NULL AND v_read >= v_at;
  END IF;

  RETURN false;
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_message_already_read(uuid, private.notification_events)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_push_payload(p_sub private.push_subscriptions)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT CASE WHEN p_sub.id IS NULL THEN NULL ELSE jsonb_build_object(
    'subscriptionId', p_sub.id::text,
    'endpoint', p_sub.endpoint,
    'p256dh', p_sub.p256dh,
    'auth', p_sub.auth_secret,
    'vapidKeyVersion', p_sub.vapid_key_version,
    'revoked', (p_sub.revoked_at IS NOT NULL OR p_sub.expired_at IS NOT NULL)
  ) END
$function$;

REVOKE ALL ON FUNCTION private.notification_push_payload(private.push_subscriptions)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_is_message_event(p_event_type text)
RETURNS boolean
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT p_event_type IN (
    'office.message', 'request.message',
    'chat.office_message', 'chat.request_comment'
  )
$function$;

REVOKE ALL ON FUNCTION private.notification_is_message_event(text)
  FROM public, anon, authenticated;

-- Agent C dispatcher contract (PR #140). Do not rename arguments.

CREATE OR REPLACE FUNCTION public.notification_claim_deliveries(
  p_worker_id text,
  p_limit integer DEFAULT 25,
  p_lease_seconds integer DEFAULT 45,
  p_max_attempts integer DEFAULT 8
)
RETURNS TABLE (
  delivery_id uuid,
  target_id uuid,
  event_id uuid,
  event_type text,
  event_version integer,
  channel text,
  recipient_user_id uuid,
  recipient_email text,
  destination_path text,
  created_at timestamptz,
  attempt_count integer,
  first_attempt_at timestamptz,
  idempotency_key text,
  subscription jsonb,
  conversation_key text,
  actor_user_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_limit integer;
  v_lease interval;
  v_worker text;
  v_max integer;
BEGIN
  PERFORM private.notification_require_service_role();
  v_limit := GREATEST(1, LEAST(COALESCE(p_limit, 25), 100));
  v_lease := make_interval(secs => GREATEST(15, LEAST(COALESCE(p_lease_seconds, 45), 300)));
  v_max := GREATEST(1, LEAST(COALESCE(p_max_attempts, 8), 32));
  v_worker := NULLIF(left(btrim(COALESCE(p_worker_id, '')), 80), '');
  IF v_worker IS NULL THEN
    v_worker := 'dispatch-notifications';
  END IF;

  RETURN QUERY
  WITH email_picked AS (
    SELECT d.id
    FROM private.notification_deliveries AS d
    WHERE d.channel = 'email'
      AND d.next_attempt_at <= now()
      AND d.scheduled_for <= now()
      AND d.attempts <= v_max
      AND (d.expires_at IS NULL OR d.expires_at > now())
      AND (
        d.status IN ('pending', 'failed')
        OR (d.status = 'claimed' AND d.lease_expires_at IS NOT NULL AND d.lease_expires_at < now())
      )
    ORDER BY d.next_attempt_at, d.created_at
    FOR UPDATE OF d SKIP LOCKED
    LIMIT v_limit
  ),
  email_claimed AS (
    UPDATE private.notification_deliveries AS d
    SET status = 'claimed',
        claimed_by = v_worker,
        lease_expires_at = now() + v_lease,
        attempts = d.attempts + 1,
        first_attempt_at = COALESCE(d.first_attempt_at, now())
    FROM email_picked
    WHERE d.id = email_picked.id
    RETURNING d.*
  ),
  push_picked AS (
    SELECT t.id
    FROM private.notification_push_targets AS t
    JOIN private.notification_deliveries AS d ON d.id = t.delivery_id
    JOIN private.push_subscriptions AS s ON s.id = t.subscription_id
    WHERE t.next_attempt_at <= now()
      AND t.attempts <= v_max
      AND s.user_id = d.recipient_user_id
      AND (d.expires_at IS NULL OR d.expires_at > now())
      AND (
        t.status IN ('pending', 'failed')
        OR (t.status = 'claimed' AND t.lease_expires_at IS NOT NULL AND t.lease_expires_at < now())
      )
    ORDER BY t.next_attempt_at, t.created_at
    FOR UPDATE OF t SKIP LOCKED
    LIMIT GREATEST(0, v_limit - (SELECT count(*)::integer FROM email_claimed))
  ),
  push_claimed AS (
    UPDATE private.notification_push_targets AS t
    SET status = 'claimed',
        claimed_by = v_worker,
        lease_expires_at = now() + v_lease,
        attempts = t.attempts + 1,
        first_attempt_at = COALESCE(t.first_attempt_at, now())
    FROM push_picked
    WHERE t.id = push_picked.id
    RETURNING t.*
  )
  SELECT
    email_claimed.id,
    NULL::uuid,
    email_claimed.event_id,
    CASE WHEN email_claimed.presentation = 'urgent' THEN 'request.urgent' ELSE ev.event_type END,
    1,
    email_claimed.channel,
    email_claimed.recipient_user_id,
    usr.email::text,
    COALESCE(ev.metadata->>'href', '/home'),
    ev.created_at,
    email_claimed.attempts,
    email_claimed.first_attempt_at,
    email_claimed.provider_idempotency_key,
    NULL::jsonb,
    ev.metadata->>'conversation_key',
    ev.actor_user_id
  FROM email_claimed
  JOIN private.notification_events AS ev ON ev.id = email_claimed.event_id
  LEFT JOIN auth.users AS usr ON usr.id = email_claimed.recipient_user_id
  UNION ALL
  SELECT
    push_claimed.delivery_id,
    push_claimed.id,
    d.event_id,
    CASE WHEN d.presentation = 'urgent' THEN 'request.urgent' ELSE ev.event_type END,
    1,
    'push'::text,
    d.recipient_user_id,
    usr.email::text,
    COALESCE(ev.metadata->>'href', '/home'),
    ev.created_at,
    push_claimed.attempts,
    push_claimed.first_attempt_at,
    d.provider_idempotency_key,
    private.notification_push_payload(sub),
    ev.metadata->>'conversation_key',
    ev.actor_user_id
  FROM push_claimed
  JOIN private.notification_deliveries AS d ON d.id = push_claimed.delivery_id
  JOIN private.notification_events AS ev ON ev.id = d.event_id
  JOIN private.push_subscriptions AS sub ON sub.id = push_claimed.subscription_id
  LEFT JOIN auth.users AS usr ON usr.id = d.recipient_user_id;
END;
$function$;

COMMENT ON FUNCTION public.notification_claim_deliveries(text, integer, integer, integer) IS
  'FOR UPDATE SKIP LOCKED claim of due email rows and push targets. service_role only.';

REVOKE ALL ON FUNCTION public.notification_claim_deliveries(text, integer, integer, integer)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_claim_deliveries(text, integer, integer, integer)
  TO service_role;

CREATE OR REPLACE FUNCTION public.notification_recheck_delivery(
  p_delivery_id uuid,
  p_target_id uuid,
  p_recipient_user_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_d private.notification_deliveries;
  v_ev private.notification_events;
  v_t private.notification_push_targets;
  v_sub private.push_subscriptions;
  v_authorized boolean := false;
  v_pref boolean := false;
  v_approved boolean := false;
  v_read boolean := false;
  v_email text;
  v_reason text;
  v_sub_json jsonb;
  v_channel_gate text;
BEGIN
  PERFORM private.notification_require_service_role();

  SELECT * INTO v_d FROM private.notification_deliveries WHERE id = p_delivery_id;
  IF NOT FOUND THEN
    RETURN jsonb_build_object(
      'authorized', false,
      'preference_enabled', false,
      'account_approved', false,
      'conversation_read', false,
      'recipient_email', NULL,
      'subscription', NULL,
      'suppression_reason', 'not_found'
    );
  END IF;

  IF p_recipient_user_id IS DISTINCT FROM v_d.recipient_user_id THEN
    v_reason := 'not_authorized';
  END IF;

  SELECT * INTO v_ev FROM private.notification_events WHERE id = v_d.event_id;

  IF p_target_id IS NOT NULL THEN
    SELECT * INTO v_t FROM private.notification_push_targets
     WHERE id = p_target_id AND delivery_id = v_d.id;
    IF NOT FOUND THEN
      RETURN jsonb_build_object(
        'authorized', false,
        'preference_enabled', false,
        'account_approved', false,
        'conversation_read', false,
        'recipient_email', NULL,
        'subscription', NULL,
        'suppression_reason', 'not_found'
      );
    END IF;
    SELECT * INTO v_sub FROM private.push_subscriptions WHERE id = v_t.subscription_id;
    v_sub_json := private.notification_push_payload(v_sub);
  END IF;

  v_approved := private.notification_user_role(v_d.recipient_user_id) IS NOT NULL;
  IF v_ev.event_type = 'system.test' THEN
    v_authorized := v_approved;
    v_pref := true;
  ELSIF v_ev.request_id IS NOT NULL THEN
    v_authorized := private.notification_user_can_see_request(v_d.recipient_user_id, v_ev.request_id);
    v_pref := private.notification_preference_enabled(
      v_d.recipient_user_id, v_d.preference_event_type, v_d.channel
    );
  ELSE
    v_authorized := v_approved;
    v_pref := private.notification_preference_enabled(
      v_d.recipient_user_id, v_d.preference_event_type, v_d.channel
    );
  END IF;

  IF private.notification_is_message_event(v_ev.event_type) THEN
    v_read := private.notification_message_already_read(v_d.recipient_user_id, v_ev);
  END IF;

  v_channel_gate := private.notification_channel_allows_user(v_d.channel, v_d.recipient_user_id);

  SELECT usr.email::text INTO v_email
  FROM auth.users AS usr
  WHERE usr.id = v_d.recipient_user_id;

  IF v_reason IS NULL THEN
    IF NOT v_approved THEN
      v_reason := 'account_not_approved';
    ELSIF NOT v_authorized THEN
      v_reason := 'not_authorized';
    ELSIF NOT v_pref THEN
      v_reason := 'preference_disabled';
    ELSIF v_read THEN
      v_reason := 'conversation_read';
    ELSIF v_channel_gate = 'not_allowlisted' THEN
      v_reason := v_channel_gate;
    ELSIF v_d.channel = 'push' AND (v_sub.id IS NULL OR v_sub.revoked_at IS NOT NULL OR v_sub.expired_at IS NOT NULL) THEN
      v_reason := 'subscription_missing';
    END IF;
  END IF;

  RETURN jsonb_build_object(
    'authorized', v_authorized,
    'preference_enabled', v_pref,
    'account_approved', v_approved,
    'conversation_read', v_read,
    'recipient_email', v_email,
    'subscription', v_sub_json,
    'suppression_reason', v_reason
  );
END;
$function$;

COMMENT ON FUNCTION public.notification_recheck_delivery(uuid, uuid, uuid) IS
  'Send-time auth, preference, account, read watermark, and current subscription. service_role only.';

REVOKE ALL ON FUNCTION public.notification_recheck_delivery(uuid, uuid, uuid)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_recheck_delivery(uuid, uuid, uuid)
  TO service_role;

CREATE OR REPLACE FUNCTION private.notification_apply_outcome(
  p_status text,
  p_error text,
  p_provider_id text,
  p_is_target boolean,
  p_id uuid,
  p_claimed_by text,
  p_attempts integer
)
RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
  v_status text;
  v_err text;
  v_provider text;
  v_worker text;
BEGIN
  v_status := p_status;
  IF v_status NOT IN (
    'accepted', 'captured', 'suppressed', 'permanent_failed',
    'quarantined', 'dead_letter', 'failed', 'skipped', 'pending'
  ) THEN
    RAISE EXCEPTION 'Unknown delivery outcome' USING ERRCODE = '22023';
  END IF;
  v_err := NULLIF(left(btrim(COALESCE(p_error, '')), 500), '');
  v_provider := NULLIF(left(btrim(COALESCE(p_provider_id, '')), 200), '');
  v_worker := NULLIF(left(btrim(COALESCE(p_claimed_by, '')), 80), '');
  IF v_worker IS NULL OR p_attempts IS NULL THEN
    RETURN;
  END IF;

  IF p_is_target THEN
    UPDATE private.notification_push_targets
    SET status = v_status,
        provider_message_id = COALESCE(v_provider, provider_message_id),
        last_error = v_err,
        lease_expires_at = NULL,
        claimed_by = NULL,
        skip_reason = CASE
          WHEN v_status IN ('suppressed', 'captured', 'quarantined', 'skipped') THEN COALESCE(v_err, skip_reason)
          ELSE skip_reason
        END
    WHERE id = p_id
      AND status = 'claimed'
      AND claimed_by = v_worker
      AND attempts = p_attempts;
  ELSE
    UPDATE private.notification_deliveries
    SET status = v_status,
        provider_message_id = COALESCE(v_provider, provider_message_id),
        last_error = v_err,
        lease_expires_at = NULL,
        claimed_by = NULL,
        skip_reason = CASE
          WHEN v_status IN ('suppressed', 'captured', 'quarantined', 'skipped') THEN COALESCE(v_err, skip_reason)
          ELSE skip_reason
        END
    WHERE id = p_id
      AND status = 'claimed'
      AND claimed_by = v_worker
      AND attempts = p_attempts;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_apply_outcome(text, text, text, boolean, uuid, text, integer)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION public.notification_ack_delivery(
  p_delivery_id uuid,
  p_target_id uuid,
  p_worker_id text,
  p_outcome text,
  p_provider_id text DEFAULT NULL,
  p_error text DEFAULT NULL,
  p_mode text DEFAULT NULL,
  p_attempts integer DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_d private.notification_deliveries;
  v_t private.notification_push_targets;
  v_worker text;
BEGIN
  PERFORM private.notification_require_service_role();
  v_worker := NULLIF(left(btrim(COALESCE(p_worker_id, '')), 80), '');
  IF v_worker IS NULL OR p_attempts IS NULL THEN
    RETURN;
  END IF;

  SELECT * INTO v_d FROM private.notification_deliveries WHERE id = p_delivery_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF p_target_id IS NOT NULL THEN
    SELECT * INTO v_t FROM private.notification_push_targets
     WHERE id = p_target_id AND delivery_id = v_d.id;
    IF NOT FOUND THEN
      RETURN;
    END IF;
    PERFORM private.notification_apply_outcome(
      p_outcome, COALESCE(p_error, p_mode), p_provider_id, true, v_t.id, v_worker, p_attempts
    );
  ELSE
    PERFORM private.notification_apply_outcome(
      p_outcome, COALESCE(p_error, p_mode), p_provider_id, false, v_d.id, v_worker, p_attempts
    );
  END IF;
END;
$function$;

COMMENT ON FUNCTION public.notification_ack_delivery(uuid, uuid, text, text, text, text, text, integer) IS
  'Record outcome only when claimed_by and attempts still match this worker. service_role only.';

REVOKE ALL ON FUNCTION public.notification_ack_delivery(uuid, uuid, text, text, text, text, text, integer)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_ack_delivery(uuid, uuid, text, text, text, text, text, integer)
  TO service_role;

CREATE OR REPLACE FUNCTION public.notification_retry_delivery(
  p_delivery_id uuid,
  p_target_id uuid,
  p_next_attempt_at timestamptz,
  p_error text,
  p_retry_after_seconds integer DEFAULT NULL,
  p_worker_id text DEFAULT NULL,
  p_attempts integer DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_d private.notification_deliveries;
  v_next timestamptz;
  v_err text;
  v_worker text;
BEGIN
  PERFORM private.notification_require_service_role();
  v_worker := NULLIF(left(btrim(COALESCE(p_worker_id, '')), 80), '');
  IF v_worker IS NULL OR p_attempts IS NULL THEN
    RETURN;
  END IF;

  SELECT * INTO v_d FROM private.notification_deliveries WHERE id = p_delivery_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  v_next := COALESCE(
    p_next_attempt_at,
    CASE
      WHEN p_retry_after_seconds IS NOT NULL THEN now() + make_interval(secs => GREATEST(p_retry_after_seconds, 1))
      ELSE private.notification_next_attempt_at(v_d.attempts)
    END
  );
  v_err := NULLIF(left(btrim(COALESCE(p_error, '')), 500), '');

  IF p_target_id IS NOT NULL THEN
    UPDATE private.notification_push_targets
    SET status = 'pending',
        next_attempt_at = v_next,
        last_error = v_err,
        lease_expires_at = NULL,
        claimed_by = NULL
    WHERE id = p_target_id
      AND delivery_id = v_d.id
      AND status = 'claimed'
      AND claimed_by = v_worker
      AND attempts = p_attempts;
  ELSE
    UPDATE private.notification_deliveries
    SET status = 'pending',
        next_attempt_at = v_next,
        last_error = v_err,
        lease_expires_at = NULL,
        claimed_by = NULL
    WHERE id = v_d.id
      AND status = 'claimed'
      AND claimed_by = v_worker
      AND attempts = p_attempts;
  END IF;
END;
$function$;

COMMENT ON FUNCTION public.notification_retry_delivery(uuid, uuid, timestamptz, text, integer, text, integer) IS
  'Release lease only when claimed_by and attempts still match this worker. service_role only.';

REVOKE ALL ON FUNCTION public.notification_retry_delivery(uuid, uuid, timestamptz, text, integer, text, integer)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_retry_delivery(uuid, uuid, timestamptz, text, integer, text, integer)
  TO service_role;

CREATE OR REPLACE FUNCTION public.notification_recover_expired_leases()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_deliveries integer := 0;
  v_targets integer := 0;
BEGIN
  PERFORM private.notification_require_service_role();

  UPDATE private.notification_deliveries
  SET status = 'pending',
      lease_expires_at = NULL,
      claimed_by = NULL
  WHERE status = 'claimed'
    AND lease_expires_at IS NOT NULL
    AND lease_expires_at < now();
  GET DIAGNOSTICS v_deliveries = ROW_COUNT;

  UPDATE private.notification_push_targets
  SET status = 'pending',
      lease_expires_at = NULL,
      claimed_by = NULL
  WHERE status = 'claimed'
    AND lease_expires_at IS NOT NULL
    AND lease_expires_at < now();
  GET DIAGNOSTICS v_targets = ROW_COUNT;

  RETURN v_deliveries + v_targets;
END;
$function$;

COMMENT ON FUNCTION public.notification_recover_expired_leases() IS
  'Return expired leases to pending without incrementing attempts. service_role only.';

REVOKE ALL ON FUNCTION public.notification_recover_expired_leases()
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_recover_expired_leases()
  TO service_role;

CREATE OR REPLACE FUNCTION public.notification_revoke_push_subscription(
  p_subscription_id uuid,
  p_reason text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_reason text;
BEGIN
  PERFORM private.notification_require_service_role();
  v_reason := NULLIF(left(btrim(COALESCE(p_reason, 'gone')), 200), '');

  UPDATE private.push_subscriptions
  SET revoked_at = COALESCE(revoked_at, now()),
      revoked_reason = COALESCE(v_reason, revoked_reason),
      updated_at = now()
  WHERE id = p_subscription_id;

  UPDATE private.notification_push_targets
  SET status = 'suppressed',
      skip_reason = COALESCE(skip_reason, 'subscription_revoked'),
      lease_expires_at = NULL,
      claimed_by = NULL
  WHERE subscription_id = p_subscription_id
    AND status IN ('pending', 'claimed', 'failed');
END;
$function$;

COMMENT ON FUNCTION public.notification_revoke_push_subscription(uuid, text) IS
  '404/410 endpoint retirement. Suppresses pending targets for that device. service_role only.';

REVOKE ALL ON FUNCTION public.notification_revoke_push_subscription(uuid, text)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_revoke_push_subscription(uuid, text)
  TO service_role;

CREATE OR REPLACE FUNCTION public.notification_record_provider_event(
  p_provider text,
  p_provider_id text,
  p_type text,
  p_payload jsonb DEFAULT '{}'::jsonb,
  p_event_id text DEFAULT NULL
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_id uuid;
  v_delivery uuid;
  v_provider text;
  v_pid text;
  v_type text;
  v_payload jsonb;
  v_svix text;
BEGIN
  PERFORM private.notification_require_service_role();
  v_provider := NULLIF(left(btrim(COALESCE(p_provider, '')), 40), '');
  v_type := NULLIF(left(btrim(COALESCE(p_type, 'unknown')), 80), '');
  v_pid := NULLIF(left(btrim(COALESCE(p_provider_id, '')), 200), '');
  v_svix := NULLIF(left(btrim(COALESCE(p_event_id, '')), 200), '');
  IF v_provider IS NULL OR v_type IS NULL THEN
    RAISE EXCEPTION 'Provider event is missing identity' USING ERRCODE = '22023';
  END IF;

  v_payload := COALESCE(p_payload, '{}'::jsonb);
  IF v_svix IS NOT NULL THEN
    v_payload := v_payload || jsonb_build_object('svix_id', v_svix);
  END IF;

  IF v_pid IS NOT NULL THEN
    SELECT id INTO v_delivery
    FROM private.notification_deliveries
    WHERE provider_message_id = v_pid
    ORDER BY created_at DESC
    LIMIT 1;
  END IF;

  INSERT INTO private.notification_provider_events (
    provider, provider_id, event_type, payload, delivery_id
  ) VALUES (
    v_provider,
    v_pid,
    v_type,
    v_payload,
    v_delivery
  )
  ON CONFLICT (provider, provider_id, event_type)
  DO UPDATE SET payload = COALESCE(EXCLUDED.payload, private.notification_provider_events.payload)
  RETURNING id INTO v_id;

  RETURN v_id;
END;
$function$;

COMMENT ON FUNCTION public.notification_record_provider_event(text, text, text, jsonb, text) IS
  'Idempotent Resend webhook record. p_event_id is the Svix svix-id. service_role only. No recipient bodies.';

REVOKE ALL ON FUNCTION public.notification_record_provider_event(text, text, text, jsonb, text)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_record_provider_event(text, text, text, jsonb, text)
  TO service_role;

NOTIFY pgrst, 'reload schema';
