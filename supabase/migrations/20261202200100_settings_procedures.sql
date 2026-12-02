-- Settings plan (docs/settings-implementation-plan.md) step 1b: four narrow
-- write procedures. All are SECURITY DEFINER with an empty search_path, derive
-- the target row from the approved account (never from an argument), and are
-- executable by authenticated only.
--
--   public.update_tenant_phone(text)       tenant edits own Tenants.mobile_phone
--   public.update_landlord_phone(text)     owner edits own Landlords.mobile_phone
--   public.admin_update_rent_defaults(integer, numeric)
--   public.admin_update_office_contact(text, text, text)
--
-- Phone saves touch only the phone column, so the tenant's name and emergency
-- contact (which update_tenant_profile writes together) are preserved.

-- ── Tenant repair contact ─────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.update_tenant_phone(p_mobile_phone text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_tenant_id bigint;
  v_phone text;
  v_saved text;
BEGIN
  v_tenant_id := private.current_tenant_id();
  IF v_tenant_id IS NULL OR private.current_role() IS DISTINCT FROM 'tenant'::public.app_role THEN
    RAISE EXCEPTION 'Only approved tenants can update their phone' USING ERRCODE = '42501';
  END IF;

  v_phone := nullif(btrim(coalesce(p_mobile_phone, '')), '');
  IF v_phone IS NOT NULL AND char_length(v_phone) > 40 THEN
    RAISE EXCEPTION 'mobile_phone must be at most 40 characters' USING ERRCODE = '22023';
  END IF;

  UPDATE private.tenants AS t
  SET mobile_phone = v_phone
  WHERE t.id = v_tenant_id
  RETURNING t.mobile_phone INTO v_saved;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Tenant % not found', v_tenant_id USING ERRCODE = 'P0002';
  END IF;

  RETURN v_saved;
END;
$function$;

COMMENT ON FUNCTION public.update_tenant_phone(text) IS
  'Approved tenant updates only their own Tenants.mobile_phone (name and emergency contact untouched). Returns the saved value.';

REVOKE ALL ON FUNCTION public.update_tenant_phone(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_tenant_phone(text) TO authenticated;

-- ── Owner contact ─────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.update_landlord_phone(p_mobile_phone text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_landlord_id bigint;
  v_phone text;
  v_saved text;
BEGIN
  -- current_landlord_id() already requires role = landlord and approved.
  v_landlord_id := private.current_landlord_id();
  IF v_landlord_id IS NULL THEN
    RAISE EXCEPTION 'Only approved landlords can update their phone' USING ERRCODE = '42501';
  END IF;

  v_phone := nullif(btrim(coalesce(p_mobile_phone, '')), '');
  IF v_phone IS NOT NULL AND char_length(v_phone) > 40 THEN
    RAISE EXCEPTION 'mobile_phone must be at most 40 characters' USING ERRCODE = '22023';
  END IF;

  UPDATE public."Landlords" AS l
  SET mobile_phone = v_phone
  WHERE l.id = v_landlord_id
  RETURNING l.mobile_phone INTO v_saved;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Landlord % not found', v_landlord_id USING ERRCODE = 'P0002';
  END IF;

  RETURN v_saved;
END;
$function$;

COMMENT ON FUNCTION public.update_landlord_phone(text) IS
  'Approved landlord updates only their own Landlords.mobile_phone. Landlords keeps admin-only UPDATE policies; this is the only owner write path.';

REVOKE ALL ON FUNCTION public.update_landlord_phone(text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.update_landlord_phone(text) TO authenticated;

-- ── Office settings: rent defaults ────────────────────────────────

CREATE OR REPLACE FUNCTION public.admin_update_rent_defaults(
  p_default_rent_due_day integer,
  p_late_fee_amount numeric
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_old jsonb;
  v_new jsonb;
  v_fee numeric(12, 2);
BEGIN
  IF NOT private.is_admin() THEN
    RAISE EXCEPTION 'Only admins can change rent defaults' USING ERRCODE = '42501';
  END IF;

  IF p_default_rent_due_day IS NULL OR p_default_rent_due_day < 1 OR p_default_rent_due_day > 31 THEN
    RAISE EXCEPTION 'default_rent_due_day must be a whole number from 1 to 31' USING ERRCODE = '22023';
  END IF;
  IF p_late_fee_amount IS NULL OR p_late_fee_amount < 0 THEN
    RAISE EXCEPTION 'late_fee_amount must be 0 or more' USING ERRCODE = '22023';
  END IF;
  IF p_late_fee_amount <> round(p_late_fee_amount, 2) THEN
    RAISE EXCEPTION 'late_fee_amount can have at most two decimals' USING ERRCODE = '22023';
  END IF;
  IF p_late_fee_amount > 9999999999.99 THEN
    RAISE EXCEPTION 'late_fee_amount is too large' USING ERRCODE = '22023';
  END IF;
  v_fee := round(p_late_fee_amount, 2);

  -- Serialize concurrent saves so each audit row's old_values is the state it replaced.
  PERFORM pg_advisory_xact_lock(hashtext('office_settings:rent_defaults'));

  SELECT jsonb_object_agg(s.key, s.value) INTO v_old
  FROM public."Settings" AS s
  WHERE s.key IN ('default_rent_due_day', 'late_fee_amount');

  INSERT INTO public."Settings" AS s (key, value, updated_at)
  VALUES
    ('default_rent_due_day', p_default_rent_due_day::text, now()),
    ('late_fee_amount', v_fee::text, now())
  ON CONFLICT (key) DO UPDATE
    SET value = EXCLUDED.value,
        updated_at = EXCLUDED.updated_at;

  v_new := jsonb_build_object(
    'default_rent_due_day', p_default_rent_due_day::text,
    'late_fee_amount', v_fee::text
  );

  INSERT INTO private.office_settings_audit (changed_by, area, old_values, new_values)
  VALUES (auth.uid(), 'rent_defaults', coalesce(v_old, '{}'::jsonb), v_new);

  RETURN v_new;
END;
$function$;

COMMENT ON FUNCTION public.admin_update_rent_defaults(integer, numeric) IS
  'Admin saves default_rent_due_day (1-31) and late_fee_amount (>= 0, two decimals) together and writes one office_settings_audit row. late_fee_grace_days and currency are not touched.';

REVOKE ALL ON FUNCTION public.admin_update_rent_defaults(integer, numeric) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_rent_defaults(integer, numeric) TO authenticated;

-- ── Office settings: office contact ───────────────────────────────

CREATE OR REPLACE FUNCTION public.admin_update_office_contact(
  p_office_phone text,
  p_office_email text,
  p_after_hours_phone text
)
RETURNS public."OfficeContact"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_phone text;
  v_email text;
  v_after text;
  v_old public."OfficeContact";
  v_row public."OfficeContact";
BEGIN
  IF NOT private.is_admin() THEN
    RAISE EXCEPTION 'Only admins can change the office contact' USING ERRCODE = '42501';
  END IF;

  v_phone := nullif(btrim(coalesce(p_office_phone, '')), '');
  v_email := nullif(btrim(coalesce(p_office_email, '')), '');
  v_after := nullif(btrim(coalesce(p_after_hours_phone, '')), '');

  IF v_phone IS NOT NULL AND char_length(v_phone) > 40 THEN
    RAISE EXCEPTION 'office_phone must be at most 40 characters' USING ERRCODE = '22023';
  END IF;
  IF v_after IS NOT NULL AND char_length(v_after) > 40 THEN
    RAISE EXCEPTION 'after_hours_phone must be at most 40 characters' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NOT NULL AND char_length(v_email) > 254 THEN
    RAISE EXCEPTION 'office_email must be at most 254 characters' USING ERRCODE = '22023';
  END IF;
  IF v_email IS NOT NULL AND v_email !~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' THEN
    RAISE EXCEPTION 'office_email must be an email address' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_advisory_xact_lock(hashtext('office_settings:office_contact'));

  SELECT * INTO v_old FROM public."OfficeContact" AS oc WHERE oc.id;

  INSERT INTO public."OfficeContact" AS oc
    (id, office_phone, office_email, after_hours_phone, updated_at, updated_by)
  VALUES (true, v_phone, v_email, v_after, now(), auth.uid())
  ON CONFLICT (id) DO UPDATE
    SET office_phone = EXCLUDED.office_phone,
        office_email = EXCLUDED.office_email,
        after_hours_phone = EXCLUDED.after_hours_phone,
        updated_at = EXCLUDED.updated_at,
        updated_by = EXCLUDED.updated_by
  RETURNING * INTO v_row;

  INSERT INTO private.office_settings_audit (changed_by, area, old_values, new_values)
  VALUES (
    auth.uid(),
    'office_contact',
    CASE WHEN v_old.id IS NULL THEN '{}'::jsonb ELSE jsonb_build_object(
      'office_phone', v_old.office_phone,
      'office_email', v_old.office_email,
      'after_hours_phone', v_old.after_hours_phone
    ) END,
    jsonb_build_object(
      'office_phone', v_row.office_phone,
      'office_email', v_row.office_email,
      'after_hours_phone', v_row.after_hours_phone
    )
  );

  RETURN v_row;
END;
$function$;

COMMENT ON FUNCTION public.admin_update_office_contact(text, text, text) IS
  'Admin trims, validates and upserts the OfficeContact singleton (updated_by = auth.uid()) and writes one office_settings_audit row.';

REVOKE ALL ON FUNCTION public.admin_update_office_contact(text, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_office_contact(text, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
