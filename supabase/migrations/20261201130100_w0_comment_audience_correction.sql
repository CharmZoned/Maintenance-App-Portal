-- Wave 0 review fixes M1 + M2: who an internal comment is addressed to.
--
-- M1. The D6 backfill (20261201120500) gave every historical office-written
--     internal comment to the request's CURRENT assignee. After a
--     reassignment that hands worker A's era ("Sam gets $150") to worker B.
--     Rule now, when in doubt office-only (audience_staff_id NULL):
--       * worker-written rows keep their author (unchanged);
--       * an office-written row goes to the current assignee only when it was
--         provably written during that assignee's current hold of the job:
--           - the hold started at T = the latest of accepted_at, the latest
--             status-history move into 'Scheduled' (how the office assigns)
--             and the latest recorded hand-over (M2 below; the function is
--             created before that table, which is fine: plpgsql resolves
--             names when it runs);
--           - the comment is at or after T;
--           - nothing since T suggests a hand-over: no release at/after T, no
--             status-history move to 'Open' after T, and no comment after T
--             by a different worker;
--       * otherwise NULL.
--     private.w0_correct_internal_comment_audience(ids) applies the rule
--     (to every office-written internal row when ids is NULL) so tests can
--     re-run it on rows written the old way.
--
-- M2. An office note written while nobody holds the job (pooled, offered,
--     released, reopened to New) got NULL and never reached the worker who
--     took the job next: gate codes and instructions were lost.
--     Now, when a request gets a worker (assigned_staff_id set to X from NULL
--     or from another worker), office-written internal rows with NULL audience
--     written after the request's latest hand-over are addressed to X.
--     The latest hand-over (the moment a worker stopped holding the job: a
--     release, an unassignment or a reassignment) is kept per request in
--     private.maintenance_request_handovers by an AFTER UPDATE trigger, so a
--     release / reassign cycle never passes worker A's era to worker B:
--     notes from A's era are before the hand-over. A reassignment A -> B
--     records the hand-over first, so nothing from A's era moves.
--     Requests that are unassigned today but show signs of an earlier worker
--     get a hand-over stamped now, so their older NULL rows stay office-only.
--
-- MaintenanceRequestStaffNotes is not changed here (see the W0 review notes):
-- it is a single per-request field the portal does not display today.

-- ── M1: correction ─────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.w0_correct_internal_comment_audience(p_comment_ids bigint[] DEFAULT NULL)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_count integer;
BEGIN
  WITH office_rows AS (
    SELECT comment.id,
           comment.created_at,
           request.id AS request_id,
           request.assigned_staff_id AS assignee,
           request.released_at,
           GREATEST(
             request.accepted_at,
             (
               SELECT max(history.created_at)
               FROM public."MaintenanceRequestStatusHistory" AS history
               WHERE history.maintenance_request_id = request.id
                 AND history.to_status = 'Scheduled'
                 AND history.from_status IS DISTINCT FROM 'Scheduled'
             ),
             (
               SELECT handover.handed_over_at
               FROM private.maintenance_request_handovers AS handover
               WHERE handover.maintenance_request_id = request.id
             )
           ) AS hold_start
    FROM public."MaintenanceRequestComments" AS comment
    JOIN public."MaintenanceRequests" AS request ON request.id = comment.maintenance_request_id
    WHERE comment.visibility = 'internal'
      AND NOT (comment.author_role IS NOT DISTINCT FROM 'maintenance'::public.app_role
               AND comment.author_staff_id IS NOT NULL)
      AND (p_comment_ids IS NULL OR comment.id = ANY (p_comment_ids))
  ),
  decided AS (
    SELECT office_rows.id,
           CASE
             WHEN office_rows.assignee IS NULL OR office_rows.hold_start IS NULL THEN NULL
             WHEN office_rows.created_at <= office_rows.hold_start THEN NULL  -- a tie with the hand-over is not provable: office-only
             WHEN office_rows.released_at IS NOT NULL AND office_rows.released_at >= office_rows.hold_start THEN NULL
             WHEN EXISTS (
               SELECT 1 FROM public."MaintenanceRequestStatusHistory" AS history
               WHERE history.maintenance_request_id = office_rows.request_id
                 AND history.to_status = 'Open'
                 AND history.created_at > office_rows.hold_start
             ) THEN NULL
             WHEN EXISTS (
               SELECT 1 FROM public."MaintenanceRequestComments" AS other
               WHERE other.maintenance_request_id = office_rows.request_id
                 AND other.author_role = 'maintenance'::public.app_role
                 AND other.author_staff_id IS DISTINCT FROM office_rows.assignee
                 AND other.created_at >= office_rows.hold_start
             ) THEN NULL
             ELSE office_rows.assignee
           END AS audience
    FROM office_rows
  )
  UPDATE public."MaintenanceRequestComments" AS comment
  SET audience_staff_id = decided.audience
  FROM decided
  WHERE comment.id = decided.id
    AND comment.audience_staff_id IS DISTINCT FROM decided.audience;

  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END;
