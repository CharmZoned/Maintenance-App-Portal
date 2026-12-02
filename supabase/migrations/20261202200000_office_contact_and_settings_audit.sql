-- Settings plan (docs/settings-implementation-plan.md) step 1a: office contact
-- singleton and an office-settings audit trail. Additive only: the four
-- settings_admin_* policies on public."Settings" are left exactly as they are,
-- so rent defaults stay admin-only.

-- ── OfficeContact: one row for the deployment's office ─────────────

CREATE TABLE IF NOT EXISTS public."OfficeContact" (
  id boolean PRIMARY KEY DEFAULT true,
  office_phone text NULL,
  office_email text NULL,
  after_hours_phone text NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  updated_by uuid NULL REFERENCES auth.users (id) ON DELETE SET NULL,
  CONSTRAINT office_contact_singleton CHECK (id),
  CONSTRAINT office_contact_office_phone_len
    CHECK (office_phone IS NULL OR char_length(office_phone) <= 40),
  CONSTRAINT office_contact_after_hours_phone_len
    CHECK (after_hours_phone IS NULL OR char_length(after_hours_phone) <= 40),
  CONSTRAINT office_contact_office_email_len
    CHECK (office_email IS NULL OR char_length(office_email) <= 254),
  CONSTRAINT office_contact_office_email_format
    CHECK (office_email IS NULL OR office_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$')
);

COMMENT ON TABLE public."OfficeContact" IS
  'Singleton office contact (phone, email, after-hours phone). Approved accounts read it; writes go through public.admin_update_office_contact only.';

ALTER TABLE public."OfficeContact" ENABLE ROW LEVEL SECURITY;
ALTER TABLE public."OfficeContact" FORCE ROW LEVEL SECURITY;

-- Clients may read, never write: no INSERT / UPDATE / DELETE grants and no DML policies.
REVOKE ALL ON TABLE public."OfficeContact" FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public."OfficeContact" TO authenticated;
GRANT ALL ON TABLE public."OfficeContact" TO service_role;

-- private.current_role() returns a role only for user_roles.account_status =
-- 'approved', so pending, rejected and suspended users read nothing and the
-- app falls back to the VITE_SUPPORT_* values.
DROP POLICY IF EXISTS office_contact_select_approved ON public."OfficeContact";
CREATE POLICY office_contact_select_approved ON public."OfficeContact"
  FOR SELECT TO authenticated
  USING ((SELECT private.current_role()) IS NOT NULL);

-- ── private.office_settings_audit ─────────────────────────────────

CREATE TABLE IF NOT EXISTS private.office_settings_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  changed_at timestamptz NOT NULL DEFAULT now(),
  changed_by uuid NULL,
  area text NOT NULL,
  old_values jsonb NULL,
  new_values jsonb NULL,
  CONSTRAINT office_settings_audit_area CHECK (area IN ('rent_defaults', 'office_contact'))
);

COMMENT ON TABLE private.office_settings_audit IS
  'One row per Office settings save. Written only by public.admin_update_rent_defaults and public.admin_update_office_contact; no client role can read it.';

-- Same convention as the other private tables: no API grants at all.
REVOKE ALL ON TABLE private.office_settings_audit FROM PUBLIC, anon, authenticated;

NOTIFY pgrst, 'reload schema';
