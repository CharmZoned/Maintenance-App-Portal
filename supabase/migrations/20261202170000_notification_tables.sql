-- Notifications (PR #136): additive tables for durable events, preferences,
-- per-device Web Push, delivery outbox, and recipient-scoped activity.
--
-- Private tables have no API grants. Public tables are own-row / recipient
-- RLS only. Email and push default off (no rows = disabled). In-app behaviour
-- stays on. Channel kill switches default to off (capture/live is ops + Agent C).
--
-- Does not enable pg_cron, pg_net calls, or Edge Functions.

-- ── Event / channel vocabularies ────────────────────────────────────

CREATE OR REPLACE FUNCTION private.notification_event_types()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT ARRAY[
    'request.created',
    'request.urgent',
    'request.assigned',
    'visit.scheduled',
    'visit.rescheduled',
    'work.started',
    'work.completed',
    'request.reopened',
    'request.released',
    'office.message',
    'request.message',
    'chat.office_message',
    'chat.request_comment',
    'document.uploaded',
    'document.reviewed',
    'payment.succeeded',
    'payment.failed',
    'payment.receipt_ready',
    'system.test'
  ]::text[];
$function$;

COMMENT ON FUNCTION private.notification_event_types() IS
  'Allowed notification event types (preference keys and captured actions). request.urgent is a preference/presentation key for High/Urgent owner delivery of request.created.';

REVOKE ALL ON FUNCTION private.notification_event_types() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.notification_event_types() TO authenticated;

CREATE OR REPLACE FUNCTION private.notification_captured_event_types()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT ARRAY[
    'request.created',
    'request.assigned',
    'visit.scheduled',
    'visit.rescheduled',
    'work.started',
    'work.completed',
    'request.reopened',
    'request.released',
    'office.message',
    'request.message',
    'chat.office_message',
    'chat.request_comment',
    'system.test'
  ]::text[];
$function$;

REVOKE ALL ON FUNCTION private.notification_captured_event_types() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.notification_captured_event_types() TO authenticated;

CREATE OR REPLACE FUNCTION private.notification_channels()
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT ARRAY['email', 'push']::text[];
$function$;

REVOKE ALL ON FUNCTION private.notification_channels() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.notification_channels() TO authenticated;

-- ── Private immutable events ────────────────────────────────────────

CREATE TABLE IF NOT EXISTS private.notification_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  event_type text NOT NULL
    CHECK (event_type = ANY (private.notification_captured_event_types())),
  source_key text NOT NULL UNIQUE,
  request_id bigint,
  history_id bigint REFERENCES public."MaintenanceRequestStatusHistory"(id) ON DELETE SET NULL,
  comment_id bigint REFERENCES public."MaintenanceRequestComments"(id) ON DELETE SET NULL,
  office_message_id bigint REFERENCES public."OfficeMessages"(id) ON DELETE SET NULL,
  actor_user_id uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  actor_role public.app_role,
  -- Generic display metadata only: href, priority, in_app_mode, presentation.
  -- Never names, addresses, notes, prices, or storage links.
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT notification_events_metadata_object CHECK (jsonb_typeof(metadata) = 'object')
);

COMMENT ON TABLE private.notification_events IS
  'One immutable row per classified business action. Rolled-back transactions leave no row. No API access.';

CREATE INDEX IF NOT EXISTS notification_events_request_idx
  ON private.notification_events (request_id, created_at DESC);
CREATE INDEX IF NOT EXISTS notification_events_type_idx
  ON private.notification_events (event_type, created_at DESC);

REVOKE ALL ON private.notification_events FROM public, anon, authenticated;
GRANT ALL ON private.notification_events TO service_role;

-- ── Deliveries (email/push outbox) ──────────────────────────────────

CREATE TABLE IF NOT EXISTS private.notification_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  event_id uuid NOT NULL REFERENCES private.notification_events(id) ON DELETE CASCADE,
  recipient_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  channel text NOT NULL CHECK (channel = ANY (private.notification_channels())),
  presentation text NOT NULL DEFAULT 'default'
    CHECK (presentation = ANY (ARRAY['default', 'intake', 'urgent'])),
  preference_event_type text NOT NULL
    CHECK (preference_event_type = ANY (private.notification_event_types())),
  status text NOT NULL DEFAULT 'pending'
    CHECK (status = ANY (ARRAY[
      'pending', 'claimed', 'accepted', 'failed', 'suppressed',
      'dead_letter', 'skipped', 'captured', 'quarantined', 'permanent_failed'
    ])),
  skip_reason text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 32),
  scheduled_for timestamptz NOT NULL DEFAULT now(),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  first_attempt_at timestamptz,
  lease_expires_at timestamptz,
  claimed_by text,
  provider_message_id text,
  provider_idempotency_key text NOT NULL UNIQUE,
  last_error text,
  expires_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (event_id, recipient_user_id, channel)
);

COMMENT ON TABLE private.notification_deliveries IS
  'Email/push outbox. Unique (event, recipient, channel). Push devices are child targets. No API access.';

