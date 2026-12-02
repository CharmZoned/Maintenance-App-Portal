-- Wave 3 / WS-5 (finance), group 1: the finance tables
-- (docs/plans/maintenance-workflow-v2-wave3-contract.md §1.1; plan §5.3, §8.3,
-- §11; decisions #2, #18, #19, #20, #24).
--
-- House template (as Wave 1): ENABLE + FORCE RLS; REVOKE ALL from public,
-- anon and authenticated; SELECT only for authenticated; no write grant to
-- authenticated (admins included) — every write goes through the SECURITY
-- DEFINER fin_* RPCs; nothing is added to supabase_realtime; TRUNCATE is
-- revoked and refused by private.w1_deny_truncate (Wave 1 minor 3).
--
--   MaintenanceInvoices          admin; the owning landlord (landlord_id =
--                                current_landlord_id()) once status <> 'draft'.
--                                One live (non-void) invoice per request.
--                                Issued rows are immutable except the move to
--                                void (status, voided_at, voided_by).
--   LandlordTransactions         admin; the owning landlord through the invoice.
--                                Append-only (no UPDATE, no DELETE). Signed
--                                amount_cents: payment / credit / write_off /
--                                chargeback_reversal > 0, refund / chargeback < 0;
--                                a credit or write-off REVERSAL is a row of the same
--                                type with a negative amount and reverses_id = the
--                                original (same invoice, same type; the reversals of
--                                one original never exceed it in total). A refund
--                                may reverse a payment.
--   WorkerPayouts                admin; staff_id = current_staff_id().
--                                total_cents is signed: a payout that only settles a
--                                clawback (money back from the worker) is negative.
--   WorkerPayoutItems            admin; the payout's worker. staff_id mirrors the
--                                payout's worker. One non-void 'payout' item per
--                                (request, worker) (partial unique): a worker is
--                                never paid twice for one job, and a second worker
--                                after a reopen + reassignment can still be paid.
--                                'adjustment' (> 0) / 'clawback' (< 0) items settle
--                                worker-side adjustments recorded after payment.
--   FinancialAdjustments         admin only. Append-only. Signed amount_cents.
--   MaintenanceRequestFinancials admin only. The derived cache of plan §5.3,
--                                written only by private.fin_recompute under the
--                                private.fin_cache_ok session flag (the same
--                                pattern as RentCharges.amount_paid /
--                                private.rent_charge_ledger_ok).
--   StaffPayoutAccounts          admin only, empty (Stripe Connect, phase 3).
--   ProcessorFees                admin only, empty (Stripe, phase 3).
--
-- Deviations from the plan §8.3 text, by necessity or the contract:
--   * No free-text column on a landlord- or worker-readable finance table: an
--     invoice's void reason, a payout note and a write-off reason live only in
--     the admin-only MaintenanceWorkflowEvents.reason (contract preamble: "no
--     money ever appears in a non-admin-readable note").
--   * LandlordTransactions.request_id is denormalised from the invoice for the
--     reports; a CHECK-by-trigger keeps it equal to the invoice's request.
--   * WorkerPayoutItems.voided mirrors a void payout so the "one non-void
--     payout item per request" rule is a partial unique index (PGlite loads no
--     extensions, so no exclusion constraints).
--   * FinancialAdjustments.kind ('adjustment' | 'dispute' | 'dispute_resolved')
--     makes the §1.2 'disputed' status ("an open dispute adjustment")
--     representable: a landlord-side 'dispute' row opens a dispute and a later
--     'dispute_resolved' row closes it.
--   * Audit uuids (issued_by, recorded_by, …) are plain uuids, not foreign keys,
--     as in Wave 1.
--   * Counterparty reads are column-scoped: authenticated has SELECT only on the
--     business columns of MaintenanceInvoices, LandlordTransactions and
--     WorkerPayouts. The audit columns (issued_by, voided_by, recorded_by,
--     created_by) and idempotency_key are not granted, so a landlord or worker
--     can never read who in the office recorded a row or the request key. Admin
--     reads the whole rows through the SECURITY DEFINER reads
--     (get_request_workflow → finance, fin_report).

-- ── Invoice numbers: LGM-<yyyy>-<seq>, one gap-free counter per year ──

CREATE TABLE IF NOT EXISTS private.fin_invoice_counters (
  year integer PRIMARY KEY CHECK (year BETWEEN 2000 AND 9999),
  last_seq integer NOT NULL DEFAULT 0 CHECK (last_seq >= 0)
);

COMMENT ON TABLE private.fin_invoice_counters IS
  'Last invoice sequence per calendar year for LGM-<yyyy>-<seq> numbers. Row-locked by private.fin_next_invoice_number, so committed numbers are gap-free. No API access.';

REVOKE ALL ON private.fin_invoice_counters FROM public, anon, authenticated;
GRANT ALL ON private.fin_invoice_counters TO service_role;

-- ── MaintenanceInvoices ────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public."MaintenanceInvoices" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  request_id bigint NOT NULL REFERENCES public."MaintenanceRequests"(id),
  price_version_id bigint NOT NULL,
  landlord_id bigint NOT NULL REFERENCES public."Landlords"(id),
  invoice_number text NOT NULL,
  total_cents bigint NOT NULL CHECK (total_cents >= 0 AND total_cents <= 100000000000),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  status text NOT NULL DEFAULT 'issued' CHECK (status IN ('draft', 'issued', 'void')),
  issued_at timestamptz,
  due_date date,
  issued_by uuid,
  voided_at timestamptz,
  voided_by uuid,
  idempotency_key uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT invoices_number_unique UNIQUE (invoice_number),
  CONSTRAINT invoices_number_format CHECK (invoice_number ~ '^LGM-[0-9]{4}-[0-9]{4,}$'),
  CONSTRAINT invoices_version_fk FOREIGN KEY (price_version_id, request_id)
    REFERENCES public."MaintenancePriceVersions"(id, request_id),
  CONSTRAINT invoices_issued_fields CHECK (status = 'draft' OR (issued_at IS NOT NULL AND due_date IS NOT NULL)),
  CONSTRAINT invoices_void_fields CHECK ((status = 'void') = (voided_at IS NOT NULL))
);

