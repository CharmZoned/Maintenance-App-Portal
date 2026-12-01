-- Wave 1 / WS-1 (docs/plans/maintenance-workflow-v2.md §3 rules 1, 2, 7; §6.1;
-- §8.1; §8.2; §11): pricing and negotiation tables.
--
-- Tables (all ENABLE + FORCE RLS; SELECT only for authenticated, nothing for
-- anon; no INSERT/UPDATE/DELETE grant to authenticated, admins included —
-- every write goes through SECURITY DEFINER RPCs (Wave 2); nothing is added to
-- the supabase_realtime publication):
--
--   MarkupRules                  admin            default / category / landlord / property
--   MaintenancePriceVersions     admin            immutable except status / approved_at
--   MaintenancePriceLines        admin            immutable
--   MaintenanceJobOffers         admin; staff_id = current_staff_id()
--   MaintenanceOfferEvents       admin; the offer's worker      append-only
--   LandlordApprovals            admin; landlord_id = current_landlord_id(), not draft
--   MaintenanceChangeOrders      admin; staff_id = current_staff_id()
--   MaintenanceVisits            anyone who can select the request (no money)
--   MaintenanceRequestWorkflow   admin            1:1 side table (v2 rows only)
--
-- Markup (owner decision 2026-12-01): default 15%, normal band 10–20%; an admin
-- may set any percentage (markup_bps 0–10000, markup_source 'override') or a
-- flat amount (markup_source 'custom_flat', markup_bps NULL); no approval gate.
-- The landlord price may be overridden (is_override); below cost is allowed.
-- Every version stores markup_flag (in_band / out_of_band / above_35 /
-- below_cost) computed by private.compute_maintenance_price.
--
-- Version totals are derived from the lines: a deferred constraint trigger
-- recomputes every version from its lines at commit and refuses any mismatch,
-- so no writer can store a total that the canonical function would not give.
-- private.create_price_version() is the helper Wave 2 RPCs (and the legacy
-- backfill) use to write a version and its lines together.
--
-- Deviations from the §8.2 text, by decision or necessity:
--   * MaintenancePriceVersions.status gains 'legacy' (backfilled snapshots of
--     the v1 price tables): they are neither proposals nor approvals, so they
--     take no slot in the "one approved" / "one draft-or-proposed" indexes.
--     A legacy version may only move to 'superseded'.
--   * markup_source values: 'rule:<id>', 'system_default' (no rule row exists;
--     15%), 'override' (admin-chosen percentage), 'custom_flat', 'legacy'.
--   * markup_cents is signed: with a landlord-price override it is the markup
--     the override implies, so landlord_price = cost + markup + fee − discount
--     + tax holds on every row (CHECKed).
--   * landlord_price_cents / markup_cents / markup_flag are NULL only on a
--     legacy version whose request had a worker price but no landlord price.
--   * band_min_bps / band_max_bps are snapshotted on each version so the flag
--     can be recomputed.
--   * Audit uuids (created_by, responded_by, …) are plain uuids, not foreign
--     keys: an ON DELETE action would rewrite immutable rows.
--   * Rows are never deleted directly (any role); they go only with their
--     request through ON DELETE CASCADE, which only a v1 request can do
--     (v2 requests cannot be deleted, 20261202100000).

-- ── Shared guards ───────────────────────────────────────────────────

-- BEFORE UPDATE guard. TG_ARGV[0]: JSON array of the columns that may change.
-- TG_ARGV[1]: JSON object {from_status: [to_status, …]} of legal status moves
-- ('null' for none). A row whose status has no outgoing move is frozen.
-- TG_ARGV[2]: a label for messages.
CREATE OR REPLACE FUNCTION private.w1_guard_update()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_allowed text[] := ARRAY(SELECT jsonb_array_elements_text(TG_ARGV[0]::jsonb));
  v_transitions jsonb := TG_ARGV[1]::jsonb;
  v_entity text := TG_ARGV[2];
  v_old jsonb := to_jsonb(OLD);
  v_new jsonb := to_jsonb(NEW);
  v_bad text;
  v_from text;
  v_to text;
  v_moves jsonb;
BEGIN
  IF v_new IS NOT DISTINCT FROM v_old THEN
    RETURN NEW;
  END IF;

  SELECT string_agg(n.key, ', ' ORDER BY n.key)
  INTO v_bad
  FROM jsonb_each(v_new) AS n
  WHERE NOT (n.key = ANY (v_allowed))
    AND n.value IS DISTINCT FROM (v_old -> n.key);

  IF v_bad IS NOT NULL THEN
    RAISE EXCEPTION '% rows cannot be edited (%)', v_entity, v_bad
      USING ERRCODE = '42501', HINT = 'IMMUTABLE';
  END IF;

  IF jsonb_typeof(v_transitions) = 'object' THEN
    v_from := v_old ->> 'status';
    v_to := v_new ->> 'status';
    v_moves := v_transitions -> v_from;
    IF v_moves IS NULL OR jsonb_array_length(v_moves) = 0 THEN
      RAISE EXCEPTION 'This % is % and can no longer change', lower(v_entity), v_from
        USING ERRCODE = 'P0001', HINT = 'ILLEGAL_TRANSITION';
    END IF;
    IF v_from IS DISTINCT FROM v_to AND NOT (v_moves ? v_to) THEN
      RAISE EXCEPTION 'A % cannot move from % to %', lower(v_entity), v_from, v_to
        USING ERRCODE = 'P0001', HINT = 'ILLEGAL_TRANSITION';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.w1_guard_update() FROM public, anon, authenticated;

-- BEFORE DELETE: rows go only with their request (FK cascade runs one trigger
-- level down), never by a direct DELETE, whatever the role.
CREATE OR REPLACE FUNCTION private.w1_deny_direct_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF pg_trigger_depth() <= 1 THEN
    RAISE EXCEPTION '% rows are kept for the audit trail and cannot be deleted', TG_TABLE_NAME
      USING ERRCODE = '42501', HINT = 'IMMUTABLE';
  END IF;
  RETURN OLD;
