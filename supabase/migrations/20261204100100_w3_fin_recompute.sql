-- Wave 3 / WS-5 (finance), group 2: derived statuses and the guarded cache
-- (contract §1.2; plan §5.3, §11; decision #18).
--
--   private.fin_invoice_sums(invoice)   paid / credited / written-off / balance of one invoice
--   private.fin_derive(request)         the MaintenanceRequestFinancials row for a request,
--                                       computed from the ledgers (STABLE, writes nothing)
--   private.fin_recompute(request)      locks the request row (FOR UPDATE), then
--                                       fin_derive + upsert into the cache, under the
--                                       private.fin_cache_ok session flag (cleared again
--                                       straight after, so nothing else in the transaction
--                                       can write the cache)
--
-- Lock order (the cache can never drift under concurrency): every finance writer
-- locks the MaintenanceRequests row FOR UPDATE first, then the invoice / payout it
-- changes, and fin_recompute takes the request lock again before deriving (a no-op
-- when the caller holds it; the stage trigger and mr_reopen already hold it through
-- their UPDATE). So two writers on one request run one after the other, and the
-- second derives from a snapshot taken after the first committed.
--
-- Landlord ledger, per live invoice (signed LandlordTransactions.amount_cents):
--   paid        = Σ payment + Σ refund (+ chargeback / reversal)     cash actually kept
--   credited    = Σ credit
--   written_off = Σ write_off
--   net         = paid + credited          ("Σ net payments" of contract §1.2)
--   balance     = total − net − written_off
--
-- landlord_billing_status, first match wins:
--   legacy_unknown   v1 request
--   not_billable     no live invoice, and the request is not closed (a cancelled
--                    request is billable only with an approved cancellation fee)
--   disputed         an open landlord dispute (FinancialAdjustments kind 'dispute'
--                    not yet followed by 'dispute_resolved')
--   unbilled         billable, no live invoice
--   written_off      written_off > 0 and balance <= 0
--   credit_balance   net > total (only a credit row can do this: payments over the
--                    balance are refused)
--   paid             net = total
--   partially_paid   0 < net < total
--   invoiced         net = 0
-- A live invoice keeps its ledger status after a reopen (the invoice stays,
-- plan §14), so A/R never disappears behind "not billable".
--
-- worker_payout_status is about the worker assigned NOW (r.assigned_staff_id; any
-- worker when nobody is assigned): a worker paid before a reopen + reassignment
-- does not make the new worker "paid", and is never due again either (one live
-- 'payout' item per (request, worker)). First match wins:
--   paid / adjusted / clawback_pending   a non-void 'payout' item of that worker on a
--                                        paid payout. Then, with
--                                          delta   = Σ worker-side adjustments recorded
--                                                    after that worker's first paid payout
--                                          settled = Σ that worker's paid 'adjustment' (+)
--                                                    and 'clawback' (−) payout items
--                                          outstanding = delta − settled:
--                                        0 → 'paid' (settled); > 0 → 'adjusted' (LG owes
--                                        the worker more); < 0 → 'clawback_pending' (the
--                                        worker owes LG). fin_record_payout settles an
--                                        'adjusted' job with an 'adjustment' item and a
--                                        'clawback_pending' job with a 'clawback' item, so
--                                        neither status is terminal. Adjustments recorded
--                                        before payment are settled by the payout amount
--                                        itself (a different amount needs a note).
--   scheduled                            a non-void item of that worker on a pending /
--                                        scheduled payout
--   due                                  closed (decision #18: due on admin close)
--   not_due                              otherwise
-- worker_paid_cents is every paid item on the request (all workers, all kinds): the
-- cash actually paid out for the job.
--
-- settlement_status: settled iff landlord paid or written_off, worker paid and the
-- request closed; otherwise open. settled_at keeps the first time it settled.
--
-- Hooks: every fin_* RPC; mr_verify_and_close (re-created below from its latest
-- body, 20261203120000, with one added line); and an AFTER UPDATE OF work_stage
-- trigger for a v2 request moving into or out of closed / cancelled (reopen,
-- cancel), so the cache never lags a stage change.

-- ── Invoice sums ───────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.fin_invoice_sums(p_invoice_id bigint)
RETURNS TABLE (
  total_cents bigint,
  paid_cents bigint,
  credited_cents bigint,
  written_off_cents bigint,
  balance_cents bigint
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT
    invoice.total_cents,
    sums.paid,
    sums.credited,
    sums.written_off,
    invoice.total_cents - sums.paid - sums.credited - sums.written_off
  FROM public."MaintenanceInvoices" AS invoice
  CROSS JOIN LATERAL (
    SELECT
      COALESCE(sum(txn.amount_cents) FILTER (WHERE txn.type IN ('payment', 'refund', 'chargeback', 'chargeback_reversal')), 0)::bigint AS paid,
      COALESCE(sum(txn.amount_cents) FILTER (WHERE txn.type = 'credit'), 0)::bigint AS credited,
      COALESCE(sum(txn.amount_cents) FILTER (WHERE txn.type = 'write_off'), 0)::bigint AS written_off
    FROM public."LandlordTransactions" AS txn
    WHERE txn.invoice_id = invoice.id
  ) AS sums
  WHERE invoice.id = p_invoice_id
$function$;

COMMENT ON FUNCTION private.fin_invoice_sums(bigint) IS
  'One invoice''s ledger: total, paid (payments net of refunds), credited, written off, balance = total − paid − credited − written off (negative = credit balance).';

REVOKE ALL ON FUNCTION private.fin_invoice_sums(bigint) FROM public, anon, authenticated;

-- Ledger status of one invoice (no dispute, no stage): for the landlord's view.
CREATE OR REPLACE FUNCTION private.fin_invoice_status(p_invoice_id bigint)
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN invoice.status = 'void' THEN 'void'
    WHEN invoice.status = 'draft' THEN 'draft'
    WHEN sums.written_off_cents > 0 AND sums.balance_cents <= 0 THEN 'written_off'
    WHEN sums.paid_cents + sums.credited_cents > sums.total_cents THEN 'credit_balance'
    WHEN sums.paid_cents + sums.credited_cents = sums.total_cents THEN 'paid'
    WHEN sums.paid_cents + sums.credited_cents > 0 THEN 'partially_paid'
    ELSE 'invoiced'
  END
  FROM public."MaintenanceInvoices" AS invoice
  CROSS JOIN LATERAL private.fin_invoice_sums(invoice.id) AS sums
  WHERE invoice.id = p_invoice_id
$function$;

REVOKE ALL ON FUNCTION private.fin_invoice_status(bigint) FROM public, anon, authenticated;

-- What is still outstanding on the worker side once a worker was paid for a job
-- (see worker_payout_status in the header): Σ worker-side adjustments recorded
-- after that worker's first paid payout item, less that worker's paid
-- 'adjustment' / 'clawback' items. > 0 LG owes the worker, < 0 the worker owes
-- LG, 0 settled. NULL when the worker was never paid for the job. p_staff_id
-- NULL = any worker.
CREATE OR REPLACE FUNCTION private.fin_worker_outstanding(p_request_id bigint, p_staff_id bigint)
RETURNS bigint
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  WITH first_paid AS (
    SELECT min(payout.created_at) AS at
    FROM public."WorkerPayoutItems" AS item
    JOIN public."WorkerPayouts" AS payout ON payout.id = item.payout_id
    WHERE item.request_id = p_request_id AND item.kind = 'payout' AND NOT item.voided
      AND payout.status = 'paid' AND (p_staff_id IS NULL OR item.staff_id = p_staff_id)
  )
  SELECT CASE WHEN first_paid.at IS NULL THEN NULL ELSE
    COALESCE((
      SELECT sum(adj.amount_cents)
      FROM public."FinancialAdjustments" AS adj
      WHERE adj.request_id = p_request_id AND adj.side = 'worker' AND adj.kind = 'adjustment'
        AND adj.created_at > first_paid.at
    ), 0)::bigint
    - COALESCE((
      SELECT sum(item.amount_cents)
      FROM public."WorkerPayoutItems" AS item
      JOIN public."WorkerPayouts" AS payout ON payout.id = item.payout_id
      WHERE item.request_id = p_request_id AND item.kind IN ('adjustment', 'clawback') AND NOT item.voided
        AND payout.status = 'paid' AND (p_staff_id IS NULL OR item.staff_id = p_staff_id)
    ), 0)::bigint
  END
  FROM first_paid
$function$;

COMMENT ON FUNCTION private.fin_worker_outstanding(bigint, bigint) IS
  'Worker-side amount still outstanding on a job after the worker was paid: worker adjustments recorded after their first paid payout item, less their paid adjustment / clawback items. > 0 owed to the worker, < 0 owed back (clawback), 0 settled, NULL never paid.';

REVOKE ALL ON FUNCTION private.fin_worker_outstanding(bigint, bigint) FROM public, anon, authenticated;

-- ── Derive ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.fin_derive(p_request_id bigint)
RETURNS public."MaintenanceRequestFinancials"
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  r public."MaintenanceRequests";
  f public."MaintenanceRequestFinancials";
  v_cached public."MaintenanceRequestFinancials";
  v_final public."MaintenancePriceVersions";
  v_orig public."MaintenancePriceVersions";
  v_invoice public."MaintenanceInvoices";
  v_wo bigint := 0;
  v_balance bigint := 0;
  v_total bigint := 0;
  v_billable boolean;
  v_net bigint := 0;
  v_first_paid timestamptz;
  v_staff bigint;
  v_outstanding bigint;
  v_last_dispute text;
BEGIN
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  SELECT * INTO v_cached FROM public."MaintenanceRequestFinancials" WHERE request_id = p_request_id;

  f.request_id := r.id;
  f.currency := 'USD';
  f.updated_at := now();
  f.landlord_paid_cents := 0;
  f.landlord_credited_cents := 0;
  f.landlord_written_off_cents := 0;
  f.worker_paid_cents := 0;
  f.landlord_adjustments_cents := 0;
  f.worker_adjustments_cents := 0;
  f.dispute_open := false;

  IF r.workflow_version <> 2 THEN
    f.landlord_billing_status := 'legacy_unknown';
    f.worker_payout_status := 'not_due';
    f.settlement_status := 'open';
    RETURN f;
  END IF;

  -- Price snapshots: the first version ever approved, and the approved one now.
  v_final := private.v2_approved_version(r.id);
  SELECT * INTO v_orig
  FROM public."MaintenancePriceVersions" AS version
  WHERE version.request_id = r.id AND version.approved_at IS NOT NULL
  ORDER BY version.approved_at, version.id
  LIMIT 1;
  f.original_version_id := v_orig.id;
  f.final_version_id := v_final.id;
  f.original_landlord_price_cents := v_orig.landlord_price_cents;
  f.final_landlord_price_cents := v_final.landlord_price_cents;
  f.original_worker_comp_cents := v_orig.worker_comp_cents;
  f.final_worker_comp_cents := v_final.worker_comp_cents;
  f.cost_known := CASE WHEN v_final.id IS NULL THEN NULL
                       ELSE v_final.cost_known AND COALESCE(v_orig.cost_known, true) END;

  SELECT
    COALESCE(sum(adj.amount_cents) FILTER (WHERE adj.side = 'landlord' AND adj.kind = 'adjustment'), 0),
    COALESCE(sum(adj.amount_cents) FILTER (WHERE adj.side = 'worker' AND adj.kind = 'adjustment'), 0)
  INTO f.landlord_adjustments_cents, f.worker_adjustments_cents
  FROM public."FinancialAdjustments" AS adj
  WHERE adj.request_id = r.id;

  SELECT adj.kind INTO v_last_dispute
  FROM public."FinancialAdjustments" AS adj
  WHERE adj.request_id = r.id AND adj.side = 'landlord' AND adj.kind IN ('dispute', 'dispute_resolved')
  ORDER BY adj.created_at DESC, adj.id DESC
  LIMIT 1;
  f.dispute_open := COALESCE(v_last_dispute = 'dispute', false);

  -- ── Landlord side ──
  SELECT * INTO v_invoice
  FROM public."MaintenanceInvoices" AS invoice
  WHERE invoice.request_id = r.id AND invoice.status = 'issued'
  ORDER BY invoice.id DESC
  LIMIT 1;

  v_billable := r.work_stage = 'closed'
    OR (r.work_stage = 'cancelled' AND v_final.kind = 'cancellation' AND COALESCE(v_final.landlord_price_cents, 0) > 0);

  IF v_invoice.id IS NOT NULL THEN
    SELECT sums.paid_cents, sums.credited_cents, sums.written_off_cents, sums.balance_cents
    INTO f.landlord_paid_cents, f.landlord_credited_cents, f.landlord_written_off_cents, f.landlord_balance_cents
    FROM private.fin_invoice_sums(v_invoice.id) AS sums;
    f.invoice_id := v_invoice.id;
    f.invoiced_cents := v_invoice.total_cents;
    v_total := v_invoice.total_cents;
    v_wo := f.landlord_written_off_cents;
    v_balance := f.landlord_balance_cents;
    v_net := f.landlord_paid_cents + f.landlord_credited_cents;
  END IF;

  f.landlord_billing_status := CASE
    WHEN v_invoice.id IS NULL AND NOT COALESCE(v_billable, false) THEN 'not_billable'
    WHEN f.dispute_open THEN 'disputed'
    WHEN v_invoice.id IS NULL THEN 'unbilled'
    WHEN v_wo > 0 AND v_balance <= 0 THEN 'written_off'
    WHEN v_net > v_total THEN 'credit_balance'
    WHEN v_net = v_total THEN 'paid'
    WHEN v_net > 0 THEN 'partially_paid'
    ELSE 'invoiced'
  END;

  -- ── Worker side ──
  -- Cash paid out for the job, all workers.
  SELECT COALESCE(sum(item.amount_cents) FILTER (WHERE payout.status = 'paid'), 0)
  INTO f.worker_paid_cents
  FROM public."WorkerPayoutItems" AS item
  JOIN public."WorkerPayouts" AS payout ON payout.id = item.payout_id
  WHERE item.request_id = r.id AND NOT item.voided AND payout.status <> 'void';

  -- The status is the assigned worker's.
  v_staff := r.assigned_staff_id;
  SELECT min(payout.created_at)
  INTO v_first_paid
  FROM public."WorkerPayoutItems" AS item
  JOIN public."WorkerPayouts" AS payout ON payout.id = item.payout_id
  WHERE item.request_id = r.id AND item.kind = 'payout' AND NOT item.voided AND payout.status = 'paid'
    AND (v_staff IS NULL OR item.staff_id = v_staff);

  IF v_first_paid IS NOT NULL THEN
    v_outstanding := private.fin_worker_outstanding(r.id, v_staff);
    f.worker_payout_status := CASE
      WHEN v_outstanding = 0 THEN 'paid'
      WHEN v_outstanding > 0 THEN 'adjusted'
      ELSE 'clawback_pending'
    END;
  ELSIF EXISTS (
    SELECT 1
    FROM public."WorkerPayoutItems" AS item
    JOIN public."WorkerPayouts" AS payout ON payout.id = item.payout_id
    WHERE item.request_id = r.id AND item.kind = 'payout' AND NOT item.voided
      AND payout.status IN ('pending', 'scheduled')
      AND (v_staff IS NULL OR item.staff_id = v_staff)
  ) THEN
    f.worker_payout_status := 'scheduled';
  ELSIF r.work_stage = 'closed' THEN
    f.worker_payout_status := 'due';
  ELSE
    f.worker_payout_status := 'not_due';
  END IF;

  -- ── Settlement ──
  IF f.landlord_billing_status IN ('paid', 'written_off')
    AND f.worker_payout_status = 'paid'
    AND r.work_stage = 'closed'
  THEN
    f.settlement_status := 'settled';
    f.settled_at := CASE WHEN v_cached.settlement_status = 'settled' THEN v_cached.settled_at ELSE now() END;
  ELSE
    f.settlement_status := 'open';
    f.settled_at := NULL;
  END IF;

  RETURN f;
END;
$function$;

COMMENT ON FUNCTION private.fin_derive(bigint) IS
  'The MaintenanceRequestFinancials row a request should have now, computed from the price versions, invoices, LandlordTransactions, WorkerPayouts and FinancialAdjustments (contract §1.2). Writes nothing; NULL when the request does not exist.';

REVOKE ALL ON FUNCTION private.fin_derive(bigint) FROM public, anon, authenticated;

-- ── Recompute (the only writer of the cache) ───────────────────────

CREATE OR REPLACE FUNCTION private.fin_recompute(p_request_id bigint)
RETURNS public."MaintenanceRequestFinancials"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  f public."MaintenanceRequestFinancials";
BEGIN
  -- The request lock first (see the header): a no-op when the caller holds it.
  PERFORM 1 FROM public."MaintenanceRequests" WHERE id = p_request_id FOR UPDATE;
  f := private.fin_derive(p_request_id);
  IF f.request_id IS NULL THEN
    RETURN NULL;
  END IF;

  PERFORM set_config('private.fin_cache_ok', '1', true);
  INSERT INTO public."MaintenanceRequestFinancials" AS cache (
    request_id, landlord_billing_status, worker_payout_status, settlement_status,
    original_version_id, final_version_id,
    original_landlord_price_cents, final_landlord_price_cents,
    original_worker_comp_cents, final_worker_comp_cents, cost_known,
    invoice_id, invoiced_cents, landlord_paid_cents, landlord_credited_cents,
    landlord_written_off_cents, landlord_balance_cents, worker_paid_cents,
    landlord_adjustments_cents, worker_adjustments_cents, dispute_open,
    currency, settled_at, updated_at
  ) VALUES (
    f.request_id, f.landlord_billing_status, f.worker_payout_status, f.settlement_status,
    f.original_version_id, f.final_version_id,
    f.original_landlord_price_cents, f.final_landlord_price_cents,
    f.original_worker_comp_cents, f.final_worker_comp_cents, f.cost_known,
    f.invoice_id, f.invoiced_cents, f.landlord_paid_cents, f.landlord_credited_cents,
    f.landlord_written_off_cents, f.landlord_balance_cents, f.worker_paid_cents,
    f.landlord_adjustments_cents, f.worker_adjustments_cents, f.dispute_open,
    f.currency, f.settled_at, f.updated_at
  )
  ON CONFLICT (request_id) DO UPDATE SET
    landlord_billing_status = EXCLUDED.landlord_billing_status,
    worker_payout_status = EXCLUDED.worker_payout_status,
    settlement_status = EXCLUDED.settlement_status,
    original_version_id = EXCLUDED.original_version_id,
    final_version_id = EXCLUDED.final_version_id,
    original_landlord_price_cents = EXCLUDED.original_landlord_price_cents,
    final_landlord_price_cents = EXCLUDED.final_landlord_price_cents,
    original_worker_comp_cents = EXCLUDED.original_worker_comp_cents,
    final_worker_comp_cents = EXCLUDED.final_worker_comp_cents,
    cost_known = EXCLUDED.cost_known,
    invoice_id = EXCLUDED.invoice_id,
    invoiced_cents = EXCLUDED.invoiced_cents,
    landlord_paid_cents = EXCLUDED.landlord_paid_cents,
    landlord_credited_cents = EXCLUDED.landlord_credited_cents,
    landlord_written_off_cents = EXCLUDED.landlord_written_off_cents,
    landlord_balance_cents = EXCLUDED.landlord_balance_cents,
    worker_paid_cents = EXCLUDED.worker_paid_cents,
    landlord_adjustments_cents = EXCLUDED.landlord_adjustments_cents,
    worker_adjustments_cents = EXCLUDED.worker_adjustments_cents,
    dispute_open = EXCLUDED.dispute_open,
    currency = EXCLUDED.currency,
    settled_at = EXCLUDED.settled_at,
    updated_at = EXCLUDED.updated_at
  RETURNING * INTO f;
  PERFORM set_config('private.fin_cache_ok', '', true);

  RETURN f;
END;
$function$;

COMMENT ON FUNCTION private.fin_recompute(bigint) IS
  'Locks the request row, recomputes its derived finance statuses (fin_derive) and stores them in MaintenanceRequestFinancials, the only writer of that cache (session flag private.fin_cache_ok, cleared after the write). Called by every fin_* RPC, by mr_verify_and_close and by the stage-change trigger (which covers mr_reopen and cancel).';

REVOKE ALL ON FUNCTION private.fin_recompute(bigint) FROM public, anon, authenticated;

-- ── Stage changes into / out of closed or cancelled ────────────────

CREATE OR REPLACE FUNCTION private.fin_on_stage_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  PERFORM private.fin_recompute(NEW.id);
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.fin_on_stage_change() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS mr_fin_recompute_on_stage ON public."MaintenanceRequests";
CREATE TRIGGER mr_fin_recompute_on_stage
  AFTER UPDATE OF work_stage ON public."MaintenanceRequests"
  FOR EACH ROW
  WHEN (
    NEW.workflow_version = 2
    AND OLD.work_stage IS DISTINCT FROM NEW.work_stage
    AND (OLD.work_stage IN ('closed', 'cancelled') OR NEW.work_stage IN ('closed', 'cancelled'))
  )
  EXECUTE FUNCTION private.fin_on_stage_change();

-- ── mr_verify_and_close: financials on close ───────────────────────
-- Re-created from its latest body (20261203120000_w2_r2_emergency_version_
-- owner_and_stale_offers). Diff: one line after v2_set_stage, PERFORM
-- private.fin_recompute(r.id), so a close moves the worker payout status to
-- 'due' (decision #18) and the landlord billing status to 'unbilled' in the
-- same transaction (the stage trigger does the same; the explicit call keeps
-- the contract hook visible). Closing never implies payment.
CREATE OR REPLACE FUNCTION public.mr_verify_and_close(
  p_request_id bigint,
  p_note text,
  p_expected_version integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'mr_verify_and_close';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'note', p_note,
                                        'expected_version', p_expected_version);
  v_replay jsonb;
  r public."MaintenanceRequests";
  v_final public."MaintenancePriceVersions";
  v_anchor public."MaintenancePriceVersions";
  v_approval public."LandlordApprovals";
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  PERFORM private.set_mr_v2_flow('v2_close');
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;

  IF r.work_stage <> 'work_completed' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only completed work can be verified and closed');
  END IF;

  IF EXISTS (
    SELECT 1 FROM public."LandlordApprovals"
    WHERE request_id = r.id AND status = 'emergency_pending_ratification'
  ) THEN
    PERFORM private.v2_fail('NEEDS_APPROVAL', 'The owner must ratify the emergency work before closing');
  END IF;

  SELECT * INTO v_final FROM public."MaintenancePriceVersions"
  WHERE request_id = r.id AND kind = 'final' AND status = 'proposed'
  ORDER BY id DESC LIMIT 1;
  IF v_final.id IS NOT NULL THEN
    SELECT * INTO v_approval FROM public."LandlordApprovals"
    WHERE price_version_id = v_final.id ORDER BY id DESC LIMIT 1;
    IF v_approval.id IS NOT NULL THEN
      IF v_approval.status NOT IN ('approved', 'ratified') THEN
        PERFORM private.v2_fail('NEEDS_APPROVAL', 'The owner must approve the final cost first');
      END IF;
    ELSE
      v_anchor := private.v2_materiality_baseline(r.id);
      IF private.v2_is_material(
        v_final.landlord_price_cents,
        v_anchor.landlord_price_cents,
        false,
        COALESCE(v_anchor.kind = 'emergency', false)
      ) THEN
        PERFORM private.v2_fail('NEEDS_APPROVAL', 'The owner must approve the final cost first');
      END IF;
    END IF;
    PERFORM private.v2_approve_version(r.id, v_final.id);
  END IF;

  -- Prices are locked: nothing stays open on a closed job.
  UPDATE public."MaintenanceChangeOrders" SET status = 'withdrawn'
  WHERE request_id = r.id AND status IN ('proposed', 'admin_accepted');
  PERFORM private.v2_close_open_versions(r.id);
  PERFORM private.v2_close_stale_co_offers(r.id);

  PERFORM private.v2_set_stage(r.id, 'closed', 'Verified and closed',
    jsonb_build_object('admin_closed_at', now(), 'admin_closed_by', auth.uid()));

  -- W3 (contract §1.2): worker payout due, landlord unbilled.
  PERFORM private.fin_recompute(r.id);

  RETURN private.v2_finish(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload, '{}'::jsonb,
    jsonb_build_object('event_type', 'closed', 'axis', 'operational', 'from_state', r.work_stage,
                       'payload', jsonb_build_object('final_version_id', v_final.id), 'reason', p_note));
END;
$function$;

-- ── Backfill: v2 requests already closed or cancelled ──────────────

DO $$
DECLARE
  v_id bigint;
BEGIN
  FOR v_id IN
    SELECT request.id FROM public."MaintenanceRequests" AS request
    WHERE request.workflow_version = 2 AND request.work_stage IN ('closed', 'cancelled')
    ORDER BY request.id
  LOOP
    PERFORM private.fin_recompute(v_id);
  END LOOP;
END;
$$;