COMMENT ON TABLE public."MaintenanceInvoices" IS
  'Per-job landlord invoice (plan §8.3, decision #19): total = the final approved version''s landlord price, due net 15 by default (decision #20). One live (non-void) invoice per request; immutable once issued except the move to void. Readers: admin; the owning landlord once not draft. Written only by fin_issue_invoice / fin_void_invoice.';

CREATE UNIQUE INDEX IF NOT EXISTS invoices_one_live
  ON public."MaintenanceInvoices" (request_id) WHERE status <> 'void';
CREATE INDEX IF NOT EXISTS invoices_landlord_idx ON public."MaintenanceInvoices" (landlord_id);
CREATE INDEX IF NOT EXISTS invoices_request_idx ON public."MaintenanceInvoices" (request_id);
CREATE INDEX IF NOT EXISTS invoices_version_idx ON public."MaintenanceInvoices" (price_version_id, request_id);

DROP TRIGGER IF EXISTS invoices_guard_update ON public."MaintenanceInvoices";
CREATE TRIGGER invoices_guard_update
  BEFORE UPDATE ON public."MaintenanceInvoices"
  FOR EACH ROW EXECUTE FUNCTION private.w1_guard_update(
    '["status", "voided_at", "voided_by", "issued_at"]',
    '{"draft": ["issued", "void"], "issued": ["void"]}',
    'Invoice'
  );

DROP TRIGGER IF EXISTS invoices_no_delete ON public."MaintenanceInvoices";
CREATE TRIGGER invoices_no_delete
  BEFORE DELETE ON public."MaintenanceInvoices"
  FOR EACH ROW EXECUTE FUNCTION private.w1_deny_direct_delete();

