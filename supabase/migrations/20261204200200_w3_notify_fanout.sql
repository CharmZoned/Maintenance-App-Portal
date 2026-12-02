-- Wave 3 / WS-6: server-side fan-out of workflow events (contract §2.2, plan §12).
--
-- private.fanout_workflow_event(p_event_id bigint) → integer (rows written)
--   Reads one MaintenanceWorkflowEvents row and writes NotificationRecipients for the
--   people plan §12 names for that event type. It runs in the caller's transaction:
--   private.v2_finish calls it at the end of every v2 workflow RPC (next migration), the
--   sweeps call it for reminders and expiries, and a trigger covers the two tenant RPCs that
--   write their event directly. Rules:
--     * never the actor (actor_user_id);
--     * the office is one voice: when an admin acts, no admin is notified; otherwise every
--       APPROVED admin is, filtered by Staff.gets_request_alerts (matched on the login email)
--       for new requests;
--     * workers only for their own offers and jobs (the offer's staff_id, the assigned or
--       offered worker); landlords only for their own properties (the property owner, or
--       the landlord an approval is addressed to); the tenant is the reporting tenant;
--     * a recipient must have an approved login with the role that matches the audience;
--     * text is rendered by private.notification_text from an AUDIENCE-SCOPED payload: the
--       only amount in a worker payload is their own comp, in a landlord payload the landlord
--       price / their own invoice, and a tenant payload has no amount at all;
--     * dedupe: UNIQUE (event_id, user_id) — ON CONFLICT DO NOTHING, so calling the fan-out
--       twice for one event is harmless, and the first (most actionable) row per user wins;
--     * email: one NotificationDeliveries row per new recipient row when email is switched
--       on (Settings.notifications_email_enabled, default off: no row at all) and the user's
--       NotificationPreferences allow it (exact kind, else '*', else allowed).
--   Unknown event types notify nobody.
--
-- HOOK FOR FINANCE (WS-5) AND LATER RPCS
--   * A RPC that ends with private.v2_finish(...) gets the fan-out for free.
--   * A RPC that inserts its own MaintenanceWorkflowEvents row calls, in the same
--     transaction:   INSERT ... RETURNING id INTO v_event_id;
--                    PERFORM private.fanout_workflow_event(v_event_id);
--     (a payout batch writes one event per request and fans each out).
--   * Finance event types already understood (payload keys in brackets, amounts in cents):
--       invoice_issued    → owner landlord        [landlord_id, invoice_number, total_cents]
--       payment_recorded  → owner landlord + admins (unless an admin acted)
--                                                  [landlord_id, invoice_number, amount_cents]
--       payout_recorded   → the worker            [staff_id, amount_cents]
--     request_id should be set on the event (the request title is used in the copy).

-- ── Recipients ──────────────────────────────────────────────────────

-- Approved admins. p_alerts_only: drop admins whose Staff row (matched on the login email)
-- has gets_request_alerts = false; an admin with no Staff row keeps the column default (true).
CREATE OR REPLACE FUNCTION private.notify_admin_users(p_alerts_only boolean DEFAULT false)
RETURNS SETOF uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT ur.user_id
  FROM public.user_roles AS ur
  JOIN auth.users AS u ON u.id = ur.user_id
  WHERE ur.role = 'admin'::public.app_role
    AND ur.account_status = 'approved'
    AND (
      NOT p_alerts_only
      OR NOT EXISTS (
        SELECT 1 FROM public."Staff" AS s
        WHERE lower(s.email) = lower(u.email) AND s.gets_request_alerts = false
      )
    )
  ORDER BY ur.user_id
$function$;

REVOKE ALL ON FUNCTION private.notify_admin_users(boolean) FROM public, anon, authenticated;

-- The reporting tenant's login (NULL for a landlord- or office-filed request).
CREATE OR REPLACE FUNCTION private.notify_tenant_user(p_request_id bigint)
RETURNS uuid
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT ur.user_id
  FROM public."MaintenanceRequests" AS request
  JOIN public.user_roles AS ur
    ON ur.tenant_id = request.submitted_by_tenant_id AND ur.role = 'tenant'::public.app_role
  WHERE request.id = p_request_id
  ORDER BY (ur.account_status = 'approved') DESC
  LIMIT 1
