-- Wave 1 review fix (minor 2): price lines are written only in the transaction
-- that created their version.
--
-- 20261202100200 let a line be added to any draft / proposed / legacy version
-- later; the deferred totals check refused non-zero amounts, but a 0¢ line (or
-- a relabelled one) could still be appended to a version that had already been
-- offered. Chosen rule (of "same transaction" or "draft only"): SAME
-- TRANSACTION. Every INSERT into MaintenancePriceVersions records the new id
-- in a transaction-local setting (private.w1_open_price_versions); a line is
-- accepted only for a version id recorded there and still in draft / proposed /
-- legacy. Any later transaction, for any role, is refused (42501, IMMUTABLE).
--
-- A transaction-local setting rather than comparing xmin with txid_current():
-- it also holds when the version and its lines are written inside a plpgsql
-- EXCEPTION block (a subtransaction has its own xid), and a rolled-back
-- subtransaction takes its registration with it. private.create_price_version
-- writes both in one call, so Wave 2 RPCs need do nothing special.

CREATE OR REPLACE FUNCTION private.price_version_register_open()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  PERFORM set_config(
    'private.w1_open_price_versions',
    COALESCE(NULLIF(current_setting('private.w1_open_price_versions', true), ''), ',') || NEW.id || ',',
    true
  );
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.price_version_register_open() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS price_versions_register_open ON public."MaintenancePriceVersions";
CREATE TRIGGER price_versions_register_open
  AFTER INSERT ON public."MaintenancePriceVersions"
  FOR EACH ROW EXECUTE FUNCTION private.price_version_register_open();

CREATE OR REPLACE FUNCTION private.price_line_version_open()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF position(
    ',' || NEW.version_id || ','
    IN COALESCE(current_setting('private.w1_open_price_versions', true), '')
  ) = 0 THEN
    RAISE EXCEPTION 'Lines are written together with their price version, in the same transaction'
      USING ERRCODE = '42501', HINT = 'IMMUTABLE';
  END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public."MaintenancePriceVersions" AS version
    WHERE version.id = NEW.version_id
      AND version.status IN ('draft', 'proposed', 'legacy')
  ) THEN
    RAISE EXCEPTION 'Lines cannot be added to a decided price version'
      USING ERRCODE = '42501', HINT = 'IMMUTABLE';
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION private.price_line_version_open() IS
  'BEFORE INSERT on MaintenancePriceLines: only for a version inserted earlier in the same transaction (private.w1_open_price_versions) and still draft/proposed/legacy.';

REVOKE ALL ON FUNCTION private.price_line_version_open() FROM public, anon, authenticated;
