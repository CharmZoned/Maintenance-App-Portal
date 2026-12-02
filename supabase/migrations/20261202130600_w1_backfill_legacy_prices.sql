-- Wave 1 / WS-1 (docs/plans/maintenance-workflow-v2.md §9 R1 "backfill legacy
-- prices", Appendix A M7): snapshot every legacy price as a 'legacy' price version.
--
-- private.w1_backfill_legacy_prices() → integer (versions created). Idempotent:
-- a request that already has its legacy version is skipped (one legacy version
-- per request, partial unique index), so running it twice creates nothing new.
--
-- For each v1 request with a row in MaintenanceRequestWorkerPrices and/or
-- MaintenanceRequestLandlordPrices:
--   * kind 'legacy', status 'legacy', markup_source 'legacy', markup_bps NULL
--     (a derived ratio could exceed 10000 or divide by zero, M7);
--   * amounts in cents as round(amount * 100)::bigint (exact for numeric(10,2));
--   * lines: one 'labor' line with the worker amount (when there is one);
--   * landlord price = the legacy landlord amount, stored as an override so it
--     is preserved exactly; the implied markup (landlord − worker, possibly
--     negative) and markup_flag are computed by the canonical function;
--   * a request with a worker price but no landlord price keeps
--     landlord_price_cents / markup_cents / markup_flag NULL ("not recorded")
--     rather than inventing one.
-- Requests stay workflow_version = 1. No approvals, offers or workflow rows are
-- created; nothing on the request row changes. Later edits of a v1 price stay
-- in the legacy tables (the snapshot is taken once, at release R1).
--
-- Called once below. On an empty database (the emulator) it creates nothing.

CREATE OR REPLACE FUNCTION private.w1_backfill_legacy_prices()
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  r record;
  v_created integer := 0;
BEGIN
  FOR r IN
    SELECT
      request.id AS request_id,
      round(worker.amount * 100)::bigint AS worker_cents,
      round(landlord.amount * 100)::bigint AS landlord_cents
    FROM public."MaintenanceRequests" AS request
    LEFT JOIN public."MaintenanceRequestWorkerPrices" AS worker
      ON worker.maintenance_request_id = request.id
    LEFT JOIN public."MaintenanceRequestLandlordPrices" AS landlord
      ON landlord.maintenance_request_id = request.id
    WHERE request.workflow_version = 1
      AND (worker.maintenance_request_id IS NOT NULL OR landlord.maintenance_request_id IS NOT NULL)
      AND NOT EXISTS (
        SELECT 1
        FROM public."MaintenancePriceVersions" AS version
        WHERE version.request_id = request.id
          AND version.kind = 'legacy'
      )
    ORDER BY request.id
    FOR UPDATE OF request
  LOOP
    PERFORM private.create_price_version(
      p_request_id => r.request_id,
      p_kind => 'legacy',
      p_status => 'legacy',
      p_lines => CASE
        WHEN r.worker_cents IS NULL THEN '[]'::jsonb
        ELSE jsonb_build_array(jsonb_build_object(
          'kind', 'labor',
          'amount_cents', r.worker_cents,
          'description', 'Legacy worker price'
        ))
      END,
      p_markup_bps => NULL,
      p_markup_flat_cents => NULL,
      p_override_cents => r.landlord_cents,
      p_markup_source => 'legacy',
      p_override_reason => CASE WHEN r.landlord_cents IS NOT NULL THEN 'Legacy landlord price' END
    );
    v_created := v_created + 1;
  END LOOP;

  RETURN v_created;
END;
$function$;

COMMENT ON FUNCTION private.w1_backfill_legacy_prices() IS
  'Idempotent: one legacy MaintenancePriceVersions row (+ labor line) per v1 request with a legacy worker and/or landlord price, cents = round(amount*100). Landlord amount kept exactly as an override. Returns the number of versions created.';

REVOKE ALL ON FUNCTION private.w1_backfill_legacy_prices() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.w1_backfill_legacy_prices() TO service_role;

SELECT private.w1_backfill_legacy_prices();
