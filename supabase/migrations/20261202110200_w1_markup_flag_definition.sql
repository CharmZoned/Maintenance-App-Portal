-- Wave 1 review fix (minor 4): ONE definition of the effective markup and the
-- markup flag, for every mode (percentage, flat amount, landlord-price override).
-- Replaces private.compute_maintenance_price (20261202100100); everything else
-- in it (inputs, validation, totals, rounding of markup_cents) is unchanged.
--
--   effective_markup_cents = markup_cents − discount_cents
--                            (fees and tax are not markup; with an override,
--                            markup_cents is the implied markup, so this equals
--                            gross_profit − fee)
--   effective_markup_bps   = effective_markup_cents × 10000 / markup_base,
--                            integer, rounded half away from zero (half-up for
--                            positive values); NULL when markup_base = 0
--   markup_flag            below_cost   gross_profit < 0
--                          above_35     effective_markup_bps > 3500
--                          in_band      band_min ≤ effective_markup_bps ≤ band_max
--                          out_of_band  otherwise
--     zero markup_base:    effective amount 0 → in_band, > 0 → above_35,
--                          < 0 → below_cost
--
-- Before this, a plain percentage was flagged by markup_bps itself and a
-- discount did not count, so "15% with a 14% discount" showed in band. Now
-- the flag always reflects what the landlord pays. Note that a tiny base can
-- round the effective rate away from the chosen percentage (1¢ at 15% has a
-- 0¢ markup, so 0%: out_of_band); that is the honest figure.
--
-- The output gains effective_markup_cents. src/client/lib/pricing.ts mirrors
-- this; plan §11 states the definition. Stored versions are re-flagged in
-- 20261202110400.

CREATE OR REPLACE FUNCTION private.compute_maintenance_price(
  p_lines jsonb,
  p_markup_bps integer DEFAULT NULL,
  p_markup_flat_cents bigint DEFAULT NULL,
  p_override_cents bigint DEFAULT NULL,
  p_band_min_bps integer DEFAULT 1000,
  p_band_max_bps integer DEFAULT 2000
)
RETURNS jsonb
LANGUAGE plpgsql
IMMUTABLE
PARALLEL SAFE
SET search_path TO ''
AS $function$
DECLARE
  c_max constant bigint := 100000000000;  -- $1,000,000,000.00
  c_max_lines constant integer := 200;
  v_line jsonb;
  v_kind text;
  v_amount_json jsonb;
  v_amount_num numeric;
  v_amount bigint;
  v_applies_json jsonb;
  v_applies boolean;
  v_worker_comp bigint := 0;
  v_materials bigint := 0;
  v_pass_through bigint := 0;
  v_fee bigint := 0;
  v_discount bigint := 0;
  v_tax bigint := 0;
  v_base bigint := 0;
  v_cost bigint;
  v_markup bigint;
  v_price bigint;
  v_profit bigint;
  v_num bigint;
  v_den bigint;
  v_margin bigint;
  v_effective bigint;
  v_effective_cents bigint;
  v_flag text;
