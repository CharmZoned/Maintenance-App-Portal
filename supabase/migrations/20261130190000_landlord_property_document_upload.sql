-- LP-B2: Landlord property-document upload/share (D2 = yes).
-- Mirrors LD-30 tenant self-upload: SECURITY DEFINER metadata insert, then
-- storage INSERT bound to the uploader's own row. Visibility is landlord or
-- tenant on owned properties only — never staff. Landlords may DELETE their
-- own metadata rows (rollback after a failed storage upload); they still
-- cannot change visibility or delete anyone else's files.

CREATE OR REPLACE FUNCTION private.protect_property_document_visibility()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_admin boolean;
BEGIN
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  v_admin := private.is_admin();

  IF TG_OP = 'INSERT' THEN
    IF v_admin OR coalesce(auth.jwt() ->> 'role', '') = 'service_role' THEN
      RETURN NEW;
    END IF;

    -- Tenant self-serve upload: visibility must stay tenant-scoped to own unit.
    IF private.current_role() = 'tenant'::public.app_role
       AND NEW.visibility = 'tenant'
       AND NEW.property_id IS NOT DISTINCT FROM private.current_tenant_property_id()
       AND NEW.unit_id IS NOT DISTINCT FROM private.current_tenant_unit_id()
    THEN
      RETURN NEW;
    END IF;

    -- Landlord self-serve share: landlord- or tenant-visible on owned property.
    IF private.current_role() = 'landlord'::public.app_role THEN
      IF NEW.visibility = ANY (ARRAY['landlord'::text, 'tenant'::text])
         AND EXISTS (
           SELECT 1
           FROM public."Properties" AS p
           WHERE p.id = NEW.property_id
             AND p.landlord_id = private.current_landlord_id()
         )
      THEN
        RETURN NEW;
      END IF;
      -- Do not fall through to the staff INSERT exception (landlords never set staff).
      RAISE EXCEPTION 'Landlords may share as landlord or tenant visibility only';
    END IF;

    IF NEW.visibility IS DISTINCT FROM 'staff' THEN
      RAISE EXCEPTION 'Only admins can set document visibility';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.visibility IS DISTINCT FROM OLD.visibility AND NOT v_admin THEN
    RAISE EXCEPTION 'Only admins can change document visibility';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.submit_landlord_property_document(
  p_property_id bigint,
  p_title text,
  p_file_name text,
  p_storage_path text,
  p_visibility text,
  p_unit_id bigint DEFAULT NULL,
  p_category text DEFAULT 'other',
  p_content_type text DEFAULT NULL,
  p_byte_size bigint DEFAULT NULL,
  p_notes text DEFAULT NULL
)
RETURNS public."PropertyDocuments"
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_landlord_id bigint;
  v_category text;
  v_title text;
  v_file text;
  v_path text;
  v_visibility text;
  doc public."PropertyDocuments";
BEGIN
  v_landlord_id := private.current_landlord_id();
  IF v_landlord_id IS NULL OR private.current_role() IS DISTINCT FROM 'landlord'::public.app_role THEN
    RAISE EXCEPTION 'Only approved landlords can share documents'
      USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public."Properties" AS p
    WHERE p.id = p_property_id
      AND p.landlord_id = v_landlord_id
  ) THEN
    RAISE EXCEPTION 'Landlord does not own property %', p_property_id
      USING ERRCODE = '42501';
  END IF;

  v_visibility := lower(trim(coalesce(p_visibility, '')));
  IF v_visibility NOT IN ('landlord', 'tenant') THEN
    RAISE EXCEPTION 'Landlords may share as landlord or tenant visibility only';
  END IF;

  IF p_unit_id IS NOT NULL AND NOT EXISTS (
    SELECT 1
    FROM public."Units" AS u
    WHERE u.id = p_unit_id
      AND u.property_id = p_property_id
  ) THEN
    RAISE EXCEPTION 'Unit % does not belong to property %', p_unit_id, p_property_id;
  END IF;

  v_title := nullif(trim(coalesce(p_title, '')), '');
  v_file := nullif(trim(coalesce(p_file_name, '')), '');
  v_path := nullif(trim(coalesce(p_storage_path, '')), '');
  IF v_title IS NULL OR v_file IS NULL OR v_path IS NULL THEN
    RAISE EXCEPTION 'title, file_name, and storage_path are required';
  END IF;

  v_category := lower(trim(coalesce(p_category, 'other')));
  IF v_category NOT IN ('lease', 'addendum', 'notice', 'other') THEN
    RAISE EXCEPTION 'Invalid document category %', v_category;
  END IF;

  IF v_path !~ ('^' || p_property_id::text || '/[^/]+$')
     AND (
       p_unit_id IS NULL
       OR v_path !~ ('^' || p_property_id::text || '/' || p_unit_id::text || '/[^/]+$')
     )
  THEN
    RAISE EXCEPTION 'storage_path must be {property_id}/{filename} for property %', p_property_id;
  END IF;

  INSERT INTO public."PropertyDocuments" (
    property_id,
    unit_id,
    title,
    file_name,
    content_type,
    byte_size,
    storage_path,
    visibility,
    category,
    uploaded_by_user_id,
    uploaded_by_role,
    notes,
    is_test_data
  ) VALUES (
    p_property_id,
    p_unit_id,
    v_title,
    v_file,
    p_content_type,
    p_byte_size,
    v_path,
    v_visibility,
    v_category,
    auth.uid(),
    'landlord'::public.app_role,
    nullif(trim(coalesce(p_notes, '')), ''),
    false
  )
  RETURNING * INTO doc;

  RETURN doc;
