-- Wave 3 / WS-5 (finance), group 4: finance reads
-- (contract §1.3, §1.4; rpc contract §2; plan §6.1, §11).
--
--   fin_report(kind, from, to)   admin: ar_aging | payouts_due | job_profitability |
--                                cash_in | exceptions (jsonb[])
--   fin_my_invoices()            landlord: own invoices (not drafts)
--   fin_my_payouts()             worker: own payout items
--   fin_my_billed(year)          landlord: own issued invoices (decision #24, "billed" =
--                                invoiced); admin: every issued invoice. One day of slack
--                                each side of the calendar year, so the client can bucket
--                                by its own local year.
--   get_request_workflow         re-created from its latest body
--                                (20261203120100_w2_r2_next_action_reads_money_text).
--                                Diff: admin adds `finance` (the MaintenanceRequestFinancials
--                                row — cached, else derived — plus invoice, invoices,
--                                transactions, payout_items, adjustments, worker_balances:
--                                every worker of the job with their own payout status and
--                                what is still outstanding, fin_worker_statuses); the owning
--                                landlord adds `my_invoice` {invoice_number, total_cents,
--                                paid_cents, balance_cents, status, due_date}; a worker adds
--                                `my_payout` {amount_cents, status, paid_at}. The tenant
--                                gets nothing new. Nothing else changes.
--
-- Read RPCs work whatever the v2 switch says (rpc contract §0).

