-- W2 reconcile with staging #123 and #127 (and pr-wave1 297fedc, which renumbered the
-- W1 migrations to 202612021300xx / 202612021400xx). Last W2 migration.
--
-- 1. protect_maintenance_request / check_mr_v2_locks: the latest W2 bodies
--    (20261203110000) plus what 20261202140600_w1_reconcile_staging_123_protect added
--    to the W1 body and W2 would otherwise drop:
--      * #123: AND NEW.property_id IS NOT DISTINCT FROM OLD.property_id on the four
--        legacy RPC flows (accept, release, tenant_fix, tenant_reopen);
--      * #127: submitted_by_landlord_id in the v2 lock (check_mr_v2_locks) and in the
--        non-admin field lock.
--    Diff vs 20261203110000: exactly those lines.
-- 2. maintenance_requests_select: the final W0 body (20261202120100, with #127's unit
--    tenant branch for landlord-filed requests) plus W2's offer-preview branch
--    (20261203100000 re-created it from the pre-#127 body). The photo select policies
--    W2 re-created read can_select_maintenance_request, so they follow #127 already;
--    W2 never re-creates the photo DELETE policies (W0's freeze stays).
-- 3. One request link on OfficeMessages. #127 added OfficeMessages.request_id; W2 had
--    added maintenance_request_id. W2 adopts request_id: links are copied over, the W2
--    column dropped, v2_post_office (from 20261203100100) writes request_id, and
--    office_messages_insert is #127's policy (20261202120000) with W2's
--    can_link_office_message as one more allowed case (the union of both).

-- ── 1. Request guard ───────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.check_mr_v2_locks(
  p_old public."MaintenanceRequests",
  p_new public."MaintenanceRequests",
  p_flow text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  -- W1 review (minor 1): workflow_version never changes after insert, except
  -- a v1 request being adopted onto v2 by the one adoption flow (plan §10
  -- mr_v2_adopt). A v2 request is never demoted.
  IF p_new.workflow_version IS DISTINCT FROM p_old.workflow_version
    AND NOT (p_old.workflow_version = 1 AND p_new.workflow_version = 2 AND p_flow = 'v2_adopt')
  THEN
    RAISE EXCEPTION 'The workflow version of a request cannot change'
      USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
  END IF;

  -- W1 (plan §3 rule 8): v2 workflow columns, and the operational columns of a
  -- v2 request, change only inside an allowlisted v2 workflow RPC (see
  -- private.is_mr_v2_flow / private.set_mr_v2_flow). Checked before every early
  -- return, so it binds authenticated admins and normal service_role / SQL
  -- statements too (a superuser can still disable triggers or call
  -- set_config explicitly in an administrative session). Legacy (v1) rows only
  -- lose direct writes to the new columns, which no legacy path ever makes.
  IF NOT private.is_mr_v2_flow(p_flow) THEN
    IF p_new.workflow_version IS DISTINCT FROM p_old.workflow_version
      OR p_new.work_stage IS DISTINCT FROM p_old.work_stage
      OR p_new.hold_kind IS DISTINCT FROM p_old.hold_kind
      OR p_new.cancel_code IS DISTINCT FROM p_old.cancel_code
      OR p_new.admin_closed_at IS DISTINCT FROM p_old.admin_closed_at
      OR p_new.admin_closed_by IS DISTINCT FROM p_old.admin_closed_by
      OR p_new.cancelled_at IS DISTINCT FROM p_old.cancelled_at
      OR p_new.row_version IS DISTINCT FROM p_old.row_version
    THEN
      RAISE EXCEPTION 'Workflow fields change only through the workflow actions'
        USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
    END IF;

    IF p_old.workflow_version = 2 AND (
      p_new.status IS DISTINCT FROM p_old.status
      -- W1 review M2: trade, place and tenant decide who approves and pays.
      OR p_new.category IS DISTINCT FROM p_old.category
      OR p_new.unit_id IS DISTINCT FROM p_old.unit_id
      OR p_new.property_id IS DISTINCT FROM p_old.property_id
      OR p_new.submitted_by_tenant_id IS DISTINCT FROM p_old.submitted_by_tenant_id
      OR p_new.submitted_by_landlord_id IS DISTINCT FROM p_old.submitted_by_landlord_id
      OR p_new.assigned_staff_id IS DISTINCT FROM p_old.assigned_staff_id
      OR p_new.scheduled_for IS DISTINCT FROM p_old.scheduled_for
      OR p_new.scheduled_end_at IS DISTINCT FROM p_old.scheduled_end_at
      OR p_new.started_at IS DISTINCT FROM p_old.started_at
      OR p_new.closed_at IS DISTINCT FROM p_old.closed_at
      OR p_new.hold_reason IS DISTINCT FROM p_old.hold_reason
      OR p_new.next_follow_up_date IS DISTINCT FROM p_old.next_follow_up_date
      OR p_new.resolution_notes IS DISTINCT FROM p_old.resolution_notes
      OR p_new.offered_at IS DISTINCT FROM p_old.offered_at
      OR p_new.offered_by_user_id IS DISTINCT FROM p_old.offered_by_user_id
      OR p_new.accepted_at IS DISTINCT FROM p_old.accepted_at
      OR p_new.released_at IS DISTINCT FROM p_old.released_at
      OR p_new.released_by_staff_id IS DISTINCT FROM p_old.released_by_staff_id
    ) THEN
      RAISE EXCEPTION 'This request is on the new workflow; change its status, trade, place, tenant, assignment and schedule through the workflow actions'
        USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
    END IF;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION private.protect_maintenance_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_role public.app_role;
  v_flow text;
  v_photo_since timestamptz;
  v_allowed text[];
  v_bad text;
BEGIN
  v_flow := current_setting('lg.mr_flow', true);

  -- Enforce workflow_version immutability and v2 column locks before any
  -- early return. Only exact allowlisted flows (private.is_mr_v2_flow) pass.
  PERFORM private.check_mr_v2_locks(OLD, NEW, v_flow);

  -- W2 (contract §0, plan §3 rule 9): the Wave 2 workflow RPCs each set one of
  -- these flows. A flow may change only its own columns, for every caller
  -- (admins and normal service_role / SQL statements included). A non-admin
  -- caller passes only through the flows its role uses, on a request it is a
  -- party to, and then skips the legacy non-admin rules below: the RPC has
  -- applied the v2 rules itself. row_version is bumped afterwards by zz_mr_row_version.
  IF v_flow IN (
    'v2_offer', 'v2_accept', 'v2_schedule', 'v2_start', 'v2_hold', 'v2_resume', 'v2_complete',
    'v2_close', 'v2_reopen', 'v2_cancel', 'v2_reassign', 'v2_emergency', 'v2_info'
  ) THEN
    IF OLD.workflow_version IS DISTINCT FROM 2 THEN
      RAISE EXCEPTION 'Only a request on the new workflow moves through the workflow actions'
        USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
    END IF;

    IF auth.uid() IS NOT NULL THEN
      v_role := private.current_role();
    END IF;

    v_allowed := private.v2_flow_columns(
      v_flow,
      CASE WHEN auth.uid() IS NULL THEN 'admin' ELSE v_role::text END
    );
    IF v_allowed IS NULL THEN
      RAISE EXCEPTION 'This account cannot take this workflow step'
        USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
    END IF;

    SELECT string_agg(n.key, ', ' ORDER BY n.key)
    INTO v_bad
    FROM jsonb_each(to_jsonb(NEW)) AS n
    WHERE n.value IS DISTINCT FROM (to_jsonb(OLD) -> n.key)
      AND NOT (n.key = ANY (v_allowed));
    IF v_bad IS NOT NULL THEN
      RAISE EXCEPTION 'This workflow step cannot change %', v_bad
        USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
    END IF;

    IF auth.uid() IS NOT NULL AND v_role IS DISTINCT FROM 'admin'::public.app_role THEN
      IF v_role = 'maintenance'::public.app_role THEN
        IF v_flow IN ('v2_start', 'v2_hold', 'v2_resume', 'v2_complete') THEN
          IF OLD.assigned_staff_id IS DISTINCT FROM private.current_staff_id() THEN
            RAISE EXCEPTION 'This job is not assigned to you' USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
          END IF;
        ELSIF v_flow = 'v2_accept'
          AND NEW.assigned_staff_id IS DISTINCT FROM OLD.assigned_staff_id
          AND NOT (
            OLD.assigned_staff_id IS NULL
            AND NEW.assigned_staff_id = private.current_staff_id()
            AND OLD.work_stage = 'reviewing'
            AND NEW.work_stage = 'authorized'
          )
        THEN
          RAISE EXCEPTION 'A worker can only take a job offered to them' USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
        ELSIF NOT (
          OLD.assigned_staff_id IS NOT DISTINCT FROM private.current_staff_id()
          OR EXISTS (
            SELECT 1 FROM public."MaintenanceJobOffers" AS offer
            WHERE offer.request_id = OLD.id
              AND offer.staff_id = private.current_staff_id()
              AND offer.status IN ('open', 'countered', 'info_requested', 'accepted')
          )
        ) THEN
          RAISE EXCEPTION 'This job is not offered to you' USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
        END IF;
      ELSIF v_role = 'landlord'::public.app_role THEN
        IF NOT private.landlord_owns_request_location(OLD.unit_id, OLD.property_id) THEN
          RAISE EXCEPTION 'This request is not on your property' USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
        END IF;
      ELSIF v_role = 'tenant'::public.app_role THEN
        IF OLD.submitted_by_tenant_id IS DISTINCT FROM private.current_tenant_id() THEN
          RAISE EXCEPTION 'Only the tenant who reported the request can do this' USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
        END IF;
        IF v_flow = 'v2_cancel' AND (
          OLD.work_stage NOT IN ('submitted', 'reviewing')
          OR NEW.cancel_code IS DISTINCT FROM 'tenant_withdrew'
        ) THEN
          RAISE EXCEPTION 'A tenant can withdraw a request only before work is arranged'
            USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
        END IF;
        IF v_flow = 'v2_reopen' AND OLD.work_stage NOT IN ('work_completed', 'closed') THEN
          RAISE EXCEPTION 'Only a completed request can be reopened' USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
        END IF;
      END IF;
      RETURN NEW;
    END IF;
  END IF;

  IF auth.uid() IS NULL THEN
    RETURN NEW;
  END IF;

  v_role := private.current_role();

  IF v_role = 'admin'::public.app_role THEN
    RETURN NEW;
  END IF;

  -- accept_maintenance_request(): claim a pooled job for the calling worker.
  IF v_flow = 'accept'
    AND v_role = 'maintenance'::public.app_role
    AND OLD.status = 'Open'
    AND OLD.offered_at IS NOT NULL
    AND OLD.assigned_staff_id IS NULL
    AND NEW.assigned_staff_id = private.current_staff_id()
    AND NEW.status = 'Scheduled'
    AND NEW.scheduled_for IS NOT DISTINCT FROM OLD.scheduled_for
    AND NEW.property_id IS NOT DISTINCT FROM OLD.property_id
  THEN
    RETURN NEW;
  END IF;

  -- release_maintenance_request(): the assigned worker hands the job back.
  IF v_flow = 'release'
    AND v_role = 'maintenance'::public.app_role
    AND OLD.assigned_staff_id = private.current_staff_id()
    AND OLD.status <> 'Closed'
    AND NEW.assigned_staff_id IS NULL
    AND NEW.status = 'Open'
    AND NEW.offered_at IS NULL
    AND NEW.scheduled_for IS NOT DISTINCT FROM OLD.scheduled_for
    AND NEW.property_id IS NOT DISTINCT FROM OLD.property_id
  THEN
    RETURN NEW;
  END IF;

  -- confirm_maintenance_request_fixed(): the reporting tenant answers.
  IF v_flow = 'tenant_fix'
    AND v_role = 'tenant'::public.app_role
    AND OLD.submitted_by_tenant_id = private.current_tenant_id()
    AND OLD.status = 'Closed'
    AND NEW.status = 'Closed'
    AND NEW.assigned_staff_id IS NOT DISTINCT FROM OLD.assigned_staff_id
    AND NEW.scheduled_for IS NOT DISTINCT FROM OLD.scheduled_for
    AND NEW.offered_at IS NOT DISTINCT FROM OLD.offered_at
    AND NEW.property_id IS NOT DISTINCT FROM OLD.property_id
  THEN
    RETURN NEW;
  END IF;

  -- reopen_maintenance_request_not_fixed(): the reporting tenant reopens a
  -- completed request. Only the status (and closed_at) moves; it goes back to
  -- the same worker and date, or to New when nobody is assigned.
  IF v_flow = 'tenant_reopen'
    AND v_role = 'tenant'::public.app_role
    AND OLD.submitted_by_tenant_id = private.current_tenant_id()
    AND OLD.status = 'Closed'
    -- (Parenthesised: an IF condition otherwise ends at the CASE's THEN.)
    AND NEW.status = (CASE
      WHEN OLD.assigned_staff_id IS NOT NULL AND OLD.scheduled_for IS NOT NULL THEN 'Scheduled'
      ELSE 'Open'
    END)
    AND NEW.closed_at IS NULL
    AND NEW.assigned_staff_id IS NOT DISTINCT FROM OLD.assigned_staff_id
    AND NEW.scheduled_for IS NOT DISTINCT FROM OLD.scheduled_for
    AND NEW.offered_at IS NOT DISTINCT FROM OLD.offered_at
    AND NEW.accepted_at IS NOT DISTINCT FROM OLD.accepted_at
    AND NEW.released_at IS NOT DISTINCT FROM OLD.released_at
    AND NEW.title IS NOT DISTINCT FROM OLD.title
    AND NEW.description IS NOT DISTINCT FROM OLD.description
    AND NEW.resolution_notes IS NOT DISTINCT FROM OLD.resolution_notes
    AND NEW.property_id IS NOT DISTINCT FROM OLD.property_id
  THEN
    RETURN NEW;
  END IF;

  -- W0 (D3b): a completed request is frozen for everyone but admins and the
  -- tenant flows above. Compared as jsonb so every column counts, including
  -- ones added later.
  IF OLD.status = 'Closed' AND to_jsonb(NEW) IS DISTINCT FROM to_jsonb(OLD) THEN
    RAISE EXCEPTION 'This request is completed. Only the office can reopen or change it'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
    OR NEW.request_number IS DISTINCT FROM OLD.request_number
    OR NEW.unit_id IS DISTINCT FROM OLD.unit_id
    OR NEW.property_id IS DISTINCT FROM OLD.property_id
    OR NEW.submitted_by_tenant_id IS DISTINCT FROM OLD.submitted_by_tenant_id
    OR NEW.submitted_by_landlord_id IS DISTINCT FROM OLD.submitted_by_landlord_id
    OR NEW.title IS DISTINCT FROM OLD.title
    OR NEW.description IS DISTINCT FROM OLD.description
    OR NEW.category IS DISTINCT FROM OLD.category
    OR NEW.priority IS DISTINCT FROM OLD.priority
    OR NEW.vendor_id IS DISTINCT FROM OLD.vendor_id
    OR NEW.created_at IS DISTINCT FROM OLD.created_at
    OR NEW.is_test_data IS DISTINCT FROM OLD.is_test_data
    OR NEW.location IS DISTINCT FROM OLD.location
    OR NEW.permission_to_enter IS DISTINCT FROM OLD.permission_to_enter
    OR NEW.client_submission_id IS DISTINCT FROM OLD.client_submission_id
  THEN
    RAISE EXCEPTION 'These request fields cannot be changed from this account';
  END IF;

  IF v_role = 'maintenance'::public.app_role
    AND NEW.assigned_staff_id IS DISTINCT FROM OLD.assigned_staff_id
  THEN
    RAISE EXCEPTION 'Assigned staff cannot be changed from this account';
  END IF;

  IF NEW.offered_at IS DISTINCT FROM OLD.offered_at
    OR NEW.offered_by_user_id IS DISTINCT FROM OLD.offered_by_user_id
    OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
    OR NEW.released_at IS DISTINCT FROM OLD.released_at
    OR NEW.released_by_staff_id IS DISTINCT FROM OLD.released_by_staff_id
  THEN
    RAISE EXCEPTION 'Jobs are offered, accepted and released through the job actions, not by editing the request';
  END IF;

  IF NEW.tenant_fix_response IS DISTINCT FROM OLD.tenant_fix_response
    OR NEW.tenant_fix_responded_at IS DISTINCT FROM OLD.tenant_fix_responded_at
    OR NEW.tenant_fix_note IS DISTINCT FROM OLD.tenant_fix_note
  THEN
    RAISE EXCEPTION 'Only the tenant who reported the request can confirm the fix';
  END IF;

  -- W0 review: a worker cannot move a job back to New (Open) by editing it,
  -- which would leave it assigned but looking unassigned. Handing a job back
  -- goes through release_maintenance_request() (the 'release' flow above).
  IF NEW.status IS DISTINCT FROM OLD.status AND NEW.status = 'Open' THEN
    RAISE EXCEPTION 'To hand a job back, release it; only the office can move a request to New'
      USING ERRCODE = '42501';
  END IF;

  -- Date and time are admin-only; workers get a schedule by accepting a pooled job.
  IF NEW.scheduled_for IS DISTINCT FROM OLD.scheduled_for
    OR (
      NEW.status IS DISTINCT FROM OLD.status
      AND NEW.status = 'Scheduled'
    )
  THEN
    RAISE EXCEPTION 'Only admins can Accept & schedule maintenance requests';
  END IF;

  -- W0 (D3c): server-set work timestamps. Whatever the client sent is ignored.
  IF NEW.status = 'In Progress' AND OLD.status IS DISTINCT FROM 'In Progress' THEN
    NEW.started_at := COALESCE(OLD.started_at, now());
  ELSE
    NEW.started_at := OLD.started_at;
  END IF;

  IF NEW.status = 'Closed' AND OLD.status IS DISTINCT FROM 'Closed' THEN
    NEW.closed_at := GREATEST(now(), COALESCE(NEW.started_at, NEW.created_at));
  ELSE
    NEW.closed_at := OLD.closed_at;
  END IF;

  -- A worker proves the fix with a photo before completing: their own photo,
  -- uploaded since they took the job and since it was last reopened, whose
  -- file actually reached storage. A previous worker's photo, one from before
  -- a reopen, or a row whose upload failed does not count.
  IF v_role = 'maintenance'::public.app_role
    AND NEW.status = 'Closed'
    AND OLD.status IS DISTINCT FROM 'Closed'
  THEN
    SELECT GREATEST(
      COALESCE(OLD.accepted_at, '-infinity'::timestamptz),
      COALESCE(OLD.released_at, '-infinity'::timestamptz),
      COALESCE(
        (
          SELECT max(history.created_at)
          FROM public."MaintenanceRequestStatusHistory" AS history
          WHERE history.maintenance_request_id = NEW.id
            AND history.from_status = 'Closed'
            AND history.to_status <> 'Closed'
        ),
        '-infinity'::timestamptz
      )
    ) INTO v_photo_since;

    IF NOT EXISTS (
      SELECT 1
      FROM public."MaintenanceRequestPhotos" AS photo
      WHERE photo.maintenance_request_id = NEW.id
        AND photo.uploaded_by_role = 'maintenance'::public.app_role
        AND photo.uploaded_by_user_id = auth.uid()
        AND photo.created_at > v_photo_since
        AND private.maintenance_photo_stored(photo.storage_path)
    ) THEN
      RAISE EXCEPTION 'Add at least one photo of the finished work before completing this job';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;

-- ── 2. Request select policy ───────────────────────────────────────

DROP POLICY IF EXISTS maintenance_requests_select ON public."MaintenanceRequests";
CREATE POLICY maintenance_requests_select ON public."MaintenanceRequests"
  FOR SELECT TO authenticated
  USING (
    ((SELECT private.current_role()) = 'admin'::public.app_role)
    OR (submitted_by_tenant_id = (SELECT private.current_tenant_id()))
    OR (
      submitted_by_landlord_id IS NOT NULL
      AND unit_id = (SELECT private.current_tenant_unit_id())
    )
    OR (assigned_staff_id = (SELECT private.current_staff_id()))
    OR (SELECT private.landlord_owns_request_location("MaintenanceRequests".unit_id, "MaintenanceRequests".property_id))
    OR (
      status = 'Open'
      AND offered_at IS NOT NULL
      AND assigned_staff_id IS NULL
      AND (SELECT private.job_available_to_me("MaintenanceRequests".id))
    )
    -- W2: limited preview for a worker holding a live v2 offer.
    OR (
      workflow_version = 2
      AND assigned_staff_id IS NULL
      AND (SELECT private.has_open_offer_to_me("MaintenanceRequests".id))
    )
  );

-- ── 3. OfficeMessages: one request link ────────────────────────────

DROP POLICY IF EXISTS office_messages_insert ON public."OfficeMessages";

UPDATE public."OfficeMessages"
SET request_id = maintenance_request_id
WHERE request_id IS NULL AND maintenance_request_id IS NOT NULL;

ALTER TABLE public."OfficeMessages" DROP COLUMN IF EXISTS maintenance_request_id;

CREATE POLICY office_messages_insert ON public."OfficeMessages"
  FOR INSERT TO authenticated
  WITH CHECK (
    author_user_id = (SELECT auth.uid())
    AND NOT (author_role IS DISTINCT FROM (SELECT private.current_role()))
    AND (
      (
        (SELECT private.is_admin())
        AND (SELECT private.is_office_thread_user(thread_user_id))
      )
      OR (
        (SELECT private.current_role()) <> 'admin'::public.app_role
        AND thread_user_id = (SELECT auth.uid())
      )
    )
    AND (
      request_id IS NULL
      OR (SELECT private.is_admin())
      -- W2: the assigned worker, a worker with a live or accepted offer, or the owning landlord.
      OR (SELECT private.can_link_office_message(request_id))
      OR (
        (SELECT private.can_select_maintenance_request(request_id))
        AND (
          (SELECT private.current_role()) IS DISTINCT FROM 'tenant'::public.app_role
          OR (SELECT private.tenant_reported_request(request_id))
        )
      )
    )
  );

CREATE OR REPLACE FUNCTION private.v2_post_office(
  p_thread_user uuid,
  p_body text,
  p_request_id bigint
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  IF p_thread_user IS NULL THEN
    PERFORM private.v2_fail('INVALID_TRANSITION', 'That person has no login to message');
  END IF;
  INSERT INTO public."OfficeMessages" (thread_user_id, author_user_id, author_role, body, request_id)
  VALUES (p_thread_user, auth.uid(), private.current_role(), left(p_body, 5000), p_request_id);
END;
$function$;

NOTIFY pgrst, 'reload schema';