END;
$function$;

REVOKE ALL ON FUNCTION private.w1_deny_direct_delete() FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.w1_touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.w1_touch_updated_at() FROM public, anon, authenticated;

-- ── MarkupRules ────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public."MarkupRules" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  scope text NOT NULL CHECK (scope IN ('default', 'category', 'landlord', 'property')),
  category text CHECK (
    category IS NULL OR category IN (
      'Plumbing', 'Electrical', 'Heating / AC', 'Appliance', 'Pest control',
      'Locks / keys / doors', 'Windows', 'Roof / leaks', 'Mold / water damage',
      'Exterior / yard', 'General repair', 'Other'
    )
  ),
  landlord_id bigint REFERENCES public."Landlords"(id) ON DELETE CASCADE,
  property_id bigint REFERENCES public."Properties"(id) ON DELETE CASCADE,
  markup_bps integer NOT NULL CHECK (markup_bps BETWEEN 0 AND 10000),
  min_bps integer NOT NULL DEFAULT 1000 CHECK (min_bps BETWEEN 0 AND 10000),
  max_bps integer NOT NULL DEFAULT 2000 CHECK (max_bps BETWEEN 0 AND 10000),
  active boolean NOT NULL DEFAULT true,
  note text,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT markup_rules_band CHECK (min_bps <= max_bps),
  CONSTRAINT markup_rules_scope_key CHECK (
    (scope = 'default' AND category IS NULL AND landlord_id IS NULL AND property_id IS NULL)
    OR (scope = 'category' AND category IS NOT NULL AND landlord_id IS NULL AND property_id IS NULL)
    OR (scope = 'landlord' AND landlord_id IS NOT NULL AND category IS NULL AND property_id IS NULL)
    OR (scope = 'property' AND property_id IS NOT NULL AND category IS NULL AND landlord_id IS NULL)
  )
);

COMMENT ON TABLE public."MarkupRules" IS
  'Admin-only markup configuration (plan §11). Most specific active rule wins: property > landlord > category > default. min_bps/max_bps is the normal band used for markup_flag.';

CREATE UNIQUE INDEX IF NOT EXISTS markup_rules_one_active_default
  ON public."MarkupRules" (scope) WHERE active AND scope = 'default';
CREATE UNIQUE INDEX IF NOT EXISTS markup_rules_one_active_category
  ON public."MarkupRules" (category) WHERE active AND scope = 'category';
CREATE UNIQUE INDEX IF NOT EXISTS markup_rules_one_active_landlord
  ON public."MarkupRules" (landlord_id) WHERE active AND scope = 'landlord';
CREATE UNIQUE INDEX IF NOT EXISTS markup_rules_one_active_property
  ON public."MarkupRules" (property_id) WHERE active AND scope = 'property';

DROP TRIGGER IF EXISTS markup_rules_touch ON public."MarkupRules";
CREATE TRIGGER markup_rules_touch
  BEFORE UPDATE ON public."MarkupRules"
  FOR EACH ROW EXECUTE FUNCTION private.w1_touch_updated_at();

INSERT INTO public."MarkupRules" (scope, markup_bps, min_bps, max_bps, active, note)
SELECT 'default', 1500, 1000, 2000, true, 'Owner decision 2026-12-01: 15% default, 10–20% normal band'
WHERE NOT EXISTS (
  SELECT 1 FROM public."MarkupRules" WHERE scope = 'default' AND active
);

-- ── MaintenancePriceVersions ───────────────────────────────────────