$function$;

REVOKE ALL ON FUNCTION private.notify_tenant_user(bigint) FROM public, anon, authenticated;

-- Write one recipient row (and its email delivery). NULL when skipped or already there.
CREATE OR REPLACE FUNCTION private.notify_deliver(
  p_event_id bigint,
  p_dedupe_key text,
  p_user uuid,
  p_audience text,
  p_kind text,
  p_payload jsonb,
  p_href text,
  p_actor uuid
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_role public.app_role;
  v_text jsonb;
  v_id bigint;
  v_email boolean;
BEGIN
  IF p_user IS NULL OR p_user IS NOT DISTINCT FROM p_actor THEN
    RETURN NULL;
  END IF;
  v_role := CASE p_audience
              WHEN 'admin' THEN 'admin'::public.app_role
              WHEN 'worker' THEN 'maintenance'::public.app_role
              WHEN 'landlord' THEN 'landlord'::public.app_role
              WHEN 'tenant' THEN 'tenant'::public.app_role
            END;
  IF v_role IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.user_roles AS ur
    WHERE ur.user_id = p_user AND ur.role = v_role AND ur.account_status = 'approved'
  ) THEN
    RETURN NULL;
  END IF;

  -- Defence in depth: a tenant payload never carries an amount.
  v_text := private.notification_text(
    p_kind, p_audience,
    CASE WHEN p_audience = 'tenant' THEN COALESCE(p_payload, '{}'::jsonb) - 'amount' ELSE p_payload END
  );

  IF p_event_id IS NOT NULL THEN
    INSERT INTO public."NotificationRecipients" (event_id, user_id, audience, kind, title, body, href, dedupe_key)
    VALUES (p_event_id, p_user, p_audience, p_kind, v_text ->> 'title', v_text ->> 'body', p_href, p_dedupe_key)
    ON CONFLICT (event_id, user_id) DO NOTHING
    RETURNING id INTO v_id;
  ELSE
    INSERT INTO public."NotificationRecipients" (event_id, user_id, audience, kind, title, body, href, dedupe_key)
    VALUES (NULL, p_user, p_audience, p_kind, v_text ->> 'title', v_text ->> 'body', p_href, p_dedupe_key)
    ON CONFLICT (user_id, dedupe_key) DO NOTHING
    RETURNING id INTO v_id;
  END IF;

  IF v_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT pref.email INTO v_email
  FROM public."NotificationPreferences" AS pref
  WHERE pref.user_id = p_user AND pref.kind IN (p_kind, '*')
  ORDER BY (pref.kind = p_kind) DESC
  LIMIT 1;

  -- Email is dark unless switched on: no outbox row at all while it is off.
  IF COALESCE(v_email, true) AND private.notifications_email_enabled() THEN
    INSERT INTO public."NotificationDeliveries" (recipient_id, channel, status, idempotency_key)
    VALUES (v_id, 'email', 'pending', 'email:' || v_id)
    ON CONFLICT (idempotency_key) DO NOTHING;
  END IF;

  RETURN v_id;
END;
$function$;

COMMENT ON FUNCTION private.notify_deliver(bigint, text, uuid, text, text, jsonb, text, uuid) IS
  'Writes one NotificationRecipients row (text from notification_text for the audience) unless the user is the actor, has no approved login of the audience''s role, or already has a row for this event / dedupe key; then a pending email delivery when email is switched on (Settings.notifications_email_enabled) and their preference allows it. Returns the new row id or NULL.';

REVOKE ALL ON FUNCTION private.notify_deliver(bigint, text, uuid, text, text, jsonb, text, uuid)
  FROM public, anon, authenticated;