CREATE INDEX IF NOT EXISTS notification_deliveries_claim_idx
  ON private.notification_deliveries (channel, status, next_attempt_at)
  WHERE status = ANY (ARRAY['pending', 'claimed', 'failed']);
CREATE INDEX IF NOT EXISTS notification_deliveries_recipient_idx
  ON private.notification_deliveries (recipient_user_id, created_at DESC);

REVOKE ALL ON private.notification_deliveries FROM public, anon, authenticated;
GRANT ALL ON private.notification_deliveries TO service_role;

-- ── Push subscriptions (private; mutated only via RPCs) ─────────────

CREATE TABLE IF NOT EXISTS private.push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  endpoint text NOT NULL,
  p256dh text NOT NULL,
  auth_secret text NOT NULL,
  vapid_key_version text NOT NULL,
  device_label text,
  user_agent text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  revoked_reason text,
  expired_at timestamptz,
  CONSTRAINT push_subscriptions_endpoint_len CHECK (char_length(endpoint) BETWEEN 16 AND 2048),
  CONSTRAINT push_subscriptions_keys_len CHECK (
    char_length(p256dh) BETWEEN 16 AND 512
    AND char_length(auth_secret) BETWEEN 8 AND 256
  ),
  CONSTRAINT push_subscriptions_https CHECK (endpoint LIKE 'https://%')
);

COMMENT ON TABLE private.push_subscriptions IS
  'Per-device Web Push subscriptions. Endpoints and keys are never exposed on list RPCs. No direct API access.';

CREATE UNIQUE INDEX IF NOT EXISTS push_subscriptions_endpoint_active_idx
  ON private.push_subscriptions (endpoint)
  WHERE revoked_at IS NULL AND expired_at IS NULL;
CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx
  ON private.push_subscriptions (user_id)
  WHERE revoked_at IS NULL AND expired_at IS NULL;

REVOKE ALL ON private.push_subscriptions FROM public, anon, authenticated;
GRANT ALL ON private.push_subscriptions TO service_role;

-- ── Per-device push delivery targets ────────────────────────────────

CREATE TABLE IF NOT EXISTS private.notification_push_targets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  delivery_id uuid NOT NULL REFERENCES private.notification_deliveries(id) ON DELETE CASCADE,
  subscription_id uuid NOT NULL REFERENCES private.push_subscriptions(id) ON DELETE CASCADE,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status = ANY (ARRAY[
      'pending', 'claimed', 'accepted', 'failed', 'suppressed',
      'dead_letter', 'skipped', 'captured', 'quarantined', 'permanent_failed'
    ])),
  skip_reason text,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0 AND attempts <= 32),
  next_attempt_at timestamptz NOT NULL DEFAULT now(),
  first_attempt_at timestamptz,
  lease_expires_at timestamptz,
  claimed_by text,
  provider_message_id text,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (delivery_id, subscription_id)
);

COMMENT ON TABLE private.notification_push_targets IS
  'One push attempt stream per (delivery, subscription). Independent retries; 404/410 retire the subscription. No API access.';

CREATE INDEX IF NOT EXISTS notification_push_targets_claim_idx
  ON private.notification_push_targets (status, next_attempt_at)
  WHERE status = ANY (ARRAY['pending', 'claimed', 'failed']);

REVOKE ALL ON private.notification_push_targets FROM public, anon, authenticated;
GRANT ALL ON private.notification_push_targets TO service_role;

-- ── Independent channel kill switches ───────────────────────────────

CREATE TABLE IF NOT EXISTS private.notification_channel_config (
  channel text PRIMARY KEY CHECK (channel = ANY (private.notification_channels())),
  mode text NOT NULL DEFAULT 'off'
    CHECK (mode = ANY (ARRAY['off', 'capture', 'allowlist', 'live'])),
  allowlist_user_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  updated_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE private.notification_channel_config IS
  'Capture-pipeline policy per channel (off/capture/allowlist/live), default off. Live send also requires C private.notification_delivery_controls.email_live/push_live (default false) AND env NOTIFICATION_*_MODE. All three default off/capture; flipping one switch is not enough.';

INSERT INTO private.notification_channel_config (channel, mode)
VALUES ('email', 'off'), ('push', 'off')
ON CONFLICT (channel) DO NOTHING;

REVOKE ALL ON private.notification_channel_config FROM public, anon, authenticated;
GRANT ALL ON private.notification_channel_config TO service_role;

-- Provider webhook log (Resend). Idempotent on (provider, provider_id, type).

CREATE TABLE IF NOT EXISTS private.notification_provider_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  provider text NOT NULL CHECK (char_length(provider) BETWEEN 1 AND 40),
  provider_id text CHECK (provider_id IS NULL OR char_length(provider_id) BETWEEN 1 AND 200),
  event_type text NOT NULL CHECK (char_length(event_type) BETWEEN 1 AND 80),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb
    CONSTRAINT notification_provider_events_payload_object CHECK (jsonb_typeof(payload) = 'object'),
  delivery_id uuid REFERENCES private.notification_deliveries(id) ON DELETE SET NULL,
  UNIQUE (provider, provider_id, event_type)
);

