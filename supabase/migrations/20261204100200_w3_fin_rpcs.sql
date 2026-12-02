-- Wave 3 / WS-5 (finance), group 3: the finance mutations
-- (contract §1.3; rpc contract §0 and amendments 1-2; plan §8.3, §10, §11, §14).
--
-- All admin only, SECURITY DEFINER, search_path ''. Conventions kept from
-- Wave 2:
--   * private.v2_require_role(['admin']) first: FEATURE_OFF when the v2 switch is
--     off, 42501 for anyone but an approved admin.
--   * Lock order, the same in every mutation: the MaintenanceRequests row(s)
--     FOR UPDATE first (in id order), then the invoice / payout being changed.
--     private.fin_recompute takes the request lock again before deriving. Two
--     finance writers on one request (a payment and a payout, say) therefore run
--     one after the other and the derived cache never drifts.
--   * Idempotency through private.rpc_idempotency: the rows are locked, then the
--     stored response is looked up (a replay returns it; a key reused for a
--     different payload is 22023 IDEMPOTENCY_KEY_REUSED), then the version check
--     where a request is the target (fin_issue_invoice, fin_record_adjustment
--     take p_expected_version and go through private.v2_begin), then the
--     business rules. The hashed payload holds the raw parameters: a defaulted
--     date (received / paid "today") is filled in only when the row is stored,
--     so a replay on another day still matches.
--   * Errors: P0001 + HINT for business rules (INVALID_TRANSITION, NOT_V2,
--     COST_UNKNOWN, INVOICE_EXISTS, HAS_PAYMENTS, OVERPAYMENT,
--     REFUND_EXCEEDS_PAID, EXCEEDS_BALANCE, EXCEEDS_REVERSIBLE, NOT_DUE,
--     NO_LANDLORD, BALANCE_CHANGED, HAS_SETTLEMENTS), 22023 + HINT
--     = the p_ parameter for bad input, 22023 HINT POSSIBLE_DUPLICATE for the
--     soft duplicate guard, P0002 not found. Messages never contain amounts.
--   * Every mutation ends in private.v2_finish, called as it is (W2 body,
--     unchanged): one MaintenanceWorkflowEvents row (axis 'financial') per
--     affected request, the workflow action sync, and the stored envelope
--     {request_id, row_version, work_stage, result}. p_expected_version is
--     passed as NULL so v2_finish does not touch the request row: finance never
--     moves row_version (the request row is tenant-readable and broadcast to
--     Realtime). A multi-request mutation (payouts) calls it once per request;
--     the first call stores the response under the caller's key, the others
--     under a key derived from (key, request) so each still writes one event.
--     Whatever v2_finish later does at its end (WS-6 fan-out) therefore runs
--     for finance events too.
--   * private.fin_recompute(request) runs before v2_finish in every mutation.
--   * Money is integer cents; amounts are bigint in 0..1e11.
--
-- Event types: invoice_issued, invoice_voided, payment_recorded,
-- refund_recorded, credit_recorded, write_off_recorded, credit_reversed,
-- write_off_reversed, payout_recorded, payout_voided, adjustment_recorded,
-- dispute_opened, dispute_resolved.

