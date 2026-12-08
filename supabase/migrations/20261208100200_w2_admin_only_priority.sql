-- Wave 2 / Agent 2: admin-only priority on MaintenanceRequests.
-- Non-admin INSERT is forced to Normal; non-admin UPDATE that changes priority
-- is refused unless lg.mr_flow = 'v2_triage' (admin triage RPC).

CREATE OR REPLACE FUNCTION private.w2_admin_only_priority()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_flow text;
BEGIN
  -- Service role / SQL editor without a JWT: leave alone.
  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  IF private.is_admin() THEN
    RETURN NEW;
  END IF;

  v_flow := current_setting('lg.mr_flow', true);

  IF TG_OP = 'INSERT' THEN
    NEW.priority := 'Normal';
    RETURN NEW;
  END IF;

  -- UPDATE
  IF NEW.priority IS DISTINCT FROM OLD.priority THEN
    IF COALESCE(v_flow, '') = 'v2_triage' THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Only the office can change priority'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION private.w2_admin_only_priority() IS
  'Forces priority=Normal on non-admin INSERT; blocks non-admin priority changes on UPDATE unless lg.mr_flow=v2_triage.';

REVOKE ALL ON FUNCTION private.w2_admin_only_priority() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS trg_w2_admin_only_priority ON public."MaintenanceRequests";
CREATE TRIGGER trg_w2_admin_only_priority
  BEFORE INSERT OR UPDATE OF priority ON public."MaintenanceRequests"
  FOR EACH ROW
  EXECUTE FUNCTION private.w2_admin_only_priority();
