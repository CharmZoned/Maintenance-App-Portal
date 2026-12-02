-- Admin assignment on the legacy workflow requires a recorded worker price.
-- A zero-dollar worker price counts as recorded. Existing assignees can be
-- rescheduled and released. The v2 workflow uses its price-version backstop.

CREATE FUNCTION private.require_worker_price_for_assignment()
RETURNS trigger
LANGUAGE plpgsql
SET search_path TO ''
AS $function$
BEGIN
  IF (TG_OP = 'UPDATE' AND NEW.assigned_staff_id IS NOT DISTINCT FROM OLD.assigned_staff_id)
    OR NOT private.is_admin() THEN
    RETURN NEW;
  END IF;

  -- Keep the price row from being deleted while the assignment commits.
  PERFORM 1
  FROM public."MaintenanceRequestWorkerPrices" AS price
  WHERE price.maintenance_request_id = NEW.id
  FOR KEY SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Add a worker price before assigning this request.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.require_worker_price_for_assignment() FROM PUBLIC, anon, authenticated;

-- Check after workflow initialization has determined the request's version.
CREATE TRIGGER maintenance_requests_require_worker_price
  AFTER INSERT OR UPDATE OF assigned_staff_id ON public."MaintenanceRequests"
  FOR EACH ROW
  WHEN (NEW.workflow_version = 1 AND NEW.assigned_staff_id IS NOT NULL)
  EXECUTE FUNCTION private.require_worker_price_for_assignment();
