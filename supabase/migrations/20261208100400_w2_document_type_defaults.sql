-- Wave 2 / Agent 4: PropertyDocuments category invoice/report + visibility defaults.
-- lease → tenant; invoice/report → landlord. Maintenance workers cannot SELECT
-- lease, invoice, or report.

ALTER TABLE public."PropertyDocuments"
  DROP CONSTRAINT IF EXISTS property_documents_category_check;

ALTER TABLE public."PropertyDocuments"
  ADD CONSTRAINT property_documents_category_check
  CHECK (category = ANY (ARRAY[
    'lease'::text,
    'addendum'::text,
    'notice'::text,
    'other'::text,
    'invoice'::text,
    'report'::text
  ]));

COMMENT ON COLUMN public."PropertyDocuments".category IS
  'Document category: lease | addendum | notice | other | invoice | report.';

-- Default visibility from category when the insert still has the column default
-- (staff). An explicit non-staff visibility in the same INSERT is kept.
CREATE OR REPLACE FUNCTION private.w2_property_document_category_defaults()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  -- Admin / service inserts: apply category defaults when visibility is still the
  -- column default (staff). Non-admins keep staff (visibility protect).
  IF TG_OP = 'INSERT' AND (auth.uid() IS NULL OR private.is_admin()) THEN
    IF NEW.category = 'lease' AND NEW.visibility = 'staff' THEN
      NEW.visibility := 'tenant';
    ELSIF NEW.category IN ('invoice', 'report') AND NEW.visibility = 'staff' THEN
      NEW.visibility := 'landlord';
    END IF;
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION private.w2_property_document_category_defaults() IS
  'On INSERT: lease defaults visibility to tenant; invoice/report to landlord when visibility is still staff.';

REVOKE ALL ON FUNCTION private.w2_property_document_category_defaults() FROM public, anon, authenticated;

-- Name sorts before trg_property_documents_visibility so defaults apply first.
DROP TRIGGER IF EXISTS trg_w2_property_document_category_defaults ON public."PropertyDocuments";
DROP TRIGGER IF EXISTS trg_a_w2_property_document_category_defaults ON public."PropertyDocuments";
CREATE TRIGGER trg_a_w2_property_document_category_defaults
  BEFORE INSERT ON public."PropertyDocuments"
  FOR EACH ROW
  EXECUTE FUNCTION private.w2_property_document_category_defaults();

-- Workers (maintenance) must not see lease / invoice / report. Admins still see all.
CREATE OR REPLACE FUNCTION private.can_select_property_document(
  p_property_id bigint,
  p_unit_id bigint,
  p_visibility text
)
RETURNS boolean
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_role public.app_role;
BEGIN
  v_role := private.current_role();

  IF private.is_admin() THEN
    RETURN true;
  END IF;

  -- Maintenance workers never read PropertyDocuments (lease/invoice/report and other
  -- property files stay office/landlord/tenant). Category deny is also in the SELECT policy.
  IF v_role = 'maintenance'::public.app_role THEN
    RETURN false;
  END IF;

  IF v_role = 'landlord'::public.app_role
    AND p_visibility = ANY (ARRAY['landlord'::text, 'tenant'::text])
    AND EXISTS (
      SELECT 1
      FROM public."Properties" AS p
      WHERE p.id = p_property_id
        AND p.landlord_id = private.current_landlord_id()
    )
  THEN
    RETURN true;
  END IF;

  IF v_role = 'tenant'::public.app_role
    AND p_visibility = 'tenant'
    AND p_property_id IS NOT DISTINCT FROM private.current_tenant_property_id()
    AND (
      p_unit_id IS NULL
      OR p_unit_id IS NOT DISTINCT FROM private.current_tenant_unit_id()
    )
  THEN
    RETURN true;
  END IF;

  RETURN false;
END;
$function$;

COMMENT ON FUNCTION private.can_select_property_document(bigint, bigint, text) IS
  'Read ACL for PropertyDocuments by visibility + role. Admins see all; maintenance never selects property documents.';

-- Tighten SELECT policy: maintenance cannot read lease/invoice/report even if visibility=staff.
DROP POLICY IF EXISTS property_documents_select ON public."PropertyDocuments";
CREATE POLICY property_documents_select
  ON public."PropertyDocuments"
  FOR SELECT
  TO authenticated
  USING (
    private.can_select_property_document(property_id, unit_id, visibility)
    AND (
      (SELECT private.current_role()) IS DISTINCT FROM 'maintenance'::public.app_role
      OR category NOT IN ('lease', 'invoice', 'report')
    )
  );

-- Extend category allow-lists on tenant/landlord upload RPCs.
CREATE OR REPLACE FUNCTION private.w2_assert_document_category(p_category text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
SET search_path TO ''
AS $function$
DECLARE
  v_category text := lower(trim(coalesce(p_category, 'other')));
BEGIN
  IF v_category NOT IN ('lease', 'addendum', 'notice', 'other', 'invoice', 'report') THEN
    RAISE EXCEPTION 'Invalid document category %', v_category;
  END IF;
  RETURN v_category;
END;
$function$;

REVOKE ALL ON FUNCTION private.w2_assert_document_category(text) FROM public, anon, authenticated;
