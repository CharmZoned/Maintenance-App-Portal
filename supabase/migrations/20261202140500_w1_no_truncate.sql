-- Wave 1 review fixes (minors 3 and 10): TRUNCATE cannot bypass the v2 row
-- guards, and a note on the history-keeping foreign keys.
--
-- Minor 3. TRUNCATE fires no row triggers, so it would empty the append-only
-- and immutable v2 tables without tripping any guard. On the nine v2 tables
-- and MaintenanceWorkflowEvents:
--   * TRUNCATE is revoked from anon, authenticated and service_role (the API
--     roles; service_role kept it through GRANT ALL);
--   * a BEFORE TRUNCATE statement trigger raises 42501 unless the caller is a
--     superuser or a member of the table's owner role. That leaves the
--     database owner's whole-database resets working (the emulator's reset and
--     scripts/staging/database.ts resetDatabase, which truncate everything in
--     public and private) and refuses everyone else, even if a grant comes back.
--
-- Minor 10 (no schema change). staff_id on MaintenanceJobOffers,
-- MaintenanceChangeOrders and MaintenanceVisits, landlord_id on
-- LandlordApprovals and receipt_photo_id on MaintenancePriceLines are foreign
-- keys with the default NO ACTION: a Staff, Landlords or photo row that v2
-- history points at cannot be deleted (23503). This is deliberate — keeping the
-- negotiation, approval and receipt history beats silently deleting it or
-- rewriting immutable rows with ON DELETE SET NULL. Retire such a worker or
-- landlord instead of deleting them. (tests/requirements/w1-schema.test.ts
-- documents the behaviour.)

CREATE OR REPLACE FUNCTION private.w1_deny_truncate()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path TO ''
AS $function$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_roles AS r WHERE r.rolname = current_user AND r.rolsuper
  ) AND NOT pg_catalog.pg_has_role(
    current_user,
    (SELECT c.relowner FROM pg_catalog.pg_class AS c WHERE c.oid = TG_RELID),
    'MEMBER'
  ) THEN
    RAISE EXCEPTION '% keeps the audit trail and cannot be truncated', TG_TABLE_NAME
      USING ERRCODE = '42501', HINT = 'IMMUTABLE';
  END IF;
  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION private.w1_deny_truncate() IS
  'BEFORE TRUNCATE on the v2 tables: refuses anyone but a superuser or the table owner (whole-database resets).';

REVOKE ALL ON FUNCTION private.w1_deny_truncate() FROM public, anon, authenticated;

DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'MarkupRules', 'MaintenancePriceVersions', 'MaintenancePriceLines', 'MaintenanceJobOffers',
    'MaintenanceOfferEvents', 'LandlordApprovals', 'MaintenanceChangeOrders', 'MaintenanceVisits',
    'MaintenanceRequestWorkflow', 'MaintenanceWorkflowEvents'
  ] LOOP
    EXECUTE format('REVOKE TRUNCATE ON TABLE public.%I FROM anon, authenticated, service_role', t);
    EXECUTE format('DROP TRIGGER IF EXISTS w1_deny_truncate ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER w1_deny_truncate BEFORE TRUNCATE ON public.%I '
      'FOR EACH STATEMENT EXECUTE FUNCTION private.w1_deny_truncate()',
      t
    );
  END LOOP;
END;
$$;