CREATE TABLE IF NOT EXISTS public."MaintenancePriceVersions" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  request_id bigint NOT NULL REFERENCES public."MaintenanceRequests"(id) ON DELETE CASCADE,
  version_no integer NOT NULL CHECK (version_no >= 1),
  kind text NOT NULL CHECK (kind IN (
    'initial', 'worker_counter', 'admin_counter', 'change_order', 'reconsideration',
    'emergency', 'final', 'legacy', 'warranty', 'cancellation'
  )),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN (
    'draft', 'proposed', 'approved', 'superseded', 'rejected', 'legacy'
  )),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  worker_comp_cents bigint NOT NULL DEFAULT 0 CHECK (worker_comp_cents >= 0),
  materials_cents bigint NOT NULL DEFAULT 0 CHECK (materials_cents >= 0),
  pass_through_cents bigint NOT NULL DEFAULT 0 CHECK (pass_through_cents >= 0),
  fee_cents bigint NOT NULL DEFAULT 0 CHECK (fee_cents >= 0),
  discount_cents bigint NOT NULL DEFAULT 0 CHECK (discount_cents >= 0),
  tax_cents bigint NOT NULL DEFAULT 0 CHECK (tax_cents >= 0),
  markup_base_cents bigint NOT NULL DEFAULT 0 CHECK (markup_base_cents >= 0),
  cost_cents bigint GENERATED ALWAYS AS (worker_comp_cents + materials_cents + pass_through_cents) STORED,
  markup_bps integer CHECK (markup_bps BETWEEN 0 AND 10000),
  markup_source text NOT NULL CHECK (
    markup_source IN ('override', 'custom_flat', 'legacy', 'system_default')
    OR markup_source ~ '^rule:[0-9]+$'
  ),
  markup_cents bigint,
  landlord_price_cents bigint CHECK (landlord_price_cents >= 0),
  is_override boolean NOT NULL DEFAULT false,
  override_reason text,
  markup_flag text CHECK (markup_flag IN ('in_band', 'out_of_band', 'above_35', 'below_cost')),
  band_min_bps integer NOT NULL DEFAULT 1000,
  band_max_bps integer NOT NULL DEFAULT 2000,
  gross_profit_cents bigint GENERATED ALWAYS AS (
    landlord_price_cents - tax_cents - worker_comp_cents - materials_cents - pass_through_cents
  ) STORED,
  supersedes_id bigint,
  landlord_id_snapshot bigint,
  scope_text_worker text,
  scope_text_landlord text,
  scope_hash text,
  approved_at timestamptz,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  idempotency_key uuid,
  CONSTRAINT price_versions_request_version_no UNIQUE (request_id, version_no),
  CONSTRAINT price_versions_id_request UNIQUE (id, request_id),
  CONSTRAINT price_versions_supersedes_fk FOREIGN KEY (supersedes_id, request_id)
    REFERENCES public."MaintenancePriceVersions"(id, request_id) ON DELETE CASCADE,
  CONSTRAINT price_versions_band CHECK (0 <= band_min_bps AND band_min_bps <= band_max_bps AND band_max_bps <= 10000),
  CONSTRAINT price_versions_legacy_source CHECK ((kind = 'legacy') = (markup_source = 'legacy')),
  CONSTRAINT price_versions_legacy_status CHECK (
    (kind = 'legacy' AND status IN ('legacy', 'superseded'))
    OR (kind <> 'legacy' AND status <> 'legacy')
  ),
  CONSTRAINT price_versions_bps_present CHECK (
    (markup_bps IS NULL) = (markup_source IN ('legacy', 'custom_flat'))
  ),
  CONSTRAINT price_versions_price_present CHECK (
    landlord_price_cents IS NOT NULL OR (kind = 'legacy' AND NOT is_override)
  ),
  CONSTRAINT price_versions_price_fields_together CHECK (
    (landlord_price_cents IS NULL) = (markup_cents IS NULL)
    AND (landlord_price_cents IS NULL) = (markup_flag IS NULL)
  ),
  CONSTRAINT price_versions_price_identity CHECK (
    landlord_price_cents IS NULL
    OR landlord_price_cents = worker_comp_cents + materials_cents + pass_through_cents
                              + markup_cents + fee_cents - discount_cents + tax_cents
  ),
  CONSTRAINT price_versions_markup_non_negative CHECK (is_override OR markup_cents IS NULL OR markup_cents >= 0),
  CONSTRAINT price_versions_base_within_cost CHECK (markup_base_cents <= worker_comp_cents + materials_cents),
  CONSTRAINT price_versions_approved_at CHECK (status <> 'approved' OR approved_at IS NOT NULL),
  CONSTRAINT price_versions_not_self CHECK (supersedes_id IS NULL OR supersedes_id <> id)
);

COMMENT ON TABLE public."MaintenancePriceVersions" IS
  'ADMIN ONLY. One immutable price per version of a request (plan §8.2): totals derived from MaintenancePriceLines by private.compute_maintenance_price, markup, landlord price, gross profit. Only status/approved_at change, along legal transitions.';
COMMENT ON COLUMN public."MaintenancePriceVersions".markup_cents IS
  'Markup embedded in the landlord price. With an override this is the implied markup and may be negative (landlord_price = cost + markup + fee − discount + tax always).';
COMMENT ON COLUMN public."MaintenancePriceVersions".markup_flag IS
  'in_band / out_of_band / above_35 / below_cost, computed by the server; the admin UI colour-codes it and reports filter on it.';

CREATE UNIQUE INDEX IF NOT EXISTS price_versions_one_approved
  ON public."MaintenancePriceVersions" (request_id) WHERE status = 'approved';
CREATE UNIQUE INDEX IF NOT EXISTS price_versions_one_open
  ON public."MaintenancePriceVersions" (request_id) WHERE status IN ('draft', 'proposed');
CREATE UNIQUE INDEX IF NOT EXISTS price_versions_one_legacy
  ON public."MaintenancePriceVersions" (request_id) WHERE kind = 'legacy';
CREATE INDEX IF NOT EXISTS price_versions_flag_idx
  ON public."MaintenancePriceVersions" (markup_flag) WHERE markup_flag IS NOT NULL;

DROP TRIGGER IF EXISTS price_versions_guard_update ON public."MaintenancePriceVersions";
CREATE TRIGGER price_versions_guard_update
  BEFORE UPDATE ON public."MaintenancePriceVersions"
  FOR EACH ROW EXECUTE FUNCTION private.w1_guard_update(
    '["status", "approved_at", "cost_cents", "gross_profit_cents"]',
    '{"draft": ["proposed", "superseded"],
      "proposed": ["approved", "superseded", "rejected"],
      "approved": ["superseded"],
      "legacy": ["superseded"]}',
    'Price version'
  );

CREATE OR REPLACE FUNCTION private.price_version_approved_at()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('draft', 'proposed', 'legacy') OR NEW.approved_at IS NOT NULL THEN
      RAISE EXCEPTION 'A price version starts as draft, proposed or legacy'
        USING ERRCODE = '22023', HINT = 'ILLEGAL_TRANSITION';
    END IF;
  ELSIF NEW.approved_at IS DISTINCT FROM OLD.approved_at
    AND NOT (NEW.status = 'approved' AND OLD.status <> 'approved')
  THEN
    RAISE EXCEPTION 'approved_at is set only when a price version is approved'
      USING ERRCODE = '42501', HINT = 'IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.price_version_approved_at() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS price_versions_approved_at ON public."MaintenancePriceVersions";
CREATE TRIGGER price_versions_approved_at
  BEFORE INSERT OR UPDATE ON public."MaintenancePriceVersions"
  FOR EACH ROW EXECUTE FUNCTION private.price_version_approved_at();

DROP TRIGGER IF EXISTS price_versions_no_delete ON public."MaintenancePriceVersions";
CREATE TRIGGER price_versions_no_delete
  BEFORE DELETE ON public."MaintenancePriceVersions"
  FOR EACH ROW EXECUTE FUNCTION private.w1_deny_direct_delete();