COMMENT ON TABLE private.notification_provider_events IS
  'Idempotent provider webhook log. No recipient bodies. No API access.';

REVOKE ALL ON private.notification_provider_events FROM public, anon, authenticated;
GRANT ALL ON private.notification_provider_events TO service_role;

-- ── Public preferences (own rows; mutations via RLS + RPC) ──────────

CREATE TABLE IF NOT EXISTS public."NotificationPreferences" (
  user_id uuid NOT NULL DEFAULT auth.uid() REFERENCES auth.users(id) ON DELETE CASCADE,
  event_type text NOT NULL
    CHECK (event_type = ANY (private.notification_event_types())),
  channel text NOT NULL CHECK (channel = ANY (private.notification_channels())),
  enabled boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, event_type, channel)
);

COMMENT ON TABLE public."NotificationPreferences" IS
  'Per-user event/channel switches. Missing row = disabled for email/push. In-app is not stored here (always on). Do not treat localStorage defaults as opt-in.';

CREATE INDEX IF NOT EXISTS notification_preferences_user_idx
  ON public."NotificationPreferences" (user_id);

ALTER TABLE public."NotificationPreferences" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."NotificationPreferences" FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS notification_preferences_select ON public."NotificationPreferences";
CREATE POLICY notification_preferences_select ON public."NotificationPreferences"
  FOR SELECT TO authenticated
  USING (
    user_id = (SELECT auth.uid())
    AND (SELECT private.current_role()) IS NOT NULL
  );

DROP POLICY IF EXISTS notification_preferences_insert ON public."NotificationPreferences";
CREATE POLICY notification_preferences_insert ON public."NotificationPreferences"
  FOR INSERT TO authenticated
  WITH CHECK (
    user_id = (SELECT auth.uid())
    AND (SELECT private.current_role()) IS NOT NULL
  );

DROP POLICY IF EXISTS notification_preferences_update ON public."NotificationPreferences";
CREATE POLICY notification_preferences_update ON public."NotificationPreferences"
  FOR UPDATE TO authenticated
  USING (user_id = (SELECT auth.uid()))
  WITH CHECK (user_id = (SELECT auth.uid()));

DROP POLICY IF EXISTS notification_preferences_delete ON public."NotificationPreferences";
CREATE POLICY notification_preferences_delete ON public."NotificationPreferences"
  FOR DELETE TO authenticated
  USING (user_id = (SELECT auth.uid()));

REVOKE ALL ON public."NotificationPreferences" FROM anon;
REVOKE ALL ON public."NotificationPreferences" FROM authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public."NotificationPreferences" TO authenticated;
GRANT ALL ON public."NotificationPreferences" TO service_role;

-- ── Public activity (missing bell sources only) ─────────────────────

CREATE TABLE IF NOT EXISTS public."NotificationActivity" (
  event_id uuid NOT NULL,
  recipient_user_id uuid NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  event_type text NOT NULL
    CHECK (event_type = ANY (private.notification_captured_event_types())),
  created_at timestamptz NOT NULL DEFAULT now(),
  request_id bigint,
  history_id bigint,
  in_app_key text NOT NULL,
  href text NOT NULL,
  presentation text NOT NULL DEFAULT 'default'
    CHECK (presentation = ANY (ARRAY['default', 'intake'])),
  PRIMARY KEY (event_id, recipient_user_id),
  CONSTRAINT notification_activity_in_app_key CHECK (in_app_key = ('event:' || event_id::text)),
  CONSTRAINT notification_activity_href CHECK (
    href ~ '^/maintenance/[0-9]+$'
    OR href ~ '^/messages\?thread=wo:[0-9]+$'
    OR href ~ '^/messages\?thread=office:[0-9a-fA-F-]{36}$'
  )
);

COMMENT ON TABLE public."NotificationActivity" IS
  'Recipient-scoped bell rows for intake/assignment/reschedule/release/reopen. Read key event:<uuid>. Clients cannot insert or reassign. SELECT requires current source authorization.';

CREATE INDEX IF NOT EXISTS notification_activity_recipient_idx
  ON public."NotificationActivity" (recipient_user_id, created_at DESC);

ALTER TABLE public."NotificationActivity" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."NotificationActivity" FORCE ROW LEVEL SECURITY;

-- Policies are created in 20261202170100 after the authorization helper exists.

REVOKE ALL ON public."NotificationActivity" FROM anon;
REVOKE ALL ON public."NotificationActivity" FROM authenticated;
GRANT SELECT ON public."NotificationActivity" TO authenticated;
GRANT ALL ON public."NotificationActivity" TO service_role;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime'
  ) THEN
    CREATE PUBLICATION supabase_realtime;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime'
      AND schemaname = 'public'
      AND tablename = 'NotificationActivity'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public."NotificationActivity";
  END IF;
END
$$;

ALTER TABLE public."NotificationActivity" REPLICA IDENTITY FULL;

NOTIFY pgrst, 'reload schema';
