-- Wave 3 / WS-6: the dark email dispatcher's database side (contract §2.4).
--
-- supabase/functions/notification-dispatch (NOT deployed; not in config.toml) calls these two
-- RPCs with the service-role key. Nothing else may: EXECUTE is granted to service_role only.
--
-- public.notification_claim_deliveries(p_limit, p_lease_seconds)
--   Claims up to p_limit due 'pending' rows with FOR UPDATE SKIP LOCKED (two dispatchers never
--   claim the same row), counts the attempt and leases the row by moving next_attempt_at
--   p_lease_seconds ahead, so a crashed dispatcher's claim comes back on its own. Returns what
--   the email needs: the address (auth.users.email), the recipient row's title / body / href,
--   the idempotency key (sent to the provider) and the attempt number.
-- public.notification_finish_delivery(p_id, p_outcome, p_provider_message_id, p_error)
--   p_outcome: 'sent' | 'skipped' | 'failed' (final) | 'retry' (back to pending with
--   exponential backoff, 2^attempts minutes capped at 6 hours; 'failed' once attempts >= 8).
--   Only a 'pending' row changes, so a late or duplicate finish is a no-op. Returns the status.

CREATE OR REPLACE FUNCTION public.notification_claim_deliveries(
  p_limit integer DEFAULT 25,
  p_lease_seconds integer DEFAULT 300
)
RETURNS TABLE (
  delivery_id bigint,
  recipient_id bigint,
  to_email text,
  title text,
  body text,
  href text,
  idempotency_key text,
  attempts integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF p_limit IS NULL OR p_limit < 1 OR p_limit > 100 THEN
    RAISE EXCEPTION 'p_limit must be between 1 and 100' USING ERRCODE = '22023', HINT = 'p_limit';
  END IF;
  IF p_lease_seconds IS NULL OR p_lease_seconds < 30 OR p_lease_seconds > 3600 THEN
    RAISE EXCEPTION 'p_lease_seconds must be between 30 and 3600' USING ERRCODE = '22023', HINT = 'p_lease_seconds';
  END IF;

  RETURN QUERY
  WITH due AS (
    SELECT delivery.id
    FROM public."NotificationDeliveries" AS delivery
    WHERE delivery.status = 'pending'
      AND delivery.next_attempt_at <= now()
    ORDER BY delivery.next_attempt_at, delivery.id
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  ),
  claimed AS (
    UPDATE public."NotificationDeliveries" AS delivery
    SET attempts = LEAST(delivery.attempts + 1, 20),
        next_attempt_at = now() + make_interval(secs => p_lease_seconds)
    FROM due
    WHERE delivery.id = due.id
    RETURNING delivery.id, delivery.recipient_id, delivery.idempotency_key, delivery.attempts
  )
  SELECT claimed.id, claimed.recipient_id, u.email::text, recipient.title, recipient.body, recipient.href,
         claimed.idempotency_key, claimed.attempts
  FROM claimed
  JOIN public."NotificationRecipients" AS recipient ON recipient.id = claimed.recipient_id
  LEFT JOIN auth.users AS u ON u.id = recipient.user_id
  ORDER BY claimed.id;
END;
$function$;

COMMENT ON FUNCTION public.notification_claim_deliveries(integer, integer) IS
  'Dispatcher only (service_role): claims due pending email deliveries with FOR UPDATE SKIP LOCKED, counts the attempt and leases them for p_lease_seconds. Returns address, text and idempotency key.';

CREATE OR REPLACE FUNCTION public.notification_finish_delivery(
  p_id bigint,
  p_outcome text,
  p_provider_message_id text DEFAULT NULL,
  p_error text DEFAULT NULL
)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_row public."NotificationDeliveries";
BEGIN
  IF p_outcome IS NULL OR p_outcome NOT IN ('sent', 'skipped', 'failed', 'retry') THEN
    RAISE EXCEPTION 'p_outcome must be sent, skipped, failed or retry' USING ERRCODE = '22023', HINT = 'p_outcome';
  END IF;

  SELECT * INTO v_row FROM public."NotificationDeliveries" WHERE id = p_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Delivery not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status <> 'pending' THEN
    RETURN v_row.status;
  END IF;

  IF p_outcome = 'retry' AND v_row.attempts < 8 THEN
    UPDATE public."NotificationDeliveries"
    SET next_attempt_at = now() + LEAST(interval '6 hours', make_interval(mins => power(2, v_row.attempts)::integer)),
        last_error = left(p_error, 200)
    WHERE id = p_id
    RETURNING * INTO v_row;
  ELSE
    UPDATE public."NotificationDeliveries"
    SET status = CASE WHEN p_outcome = 'retry' THEN 'failed' ELSE p_outcome END,
        provider_message_id = left(p_provider_message_id, 200),
        last_error = left(p_error, 200)
    WHERE id = p_id
    RETURNING * INTO v_row;
  END IF;
  RETURN v_row.status;
END;
$function$;

COMMENT ON FUNCTION public.notification_finish_delivery(bigint, text, text, text) IS
  'Dispatcher only (service_role): records the outcome of one claimed delivery (sent / skipped / failed, or retry with backoff). A row that is no longer pending is left alone.';

REVOKE ALL ON FUNCTION public.notification_claim_deliveries(integer, integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_claim_deliveries(integer, integer) TO service_role;
REVOKE ALL ON FUNCTION public.notification_finish_delivery(bigint, text, text, text) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_finish_delivery(bigint, text, text, text) TO service_role;

NOTIFY pgrst, 'reload schema';
