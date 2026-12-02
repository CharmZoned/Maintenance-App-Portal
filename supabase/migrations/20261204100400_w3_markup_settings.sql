-- Wave 3: markup settings (contract §3; plan §8.2, §11; decision #3).
--
--   admin_list_markup_rules()                       every rule, active first, with the
--                                                   landlord / property name
--   admin_upsert_markup_rule(scope, category, landlord_id, property_id,
--                            markup_bps, min_bps, max_bps, idempotency_key)
--                                                   sets the active rule for one scope key
--   admin_deactivate_markup_rule(id, idempotency_key)
--                                                   retires an override (the default rule
--                                                   can be edited, not removed)
--
-- Admin only (42501 otherwise). The v2 switch does not gate them: they are
-- configuration, and the office may set prices up before switching v2 on.
--
-- History: a rule row is never edited. "Upsert" retires the active row for the
-- scope key (active = false) and inserts a new active row, so every price
-- version's markup_source 'rule:<id>' keeps pointing at the values it was
-- priced with. Each change also writes one MaintenanceWorkflowEvents row
-- (request_id NULL, event_type markup_rule_changed, axis financial, entity
-- markup_rule) with the before / after rule in its payload.
--
-- Rule changes affect NEW price versions only: a version snapshots
-- markup_bps / markup_source / band_min_bps / band_max_bps when it is written
-- (private.create_price_version), and nothing here touches a version.
--
-- Idempotency (rpc contract §0): p_idempotency_key, private.rpc_idempotency.
-- The rules table is locked (SHARE ROW EXCLUSIVE) so two admins changing rules
-- run one after the other. The result is {rule_id, rule}; there is no request,
-- so it is not the request envelope.

CREATE OR REPLACE FUNCTION private.markup_rule_json(p_id bigint)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT to_jsonb(rule) || jsonb_build_object(
    'landlord_name', CASE WHEN landlord.id IS NOT NULL THEN
      COALESCE(NULLIF(landlord.company_name, ''), trim(concat_ws(' ', landlord.first_name, landlord.last_name))) END,
    'property_name', property.property_name
  )
  FROM public."MarkupRules" AS rule
  LEFT JOIN public."Landlords" AS landlord ON landlord.id = rule.landlord_id
  LEFT JOIN public."Properties" AS property ON property.id = rule.property_id
  WHERE rule.id = p_id
$function$;

REVOKE ALL ON FUNCTION private.markup_rule_json(bigint) FROM public, anon, authenticated;

CREATE OR REPLACE FUNCTION private.markup_rule_event(p_rule_id bigint, p_action text, p_before jsonb, p_after jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  INSERT INTO public."MaintenanceWorkflowEvents" (
    request_id, event_type, axis, from_state, to_state, entity, entity_id,
    actor_user_id, actor_role, payload
  ) VALUES (
    NULL, 'markup_rule_changed', 'financial',
    CASE WHEN p_before IS NULL THEN NULL WHEN (p_before ->> 'active')::boolean THEN 'active' ELSE 'inactive' END,
    CASE WHEN p_after IS NULL THEN NULL WHEN (p_after ->> 'active')::boolean THEN 'active' ELSE 'inactive' END,
    'markup_rule', p_rule_id,
    auth.uid(), private.current_role()::text,
    jsonb_build_object('action', p_action, 'before', p_before, 'after', p_after)
  );
END;
$function$;

REVOKE ALL ON FUNCTION private.markup_rule_event(bigint, text, jsonb, jsonb) FROM public, anon, authenticated;

-- ── admin_list_markup_rules ────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.admin_list_markup_rules()
RETURNS jsonb[]
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF private.v2_viewer_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'This account cannot do this' USING ERRCODE = '42501';
  END IF;
  RETURN COALESCE((
    SELECT array_agg(private.markup_rule_json(rule.id)
      ORDER BY rule.active DESC,
               CASE rule.scope WHEN 'default' THEN 1 WHEN 'category' THEN 2 WHEN 'landlord' THEN 3 ELSE 4 END,
               rule.id DESC)
    FROM public."MarkupRules" AS rule
  ), ARRAY[]::jsonb[]);
END;
$function$;

COMMENT ON FUNCTION public.admin_list_markup_rules() IS
  'W3 (contract §3): every MarkupRules row (active first, then default / category / landlord / property, newest first) with landlord_name / property_name. Admin only.';

-- ── admin_upsert_markup_rule ───────────────────────────────────────

CREATE OR REPLACE FUNCTION public.admin_upsert_markup_rule(
  p_scope text,
  p_category text,
  p_landlord_id bigint,
  p_property_id bigint,
  p_markup_bps integer,
  p_min_bps integer,
  p_max_bps integer,
  p_idempotency_key uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'admin_upsert_markup_rule';
  v_scope text := lower(trim(COALESCE(p_scope, '')));
  v_category text := NULLIF(trim(COALESCE(p_category, '')), '');
  v_payload jsonb;
  v_stored jsonb;
  v_old public."MarkupRules";
  v_before jsonb;
  v_new_id bigint;
  v_after jsonb;
  v_result jsonb;
BEGIN
  IF private.v2_viewer_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'This account cannot do this' USING ERRCODE = '42501';
  END IF;
  IF p_idempotency_key IS NULL THEN
    PERFORM private.v2_bad_input('p_idempotency_key', 'An idempotency key is required');
  END IF;

  v_payload := jsonb_build_object('scope', v_scope, 'category', v_category, 'landlord_id', p_landlord_id,
                                  'property_id', p_property_id, 'markup_bps', p_markup_bps,
                                  'min_bps', p_min_bps, 'max_bps', p_max_bps);

  LOCK TABLE public."MarkupRules" IN SHARE ROW EXCLUSIVE MODE;
  v_stored := private.idem_lookup(c_rpc, p_idempotency_key, private.idem_request_hash(v_payload));
  IF v_stored IS NOT NULL THEN RETURN v_stored; END IF;

  IF v_scope NOT IN ('default', 'category', 'landlord', 'property') THEN
    PERFORM private.v2_bad_input('p_scope', 'Choose default, category, landlord or property');
  END IF;
  IF v_scope = 'category' THEN
    IF v_category IS NULL OR v_category NOT IN (
      'Plumbing', 'Electrical', 'Heating / AC', 'Appliance', 'Pest control',
      'Locks / keys / doors', 'Windows', 'Roof / leaks', 'Mold / water damage',
      'Exterior / yard', 'General repair', 'Other'
    ) THEN
      PERFORM private.v2_bad_input('p_category', 'Choose a category');
    END IF;
  ELSIF v_category IS NOT NULL THEN
    PERFORM private.v2_bad_input('p_category', 'A category only goes with a category rule');
  END IF;
  IF v_scope = 'landlord' THEN
    IF p_landlord_id IS NULL OR NOT EXISTS (SELECT 1 FROM public."Landlords" WHERE id = p_landlord_id) THEN
      PERFORM private.v2_bad_input('p_landlord_id', 'Choose a landlord');
    END IF;
  ELSIF p_landlord_id IS NOT NULL THEN
    PERFORM private.v2_bad_input('p_landlord_id', 'A landlord only goes with a landlord rule');
  END IF;
  IF v_scope = 'property' THEN
    IF p_property_id IS NULL OR NOT EXISTS (SELECT 1 FROM public."Properties" WHERE id = p_property_id) THEN
      PERFORM private.v2_bad_input('p_property_id', 'Choose a property');
    END IF;
  ELSIF p_property_id IS NOT NULL THEN
    PERFORM private.v2_bad_input('p_property_id', 'A property only goes with a property rule');
  END IF;
  IF p_markup_bps IS NULL OR p_markup_bps < 0 OR p_markup_bps > 10000 THEN
    PERFORM private.v2_bad_input('p_markup_bps', 'Markup must be between 0% and 100%');
  END IF;
  IF p_min_bps IS NULL OR p_min_bps < 0 OR p_min_bps > 10000 THEN
    PERFORM private.v2_bad_input('p_min_bps', 'The band must be between 0% and 100%');
  END IF;
  IF p_max_bps IS NULL OR p_max_bps < 0 OR p_max_bps > 10000 THEN
    PERFORM private.v2_bad_input('p_max_bps', 'The band must be between 0% and 100%');
  END IF;
  IF p_min_bps > p_max_bps THEN
    PERFORM private.v2_bad_input('p_min_bps', 'The band''s low end is above its high end');
  END IF;

  SELECT * INTO v_old
  FROM public."MarkupRules" AS rule
  WHERE rule.active AND rule.scope = v_scope
    AND rule.category IS NOT DISTINCT FROM v_category
    AND rule.landlord_id IS NOT DISTINCT FROM p_landlord_id
    AND rule.property_id IS NOT DISTINCT FROM p_property_id;

  IF v_old.id IS NOT NULL
    AND v_old.markup_bps = p_markup_bps AND v_old.min_bps = p_min_bps AND v_old.max_bps = p_max_bps
  THEN
    -- Nothing changes.
    v_result := jsonb_build_object('rule_id', v_old.id, 'rule', private.markup_rule_json(v_old.id));
    PERFORM private.idem_store(c_rpc, p_idempotency_key, private.idem_request_hash(v_payload), v_result);
    RETURN v_result;
  END IF;

  IF v_old.id IS NOT NULL THEN
    v_before := private.markup_rule_json(v_old.id);
    UPDATE public."MarkupRules" SET active = false WHERE id = v_old.id;
  END IF;

  INSERT INTO public."MarkupRules" (scope, category, landlord_id, property_id, markup_bps, min_bps, max_bps, active, created_by)
  VALUES (v_scope, v_category, p_landlord_id, p_property_id, p_markup_bps, p_min_bps, p_max_bps, true, auth.uid())
  RETURNING id INTO v_new_id;
  v_after := private.markup_rule_json(v_new_id);

  PERFORM private.markup_rule_event(v_new_id, CASE WHEN v_old.id IS NULL THEN 'create' ELSE 'update' END, v_before, v_after);

  v_result := jsonb_build_object('rule_id', v_new_id, 'rule', v_after);
  PERFORM private.idem_store(c_rpc, p_idempotency_key, private.idem_request_hash(v_payload), v_result);
  RETURN v_result;
END;
$function$;

COMMENT ON FUNCTION public.admin_upsert_markup_rule(text, text, bigint, bigint, integer, integer, integer, uuid) IS
  'W3 (contract §3): admin sets the active markup rule for one scope key (default / category / landlord / property). The previous active row is retired and a new row inserted (rows are never edited), with one markup_rule_changed event. Affects new price versions only. Returns {rule_id, rule}.';

-- ── admin_deactivate_markup_rule ───────────────────────────────────

CREATE OR REPLACE FUNCTION public.admin_deactivate_markup_rule(p_id bigint, p_idempotency_key uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  c_rpc constant text := 'admin_deactivate_markup_rule';
  v_payload jsonb := jsonb_build_object('id', p_id);
  v_stored jsonb;
  v_rule public."MarkupRules";
  v_before jsonb;
  v_result jsonb;
BEGIN
  IF private.v2_viewer_role() IS DISTINCT FROM 'admin' THEN
    RAISE EXCEPTION 'This account cannot do this' USING ERRCODE = '42501';
  END IF;
  IF p_idempotency_key IS NULL THEN
    PERFORM private.v2_bad_input('p_idempotency_key', 'An idempotency key is required');
  END IF;

  LOCK TABLE public."MarkupRules" IN SHARE ROW EXCLUSIVE MODE;
  v_stored := private.idem_lookup(c_rpc, p_idempotency_key, private.idem_request_hash(v_payload));
  IF v_stored IS NOT NULL THEN RETURN v_stored; END IF;

  SELECT * INTO v_rule FROM public."MarkupRules" WHERE id = p_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rule not found' USING ERRCODE = 'P0002';
  END IF;
  IF v_rule.scope = 'default' AND v_rule.active THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'The default markup can be changed but not removed');
  END IF;

  IF v_rule.active THEN
    v_before := private.markup_rule_json(v_rule.id);
    UPDATE public."MarkupRules" SET active = false WHERE id = v_rule.id;
    PERFORM private.markup_rule_event(v_rule.id, 'deactivate', v_before, private.markup_rule_json(v_rule.id));
  END IF;

  v_result := jsonb_build_object('rule_id', v_rule.id, 'rule', private.markup_rule_json(v_rule.id));
  PERFORM private.idem_store(c_rpc, p_idempotency_key, private.idem_request_hash(v_payload), v_result);
  RETURN v_result;
END;
$function$;

COMMENT ON FUNCTION public.admin_deactivate_markup_rule(bigint, uuid) IS
  'W3 (contract §3): admin retires a category / landlord / property markup override (one markup_rule_changed event; already inactive = no change). The active default rule cannot be removed (INVALID_TRANSITION). Returns {rule_id, rule}.';

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.admin_list_markup_rules()',
    'public.admin_upsert_markup_rule(text, text, bigint, bigint, integer, integer, integer, uuid)',
    'public.admin_deactivate_markup_rule(bigint, uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;
END;
$$;
