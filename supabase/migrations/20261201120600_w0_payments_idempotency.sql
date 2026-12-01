-- Wave 0 / D9: a manual payment is recorded once, and a removed payment leaves a record.
--
-- 1. Payments had no idempotency key, so a double-click (or a retry after a
--    lost response) on "Record payment" called record_payment twice and
--    recorded the payment twice. Payments gains idempotency_key uuid (unique
--    when set). record_payment takes an optional p_idempotency_key: a call
--    with a key that is already on a payment for the same charge records
--    nothing and returns the charge as it stands; the same key on a different
--    charge is refused (22023).
--
--    Adding a parameter makes a second overload, which PostgREST cannot choose
--    between for a 6-argument call. So the old 6-argument signature is dropped
--    and the 7-argument one created in this same migration; the new parameter
--    has a default, so every existing caller (named arguments, 2 to 6 of them)
--    keeps working unchanged. Grants match the old function: EXECUTE for
--    authenticated, nothing for anon or PUBLIC.
--
-- 2. delete_payment is a hard delete. A BEFORE DELETE trigger on Payments now
--    copies the row into private.payment_deletions first (who, when, the row).
--    delete_payment itself is unchanged. The private schema is not exposed and
--    nothing is granted to anon or authenticated.

-- ── 1. Idempotency key ─────────────────────────────────────────────

ALTER TABLE public."Payments"
  ADD COLUMN IF NOT EXISTS idempotency_key uuid;

COMMENT ON COLUMN public."Payments".idempotency_key IS
  'Client-generated key for one "Record payment" action (one per dialog open). A replay with the same key records nothing.';

CREATE UNIQUE INDEX IF NOT EXISTS payments_idempotency_key_unique
  ON public."Payments" (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

DROP FUNCTION IF EXISTS public.record_payment(bigint, numeric, text, text, text, timestamptz);

CREATE OR REPLACE FUNCTION public.record_payment(
  p_charge_id bigint,
  p_amount numeric,
  p_method text DEFAULT 'cash',
  p_reference text DEFAULT NULL,
  p_notes text DEFAULT NULL,
  p_paid_at timestamptz DEFAULT now(),
  p_idempotency_key uuid DEFAULT NULL
)
RETURNS public."RentCharges"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  charge public."RentCharges";
  existing public."Payments";
  new_paid numeric;
  new_status text;
BEGIN
  IF NOT private.is_admin() THEN
    RAISE EXCEPTION 'Only admins can record payments';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be positive';
  END IF;

  PERFORM set_config('private.rent_charge_ledger_ok', '1', true);

  -- Lock the charge first: two calls with the same key for the same charge run
  -- one after the other, and the second sees the first one's payment.
  SELECT * INTO charge
  FROM public."RentCharges"
  WHERE id = p_charge_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rent charge % not found', p_charge_id;
  END IF;

  IF p_idempotency_key IS NOT NULL THEN
    SELECT * INTO existing
    FROM public."Payments"
    WHERE idempotency_key = p_idempotency_key;

    IF FOUND THEN
      IF existing.charge_id IS DISTINCT FROM p_charge_id THEN
        RAISE EXCEPTION 'This payment key was already used for another charge'
          USING ERRCODE = '22023';
      END IF;
      -- Replay: the payment is already recorded. Return the charge as it is.
      RETURN charge;
    END IF;
  END IF;

  INSERT INTO public."Payments" (charge_id, amount, method, reference, notes, paid_at, idempotency_key)
  VALUES (
    p_charge_id,
    p_amount,
    COALESCE(NULLIF(trim(p_method), ''), 'cash'),
    p_reference,
    p_notes,
    COALESCE(p_paid_at, now()),
    p_idempotency_key
  );

  SELECT COALESCE(sum(amount), 0) INTO new_paid
  FROM public."Payments"
  WHERE charge_id = p_charge_id;

  new_status := private.rent_charge_status_for_paid(
    COALESCE(charge.amount, 0)::numeric,
    new_paid,
    charge.due_date::date
  );

  IF charge.status = 'waived' AND new_paid <= 0 THEN
    new_status := 'waived';
  END IF;

  UPDATE public."RentCharges"
  SET amount_paid = new_paid,
      status = new_status
  WHERE id = p_charge_id
  RETURNING * INTO charge;

  RETURN charge;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_payment(bigint, numeric, text, text, text, timestamptz, uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.record_payment(bigint, numeric, text, text, text, timestamptz, uuid) FROM anon;
GRANT EXECUTE ON FUNCTION public.record_payment(bigint, numeric, text, text, text, timestamptz, uuid) TO authenticated;

COMMENT ON FUNCTION public.record_payment(bigint, numeric, text, text, text, timestamptz, uuid) IS
  'Admin-only atomic payment insert + RentCharges.amount_paid/status from SUM(Payments). Optional p_idempotency_key: a replay records nothing and returns the charge. Sets private.rent_charge_ledger_ok for the ledger-column guard.';

-- ── 2. Deleted payments leave a record ─────────────────────────────

CREATE TABLE IF NOT EXISTS private.payment_deletions (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  payment_id bigint NOT NULL,
  charge_id bigint,
  deleted_at timestamptz NOT NULL DEFAULT now(),
  deleted_by uuid,
  payment jsonb NOT NULL
);

COMMENT ON TABLE private.payment_deletions IS
  'Snapshot of every deleted Payments row (delete_payment, or a cascade from its charge), written by a BEFORE DELETE trigger. No API access.';

CREATE INDEX IF NOT EXISTS payment_deletions_payment_idx ON private.payment_deletions (payment_id);
CREATE INDEX IF NOT EXISTS payment_deletions_charge_idx ON private.payment_deletions (charge_id);

REVOKE ALL ON private.payment_deletions FROM public, anon, authenticated;
GRANT ALL ON private.payment_deletions TO service_role;

CREATE OR REPLACE FUNCTION private.record_payment_deletion()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  INSERT INTO private.payment_deletions (payment_id, charge_id, deleted_at, deleted_by, payment)
  VALUES (OLD.id, OLD.charge_id, now(), auth.uid(), to_jsonb(OLD));
  RETURN OLD;
END;
$function$;

COMMENT ON FUNCTION private.record_payment_deletion() IS
  'BEFORE DELETE on Payments: copies the row into private.payment_deletions.';

REVOKE ALL ON FUNCTION private.record_payment_deletion() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS payments_record_deletion ON public."Payments";
CREATE TRIGGER payments_record_deletion
  BEFORE DELETE ON public."Payments"
  FOR EACH ROW
  EXECUTE FUNCTION private.record_payment_deletion();