-- ── LandlordTransactions ───────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public."LandlordTransactions" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  invoice_id bigint NOT NULL REFERENCES public."MaintenanceInvoices"(id),
  request_id bigint NOT NULL REFERENCES public."MaintenanceRequests"(id),
  type text NOT NULL CHECK (type IN ('payment', 'refund', 'credit', 'chargeback', 'chargeback_reversal', 'write_off')),
  amount_cents bigint NOT NULL CHECK (amount_cents <> 0 AND abs(amount_cents) <= 100000000000),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  method text CHECK (method IN ('cash', 'check', 'ach', 'zelle', 'card', 'other')),
  received_at timestamptz NOT NULL,
  reference text CHECK (reference IS NULL OR length(reference) <= 200),
  processor text NOT NULL DEFAULT 'manual' CHECK (processor IN ('manual', 'stripe', 'stripe_connect')),
  processor_ref text,
  reverses_id bigint REFERENCES public."LandlordTransactions"(id),
  recorded_by uuid,
  idempotency_key uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT landlord_txn_sign CHECK (
    (type IN ('payment', 'chargeback_reversal') AND amount_cents > 0)
    OR (type IN ('refund', 'chargeback') AND amount_cents < 0)
    -- credit / write_off: positive, negative only as the reversal of an original
    OR (type IN ('credit', 'write_off') AND (amount_cents > 0) = (reverses_id IS NULL))
  ),
  CONSTRAINT landlord_txn_cash_method CHECK (type NOT IN ('payment', 'refund') OR method IS NOT NULL),
  CONSTRAINT landlord_txn_reverses_refund CHECK (
    reverses_id IS NULL OR type IN ('refund', 'chargeback_reversal', 'credit', 'write_off')
  ),
  CONSTRAINT landlord_txn_idempotency_key UNIQUE (idempotency_key)
);

COMMENT ON TABLE public."LandlordTransactions" IS
  'Append-only landlord ledger per invoice (plan §8.3): signed amount_cents (payment/credit/write_off/chargeback_reversal positive; refund/chargeback negative; a credit or write-off reversal is negative with reverses_id = the original). Never updated or deleted (fixes the D9 pattern). Readers: admin; the owning landlord through the invoice (business columns only). Written only by fin_record_landlord_txn.';

CREATE UNIQUE INDEX IF NOT EXISTS landlord_txn_processor_ref
  ON public."LandlordTransactions" (processor, processor_ref) WHERE processor_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS landlord_txn_invoice_idx ON public."LandlordTransactions" (invoice_id);
CREATE INDEX IF NOT EXISTS landlord_txn_request_idx ON public."LandlordTransactions" (request_id);
CREATE INDEX IF NOT EXISTS landlord_txn_received_idx ON public."LandlordTransactions" (received_at);
CREATE INDEX IF NOT EXISTS landlord_txn_reverses_idx ON public."LandlordTransactions" (reverses_id) WHERE reverses_id IS NOT NULL;

DROP TRIGGER IF EXISTS landlord_txn_append_only ON public."LandlordTransactions";
CREATE TRIGGER landlord_txn_append_only
  BEFORE UPDATE OR DELETE ON public."LandlordTransactions"
  FOR EACH ROW EXECUTE FUNCTION private.w1_append_only();

