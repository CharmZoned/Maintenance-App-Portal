-- Capture classified notification events from maintenance writes and messages.
-- Writers set lg.notification_action / lg.notification_event_id BEFORE companion
-- comments so release/reopen do not emit a second chat notice.

CREATE OR REPLACE FUNCTION private.notification_guc_text(p_name text)
RETURNS text
LANGUAGE sql
STABLE
SET search_path TO ''
AS $function$
  SELECT NULLIF(current_setting(p_name, true), '')
$function$;

REVOKE ALL ON FUNCTION private.notification_guc_text(text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_begin_action(p_event_type text, p_event_id uuid DEFAULT NULL)
RETURNS uuid
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
  v_id uuid;
BEGIN
  IF p_event_type IS NULL OR NOT (p_event_type = ANY (private.notification_captured_event_types())) THEN
    RAISE EXCEPTION 'Unknown notification action' USING ERRCODE = '22023';
  END IF;
  v_id := COALESCE(p_event_id, gen_random_uuid());
  PERFORM set_config('lg.notification_event_id', v_id::text, true);
  PERFORM set_config('lg.notification_action', p_event_type, true);
  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_begin_action(text, uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_clear_action()
RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  PERFORM set_config('lg.notification_event_id', '', true);
  PERFORM set_config('lg.notification_action', '', true);
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_clear_action() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_href_request(p_request_id bigint)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT '/maintenance/' || p_request_id::text
$function$;

REVOKE ALL ON FUNCTION private.notification_href_request(bigint) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_href_request_thread(p_request_id bigint)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT '/messages?thread=wo:' || p_request_id::text
$function$;

REVOKE ALL ON FUNCTION private.notification_href_request_thread(bigint) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_href_office_thread(p_user_id uuid)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT '/messages?thread=office:' || p_user_id::text
$function$;

REVOKE ALL ON FUNCTION private.notification_href_office_thread(uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_ttl(p_event_type text)
RETURNS interval
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT CASE p_event_type
    WHEN 'visit.scheduled' THEN interval '6 hours'
    WHEN 'visit.rescheduled' THEN interval '6 hours'
    WHEN 'office.message' THEN interval '24 hours'
    WHEN 'request.message' THEN interval '24 hours'
    WHEN 'chat.office_message' THEN interval '24 hours'
    WHEN 'chat.request_comment' THEN interval '24 hours'
    WHEN 'system.test' THEN interval '1 hour'
    ELSE interval '48 hours'
  END;
$function$;

REVOKE ALL ON FUNCTION private.notification_ttl(text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_user_ids_admins()
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT user_id FROM public.user_roles
  WHERE role = 'admin'::public.app_role AND account_status = 'approved'
$function$;

REVOKE ALL ON FUNCTION private.notification_user_ids_admins() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_user_ids_for_staff(p_staff_id bigint)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT ur.user_id
  FROM public.user_roles AS ur
  JOIN public."Staff" AS staff ON staff.id = ur.staff_id
  WHERE ur.staff_id = p_staff_id
    AND ur.role = 'maintenance'::public.app_role
    AND ur.account_status = 'approved'
    AND staff.active
$function$;

REVOKE ALL ON FUNCTION private.notification_user_ids_for_staff(bigint)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_user_ids_for_tenant(p_tenant_id bigint)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT user_id FROM public.user_roles
  WHERE tenant_id = p_tenant_id
    AND role = 'tenant'::public.app_role
    AND account_status = 'approved'
$function$;

REVOKE ALL ON FUNCTION private.notification_user_ids_for_tenant(bigint)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_user_ids_for_landlord(p_landlord_id bigint)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT user_id FROM public.user_roles
  WHERE landlord_id = p_landlord_id
    AND role = 'landlord'::public.app_role
    AND account_status = 'approved'
$function$;

REVOKE ALL ON FUNCTION private.notification_user_ids_for_landlord(bigint)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_user_ids_request_landlords(p_request public."MaintenanceRequests")
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT * FROM private.notification_user_ids_for_landlord(
    (SELECT property.landlord_id FROM public."Properties" AS property WHERE property.id = p_request.property_id)
  )
  UNION
  SELECT * FROM private.notification_user_ids_for_landlord(p_request.submitted_by_landlord_id)
$function$;

REVOKE ALL ON FUNCTION private.notification_user_ids_request_landlords(public."MaintenanceRequests")
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_in_app_mode(p_event_type text, p_presentation text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN p_presentation = 'urgent' THEN 'none'
    WHEN p_event_type IN (
      'request.created', 'request.assigned', 'visit.rescheduled',
      'request.reopened', 'request.released', 'system.test'
    ) THEN 'activity'
    ELSE 'none'
  END;
$function$;

REVOKE ALL ON FUNCTION private.notification_in_app_mode(text, text) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_recipients_for_event(
  p_event private.notification_events,
  p_request public."MaintenanceRequests"
)
RETURNS TABLE (
  recipient_user_id uuid,
  presentation text,
  preference_event_type text,
  in_app_mode text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_actor uuid;
  v_actor_role public.app_role;
  v_priority text;
  v_uid uuid;
  v_visibility text;
  v_audience bigint;
  v_thread uuid;
  v_author uuid;
  v_author_role public.app_role;
BEGIN
  v_actor := p_event.actor_user_id;
  v_actor_role := p_event.actor_role;

  IF p_event.event_type = 'system.test' THEN
    IF v_actor IS NOT NULL THEN
      recipient_user_id := v_actor;
      presentation := 'default';
      preference_event_type := 'system.test';
      in_app_mode := 'activity';
      RETURN NEXT;
    END IF;
    RETURN;
  END IF;

  IF p_event.event_type = 'request.created' THEN
    v_priority := COALESCE(p_request.priority, p_event.metadata->>'priority', '');
    FOR v_uid IN SELECT * FROM private.notification_user_ids_admins() LOOP
      IF v_uid IS DISTINCT FROM v_actor THEN
        recipient_user_id := v_uid;
        presentation := 'intake';
        preference_event_type := 'request.created';
        in_app_mode := 'activity';
        RETURN NEXT;
      END IF;
    END LOOP;
    IF lower(v_priority) IN ('high', 'urgent') AND p_request.id IS NOT NULL THEN
      FOR v_uid IN SELECT * FROM private.notification_user_ids_request_landlords(p_request) LOOP
        IF v_uid IS DISTINCT FROM v_actor THEN
          recipient_user_id := v_uid;
          presentation := 'urgent';
          preference_event_type := 'request.urgent';
          in_app_mode := 'none';
          RETURN NEXT;
        END IF;
      END LOOP;
    END IF;
    RETURN;
  END IF;

  IF p_event.event_type = 'request.assigned' THEN
    FOR v_uid IN SELECT * FROM private.notification_user_ids_for_staff(p_request.assigned_staff_id) LOOP
      IF v_uid IS DISTINCT FROM v_actor THEN
        recipient_user_id := v_uid;
        presentation := 'default';
        preference_event_type := 'request.assigned';
        in_app_mode := 'activity';
        RETURN NEXT;
      END IF;
    END LOOP;
    RETURN;
  END IF;

  IF p_event.event_type IN ('visit.scheduled', 'visit.rescheduled') THEN
    FOR v_uid IN SELECT * FROM private.notification_user_ids_for_tenant(p_request.submitted_by_tenant_id) LOOP
      IF v_uid IS DISTINCT FROM v_actor THEN
        recipient_user_id := v_uid;
        presentation := 'default';
        preference_event_type := p_event.event_type;
        in_app_mode := private.notification_in_app_mode(p_event.event_type, 'default');
        RETURN NEXT;
      END IF;
    END LOOP;
    FOR v_uid IN SELECT * FROM private.notification_user_ids_for_staff(p_request.assigned_staff_id) LOOP
      IF v_uid IS DISTINCT FROM v_actor THEN
        recipient_user_id := v_uid;
        presentation := 'default';
        preference_event_type := p_event.event_type;
        in_app_mode := private.notification_in_app_mode(p_event.event_type, 'default');
        RETURN NEXT;
      END IF;
    END LOOP;
    FOR v_uid IN SELECT * FROM private.notification_user_ids_request_landlords(p_request) LOOP
      IF v_uid IS DISTINCT FROM v_actor THEN
        recipient_user_id := v_uid;
        presentation := 'default';
        preference_event_type := p_event.event_type;
        in_app_mode := private.notification_in_app_mode(p_event.event_type, 'default');
        RETURN NEXT;
      END IF;
    END LOOP;
    RETURN;
  END IF;

  IF p_event.event_type = 'work.started' THEN
    FOR v_uid IN
      SELECT * FROM private.notification_user_ids_for_tenant(p_request.submitted_by_tenant_id)
      UNION
      SELECT * FROM private.notification_user_ids_for_staff(p_request.assigned_staff_id)
      UNION
      SELECT * FROM private.notification_user_ids_request_landlords(p_request)
      UNION
      SELECT * FROM private.notification_user_ids_admins()
    LOOP
      IF v_uid IS DISTINCT FROM v_actor
         AND NOT (v_actor_role = 'admin'::public.app_role
                  AND private.notification_user_role(v_uid) = 'admin'::public.app_role) THEN
        recipient_user_id := v_uid;
        presentation := 'default';
        preference_event_type := 'work.started';
        in_app_mode := 'none';
        RETURN NEXT;
      END IF;
    END LOOP;
    RETURN;
  END IF;

  IF p_event.event_type = 'work.completed' THEN
    FOR v_uid IN
      SELECT * FROM private.notification_user_ids_for_tenant(p_request.submitted_by_tenant_id)
      UNION
      SELECT * FROM private.notification_user_ids_for_staff(p_request.assigned_staff_id)
      UNION
      SELECT * FROM private.notification_user_ids_request_landlords(p_request)
      UNION
      SELECT * FROM private.notification_user_ids_admins()
    LOOP
      IF v_uid IS DISTINCT FROM v_actor
         AND NOT (v_actor_role = 'admin'::public.app_role
                  AND private.notification_user_role(v_uid) = 'admin'::public.app_role) THEN
        recipient_user_id := v_uid;
        presentation := 'default';
        preference_event_type := 'work.completed';
        in_app_mode := 'none';
        RETURN NEXT;
      END IF;
    END LOOP;
    RETURN;
  END IF;

  IF p_event.event_type = 'request.reopened' THEN
    FOR v_uid IN
      SELECT * FROM private.notification_user_ids_admins()
      UNION
      SELECT * FROM private.notification_user_ids_for_staff(p_request.assigned_staff_id)
      UNION
      SELECT * FROM private.notification_user_ids_request_landlords(p_request)
      UNION
      SELECT * FROM private.notification_user_ids_for_tenant(p_request.submitted_by_tenant_id)
    LOOP
      IF v_uid IS DISTINCT FROM v_actor THEN
        recipient_user_id := v_uid;
        presentation := 'default';
        preference_event_type := 'request.reopened';
        in_app_mode := 'activity';
        RETURN NEXT;
      END IF;
    END LOOP;
    RETURN;
  END IF;

  IF p_event.event_type = 'request.released' THEN
    FOR v_uid IN SELECT * FROM private.notification_user_ids_admins() LOOP
      IF v_uid IS DISTINCT FROM v_actor THEN
        recipient_user_id := v_uid;
        presentation := 'default';
        preference_event_type := 'request.released';
        in_app_mode := 'activity';
        RETURN NEXT;
      END IF;
    END LOOP;
    RETURN;
  END IF;

  IF p_event.event_type IN ('office.message', 'chat.office_message') THEN
    SELECT thread_user_id, author_user_id, author_role
      INTO v_thread, v_author, v_author_role
    FROM public."OfficeMessages"
    WHERE id = p_event.office_message_id;
    IF v_author_role = 'admin'::public.app_role THEN
      IF v_thread IS DISTINCT FROM v_author THEN
        recipient_user_id := v_thread;
        presentation := 'default';
        preference_event_type := 'office.message';
        in_app_mode := 'none';
        RETURN NEXT;
      END IF;
    ELSE
      FOR v_uid IN SELECT * FROM private.notification_user_ids_admins() LOOP
        IF v_uid IS DISTINCT FROM v_author THEN
          recipient_user_id := v_uid;
          presentation := 'default';
          preference_event_type := 'office.message';
          in_app_mode := 'none';
          RETURN NEXT;
        END IF;
      END LOOP;
    END IF;
    RETURN;
  END IF;

  IF p_event.event_type IN ('request.message', 'chat.request_comment') THEN
    SELECT author_user_id, author_role, visibility, audience_staff_id
      INTO v_author, v_author_role, v_visibility, v_audience
    FROM public."MaintenanceRequestComments"
    WHERE id = p_event.comment_id;
    IF v_visibility = 'internal' THEN
      FOR v_uid IN SELECT * FROM private.notification_user_ids_admins() LOOP
        IF v_uid IS DISTINCT FROM v_author
           AND NOT (v_author_role = 'admin'::public.app_role) THEN
          recipient_user_id := v_uid;
          presentation := 'default';
          preference_event_type := 'request.message';
          in_app_mode := 'none';
          RETURN NEXT;
        END IF;
      END LOOP;
      FOR v_uid IN SELECT * FROM private.notification_user_ids_for_staff(v_audience) LOOP
        IF v_uid IS DISTINCT FROM v_author THEN
          recipient_user_id := v_uid;
          presentation := 'default';
          preference_event_type := 'request.message';
          in_app_mode := 'none';
          RETURN NEXT;
        END IF;
      END LOOP;
    ELSE
      FOR v_uid IN
        SELECT * FROM private.notification_user_ids_for_tenant(p_request.submitted_by_tenant_id)
        UNION
        SELECT * FROM private.notification_user_ids_for_staff(p_request.assigned_staff_id)
        UNION
        SELECT * FROM private.notification_user_ids_request_landlords(p_request)
        UNION
        SELECT * FROM private.notification_user_ids_admins()
      LOOP
        IF v_uid IS DISTINCT FROM v_author
           AND NOT (v_author_role = 'admin'::public.app_role
                    AND private.notification_user_role(v_uid) = 'admin'::public.app_role) THEN
          recipient_user_id := v_uid;
          presentation := 'default';
          preference_event_type := 'request.message';
          in_app_mode := 'none';
          RETURN NEXT;
        END IF;
      END LOOP;
    END IF;
    RETURN;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_recipients_for_event(private.notification_events, public."MaintenanceRequests")
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_fanout(p_event_id uuid)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_event private.notification_events;
  v_request public."MaintenanceRequests";
  v_rec record;
  v_delivery_id uuid;
  v_channel text;
  v_delay interval;
  v_href text;
  v_sub uuid;
  v_due boolean := false;
BEGIN
  SELECT * INTO v_event FROM private.notification_events WHERE id = p_event_id;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF v_event.request_id IS NOT NULL THEN
    SELECT * INTO v_request FROM public."MaintenanceRequests" WHERE id = v_event.request_id;
  END IF;

  FOR v_rec IN
    SELECT * FROM private.notification_recipients_for_event(v_event, v_request)
  LOOP
    IF v_rec.recipient_user_id IS NULL THEN
      CONTINUE;
    END IF;
    IF private.notification_user_role(v_rec.recipient_user_id) IS NULL THEN
      CONTINUE;
    END IF;
    IF v_event.request_id IS NOT NULL
       AND v_event.event_type IS DISTINCT FROM 'system.test'
       AND NOT private.notification_user_can_see_request(v_rec.recipient_user_id, v_event.request_id) THEN
      CONTINUE;
    END IF;

    v_href := COALESCE(v_event.metadata->>'href', '');
    IF v_rec.in_app_mode = 'activity' AND v_href ~ '^/(maintenance/|messages\?)' THEN
      INSERT INTO public."NotificationActivity" (
        event_id, recipient_user_id, event_type, created_at,
        request_id, history_id, in_app_key, href, presentation
      ) VALUES (
        v_event.id,
        v_rec.recipient_user_id,
        v_event.event_type,
        v_event.created_at,
        v_event.request_id,
        v_event.history_id,
        'event:' || v_event.id::text,
        v_href,
        CASE WHEN v_rec.presentation = 'intake' THEN 'intake' ELSE 'default' END
      )
      ON CONFLICT (event_id, recipient_user_id) DO NOTHING;
    END IF;

    FOREACH v_channel IN ARRAY private.notification_channels() LOOP
      IF v_event.event_type = 'system.test' AND v_channel = 'email' THEN
        CONTINUE;
      END IF;
      IF v_event.event_type IS DISTINCT FROM 'system.test'
         AND NOT private.notification_preference_enabled(
           v_rec.recipient_user_id, v_rec.preference_event_type, v_channel
         ) THEN
        CONTINUE;
      END IF;

      -- Due immediately so Agent C's wake + 2s read-watermark wait can meet hosted 5s.
      v_delay := interval '0';

      IF v_channel = 'push' AND NOT EXISTS (
        SELECT 1 FROM private.push_subscriptions AS sub
        WHERE sub.user_id = v_rec.recipient_user_id
          AND sub.revoked_at IS NULL
          AND sub.expired_at IS NULL
      ) THEN
        CONTINUE;
      END IF;

      INSERT INTO private.notification_deliveries (
        event_id, recipient_user_id, channel, presentation, preference_event_type,
        scheduled_for, next_attempt_at, provider_idempotency_key, expires_at
      ) VALUES (
        v_event.id,
        v_rec.recipient_user_id,
        v_channel,
        v_rec.presentation,
        v_rec.preference_event_type,
        now() + v_delay,
        now() + v_delay,
        'lg:' || v_event.id::text || ':' || v_rec.recipient_user_id::text || ':' || v_channel,
        now() + private.notification_ttl(v_event.event_type)
      )
      ON CONFLICT (event_id, recipient_user_id, channel) DO NOTHING
      RETURNING id INTO v_delivery_id;

      IF v_delivery_id IS NOT NULL AND (now() + v_delay) <= now() THEN
        v_due := true;
      END IF;

      IF v_channel = 'push' THEN
        IF v_delivery_id IS NULL THEN
          SELECT id INTO v_delivery_id
          FROM private.notification_deliveries
          WHERE event_id = v_event.id
            AND recipient_user_id = v_rec.recipient_user_id
            AND channel = 'push';
        END IF;
        IF v_delivery_id IS NOT NULL THEN
          FOR v_sub IN
            SELECT sub.id FROM private.push_subscriptions AS sub
            WHERE sub.user_id = v_rec.recipient_user_id
              AND sub.revoked_at IS NULL
              AND sub.expired_at IS NULL
          LOOP
            INSERT INTO private.notification_push_targets (delivery_id, subscription_id)
            VALUES (v_delivery_id, v_sub)
            ON CONFLICT (delivery_id, subscription_id) DO NOTHING;
            v_due := true;
          END LOOP;
        END IF;
      END IF;
      v_delivery_id := NULL;
    END LOOP;
  END LOOP;

  IF v_due THEN
    BEGIN
      PERFORM public.notification_wake_dispatch();
    EXCEPTION
      WHEN OTHERS THEN
        RAISE NOTICE 'notification_wake_dispatch failed: %', SQLERRM;
    END;
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_fanout(uuid) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_emit(
  p_event_id uuid,
  p_event_type text,
  p_source_key text,
  p_request_id bigint,
  p_history_id bigint,
  p_comment_id bigint,
  p_office_message_id bigint,
  p_actor_user_id uuid,
  p_actor_role public.app_role,
  p_metadata jsonb,
  p_fanout boolean DEFAULT true
)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_id uuid;
  v_meta jsonb;
BEGIN
  v_meta := COALESCE(p_metadata, '{}'::jsonb);
  INSERT INTO private.notification_events (
    id, event_type, source_key, request_id, history_id, comment_id,
    office_message_id, actor_user_id, actor_role, metadata
  ) VALUES (
    COALESCE(p_event_id, gen_random_uuid()),
    p_event_type,
    p_source_key,
    p_request_id,
    p_history_id,
    p_comment_id,
    p_office_message_id,
    p_actor_user_id,
    p_actor_role,
    v_meta
  )
  ON CONFLICT (source_key) DO UPDATE SET
    history_id = COALESCE(EXCLUDED.history_id, private.notification_events.history_id),
    comment_id = COALESCE(EXCLUDED.comment_id, private.notification_events.comment_id),
    office_message_id = COALESCE(EXCLUDED.office_message_id, private.notification_events.office_message_id),
    metadata = private.notification_events.metadata || EXCLUDED.metadata
  RETURNING id INTO v_id;

  IF COALESCE(p_fanout, true) THEN
    PERFORM private.notification_fanout(v_id);
  END IF;
  RETURN v_id;
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_emit(uuid, text, text, bigint, bigint, bigint, bigint, uuid, public.app_role, jsonb, boolean)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_classify_request_update(
  p_old public."MaintenanceRequests",
  p_new public."MaintenanceRequests"
)
RETURNS text
LANGUAGE plpgsql
STABLE
SET search_path TO ''
AS $function$
DECLARE
  v_guc text;
  v_flow text;
  v_confirmed boolean;
BEGIN
  v_guc := private.notification_guc_text('lg.notification_action');
  IF v_guc IS NOT NULL THEN
    RETURN v_guc;
  END IF;
  v_flow := private.notification_guc_text('lg.mr_flow');

  IF p_new.status IS NOT DISTINCT FROM p_old.status
     AND p_new.assigned_staff_id IS NOT DISTINCT FROM p_old.assigned_staff_id
     AND p_new.scheduled_for IS NOT DISTINCT FROM p_old.scheduled_for
     AND p_new.scheduled_end_at IS NOT DISTINCT FROM p_old.scheduled_end_at THEN
    RETURN NULL;
  END IF;

  -- Pool offer / withdraw: Open, unassigned, not a release.
  IF p_new.status = 'Open'
     AND p_new.assigned_staff_id IS NULL
     AND p_old.assigned_staff_id IS NULL
     AND (p_new.offered_at IS DISTINCT FROM p_old.offered_at
          OR p_new.scheduled_for IS DISTINCT FROM p_old.scheduled_for
          OR p_new.scheduled_end_at IS DISTINCT FROM p_old.scheduled_end_at)
     AND p_old.status = 'Open' THEN
    RETURN NULL;
  END IF;

  IF p_old.status = 'Closed' AND p_new.status IS DISTINCT FROM 'Closed' THEN
    RETURN 'request.reopened';
  END IF;

  IF v_flow = 'release'
     AND p_old.assigned_staff_id IS NOT NULL
     AND p_new.assigned_staff_id IS NULL THEN
    RETURN 'request.released';
  END IF;

  v_confirmed := p_new.assigned_staff_id IS NOT NULL AND p_new.scheduled_for IS NOT NULL;

  IF p_new.assigned_staff_id IS DISTINCT FROM p_old.assigned_staff_id
     AND p_new.assigned_staff_id IS NOT NULL THEN
    IF p_new.status = 'Scheduled' OR (v_confirmed AND p_old.assigned_staff_id IS NULL) THEN
      RETURN 'visit.scheduled';
    END IF;
    RETURN 'request.assigned';
  END IF;

  IF v_confirmed
     AND p_new.status IN ('Scheduled', 'In Progress', 'On Hold')
     AND p_new.assigned_staff_id IS NOT DISTINCT FROM p_old.assigned_staff_id
     AND (
       p_new.scheduled_for IS DISTINCT FROM p_old.scheduled_for
       OR p_new.scheduled_end_at IS DISTINCT FROM p_old.scheduled_end_at
     ) THEN
    RETURN 'visit.rescheduled';
  END IF;

  IF p_new.status IS DISTINCT FROM p_old.status AND p_old.status IS DISTINCT FROM 'Closed' THEN
    IF p_new.status = 'In Progress' THEN
      RETURN 'work.started';
    END IF;
    IF p_new.status = 'Closed' THEN
      RETURN 'work.completed';
    END IF;
  END IF;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_classify_request_update(public."MaintenanceRequests", public."MaintenanceRequests")
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.notification_capture_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_type text;
  v_event_id uuid;
  v_source text;
  v_history bigint;
  v_actor uuid;
  v_role public.app_role;
  v_meta jsonb;
  v_guc_id text;
BEGIN
  v_actor := auth.uid();
  BEGIN
    v_role := private.current_role();
  EXCEPTION WHEN OTHERS THEN
    v_role := NULL;
  END;

  IF TG_OP = 'INSERT' THEN
    v_guc_id := private.notification_guc_text('lg.notification_event_id');
    v_event_id := COALESCE(v_guc_id::uuid, gen_random_uuid());
    v_source := 'created:' || NEW.id::text;
    v_meta := jsonb_build_object(
      'href', private.notification_href_request(NEW.id),
      'priority', NEW.priority,
      'in_app_mode', 'activity'
    );
    PERFORM private.notification_emit(
      v_event_id, 'request.created', v_source, NEW.id, NULL, NULL, NULL,
      v_actor, v_role, v_meta, true
    );
    RETURN NEW;
  END IF;

  v_type := private.notification_classify_request_update(OLD, NEW);
  IF v_type IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT history.id INTO v_history
  FROM public."MaintenanceRequestStatusHistory" AS history
  WHERE history.maintenance_request_id = NEW.id
  ORDER BY history.created_at DESC, history.id DESC
  LIMIT 1;

  v_guc_id := private.notification_guc_text('lg.notification_event_id');
  IF v_guc_id IS NOT NULL THEN
    v_event_id := v_guc_id::uuid;
    v_source := 'action:' || v_event_id::text;
  ELSIF v_type = 'visit.rescheduled' THEN
    -- Key on this row's fresh event id, not txid_current(): an A->B->A
    -- reschedule inside one transaction must not merge into the first event.
    v_event_id := gen_random_uuid();
    v_source := 'reschedule:' || NEW.id::text || ':' || v_event_id::text || ':' || md5(
      COALESCE(OLD.scheduled_for::text, '') || '|' ||
      COALESCE(OLD.scheduled_end_at::text, '') || '|' ||
      COALESCE(NEW.scheduled_for::text, '') || '|' ||
      COALESCE(NEW.scheduled_end_at::text, '')
    );
  ELSIF v_history IS NOT NULL AND OLD.status IS DISTINCT FROM NEW.status THEN
    v_event_id := gen_random_uuid();
    v_source := 'history:' || v_history::text;
  ELSE
    -- Every trigger firing is a new action, so the key embeds this firing's
    -- own event id. A Pat->Sam->Pat swap (across or within one transaction)
    -- never rebuilds an earlier key, so ON CONFLICT cannot swallow it. A
    -- rolled-back update takes its event with it, so no retry duplicates.
    v_event_id := gen_random_uuid();
    v_source := 'update:' || NEW.id::text || ':' || v_type || ':' || v_event_id::text || ':' || md5(
      COALESCE(OLD.assigned_staff_id::text, '') || '|' ||
      COALESCE(NEW.assigned_staff_id::text, '') || '|' ||
      COALESCE(OLD.scheduled_for::text, '') || '|' ||
      COALESCE(NEW.scheduled_for::text, '') || '|' ||
      COALESCE(OLD.scheduled_end_at::text, '') || '|' ||
      COALESCE(NEW.scheduled_end_at::text, '')
    );
  END IF;

  v_meta := jsonb_build_object(
    'href', private.notification_href_request(NEW.id),
    'priority', NEW.priority,
    'from_status', OLD.status,
    'to_status', NEW.status
  );
  PERFORM private.notification_emit(
    v_event_id, v_type, v_source, NEW.id, v_history, NULL, NULL,
    v_actor, v_role, v_meta, true
  );
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_capture_request() FROM public, anon;
GRANT EXECUTE ON FUNCTION private.notification_capture_request() TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_z_notification_request_ins ON public."MaintenanceRequests";
CREATE TRIGGER trg_z_notification_request_ins
  AFTER INSERT ON public."MaintenanceRequests"
  FOR EACH ROW
  EXECUTE FUNCTION private.notification_capture_request();

DROP TRIGGER IF EXISTS trg_z_notification_request_upd ON public."MaintenanceRequests";
CREATE TRIGGER trg_z_notification_request_upd
  AFTER UPDATE OF status, assigned_staff_id, scheduled_for, scheduled_end_at, offered_at
  ON public."MaintenanceRequests"
  FOR EACH ROW
  EXECUTE FUNCTION private.notification_capture_request();

CREATE OR REPLACE FUNCTION private.notification_capture_history()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_guc_id text;
BEGIN
  IF NEW.from_status IS NULL AND NEW.note = 'Created' THEN
    RETURN NEW;
  END IF;
  IF NEW.from_status = 'Open' AND NEW.to_status = 'Open'
     AND NEW.note IN ('Offered to workers', 'Offer withdrawn') THEN
    RETURN NEW;
  END IF;
  v_guc_id := private.notification_guc_text('lg.notification_event_id');
  IF v_guc_id IS NOT NULL THEN
    UPDATE private.notification_events
    SET history_id = COALESCE(history_id, NEW.id)
    WHERE id = v_guc_id::uuid;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_capture_history() FROM public, anon;
GRANT EXECUTE ON FUNCTION private.notification_capture_history() TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_z_notification_history_ins ON public."MaintenanceRequestStatusHistory";
CREATE TRIGGER trg_z_notification_history_ins
  AFTER INSERT ON public."MaintenanceRequestStatusHistory"
  FOR EACH ROW
  EXECUTE FUNCTION private.notification_capture_history();

CREATE OR REPLACE FUNCTION private.notification_capture_comment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_action text;
  v_guc_id text;
  v_event_id uuid;
  v_actor uuid;
  v_role public.app_role;
  v_request public."MaintenanceRequests";
BEGIN
  v_action := private.notification_guc_text('lg.notification_action');
  v_guc_id := private.notification_guc_text('lg.notification_event_id');
  v_actor := COALESCE(NEW.author_user_id, auth.uid());
  v_role := NEW.author_role;

  IF v_action IS NOT NULL THEN
    v_event_id := COALESCE(v_guc_id::uuid, gen_random_uuid());
    PERFORM private.notification_emit(
      v_event_id,
      v_action,
      'action:' || v_event_id::text,
      NEW.maintenance_request_id,
      NULL,
      NEW.id,
      NULL,
      v_actor,
      v_role,
      jsonb_build_object('href', private.notification_href_request(NEW.maintenance_request_id)),
      false
    );
    RETURN NEW;
  END IF;

  SELECT * INTO v_request FROM public."MaintenanceRequests" WHERE id = NEW.maintenance_request_id;
  v_event_id := gen_random_uuid();
  PERFORM private.notification_emit(
    v_event_id,
    'request.message',
    'comment:' || NEW.id::text,
    NEW.maintenance_request_id,
    NULL,
    NEW.id,
    NULL,
    v_actor,
    v_role,
    jsonb_build_object(
      'href', private.notification_href_request_thread(NEW.maintenance_request_id),
      'conversation_key', 'wo:' || NEW.maintenance_request_id::text
    ),
    true
  );
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_capture_comment() FROM public, anon;
GRANT EXECUTE ON FUNCTION private.notification_capture_comment() TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_z_notification_comment_ins ON public."MaintenanceRequestComments";
CREATE TRIGGER trg_z_notification_comment_ins
  AFTER INSERT ON public."MaintenanceRequestComments"
  FOR EACH ROW
  EXECUTE FUNCTION private.notification_capture_comment();

CREATE OR REPLACE FUNCTION private.notification_capture_office_message()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_event_id uuid;
BEGIN
  v_event_id := gen_random_uuid();
  PERFORM private.notification_emit(
    v_event_id,
    'office.message',
    'office:' || NEW.id::text,
    NULL,
    NULL,
    NULL,
    NEW.id,
    COALESCE(NEW.author_user_id, auth.uid()),
    NEW.author_role,
    jsonb_build_object(
      'href', private.notification_href_office_thread(NEW.thread_user_id),
      'conversation_key', 'office:' || NEW.thread_user_id::text
    ),
    true
  );
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.notification_capture_office_message() FROM public, anon;
GRANT EXECUTE ON FUNCTION private.notification_capture_office_message() TO authenticated, service_role;

DROP TRIGGER IF EXISTS trg_z_notification_office_ins ON public."OfficeMessages";
CREATE TRIGGER trg_z_notification_office_ins
  AFTER INSERT ON public."OfficeMessages"
  FOR EACH ROW
  EXECUTE FUNCTION private.notification_capture_office_message();

-- ── Test notification (rate-limited, current user only) ─────────────

CREATE OR REPLACE FUNCTION public.request_test_notification()
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_uid uuid;
  v_id uuid;
BEGIN
  v_uid := (SELECT auth.uid());
  IF v_uid IS NULL OR (SELECT private.current_role()) IS NULL THEN
    RAISE EXCEPTION 'Not allowed' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM private.notification_events
    WHERE event_type = 'system.test'
      AND actor_user_id = v_uid
      AND created_at > now() - interval '2 minutes'
  ) THEN
    RAISE EXCEPTION 'Wait before sending another test notification' USING ERRCODE = 'P0001';
  END IF;
  v_id := gen_random_uuid();
  PERFORM private.notification_emit(
    v_id,
    'system.test',
    'test:' || v_id::text,
    NULL, NULL, NULL, NULL,
    v_uid,
    private.current_role(),
    jsonb_build_object('href', private.notification_href_office_thread(v_uid)),
    true
  );
  RETURN v_id;
END;
$function$;

COMMENT ON FUNCTION public.request_test_notification() IS
  'Explicit user tap: one test event for the caller, rate-limited to 2 minutes. Push still requires an active device subscription.';

REVOKE ALL ON FUNCTION public.request_test_notification() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.request_test_notification() TO authenticated, service_role;

-- ── Writer context: set action identity before companion comments ────

CREATE OR REPLACE FUNCTION public.accept_maintenance_request(p_request_id bigint)
RETURNS public."MaintenanceRequests"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_staff bigint;
  v_request public."MaintenanceRequests";
BEGIN
  IF NOT private.is_approved_worker() THEN
    RAISE EXCEPTION 'Only an approved worker can accept jobs' USING ERRCODE = '42501';
  END IF;
  v_staff := private.current_staff_id();

  SELECT * INTO v_request
  FROM public."MaintenanceRequests"
  WHERE id = p_request_id
  FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This job is not available';
  END IF;

  IF NOT private.job_available_to_me(p_request_id) THEN
    IF v_request.offered_at IS NOT NULL AND v_request.assigned_staff_id IS NOT NULL THEN
      RAISE EXCEPTION 'This job has already been taken';
    END IF;
    RAISE EXCEPTION 'This job is not available';
  END IF;

  PERFORM private.notification_begin_action('visit.scheduled');
  PERFORM set_config('lg.mr_flow', 'accept', true);
  PERFORM set_config('lg.mr_history_note', 'Accepted by worker', true);
  UPDATE public."MaintenanceRequests"
  SET assigned_staff_id = v_staff,
      status = 'Scheduled',
      accepted_at = now()
  WHERE id = p_request_id
  RETURNING * INTO v_request;
  PERFORM set_config('lg.mr_flow', '', true);
  PERFORM set_config('lg.mr_history_note', '', true);
  PERFORM private.notification_clear_action();

  RETURN v_request;
END;
$function$;

CREATE OR REPLACE FUNCTION public.release_maintenance_request(p_request_id bigint, p_reason text)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_staff bigint;
  v_reason text;
  v_request public."MaintenanceRequests";
BEGIN
  IF NOT private.is_approved_worker() THEN
    RAISE EXCEPTION 'Only an approved worker can release jobs' USING ERRCODE = '42501';
  END IF;
  v_staff := private.current_staff_id();

  v_reason := NULLIF(btrim(COALESCE(p_reason, '')), '');
  IF v_reason IS NULL THEN
    RAISE EXCEPTION 'Say why you are releasing this job';
  END IF;
  IF char_length(v_reason) > 1000 THEN
    RAISE EXCEPTION 'The reason must be at most 1000 characters';
  END IF;

  SELECT * INTO v_request
  FROM public."MaintenanceRequests"
  WHERE id = p_request_id
  FOR UPDATE;
  IF NOT FOUND OR v_request.assigned_staff_id IS DISTINCT FROM v_staff THEN
    RAISE EXCEPTION 'This job is not assigned to you';
  END IF;
  IF v_request.status = 'Closed' THEN
    RAISE EXCEPTION 'A completed job cannot be released';
  END IF;

  PERFORM private.notification_begin_action('request.released');

  INSERT INTO public."MaintenanceRequestComments" (
    maintenance_request_id, author_user_id, author_role, author_staff_id, body, visibility
  ) VALUES (
    p_request_id, auth.uid(), 'maintenance'::public.app_role, v_staff,
    'Released this job: ' || v_reason, 'internal'
  );

  PERFORM set_config('lg.mr_flow', 'release', true);
  PERFORM set_config('lg.mr_history_note', 'Released by worker', true);
  UPDATE public."MaintenanceRequests"
  SET assigned_staff_id = NULL,
      status = 'Open',
      started_at = NULL,
      hold_reason = NULL,
      next_follow_up_date = NULL,
      offered_at = NULL,
      offered_by_user_id = NULL,
      accepted_at = NULL,
      released_at = now(),
      released_by_staff_id = v_staff
  WHERE id = p_request_id;
  PERFORM set_config('lg.mr_flow', '', true);
  PERFORM set_config('lg.mr_history_note', '', true);

  IF v_request.status = 'Open' THEN
    INSERT INTO public."MaintenanceRequestStatusHistory" (
      maintenance_request_id, from_status, to_status, changed_by_user_id, changed_by_role, note
    ) VALUES (
      p_request_id, 'Open', 'Open', auth.uid(), 'maintenance'::public.app_role, 'Released by worker'
    );
  END IF;
  PERFORM private.notification_clear_action();
END;
$function$;

CREATE OR REPLACE FUNCTION public.reopen_maintenance_request_not_fixed(
  p_request_id bigint,
  p_note text
)
RETURNS public."MaintenanceRequests"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_tenant bigint;
  v_note text;
  v_next_status text;
  v_request public."MaintenanceRequests";
BEGIN
  v_tenant := private.current_tenant_id();
  IF v_tenant IS NULL OR private.current_role() IS DISTINCT FROM 'tenant'::public.app_role THEN
    RAISE EXCEPTION 'Only the tenant who reported the request can reopen it' USING ERRCODE = '42501';
  END IF;

  v_note := NULLIF(btrim(COALESCE(p_note, '')), '');
  IF v_note IS NULL THEN
    RAISE EXCEPTION 'Say what is still wrong';
  END IF;
  IF char_length(v_note) > 1000 THEN
    RAISE EXCEPTION 'The note must be at most 1000 characters';
  END IF;

  SELECT * INTO v_request
  FROM public."MaintenanceRequests"
  WHERE id = p_request_id
  FOR UPDATE;
  IF NOT FOUND OR v_request.submitted_by_tenant_id IS DISTINCT FROM v_tenant THEN
    RAISE EXCEPTION 'Only the tenant who reported the request can reopen it' USING ERRCODE = '42501';
  END IF;
  IF v_request.status <> 'Closed' THEN
    RAISE EXCEPTION 'This request is not completed yet';
  END IF;
  IF v_request.tenant_fix_response = 'confirmed' THEN
    RAISE EXCEPTION 'You already confirmed this is fixed. Report a new problem instead';
  END IF;

  PERFORM private.notification_begin_action('request.reopened');

  INSERT INTO public."MaintenanceRequestComments" (
    maintenance_request_id, author_user_id, author_role, author_tenant_id, body, visibility
  ) VALUES (
    p_request_id, auth.uid(), 'tenant'::public.app_role, v_tenant,
    'Still a problem: ' || v_note, 'tenant_visible'
  );

  v_next_status := CASE
    WHEN v_request.assigned_staff_id IS NOT NULL AND v_request.scheduled_for IS NOT NULL THEN 'Scheduled'
    ELSE 'Open'
  END;

  PERFORM set_config('lg.mr_flow', 'tenant_reopen', true);
  PERFORM set_config('lg.mr_history_note', 'Tenant says it is not fixed', true);
  UPDATE public."MaintenanceRequests"
  SET status = v_next_status,
      closed_at = NULL
  WHERE id = p_request_id
  RETURNING * INTO v_request;
  PERFORM set_config('lg.mr_flow', '', true);
  PERFORM set_config('lg.mr_history_note', '', true);
  PERFORM private.notification_clear_action();

  RETURN v_request;
END;
$function$;

NOTIFY pgrst, 'reload schema';