-- ── Shapes ─────────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.fin_invoice_json(p_invoice_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT to_jsonb(invoice) || jsonb_build_object(
    'paid_cents', sums.paid_cents,
    'credited_cents', sums.credited_cents,
    'written_off_cents', sums.written_off_cents,
    'balance_cents', sums.balance_cents,
    'ledger_status', private.fin_invoice_status(invoice.id)
  )
  FROM public."MaintenanceInvoices" AS invoice
  CROSS JOIN LATERAL private.fin_invoice_sums(invoice.id) AS sums
  WHERE invoice.id = p_invoice_id
$function$;

REVOKE ALL ON FUNCTION private.fin_invoice_json(bigint) FROM public, anon, authenticated;

-- Admin: the request's whole finance picture.
CREATE OR REPLACE FUNCTION private.fin_admin_view(p_request_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  f public."MaintenanceRequestFinancials";
BEGIN
  SELECT * INTO f FROM public."MaintenanceRequestFinancials" WHERE request_id = p_request_id;
  IF NOT FOUND THEN
    f := private.fin_derive(p_request_id);
  END IF;
  RETURN to_jsonb(f) || jsonb_build_object(
    'invoice', (
      SELECT private.fin_invoice_json(invoice.id)
      FROM public."MaintenanceInvoices" AS invoice
      WHERE invoice.request_id = p_request_id AND invoice.status = 'issued'
      ORDER BY invoice.id DESC
      LIMIT 1
    ),
    'invoices', COALESCE((
      SELECT jsonb_agg(private.fin_invoice_json(invoice.id) ORDER BY invoice.id DESC)
      FROM public."MaintenanceInvoices" AS invoice
      WHERE invoice.request_id = p_request_id
    ), '[]'::jsonb),
    'transactions', COALESCE((
      SELECT jsonb_agg(to_jsonb(txn) || jsonb_build_object('invoice_number', invoice.invoice_number)
                       ORDER BY txn.id DESC)
      FROM public."LandlordTransactions" AS txn
      JOIN public."MaintenanceInvoices" AS invoice ON invoice.id = txn.invoice_id
      WHERE txn.request_id = p_request_id
    ), '[]'::jsonb),
    'payout_items', COALESCE((
      SELECT jsonb_agg(to_jsonb(item) || jsonb_build_object(
               'payout_status', payout.status,
               'staff_id', payout.staff_id,
               'method', payout.method,
               'reference', payout.reference,
               'paid_at', payout.paid_at,
               'payout_total_cents', payout.total_cents
             ) ORDER BY item.id DESC)
      FROM public."WorkerPayoutItems" AS item
      JOIN public."WorkerPayouts" AS payout ON payout.id = item.payout_id
      WHERE item.request_id = p_request_id
    ), '[]'::jsonb),
    'adjustments', COALESCE((
      SELECT jsonb_agg(to_jsonb(adj) ORDER BY adj.id DESC)
      FROM public."FinancialAdjustments" AS adj
      WHERE adj.request_id = p_request_id
    ), '[]'::jsonb),
    -- Every worker of the job (the assigned one first, then former workers with
    -- a live payout item): own status and outstanding (> 0 owed to them, < 0
    -- owed back), so the office can settle a former worker's balance too.
    'worker_balances', COALESCE((
      SELECT jsonb_agg(jsonb_build_object(
               'staff_id', s.staff_id,
               'staff_name', NULLIF(trim(concat_ws(' ', staff.first_name, staff.last_name)), ''),
               'status', s.status,
               'outstanding_cents', s.outstanding_cents,
               'is_assigned', s.is_assigned
             ) ORDER BY s.is_assigned DESC, s.staff_id)
      FROM private.fin_worker_statuses(p_request_id) AS s
      LEFT JOIN public."Staff" AS staff ON staff.id = s.staff_id
    ), '[]'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION private.fin_admin_view(bigint) FROM public, anon, authenticated;

-- Landlord: their own invoice for the request (live first, else the latest void one).
CREATE OR REPLACE FUNCTION private.fin_landlord_invoice(p_request_id bigint, p_landlord_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT jsonb_build_object(
    'invoice_number', invoice.invoice_number,
    'total_cents', invoice.total_cents,
    'paid_cents', sums.paid_cents,
    'balance_cents', sums.balance_cents,
    'status', private.fin_invoice_status(invoice.id),
    'due_date', invoice.due_date
  )
  FROM public."MaintenanceInvoices" AS invoice
  CROSS JOIN LATERAL private.fin_invoice_sums(invoice.id) AS sums
  WHERE invoice.request_id = p_request_id
    AND invoice.landlord_id = p_landlord_id
    AND invoice.status <> 'draft'
  ORDER BY (invoice.status = 'issued') DESC, invoice.id DESC
  LIMIT 1
$function$;

REVOKE ALL ON FUNCTION private.fin_landlord_invoice(bigint, bigint) FROM public, anon, authenticated;

-- Worker: their own payout for the request; 'due' (own agreed pay) once closed and unpaid.
CREATE OR REPLACE FUNCTION private.fin_worker_payout(p_request_id bigint, p_staff_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_out jsonb;
  r public."MaintenanceRequests";
BEGIN
  IF p_staff_id IS NULL THEN
    RETURN NULL;
  END IF;
  SELECT jsonb_build_object(
           'amount_cents', item.amount_cents,
           'status', CASE payout.status WHEN 'pending' THEN 'scheduled' ELSE payout.status END,
           'paid_at', payout.paid_at
         )
  INTO v_out
  FROM public."WorkerPayoutItems" AS item
  JOIN public."WorkerPayouts" AS payout ON payout.id = item.payout_id
  WHERE item.request_id = p_request_id
    AND payout.staff_id = p_staff_id
    AND item.kind = 'payout'
    AND NOT item.voided
    AND payout.status <> 'void'
  ORDER BY item.id DESC
  LIMIT 1;
  IF v_out IS NOT NULL THEN
    RETURN v_out;
  END IF;

  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF r.work_stage = 'closed' AND r.assigned_staff_id = p_staff_id THEN
    RETURN jsonb_build_object(
      'amount_cents', (private.v2_approved_version(r.id)).worker_comp_cents,
      'status', 'due',
      'paid_at', NULL
    );
  END IF;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.fin_worker_payout(bigint, bigint) FROM public, anon, authenticated;

-- ── fin_my_invoices / fin_my_payouts / fin_my_billed ───────────────

CREATE OR REPLACE FUNCTION public.fin_my_invoices()
RETURNS jsonb[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_landlord bigint;
BEGIN
  IF private.v2_viewer_role() IS DISTINCT FROM 'landlord' THEN
    RAISE EXCEPTION 'Only an owner has invoices' USING ERRCODE = '42501';
  END IF;
  v_landlord := private.current_landlord_id();

  RETURN COALESCE((
    SELECT array_agg(
      jsonb_build_object(
        'invoice_id', invoice.id,
        'invoice_number', invoice.invoice_number,
        'request_id', request.id,
        'request_number', request.request_number,
        'title', request.title,
        'property_name', property.property_name,
        'unit_name', unit.unit_label,
        'total_cents', invoice.total_cents,
        'paid_cents', sums.paid_cents,
        'balance_cents', sums.balance_cents,
        'status', private.fin_invoice_status(invoice.id),
        'issued_at', invoice.issued_at,
        'due_date', invoice.due_date
      )
      ORDER BY (invoice.status = 'issued') DESC, invoice.issued_at DESC, invoice.id DESC
    )
    FROM public."MaintenanceInvoices" AS invoice
    CROSS JOIN LATERAL private.fin_invoice_sums(invoice.id) AS sums
    JOIN public."MaintenanceRequests" AS request ON request.id = invoice.request_id
    LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
    LEFT JOIN public."Properties" AS property ON property.id = COALESCE(request.property_id, unit.property_id)
    WHERE invoice.landlord_id = v_landlord AND invoice.status <> 'draft'
  ), ARRAY[]::jsonb[]);
END;
$function$;

COMMENT ON FUNCTION public.fin_my_invoices() IS
  'W3 (contract §1.3): the calling landlord''s own invoices (not drafts): total_cents, paid_cents, balance_cents, status (invoiced / partially_paid / paid / credit_balance / written_off / void), due_date. 42501 for anyone else.';

CREATE OR REPLACE FUNCTION public.fin_my_payouts()
RETURNS jsonb[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_staff bigint;
BEGIN
  IF private.v2_viewer_role() IS DISTINCT FROM 'worker' THEN
    RAISE EXCEPTION 'Only a worker has payouts' USING ERRCODE = '42501';
  END IF;
  v_staff := private.current_staff_id();

  RETURN COALESCE((
    SELECT array_agg(
      jsonb_build_object(
        'payout_id', payout.id,
        'item_id', item.id,
        'request_id', request.id,
        'request_number', request.request_number,
        'title', request.title,
        'amount_cents', item.amount_cents,
        'status', CASE WHEN item.voided THEN 'void'
                       WHEN payout.status = 'pending' THEN 'scheduled'
                       ELSE payout.status END,
        'method', payout.method,
        'reference', payout.reference,
        'paid_at', payout.paid_at
      )
      ORDER BY payout.paid_at DESC NULLS FIRST, item.id DESC
    )
    FROM public."WorkerPayoutItems" AS item
    JOIN public."WorkerPayouts" AS payout ON payout.id = item.payout_id
    JOIN public."MaintenanceRequests" AS request ON request.id = item.request_id
    WHERE payout.staff_id = v_staff
  ), ARRAY[]::jsonb[]);
END;
$function$;

COMMENT ON FUNCTION public.fin_my_payouts() IS
  'W3 (contract §1.3): the calling worker''s own payout items: amount_cents, status (paid / scheduled / failed / void), paid_at, method, reference. 42501 for anyone else.';

CREATE OR REPLACE FUNCTION public.fin_my_billed(p_year integer)
RETURNS jsonb[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_role text := private.v2_viewer_role();
  v_landlord bigint;
  v_from timestamptz;
  v_to timestamptz;
BEGIN
  IF v_role IS NULL OR v_role NOT IN ('landlord', 'admin') THEN
    RAISE EXCEPTION 'This account cannot do this' USING ERRCODE = '42501';
  END IF;
  IF p_year IS NULL OR p_year < 2000 OR p_year > 9998 THEN
    PERFORM private.v2_bad_input('p_year', 'Choose a year');
  END IF;
  v_landlord := CASE WHEN v_role = 'landlord' THEN private.current_landlord_id() END;
  v_from := make_timestamptz(p_year, 1, 1, 0, 0, 0, 'UTC') - interval '1 day';
  v_to := make_timestamptz(p_year + 1, 1, 1, 0, 0, 0, 'UTC') + interval '1 day';

  RETURN COALESCE((
    SELECT array_agg(
      jsonb_build_object(
        'invoice_id', invoice.id,
        'request_id', invoice.request_id,
        'property_id', COALESCE(request.property_id, unit.property_id),
        'total_cents', invoice.total_cents,
        'issued_at', invoice.issued_at
      )
      ORDER BY invoice.issued_at, invoice.id
    )
    FROM public."MaintenanceInvoices" AS invoice
    JOIN public."MaintenanceRequests" AS request ON request.id = invoice.request_id
    LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
    WHERE invoice.status = 'issued'
      AND invoice.issued_at >= v_from AND invoice.issued_at < v_to
      AND (v_landlord IS NULL OR invoice.landlord_id = v_landlord)
  ), ARRAY[]::jsonb[]);
END;
$function$;

COMMENT ON FUNCTION public.fin_my_billed(integer) IS
  'W3 (contract §1.4, decision #24): issued (non-void) maintenance invoices around calendar year p_year (one day of slack each side): {invoice_id, request_id, property_id, total_cents, issued_at}. The calling landlord''s own; every invoice for an admin; 42501 for anyone else.';

-- ── fin_report ─────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.fin_report(p_kind text, p_from date DEFAULT NULL, p_to date DEFAULT NULL)
RETURNS jsonb[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_kind text := lower(trim(COALESCE(p_kind, '')));
  v_today date := (now() AT TIME ZONE 'UTC')::date;
  v_as_of date := COALESCE(p_to, (now() AT TIME ZONE 'UTC')::date);
  v_out jsonb[];
BEGIN
  IF private.v2_viewer_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'This account cannot do this' USING ERRCODE = '42501';
  END IF;
  IF p_from IS NOT NULL AND p_to IS NOT NULL AND p_from > p_to THEN
    PERFORM private.v2_bad_input('p_from', 'The start date is after the end date');
  END IF;

  IF v_kind = 'ar_aging' THEN
    -- Open balance per invoice AS OF p_to (today by default), aged by days past
    -- the due date: 0 (not yet due or under 30 days late), 30, 60, 90+. An
    -- invoice counts when it was issued on or before p_to (and on or after
    -- p_from when given) and was still live at p_to: one voided after p_to
    -- still counts, with the transactions received up to p_to.
    WITH open_invoices AS (
      SELECT invoice.id, invoice.landlord_id, invoice.due_date,
             invoice.total_cents - COALESCE((
               SELECT sum(txn.amount_cents) FROM public."LandlordTransactions" AS txn
               WHERE txn.invoice_id = invoice.id AND (txn.received_at AT TIME ZONE 'UTC')::date <= v_as_of
             ), 0) AS balance,
             v_as_of - invoice.due_date AS days_late
      FROM public."MaintenanceInvoices" AS invoice
      WHERE invoice.status <> 'draft'
        AND (invoice.voided_at IS NULL OR (invoice.voided_at AT TIME ZONE 'UTC')::date > v_as_of)
        AND (invoice.issued_at AT TIME ZONE 'UTC')::date <= v_as_of
        AND (p_from IS NULL OR (invoice.issued_at AT TIME ZONE 'UTC')::date >= p_from)
    )
    SELECT array_agg(row_json ORDER BY row_json ->> 'landlord_name', (row_json ->> 'landlord_id')::bigint)
    INTO v_out
    FROM (
      SELECT jsonb_build_object(
        'landlord_id', o.landlord_id,
        'landlord_name', COALESCE(NULLIF(landlord.company_name, ''), trim(concat_ws(' ', landlord.first_name, landlord.last_name))),
        'invoice_count', count(*),
        'bucket_0_cents', COALESCE(sum(o.balance) FILTER (WHERE o.days_late < 30), 0),
        'bucket_30_cents', COALESCE(sum(o.balance) FILTER (WHERE o.days_late >= 30 AND o.days_late < 60), 0),
        'bucket_60_cents', COALESCE(sum(o.balance) FILTER (WHERE o.days_late >= 60 AND o.days_late < 90), 0),
        'bucket_90_cents', COALESCE(sum(o.balance) FILTER (WHERE o.days_late >= 90), 0),
        'balance_cents', sum(o.balance),
        'oldest_due_date', min(o.due_date)
      ) AS row_json
      FROM open_invoices AS o
      JOIN public."Landlords" AS landlord ON landlord.id = o.landlord_id
      WHERE o.balance > 0
      GROUP BY o.landlord_id, landlord.company_name, landlord.first_name, landlord.last_name
    ) AS grouped;

  ELSIF v_kind = 'payouts_due' THEN
    -- One row per (job, worker) with something to record (fin_worker_statuses):
    -- due (the assigned worker; amount = the agreed pay), adjusted / clawback_pending
    -- (any worker of the job, a former one too; amount = what is still
    -- outstanding, signed: > 0 owed to the worker, < 0 owed back).
    SELECT array_agg(row_json ORDER BY row_json ->> 'closed_at', (row_json ->> 'request_id')::bigint,
                     (row_json ->> 'staff_id')::bigint)
    INTO v_out
    FROM (
      SELECT jsonb_build_object(
        'request_id', request.id,
        'request_number', request.request_number,
        'title', request.title,
        'staff_id', s.staff_id,
        'staff_name', trim(concat_ws(' ', staff.first_name, staff.last_name)),
        'worker_payout_status', s.status,
        'amount_cents', CASE WHEN s.status = 'due'
                             THEN (private.v2_approved_version(request.id)).worker_comp_cents
                             ELSE s.outstanding_cents END,
        'closed_at', request.admin_closed_at,
        'days_since_close', v_today - (request.admin_closed_at AT TIME ZONE 'UTC')::date,
        'landlord_billing_status', d.landlord_billing_status
      ) AS row_json
      FROM public."MaintenanceRequests" AS request
      CROSS JOIN LATERAL private.fin_derive(request.id) AS d
      CROSS JOIN LATERAL private.fin_worker_statuses(request.id) AS s
      LEFT JOIN public."Staff" AS staff ON staff.id = s.staff_id
      WHERE request.workflow_version = 2
        AND request.work_stage = 'closed'
        AND s.status IN ('due', 'adjusted', 'clawback_pending')
        AND (p_from IS NULL OR (request.admin_closed_at AT TIME ZONE 'UTC')::date >= p_from)
        AND (p_to IS NULL OR (request.admin_closed_at AT TIME ZONE 'UTC')::date <= p_to)
    ) AS rows_;

  ELSIF v_kind = 'job_profitability' THEN
    -- Closed v2 jobs; cost_known = false (legacy snapshots) are left out of every
    -- profit, margin and markup figure (plan §11).
    SELECT array_agg(row_json ORDER BY row_json ->> 'closed_at', (row_json ->> 'request_id')::bigint)
    INTO v_out
    FROM (
      SELECT jsonb_build_object(
        'request_id', request.id,
        'request_number', request.request_number,
        'title', request.title,
        'property_name', property.property_name,
        'closed_at', request.admin_closed_at,
        'original_worker_comp_cents', orig.worker_comp_cents,
        'final_worker_comp_cents', fin.worker_comp_cents,
        'original_landlord_price_cents', orig.landlord_price_cents,
        'final_landlord_price_cents', fin.landlord_price_cents,
        'cost_cents', fin.cost_cents,
        'markup_cents', fin.markup_cents,
        'markup_bps', fin.markup_bps,
        'effective_markup_bps', private.v2_round_div((fin.markup_cents - fin.discount_cents) * 10000, fin.markup_base_cents),
        'profit_cents', fin.gross_profit_cents,
        'margin_bps', private.v2_round_div(fin.gross_profit_cents * 10000, fin.landlord_price_cents - fin.tax_cents),
        'markup_flag', fin.markup_flag,
        'landlord_adjustments_cents', d.landlord_adjustments_cents,
        'worker_adjustments_cents', d.worker_adjustments_cents,
        'net_profit_cents', fin.gross_profit_cents + d.landlord_adjustments_cents - d.worker_adjustments_cents,
        'landlord_billing_status', d.landlord_billing_status,
        'worker_payout_status', d.worker_payout_status
      ) AS row_json
      FROM public."MaintenanceRequests" AS request
      CROSS JOIN LATERAL private.fin_derive(request.id) AS d
      JOIN public."MaintenancePriceVersions" AS fin ON fin.id = d.final_version_id
      LEFT JOIN public."MaintenancePriceVersions" AS orig ON orig.id = d.original_version_id
      LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
      LEFT JOIN public."Properties" AS property ON property.id = COALESCE(request.property_id, unit.property_id)
      WHERE request.workflow_version = 2
        AND request.work_stage = 'closed'
        AND fin.cost_known
        AND fin.landlord_price_cents IS NOT NULL
        AND COALESCE(orig.cost_known, true)
        AND (p_from IS NULL OR (request.admin_closed_at AT TIME ZONE 'UTC')::date >= p_from)
        AND (p_to IS NULL OR (request.admin_closed_at AT TIME ZONE 'UTC')::date <= p_to)
    ) AS rows_;

  ELSIF v_kind = 'cash_in' THEN
    SELECT array_agg(row_json ORDER BY row_json ->> 'method', row_json ->> 'reference' NULLS FIRST)
    INTO v_out
    FROM (
      SELECT jsonb_build_object(
        'method', txn.method,
        'reference', txn.reference,
        'transaction_count', count(*),
        'payments_cents', COALESCE(sum(txn.amount_cents) FILTER (WHERE txn.type = 'payment'), 0),
        'refunds_cents', COALESCE(sum(txn.amount_cents) FILTER (WHERE txn.type = 'refund'), 0),
        'net_cents', sum(txn.amount_cents),
        'first_received_at', min(txn.received_at),
        'last_received_at', max(txn.received_at),
        'invoice_numbers', to_jsonb(array_agg(DISTINCT invoice.invoice_number))
      ) AS row_json
      FROM public."LandlordTransactions" AS txn
      JOIN public."MaintenanceInvoices" AS invoice ON invoice.id = txn.invoice_id
      WHERE txn.type IN ('payment', 'refund')
        AND (p_from IS NULL OR (txn.received_at AT TIME ZONE 'UTC')::date >= p_from)
        AND (p_to IS NULL OR (txn.received_at AT TIME ZONE 'UTC')::date <= p_to)
      GROUP BY txn.method, txn.reference
    ) AS grouped;

  ELSIF v_kind = 'exceptions' THEN
    -- Current state (the dates are not used): closed but uninvoiced; landlord
    -- paid but the payout still pending after 7 days; negative margin; ledger
    -- drift (the cache disagrees with the ledgers, a closed job has no cache
    -- row, or a live invoice no longer matches the final approved price).
    WITH v2 AS (
      SELECT request.*, d AS derived, cache AS cached,
             private.v2_approved_version(request.id) AS fin
      FROM public."MaintenanceRequests" AS request
      CROSS JOIN LATERAL private.fin_derive(request.id) AS d
      LEFT JOIN public."MaintenanceRequestFinancials" AS cache ON cache.request_id = request.id
      WHERE request.workflow_version = 2 AND request.work_stage IN ('closed', 'cancelled')
    ),
    found AS (
      SELECT 'closed_uninvoiced' AS kind, v2.id, v2.request_number, v2.title,
             (v2.fin).landlord_price_cents AS amount_cents, v2.admin_closed_at AS since, NULL::text AS detail
      FROM v2 WHERE (v2.derived).landlord_billing_status = 'unbilled'
      UNION ALL
      SELECT 'payout_pending', v2.id, v2.request_number, v2.title,
             (v2.fin).worker_comp_cents, last_paid.at, (v2.derived).worker_payout_status
      FROM v2
      CROSS JOIN LATERAL (
        SELECT max(txn.received_at) AS at FROM public."LandlordTransactions" AS txn
        WHERE txn.invoice_id = (v2.derived).invoice_id AND txn.type = 'payment'
      ) AS last_paid
      WHERE (v2.derived).landlord_billing_status IN ('paid', 'credit_balance')
        AND (v2.derived).worker_payout_status IN ('due', 'scheduled')
        AND last_paid.at < now() - interval '7 days'
      UNION ALL
      SELECT 'negative_margin', v2.id, v2.request_number, v2.title,
             (v2.fin).gross_profit_cents, v2.admin_closed_at, (v2.fin).markup_flag
      FROM v2
      WHERE v2.work_stage = 'closed' AND (v2.fin).cost_known AND (v2.fin).gross_profit_cents < 0
      UNION ALL
      SELECT 'ledger_drift', v2.id, v2.request_number, v2.title, NULL::bigint, COALESCE((v2.cached).updated_at, v2.admin_closed_at),
             CASE WHEN (v2.cached).request_id IS NULL THEN 'cache_missing' ELSE 'cache_mismatch' END
      FROM v2
      WHERE (v2.cached).request_id IS NULL
         OR ((v2.cached).landlord_billing_status, (v2.cached).worker_payout_status, (v2.cached).settlement_status,
             (v2.cached).invoice_id, (v2.cached).invoiced_cents, (v2.cached).landlord_paid_cents,
             (v2.cached).landlord_credited_cents, (v2.cached).landlord_written_off_cents,
             (v2.cached).landlord_balance_cents, (v2.cached).worker_paid_cents,
             (v2.cached).landlord_adjustments_cents, (v2.cached).worker_adjustments_cents,
             (v2.cached).final_version_id, (v2.cached).dispute_open)
            IS DISTINCT FROM
            ((v2.derived).landlord_billing_status, (v2.derived).worker_payout_status, (v2.derived).settlement_status,
             (v2.derived).invoice_id, (v2.derived).invoiced_cents, (v2.derived).landlord_paid_cents,
             (v2.derived).landlord_credited_cents, (v2.derived).landlord_written_off_cents,
             (v2.derived).landlord_balance_cents, (v2.derived).worker_paid_cents,
             (v2.derived).landlord_adjustments_cents, (v2.derived).worker_adjustments_cents,
             (v2.derived).final_version_id, (v2.derived).dispute_open)
      UNION ALL
      SELECT 'ledger_drift', v2.id, v2.request_number, v2.title,
             (v2.derived).invoiced_cents - (v2.fin).landlord_price_cents, COALESCE((v2.cached).updated_at, v2.admin_closed_at), 'invoice_total_mismatch'
      FROM v2
      WHERE (v2.derived).invoice_id IS NOT NULL
        AND (v2.derived).invoiced_cents IS DISTINCT FROM (v2.fin).landlord_price_cents
    )
    SELECT array_agg(jsonb_build_object(
             'kind', found.kind,
             'request_id', found.id,
             'request_number', found.request_number,
             'title', found.title,
             'amount_cents', found.amount_cents,
             'since', found.since,
             'detail', found.detail
           ) ORDER BY found.kind, found.id)
    INTO v_out
    FROM found;

  ELSE
    PERFORM private.v2_bad_input('p_kind', 'Unknown report');
  END IF;

  RETURN COALESCE(v_out, ARRAY[]::jsonb[]);
END;
$function$;

COMMENT ON FUNCTION public.fin_report(text, date, date) IS
  'W3 (contract §1.3): admin finance reports. ar_aging: open balance per landlord as of p_to of the invoices issued between p_from and p_to and still live at p_to (one voided later still counts), in 0/30/60/90+ day buckets past due. payouts_due: one row per closed job and worker with something to record (closed between p_from and p_to): due (the assigned worker, amount = the agreed pay), adjusted / clawback_pending (any worker of the job, a former one too, amount = what is still outstanding, < 0 owed back). job_profitability: original vs final comp and price, markup, profit, margin, flag and adjustments of closed jobs (closed between p_from and p_to), excluding cost_known = false. cash_in: payments and refunds received between p_from and p_to by method and reference. exceptions (current state): closed_uninvoiced, payout_pending (landlord paid > 7 days ago), negative_margin, ledger_drift.';

-- ── get_request_workflow: role-shaped finance keys ─────────────────
-- Re-created from 20261203120100 (latest); see the header for the diff.
CREATE OR REPLACE FUNCTION public.get_request_workflow(p_request_id bigint)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_role text := private.v2_viewer_role();
  r public."MaintenanceRequests";
  w public."MaintenanceRequestWorkflow";
  v_visible boolean;
  v_next jsonb;
  v_visit jsonb;
  v_out jsonb;
  v_me bigint;
  v_offer public."MaintenanceJobOffers";
  v_approval public."LandlordApprovals";
  v_rule record;
BEGIN
  IF v_role IS NULL THEN
    RAISE EXCEPTION 'This account cannot do this' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO r FROM public."MaintenanceRequests" WHERE id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
  END IF;

  v_visible := CASE v_role
    WHEN 'admin' THEN true
    WHEN 'tenant' THEN r.submitted_by_tenant_id = private.current_tenant_id()
    WHEN 'landlord' THEN private.landlord_owns_request_location(r.unit_id, r.property_id)
    WHEN 'worker' THEN
      r.assigned_staff_id = private.current_staff_id()
      OR (r.workflow_version = 2 AND private.has_open_offer_to_me(r.id))
      OR (r.workflow_version = 1 AND private.job_available_to_me(r.id))
    ELSE false
  END;
  IF NOT COALESCE(v_visible, false) THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
  END IF;

  IF r.workflow_version <> 2 THEN
    RETURN jsonb_build_object('request_id', r.id, 'workflow_version', 1);
  END IF;

  SELECT * INTO w FROM public."MaintenanceRequestWorkflow" WHERE request_id = r.id;
  v_next := private.v2_next_action(r.id, v_role);

  SELECT jsonb_build_object(
           'visit_no', visit.visit_no,
           'window_start', visit.window_start,
           'window_end', visit.window_end,
           'status', visit.status
         )
  INTO v_visit
  FROM public."MaintenanceVisits" AS visit
  WHERE visit.request_id = r.id AND visit.status = 'planned'
  ORDER BY visit.visit_no DESC
  LIMIT 1;

  v_out := jsonb_build_object(
    'request_id', r.id,
    'workflow_version', 2,
    'work_stage', r.work_stage,
    'row_version', r.row_version,
    'viewer_role', v_role,
    'my_action', v_next -> 'my_action',
    'waiting_on', v_next -> 'waiting_on',
    'hold_kind', r.hold_kind,
    'is_emergency', COALESCE(w.emergency_version_id IS NOT NULL AND w.emergency_until > now(), false),
    'visit', v_visit
  );

  IF v_role = 'admin' THEN
    SELECT * INTO v_rule FROM private.resolve_markup_rule(r.id);
    v_out := v_out || jsonb_build_object(
      'current_version_id', w.current_price_version_id,
      'approved_version_id', w.approved_price_version_id,
      'info_requested_from', w.info_requested_from,
      'emergency', CASE WHEN w.emergency_version_id IS NOT NULL THEN jsonb_build_object(
        'version_id', w.emergency_version_id,
        'until', w.emergency_until,
        'reason', w.emergency_reason
      ) END,
      'versions', COALESCE((
        SELECT jsonb_agg(
          to_jsonb(version) || jsonb_build_object(
            'lines', COALESCE((
              SELECT jsonb_agg(to_jsonb(line) ORDER BY line.line_no)
              FROM public."MaintenancePriceLines" AS line
              WHERE line.version_id = version.id
            ), '[]'::jsonb),
            'margin_bps', CASE WHEN version.cost_known AND version.landlord_price_cents IS NOT NULL THEN
              private.v2_round_div(version.gross_profit_cents * 10000, version.landlord_price_cents - version.tax_cents)
            END,
            'effective_markup_bps', CASE WHEN version.cost_known AND version.markup_cents IS NOT NULL THEN
              private.v2_round_div((version.markup_cents - version.discount_cents) * 10000, version.markup_base_cents)
            END,
            'markup_flag', version.markup_flag
          )
          ORDER BY version.version_no DESC
        )
        FROM public."MaintenancePriceVersions" AS version
        WHERE version.request_id = r.id
      ), '[]'::jsonb),
      'offers', COALESCE((
        SELECT jsonb_agg(
          to_jsonb(offer) || jsonb_build_object(
            'events', COALESCE((
              SELECT jsonb_agg(to_jsonb(event) ORDER BY event.seq)
              FROM public."MaintenanceOfferEvents" AS event
              WHERE event.offer_id = offer.id
            ), '[]'::jsonb)
          )
          ORDER BY offer.id DESC
        )
        FROM public."MaintenanceJobOffers" AS offer
        WHERE offer.request_id = r.id
      ), '[]'::jsonb),
      'approvals', COALESCE((
        SELECT jsonb_agg(
          to_jsonb(approval) || jsonb_build_object('kind', private.v2_approval_kind(approval.id))
          ORDER BY approval.id DESC
        )
        FROM public."LandlordApprovals" AS approval
        WHERE approval.request_id = r.id
      ), '[]'::jsonb),
      'change_orders', COALESCE((
        SELECT jsonb_agg(to_jsonb(change_order) ORDER BY change_order.seq DESC)
        FROM public."MaintenanceChangeOrders" AS change_order
        WHERE change_order.request_id = r.id
      ), '[]'::jsonb),
      'events', COALESCE((
        SELECT jsonb_agg(to_jsonb(recent) ORDER BY recent.id DESC)
        FROM (
          SELECT event.*
          FROM public."MaintenanceWorkflowEvents" AS event
          WHERE event.request_id = r.id
          ORDER BY event.id DESC
          LIMIT 100
        ) AS recent
      ), '[]'::jsonb),
      'markup_rule', jsonb_build_object(
        'bps', v_rule.markup_bps,
        'min_bps', v_rule.band_min_bps,
        'max_bps', v_rule.band_max_bps,
        'source', v_rule.markup_source
      ),
      -- W3: the whole finance picture (admin only).
      'finance', private.fin_admin_view(r.id)
    );
  ELSIF v_role = 'worker' THEN
    v_me := private.current_staff_id();
    SELECT * INTO v_offer
    FROM public."MaintenanceJobOffers" AS offer
    WHERE offer.request_id = r.id AND offer.staff_id = v_me
    ORDER BY offer.id DESC
    LIMIT 1;

    v_out := v_out || jsonb_build_object(
      'my_offer', CASE WHEN v_offer.id IS NOT NULL THEN jsonb_build_object(
        'offer_id', v_offer.id,
        'status', v_offer.status,
        'worker_amount_cents', v_offer.worker_amount_cents,
        'expires_at', v_offer.expires_at,
        'scope_text', (SELECT version.scope_text_worker FROM public."MaintenancePriceVersions" AS version
                        WHERE version.id = v_offer.price_version_id),
        'events', COALESCE((
          SELECT jsonb_agg(jsonb_build_object(
                   'kind', event.kind,
                   'worker_amount_cents', event.worker_amount_cents,
                   'reason', event.reason,
                   'actor_role', event.actor_role,
                   'created_at', event.created_at
                 ) ORDER BY event.created_at, event.offer_id, event.seq)
          FROM public."MaintenanceOfferEvents" AS event
          JOIN public."MaintenanceJobOffers" AS mine ON mine.id = event.offer_id
          WHERE mine.request_id = r.id AND mine.staff_id = v_me
        ), '[]'::jsonb)
      ) END,
      'my_change_orders', COALESCE((
        SELECT jsonb_agg(jsonb_build_object(
                 'id', change_order.id,
                 'status', change_order.status,
                 'scope_change', change_order.scope_change,
                 'worker_delta_cents', change_order.worker_delta_cents,
                 'materials_delta_cents', change_order.materials_delta_cents,
                 'reason', change_order.reason
               ) ORDER BY change_order.seq)
        FROM public."MaintenanceChangeOrders" AS change_order
        WHERE change_order.request_id = r.id AND change_order.staff_id = v_me
      ), '[]'::jsonb),
      'authorized', COALESCE(
        r.assigned_staff_id = v_me
        AND r.work_stage NOT IN ('cancelled')
        AND (
          (private.v2_approved_version(r.id)).id IS NOT NULL
          OR (w.emergency_version_id IS NOT NULL AND w.emergency_until > now())
        ),
        false
      ),
      'my_comp_cents', CASE
        WHEN r.assigned_staff_id = v_me AND r.work_stage <> 'cancelled'
          THEN (private.v2_baseline_version(r.id)).worker_comp_cents
      END,
      -- W3: own payout only.
      'my_payout', private.fin_worker_payout(r.id, v_me)
    );
  ELSIF v_role = 'landlord' THEN
    SELECT * INTO v_approval
    FROM public."LandlordApprovals" AS approval
    WHERE approval.request_id = r.id
      AND approval.landlord_id = private.current_landlord_id()
      AND approval.status <> 'not_requested'
    ORDER BY approval.id DESC
    LIMIT 1;

    v_out := v_out || jsonb_build_object(
      'my_approval', CASE WHEN v_approval.id IS NOT NULL THEN jsonb_build_object(
        'approval_id', v_approval.id,
        'status', v_approval.status,
        'kind', private.v2_approval_kind(v_approval.id),
        'landlord_price_cents', v_approval.landlord_price_cents,
        'previous_approved_cents', private.v2_previous_approved_cents(v_approval.id),
        'scope_text', v_approval.scope_text,
        'expires_at', v_approval.expires_at
      ) END,
      'approved_price_cents', (private.v2_approved_version(r.id)).landlord_price_cents,
      -- W3: own invoice only.
      'my_invoice', private.fin_landlord_invoice(r.id, private.current_landlord_id())
    );
  END IF;

  RETURN v_out;
END;
$function$;

COMMENT ON FUNCTION public.get_request_workflow(bigint) IS
  'W2 (contract §2, amendment 2) + W3 (contract §1.3): role-shaped workflow view of one request. Common keys for every party; admin adds versions/offers/approvals/change orders/events/markup rule and finance; a worker (assigned or holding a live offer) adds own offer, own change orders, authorized, my_comp_cents and my_payout; the owning landlord adds own approval, the approved landlord price and my_invoice; the tenant nothing. v1 requests: {request_id, workflow_version: 1}.';

-- ── Grants ─────────────────────────────────────────────────────────

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.fin_my_invoices()',
    'public.fin_my_payouts()',
    'public.fin_my_billed(integer)',
    'public.fin_report(text, date, date)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END;
$$;