-- request_id must be the invoice's request; a reversal must reverse a row of the
-- same invoice (a refund a payment; a credit / write-off its own type) and the
-- reversals of one original never exceed it in total.
CREATE OR REPLACE FUNCTION private.fin_txn_request_matches()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_orig public."LandlordTransactions";
  v_reversed bigint;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."MaintenanceInvoices" AS invoice
    WHERE invoice.id = NEW.invoice_id AND invoice.request_id = NEW.request_id
  ) THEN
    RAISE EXCEPTION 'A landlord transaction must name its invoice''s request' USING ERRCODE = '23514';
  END IF;
  IF NEW.reverses_id IS NOT NULL AND NEW.type IN ('refund', 'credit', 'write_off') THEN
    SELECT * INTO v_orig FROM public."LandlordTransactions" WHERE id = NEW.reverses_id;
    IF v_orig.id IS NULL OR v_orig.invoice_id <> NEW.invoice_id OR v_orig.reverses_id IS NOT NULL
      OR v_orig.type <> (CASE WHEN NEW.type = 'refund' THEN 'payment' ELSE NEW.type END)
    THEN
      RAISE EXCEPTION 'A reversal must reverse an original of the same kind on the same invoice' USING ERRCODE = '23514';
    END IF;
    SELECT COALESCE(sum(-txn.amount_cents), 0) INTO v_reversed
    FROM public."LandlordTransactions" AS txn
    WHERE txn.reverses_id = v_orig.id;
    IF v_reversed - NEW.amount_cents > v_orig.amount_cents THEN
      RAISE EXCEPTION 'The reversals of a transaction cannot exceed it' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.fin_txn_request_matches() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS landlord_txn_request_matches ON public."LandlordTransactions";
CREATE TRIGGER landlord_txn_request_matches
  BEFORE INSERT ON public."LandlordTransactions"
  FOR EACH ROW EXECUTE FUNCTION private.fin_txn_request_matches();

-- ── WorkerPayouts + WorkerPayoutItems ──────────────────────────────

CREATE TABLE IF NOT EXISTS public."WorkerPayouts" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  staff_id bigint NOT NULL REFERENCES public."Staff"(id),
  status text NOT NULL DEFAULT 'paid' CHECK (status IN ('pending', 'scheduled', 'paid', 'failed', 'void')),
  method text NOT NULL CHECK (method IN ('cash', 'check', 'ach', 'zelle', 'card', 'other')),
  reference text CHECK (reference IS NULL OR length(reference) <= 200),
  paid_at timestamptz,
  total_cents bigint NOT NULL CHECK (abs(total_cents) <= 100000000000),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  processor text NOT NULL DEFAULT 'manual' CHECK (processor IN ('manual', 'stripe', 'stripe_connect')),
  processor_ref text,
  idempotency_key uuid,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  voided_at timestamptz,
  CONSTRAINT worker_payouts_paid_at CHECK (status <> 'paid' OR paid_at IS NOT NULL),
  CONSTRAINT worker_payouts_void_fields CHECK ((status = 'void') = (voided_at IS NOT NULL)),
  CONSTRAINT worker_payouts_idempotency_key UNIQUE (idempotency_key)
);

COMMENT ON TABLE public."WorkerPayouts" IS
  'A payment from LG to one worker (plan §8.3, decision #18: due on admin close). total_cents is the signed sum of its items (negative only when it settles a clawback). Readers: admin; the worker (staff_id = current_staff_id(); business columns only). Written only by fin_record_payout / fin_void_payout. Payout data never goes on Staff (D10).';

CREATE UNIQUE INDEX IF NOT EXISTS worker_payouts_processor_ref
  ON public."WorkerPayouts" (processor, processor_ref) WHERE processor_ref IS NOT NULL;
CREATE INDEX IF NOT EXISTS worker_payouts_staff_idx ON public."WorkerPayouts" (staff_id);

DROP TRIGGER IF EXISTS worker_payouts_guard_update ON public."WorkerPayouts";
CREATE TRIGGER worker_payouts_guard_update
  BEFORE UPDATE ON public."WorkerPayouts"
  FOR EACH ROW EXECUTE FUNCTION private.w1_guard_update(
    '["status", "voided_at", "paid_at"]',
    '{"pending": ["scheduled", "paid", "failed", "void"],
      "scheduled": ["paid", "failed", "void"],
      "paid": ["void"],
      "failed": ["void"]}',
    'Payout'
  );