END;
$function$;

COMMENT ON FUNCTION public.submit_landlord_property_document(bigint, text, text, text, text, bigint, text, text, bigint, text) IS
  'LP-B2: landlord metadata-first document insert; visibility landlord|tenant on owned property/unit.';

REVOKE ALL ON FUNCTION public.submit_landlord_property_document(bigint, text, text, text, text, bigint, text, text, bigint, text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.submit_landlord_property_document(bigint, text, text, text, text, bigint, text, text, bigint, text) FROM anon;
GRANT EXECUTE ON FUNCTION public.submit_landlord_property_document(bigint, text, text, text, text, bigint, text, text, bigint, text) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_landlord_property_document(bigint, text, text, text, text, bigint, text, text, bigint, text) TO service_role;

-- Own-row delete for landlords (storage-failure rollback; not for admin/tenant docs).
DROP POLICY IF EXISTS property_documents_delete_own_landlord ON public."PropertyDocuments";
CREATE POLICY property_documents_delete_own_landlord
  ON public."PropertyDocuments"
  FOR DELETE
  TO authenticated
  USING (
    private.current_role() = 'landlord'::public.app_role
    AND uploaded_by_user_id = (SELECT auth.uid())
    AND uploaded_by_role IS NOT DISTINCT FROM 'landlord'::public.app_role
    AND EXISTS (
      SELECT 1
      FROM public."Properties" AS p
      WHERE p.id = property_id
        AND p.landlord_id = private.current_landlord_id()
    )
  );

-- Storage: allow landlord upload when metadata row already exists and was uploaded by them.
DROP POLICY IF EXISTS property_documents_storage_insert ON storage.objects;
CREATE POLICY property_documents_storage_insert
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'property-documents'
    AND (
      name ~ '^[0-9]+/[^/]+$'
      OR name ~ '^[0-9]+/[0-9]+/[^/]+$'
    )
    AND EXISTS (
      SELECT 1
      FROM public."PropertyDocuments" AS doc
      WHERE doc.storage_path = name
        AND (
          private.can_manage_property_documents()
          OR (
            private.current_role() = 'tenant'::public.app_role
            AND doc.uploaded_by_user_id = (SELECT auth.uid())
            AND doc.visibility = 'tenant'
            AND private.can_select_property_document(
              doc.property_id,
              doc.unit_id,
              doc.visibility,
              doc.uploaded_by_tenant_id
            )
          )
          OR (
            private.current_role() = 'landlord'::public.app_role
            AND doc.uploaded_by_user_id = (SELECT auth.uid())
            AND doc.uploaded_by_role IS NOT DISTINCT FROM 'landlord'::public.app_role
            AND doc.visibility = ANY (ARRAY['landlord'::text, 'tenant'::text])
            AND private.can_select_property_document(
              doc.property_id,
              doc.unit_id,
              doc.visibility,
              doc.uploaded_by_tenant_id
            )
          )
        )
    )
  );

-- Storage DELETE: landlords may remove objects for their own rows (rollback + own delete).
DROP POLICY IF EXISTS property_documents_storage_delete ON storage.objects;
CREATE POLICY property_documents_storage_delete
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'property-documents'
    AND EXISTS (
      SELECT 1
      FROM public."PropertyDocuments" AS doc
      WHERE doc.storage_path = name
        AND (
          private.can_manage_property_documents()
          OR (
            private.current_role() = 'landlord'::public.app_role
            AND doc.uploaded_by_user_id = (SELECT auth.uid())
            AND doc.uploaded_by_role IS NOT DISTINCT FROM 'landlord'::public.app_role
            AND EXISTS (
              SELECT 1
              FROM public."Properties" AS p
              WHERE p.id = doc.property_id
                AND p.landlord_id = private.current_landlord_id()
            )
          )
        )
    )
  );

NOTIFY pgrst, 'reload schema';
