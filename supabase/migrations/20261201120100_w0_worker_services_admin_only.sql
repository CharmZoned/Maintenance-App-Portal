-- Wave 0 / D2: a worker's trades (Staff.services) are set by the office.
--
-- Staff.services decides which pooled jobs a worker sees
-- (private.job_available_to_me), and with them the worker price, the address
-- and the photos. update_staff_profile() (20261118190000) let any worker set
-- their own list, so any worker could open every pooled job by ticking every
-- trade.
--
-- Now a non-admin caller that passes a services list different from the one
-- stored gets SQLSTATE 42501 'Trades are set by the office'. Passing NULL
-- (leave unchanged) or the same set of trades (in any order, with duplicates)
-- is still accepted, so a full-form save that echoes the stored list works.
-- Name, company and phone stay self-service.
--
-- Admins keep editing services through the People screen, which updates
-- public."Staff" directly (staff_admin_update policy: admin only); that path is
-- untouched. An admin calling this RPC for their own staff row may also change
-- services.

CREATE OR REPLACE FUNCTION public.update_staff_profile(
  p_first_name text DEFAULT NULL,
  p_last_name text DEFAULT NULL,
  p_company_name text DEFAULT NULL,
  p_phone text DEFAULT NULL,
  p_services text[] DEFAULT NULL
)
RETURNS public."Staff"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_staff bigint;
  v_first text;
  v_last text;
  v_services text[];
  v_current text[];
  v_row public."Staff";
BEGIN
  v_staff := private.current_staff_id();
  IF v_staff IS NULL THEN
    RAISE EXCEPTION 'Only an approved staff login can update a staff profile' USING ERRCODE = '42501';
  END IF;

  v_first := btrim(p_first_name);
  v_last := btrim(p_last_name);
  IF v_first = '' OR v_last = '' THEN
    RAISE EXCEPTION 'first_name and last_name cannot be blank';
  END IF;
  IF char_length(v_first) > 80 OR char_length(v_last) > 80 THEN
    RAISE EXCEPTION 'Name fields must be at most 80 characters';
  END IF;

  IF p_services IS NOT NULL THEN
    SELECT COALESCE(array_agg(DISTINCT service ORDER BY service), '{}'::text[]) INTO v_services
    FROM unnest(p_services) AS service;

    IF NOT private.is_admin() THEN
      SELECT staff.services INTO v_current
      FROM public."Staff" AS staff
      WHERE staff.id = v_staff;
      v_current := COALESCE(v_current, '{}'::text[]);
      -- Same set of trades (order and duplicates do not matter) is a no-op.
      IF NOT (v_services <@ v_current AND v_current <@ v_services) THEN
        RAISE EXCEPTION 'Trades are set by the office' USING ERRCODE = '42501';
      END IF;
    END IF;
  END IF;

  UPDATE public."Staff" AS staff
  SET first_name = COALESCE(v_first, staff.first_name),
      last_name = COALESCE(v_last, staff.last_name),
      company_name = CASE WHEN p_company_name IS NULL THEN staff.company_name
                          ELSE NULLIF(btrim(p_company_name), '') END,
      phone = CASE WHEN p_phone IS NULL THEN staff.phone
                   ELSE NULLIF(btrim(p_phone), '') END,
      services = CASE WHEN p_services IS NULL OR NOT private.is_admin() THEN staff.services ELSE v_services END
  WHERE staff.id = v_staff
  RETURNING * INTO v_row;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Staff % not found', v_staff;
  END IF;

  RETURN v_row;
END;
$function$;

COMMENT ON FUNCTION public.update_staff_profile(text, text, text, text, text[]) IS
  'Staff login edits own name, company and phone. Services (trades) are office-set: a non-admin passing a different list gets 42501 ''Trades are set by the office''.';

REVOKE ALL ON FUNCTION public.update_staff_profile(text, text, text, text, text[]) FROM public, anon;
GRANT EXECUTE ON FUNCTION public.update_staff_profile(text, text, text, text, text[]) TO authenticated, service_role;