DROP TRIGGER IF EXISTS worker_payouts_no_delete ON public."WorkerPayouts";
CREATE TRIGGER worker_payouts_no_delete
  BEFORE DELETE ON public."WorkerPayouts"
  FOR EACH ROW EXECUTE FUNCTION private.w1_deny_direct_delete();

CREATE TABLE IF NOT EXISTS public."WorkerPayoutItems" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  payout_id bigint NOT NULL REFERENCES public."WorkerPayouts"(id),
  request_id bigint NOT NULL REFERENCES public."MaintenanceRequests"(id),
  staff_id bigint NOT NULL REFERENCES public."Staff"(id),
  price_version_id bigint NOT NULL,
  amount_cents bigint NOT NULL CHECK (abs(amount_cents) <= 100000000000),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  kind text NOT NULL DEFAULT 'payout' CHECK (kind IN ('payout', 'adjustment', 'clawback')),
  voided boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payout_items_version_fk FOREIGN KEY (price_version_id, request_id)
    REFERENCES public."MaintenancePriceVersions"(id, request_id),
  CONSTRAINT payout_items_payout_non_negative CHECK (kind <> 'payout' OR amount_cents >= 0),
  CONSTRAINT payout_items_settlement_sign CHECK (
    (kind <> 'adjustment' OR amount_cents > 0) AND (kind <> 'clawback' OR amount_cents < 0)
  )
);

COMMENT ON TABLE public."WorkerPayoutItems" IS
  'One line of a worker payout per request (plan §8.3). staff_id = the payout''s worker. At most one non-void payout item per (request, worker) (partial unique index); adjustment (> 0) / clawback (< 0) items settle worker-side adjustments recorded after payment. voided mirrors a void payout. Readers: admin; the payout''s worker.';

CREATE UNIQUE INDEX IF NOT EXISTS payout_items_one_live_per_request_staff
  ON public."WorkerPayoutItems" (request_id, staff_id) WHERE kind = 'payout' AND NOT voided;
CREATE INDEX IF NOT EXISTS payout_items_payout_idx ON public."WorkerPayoutItems" (payout_id);
CREATE INDEX IF NOT EXISTS payout_items_request_idx ON public."WorkerPayoutItems" (request_id);
CREATE INDEX IF NOT EXISTS payout_items_version_idx ON public."WorkerPayoutItems" (price_version_id, request_id);

-- staff_id must be the payout's worker.
CREATE OR REPLACE FUNCTION private.fin_payout_item_staff_matches()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public."WorkerPayouts" AS payout
    WHERE payout.id = NEW.payout_id AND payout.staff_id = NEW.staff_id
  ) THEN
    RAISE EXCEPTION 'A payout item must name its payout''s worker' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.fin_payout_item_staff_matches() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS payout_items_staff_matches ON public."WorkerPayoutItems";
CREATE TRIGGER payout_items_staff_matches
  BEFORE INSERT ON public."WorkerPayoutItems"
  FOR EACH ROW EXECUTE FUNCTION private.fin_payout_item_staff_matches();

DROP TRIGGER IF EXISTS payout_items_guard_update ON public."WorkerPayoutItems";
CREATE TRIGGER payout_items_guard_update
  BEFORE UPDATE ON public."WorkerPayoutItems"
  FOR EACH ROW EXECUTE FUNCTION private.w1_guard_update('["voided"]', 'null', 'Payout item');

-- voided only ever moves false → true.
CREATE OR REPLACE FUNCTION private.fin_payout_item_void_once()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF OLD.voided AND NOT NEW.voided THEN
    RAISE EXCEPTION 'A void payout item cannot be restored' USING ERRCODE = '42501', HINT = 'IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.fin_payout_item_void_once() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS payout_items_void_once ON public."WorkerPayoutItems";