BEGIN
  IF p_lines IS NULL OR jsonb_typeof(p_lines) <> 'array' THEN
    RAISE EXCEPTION 'Price lines must be a JSON array' USING ERRCODE = '22023';
  END IF;
  IF jsonb_array_length(p_lines) > c_max_lines THEN
    RAISE EXCEPTION 'A price has at most % lines', c_max_lines USING ERRCODE = '22023';
  END IF;
  IF p_markup_bps IS NOT NULL AND p_markup_flat_cents IS NOT NULL THEN
    RAISE EXCEPTION 'Give a markup percentage or a flat markup, not both' USING ERRCODE = '22023';
  END IF;
  IF p_markup_bps IS NOT NULL AND (p_markup_bps < 0 OR p_markup_bps > 10000) THEN
    RAISE EXCEPTION 'Markup must be between 0%% and 100%% (0 to 10000 basis points)' USING ERRCODE = '22023';
  END IF;
  IF p_markup_flat_cents IS NOT NULL AND (p_markup_flat_cents < 0 OR p_markup_flat_cents > c_max) THEN
    RAISE EXCEPTION 'A flat markup must be between $0 and $1,000,000,000' USING ERRCODE = '22023';
  END IF;
  IF p_override_cents IS NOT NULL AND (p_override_cents < 0 OR p_override_cents > c_max) THEN
    RAISE EXCEPTION 'A landlord price must be between $0 and $1,000,000,000' USING ERRCODE = '22023';
  END IF;
  IF p_band_min_bps IS NULL OR p_band_max_bps IS NULL
    OR p_band_min_bps < 0 OR p_band_max_bps > 10000 OR p_band_min_bps > p_band_max_bps
  THEN
    RAISE EXCEPTION 'The markup band must satisfy 0 <= min <= max <= 10000 basis points' USING ERRCODE = '22023';
  END IF;

  FOR v_line IN SELECT value FROM jsonb_array_elements(p_lines) LOOP
    IF jsonb_typeof(v_line) <> 'object' THEN
      RAISE EXCEPTION 'Each price line must be an object' USING ERRCODE = '22023';
    END IF;
    IF jsonb_typeof(v_line -> 'kind') IS DISTINCT FROM 'string' THEN
      RAISE EXCEPTION 'Each price line needs a kind' USING ERRCODE = '22023';
    END IF;
    v_kind := v_line ->> 'kind';

    v_amount_json := v_line -> 'amount_cents';
    IF jsonb_typeof(v_amount_json) IS DISTINCT FROM 'number' THEN
      RAISE EXCEPTION 'Each price line needs amount_cents as a number' USING ERRCODE = '22023';
    END IF;
    v_amount_num := v_amount_json::numeric;
    IF v_amount_num <> trunc(v_amount_num) THEN
      RAISE EXCEPTION 'amount_cents must be a whole number of cents' USING ERRCODE = '22023';
    END IF;
    IF v_amount_num < 0 OR v_amount_num > c_max THEN
      RAISE EXCEPTION 'amount_cents must be between 0 and 100000000000' USING ERRCODE = '22023';
    END IF;
    v_amount := v_amount_num::bigint;

    v_applies_json := v_line -> 'markup_applies';
    IF v_applies_json IS NULL OR jsonb_typeof(v_applies_json) = 'null' THEN
      v_applies := NULL;
    ELSIF jsonb_typeof(v_applies_json) = 'boolean' THEN
      v_applies := v_applies_json::boolean;
    ELSE
      RAISE EXCEPTION 'markup_applies must be true or false' USING ERRCODE = '22023';
    END IF;

    CASE v_kind
      WHEN 'labor', 'trip' THEN
        v_worker_comp := v_worker_comp + v_amount;
        v_applies := COALESCE(v_applies, true);
      WHEN 'materials' THEN
        v_materials := v_materials + v_amount;
        v_applies := COALESCE(v_applies, true);
      WHEN 'pass_through', 'tax', 'discount', 'cancellation_fee' THEN
        IF v_applies THEN
          RAISE EXCEPTION 'A % line is never marked up', v_kind USING ERRCODE = '22023';
        END IF;
        v_applies := false;
        CASE v_kind
          WHEN 'pass_through' THEN v_pass_through := v_pass_through + v_amount;
          WHEN 'tax' THEN v_tax := v_tax + v_amount;
          WHEN 'discount' THEN v_discount := v_discount + v_amount;
          ELSE v_fee := v_fee + v_amount;
        END CASE;
      ELSE
        RAISE EXCEPTION 'Unknown price line kind: %', v_kind USING ERRCODE = '22023';
    END CASE;

    IF v_applies THEN
      v_base := v_base + v_amount;
    END IF;
  END LOOP;

  v_cost := v_worker_comp + v_materials + v_pass_through;
  IF v_cost > c_max OR v_fee > c_max OR v_discount > c_max OR v_tax > c_max THEN
    RAISE EXCEPTION 'A price total is over $1,000,000,000' USING ERRCODE = '22023';
  END IF;

  IF p_markup_bps IS NOT NULL THEN
    v_markup := (v_base * p_markup_bps + 5000) / 10000;
  ELSIF p_markup_flat_cents IS NOT NULL THEN
    v_markup := p_markup_flat_cents;
  ELSE
    v_markup := 0;
  END IF;

  IF p_override_cents IS NOT NULL THEN
    v_price := p_override_cents;
    v_markup := v_price - v_tax - v_cost - v_fee + v_discount;
  ELSE
    v_price := v_cost + v_markup + v_fee - v_discount + v_tax;
    IF v_price < 0 THEN
      RAISE EXCEPTION 'The discount is larger than the price' USING ERRCODE = '22023';
    END IF;
    IF v_price > c_max THEN
      RAISE EXCEPTION 'The landlord price is over $1,000,000,000' USING ERRCODE = '22023';
    END IF;
  END IF;

  v_profit := v_price - v_tax - v_cost;

  -- margin_bps = round_half_away(profit * 10000 / (price − tax))
  v_den := v_price - v_tax;
  IF v_den = 0 THEN
    v_margin := NULL;
  ELSE
    v_num := v_profit * 10000;
    IF v_den < 0 THEN
      v_num := -v_num;
      v_den := -v_den;
    END IF;
    v_margin := (2 * abs(v_num) + v_den) / (2 * v_den);
    IF v_num < 0 THEN
      v_margin := -v_margin;
    END IF;
  END IF;

  -- One definition for every mode (percentage, flat, override): the markup
  -- the landlord actually pays over cost is the markup less the discount.
  -- Fees and tax are not markup.
  v_effective_cents := v_markup - v_discount;

  -- effective_markup_bps = round_half_away(effective_markup_cents * 10000 / markup_base)
  IF v_base = 0 THEN
    v_effective := NULL;
  ELSE
    v_num := v_effective_cents * 10000;
    v_effective := (2 * abs(v_num) + v_base) / (2 * v_base);
    IF v_num < 0 THEN
      v_effective := -v_effective;
    END IF;
  END IF;

  IF v_profit < 0 THEN
    v_flag := 'below_cost';
  ELSIF v_base = 0 THEN
    v_flag := CASE
      WHEN v_effective_cents > 0 THEN 'above_35'
      WHEN v_effective_cents < 0 THEN 'below_cost'
      ELSE 'in_band'
    END;
  ELSIF v_effective > 3500 THEN
    v_flag := 'above_35';
  ELSIF v_effective BETWEEN p_band_min_bps AND p_band_max_bps THEN
    v_flag := 'in_band';
  ELSE
    v_flag := 'out_of_band';
  END IF;

  RETURN jsonb_build_object(
    'worker_comp', v_worker_comp,
    'materials', v_materials,
    'pass_through', v_pass_through,
    'fee', v_fee,
    'discount', v_discount,
    'tax', v_tax,
    'cost', v_cost,
    'markup_base', v_base,
    'markup_cents', v_markup,
    'landlord_price', v_price,
    'gross_profit', v_profit,
    'margin_bps', v_margin,
    'effective_markup_cents', v_effective_cents,
    'effective_markup_bps', v_effective,
    'is_override', p_override_cents IS NOT NULL,
    'markup_flag', v_flag
  );
END;
$function$;

COMMENT ON FUNCTION private.compute_maintenance_price(jsonb, integer, bigint, bigint, integer, integer) IS
  'Canonical maintenance pricing (plan §11): integer cents, one half-up markup rounding, discount subtracted, fee and tax never marked up. Returns worker_comp, materials, pass_through, fee, discount, tax, cost, markup_base, markup_cents, landlord_price, gross_profit, margin_bps, effective_markup_cents, effective_markup_bps, is_override, markup_flag (one effective-markup definition for every mode, W1 review). Bad input raises 22023. Mirrored by src/client/lib/pricing.ts.';

REVOKE ALL ON FUNCTION private.compute_maintenance_price(jsonb, integer, bigint, bigint, integer, integer)
  FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.compute_maintenance_price(jsonb, integer, bigint, bigint, integer, integer)
  TO service_role;