-- ── Helpers ────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.fin_lookup(p_rpc text, p_key uuid, p_payload jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF p_key IS NULL THEN
    PERFORM private.v2_bad_input('p_idempotency_key', 'An idempotency key is required');
  END IF;
  RETURN private.idem_lookup(p_rpc, p_key, private.idem_request_hash(p_payload));
END;
$function$;

REVOKE ALL ON FUNCTION private.fin_lookup(text, uuid, jsonb) FROM public, anon, authenticated;

-- A per-request key for the 2nd..nth v2_finish of a multi-request mutation.
CREATE OR REPLACE FUNCTION private.fin_derived_key(p_key uuid, p_request_id bigint)
RETURNS uuid
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT md5(p_key::text || ':' || p_request_id::text)::uuid
$function$;

REVOKE ALL ON FUNCTION private.fin_derived_key(uuid, bigint) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.fin_check_amount(p_param text, p_cents bigint, p_allow_zero boolean)
RETURNS void
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF p_cents IS NULL THEN
    PERFORM private.v2_bad_input(p_param, 'An amount is required');
  END IF;
  IF p_cents < 0 OR (p_cents = 0 AND NOT p_allow_zero) OR p_cents > 100000000000 THEN
    PERFORM private.v2_bad_input(p_param, 'The amount is out of range');
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.fin_check_amount(text, bigint, boolean) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.fin_check_method(p_param text, p_method text, p_required boolean)
RETURNS text
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
DECLARE
  v text := NULLIF(lower(trim(COALESCE(p_method, ''))), '');
BEGIN
  IF v IS NULL THEN
    IF p_required THEN
      PERFORM private.v2_bad_input(p_param, 'Choose how the money moved');
    END IF;
    RETURN NULL;
  END IF;
  IF v NOT IN ('cash', 'check', 'ach', 'zelle', 'card', 'other') THEN
    PERFORM private.v2_bad_input(p_param, 'Unknown payment method');
  END IF;
  RETURN v;
END;
$function$;

REVOKE ALL ON FUNCTION private.fin_check_method(text, text, boolean) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.fin_next_invoice_number()
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_year integer := extract(year FROM now() AT TIME ZONE 'UTC')::integer;
  v_seq integer;
BEGIN
  INSERT INTO private.fin_invoice_counters (year, last_seq) VALUES (v_year, 0)
  ON CONFLICT (year) DO NOTHING;
  UPDATE private.fin_invoice_counters SET last_seq = last_seq + 1
  WHERE year = v_year
  RETURNING last_seq INTO v_seq;
  RETURN 'LGM-' || v_year::text || '-' || lpad(v_seq::text, 4, '0');
END;
$function$;

REVOKE ALL ON FUNCTION private.fin_next_invoice_number() FROM public, anon, authenticated;

-- ── fin_issue_invoice ──────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fin_issue_invoice(
  p_request_id bigint,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_due_date date DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'fin_issue_invoice';
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'due_date', p_due_date,
                                        'expected_version', p_expected_version);
  v_replay jsonb;
  r public."MaintenanceRequests";
  v_final public."MaintenancePriceVersions";
  v_before public."MaintenanceRequestFinancials";
  v_after public."MaintenanceRequestFinancials";
  v_landlord bigint;
  v_due date;
  v_number text;
  v_invoice public."MaintenanceInvoices";
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;
  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  v_final := private.v2_approved_version(r.id);

  IF NOT (
    r.work_stage = 'closed'
    OR (r.work_stage = 'cancelled' AND v_final.kind = 'cancellation' AND COALESCE(v_final.landlord_price_cents, 0) > 0)
  ) THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Only a closed job can be invoiced');
  END IF;
  IF v_final.id IS NULL THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This job has no approved price to invoice');
  END IF;
  IF NOT v_final.cost_known OR v_final.landlord_price_cents IS NULL THEN
    PERFORM private.v2_fail('COST_UNKNOWN', 'The final price of this job is not known, so it cannot be invoiced');
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."MaintenanceInvoices" WHERE request_id = r.id AND status <> 'void'
  ) THEN
    PERFORM private.v2_fail('INVOICE_EXISTS', 'This job already has an invoice. Void it before issuing a new one');
  END IF;
  IF p_due_date IS NOT NULL AND p_due_date < (now() AT TIME ZONE 'UTC')::date THEN
    PERFORM private.v2_bad_input('p_due_date', 'The due date cannot be in the past');
  END IF;

  -- Decision #29: the landlord who agreed to the final price (version snapshot).
  v_landlord := COALESCE(v_final.landlord_id_snapshot, private.v2_request_landlord(r.id));
  IF v_landlord IS NULL THEN
    PERFORM private.v2_fail('NO_LANDLORD', 'This property has no owner to invoice');
  END IF;

  v_before := private.fin_derive(r.id);
  -- Decision #20: net 15.
  v_due := COALESCE(p_due_date, (now() AT TIME ZONE 'UTC')::date + 15);
  v_number := private.fin_next_invoice_number();

  INSERT INTO public."MaintenanceInvoices" (
    request_id, price_version_id, landlord_id, invoice_number, total_cents,
    status, issued_at, due_date, issued_by, idempotency_key
  ) VALUES (
    r.id, v_final.id, v_landlord, v_number, v_final.landlord_price_cents,
    'issued', now(), v_due, auth.uid(), p_idempotency_key
  )
  RETURNING * INTO v_invoice;

  v_after := private.fin_recompute(r.id);

  RETURN private.v2_finish(p_request_id, NULL, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('invoice_id', v_invoice.id, 'invoice_number', v_invoice.invoice_number,
                       'total_cents', v_invoice.total_cents),
    jsonb_build_object(
      'event_type', 'invoice_issued', 'axis', 'financial', 'entity', 'invoice', 'entity_id', v_invoice.id,
      'from_state', v_before.landlord_billing_status, 'to_state', v_after.landlord_billing_status,
      'payload', jsonb_build_object(
        'invoice_id', v_invoice.id, 'invoice_number', v_invoice.invoice_number,
        'total_cents', v_invoice.total_cents, 'due_date', v_invoice.due_date,
        'landlord_id', v_invoice.landlord_id, 'price_version_id', v_invoice.price_version_id
      )
    ));
END;
$function$;

COMMENT ON FUNCTION public.fin_issue_invoice(bigint, integer, uuid, date) IS
  'W3 (contract §1.3): admin issues the per-job invoice. The request must be closed (or cancelled with an approved cancellation fee) and its final approved version must have cost_known; total = that version''s landlord price; number LGM-<yyyy>-<seq>; due date defaults to net 15. One live invoice per request. Returns the envelope with {invoice_id, invoice_number, total_cents}.';