-- ── MaintenancePriceLines ──────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public."MaintenancePriceLines" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  version_id bigint NOT NULL REFERENCES public."MaintenancePriceVersions"(id) ON DELETE CASCADE,
  line_no integer NOT NULL CHECK (line_no >= 1),
  kind text NOT NULL CHECK (kind IN (
    'labor', 'trip', 'materials', 'pass_through', 'tax', 'discount', 'cancellation_fee'
  )),
  description text,
  amount_cents bigint NOT NULL CHECK (amount_cents >= 0),
  markup_applies boolean NOT NULL,
  receipt_photo_id bigint REFERENCES public."MaintenanceRequestPhotos"(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT price_lines_version_line_no UNIQUE (version_id, line_no),
  CONSTRAINT price_lines_markup_kinds CHECK (NOT markup_applies OR kind IN ('labor', 'trip', 'materials'))
);

COMMENT ON TABLE public."MaintenancePriceLines" IS
  'ADMIN ONLY. Immutable cost lines of a price version (labor, trip, materials, pass_through, tax, discount, cancellation_fee).';

DROP TRIGGER IF EXISTS price_lines_guard_update ON public."MaintenancePriceLines";
CREATE TRIGGER price_lines_guard_update
  BEFORE UPDATE ON public."MaintenancePriceLines"
  FOR EACH ROW EXECUTE FUNCTION private.w1_guard_update('[]', 'null', 'Price line');

DROP TRIGGER IF EXISTS price_lines_no_delete ON public."MaintenancePriceLines";
CREATE TRIGGER price_lines_no_delete
  BEFORE DELETE ON public."MaintenancePriceLines"
  FOR EACH ROW EXECUTE FUNCTION private.w1_deny_direct_delete();

-- Lines are added only while their version is still being written.
CREATE OR REPLACE FUNCTION private.price_line_version_open()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public."MaintenancePriceVersions" AS version
    WHERE version.id = NEW.version_id
      AND version.status IN ('draft', 'proposed', 'legacy')
  ) THEN
    RAISE EXCEPTION 'Lines cannot be added to a decided price version'
      USING ERRCODE = '42501', HINT = 'IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.price_line_version_open() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS price_lines_version_open ON public."MaintenancePriceLines";
CREATE TRIGGER price_lines_version_open
  BEFORE INSERT ON public."MaintenancePriceLines"
  FOR EACH ROW EXECUTE FUNCTION private.price_line_version_open();

-- ── Totals are derived from the lines (deferred, at commit) ────────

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
        OR (v_price ->> 'markup_flag') IS DISTINCT FROM v.markup_flag
      )
    )
  THEN
    RAISE EXCEPTION 'Price version % does not match its lines', p_version_id
      USING ERRCODE = '23514', HINT = 'PRICE_TOTALS_MISMATCH';
  END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.check_price_version_totals(bigint) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.price_totals_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF TG_TABLE_NAME = 'MaintenancePriceVersions' THEN
    PERFORM private.check_price_version_totals(NEW.id);
  ELSIF TG_OP = 'DELETE' THEN
    PERFORM private.check_price_version_totals(OLD.version_id);
  ELSE
    PERFORM private.check_price_version_totals(NEW.version_id);
  END IF;
  RETURN NULL;
END;
$function$;

REVOKE ALL ON FUNCTION private.price_totals_trigger() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS price_versions_totals ON public."MaintenancePriceVersions";
CREATE CONSTRAINT TRIGGER price_versions_totals
  AFTER INSERT ON public."MaintenancePriceVersions"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION private.price_totals_trigger();

DROP TRIGGER IF EXISTS price_lines_totals ON public."MaintenancePriceLines";
CREATE CONSTRAINT TRIGGER price_lines_totals
  AFTER INSERT OR DELETE ON public."MaintenancePriceLines"
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION private.price_totals_trigger();

