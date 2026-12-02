-- Send fence for the notification dispatcher (PR 144 review 4770493290 / 4770516586).
--
-- ack/retry already ignore a stale worker (claimed_by + attempts must match),
-- but that only stops a stale *write*. Push has no provider idempotency, so if
-- a slow worker's lease expires mid-batch, the next run can reclaim the row
-- and both workers send the alert.
--
-- The worker calls this immediately before each provider call. It succeeds
-- only while this worker still holds the claim (same claimed_by and attempts,
-- status 'claimed', lease not yet expired), and in the same statement pushes
-- lease_expires_at out to at least now() + p_hold_seconds. p_hold_seconds is
-- the provider fetch timeout plus a margin, so the row cannot be recovered or
-- reclaimed while the send can still be in flight. The UPDATE takes the row
-- lock, so it serialises with notification_recover_expired_leases() and the
-- claim's FOR UPDATE SKIP LOCKED: whichever runs first wins, never both.

CREATE OR REPLACE FUNCTION public.notification_fence_delivery(
  p_delivery_id uuid,
  p_target_id uuid,
  p_worker_id text,
  p_attempts integer,
  p_hold_seconds integer DEFAULT 30
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_worker text;
  v_hold interval;
  v_rows integer := 0;
BEGIN
  PERFORM private.notification_require_service_role();
  v_worker := NULLIF(left(btrim(COALESCE(p_worker_id, '')), 80), '');
  IF v_worker IS NULL OR p_attempts IS NULL OR p_delivery_id IS NULL THEN
    RETURN false;
  END IF;
  v_hold := make_interval(secs => GREATEST(1, LEAST(COALESCE(p_hold_seconds, 30), 300)));

  IF p_target_id IS NOT NULL THEN
    UPDATE private.notification_push_targets
    SET lease_expires_at = GREATEST(lease_expires_at, now() + v_hold)
    WHERE id = p_target_id
      AND delivery_id = p_delivery_id
      AND status = 'claimed'
      AND claimed_by = v_worker
      AND attempts = p_attempts
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at > now();
  ELSE
    UPDATE private.notification_deliveries
    SET lease_expires_at = GREATEST(lease_expires_at, now() + v_hold)
    WHERE id = p_delivery_id
      AND status = 'claimed'
      AND claimed_by = v_worker
      AND attempts = p_attempts
      AND lease_expires_at IS NOT NULL
      AND lease_expires_at > now();
  END IF;
  GET DIAGNOSTICS v_rows = ROW_COUNT;
  RETURN v_rows = 1;
END;
$function$;

COMMENT ON FUNCTION public.notification_fence_delivery(uuid, uuid, text, integer, integer) IS
  'Call right before a provider send: true only while this worker still holds the claim; extends the lease to cover the send. service_role only.';

REVOKE ALL ON FUNCTION public.notification_fence_delivery(uuid, uuid, text, integer, integer)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_fence_delivery(uuid, uuid, text, integer, integer)
  TO service_role;