CREATE TRIGGER payout_items_void_once
  BEFORE UPDATE OF voided ON public."WorkerPayoutItems"
  FOR EACH ROW EXECUTE FUNCTION private.fin_payout_item_void_once();

DROP TRIGGER IF EXISTS payout_items_no_delete ON public."WorkerPayoutItems";
CREATE TRIGGER payout_items_no_delete
  BEFORE DELETE ON public."WorkerPayoutItems"
  FOR EACH ROW EXECUTE FUNCTION private.w1_deny_direct_delete();

-- ── FinancialAdjustments ───────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public."FinancialAdjustments" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  request_id bigint NOT NULL REFERENCES public."MaintenanceRequests"(id),
  side text NOT NULL CHECK (side IN ('landlord', 'worker')),
  kind text NOT NULL DEFAULT 'adjustment' CHECK (kind IN ('adjustment', 'dispute', 'dispute_resolved')),
  amount_cents bigint NOT NULL CHECK (abs(amount_cents) <= 100000000000),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  reason text NOT NULL CHECK (length(trim(reason)) > 0),
  approved_by uuid,
  idempotency_key uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT adjustments_nonzero CHECK (kind <> 'adjustment' OR amount_cents <> 0),
  CONSTRAINT adjustments_dispute_landlord CHECK (kind = 'adjustment' OR side = 'landlord')
);

COMMENT ON TABLE public."FinancialAdjustments" IS
  'ADMIN ONLY, append-only signed adjustments per request and side (plan §8.3). kind dispute / dispute_resolved open and close a landlord dispute (contract §1.2 disputed). Written only by fin_record_adjustment.';

CREATE INDEX IF NOT EXISTS adjustments_request_idx ON public."FinancialAdjustments" (request_id, created_at);

DROP TRIGGER IF EXISTS adjustments_append_only ON public."FinancialAdjustments";
CREATE TRIGGER adjustments_append_only
  BEFORE UPDATE OR DELETE ON public."FinancialAdjustments"
  FOR EACH ROW EXECUTE FUNCTION private.w1_append_only();

-- ── MaintenanceRequestFinancials (derived cache) ───────────────────

CREATE TABLE IF NOT EXISTS public."MaintenanceRequestFinancials" (
  request_id bigint PRIMARY KEY REFERENCES public."MaintenanceRequests"(id) ON DELETE CASCADE,
  landlord_billing_status text NOT NULL CHECK (landlord_billing_status IN (
    'not_billable', 'unbilled', 'invoiced', 'partially_paid', 'paid', 'credit_balance',
    'disputed', 'written_off', 'legacy_unknown'
  )),
  worker_payout_status text NOT NULL CHECK (worker_payout_status IN (
    'not_due', 'due', 'scheduled', 'paid', 'adjusted', 'clawback_pending'
  )),
  settlement_status text NOT NULL CHECK (settlement_status IN ('open', 'settled')),
  original_version_id bigint,
  final_version_id bigint,
  original_landlord_price_cents bigint,
  final_landlord_price_cents bigint,
  original_worker_comp_cents bigint,
  final_worker_comp_cents bigint,
  cost_known boolean,
  invoice_id bigint,
  invoiced_cents bigint,
  landlord_paid_cents bigint NOT NULL DEFAULT 0,
  landlord_credited_cents bigint NOT NULL DEFAULT 0,
  landlord_written_off_cents bigint NOT NULL DEFAULT 0,
  landlord_balance_cents bigint,
  worker_paid_cents bigint NOT NULL DEFAULT 0,
  landlord_adjustments_cents bigint NOT NULL DEFAULT 0,
  worker_adjustments_cents bigint NOT NULL DEFAULT 0,
  dispute_open boolean NOT NULL DEFAULT false,
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  settled_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT financials_settled_at CHECK ((settlement_status = 'settled') = (settled_at IS NOT NULL))
);

