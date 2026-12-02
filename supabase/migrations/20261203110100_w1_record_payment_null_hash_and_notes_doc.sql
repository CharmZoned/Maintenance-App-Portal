-- Wave 1 review fixes (Comments #2 and #13):
--
-- 1. Backfill `Payments.idempotency_hash` on any pre-existing keyed rows where
--    the hash is NULL, and in `public.record_payment` fall back to computing
--    the stored row's hash when `existing.idempotency_hash IS NULL` so a replay
--    with a different amount, method, date or reference always raises 22023.
-- 2. Explicitly document that `notes` is intentionally excluded from payment
--    identity (charge, amount to the cent, normalized method, UTC paid-on date,
--    and reference define a payment).

UPDATE public."Payments"
SET idempotency_hash = md5(concat_ws(
  '|',
  charge_id::text,
  round(amount::numeric, 2)::text,
  COALESCE(NULLIF(trim(method), ''), 'cash'),
  (paid_at AT TIME ZONE 'UTC')::date::text,
  COALESCE(reference, '')
))
WHERE idempotency_key IS NOT NULL
  AND idempotency_hash IS NULL;

COMMENT ON COLUMN public."Payments".idempotency_hash IS
  'md5 of the payment an idempotency_key recorded (charge, amount to the cent, normalized method, UTC paid-on date, reference). Free-text notes are intentionally excluded from payment identity. A replay with a different payment is refused with 22023.';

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
  v_method text;
  v_paid_at timestamptz;
  v_hash text;
  v_existing_hash text;
  new_paid numeric;
  new_status text;
BEGIN
  IF NOT private.is_admin() THEN
    RAISE EXCEPTION 'Only admins can record payments';
  END IF;

  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be positive';
  END IF;

  IF scale(p_amount) > 2 THEN
    RAISE EXCEPTION 'Payment amount must be in whole cents (at most two decimal places)'
      USING ERRCODE = '22023';
  END IF;

  v_method := COALESCE(NULLIF(trim(p_method), ''), 'cash');
  v_paid_at := COALESCE(p_paid_at, now());
  -- Payment identity: (charge, amount to the cent, normalized method, UTC
  -- paid-on date, reference). Free-text p_notes is intentionally omitted so
  -- non-financial note edits do not count as a distinct payment.
  v_hash := md5(concat_ws(
    '|',
    p_charge_id::text,
    round(p_amount, 2)::text,
    v_method,
    (v_paid_at AT TIME ZONE 'UTC')::date::text,
    COALESCE(p_reference, '')
  ));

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
      v_existing_hash := COALESCE(
        existing.idempotency_hash,
        md5(concat_ws(
          '|',
          existing.charge_id::text,
          round(existing.amount::numeric, 2)::text,
          COALESCE(NULLIF(trim(existing.method), ''), 'cash'),
          (existing.paid_at AT TIME ZONE 'UTC')::date::text,
          COALESCE(existing.reference, '')
        ))
      );

      IF existing.charge_id IS DISTINCT FROM p_charge_id
        OR v_existing_hash IS DISTINCT FROM v_hash
      THEN
        RAISE EXCEPTION 'This payment key was already used for a different payment'
          USING ERRCODE = '22023';
      END IF;
      -- Replay: the payment is already recorded. Return the charge as it is.
      RETURN charge;
    END IF;
  END IF;

  BEGIN
    INSERT INTO public."Payments" (
      charge_id, amount, method, reference, notes, paid_at, idempotency_key, idempotency_hash
    )
    VALUES (
      p_charge_id,
      p_amount,
      v_method,
      p_reference,
      p_notes,
      v_paid_at,
      p_idempotency_key,
      CASE WHEN p_idempotency_key IS NULL THEN NULL ELSE v_hash END
    );
  EXCEPTION WHEN unique_violation THEN
    -- Only the idempotency key is unique on Payments: the same key was just
    -- used by a concurrent call for another charge.
    RAISE EXCEPTION 'This payment key was already used for a different payment'
      USING ERRCODE = '22023';
  END;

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
  'Admin-only atomic payment insert + RentCharges.amount_paid/status from SUM(Payments). Whole cents only (22023). Optional p_idempotency_key: a replay of the same payment (charge, amount, method, UTC paid-on date, reference; notes excluded) records nothing and returns the charge; a different payment under the same key (including legacy NULL-hash rows) is 22023.';
