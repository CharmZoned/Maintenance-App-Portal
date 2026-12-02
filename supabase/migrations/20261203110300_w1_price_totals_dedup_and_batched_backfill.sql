-- Wave 1 review fix (Comment #7):
--
-- 1. Deduplicate deferred `price_totals_trigger()` checks per price version per
--    transaction/check-cycle using a private dirty-version set
--    (`private.w1_dirty_price_versions`). Inserting a version plus N lines now
--    runs `private.check_price_version_totals()` once instead of N+1 times,
--    while remaining safe if a transaction calls `SET CONSTRAINTS ALL IMMEDIATE`
--    and later adds more lines (the immediate AFTER trigger re-marks the version).
-- 2. Update `private.w1_backfill_legacy_prices(p_batch_size integer DEFAULT NULL)`
--    so it does not acquire `FOR UPDATE` across every legacy request upfront:
--    it selects candidate IDs (with optional batch limit) and locks one request
--    at a time via `FOR UPDATE SKIP LOCKED`.

-- ── 1. Per-version deduplication for deferred totals checks ────────

CREATE TABLE IF NOT EXISTS private.w1_dirty_price_versions (
  txid xid8 NOT NULL DEFAULT pg_current_xact_id(),
  version_id bigint NOT NULL,
  PRIMARY KEY (txid, version_id)
);

REVOKE ALL ON TABLE private.w1_dirty_price_versions FROM public, anon, authenticated;

COMMENT ON TABLE private.w1_dirty_price_versions IS
  'Transaction-local scratch set used to deduplicate deferred private.check_price_version_totals() checks per price version. Rows are inserted by immediate AFTER triggers and deleted when the deferred constraint trigger runs.';

CREATE OR REPLACE FUNCTION private.mark_price_version_dirty()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_version_id bigint;
BEGIN
  IF TG_TABLE_NAME = 'MaintenancePriceVersions' THEN
    v_version_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    v_version_id := OLD.version_id;
  ELSE
    v_version_id := NEW.version_id;
  END IF;

  INSERT INTO private.w1_dirty_price_versions (txid, version_id)
  VALUES (pg_current_xact_id(), v_version_id)
  ON CONFLICT DO NOTHING;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.mark_price_version_dirty() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS price_versions_mark_dirty ON public."MaintenancePriceVersions";
CREATE TRIGGER price_versions_mark_dirty
  AFTER INSERT ON public."MaintenancePriceVersions"
  FOR EACH ROW EXECUTE FUNCTION private.mark_price_version_dirty();

DROP TRIGGER IF EXISTS price_lines_mark_dirty ON public."MaintenancePriceLines";
CREATE TRIGGER price_lines_mark_dirty
  AFTER INSERT OR DELETE ON public."MaintenancePriceLines"
  FOR EACH ROW EXECUTE FUNCTION private.mark_price_version_dirty();

CREATE OR REPLACE FUNCTION private.price_totals_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_version_id bigint;
  v_claimed bigint;
BEGIN
  IF TG_TABLE_NAME = 'MaintenancePriceVersions' THEN
    v_version_id := NEW.id;
  ELSIF TG_OP = 'DELETE' THEN
    v_version_id := OLD.version_id;
  ELSE
    v_version_id := NEW.version_id;
  END IF;

  DELETE FROM private.w1_dirty_price_versions
  WHERE txid = pg_current_xact_id()
    AND version_id = v_version_id
  RETURNING version_id INTO v_claimed;

  IF v_claimed IS NOT NULL THEN
    PERFORM private.check_price_version_totals(v_version_id);
  END IF;

  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.price_totals_trigger() FROM public, anon, authenticated;

-- ── 2. Per-row locked, optionally batched legacy price backfill ────

DROP FUNCTION IF EXISTS private.w1_backfill_legacy_prices();

CREATE OR REPLACE FUNCTION private.w1_backfill_legacy_prices(
  p_batch_size integer DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_req_id bigint;
  v_worker_cents bigint;
  v_landlord_cents bigint;
  v_created integer := 0;
BEGIN
  IF p_batch_size IS NOT NULL AND p_batch_size <= 0 THEN
    RAISE EXCEPTION 'p_batch_size must be positive when provided'
      USING ERRCODE = '22023';
  END IF;

  FOR v_req_id IN
    SELECT request.id
    FROM public."MaintenanceRequests" AS request
    WHERE request.workflow_version = 1
      AND (
        EXISTS (
          SELECT 1
          FROM public."MaintenanceRequestWorkerPrices" AS worker
          WHERE worker.maintenance_request_id = request.id
        )
        OR EXISTS (
          SELECT 1
          FROM public."MaintenanceRequestLandlordPrices" AS landlord
          WHERE landlord.maintenance_request_id = request.id
        )
      )
      AND NOT EXISTS (
        SELECT 1
        FROM public."MaintenancePriceVersions" AS version
        WHERE version.request_id = request.id
          AND version.kind = 'legacy'
      )
    ORDER BY request.id
    LIMIT p_batch_size
  LOOP
    -- Lock one request at a time and re-check under lock so concurrent callers
    -- skip rows in progress rather than blocking across the whole table.
    PERFORM 1
    FROM public."MaintenanceRequests" AS request
    WHERE request.id = v_req_id
      AND request.workflow_version = 1
      AND NOT EXISTS (
        SELECT 1
        FROM public."MaintenancePriceVersions" AS version
        WHERE version.request_id = request.id
          AND version.kind = 'legacy'
      )
    FOR UPDATE SKIP LOCKED;

    IF NOT FOUND THEN
      CONTINUE;
    END IF;

    SELECT round(worker.amount * 100)::bigint
    INTO v_worker_cents
    FROM public."MaintenanceRequestWorkerPrices" AS worker
    WHERE worker.maintenance_request_id = v_req_id;

    SELECT round(landlord.amount * 100)::bigint
    INTO v_landlord_cents
    FROM public."MaintenanceRequestLandlordPrices" AS landlord
    WHERE landlord.maintenance_request_id = v_req_id;

    IF v_worker_cents IS NULL AND v_landlord_cents IS NULL THEN
      CONTINUE;
    END IF;

    PERFORM private.create_price_version(
      p_request_id => v_req_id,
      p_kind => 'legacy',
      p_status => 'legacy',
      p_lines => CASE
        WHEN v_worker_cents IS NULL THEN '[]'::jsonb
        ELSE jsonb_build_array(jsonb_build_object(
          'kind', 'labor',
          'amount_cents', v_worker_cents,
          'description', 'Legacy worker price'
        ))
      END,
      p_markup_bps => NULL,
      p_markup_flat_cents => NULL,
      p_override_cents => v_landlord_cents,
      p_markup_source => 'legacy',
      p_override_reason => CASE WHEN v_landlord_cents IS NOT NULL THEN 'Legacy landlord price' END,
      -- No worker price row: the job's cost was never recorded (an explicit $0 is known).
      p_cost_known => v_worker_cents IS NOT NULL
    );
    v_created := v_created + 1;
  END LOOP;

  RETURN v_created;
END;
$function$;

COMMENT ON FUNCTION private.w1_backfill_legacy_prices(integer) IS
  'Idempotent: one legacy MaintenancePriceVersions row (+ labor line) per v1 request with a legacy worker and/or landlord price, cents = round(amount*100). Landlord amount kept exactly as an override. No worker price row: cost_known = false, markup_flag NULL. Locks one request at a time (FOR UPDATE SKIP LOCKED) and accepts an optional p_batch_size for committing in batches. Returns the number of versions created.';

REVOKE ALL ON FUNCTION private.w1_backfill_legacy_prices(integer) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.w1_backfill_legacy_prices(integer) TO service_role;