COMMENT ON TABLE public."MaintenanceRequestFinancials" IS
  'ADMIN ONLY derived cache of plan §5.3: landlord_billing_status, worker_payout_status, settlement_status and the ledger sums behind them. Written only by private.fin_recompute (finance RPCs, mr_verify_and_close and stage changes into/out of closed/cancelled) under the private.fin_cache_ok session flag. Closing a request never implies payment.';

CREATE INDEX IF NOT EXISTS financials_landlord_status_idx ON public."MaintenanceRequestFinancials" (landlord_billing_status);
CREATE INDEX IF NOT EXISTS financials_worker_status_idx ON public."MaintenanceRequestFinancials" (worker_payout_status);

CREATE OR REPLACE FUNCTION private.fin_cache_guard()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  -- The request's ON DELETE CASCADE (only a v1 request can be deleted).
  IF TG_OP = 'DELETE' AND pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  IF current_setting('private.fin_cache_ok', true) IS DISTINCT FROM '1' THEN
    RAISE EXCEPTION 'MaintenanceRequestFinancials is written only by the finance RPCs'
      USING ERRCODE = '42501', HINT = 'IMMUTABLE';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END;
$function$;

COMMENT ON FUNCTION private.fin_cache_guard() IS
  'Blocks every INSERT / UPDATE / DELETE of MaintenanceRequestFinancials unless private.fin_cache_ok = 1 (set only inside private.fin_recompute), whatever the role. Cascade deletes from a v1 request pass.';

REVOKE ALL ON FUNCTION private.fin_cache_guard() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS financials_cache_guard ON public."MaintenanceRequestFinancials";
CREATE TRIGGER financials_cache_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public."MaintenanceRequestFinancials"
  FOR EACH ROW EXECUTE FUNCTION private.fin_cache_guard();

-- ── Stripe Connect placeholders (phase 3; nothing writes them yet) ──

CREATE TABLE IF NOT EXISTS public."StaffPayoutAccounts" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  staff_id bigint NOT NULL REFERENCES public."Staff"(id),
  processor text NOT NULL DEFAULT 'stripe_connect' CHECK (processor IN ('stripe_connect')),
  processor_account_id text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'restricted', 'disabled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT staff_payout_accounts_one_per_processor UNIQUE (staff_id, processor),
  CONSTRAINT staff_payout_accounts_account_unique UNIQUE (processor, processor_account_id)
);

COMMENT ON TABLE public."StaffPayoutAccounts" IS
  'ADMIN ONLY. A worker''s payout account at a processor (Stripe Connect, phase 3). Empty in the MVP; no code writes it.';

CREATE TABLE IF NOT EXISTS public."ProcessorFees" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  transaction_id bigint NOT NULL REFERENCES public."LandlordTransactions"(id),
  fee_cents bigint NOT NULL CHECK (fee_cents >= 0),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  borne_by text NOT NULL DEFAULT 'lg' CHECK (borne_by IN ('lg', 'landlord')),
  created_at timestamptz NOT NULL DEFAULT now()
);

COMMENT ON TABLE public."ProcessorFees" IS
  'ADMIN ONLY. Processor fees per landlord transaction (phase 3; plan §11: never netted into payments). Empty in the MVP; no code writes it.';

CREATE INDEX IF NOT EXISTS processor_fees_txn_idx ON public."ProcessorFees" (transaction_id);

-- ── RLS, grants, TRUNCATE ──────────────────────────────────────────

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'MaintenanceInvoices', 'LandlordTransactions', 'WorkerPayouts', 'WorkerPayoutItems',
    'FinancialAdjustments', 'MaintenanceRequestFinancials', 'StaffPayoutAccounts', 'ProcessorFees'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM public, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
    EXECUTE format('REVOKE TRUNCATE ON TABLE public.%I FROM anon, authenticated, service_role', t);
    EXECUTE format('DROP TRIGGER IF EXISTS w1_deny_truncate ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER w1_deny_truncate BEFORE TRUNCATE ON public.%I '
      'FOR EACH STATEMENT EXECUTE FUNCTION private.w1_deny_truncate()',
      t
    );
  END LOOP;