-- ── Markup resolution ──────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.resolve_markup_rule(p_request_id bigint)
RETURNS TABLE (
  rule_id bigint,
  markup_bps integer,
  band_min_bps integer,
  band_max_bps integer,
  markup_source text
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_property bigint;
  v_landlord bigint;
  v_category text;
BEGIN
  IF p_request_id IS NOT NULL THEN
    SELECT COALESCE(request.property_id, unit.property_id), request.category
    INTO v_property, v_category
    FROM public."MaintenanceRequests" AS request
    LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
    WHERE request.id = p_request_id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Request not found' USING ERRCODE = 'P0002';
    END IF;

    SELECT property.landlord_id INTO v_landlord
    FROM public."Properties" AS property
    WHERE property.id = v_property;
  END IF;

  RETURN QUERY
  SELECT rule.id, rule.markup_bps, rule.min_bps, rule.max_bps, 'rule:' || rule.id
  FROM public."MarkupRules" AS rule
  WHERE rule.active
    AND (
      (rule.scope = 'property' AND rule.property_id = v_property)
      OR (rule.scope = 'landlord' AND rule.landlord_id = v_landlord)
      OR (rule.scope = 'category' AND rule.category = v_category)
      OR rule.scope = 'default'
    )
  ORDER BY CASE rule.scope
    WHEN 'property' THEN 1
    WHEN 'landlord' THEN 2
    WHEN 'category' THEN 3
    ELSE 4
  END
  LIMIT 1;

  IF NOT FOUND THEN
    -- No rule row at all: the owner's default (15%, band 10–20%).
    RETURN QUERY SELECT NULL::bigint, 1500, 1000, 2000, 'system_default'::text;
  END IF;
END;
$function$;

COMMENT ON FUNCTION private.resolve_markup_rule(bigint) IS
  'Most specific active MarkupRules row for a request: property > landlord > category > default; 1500 bps / band 1000–2000 (system_default) when no rule exists. NULL request = default only. P0002 if the request does not exist.';

REVOKE ALL ON FUNCTION private.resolve_markup_rule(bigint) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.resolve_markup_rule(bigint) TO service_role;

CREATE OR REPLACE FUNCTION private.resolve_markup_bps(p_request_id bigint)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT rule.markup_bps FROM private.resolve_markup_rule(p_request_id) AS rule
$function$;

COMMENT ON FUNCTION private.resolve_markup_bps(bigint) IS
  'Markup in basis points for a request from the most specific active rule (property > landlord > category > default).';

REVOKE ALL ON FUNCTION private.resolve_markup_bps(bigint) FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.resolve_markup_bps(bigint) TO service_role;

-- ── Writing a version (for Wave 2 RPCs and the legacy backfill) ────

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
  p_band_max_bps integer DEFAULT NULL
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

  SELECT COALESCE(max(version.version_no), 0) + 1 INTO v_version_no
  FROM public."MaintenancePriceVersions" AS version
  WHERE version.request_id = p_request_id;

  INSERT INTO public."MaintenancePriceVersions" (
    request_id, version_no, kind, status,
    worker_comp_cents, materials_cents, pass_through_cents, fee_cents, discount_cents, tax_cents,
    markup_base_cents, markup_bps, markup_source, markup_cents, landlord_price_cents,
    is_override, override_reason, markup_flag, band_min_bps, band_max_bps,
    supersedes_id, landlord_id_snapshot, scope_text_worker, scope_text_landlord, scope_hash,
    created_by, idempotency_key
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
    CASE WHEN v_no_price THEN NULL ELSE v_price ->> 'markup_flag' END,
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
    p_idempotency_key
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

COMMENT ON FUNCTION private.create_price_version(bigint, text, text, jsonb, integer, bigint, bigint, text, text, bigint, text, text, uuid, integer, integer) IS
  'Writes a MaintenancePriceVersions row and its lines from private.compute_maintenance_price (next version_no, landlord snapshot, scope hash, band from the resolved rule unless given). Callers lock the request first. Returns the version id.';

REVOKE ALL ON FUNCTION private.create_price_version(bigint, text, text, jsonb, integer, bigint, bigint, text, text, bigint, text, text, uuid, integer, integer)
  FROM public, anon, authenticated;

-- ── Admin preview over the API ─────────────────────────────────────

CREATE OR REPLACE FUNCTION public.preview_maintenance_price(
  p_lines jsonb,
  p_markup_bps integer DEFAULT NULL,
  p_markup_flat_cents bigint DEFAULT NULL,
  p_override_cents bigint DEFAULT NULL,
  p_request_id bigint DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_rule record;
BEGIN
  IF NOT private.is_admin() THEN
    RAISE EXCEPTION 'Only the office can preview prices' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_rule FROM private.resolve_markup_rule(p_request_id);

  RETURN private.compute_maintenance_price(
    p_lines, p_markup_bps, p_markup_flat_cents, p_override_cents, v_rule.band_min_bps, v_rule.band_max_bps
  ) || jsonb_build_object(
    'band_min_bps', v_rule.band_min_bps,
    'band_max_bps', v_rule.band_max_bps,
    'default_markup_bps', v_rule.markup_bps,
    'default_markup_source', v_rule.markup_source
  );
END;
$function$;

COMMENT ON FUNCTION public.preview_maintenance_price(jsonb, integer, bigint, bigint, bigint) IS
  'Admin only: server-authoritative price preview from private.compute_maintenance_price, with the band and default markup resolved for p_request_id (or the default rule). Workers and landlords get 42501.';

REVOKE ALL ON FUNCTION public.preview_maintenance_price(jsonb, integer, bigint, bigint, bigint) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.preview_maintenance_price(jsonb, integer, bigint, bigint, bigint) TO authenticated, service_role;

-- ── MaintenanceJobOffers + MaintenanceOfferEvents ──────────────────

CREATE TABLE IF NOT EXISTS public."MaintenanceJobOffers" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  request_id bigint NOT NULL REFERENCES public."MaintenanceRequests"(id) ON DELETE CASCADE,
  price_version_id bigint NOT NULL,
  staff_id bigint REFERENCES public."Staff"(id),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  worker_amount_cents bigint NOT NULL CHECK (worker_amount_cents >= 0),
  status text NOT NULL DEFAULT 'open' CHECK (status IN (
    'open', 'accepted', 'countered', 'declined', 'info_requested', 'withdrawn', 'expired', 'superseded'
  )),
  expires_at timestamptz,
  responded_at timestamptz,
  response_reason text,
  idempotency_key uuid,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT job_offers_version_fk FOREIGN KEY (price_version_id, request_id)
    REFERENCES public."MaintenancePriceVersions"(id, request_id) ON DELETE CASCADE
);

COMMENT ON TABLE public."MaintenanceJobOffers" IS
  'An offer of a price version to one worker (staff_id; NULL = pool, phase 2). worker_amount_cents is the worker''s own comp only. Readers: admin; the offered worker.';

CREATE UNIQUE INDEX IF NOT EXISTS job_offers_one_active
  ON public."MaintenanceJobOffers" (request_id) WHERE status IN ('open', 'countered', 'info_requested');
CREATE INDEX IF NOT EXISTS job_offers_staff_idx ON public."MaintenanceJobOffers" (staff_id);
CREATE INDEX IF NOT EXISTS job_offers_version_idx ON public."MaintenanceJobOffers" (price_version_id);

DROP TRIGGER IF EXISTS job_offers_guard_update ON public."MaintenanceJobOffers";
CREATE TRIGGER job_offers_guard_update
  BEFORE UPDATE ON public."MaintenanceJobOffers"
  FOR EACH ROW EXECUTE FUNCTION private.w1_guard_update(
    '["status", "responded_at", "response_reason", "updated_at"]',
    '{"open": ["accepted", "countered", "declined", "info_requested", "withdrawn", "expired", "superseded"],
      "info_requested": ["open", "accepted", "countered", "declined", "withdrawn", "expired", "superseded"],
      "countered": ["accepted", "declined", "info_requested", "withdrawn", "expired", "superseded"],
      "accepted": ["withdrawn", "superseded"]}',
    'Job offer'
  );

DROP TRIGGER IF EXISTS job_offers_touch ON public."MaintenanceJobOffers";
CREATE TRIGGER job_offers_touch
  BEFORE UPDATE ON public."MaintenanceJobOffers"
  FOR EACH ROW EXECUTE FUNCTION private.w1_touch_updated_at();

DROP TRIGGER IF EXISTS job_offers_no_delete ON public."MaintenanceJobOffers";
CREATE TRIGGER job_offers_no_delete
  BEFORE DELETE ON public."MaintenanceJobOffers"
  FOR EACH ROW EXECUTE FUNCTION private.w1_deny_direct_delete();

CREATE TABLE IF NOT EXISTS public."MaintenanceOfferEvents" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  offer_id bigint NOT NULL REFERENCES public."MaintenanceJobOffers"(id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq >= 1),
  kind text NOT NULL CHECK (kind IN (
    'offer', 'worker_counter', 'admin_counter', 'accept', 'decline', 'info_request',
    'info_reply', 'withdraw', 'expire'
  )),
  actor_role text NOT NULL CHECK (actor_role IN ('admin', 'maintenance', 'system')),
  actor_user_id uuid,
  worker_amount_cents bigint CHECK (worker_amount_cents >= 0),
  reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT offer_events_offer_seq UNIQUE (offer_id, seq)
);

