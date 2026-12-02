-- Integration glue: Agent A's capture fanout must be able to execute
-- Agent C's wake helper in the same transaction as a due email/push insert.
-- Additive only. Does not enable live email/push. No secrets.

DO $glue$
DECLARE
  v_owner name;
BEGIN
  IF to_regprocedure('public.notification_wake_dispatch()') IS NULL THEN
    RAISE EXCEPTION 'notification_wake_dispatch() is missing; apply 20261202191000 first';
  END IF;
  IF to_regprocedure('private.notification_fanout(uuid)') IS NULL THEN
    RAISE EXCEPTION 'private.notification_fanout(uuid) is missing; apply 20261202170200 first';
  END IF;

  SELECT pg_get_userbyid(p.proowner) INTO v_owner
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  WHERE n.nspname = 'private'
    AND p.proname = 'notification_fanout'
    AND pg_get_function_identity_arguments(p.oid) = 'uuid';

  IF v_owner IS NOT NULL THEN
    EXECUTE format(
      'GRANT EXECUTE ON FUNCTION public.notification_wake_dispatch() TO %I',
      v_owner
    );
  END IF;
END
$glue$;

REVOKE ALL ON FUNCTION public.notification_wake_dispatch() FROM public, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.notification_wake_dispatch() TO service_role;

COMMENT ON FUNCTION public.notification_wake_dispatch() IS
  'Cron, service_role, and private.notification_fanout: POST dispatch-notifications when Vault secrets exist. No-op in the emulator. Live email/push still require independent env + DB kill switches (default off).';

NOTIFY pgrst, 'reload schema';
