-- Wave 1 review fix (minor 6): a legacy snapshot with no worker price does
-- not invent a $0 cost.
--
-- 20261202100600 snapshotted a landlord-only legacy price as cost 0 with the
-- whole landlord amount as markup and gross profit = the landlord amount. That
-- cost was never recorded; it is not zero.
--
--   * MaintenancePriceVersions.cost_known boolean NOT NULL DEFAULT true; only a
--     legacy version may be false, and then markup_flag is NULL. The cost
--     columns read 0 and gross_profit_cents = the landlord price on those rows:
--     REPORTS MUST EXCLUDE cost_known = false FROM PROFIT, MARGIN AND MARKUP
--     FIGURES (show the landlord amount; profit "unknown").
--   * An explicit $0 legacy worker price is a known cost: cost_known = true.
--   * private.create_price_version gains p_cost_known (default true; false is
--     legacy-only), the backfill passes false when the request has no worker
--     price row, and the totals check skips the flag when the cost is unknown.
--   * Rows already backfilled are corrected here: a legacy version without
--     lines (= no worker price row) becomes cost_known = false. Every stored
--     version is then re-flagged with the single markup-flag definition of
--     20261202110200 (NULL where there is no landlord price or no known cost).
--     This one-off correction disables the immutability guard trigger for the
--     two UPDATEs and re-enables it in the same migration (one transaction).

ALTER TABLE public."MaintenancePriceVersions"
  ADD COLUMN IF NOT EXISTS cost_known boolean NOT NULL DEFAULT true;

COMMENT ON COLUMN public."MaintenancePriceVersions".cost_known IS
  'false only on a legacy snapshot whose request had no worker price: cost unknown, markup_flag NULL. Reports must exclude cost_known = false from profit, margin and markup figures.';

ALTER TABLE public."MaintenancePriceVersions"
  DROP CONSTRAINT price_versions_price_fields_together,
  ADD CONSTRAINT price_versions_price_fields_together CHECK (
    (landlord_price_cents IS NULL) = (markup_cents IS NULL)
    AND (markup_flag IS NULL) = (landlord_price_cents IS NULL OR NOT cost_known)
  ) NOT VALID,
  ADD CONSTRAINT price_versions_cost_known_legacy CHECK (cost_known OR kind = 'legacy');

-- ── create_price_version gains p_cost_known ─────────────────────────

DROP FUNCTION IF EXISTS private.create_price_version(bigint, text, text, jsonb, integer, bigint, bigint, text, text, bigint, text, text, uuid, integer, integer);

CREATE OR REPLACE FUNCTION private.create_price_version(
  p_request_id bigint,
  p_kind text,
  p_status text,
  p_lines jsonb,
  p_markup_bps integer,
  p_markup_flat_cents bigint,
  p_override_cents bigint,
  p_markup_source text,
  p_override_reason text DEFAULT NULL,
  p_supersedes_id bigint DEFAULT NULL,
  p_scope_text_worker text DEFAULT NULL,
  p_scope_text_landlord text DEFAULT NULL,
  p_idempotency_key uuid DEFAULT NULL,
  p_band_min_bps integer DEFAULT NULL,
  p_band_max_bps integer DEFAULT NULL,
  p_cost_known boolean DEFAULT true
)
RETURNS bigint
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_min integer := p_band_min_bps;
  v_max integer := p_band_max_bps;
  v_price jsonb;
  v_no_price boolean;
  v_landlord bigint;
  v_version_no integer;
  v_id bigint;