COMMENT ON TABLE public."MaintenanceOfferEvents" IS
  'Append-only negotiation log of one offer. Readers: admin; the offer''s worker.';

DROP TRIGGER IF EXISTS offer_events_guard_update ON public."MaintenanceOfferEvents";
CREATE TRIGGER offer_events_guard_update
  BEFORE UPDATE ON public."MaintenanceOfferEvents"
  FOR EACH ROW EXECUTE FUNCTION private.w1_guard_update('[]', 'null', 'Offer event');

DROP TRIGGER IF EXISTS offer_events_no_delete ON public."MaintenanceOfferEvents";
CREATE TRIGGER offer_events_no_delete
  BEFORE DELETE ON public."MaintenanceOfferEvents"
  FOR EACH ROW EXECUTE FUNCTION private.w1_deny_direct_delete();

-- ── LandlordApprovals ──────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public."LandlordApprovals" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  request_id bigint NOT NULL REFERENCES public."MaintenanceRequests"(id) ON DELETE CASCADE,
  price_version_id bigint NOT NULL,
  landlord_id bigint NOT NULL REFERENCES public."Landlords"(id),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  landlord_price_cents bigint NOT NULL CHECK (landlord_price_cents >= 0),
  scope_text text,
  status text NOT NULL DEFAULT 'not_requested' CHECK (status IN (
    'not_requested', 'pending', 'approved', 'rejected', 'info_requested',
    'reconsideration_requested', 'withdrawn', 'expired', 'superseded',
    'auto_approved_nte', 'emergency_pending_ratification', 'ratified', 'disputed', 'grandfathered'
  )),
  requested_at timestamptz,
  responded_by uuid,
  responded_at timestamptz,
  response_note text,
  reconsider_target_cents bigint CHECK (reconsider_target_cents >= 0),
  expires_at timestamptz,
  idempotency_key uuid,
  created_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT landlord_approvals_version_fk FOREIGN KEY (price_version_id, request_id)
    REFERENCES public."MaintenancePriceVersions"(id, request_id) ON DELETE CASCADE
);

COMMENT ON TABLE public."LandlordApprovals" IS
  'Landlord decision on one price version (sequential: created after the worker accepts). landlord_id and landlord_price_cents are snapshots. Readers: admin; the landlord, once sent (status <> not_requested).';

CREATE UNIQUE INDEX IF NOT EXISTS landlord_approvals_one_open
  ON public."LandlordApprovals" (request_id)
  WHERE status IN ('not_requested', 'pending', 'info_requested', 'reconsideration_requested', 'emergency_pending_ratification');
CREATE INDEX IF NOT EXISTS landlord_approvals_landlord_idx ON public."LandlordApprovals" (landlord_id);
CREATE INDEX IF NOT EXISTS landlord_approvals_version_idx ON public."LandlordApprovals" (price_version_id);

DROP TRIGGER IF EXISTS landlord_approvals_guard_update ON public."LandlordApprovals";
CREATE TRIGGER landlord_approvals_guard_update
  BEFORE UPDATE ON public."LandlordApprovals"
  FOR EACH ROW EXECUTE FUNCTION private.w1_guard_update(
    '["status", "requested_at", "responded_by", "responded_at", "response_note", "reconsider_target_cents", "expires_at"]',
    '{"not_requested": ["pending", "auto_approved_nte", "emergency_pending_ratification", "withdrawn", "superseded"],
      "pending": ["approved", "rejected", "info_requested", "reconsideration_requested", "withdrawn", "expired", "superseded"],
      "info_requested": ["pending", "approved", "rejected", "reconsideration_requested", "withdrawn", "expired", "superseded"],
      "reconsideration_requested": ["pending", "withdrawn", "expired", "superseded"],
      "emergency_pending_ratification": ["ratified", "disputed", "withdrawn", "superseded"],
      "disputed": ["ratified", "superseded"],
      "approved": ["withdrawn", "superseded"],
      "auto_approved_nte": ["withdrawn", "superseded"],
      "ratified": ["superseded"],
      "grandfathered": ["superseded"]}',
    'Landlord approval'
  );

DROP TRIGGER IF EXISTS landlord_approvals_no_delete ON public."LandlordApprovals";
CREATE TRIGGER landlord_approvals_no_delete
  BEFORE DELETE ON public."LandlordApprovals"
  FOR EACH ROW EXECUTE FUNCTION private.w1_deny_direct_delete();