-- Every approved admin (one office voice: nobody when an admin acted).
CREATE OR REPLACE FUNCTION private.notify_admins(
  p_event_id bigint,
  p_dedupe_key text,
  p_kind text,
  p_payload jsonb,
  p_href text,
  p_actor uuid,
  p_actor_role text,
  p_alerts_only boolean DEFAULT false
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_user uuid;
  v_n integer := 0;
BEGIN
  IF p_actor_role = 'admin' THEN
    RETURN 0;
  END IF;
  FOR v_user IN SELECT private.notify_admin_users(p_alerts_only) LOOP
    IF private.notify_deliver(p_event_id, p_dedupe_key, v_user, 'admin', p_kind, p_payload, p_href, p_actor) IS NOT NULL THEN
      v_n := v_n + 1;
    END IF;
  END LOOP;
  RETURN v_n;
END;
$function$;

REVOKE ALL ON FUNCTION private.notify_admins(bigint, text, text, jsonb, text, uuid, text, boolean)
  FROM public, anon, authenticated;

-- ── The fan-out ─────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.fanout_workflow_event(p_event_id bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  e public."MaintenanceWorkflowEvents";
  r public."MaintenanceRequests";
  w public."MaintenanceRequestWorkflow";
  v_offer public."MaintenanceJobOffers";
  v_approval public."LandlordApprovals";
  v_version public."MaintenancePriceVersions";
  v_base jsonb;
  v_href text;
  v_actor uuid;
  v_role text;
  v_tenant uuid;
  v_landlord uuid;
  v_worker_staff bigint;
  v_action text;
  v_comp bigint;
  v_n integer := 0;
  v_staff bigint;
BEGIN
  SELECT * INTO e FROM public."MaintenanceWorkflowEvents" WHERE id = p_event_id;
  IF NOT FOUND THEN
    RETURN 0;
  END IF;

  v_actor := e.actor_user_id;
  v_role := e.actor_role;
  IF e.request_id IS NOT NULL THEN
    SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = e.request_id;
    SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = e.request_id;
    v_href := '/maintenance/' || e.request_id;
    v_tenant := private.notify_tenant_user(e.request_id);
    v_landlord := private.v2_landlord_user(private.v2_request_landlord(e.request_id));
    v_worker_staff := COALESCE(r.assigned_staff_id, w.offered_staff_id);
  END IF;
  v_base := jsonb_build_object('title', r.title, 'number', r.request_number, 'priority', r.priority);

  -- ── Shared: a newly requested owner approval (actionable, so it goes first and wins the
  --    per-user dedupe), and the job becoming authorized.
  IF e.payload ? 'approval_id' AND e.event_type <> 'emergency_declared' THEN
    SELECT * INTO v_approval FROM public."LandlordApprovals"
    WHERE id = NULLIF(e.payload ->> 'approval_id', '')::bigint AND request_id = e.request_id;
    IF FOUND AND v_approval.status = 'pending' THEN
      SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = v_approval.price_version_id;
      IF private.notify_deliver(
        e.id, NULL, private.v2_landlord_user(v_approval.landlord_id), 'landlord', 'approval_requested',
        v_base || jsonb_build_object('amount', v_approval.landlord_price_cents, 'approval_kind', v_version.kind),
        v_href, v_actor
      ) IS NOT NULL THEN v_n := v_n + 1; END IF;
    END IF;
  END IF;

  IF e.request_id IS NOT NULL
    AND e.to_state = 'authorized'
    AND e.from_state IN ('submitted', 'reviewing')
    AND e.event_type <> 'emergency_declared'
  THEN
    v_comp := (private.v2_baseline_version(e.request_id)).worker_comp_cents;
    IF private.notify_deliver(e.id, NULL, private.v2_staff_user(r.assigned_staff_id), 'worker', 'job_authorized',
         v_base || jsonb_build_object('amount', v_comp), v_href, v_actor) IS NOT NULL THEN v_n := v_n + 1; END IF;
    IF private.notify_deliver(e.id, NULL, v_tenant, 'tenant', 'request_moving', v_base, v_href, v_actor) IS NOT NULL
    THEN v_n := v_n + 1; END IF;
  END IF;

  -- ── Per event type (plan §12)
  CASE
  WHEN e.event_type = 'info_requested' THEN
    CASE e.payload ->> 'from'
    WHEN 'tenant' THEN
      v_n := v_n + (private.notify_deliver(e.id, NULL, v_tenant, 'tenant', 'info_requested', v_base, v_href, v_actor) IS NOT NULL)::int;
    WHEN 'worker' THEN
      v_n := v_n + (private.notify_deliver(e.id, NULL,
        private.v2_staff_user(COALESCE(NULLIF(e.payload ->> 'staff_id', '')::bigint, v_worker_staff)),
        'worker', 'info_requested', v_base, v_href, v_actor) IS NOT NULL)::int;
    WHEN 'landlord' THEN
      v_n := v_n + (private.notify_deliver(e.id, NULL, v_landlord, 'landlord', 'info_requested', v_base, v_href, v_actor) IS NOT NULL)::int;
    ELSE NULL;
    END CASE;

  WHEN e.event_type = 'info_provided' THEN
    v_n := v_n + private.notify_admins(e.id, NULL, 'info_provided',
      v_base || jsonb_build_object('by', e.payload ->> 'by'), v_href, v_actor, v_role);

  WHEN e.event_type IN ('offer_created', 'offer_admin_counter') THEN
    SELECT * INTO v_offer FROM public."MaintenanceJobOffers" WHERE id = e.entity_id AND request_id = e.request_id;
    IF FOUND THEN
      v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(v_offer.staff_id), 'worker', 'offer_new',
        v_base || jsonb_build_object(
          'amount', v_offer.worker_amount_cents,
          'action', CASE WHEN e.event_type = 'offer_admin_counter' THEN 'admin_counter' ELSE 'offer' END),
        v_href, v_actor) IS NOT NULL)::int;
    END IF;

  WHEN e.event_type IN ('offer_accept', 'offer_counter', 'offer_decline', 'offer_ask') THEN
    v_action := substr(e.event_type, 7);
    SELECT * INTO v_offer FROM public."MaintenanceJobOffers" WHERE id = e.entity_id;
    v_n := v_n + private.notify_admins(e.id, NULL, 'offer_response',
      v_base || jsonb_build_object(
        'action', v_action,
        'amount', CASE v_action
                    WHEN 'accept' THEN v_offer.worker_amount_cents
                    WHEN 'counter' THEN NULLIF(e.payload ->> 'counter_cents', '')::bigint
                  END),
      v_href, v_actor, v_role);

  WHEN e.event_type IN ('offer_admin_accept_counter', 'offer_admin_reject_counter') THEN
    SELECT * INTO v_offer FROM public."MaintenanceJobOffers" WHERE id = e.entity_id AND request_id = e.request_id;
    IF FOUND THEN
      v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(v_offer.staff_id), 'worker',
        CASE WHEN e.event_type = 'offer_admin_accept_counter' THEN 'counter_accepted' ELSE 'counter_declined' END,
        v_base || jsonb_build_object('amount', v_offer.worker_amount_cents), v_href, v_actor) IS NOT NULL)::int;
    END IF;

  WHEN e.event_type = 'offer_withdrawn' THEN
    -- The offers this transaction withdrew (updated_at = now() = the event's created_at).
    FOR v_staff IN
      SELECT DISTINCT offer.staff_id FROM public."MaintenanceJobOffers" AS offer
      WHERE offer.request_id = e.request_id AND offer.status = 'withdrawn'
        AND offer.updated_at = e.created_at AND offer.staff_id IS NOT NULL
    LOOP
      v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(v_staff), 'worker', 'offer_withdrawn',
        v_base, v_href, v_actor) IS NOT NULL)::int;
    END LOOP;

  WHEN e.event_type = 'reassigned' THEN
    v_staff := NULLIF(e.payload ->> 'previous_staff_id', '')::bigint;
    IF v_staff IS NOT NULL THEN
      v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(v_staff), 'worker', 'job_withdrawn',
        v_base, v_href, v_actor) IS NOT NULL)::int;
      -- The tenant only learns a technician once authorized (decision #13); a reassignment
      -- always follows authorization, so they were told.
      v_n := v_n + (private.notify_deliver(e.id, NULL, v_tenant, 'tenant', 'technician_changed', v_base, v_href, v_actor) IS NOT NULL)::int;
    END IF;

  WHEN e.event_type IN ('landlord_approve', 'landlord_reject', 'landlord_ask', 'landlord_reconsider') THEN
    v_action := substr(e.event_type, 10);
    SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = e.entity_id;
    v_n := v_n + private.notify_admins(e.id, NULL, 'landlord_response',
      v_base || jsonb_build_object(
        'action', v_action,
        'amount', CASE v_action
                    WHEN 'approve' THEN v_approval.landlord_price_cents
                    WHEN 'reconsider' THEN NULLIF(e.payload ->> 'target_cents', '')::bigint
                  END),
      v_href, v_actor, v_role);
    IF v_action = 'approve' AND v_role = 'admin' THEN
      -- A verbal approval the office recorded: the owner hears it was recorded.
      v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_landlord_user(v_approval.landlord_id), 'landlord',
        'approval_recorded', v_base || jsonb_build_object('amount', v_approval.landlord_price_cents),
        v_href, v_actor) IS NOT NULL)::int;
    END IF;
    IF v_action = 'approve' AND e.from_state = 'on_hold' AND e.to_state IN ('in_progress', 'scheduled') THEN
      -- A change order the owner approved: the job continues at the new comp.
      v_comp := (private.v2_baseline_version(e.request_id)).worker_comp_cents;
      v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(r.assigned_staff_id), 'worker',
        'job_authorized', v_base || jsonb_build_object('amount', v_comp, 'change_order', true),
        v_href, v_actor) IS NOT NULL)::int;
    END IF;

  WHEN e.event_type = 'emergency_declared' THEN
    SELECT * INTO v_version FROM public."MaintenancePriceVersions" WHERE id = e.entity_id AND request_id = e.request_id;
    SELECT * INTO v_approval FROM public."LandlordApprovals"
    WHERE id = NULLIF(e.payload ->> 'approval_id', '')::bigint AND request_id = e.request_id;
    v_n := v_n + (private.notify_deliver(e.id, NULL,
      COALESCE(private.v2_landlord_user(v_approval.landlord_id), v_landlord), 'landlord', 'emergency_declared',
      v_base || jsonb_build_object('amount', v_version.landlord_price_cents), v_href, v_actor) IS NOT NULL)::int;
    v_n := v_n + (private.notify_deliver(e.id, NULL,
      private.v2_staff_user(COALESCE(NULLIF(e.payload ->> 'staff_id', '')::bigint, r.assigned_staff_id)), 'worker',
      'emergency_job', v_base || jsonb_build_object('amount', v_version.worker_comp_cents), v_href, v_actor) IS NOT NULL)::int;
    v_n := v_n + (private.notify_deliver(e.id, NULL, v_tenant, 'tenant', 'request_moving', v_base, v_href, v_actor) IS NOT NULL)::int;
    v_n := v_n + private.notify_admins(e.id, NULL, 'emergency_declared', v_base, v_href, v_actor, v_role);

  WHEN e.event_type IN ('emergency_ratify', 'emergency_dispute') THEN
    v_n := v_n + private.notify_admins(e.id, NULL, 'emergency_response',
      v_base || jsonb_build_object('action', substr(e.event_type, 11)), v_href, v_actor, v_role);

  WHEN e.event_type = 'visit_scheduled' THEN
    v_n := v_n + (private.notify_deliver(e.id, NULL, v_tenant, 'tenant', 'visit_scheduled', v_base, v_href, v_actor) IS NOT NULL)::int;
    v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(r.assigned_staff_id), 'worker',
      'visit_scheduled', v_base, v_href, v_actor) IS NOT NULL)::int;

  WHEN e.event_type IN ('work_started', 'work_held', 'work_resumed', 'change_order_proposed') THEN
    v_action := CASE e.event_type
                  WHEN 'work_started' THEN 'work_started'
                  WHEN 'work_held' THEN 'work_on_hold'
                  WHEN 'work_resumed' THEN 'work_resumed'
                  ELSE 'change_order_proposed'
                END;
    IF e.event_type = 'work_started' THEN
      v_n := v_n + (private.notify_deliver(e.id, NULL, v_tenant, 'tenant', v_action, v_base, v_href, v_actor) IS NOT NULL)::int;
    END IF;
    v_n := v_n + private.notify_admins(e.id, NULL, v_action, v_base, v_href, v_actor, v_role);
    v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(r.assigned_staff_id), 'worker',
      v_action, v_base, v_href, v_actor) IS NOT NULL)::int;

  WHEN e.event_type IN ('change_order_accept', 'change_order_reject') THEN
    v_action := substr(e.event_type, 14);
    IF v_action = 'reject' THEN
      v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(r.assigned_staff_id), 'worker',
        'change_order_decided', v_base || jsonb_build_object('action', 'reject'), v_href, v_actor) IS NOT NULL)::int;
    ELSIF NULLIF(e.payload ->> 'offer_id', '') IS NOT NULL THEN
      -- The comp changed: the worker gets a change-order offer to accept first.
      SELECT * INTO v_offer FROM public."MaintenanceJobOffers"
      WHERE id = (e.payload ->> 'offer_id')::bigint AND request_id = e.request_id;
      v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(v_offer.staff_id), 'worker', 'offer_new',
        v_base || jsonb_build_object('amount', v_offer.worker_amount_cents, 'change_order', true),
        v_href, v_actor) IS NOT NULL)::int;
    ELSIF NULLIF(e.payload ->> 'approval_id', '') IS NOT NULL THEN
      -- Material: the owner was asked (above); the worker hears the office accepted it.
      v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(r.assigned_staff_id), 'worker',
        'change_order_decided', v_base || jsonb_build_object('action', 'accept'), v_href, v_actor) IS NOT NULL)::int;
    ELSE
      -- Not material: approved at once; the worker continues, the owner is told the new price.
      v_comp := (private.v2_baseline_version(e.request_id)).worker_comp_cents;
      v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(r.assigned_staff_id), 'worker',
        'job_authorized', v_base || jsonb_build_object('amount', v_comp, 'change_order', true),
        v_href, v_actor) IS NOT NULL)::int;
      SELECT * INTO v_version FROM public."MaintenancePriceVersions"
      WHERE id = NULLIF(e.payload ->> 'version_id', '')::bigint AND request_id = e.request_id;
      v_n := v_n + (private.notify_deliver(e.id, NULL, v_landlord, 'landlord', 'change_order_decided',
        v_base || jsonb_build_object('amount', v_version.landlord_price_cents, 'action', 'accept'),
        v_href, v_actor) IS NOT NULL)::int;
    END IF;

  WHEN e.event_type = 'work_completed' THEN
    v_n := v_n + private.notify_admins(e.id, NULL, 'work_completed', v_base, v_href, v_actor, v_role);
    v_n := v_n + (private.notify_deliver(e.id, NULL, v_tenant, 'tenant', 'work_completed', v_base, v_href, v_actor) IS NOT NULL)::int;
    -- If a final price went to the owner, their approval row (above) already won the dedupe.
    v_n := v_n + (private.notify_deliver(e.id, NULL, v_landlord, 'landlord', 'work_completed', v_base, v_href, v_actor) IS NOT NULL)::int;

  WHEN e.event_type IN ('closed', 'reopened', 'cancelled') THEN
    v_action := CASE e.event_type WHEN 'closed' THEN 'request_closed' WHEN 'reopened' THEN 'request_reopened'
                                  ELSE 'request_cancelled' END;
    v_n := v_n + (private.notify_deliver(e.id, NULL, v_tenant, 'tenant', v_action, v_base, v_href, v_actor) IS NOT NULL)::int;
    v_n := v_n + (private.notify_deliver(e.id, NULL, v_landlord, 'landlord', v_action, v_base, v_href, v_actor) IS NOT NULL)::int;
    -- The worker on the job; for a cancel before assignment, the worker holding the offer.
    v_staff := COALESCE(
      r.assigned_staff_id,
      CASE WHEN e.event_type = 'cancelled' THEN w.offered_staff_id END,
      CASE WHEN e.event_type = 'cancelled' THEN (
        SELECT offer.staff_id FROM public."MaintenanceJobOffers" AS offer
        WHERE offer.request_id = e.request_id AND offer.status = 'withdrawn' AND offer.updated_at = e.created_at
        ORDER BY offer.id DESC LIMIT 1
      ) END
    );
    v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(v_staff), 'worker', v_action,
      v_base, v_href, v_actor) IS NOT NULL)::int;
    v_n := v_n + private.notify_admins(e.id, NULL, v_action,
      v_base || jsonb_build_object('by', v_role), v_href, v_actor, v_role);

  WHEN e.event_type IN ('tenant_confirmed_fixed', 'tenant_not_fixed') THEN
    v_n := v_n + private.notify_admins(e.id, NULL, 'tenant_fix_response',
      v_base || jsonb_build_object('action', CASE WHEN e.event_type = 'tenant_confirmed_fixed' THEN 'confirmed' ELSE 'not_fixed' END),
      v_href, v_actor, v_role);

  -- ── Sweeps (private.run_workflow_sweeps)
  WHEN e.event_type = 'offer_reminder' THEN
    SELECT * INTO v_offer FROM public."MaintenanceJobOffers" WHERE id = e.entity_id;
    v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(v_offer.staff_id), 'worker', 'offer_reminder',
      v_base || jsonb_build_object('amount', v_offer.worker_amount_cents, 'threshold', e.payload ->> 'threshold'),
      v_href, v_actor) IS NOT NULL)::int;

  WHEN e.event_type = 'approval_reminder' THEN
    SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = e.entity_id;
    v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_landlord_user(v_approval.landlord_id), 'landlord',
      'approval_reminder',
      v_base || jsonb_build_object('amount', v_approval.landlord_price_cents, 'threshold', e.payload ->> 'threshold'),
      v_href, v_actor) IS NOT NULL)::int;

  WHEN e.event_type = 'offer_expired' THEN
    SELECT * INTO v_offer FROM public."MaintenanceJobOffers" WHERE id = e.entity_id;
    v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_staff_user(v_offer.staff_id), 'worker', 'offer_expired',
      v_base, v_href, v_actor) IS NOT NULL)::int;
    v_n := v_n + private.notify_admins(e.id, NULL, 'offer_expired', v_base, v_href, v_actor, v_role);

  WHEN e.event_type = 'approval_expired' THEN
    SELECT * INTO v_approval FROM public."LandlordApprovals" WHERE id = e.entity_id;
    v_n := v_n + (private.notify_deliver(e.id, NULL, private.v2_landlord_user(v_approval.landlord_id), 'landlord',
      'approval_expired', v_base, v_href, v_actor) IS NOT NULL)::int;
    v_n := v_n + private.notify_admins(e.id, NULL, 'approval_expired', v_base, v_href, v_actor, v_role);

  WHEN e.event_type = 'emergency_expired' THEN
    v_n := v_n + private.notify_admins(e.id, NULL, 'emergency_expired', v_base, v_href, v_actor, v_role);

  WHEN e.event_type = 'invoice_overdue' THEN
    v_n := v_n + (private.notify_deliver(e.id, NULL,
      private.v2_landlord_user(NULLIF(e.payload ->> 'landlord_id', '')::bigint), 'landlord', 'invoice_overdue',
      -- The outstanding balance, never the invoice total.
      v_base || jsonb_build_object('amount', NULLIF(e.payload ->> 'balance_cents', '')::bigint,
                                   'invoice_number', e.payload ->> 'invoice_number'),
      v_href, v_actor) IS NOT NULL)::int;

  WHEN e.event_type = 'invoice_overdue_digest' THEN
    v_n := v_n + private.notify_admins(e.id, NULL, 'invoice_overdue_digest',
      jsonb_build_object('count', e.payload ->> 'count', 'amount', NULLIF(e.payload ->> 'balance_cents', '')::bigint),
      '/finance', v_actor, v_role);

  -- ── Finance (WS-5 emits these; see the header)
  WHEN e.event_type = 'invoice_issued' THEN
    v_n := v_n + (private.notify_deliver(e.id, NULL,
      private.v2_landlord_user(NULLIF(e.payload ->> 'landlord_id', '')::bigint), 'landlord', 'invoice_issued',
      v_base || jsonb_build_object('amount', NULLIF(e.payload ->> 'total_cents', '')::bigint,
                                   'invoice_number', e.payload ->> 'invoice_number'),
      v_href, v_actor) IS NOT NULL)::int;

  WHEN e.event_type = 'payment_recorded' THEN
    v_n := v_n + (private.notify_deliver(e.id, NULL,
      private.v2_landlord_user(NULLIF(e.payload ->> 'landlord_id', '')::bigint), 'landlord', 'payment_recorded',
      v_base || jsonb_build_object('amount', NULLIF(e.payload ->> 'amount_cents', '')::bigint,
                                   'invoice_number', e.payload ->> 'invoice_number'),
      v_href, v_actor) IS NOT NULL)::int;
    v_n := v_n + private.notify_admins(e.id, NULL, 'payment_recorded',
      v_base || jsonb_build_object('amount', NULLIF(e.payload ->> 'amount_cents', '')::bigint), v_href, v_actor, v_role);

  WHEN e.event_type = 'payout_recorded' THEN
    v_n := v_n + (private.notify_deliver(e.id, NULL,
      private.v2_staff_user(NULLIF(e.payload ->> 'staff_id', '')::bigint), 'worker', 'payout_recorded',
      v_base || jsonb_build_object('amount', NULLIF(e.payload ->> 'amount_cents', '')::bigint),
      v_href, v_actor) IS NOT NULL)::int;

  ELSE
    -- triaged, landlord_repriced (its approval is handled above), unknown types: nobody else.
    NULL;
  END CASE;

  RETURN v_n;
