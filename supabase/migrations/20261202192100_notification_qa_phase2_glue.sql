-- QA Phase 2 glue (additive):
-- 1. Preference aliases so Account opt-in of office.message/request.message
--    or the older chat.* keys both enable chat email/push.
-- 2. Frontend RPC aliases for list/test/revoke-by-endpoint.
-- 3. Dual kill switches: C email_live/push_live AND A's channel_config.mode.
--    Live send still also needs env NOTIFICATION_*_MODE. Defaults stay off.
-- Does not enable live customer email/push. No secrets.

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

CREATE OR REPLACE FUNCTION public.notification_get_delivery_controls()
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $$
  SELECT coalesce(
    (
      SELECT jsonb_build_object(
        'email_live',
          c.email_live
          AND coalesce(
            (SELECT cfg.mode FROM private.notification_channel_config AS cfg WHERE cfg.channel = 'email'),
            'off'
          ) IN ('live', 'allowlist'),
        'push_live',
          c.push_live
          AND coalesce(
            (SELECT cfg.mode FROM private.notification_channel_config AS cfg WHERE cfg.channel = 'push'),
            'off'
          ) IN ('live', 'allowlist'),
        'email_allowlist', to_jsonb(c.email_allowlist),
        'push_allowlist_user_ids', to_jsonb(c.push_allowlist_user_ids)
      )
      FROM private.notification_delivery_controls AS c
      WHERE c.id
    ),
    jsonb_build_object(
      'email_live', false,
      'push_live', false,
      'email_allowlist', '[]'::jsonb,
      'push_allowlist_user_ids', '[]'::jsonb
    )
  )
$$;

COMMENT ON FUNCTION public.notification_get_delivery_controls() IS
  'Service-role: live flags are true only when C email_live/push_live AND A channel_config.mode is live/allowlist. Env NOTIFICATION_*_MODE is a third gate. All default off/capture.';

REVOKE ALL ON FUNCTION public.notification_get_delivery_controls() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_get_delivery_controls() TO service_role;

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
  'Send-time auth, preference, account, A allowlist, read watermark, subscription. off/capture still record; C env+DB live flags gate provider send. service_role only.';

REVOKE ALL ON FUNCTION public.notification_recheck_delivery(uuid, uuid, uuid)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_recheck_delivery(uuid, uuid, uuid)
  TO service_role;

-- Frontend aliases (Agent B originally called these names).
CREATE OR REPLACE FUNCTION public.list_my_push_devices()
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
  SELECT * FROM public.list_push_devices();
$function$;

COMMENT ON FUNCTION public.list_my_push_devices() IS
  'Alias of list_push_devices for older clients. Metadata only; no endpoints or keys.';

REVOKE ALL ON FUNCTION public.list_my_push_devices() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.list_my_push_devices() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.send_test_push_notification()
RETURNS uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT public.request_test_notification();
$function$;

COMMENT ON FUNCTION public.send_test_push_notification() IS
  'Alias of request_test_notification for older clients.';

REVOKE ALL ON FUNCTION public.send_test_push_notification() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.send_test_push_notification() TO authenticated, service_role;

CREATE OR REPLACE FUNCTION public.revoke_push_subscription(p_endpoint text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT public.revoke_push_subscription_by_endpoint(p_endpoint);
$function$;

COMMENT ON FUNCTION public.revoke_push_subscription(text) IS
  'Alias of revoke_push_subscription_by_endpoint so {p_endpoint} hits this overload.';

REVOKE ALL ON FUNCTION public.revoke_push_subscription(text) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.revoke_push_subscription(text) TO authenticated, service_role;

COMMENT ON TABLE private.notification_channel_config IS
  'Capture-pipeline policy per channel (off/capture/allowlist/live), default off. Live send also requires C private.notification_delivery_controls.email_live/push_live (default false) AND env NOTIFICATION_*_MODE. All three default off/capture; flipping one switch is not enough.';

-- C webhook now sends p_event_id (Svix id). Replace the 4-arg recorder if present.
DROP FUNCTION IF EXISTS public.notification_record_provider_event(text, text, text, jsonb);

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

-- Preference CHECK constraints call these; own-row INSERT/UPDATE needs EXECUTE.
GRANT EXECUTE ON FUNCTION private.notification_event_types() TO authenticated;
GRANT EXECUTE ON FUNCTION private.notification_captured_event_types() TO authenticated;
GRANT EXECUTE ON FUNCTION private.notification_channels() TO authenticated;

NOTIFY pgrst, 'reload schema';