$function$;

COMMENT ON FUNCTION private.w0_correct_internal_comment_audience(bigint[]) IS
  'Re-derives audience_staff_id for office-written internal comments: the current assignee only when provably written during their current hold, else NULL (office only). NULL argument = all such rows.';

REVOKE ALL ON FUNCTION private.w0_correct_internal_comment_audience(bigint[]) FROM public, anon, authenticated;

-- ── M2: hand-overs and stamping the next worker ────────────────────

CREATE TABLE IF NOT EXISTS private.maintenance_request_handovers (
  maintenance_request_id bigint PRIMARY KEY
    REFERENCES public."MaintenanceRequests"(id) ON DELETE CASCADE,
  handed_over_at timestamptz NOT NULL
);

COMMENT ON TABLE private.maintenance_request_handovers IS
  'Latest moment a worker stopped holding each request (release, unassignment, reassignment). Office notes written before it never reach the next worker. No API access.';

REVOKE ALL ON private.maintenance_request_handovers FROM public, anon, authenticated;
GRANT ALL ON private.maintenance_request_handovers TO service_role;

CREATE OR REPLACE FUNCTION private.track_request_assignment()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_since timestamptz;
BEGIN
  IF NEW.assigned_staff_id IS NOT DISTINCT FROM OLD.assigned_staff_id THEN
    RETURN NULL;
  END IF;

  IF OLD.assigned_staff_id IS NOT NULL THEN
    INSERT INTO private.maintenance_request_handovers (maintenance_request_id, handed_over_at)
    VALUES (NEW.id, now())
    ON CONFLICT (maintenance_request_id) DO UPDATE SET handed_over_at = EXCLUDED.handed_over_at;
  END IF;

  IF NEW.assigned_staff_id IS NOT NULL THEN
    SELECT handed_over_at INTO v_since
    FROM private.maintenance_request_handovers
    WHERE maintenance_request_id = NEW.id;

    UPDATE public."MaintenanceRequestComments" AS comment
    SET audience_staff_id = NEW.assigned_staff_id
    WHERE comment.maintenance_request_id = NEW.id
      AND comment.visibility = 'internal'
      AND comment.audience_staff_id IS NULL
      AND NOT (comment.author_role IS NOT DISTINCT FROM 'maintenance'::public.app_role
               AND comment.author_staff_id IS NOT NULL)
      AND comment.created_at > COALESCE(v_since, '-infinity'::timestamptz);
  END IF;

  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION private.track_request_assignment() IS
  'AFTER UPDATE OF assigned_staff_id: records hand-overs, and addresses office notes written since the last hand-over (while unassigned) to the new worker.';

REVOKE ALL ON FUNCTION private.track_request_assignment() FROM public, anon, authenticated;

DROP TRIGGER IF EXISTS maintenance_requests_track_assignment ON public."MaintenanceRequests";
CREATE TRIGGER maintenance_requests_track_assignment
  AFTER UPDATE OF assigned_staff_id ON public."MaintenanceRequests"
  FOR EACH ROW
  EXECUTE FUNCTION private.track_request_assignment();

-- ── Apply to existing data ─────────────────────────────────────────

SELECT private.w0_correct_internal_comment_audience(NULL);

-- Unassigned today but held by a worker before: older notes stay office-only.
INSERT INTO private.maintenance_request_handovers (maintenance_request_id, handed_over_at)
SELECT request.id, now()
FROM public."MaintenanceRequests" AS request
WHERE request.assigned_staff_id IS NULL
  AND (
    request.released_at IS NOT NULL
    OR request.accepted_at IS NOT NULL
    OR EXISTS (
      SELECT 1 FROM public."MaintenanceRequestStatusHistory" AS history
      WHERE history.maintenance_request_id = request.id
        AND history.to_status IN ('Scheduled', 'In Progress', 'On Hold', 'Closed')
    )
    OR EXISTS (
      SELECT 1 FROM public."MaintenanceRequestComments" AS comment
      WHERE comment.maintenance_request_id = request.id
        AND comment.author_role = 'maintenance'::public.app_role
    )
  )
ON CONFLICT (maintenance_request_id) DO NOTHING;