BEGIN
  IF v_min IS NULL OR v_max IS NULL THEN
    SELECT COALESCE(v_min, rule.band_min_bps), COALESCE(v_max, rule.band_max_bps)
    INTO v_min, v_max
    FROM private.resolve_markup_rule(p_request_id) AS rule;
  END IF;

  SELECT property.landlord_id INTO v_landlord
  FROM public."MaintenanceRequests" AS request
  LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
  LEFT JOIN public."Properties" AS property ON property.id = COALESCE(request.property_id, unit.property_id)
  WHERE request.id = p_request_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
  END IF;

  v_price := private.compute_maintenance_price(
    p_lines, p_markup_bps, p_markup_flat_cents, p_override_cents, v_min, v_max
  );
  -- A legacy snapshot of a request that had a worker price but no landlord price.
  v_no_price := p_kind = 'legacy' AND p_override_cents IS NULL;
  IF NOT p_cost_known AND p_kind <> 'legacy' THEN
    RAISE EXCEPTION 'Only a legacy snapshot may have an unknown cost' USING ERRCODE = '22023';
  END IF;

  SELECT COALESCE(max(version.version_no), 0) + 1 INTO v_version_no
  FROM public."MaintenancePriceVersions" AS version
  WHERE version.request_id = p_request_id;

  INSERT INTO public."MaintenancePriceVersions" (
    request_id, version_no, kind, status,
    worker_comp_cents, materials_cents, pass_through_cents, fee_cents, discount_cents, tax_cents,
    markup_base_cents, markup_bps, markup_source, markup_cents, landlord_price_cents,
    is_override, override_reason, markup_flag, band_min_bps, band_max_bps,
    supersedes_id, landlord_id_snapshot, scope_text_worker, scope_text_landlord, scope_hash,
    created_by, idempotency_key, cost_known
  ) VALUES (
    p_request_id, v_version_no, p_kind, p_status,
    (v_price ->> 'worker_comp')::bigint,
    (v_price ->> 'materials')::bigint,
    (v_price ->> 'pass_through')::bigint,
    (v_price ->> 'fee')::bigint,
    (v_price ->> 'discount')::bigint,
    (v_price ->> 'tax')::bigint,
    (v_price ->> 'markup_base')::bigint,
    p_markup_bps,
    p_markup_source,
    CASE WHEN v_no_price THEN NULL ELSE (v_price ->> 'markup_cents')::bigint END,
    CASE WHEN v_no_price THEN NULL ELSE (v_price ->> 'landlord_price')::bigint END,
    p_override_cents IS NOT NULL,
    p_override_reason,
    CASE WHEN v_no_price OR NOT p_cost_known THEN NULL ELSE v_price ->> 'markup_flag' END,
    v_min,
    v_max,
    p_supersedes_id,
    v_landlord,
    p_scope_text_worker,
    p_scope_text_landlord,
    CASE
      WHEN p_scope_text_worker IS NULL AND p_scope_text_landlord IS NULL THEN NULL
      ELSE encode(sha256(convert_to(
        COALESCE(p_scope_text_worker, '') || chr(31) || COALESCE(p_scope_text_landlord, ''), 'UTF8'
      )), 'hex')
    END,
    auth.uid(),
    p_idempotency_key,
    p_cost_known
  )
  RETURNING id INTO v_id;

  INSERT INTO public."MaintenancePriceLines" (
    version_id, line_no, kind, description, amount_cents, markup_applies, receipt_photo_id
  )
  SELECT
    v_id,
    line.ord,
    line.value ->> 'kind',
    NULLIF(line.value ->> 'description', ''),
    (line.value -> 'amount_cents')::numeric::bigint,
    COALESCE(
      CASE WHEN jsonb_typeof(line.value -> 'markup_applies') = 'boolean'
        THEN (line.value -> 'markup_applies')::boolean END,
      line.value ->> 'kind' IN ('labor', 'trip', 'materials')
    ),
    CASE WHEN jsonb_typeof(line.value -> 'receipt_photo_id') = 'number'
      THEN (line.value -> 'receipt_photo_id')::numeric::bigint END
  FROM jsonb_array_elements(p_lines) WITH ORDINALITY AS line(value, ord);

  RETURN v_id;
END;
$function$;

COMMENT ON FUNCTION private.create_price_version(bigint, text, text, jsonb, integer, bigint, bigint, text, text, bigint, text, text, uuid, integer, integer, boolean) IS
  'Writes a MaintenancePriceVersions row and its lines from private.compute_maintenance_price (next version_no, landlord snapshot, scope hash, band from the resolved rule unless given). p_cost_known = false (legacy only) stores no markup_flag. Callers lock the request first. Returns the version id.';

REVOKE ALL ON FUNCTION private.create_price_version(bigint, text, text, jsonb, integer, bigint, bigint, text, text, bigint, text, text, uuid, integer, integer, boolean)
  FROM public, anon, authenticated;

-- ── Totals check ignores the flag when the cost is unknown ─────────

CREATE OR REPLACE FUNCTION private.check_price_version_totals(p_version_id bigint)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v public."MaintenancePriceVersions";
  v_lines jsonb;
  v_price jsonb;