END;
$$;

-- Counterparty-readable tables: SELECT on the business columns only (no audit
-- uuids, no idempotency key). Admin reads whole rows through the definer reads.
REVOKE SELECT ON TABLE public."MaintenanceInvoices" FROM authenticated;
GRANT SELECT (
  id, request_id, price_version_id, landlord_id, invoice_number, total_cents, currency,
  status, issued_at, due_date, voided_at, created_at
) ON TABLE public."MaintenanceInvoices" TO authenticated;

REVOKE SELECT ON TABLE public."LandlordTransactions" FROM authenticated;
GRANT SELECT (
  id, invoice_id, request_id, type, amount_cents, currency, method, received_at, reference,
  processor, processor_ref, reverses_id, created_at
) ON TABLE public."LandlordTransactions" TO authenticated;

REVOKE SELECT ON TABLE public."WorkerPayouts" FROM authenticated;
GRANT SELECT (
  id, staff_id, status, method, reference, paid_at, total_cents, currency, processor,
  processor_ref, created_at, voided_at
) ON TABLE public."WorkerPayouts" TO authenticated;

-- Admin; the owning landlord once the invoice is not a draft.
DROP POLICY IF EXISTS invoices_select ON public."MaintenanceInvoices";
CREATE POLICY invoices_select ON public."MaintenanceInvoices"
  FOR SELECT TO authenticated
  USING (
    (SELECT private.is_admin())
    OR (status <> 'draft' AND landlord_id = (SELECT private.current_landlord_id()))
  );

-- Admin; the owning landlord through the invoice.
DROP POLICY IF EXISTS landlord_txn_select ON public."LandlordTransactions";
CREATE POLICY landlord_txn_select ON public."LandlordTransactions"
  FOR SELECT TO authenticated
  USING (
    (SELECT private.is_admin())
    OR EXISTS (
      SELECT 1 FROM public."MaintenanceInvoices" AS invoice
      WHERE invoice.id = "LandlordTransactions".invoice_id
        AND invoice.status <> 'draft'
        AND invoice.landlord_id = (SELECT private.current_landlord_id())
    )
  );

-- Admin; the payout's worker.
DROP POLICY IF EXISTS worker_payouts_select ON public."WorkerPayouts";
CREATE POLICY worker_payouts_select ON public."WorkerPayouts"
  FOR SELECT TO authenticated
  USING (
    (SELECT private.is_admin())
    OR staff_id = (SELECT private.current_staff_id())
  );

DROP POLICY IF EXISTS payout_items_select ON public."WorkerPayoutItems";
CREATE POLICY payout_items_select ON public."WorkerPayoutItems"
  FOR SELECT TO authenticated
  USING (
    (SELECT private.is_admin())
    OR EXISTS (
      SELECT 1 FROM public."WorkerPayouts" AS payout
      WHERE payout.id = "WorkerPayoutItems".payout_id
        AND payout.staff_id = (SELECT private.current_staff_id())
    )
  );

-- Admin only.
DROP POLICY IF EXISTS adjustments_admin_select ON public."FinancialAdjustments";
CREATE POLICY adjustments_admin_select ON public."FinancialAdjustments"
  FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()));

DROP POLICY IF EXISTS financials_admin_select ON public."MaintenanceRequestFinancials";
CREATE POLICY financials_admin_select ON public."MaintenanceRequestFinancials"
  FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()));

DROP POLICY IF EXISTS staff_payout_accounts_admin_select ON public."StaffPayoutAccounts";
CREATE POLICY staff_payout_accounts_admin_select ON public."StaffPayoutAccounts"
  FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()));

DROP POLICY IF EXISTS processor_fees_admin_select ON public."ProcessorFees";
CREATE POLICY processor_fees_admin_select ON public."ProcessorFees"
  FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()));