-- ── fin_void_invoice ───────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fin_void_invoice(
  p_invoice_id bigint,
  p_reason text,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'fin_void_invoice';
  v_payload jsonb := jsonb_build_object('invoice_id', p_invoice_id, 'reason', p_reason);
  v_replay jsonb;
  v_invoice public."MaintenanceInvoices";
  v_sums record;
  v_before public."MaintenanceRequestFinancials";
  v_after public."MaintenanceRequestFinancials";
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  -- Lock order: the request, then the invoice (an invoice's request never changes).
  PERFORM 1 FROM public."MaintenanceRequests"
  WHERE id = (SELECT invoice.request_id FROM public."MaintenanceInvoices" AS invoice WHERE invoice.id = p_invoice_id)
  FOR UPDATE;
  SELECT * INTO v_invoice FROM public."MaintenanceInvoices" WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.fin_lookup(c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;

  IF v_invoice.status <> 'issued' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This invoice is already void');
  END IF;
  IF NULLIF(trim(COALESCE(p_reason, '')), '') IS NULL THEN
    PERFORM private.v2_bad_input('p_reason', 'Say why the invoice is void');
  END IF;
  SELECT * INTO v_sums FROM private.fin_invoice_sums(v_invoice.id);
  IF v_sums.paid_cents <> 0 OR v_sums.credited_cents <> 0 OR v_sums.written_off_cents <> 0 THEN
    PERFORM private.v2_fail('HAS_PAYMENTS', 'Money is recorded against this invoice. Refund it before voiding');
  END IF;

  v_before := private.fin_derive(v_invoice.request_id);
  UPDATE public."MaintenanceInvoices"
  SET status = 'void', voided_at = now(), voided_by = auth.uid()
  WHERE id = v_invoice.id;
  v_after := private.fin_recompute(v_invoice.request_id);

  RETURN private.v2_finish(v_invoice.request_id, NULL, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('invoice_id', v_invoice.id, 'landlord_billing_status', v_after.landlord_billing_status),
    jsonb_build_object(
      'event_type', 'invoice_voided', 'axis', 'financial', 'entity', 'invoice', 'entity_id', v_invoice.id,
      'from_state', v_before.landlord_billing_status, 'to_state', v_after.landlord_billing_status,
      'payload', jsonb_build_object('invoice_id', v_invoice.id, 'invoice_number', v_invoice.invoice_number,
                                    'total_cents', v_invoice.total_cents),
      'reason', trim(p_reason)
    ));
END;
$function$;

COMMENT ON FUNCTION public.fin_void_invoice(bigint, text, uuid) IS
  'W3 (contract §1.3): admin voids a live invoice. Refused (HAS_PAYMENTS) while payments, credits or write-offs net to non-zero: refund the payments and reverse the credits / write-offs first. The reason is kept in the admin-only event.';

-- ── fin_record_landlord_txn ────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fin_record_landlord_txn(
  p_invoice_id bigint,
  p_type text,
  p_amount_cents bigint,
  p_method text,
  p_received_at timestamptz,
  p_reference text,
  p_idempotency_key uuid,
  p_reverses_id bigint DEFAULT NULL,
  p_force_duplicate boolean DEFAULT false
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'fin_record_landlord_txn';
  v_type text := lower(trim(COALESCE(p_type, '')));
  v_method text;
  v_received timestamptz := COALESCE(p_received_at, now());
  v_reference text := NULLIF(trim(COALESCE(p_reference, '')), '');
  v_payload jsonb;
  v_replay jsonb;
  v_invoice public."MaintenanceInvoices";
  v_sums record;
  v_reversed public."LandlordTransactions";
  v_reversed_left bigint;
  v_is_reversal boolean := p_reverses_id IS NOT NULL;
  v_signed bigint;
  v_txn public."LandlordTransactions";
  v_before public."MaintenanceRequestFinancials";
  v_after public."MaintenanceRequestFinancials";
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);

  IF v_type NOT IN ('payment', 'refund', 'credit', 'write_off') THEN
    PERFORM private.v2_bad_input('p_type', 'Choose payment, refund, credit or write-off');
  END IF;
  PERFORM private.fin_check_amount('p_amount_cents', p_amount_cents, false);
  v_method := private.fin_check_method('p_method', p_method, v_type IN ('payment', 'refund'));
  IF v_method IS NULL THEN
    v_method := 'other';
  END IF;
  IF v_received > now() + interval '1 day' THEN
    PERFORM private.v2_bad_input('p_received_at', 'The date cannot be in the future');
  END IF;
  IF v_reference IS NOT NULL AND length(v_reference) > 200 THEN
    PERFORM private.v2_bad_input('p_reference', 'The reference is too long');
  END IF;
  IF v_is_reversal AND v_type = 'payment' THEN
    PERFORM private.v2_bad_input('p_reverses_id', 'A payment cannot reverse anything; record a refund');
  END IF;
  -- Refunds and reversals are stored negative.
  v_signed := CASE WHEN v_type = 'refund' OR v_is_reversal THEN -p_amount_cents ELSE p_amount_cents END;

  -- Identity of the transaction (as record_payment, W0): invoice, type, amount,
  -- method, received_at AS PASSED (NULL stays NULL: "now" is filled in only when
  -- the row is stored, so a replay tomorrow still matches), reference, reversed
  -- row. p_force_duplicate is not part of it, so "record anyway" after a lost
  -- response replays.
  v_payload := jsonb_build_object(
    'invoice_id', p_invoice_id, 'type', v_type, 'amount_cents', p_amount_cents, 'method', v_method,
    'received_at', p_received_at, 'reference', v_reference,
    'reverses_id', p_reverses_id
  );

  -- Lock order: the request, then the invoice. Two transactions on one invoice
  -- (or a transaction and a payout on its request) run one after the other.
  PERFORM 1 FROM public."MaintenanceRequests"
  WHERE id = (SELECT invoice.request_id FROM public."MaintenanceInvoices" AS invoice WHERE invoice.id = p_invoice_id)
  FOR UPDATE;
  SELECT * INTO v_invoice FROM public."MaintenanceInvoices" WHERE id = p_invoice_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Invoice not found' USING ERRCODE = 'P0002';
  END IF;
  v_replay := private.fin_lookup(c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;

  IF v_invoice.status <> 'issued' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'Money can only be recorded against a live invoice');
  END IF;

  SELECT * INTO v_sums FROM private.fin_invoice_sums(v_invoice.id);
  IF v_is_reversal AND v_type IN ('credit', 'write_off') THEN
    -- Reversing a credit / write-off: an original of the same type on this
    -- invoice, never more than what is left of it unreversed.
    SELECT * INTO v_reversed FROM public."LandlordTransactions"
    WHERE id = p_reverses_id AND invoice_id = v_invoice.id AND type = v_type AND reverses_id IS NULL;
    IF NOT FOUND THEN
      PERFORM private.v2_bad_input('p_reverses_id',
        CASE v_type WHEN 'credit' THEN 'Pick a credit on this invoice' ELSE 'Pick a write-off on this invoice' END);
    END IF;
    SELECT v_reversed.amount_cents + COALESCE(sum(amount_cents), 0) INTO v_reversed_left
    FROM public."LandlordTransactions" WHERE reverses_id = v_reversed.id;
    IF p_amount_cents > v_reversed_left THEN
      PERFORM private.v2_fail('EXCEEDS_REVERSIBLE', 'A reversal cannot be more than what is left of the original');
    END IF;
  ELSE
  CASE v_type
    WHEN 'payment' THEN
      IF p_amount_cents > v_sums.balance_cents THEN
        PERFORM private.v2_fail('OVERPAYMENT', 'This is more than the balance due. Record the extra as a credit instead');
      END IF;
    WHEN 'refund' THEN
      IF p_amount_cents > v_sums.paid_cents THEN
        PERFORM private.v2_fail('REFUND_EXCEEDS_PAID', 'A refund cannot be more than what was paid');
      END IF;
      IF p_reverses_id IS NOT NULL THEN
        SELECT * INTO v_reversed FROM public."LandlordTransactions"
        WHERE id = p_reverses_id AND invoice_id = v_invoice.id AND type = 'payment';
        IF NOT FOUND THEN
          PERFORM private.v2_bad_input('p_reverses_id', 'Pick a payment on this invoice');
        END IF;
        SELECT v_reversed.amount_cents + COALESCE(sum(amount_cents), 0) INTO v_reversed_left
        FROM public."LandlordTransactions" WHERE reverses_id = v_reversed.id;
        IF p_amount_cents > v_reversed_left THEN
          PERFORM private.v2_fail('REFUND_EXCEEDS_PAID', 'A refund cannot be more than the payment it reverses');
        END IF;
      END IF;
    WHEN 'write_off' THEN
      IF v_sums.balance_cents <= 0 OR p_amount_cents > v_sums.balance_cents THEN
        PERFORM private.v2_fail('EXCEEDS_BALANCE', 'A write-off cannot be more than the balance due');
      END IF;
    ELSE
      NULL; -- credit: any positive amount (a credit balance can result)
  END CASE;
  END IF;

  -- Soft duplicate guard: the same landlord, type, method, reference and amount
  -- recorded in the last 7 days. The admin may record it anyway.
  IF NOT COALESCE(p_force_duplicate, false) AND EXISTS (
    SELECT 1
    FROM public."LandlordTransactions" AS txn
    JOIN public."MaintenanceInvoices" AS invoice ON invoice.id = txn.invoice_id
    WHERE invoice.landlord_id = v_invoice.landlord_id
      AND txn.type = v_type
      AND txn.method IS NOT DISTINCT FROM v_method
      AND txn.reference IS NOT DISTINCT FROM v_reference
      AND txn.amount_cents = v_signed
      AND txn.created_at > now() - interval '7 days'
  ) THEN
    RAISE EXCEPTION 'A matching transaction was recorded in the last 7 days'
      USING ERRCODE = '22023', HINT = 'POSSIBLE_DUPLICATE';
  END IF;

  v_before := private.fin_derive(v_invoice.request_id);
  INSERT INTO public."LandlordTransactions" (
    invoice_id, request_id, type, amount_cents, method, received_at, reference,
    reverses_id, recorded_by, idempotency_key
  ) VALUES (
    v_invoice.id, v_invoice.request_id, v_type, v_signed, v_method, v_received, v_reference,
    p_reverses_id, auth.uid(), p_idempotency_key
  )
  RETURNING * INTO v_txn;
  v_after := private.fin_recompute(v_invoice.request_id);
  SELECT * INTO v_sums FROM private.fin_invoice_sums(v_invoice.id);

  RETURN private.v2_finish(v_invoice.request_id, NULL, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('transaction_id', v_txn.id,
                       'landlord_billing_status', v_after.landlord_billing_status,
                       'balance_cents', v_sums.balance_cents),
    jsonb_build_object(
      'event_type', v_type || CASE WHEN v_is_reversal AND v_type <> 'refund' THEN '_reversed' ELSE '_recorded' END,
      'axis', 'financial',
      'entity', 'landlord_transaction', 'entity_id', v_txn.id,
      'from_state', v_before.landlord_billing_status, 'to_state', v_after.landlord_billing_status,
      'payload', jsonb_build_object(
        'invoice_id', v_invoice.id, 'invoice_number', v_invoice.invoice_number,
        'landlord_id', v_invoice.landlord_id,
        'transaction_id', v_txn.id, 'type', v_type, 'amount_cents', v_signed, 'reverses_id', p_reverses_id,
        'method', v_method, 'reference', v_reference, 'balance_cents', v_sums.balance_cents,
        'forced_duplicate', COALESCE(p_force_duplicate, false)
      )
    ));
END;
$function$;

COMMENT ON FUNCTION public.fin_record_landlord_txn(bigint, text, bigint, text, timestamptz, text, uuid, bigint, boolean) IS
  'W3 (contract §1.3): admin records a landlord payment / refund / credit / write-off on a live invoice (p_amount_cents positive; refunds are stored negative). With p_reverses_id: a refund may name the payment it reverses; a credit or write-off REVERSES an earlier credit / write-off of the same invoice (stored negative; never more than what is left of the original, EXCEEDS_REVERSIBLE), which is how an invoice with a credit or write-off can be netted to zero and voided. Locks the request, then the invoice. Overpayment refused unless a credit; a refund cannot exceed net paid (or the payment it reverses); a write-off cannot exceed the balance. Soft duplicate guard: 22023 HINT POSSIBLE_DUPLICATE when the same landlord, type, method, reference and signed amount were recorded in the last 7 days, unless p_force_duplicate. Returns the envelope with {transaction_id, landlord_billing_status, balance_cents}.';

-- ── fin_record_payout ──────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fin_record_payout(
  p_staff_id bigint,
  p_items jsonb,
  p_method text,
  p_paid_at timestamptz,
  p_reference text,
  p_idempotency_key uuid,
  p_note text DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'fin_record_payout';
  v_method text;
  v_paid_at timestamptz := COALESCE(p_paid_at, now());
  v_reference text := NULLIF(trim(COALESCE(p_reference, '')), '');
  v_note text := NULLIF(trim(COALESCE(p_note, '')), '');
  v_items jsonb;
  v_ids bigint[];
  v_payload jsonb;
  v_replay jsonb;
  v_item jsonb;
  v_req_id bigint;
  r public."MaintenanceRequests";
  v_final public."MaintenancePriceVersions";
  v_amount bigint;
  v_default bigint;
  v_kind text;
  v_signed bigint;
  v_total bigint := 0;
  v_lines jsonb := '[]'::jsonb;
  v_line jsonb;
  v_payout public."WorkerPayouts";
  v_status text;
  v_after text;
  v_result jsonb;
  v_first jsonb;
  v_i integer := 0;
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);

  v_method := private.fin_check_method('p_method', p_method, true);
  IF p_staff_id IS NULL OR NOT EXISTS (SELECT 1 FROM public."Staff" WHERE id = p_staff_id) THEN
    PERFORM private.v2_bad_input('p_staff_id', 'Choose the worker being paid');
  END IF;
  IF v_paid_at > now() + interval '1 day' THEN
    PERFORM private.v2_bad_input('p_paid_at', 'The paid date cannot be in the future');
  END IF;
  IF v_reference IS NOT NULL AND length(v_reference) > 200 THEN
    PERFORM private.v2_bad_input('p_reference', 'The reference is too long');
  END IF;
  IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' OR jsonb_array_length(p_items) = 0
    OR jsonb_array_length(p_items) > 100
  THEN
    PERFORM private.v2_bad_input('p_items', 'List the jobs in this payout');
  END IF;

  -- Normalise: [{request_id, amount_cents|null, expected_kind?, expected_default_cents?}]
  -- sorted by request id, no repeats. The two expected_* keys are optional (older
  -- callers omit them) and stay out of the hashed payload when absent.
  FOR v_item IN SELECT value FROM jsonb_array_elements(p_items) LOOP
    IF jsonb_typeof(v_item) <> 'object' OR jsonb_typeof(v_item -> 'request_id') <> 'number'
      OR (v_item ? 'amount_cents' AND jsonb_typeof(v_item -> 'amount_cents') NOT IN ('number', 'null'))
      OR (v_item ? 'expected_kind' AND jsonb_typeof(v_item -> 'expected_kind') NOT IN ('string', 'null'))
      OR (v_item ? 'expected_default_cents' AND jsonb_typeof(v_item -> 'expected_default_cents') NOT IN ('number', 'null'))
    THEN
      PERFORM private.v2_bad_input('p_items', 'Each job needs a request id and an optional amount in cents');
    END IF;
    IF (v_item ->> 'request_id') !~ '^[0-9]{1,18}$'
      OR (v_item ? 'amount_cents' AND jsonb_typeof(v_item -> 'amount_cents') = 'number'
          AND (v_item ->> 'amount_cents') !~ '^[0-9]{1,12}$')
      OR (v_item ? 'expected_default_cents' AND jsonb_typeof(v_item -> 'expected_default_cents') = 'number'
          AND (v_item ->> 'expected_default_cents') !~ '^[0-9]{1,12}$')
    THEN
      PERFORM private.v2_bad_input('p_items', 'Amounts are whole, non-negative cents');
    END IF;
    IF (v_item ->> 'expected_kind') IS NOT NULL
      AND (v_item ->> 'expected_kind') NOT IN ('payout', 'adjustment', 'clawback')
    THEN
      PERFORM private.v2_bad_input('p_items', 'Unknown payout item kind');
    END IF;
  END LOOP;
  SELECT jsonb_agg(jsonb_build_object(
           'request_id', (value ->> 'request_id')::bigint,
           'amount_cents', CASE WHEN jsonb_typeof(value -> 'amount_cents') = 'number'
                                THEN (value ->> 'amount_cents')::bigint END
         ) || jsonb_strip_nulls(jsonb_build_object(
           'expected_kind', value ->> 'expected_kind',
           'expected_default_cents', CASE WHEN jsonb_typeof(value -> 'expected_default_cents') = 'number'
                                          THEN (value ->> 'expected_default_cents')::bigint END
         )) ORDER BY (value ->> 'request_id')::bigint),
         array_agg(DISTINCT (value ->> 'request_id')::bigint)
  INTO v_items, v_ids
  FROM jsonb_array_elements(p_items);
  IF array_length(v_ids, 1) <> jsonb_array_length(v_items) THEN
    PERFORM private.v2_bad_input('p_items', 'A job is listed twice');
  END IF;
  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items) LOOP
    IF (v_item ->> 'amount_cents') IS NOT NULL THEN
      PERFORM private.fin_check_amount('p_items', (v_item ->> 'amount_cents')::bigint, true);
    END IF;
  END LOOP;

  -- p_paid_at as passed (NULL stays NULL; "now" is filled in only when stored).
  v_payload := jsonb_build_object(
    'staff_id', p_staff_id, 'items', v_items, 'method', v_method,
    'paid_at', p_paid_at, 'reference', v_reference, 'note', v_note
  );

  -- Lock every request in id order: a second payout of the same job waits, then
  -- finds it paid.
  PERFORM 1 FROM public."MaintenanceRequests" WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE;
  v_replay := private.fin_lookup(c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;

  FOR v_item IN SELECT value FROM jsonb_array_elements(v_items) LOOP
    v_req_id := (v_item ->> 'request_id')::bigint;
    SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = v_req_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
    END IF;
    IF r.workflow_version <> 2 THEN
      PERFORM private.v2_fail('NOT_V2', 'A job in this payout is on the earlier workflow');
    END IF;
    IF r.work_stage <> 'closed' THEN
      PERFORM private.v2_fail('NOT_DUE', 'Only closed jobs can be paid out');
    END IF;
    -- This worker's own status on the job (fin_worker_statuses). The assigned
    -- worker can be paid; a former worker (paid before a reopen + reassignment)
    -- only to settle what is still outstanding for them (adjusted /
    -- clawback_pending). Only the assigned worker is ever 'due', so a second live
    -- 'payout' item for anybody stays impossible (the unique index backs it up).
    v_status := NULL;
    SELECT s.status INTO v_status
    FROM private.fin_worker_statuses(r.id) AS s
    WHERE s.staff_id = p_staff_id;
    IF v_status IS NULL
      OR (r.assigned_staff_id IS DISTINCT FROM p_staff_id AND v_status NOT IN ('adjusted', 'clawback_pending'))
    THEN
      PERFORM private.v2_bad_input('p_items', 'A job in this payout was done by another worker');
    END IF;
    IF v_status NOT IN ('due', 'adjusted', 'clawback_pending') THEN
      PERFORM private.v2_fail('NOT_DUE', 'A job in this payout is already paid or scheduled');
    END IF;
    v_final := private.v2_approved_version(r.id);
    IF v_final.id IS NULL OR NOT v_final.cost_known THEN
      PERFORM private.v2_fail('COST_UNKNOWN', 'The agreed pay for a job in this payout is not known');
    END IF;
    -- due: the job's pay (default the final approved comp). adjusted: an
    -- 'adjustment' item paying what is still owed. clawback_pending: a 'clawback'
    -- item recording money the worker paid back (entered positive, stored negative).
    v_kind := CASE v_status WHEN 'due' THEN 'payout' WHEN 'adjusted' THEN 'adjustment' ELSE 'clawback' END;
    v_default := CASE v_kind
                   WHEN 'payout' THEN v_final.worker_comp_cents
                   ELSE abs(private.fin_worker_outstanding(r.id, p_staff_id))
                 END;
    -- Stale-view guard: what the office saw (expected_kind, expected_default_cents)
    -- must still be true. Another admin's worker adjustment can flip a clawback into
    -- a top-up, or change the outstanding; a payout recorded from the old view would
    -- then move money the wrong way or settle a different figure, so it is refused
    -- (BALANCE_CHANGED) and the office reloads.
    IF (v_item ->> 'expected_kind') IS NOT NULL AND (v_item ->> 'expected_kind') <> v_kind THEN
      PERFORM private.v2_fail('BALANCE_CHANGED', 'What is owed on a job in this payout changed: reload and check');
    END IF;
    IF (v_item ->> 'expected_default_cents') IS NOT NULL
      AND (v_item ->> 'expected_default_cents')::bigint IS DISTINCT FROM v_default
    THEN
      PERFORM private.v2_fail('BALANCE_CHANGED', 'What is owed on a job in this payout changed: reload and check');
    END IF;
    v_amount := COALESCE((v_item ->> 'amount_cents')::bigint, v_default);
    IF v_kind <> 'payout' AND v_amount = 0 THEN
      PERFORM private.v2_bad_input('p_items', 'A settlement needs a non-zero amount');
    END IF;
    IF v_amount <> v_default AND v_note IS NULL THEN
      PERFORM private.v2_bad_input('p_note', 'Say why the amount differs from the agreed pay');
    END IF;
    v_signed := CASE WHEN v_kind = 'clawback' THEN -v_amount ELSE v_amount END;
    v_total := v_total + v_signed;
    v_lines := v_lines || jsonb_build_array(jsonb_build_object(
      'request_id', r.id, 'price_version_id', v_final.id, 'amount_cents', v_signed, 'kind', v_kind,
      'from_state', v_status, 'default_amount_cents', v_default
    ));
  END LOOP;
  IF abs(v_total) > 100000000000 THEN
    PERFORM private.v2_bad_input('p_items', 'The payout total is out of range');
  END IF;

  INSERT INTO public."WorkerPayouts" (
    staff_id, status, method, reference, paid_at, total_cents, idempotency_key, created_by
  ) VALUES (
    p_staff_id, 'paid', v_method, v_reference, v_paid_at, v_total, p_idempotency_key, auth.uid()
  )
  RETURNING * INTO v_payout;

  INSERT INTO public."WorkerPayoutItems" (payout_id, request_id, staff_id, price_version_id, amount_cents, kind)
  SELECT v_payout.id, (line ->> 'request_id')::bigint, p_staff_id, (line ->> 'price_version_id')::bigint,
         (line ->> 'amount_cents')::bigint, line ->> 'kind'
  FROM jsonb_array_elements(v_lines) AS line;

  v_result := jsonb_build_object('payout_id', v_payout.id, 'total_cents', v_total, 'request_ids', to_jsonb(v_ids));

  -- One event per request (plan §8.4). The caller's key stores the response
  -- with the first; the rest use a derived key.
  FOR v_line IN SELECT value FROM jsonb_array_elements(v_lines) LOOP
    v_i := v_i + 1;
    v_req_id := (v_line ->> 'request_id')::bigint;
    v_after := (private.fin_recompute(v_req_id)).worker_payout_status;
    v_replay := private.v2_finish(
      v_req_id, NULL, c_rpc,
      CASE WHEN v_i = 1 THEN p_idempotency_key ELSE private.fin_derived_key(p_idempotency_key, v_req_id) END,
      v_payload, v_result,
      jsonb_build_object(
        'event_type', 'payout_recorded', 'axis', 'financial', 'entity', 'payout', 'entity_id', v_payout.id,
        'from_state', v_line ->> 'from_state', 'to_state', v_after,
        'payload', jsonb_build_object(
          'payout_id', v_payout.id, 'staff_id', p_staff_id, 'amount_cents', (v_line ->> 'amount_cents')::bigint,
          'kind', v_line ->> 'kind',
          'default_amount_cents', (v_line ->> 'default_amount_cents')::bigint, 'total_cents', v_total,
          'method', v_method, 'reference', v_reference
        ),
        'reason', v_note
      ));
    IF v_i = 1 THEN v_first := v_replay; END IF;
  END LOOP;

  RETURN v_first;
END;
$function$;

COMMENT ON FUNCTION public.fin_record_payout(bigint, jsonb, text, timestamptz, text, uuid, text) IS
  'W3 (contract §1.3): admin records a payout to one worker for one or more jobs (p_items [{request_id, amount_cents?, expected_kind?, expected_default_cents?}]). expected_kind (payout / adjustment / clawback) and expected_default_cents (the default the office saw) are optional; when sent and no longer true the call is refused with BALANCE_CHANGED, so a stale view never flips the direction or settles a different figure. Each job must be closed. The worker''s own status on the job (private.fin_worker_statuses) decides: due (the assigned worker only): a payout item, default the final approved worker comp. adjusted: an adjustment item paying what is still owed after a later worker-side adjustment. clawback_pending: a clawback item recording money the worker paid back (amount entered positive, stored negative). A former worker (paid before a reopen + reassignment) can be paid only to settle adjusted / clawback_pending. A different amount than the default needs p_note (kept in the admin-only event). One non-void payout item per (request, worker): a worker is never paid twice for a job; a new worker after a reopen + reassignment can be. One event per request. Returns the envelope of the first request with {payout_id, total_cents, request_ids}.';

-- ── fin_void_payout ────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fin_void_payout(
  p_payout_id bigint,
  p_reason text,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'fin_void_payout';
  v_payload jsonb := jsonb_build_object('payout_id', p_payout_id, 'reason', p_reason);
  v_replay jsonb;
  v_payout public."WorkerPayouts";
  v_ids bigint[];
  v_req_id bigint;
  v_result jsonb;
  v_first jsonb;
  v_env jsonb;
  v_i integer := 0;
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  -- Lock order: the requests (in id order; a payout's items never change), then
  -- the payout.
  SELECT array_agg(DISTINCT request_id ORDER BY request_id) INTO v_ids
  FROM public."WorkerPayoutItems" WHERE payout_id = p_payout_id;
  PERFORM 1 FROM public."MaintenanceRequests" WHERE id = ANY (v_ids) ORDER BY id FOR UPDATE;
  SELECT * INTO v_payout FROM public."WorkerPayouts" WHERE id = p_payout_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payout not found' USING ERRCODE = 'P0002';
  END IF;

  v_replay := private.fin_lookup(c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;

  IF v_payout.status = 'void' THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'This payout is already void');
  END IF;
  IF NULLIF(trim(COALESCE(p_reason, '')), '') IS NULL THEN
    PERFORM private.v2_bad_input('p_reason', 'Say why the payout is void');
  END IF;
  -- A worker's 'payout' item is the anchor of their top-ups / clawbacks on that
  -- job (fin_worker_outstanding is NULL without it). Voiding it while such items
  -- are live would leave them counted in worker_paid_cents but owned by nobody
  -- (a former worker drops out of fin_worker_statuses), or, for the assigned
  -- worker, turn them into a phantom clawback after the job is paid again. So
  -- the top-ups / clawbacks are voided first (newest first), then the payout.
  IF EXISTS (
    SELECT 1
    FROM public."WorkerPayoutItems" AS anchor
    JOIN public."WorkerPayoutItems" AS item
      ON item.request_id = anchor.request_id AND item.staff_id = anchor.staff_id
    JOIN public."WorkerPayouts" AS other ON other.id = item.payout_id
    WHERE anchor.payout_id = v_payout.id AND anchor.kind = 'payout' AND NOT anchor.voided
      AND item.payout_id <> v_payout.id AND item.kind IN ('adjustment', 'clawback')
      AND NOT item.voided AND other.status <> 'void'
  ) THEN
    PERFORM private.v2_fail('HAS_SETTLEMENTS', 'Void this worker''s top-up or clawback for the job first');
  END IF;

  UPDATE public."WorkerPayouts" SET status = 'void', voided_at = now() WHERE id = v_payout.id;
  UPDATE public."WorkerPayoutItems" SET voided = true WHERE payout_id = v_payout.id AND NOT voided;

  v_result := jsonb_build_object('payout_id', v_payout.id, 'request_ids', to_jsonb(v_ids));
  FOREACH v_req_id IN ARRAY v_ids LOOP
    v_i := v_i + 1;
    PERFORM private.fin_recompute(v_req_id);
    v_env := private.v2_finish(
      v_req_id, NULL, c_rpc,
      CASE WHEN v_i = 1 THEN p_idempotency_key ELSE private.fin_derived_key(p_idempotency_key, v_req_id) END,
      v_payload, v_result,
      jsonb_build_object(
        'event_type', 'payout_voided', 'axis', 'financial', 'entity', 'payout', 'entity_id', v_payout.id,
        'from_state', v_payout.status,
        'to_state', (SELECT worker_payout_status FROM public."MaintenanceRequestFinancials" WHERE request_id = v_req_id),
        'payload', jsonb_build_object('payout_id', v_payout.id, 'staff_id', v_payout.staff_id,
                                      'total_cents', v_payout.total_cents),
        'reason', trim(p_reason)
      ));
    IF v_i = 1 THEN v_first := v_env; END IF;
  END LOOP;

  RETURN v_first;
END;
$function$;

COMMENT ON FUNCTION public.fin_void_payout(bigint, text, uuid) IS
  'W3 (contract §1.3): admin voids a payout and its items. A payout item makes the assigned worker due again; a former worker''s payout item takes them off the job''s payout (they can''t be paid for it again); a top-up / clawback item reopens what it settled. Refused (HAS_SETTLEMENTS) while a payout item''s worker still has a live top-up / clawback on that job: void those first. One event per request; the reason is kept in the admin-only event.';

-- ── fin_record_adjustment ──────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fin_record_adjustment(
  p_request_id bigint,
  p_side text,
  p_amount_cents bigint,
  p_reason text,
  p_expected_version integer,
  p_idempotency_key uuid,
  p_kind text DEFAULT 'adjustment'
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'fin_record_adjustment';
  v_side text := lower(trim(COALESCE(p_side, '')));
  v_kind text := lower(trim(COALESCE(p_kind, 'adjustment')));
  v_payload jsonb := jsonb_build_object('request_id', p_request_id, 'side', p_side, 'amount_cents', p_amount_cents,
                                        'reason', p_reason, 'kind', p_kind, 'expected_version', p_expected_version);
  v_replay jsonb;
  v_before public."MaintenanceRequestFinancials";
  v_after public."MaintenanceRequestFinancials";
  v_adj public."FinancialAdjustments";
BEGIN
  PERFORM private.v2_require_role(ARRAY['admin']);
  v_replay := private.v2_begin(p_request_id, p_expected_version, c_rpc, p_idempotency_key, v_payload);
  IF v_replay IS NOT NULL THEN RETURN v_replay; END IF;

  IF v_side NOT IN ('landlord', 'worker') THEN
    PERFORM private.v2_bad_input('p_side', 'Choose the landlord side or the worker side');
  END IF;
  IF v_kind NOT IN ('adjustment', 'dispute', 'dispute_resolved') THEN
    PERFORM private.v2_bad_input('p_kind', 'Unknown adjustment kind');
  END IF;
  IF v_kind <> 'adjustment' AND v_side <> 'landlord' THEN
    PERFORM private.v2_bad_input('p_side', 'Disputes are on the landlord side');
  END IF;
  IF p_amount_cents IS NULL OR abs(p_amount_cents) > 100000000000
    OR (v_kind = 'adjustment' AND p_amount_cents = 0)
  THEN
    PERFORM private.v2_bad_input('p_amount_cents', 'Enter a non-zero amount in cents');
  END IF;
  IF NULLIF(trim(COALESCE(p_reason, '')), '') IS NULL THEN
    PERFORM private.v2_bad_input('p_reason', 'Say why');
  END IF;

  v_before := private.fin_derive(p_request_id);
  IF v_kind = 'dispute' AND v_before.dispute_open THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'A dispute is already open');
  END IF;
  IF v_kind = 'dispute_resolved' AND NOT v_before.dispute_open THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'There is no open dispute');
  END IF;

  INSERT INTO public."FinancialAdjustments" (request_id, side, kind, amount_cents, reason, approved_by, idempotency_key)
  VALUES (p_request_id, v_side, v_kind, p_amount_cents, trim(p_reason), auth.uid(), p_idempotency_key)
  RETURNING * INTO v_adj;
  v_after := private.fin_recompute(p_request_id);

  RETURN private.v2_finish(p_request_id, NULL, c_rpc, p_idempotency_key, v_payload,
    jsonb_build_object('adjustment_id', v_adj.id,
                       'landlord_billing_status', v_after.landlord_billing_status,
                       'worker_payout_status', v_after.worker_payout_status),
    jsonb_build_object(
      'event_type', CASE v_kind WHEN 'dispute' THEN 'dispute_opened'
                                WHEN 'dispute_resolved' THEN 'dispute_resolved'
                                ELSE 'adjustment_recorded' END,
      'axis', 'financial', 'entity', 'adjustment', 'entity_id', v_adj.id,
      'from_state', CASE WHEN v_side = 'landlord' THEN v_before.landlord_billing_status ELSE v_before.worker_payout_status END,
      'to_state', CASE WHEN v_side = 'landlord' THEN v_after.landlord_billing_status ELSE v_after.worker_payout_status END,
      'payload', jsonb_build_object('adjustment_id', v_adj.id, 'side', v_side, 'kind', v_kind,
                                    'amount_cents', p_amount_cents),
      'reason', trim(p_reason)
    ));
END;
$function$;

COMMENT ON FUNCTION public.fin_record_adjustment(bigint, text, bigint, text, integer, uuid, text) IS
  'W3 (contract §1.3): admin records a signed adjustment on the landlord or worker side (admin only, append-only). p_kind dispute / dispute_resolved (landlord side) open and close a dispute (landlord_billing_status disputed). Returns the envelope with {adjustment_id, landlord_billing_status, worker_payout_status}.';

-- ── Grants ─────────────────────────────────────────────────────────

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.fin_issue_invoice(bigint, integer, uuid, date)',
    'public.fin_void_invoice(bigint, text, uuid)',
    'public.fin_record_landlord_txn(bigint, text, bigint, text, timestamptz, text, uuid, bigint, boolean)',
    'public.fin_record_payout(bigint, jsonb, text, timestamptz, text, uuid, text)',
    'public.fin_void_payout(bigint, text, uuid)',
    'public.fin_record_adjustment(bigint, text, bigint, text, integer, uuid, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END;
$$;