-- ── MaintenanceChangeOrders ────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public."MaintenanceChangeOrders" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  request_id bigint NOT NULL REFERENCES public."MaintenanceRequests"(id) ON DELETE CASCADE,
  seq integer NOT NULL CHECK (seq >= 1),
  staff_id bigint REFERENCES public."Staff"(id),
  requested_by_role text NOT NULL CHECK (requested_by_role IN ('admin', 'maintenance')),
  requested_by uuid,
  scope_change text NOT NULL CHECK (length(trim(scope_change)) > 0),
  currency char(3) NOT NULL DEFAULT 'USD' CHECK (currency = 'USD'),
  worker_delta_cents bigint NOT NULL DEFAULT 0,
  materials_delta_cents bigint NOT NULL DEFAULT 0,
  reason text,
  is_material boolean,
  status text NOT NULL DEFAULT 'proposed' CHECK (status IN (
    'proposed', 'admin_accepted', 'rejected', 'withdrawn', 'applied'
  )),
  resulting_price_version_id bigint,
  decided_by uuid,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT change_orders_request_seq UNIQUE (request_id, seq),
  CONSTRAINT change_orders_version_fk FOREIGN KEY (resulting_price_version_id, request_id)
    REFERENCES public."MaintenancePriceVersions"(id, request_id) ON DELETE CASCADE
);

COMMENT ON TABLE public."MaintenanceChangeOrders" IS
  'Scope/price change proposed during a job. staff_id is the worker at the time; readers: admin and that worker (by staff, not by current assignment, so nothing leaks after a reassignment).';

CREATE INDEX IF NOT EXISTS change_orders_staff_idx ON public."MaintenanceChangeOrders" (staff_id);

DROP TRIGGER IF EXISTS change_orders_guard_update ON public."MaintenanceChangeOrders";
CREATE TRIGGER change_orders_guard_update
  BEFORE UPDATE ON public."MaintenanceChangeOrders"
  FOR EACH ROW EXECUTE FUNCTION private.w1_guard_update(
    '["status", "is_material", "resulting_price_version_id", "decided_by", "decided_at"]',
    '{"proposed": ["admin_accepted", "rejected", "withdrawn"],
      "admin_accepted": ["applied", "withdrawn"]}',
    'Change order'
  );

DROP TRIGGER IF EXISTS change_orders_no_delete ON public."MaintenanceChangeOrders";
CREATE TRIGGER change_orders_no_delete
  BEFORE DELETE ON public."MaintenanceChangeOrders"
  FOR EACH ROW EXECUTE FUNCTION private.w1_deny_direct_delete();

-- ── MaintenanceVisits ──────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS public."MaintenanceVisits" (
  id bigint GENERATED BY DEFAULT AS IDENTITY PRIMARY KEY,
  request_id bigint NOT NULL REFERENCES public."MaintenanceRequests"(id) ON DELETE CASCADE,
  visit_no integer NOT NULL CHECK (visit_no >= 1),
  staff_id bigint REFERENCES public."Staff"(id),
  window_start timestamptz NOT NULL,
  window_end timestamptz,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned', 'done', 'missed', 'cancelled')),
  scheduled_by uuid,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT visits_request_visit_no UNIQUE (request_id, visit_no),
  CONSTRAINT visits_window CHECK (
    window_end IS NULL OR (window_end > window_start AND window_end <= window_start + interval '24 hours')
  )
);

COMMENT ON TABLE public."MaintenanceVisits" IS
  'Scheduling history of a request (no money). One planned visit at a time. Readers: anyone who can select the request.';

CREATE UNIQUE INDEX IF NOT EXISTS visits_one_planned
  ON public."MaintenanceVisits" (request_id) WHERE status = 'planned';

DROP TRIGGER IF EXISTS visits_guard_update ON public."MaintenanceVisits";
CREATE TRIGGER visits_guard_update
  BEFORE UPDATE ON public."MaintenanceVisits"
  FOR EACH ROW EXECUTE FUNCTION private.w1_guard_update(
    '["staff_id", "window_start", "window_end", "status", "updated_at"]',
    '{"planned": ["done", "missed", "cancelled"]}',
    'Visit'
  );

DROP TRIGGER IF EXISTS visits_touch ON public."MaintenanceVisits";
CREATE TRIGGER visits_touch
  BEFORE UPDATE ON public."MaintenanceVisits"
  FOR EACH ROW EXECUTE FUNCTION private.w1_touch_updated_at();

DROP TRIGGER IF EXISTS visits_no_delete ON public."MaintenanceVisits";
CREATE TRIGGER visits_no_delete
  BEFORE DELETE ON public."MaintenanceVisits"
  FOR EACH ROW EXECUTE FUNCTION private.w1_deny_direct_delete();

-- ── MaintenanceRequestWorkflow (1:1, admin only) ───────────────────

CREATE TABLE IF NOT EXISTS public."MaintenanceRequestWorkflow" (
  request_id bigint PRIMARY KEY REFERENCES public."MaintenanceRequests"(id) ON DELETE CASCADE,
  current_price_version_id bigint,
  approved_price_version_id bigint,
  info_requested_from text CHECK (info_requested_from IN ('tenant', 'worker', 'landlord')),
  emergency_version_id bigint,
  emergency_until timestamptz,
  emergency_reason text,
  emergency_declared_by uuid,
  emergency_declared_at timestamptz,
  offered_staff_id bigint REFERENCES public."Staff"(id) ON DELETE SET NULL,
  cancel_note text,
  hold_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT workflow_current_version_fk FOREIGN KEY (current_price_version_id, request_id)
    REFERENCES public."MaintenancePriceVersions"(id, request_id) ON DELETE CASCADE,
  CONSTRAINT workflow_approved_version_fk FOREIGN KEY (approved_price_version_id, request_id)
    REFERENCES public."MaintenancePriceVersions"(id, request_id) ON DELETE CASCADE,
  CONSTRAINT workflow_emergency_version_fk FOREIGN KEY (emergency_version_id, request_id)
    REFERENCES public."MaintenancePriceVersions"(id, request_id) ON DELETE CASCADE,
  CONSTRAINT workflow_emergency_window CHECK (
    (emergency_version_id IS NULL) = (emergency_until IS NULL)
  )
);

