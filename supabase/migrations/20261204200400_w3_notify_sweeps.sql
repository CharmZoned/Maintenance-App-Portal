-- Wave 3 / WS-6: reminder and expiry sweeps (contract §2.3; plan §12; decision #8).
--
-- private.run_workflow_sweeps(p_now timestamptz DEFAULT now()) → jsonb counts
--   Idempotent: every notification it causes hangs off a MaintenanceWorkflowEvents row whose
--   dedupe_key is UNIQUE, written with ON CONFLICT DO NOTHING; a second run with the same (or a
--   later) p_now writes nothing new for the same threshold. Each step:
--   1. Reminders, offers ('open') and owner approvals ('pending'), window = [start, expires_at]
--      (offer start: latest of created_at / responded_at; approval start: requested_at):
--        '50'  — from the half-way point until T-2h       dedupe remind:offer:<id>:50
--        't2h' — from T-2h until expiry                    dedupe remind:offer:<id>:t2h
--      Never both in one run (a short window, e.g. the 4h urgent TTL, gets only 't2h').
--      Recipient: the offer's worker (own comp) / the approval's landlord (landlord price).
--   2. Expiry: an 'open' offer / 'pending' approval with expires_at <= p_now becomes 'expired'
--      (the W1 status guards allow both; the offer also gets an 'expire' offer event), the
--      admin queue columns are refreshed, and the admins plus the worker / owner are told.
--      dedupe expire:offer:<id> / expire:approval:<id>. The request row is locked first with
--      SKIP LOCKED: a request a workflow RPC is working on is left for the next run.
--   3. Emergencies past emergency_until on a request that is still open and still has no
--      approved price: escalated to the admins (no state change; the approval backstop
--      already stops work). dedupe expire:emergency:<request>:<epoch of emergency_until>.
--   4. Unpaid invoices past due — ONLY when the finance tables exist (WS-5 builds them in
--      parallel; they are absent on this branch). Guarded by to_regclass and, because the
--      column names are WS-5's, by a sub-block that skips the step on undefined_column /
--      undefined_table. Assumed shape: public."MaintenanceInvoices"(id, request_id,
--      landlord_id, invoice_number, total_cents, due_date, status) with status NOT IN
--      ('draft', 'void', 'voided', 'paid'), and, when present,
--      public."MaintenanceRequestFinancials"(request_id, landlord_billing_status) in
--      ('invoiced', 'partially_paid'). Sends a landlord reminder once per invoice
--      (remind:invoice:<id>:overdue) and one admin digest per day (digest:invoices:<date>).
--   The result says what each step did, and "invoices": "skipped" when step 4 did not run.
--
-- Sweep events are system events: actor_user_id NULL, actor_role 'system'.
-- Scheduling: 20261204200600_w3_pg_cron_sweeps.sql (only where pg_cron is installed). Tests
-- call this function directly.

CREATE OR REPLACE FUNCTION private.sweep_event(
  p_request_id bigint,
  p_event_type text,
  p_axis text,
  p_stage text,
  p_entity text,
  p_entity_id bigint,
  p_payload jsonb,
  p_dedupe_key text
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_id bigint;
BEGIN
  INSERT INTO public."MaintenanceWorkflowEvents" (
    request_id, event_type, axis, from_state, to_state, entity, entity_id,
    actor_user_id, actor_role, payload, dedupe_key
  ) VALUES (
    p_request_id, p_event_type, p_axis, p_stage, p_stage, p_entity, p_entity_id,
    NULL, 'system', COALESCE(p_payload, '{}'::jsonb) || jsonb_build_object('rpc', 'run_workflow_sweeps'), p_dedupe_key
  )
  ON CONFLICT (dedupe_key) DO NOTHING
  RETURNING id INTO v_id;

  IF v_id IS NOT NULL THEN
    PERFORM private.fanout_workflow_event_safe(v_id);
  END IF;
  RETURN v_id;
END;
$function$;

COMMENT ON FUNCTION private.sweep_event(bigint, text, text, text, text, bigint, jsonb, text) IS
  'Writes one system workflow event with a dedupe key (nothing if the key exists) and fans it out. Returns the new event id or NULL.';

REVOKE ALL ON FUNCTION private.sweep_event(bigint, text, text, text, text, bigint, jsonb, text)
  FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.run_workflow_sweeps(p_now timestamptz DEFAULT now())
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_now timestamptz := COALESCE(p_now, now());
  rec record;
  v_start timestamptz;
  v_threshold text;
  v_reminders integer := 0;
  v_offers_expired integer := 0;
  v_approvals_expired integer := 0;
  v_emergencies integer := 0;
  v_invoices text := 'skipped';
  v_invoice_reminders integer := 0;
  v_digest_count integer := 0;
  v_digest_total bigint := 0;
  v_stage text;
  v_status text;
  v_has_financials boolean;
BEGIN
  -- ── 1. Reminders ──────────────────────────────────────────────────
  FOR rec IN
    SELECT offer.id, offer.request_id, offer.staff_id, offer.expires_at,
           GREATEST(offer.created_at, COALESCE(offer.responded_at, offer.created_at)) AS started_at,
           request.work_stage
    FROM public."MaintenanceJobOffers" AS offer
    JOIN public."MaintenanceRequests" AS request ON request.id = offer.request_id
    WHERE offer.status = 'open'
      AND offer.expires_at IS NOT NULL
      AND offer.expires_at > v_now
      AND request.workflow_version = 2
    ORDER BY offer.id
  LOOP
    v_threshold := CASE
      WHEN v_now >= rec.expires_at - interval '2 hours' THEN 't2h'
      WHEN v_now >= rec.started_at + (rec.expires_at - rec.started_at) / 2 THEN '50'
    END;
    IF v_threshold IS NOT NULL AND private.sweep_event(
      rec.request_id, 'offer_reminder', 'approval', rec.work_stage, 'MaintenanceJobOffers', rec.id,
      jsonb_build_object('threshold', v_threshold, 'expires_at', rec.expires_at, 'staff_id', rec.staff_id),
      'remind:offer:' || rec.id || ':' || v_threshold
    ) IS NOT NULL THEN
      v_reminders := v_reminders + 1;
    END IF;
  END LOOP;

  FOR rec IN
    SELECT approval.id, approval.request_id, approval.landlord_id, approval.expires_at,
           COALESCE(approval.requested_at, approval.created_at) AS started_at,
           request.work_stage
    FROM public."LandlordApprovals" AS approval
    JOIN public."MaintenanceRequests" AS request ON request.id = approval.request_id
    WHERE approval.status = 'pending'
      AND approval.expires_at IS NOT NULL
      AND approval.expires_at > v_now
      AND request.workflow_version = 2
    ORDER BY approval.id
  LOOP
    v_threshold := CASE
      WHEN v_now >= rec.expires_at - interval '2 hours' THEN 't2h'
      WHEN v_now >= rec.started_at + (rec.expires_at - rec.started_at) / 2 THEN '50'
    END;
    IF v_threshold IS NOT NULL AND private.sweep_event(
      rec.request_id, 'approval_reminder', 'approval', rec.work_stage, 'LandlordApprovals', rec.id,
      jsonb_build_object('threshold', v_threshold, 'expires_at', rec.expires_at, 'landlord_id', rec.landlord_id),
      'remind:approval:' || rec.id || ':' || v_threshold
    ) IS NOT NULL THEN
      v_reminders := v_reminders + 1;
    END IF;
  END LOOP;

  -- ── 2. Expiry ─────────────────────────────────────────────────────
  FOR rec IN
    SELECT offer.id, offer.request_id
    FROM public."MaintenanceJobOffers" AS offer
    JOIN public."MaintenanceRequests" AS request ON request.id = offer.request_id
    WHERE offer.status = 'open'
      AND offer.expires_at IS NOT NULL
      AND offer.expires_at <= v_now
      AND request.workflow_version = 2
    ORDER BY offer.id
  LOOP
    -- Lock the request like a workflow RPC does; skip it if one is running.
    SELECT request.work_stage INTO v_stage
    FROM public."MaintenanceRequests" AS request
    WHERE request.id = rec.request_id
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    SELECT offer.status INTO v_status FROM public."MaintenanceJobOffers" AS offer WHERE offer.id = rec.id FOR UPDATE;
    IF v_status IS DISTINCT FROM 'open' THEN
      CONTINUE;
    END IF;

    UPDATE public."MaintenanceJobOffers" SET status = 'expired' WHERE id = rec.id;
    PERFORM private.v2_offer_event(rec.id, 'expire', NULL, NULL, 'system');
    PERFORM private.v2_sync_workflow_action(rec.request_id);
    PERFORM private.sweep_event(
      rec.request_id, 'offer_expired', 'approval', v_stage, 'MaintenanceJobOffers', rec.id,
      '{}'::jsonb, 'expire:offer:' || rec.id
    );
    v_offers_expired := v_offers_expired + 1;
  END LOOP;

  FOR rec IN
    SELECT approval.id, approval.request_id
    FROM public."LandlordApprovals" AS approval
    JOIN public."MaintenanceRequests" AS request ON request.id = approval.request_id
    WHERE approval.status = 'pending'
      AND approval.expires_at IS NOT NULL
      AND approval.expires_at <= v_now
      AND request.workflow_version = 2
    ORDER BY approval.id
  LOOP
    SELECT request.work_stage INTO v_stage
    FROM public."MaintenanceRequests" AS request
    WHERE request.id = rec.request_id
    FOR UPDATE SKIP LOCKED;
    IF NOT FOUND THEN
      CONTINUE;
    END IF;
    SELECT approval.status INTO v_status FROM public."LandlordApprovals" AS approval WHERE approval.id = rec.id FOR UPDATE;
    IF v_status IS DISTINCT FROM 'pending' THEN
      CONTINUE;
    END IF;

    UPDATE public."LandlordApprovals" SET status = 'expired' WHERE id = rec.id;
    PERFORM private.v2_sync_workflow_action(rec.request_id);
    PERFORM private.sweep_event(
      rec.request_id, 'approval_expired', 'approval', v_stage, 'LandlordApprovals', rec.id,
      '{}'::jsonb, 'expire:approval:' || rec.id
    );
    v_approvals_expired := v_approvals_expired + 1;
  END LOOP;

  -- ── 3. Expired emergencies ────────────────────────────────────────
  FOR rec IN
    SELECT workflow.request_id, workflow.emergency_until, request.work_stage
    FROM public."MaintenanceRequestWorkflow" AS workflow
    JOIN public."MaintenanceRequests" AS request ON request.id = workflow.request_id
    WHERE workflow.emergency_version_id IS NOT NULL
      AND workflow.emergency_until <= v_now
      AND workflow.approved_price_version_id IS NULL
      AND request.work_stage NOT IN ('work_completed', 'closed', 'cancelled')
    ORDER BY workflow.request_id
  LOOP
    IF private.sweep_event(
      rec.request_id, 'emergency_expired', 'approval', rec.work_stage, 'MaintenanceRequestWorkflow', rec.request_id,
      jsonb_build_object('emergency_until', rec.emergency_until),
      'expire:emergency:' || rec.request_id || ':' || floor(extract(epoch FROM rec.emergency_until))::bigint
    ) IS NOT NULL THEN
      v_emergencies := v_emergencies + 1;
    END IF;
  END LOOP;

  -- ── 4. Unpaid invoices past due (only once WS-5's tables exist) ───
  IF to_regclass('public."MaintenanceInvoices"') IS NOT NULL THEN
    v_has_financials := to_regclass('public."MaintenanceRequestFinancials"') IS NOT NULL;
    BEGIN
      FOR rec IN EXECUTE format(
        $q$
          SELECT invoice.id, invoice.request_id, invoice.landlord_id, invoice.invoice_number::text AS invoice_number,
                 invoice.total_cents::bigint AS total_cents, request.work_stage
          FROM public."MaintenanceInvoices" AS invoice
          LEFT JOIN public."MaintenanceRequests" AS request ON request.id = invoice.request_id
          WHERE invoice.status::text NOT IN ('draft', 'void', 'voided', 'paid')
            AND invoice.due_date < ($1 AT TIME ZONE 'UTC')::date
            %s
          ORDER BY invoice.id
        $q$,
        CASE WHEN v_has_financials THEN
          $f$AND EXISTS (
               SELECT 1 FROM public."MaintenanceRequestFinancials" AS fin
               WHERE fin.request_id = invoice.request_id
                 AND fin.landlord_billing_status::text IN ('invoiced', 'partially_paid'))$f$
        ELSE '' END
      ) USING v_now
      LOOP
        v_digest_count := v_digest_count + 1;
        v_digest_total := v_digest_total + COALESCE(rec.total_cents, 0);
        IF private.sweep_event(
          rec.request_id, 'invoice_overdue', 'financial', rec.work_stage, 'MaintenanceInvoices', rec.id,
          jsonb_build_object('landlord_id', rec.landlord_id, 'invoice_number', rec.invoice_number,
                             'total_cents', rec.total_cents),
          'remind:invoice:' || rec.id || ':overdue'
        ) IS NOT NULL THEN
          v_invoice_reminders := v_invoice_reminders + 1;
        END IF;
      END LOOP;

      IF v_digest_count > 0 THEN
        PERFORM private.sweep_event(
          NULL, 'invoice_overdue_digest', 'financial', NULL, NULL, NULL,
          jsonb_build_object('count', v_digest_count, 'total_cents', v_digest_total),
          'digest:invoices:' || to_char(v_now AT TIME ZONE 'UTC', 'YYYY-MM-DD')
        );
      END IF;
      v_invoices := 'checked';
    EXCEPTION
      WHEN undefined_column OR undefined_table OR undefined_function OR invalid_text_representation THEN
        RAISE WARNING 'run_workflow_sweeps: invoice step skipped (%: %)', SQLSTATE, SQLERRM;
        v_invoices := 'skipped';
    END;
  END IF;

  RETURN jsonb_build_object(
    'now', v_now,
    'reminders', v_reminders,
    'offers_expired', v_offers_expired,
    'approvals_expired', v_approvals_expired,
    'emergencies_escalated', v_emergencies,
    'invoices', v_invoices,
    'invoice_reminders', v_invoice_reminders,
    'overdue_invoices', v_digest_count
  );
END;
$function$;

COMMENT ON FUNCTION private.run_workflow_sweeps(timestamptz) IS
  'Idempotent reminder/expiry sweep (plan §12, decision #8): offer/approval reminders at 50% and T-2h, offer/approval expiry (+ admin notification), expired emergencies to admins, and — only when WS-5''s invoice tables exist — overdue invoices (landlord reminder + daily admin digest). Dedupe keys on MaintenanceWorkflowEvents. Scheduled by pg_cron where installed; tests call it directly.';

REVOKE ALL ON FUNCTION private.run_workflow_sweeps(timestamptz) FROM public, anon, authenticated;