END;
$function$;

COMMENT ON FUNCTION private.fanout_workflow_event(bigint) IS
  'Plan §12 fan-out of one MaintenanceWorkflowEvents row into NotificationRecipients (per-audience text, never the actor, office = one voice, workers/landlords only for their own offers/jobs/properties, dedupe on (event_id, user_id)). Call it in the same transaction as the event insert; v2_finish does. Returns rows written.';

REVOKE ALL ON FUNCTION private.fanout_workflow_event(bigint) FROM public, anon, authenticated;

-- Same, but a notification bug never undoes the workflow action that triggered it: errors
-- other than concurrency ones roll back the fan-out's own writes (savepoint), are recorded
-- in private.notification_failures (admin-visible) and raised as a WARNING.
CREATE OR REPLACE FUNCTION private.fanout_workflow_event_safe(p_event_id bigint)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  RETURN private.fanout_workflow_event(p_event_id);
EXCEPTION
  WHEN serialization_failure OR deadlock_detected OR lock_not_available OR query_canceled THEN
    RAISE;
  WHEN OTHERS THEN
    RAISE WARNING 'notification fan-out failed for workflow event %: % (%)', p_event_id, SQLERRM, SQLSTATE;
    PERFORM private.log_notification_failure(
      'fanout_workflow_event', p_event_id,
      (SELECT event.request_id FROM public."MaintenanceWorkflowEvents" AS event WHERE event.id = p_event_id),
      SQLSTATE, SQLERRM
    );
    RETURN 0;
END;
$function$;

COMMENT ON FUNCTION private.fanout_workflow_event_safe(bigint) IS
  'private.fanout_workflow_event in a savepoint: a failure writes no notification, is recorded in private.notification_failures (admin_list_notification_failures) and raised as a WARNING, so the workflow action still commits. Concurrency errors are re-raised.';

REVOKE ALL ON FUNCTION private.fanout_workflow_event_safe(bigint) FROM public, anon, authenticated;