BEGIN
  SELECT * INTO v FROM public."MaintenancePriceVersions" WHERE id = p_version_id;
  IF NOT FOUND THEN
    RETURN;  -- deleted with its request
  END IF;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object('kind', line.kind, 'amount_cents', line.amount_cents, 'markup_applies', line.markup_applies)
      ORDER BY line.line_no
    ),
    '[]'::jsonb
  )
  INTO v_lines
  FROM public."MaintenancePriceLines" AS line
  WHERE line.version_id = p_version_id;

  v_price := private.compute_maintenance_price(
    v_lines,
    v.markup_bps,
    CASE WHEN v.markup_source = 'custom_flat' AND NOT v.is_override THEN v.markup_cents END,
    CASE WHEN v.is_override THEN v.landlord_price_cents END,
    v.band_min_bps,
    v.band_max_bps
  );

  IF (v_price ->> 'worker_comp')::bigint IS DISTINCT FROM v.worker_comp_cents
    OR (v_price ->> 'materials')::bigint IS DISTINCT FROM v.materials_cents
    OR (v_price ->> 'pass_through')::bigint IS DISTINCT FROM v.pass_through_cents
    OR (v_price ->> 'fee')::bigint IS DISTINCT FROM v.fee_cents
    OR (v_price ->> 'discount')::bigint IS DISTINCT FROM v.discount_cents
    OR (v_price ->> 'tax')::bigint IS DISTINCT FROM v.tax_cents
    OR (v_price ->> 'markup_base')::bigint IS DISTINCT FROM v.markup_base_cents
    OR (
      v.landlord_price_cents IS NOT NULL AND (
        (v_price ->> 'landlord_price')::bigint IS DISTINCT FROM v.landlord_price_cents
        OR (v_price ->> 'markup_cents')::bigint IS DISTINCT FROM v.markup_cents
        OR (v.cost_known AND (v_price ->> 'markup_flag') IS DISTINCT FROM v.markup_flag)
      )
    )
  THEN
    RAISE EXCEPTION 'Price version % does not match its lines', p_version_id
      USING ERRCODE = '23514', HINT = 'PRICE_TOTALS_MISMATCH';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.check_price_version_totals(bigint) FROM public, anon, authenticated;

-- ── Backfill: no worker price row = unknown cost ───────────────────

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
      p_override_reason => CASE WHEN r.landlord_cents IS NOT NULL THEN 'Legacy landlord price' END,
      -- No worker price row: the job's cost was never recorded (an explicit $0 is known).
      p_cost_known => r.worker_cents IS NOT NULL
    );
    v_created := v_created + 1;
  END LOOP;

  RETURN v_created;
END;
$function$;

COMMENT ON FUNCTION private.w1_backfill_legacy_prices() IS
  'Idempotent: one legacy MaintenancePriceVersions row (+ labor line) per v1 request with a legacy worker and/or landlord price, cents = round(amount*100). Landlord amount kept exactly as an override. No worker price row: cost_known = false, markup_flag NULL. Returns the number of versions created.';

REVOKE ALL ON FUNCTION private.w1_backfill_legacy_prices() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.w1_backfill_legacy_prices() TO service_role;

-- ── Correct rows already written ───────────────────────────────────

ALTER TABLE public."MaintenancePriceVersions" DISABLE TRIGGER price_versions_guard_update;

UPDATE public."MaintenancePriceVersions" AS version
SET cost_known = false,
    markup_flag = NULL
WHERE version.kind = 'legacy'
  AND version.cost_known
  AND NOT EXISTS (
    SELECT 1 FROM public."MaintenancePriceLines" AS line WHERE line.version_id = version.id
  );

UPDATE public."MaintenancePriceVersions" AS version
SET markup_flag = private.compute_maintenance_price(
    COALESCE((
      SELECT jsonb_agg(
        jsonb_build_object('kind', line.kind, 'amount_cents', line.amount_cents, 'markup_applies', line.markup_applies)
        ORDER BY line.line_no
      )
      FROM public."MaintenancePriceLines" AS line
      WHERE line.version_id = version.id
    ), '[]'::jsonb),
    version.markup_bps,
    CASE WHEN version.markup_source = 'custom_flat' AND NOT version.is_override THEN version.markup_cents END,
    CASE WHEN version.is_override THEN version.landlord_price_cents END,
    version.band_min_bps,
    version.band_max_bps
  ) ->> 'markup_flag'
WHERE version.landlord_price_cents IS NOT NULL
  AND version.cost_known;

ALTER TABLE public."MaintenancePriceVersions" ENABLE TRIGGER price_versions_guard_update;

ALTER TABLE public."MaintenancePriceVersions" VALIDATE CONSTRAINT price_versions_price_fields_together;