COMMENT ON TABLE public."MaintenanceRequestWorkflow" IS
  'ADMIN ONLY 1:1 side table of a v2 request (plan §8.1): price-version pointers (composite FKs, so a pointer cannot name another request''s version), emergency scope, info_requested_from, offered worker, free-text hold/cancel notes. Kept off the request row so tenants never see approval state.';

CREATE OR REPLACE FUNCTION private.workflow_row_guard()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.request_id IS DISTINCT FROM OLD.request_id THEN
    RAISE EXCEPTION 'A workflow row belongs to one request' USING ERRCODE = '42501', HINT = 'IMMUTABLE';
  END IF;
  IF TG_OP = 'INSERT' AND NOT EXISTS (
    SELECT 1 FROM public."MaintenanceRequests" AS request
    WHERE request.id = NEW.request_id AND request.workflow_version = 2
  ) THEN
    RAISE EXCEPTION 'Only a request on the new workflow has a workflow row'
      USING ERRCODE = '22023', HINT = 'V2_WORKFLOW';
  END IF;
  NEW.updated_at := now();
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.workflow_row_guard() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS workflow_row_guard ON public."MaintenanceRequestWorkflow";
CREATE TRIGGER workflow_row_guard
  BEFORE INSERT OR UPDATE ON public."MaintenanceRequestWorkflow"
  FOR EACH ROW EXECUTE FUNCTION private.workflow_row_guard();

DROP TRIGGER IF EXISTS workflow_no_delete ON public."MaintenanceRequestWorkflow";
CREATE TRIGGER workflow_no_delete
  BEFORE DELETE ON public."MaintenanceRequestWorkflow"
  FOR EACH ROW EXECUTE FUNCTION private.w1_deny_direct_delete();

-- ── RLS and grants ─────────────────────────────────────────────────

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'MarkupRules', 'MaintenancePriceVersions', 'MaintenancePriceLines', 'MaintenanceJobOffers',
    'MaintenanceOfferEvents', 'LandlordApprovals', 'MaintenanceChangeOrders', 'MaintenanceVisits',
    'MaintenanceRequestWorkflow'
  ] LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE public.%I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM public, anon, authenticated', t);
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO authenticated', t);
    EXECUTE format('GRANT ALL ON TABLE public.%I TO service_role', t);
  END LOOP;
END;
$$;

-- Admin only.
DROP POLICY IF EXISTS markup_rules_admin_select ON public."MarkupRules";
CREATE POLICY markup_rules_admin_select ON public."MarkupRules"
  FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()));

DROP POLICY IF EXISTS price_versions_admin_select ON public."MaintenancePriceVersions";
CREATE POLICY price_versions_admin_select ON public."MaintenancePriceVersions"
  FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()));

DROP POLICY IF EXISTS price_lines_admin_select ON public."MaintenancePriceLines";
CREATE POLICY price_lines_admin_select ON public."MaintenancePriceLines"
  FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()));

DROP POLICY IF EXISTS workflow_admin_select ON public."MaintenanceRequestWorkflow";
CREATE POLICY workflow_admin_select ON public."MaintenanceRequestWorkflow"
  FOR SELECT TO authenticated
  USING ((SELECT private.is_admin()));

-- Admin; the offered worker (own comp only).
DROP POLICY IF EXISTS job_offers_select ON public."MaintenanceJobOffers";
CREATE POLICY job_offers_select ON public."MaintenanceJobOffers"
  FOR SELECT TO authenticated
  USING (
    (SELECT private.is_admin())
    OR (staff_id IS NOT NULL AND staff_id = (SELECT private.current_staff_id()))
  );

DROP POLICY IF EXISTS offer_events_select ON public."MaintenanceOfferEvents";
CREATE POLICY offer_events_select ON public."MaintenanceOfferEvents"
  FOR SELECT TO authenticated
  USING (
    (SELECT private.is_admin())
    OR EXISTS (
      SELECT 1
      FROM public."MaintenanceJobOffers" AS offer
      WHERE offer.id = "MaintenanceOfferEvents".offer_id
        AND offer.staff_id IS NOT NULL
        AND offer.staff_id = (SELECT private.current_staff_id())
    )
  );

-- Admin; the landlord on the snapshot, once sent.
DROP POLICY IF EXISTS landlord_approvals_select ON public."LandlordApprovals";
CREATE POLICY landlord_approvals_select ON public."LandlordApprovals"
  FOR SELECT TO authenticated
  USING (
    (SELECT private.is_admin())
    OR (
      status <> 'not_requested'
      AND landlord_id = (SELECT private.current_landlord_id())
    )
  );

-- Admin; the worker the change order was raised with.
DROP POLICY IF EXISTS change_orders_select ON public."MaintenanceChangeOrders";
CREATE POLICY change_orders_select ON public."MaintenanceChangeOrders"
  FOR SELECT TO authenticated
  USING (
    (SELECT private.is_admin())
    OR (staff_id IS NOT NULL AND staff_id = (SELECT private.current_staff_id()))
  );

-- Anyone who can select the request (no money on visits).
DROP POLICY IF EXISTS visits_select ON public."MaintenanceVisits";
CREATE POLICY visits_select ON public."MaintenanceVisits"
  FOR SELECT TO authenticated
  USING ((SELECT private.can_select_maintenance_request(request_id)));
