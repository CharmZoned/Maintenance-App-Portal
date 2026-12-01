-- Wave 0 / D6: internal request comments are addressed to one worker.
--
-- The comment SELECT policy (20261113241000) let any maintenance user with
-- access to the request read every non-tenant_visible comment. Access follows
-- the current assignment, so after a reassignment worker B read worker A's
-- whole office thread with the admin (prices, pay, reasons for releasing).
--
-- Now every internal comment carries audience_staff_id, the one worker it is
-- for, fixed when it is written:
--   * written by a maintenance user: that worker (their own staff id);
--   * written by anyone else (the office): the request's assigned worker at
--     that moment (NULL when nobody is assigned: office-only).
-- A BEFORE INSERT trigger sets it, so a client cannot address a comment to
-- someone else. tenant_visible comments always have NULL.
--
-- Read rule (the request must still be readable, as before):
--   * tenant_visible: unchanged;
--   * internal: admin, or the maintenance user whose staff id is audience_staff_id.
-- release_maintenance_request() writes its reason as an internal comment by the
-- releasing worker, so it is addressed to that worker and the office reads it.
--
-- Existing internal rows are backfilled with the same rule (author's staff id
-- when a worker wrote it, else the request's current assignee).

ALTER TABLE public."MaintenanceRequestComments"
  ADD COLUMN IF NOT EXISTS audience_staff_id bigint
    REFERENCES public."Staff"(id) ON DELETE SET NULL;

COMMENT ON COLUMN public."MaintenanceRequestComments".audience_staff_id IS
  'Internal comments only: the one worker who may read it (author if a worker wrote it, else the assignee when written). NULL = office only. Set by trigger.';

CREATE INDEX IF NOT EXISTS maintenance_request_comments_audience_staff_idx
  ON public."MaintenanceRequestComments" (audience_staff_id);

CREATE OR REPLACE FUNCTION private.set_comment_audience_staff()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF NEW.visibility IS DISTINCT FROM 'internal' THEN
    NEW.audience_staff_id := NULL;
    RETURN NEW;
  END IF;

  IF NEW.author_role = 'maintenance'::public.app_role AND NEW.author_staff_id IS NOT NULL THEN
    NEW.audience_staff_id := NEW.author_staff_id;
  ELSE
    SELECT request.assigned_staff_id INTO NEW.audience_staff_id
    FROM public."MaintenanceRequests" AS request
    WHERE request.id = NEW.maintenance_request_id;
  END IF;
  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION private.set_comment_audience_staff() IS
  'BEFORE INSERT on MaintenanceRequestComments: internal -> author worker, else current assignee; tenant_visible -> NULL.';

REVOKE ALL ON FUNCTION private.set_comment_audience_staff() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS maintenance_comments_set_audience ON public."MaintenanceRequestComments";
CREATE TRIGGER maintenance_comments_set_audience
  BEFORE INSERT ON public."MaintenanceRequestComments"
  FOR EACH ROW
  EXECUTE FUNCTION private.set_comment_audience_staff();

-- Backfill: same rule as the trigger.
UPDATE public."MaintenanceRequestComments" AS comment
SET audience_staff_id = CASE
    WHEN comment.author_role = 'maintenance'::public.app_role AND comment.author_staff_id IS NOT NULL
      THEN comment.author_staff_id
    ELSE (
      SELECT request.assigned_staff_id
      FROM public."MaintenanceRequests" AS request
      WHERE request.id = comment.maintenance_request_id
    )
  END
WHERE comment.visibility = 'internal'
  AND comment.audience_staff_id IS NULL;

DROP POLICY IF EXISTS maintenance_comments_select ON public."MaintenanceRequestComments";
CREATE POLICY maintenance_comments_select ON public."MaintenanceRequestComments"
  FOR SELECT
  TO authenticated
  USING (
    (SELECT private.can_select_maintenance_request(maintenance_request_id))
    AND (
      visibility = 'tenant_visible'
      OR (SELECT private.current_role()) = 'admin'::public.app_role
      OR (
        visibility = 'internal'
        AND (SELECT private.current_role()) = 'maintenance'::public.app_role
        AND audience_staff_id = (SELECT private.current_staff_id())
      )
    )
  );
