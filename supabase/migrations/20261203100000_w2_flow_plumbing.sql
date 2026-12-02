-- Wave 2 / WS-2, group 1: flow plumbing for the v2 workflow RPCs
-- (docs/plans/maintenance-workflow-v2-rpc-contract.md §0, §4, §8.1 of the
-- plan; §3 rule 9).
--
-- 1. private.v2_flow_columns(flow, role): the MaintenanceRequests columns each
--    v2 flow may change, per caller role (NULL = the role never uses the flow).
--    One flow per family of RPCs:
--      v2_offer      mr_triage, mr_create_offer, worker/admin respond (not an
--                    accept), mr_withdraw_offer, landlord reject/ask/reconsider
--      v2_info       mr_request_info, mr_provide_info
--      v2_accept     worker accept, admin accept_counter, landlord approve,
--                    verbal approval, change-order approval
--      v2_emergency  mr_declare_emergency, mr_ratify_emergency
--      v2_reassign   mr_reassign
--      v2_schedule   mr_schedule_visit
--      v2_start / v2_hold / v2_resume / v2_complete   the work steps (a
--                    change-order proposal holds; a non-material change-order
--                    decision resumes)
--      v2_close      mr_verify_and_close
--      v2_reopen     mr_reopen and the tenant's v2 "not fixed"
--      v2_cancel     mr_cancel
--
-- 2. private.protect_maintenance_request() re-created from its latest body
--    (20261202140100_w1_protect_v2_locks). A line diff against that body
--    shows only: two DECLAREd variables (v_allowed, v_bad) and one new block
--    placed after the workflow_version immutability check and before the W1
--    v2 lock. Under one of the flows above the block
--      * refuses a v1 row;
--      * refuses any changed column outside v2_flow_columns(flow, role), for
--        every caller (no auth.uid() counts as admin);
--      * for a non-admin caller checks that it is a party to the request
--        (assigned or offered worker; owning landlord; reporting tenant, who
--        may cancel only with tenant_withdrew from submitted/reviewing and
--        reopen only from work_completed/closed) and returns NEW, skipping
--        the legacy non-admin rules (the RPC applies the v2 rules itself).
--    Refusals: 42501, HINT V2_WORKFLOW. Everything else is unchanged.
--
-- 3. private.keep_visit_window() re-created from its only body
--    (20261124093000_visit_arrival_window). The diff is one condition on the
--    non-admin branch: under lg.mr_flow 'v2_reopen' on a v2 row, clearing
--    scheduled_for and scheduled_end_at (both to NULL) is allowed. Every
--    other non-admin window change is refused exactly as before.
--
-- 4. Settings defaults (contract §0.3), inserted only when missing.
--
-- 5. Offer preview (plan §6.1, §8.1): private.has_open_offer_to_me(request)
--    and a limited read path for a worker holding a live offer on a v2
--    request that is not yet assigned: the request row, its photos (rows and
--    files) and its address (list_available_job_locations). Comments, status
--    history, staff notes and tenant contact still follow
--    private.can_select_maintenance_request (assignment), unchanged.
--
-- 6. OfficeMessages.maintenance_request_id (contract §4): nullable FK to the
--    request (ON DELETE SET NULL) with an index. The SELECT policy is
--    unchanged; the INSERT policy gains one condition: a non-null link needs
--    an admin author, or an author who can see the request (the assigned
--    worker or a worker with an offer on it, or the owning landlord).

-- ── 1. Columns per flow ────────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.v2_flow_columns(p_flow text, p_role text)
RETURNS text[]
LANGUAGE sql
IMMUTABLE
SET search_path TO ''
AS $function$
  SELECT CASE p_role
    WHEN 'admin' THEN CASE p_flow
      WHEN 'v2_offer' THEN ARRAY['work_stage', 'status', 'priority', 'category']
      WHEN 'v2_info' THEN ARRAY['work_stage', 'status']
      WHEN 'v2_accept' THEN ARRAY['work_stage', 'status', 'assigned_staff_id', 'hold_kind', 'hold_reason', 'next_follow_up_date']
      WHEN 'v2_emergency' THEN ARRAY['work_stage', 'status', 'assigned_staff_id']
      WHEN 'v2_reassign' THEN ARRAY['work_stage', 'status', 'assigned_staff_id', 'scheduled_for', 'scheduled_end_at',
                                    'started_at', 'hold_kind', 'hold_reason', 'next_follow_up_date']
      WHEN 'v2_schedule' THEN ARRAY['work_stage', 'status', 'scheduled_for', 'scheduled_end_at',
                                    'hold_kind', 'hold_reason', 'next_follow_up_date']
      WHEN 'v2_start' THEN ARRAY['work_stage', 'status', 'started_at']
      WHEN 'v2_hold' THEN ARRAY['work_stage', 'status', 'hold_kind', 'hold_reason', 'next_follow_up_date']
      WHEN 'v2_resume' THEN ARRAY['work_stage', 'status', 'hold_kind', 'hold_reason', 'next_follow_up_date']
      WHEN 'v2_complete' THEN ARRAY['work_stage', 'status', 'resolution_notes', 'closed_at']
      WHEN 'v2_close' THEN ARRAY['work_stage', 'status', 'admin_closed_at', 'admin_closed_by']
      WHEN 'v2_reopen' THEN ARRAY['work_stage', 'status', 'closed_at', 'admin_closed_at', 'admin_closed_by',
                                  'scheduled_for', 'scheduled_end_at']
      WHEN 'v2_cancel' THEN ARRAY['work_stage', 'status', 'cancel_code', 'cancelled_at', 'closed_at',
                                  'resolution_notes', 'hold_kind', 'hold_reason', 'next_follow_up_date']
    END
    WHEN 'maintenance' THEN CASE p_flow
      WHEN 'v2_offer' THEN ARRAY[]::text[]
      -- accepting an offer at a price the owner already approved authorizes
      -- the job at once (contract §3 mr_reassign); the shape is checked in
      -- protect_maintenance_request (assigns only the calling worker).
      WHEN 'v2_accept' THEN ARRAY['work_stage', 'status', 'assigned_staff_id']
      WHEN 'v2_info' THEN ARRAY[]::text[]
      WHEN 'v2_start' THEN ARRAY['work_stage', 'status', 'started_at']
      WHEN 'v2_hold' THEN ARRAY['work_stage', 'status', 'hold_kind', 'hold_reason', 'next_follow_up_date']
      WHEN 'v2_resume' THEN ARRAY['work_stage', 'status', 'hold_kind', 'hold_reason', 'next_follow_up_date']
      WHEN 'v2_complete' THEN ARRAY['work_stage', 'status', 'resolution_notes', 'closed_at']
    END
    WHEN 'landlord' THEN CASE p_flow
      WHEN 'v2_offer' THEN ARRAY[]::text[]
      WHEN 'v2_info' THEN ARRAY[]::text[]
      WHEN 'v2_emergency' THEN ARRAY[]::text[]
      WHEN 'v2_accept' THEN ARRAY['work_stage', 'status', 'assigned_staff_id', 'hold_kind', 'hold_reason', 'next_follow_up_date']
    END
    WHEN 'tenant' THEN CASE p_flow
      WHEN 'v2_info' THEN ARRAY[]::text[]
      WHEN 'v2_cancel' THEN ARRAY['work_stage', 'status', 'cancel_code', 'cancelled_at', 'closed_at', 'resolution_notes']
      WHEN 'v2_reopen' THEN ARRAY['work_stage', 'status', 'closed_at', 'admin_closed_at', 'admin_closed_by',
                                  'scheduled_for', 'scheduled_end_at']
    END
  END
$function$;

COMMENT ON FUNCTION private.v2_flow_columns(text, text) IS
  'W2: MaintenanceRequests columns a v2 workflow flow (lg.mr_flow) may change for a caller role; NULL when that role never uses the flow. Read by protect_maintenance_request.';

REVOKE ALL ON FUNCTION private.v2_flow_columns(text, text) FROM public, anon, authenticated;

-- ── 2. protect_maintenance_request ─────────────────────────────────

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

  -- W1 review (minor 1): workflow_version never changes after insert, for any
  -- caller under any flow, except a v1 request being adopted onto v2 by the
  -- one adoption flow (plan §10 mr_v2_adopt). A v2 request is never demoted.
  IF NEW.workflow_version IS DISTINCT FROM OLD.workflow_version
    AND NOT (OLD.workflow_version = 1 AND NEW.workflow_version = 2 AND v_flow = 'v2_adopt')
  THEN
    RAISE EXCEPTION 'The workflow version of a request cannot change'
      USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
  END IF;

  -- W2 (contract §0, plan §3 rule 9): the Wave 2 workflow RPCs each set one of
  -- these flows. A flow may change only its own columns, for every caller
  -- (admins, the service role and the SQL editor included). A non-admin caller
  -- passes only through the flows its role uses, on a request it is a party
  -- to, and then skips the legacy non-admin rules below: the RPC has applied
  -- the v2 rules itself. row_version is bumped afterwards by zz_mr_row_version.
  -- Other 'v2_*' values keep the W1 behaviour (only the database sets them).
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
            WHERE offer.request_id = OLD.id AND offer.staff_id = private.current_staff_id()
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

  -- W1 (plan §3 rule 8): v2 workflow columns, and the operational columns of a
  -- v2 request, change only inside a v2 workflow RPC (lg.mr_flow 'v2_*').
  -- Checked before every early return, so it binds admins, the service role
  -- and the SQL editor too. Legacy (v1) rows only lose direct writes to the
  -- new columns, which no legacy path ever makes.
  IF COALESCE(v_flow, '') NOT LIKE 'v2\_%' THEN
    IF NEW.workflow_version IS DISTINCT FROM OLD.workflow_version
      OR NEW.work_stage IS DISTINCT FROM OLD.work_stage
      OR NEW.hold_kind IS DISTINCT FROM OLD.hold_kind
      OR NEW.cancel_code IS DISTINCT FROM OLD.cancel_code
      OR NEW.admin_closed_at IS DISTINCT FROM OLD.admin_closed_at
      OR NEW.admin_closed_by IS DISTINCT FROM OLD.admin_closed_by
      OR NEW.cancelled_at IS DISTINCT FROM OLD.cancelled_at
      OR NEW.row_version IS DISTINCT FROM OLD.row_version
    THEN
      RAISE EXCEPTION 'Workflow fields change only through the workflow actions'
        USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
    END IF;

    IF OLD.workflow_version = 2 AND (
      NEW.status IS DISTINCT FROM OLD.status
      -- W1 review M2: trade, place and tenant decide who approves and pays.
      OR NEW.category IS DISTINCT FROM OLD.category
      OR NEW.unit_id IS DISTINCT FROM OLD.unit_id
      OR NEW.property_id IS DISTINCT FROM OLD.property_id
      OR NEW.submitted_by_tenant_id IS DISTINCT FROM OLD.submitted_by_tenant_id
      OR NEW.assigned_staff_id IS DISTINCT FROM OLD.assigned_staff_id
      OR NEW.scheduled_for IS DISTINCT FROM OLD.scheduled_for
      OR NEW.scheduled_end_at IS DISTINCT FROM OLD.scheduled_end_at
      OR NEW.started_at IS DISTINCT FROM OLD.started_at
      OR NEW.closed_at IS DISTINCT FROM OLD.closed_at
      OR NEW.hold_reason IS DISTINCT FROM OLD.hold_reason
      OR NEW.next_follow_up_date IS DISTINCT FROM OLD.next_follow_up_date
      OR NEW.resolution_notes IS DISTINCT FROM OLD.resolution_notes
      OR NEW.offered_at IS DISTINCT FROM OLD.offered_at
      OR NEW.offered_by_user_id IS DISTINCT FROM OLD.offered_by_user_id
      OR NEW.accepted_at IS DISTINCT FROM OLD.accepted_at
      OR NEW.released_at IS DISTINCT FROM OLD.released_at
      OR NEW.released_by_staff_id IS DISTINCT FROM OLD.released_by_staff_id
    ) THEN
      RAISE EXCEPTION 'This request is on the new workflow; change its status, trade, place, tenant, assignment and schedule through the workflow actions'
        USING ERRCODE = '42501', HINT = 'V2_WORKFLOW';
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

COMMENT ON FUNCTION private.protect_maintenance_request() IS
  'W1: for every caller (admins, service role and SQL editor included), workflow_version never changes (except v1 to v2 under lg.mr_flow v2_adopt); v2 workflow columns, and the status / category / unit / property / tenant / assignment / schedule / pool / free-text columns of a v2 request, change only under lg.mr_flow v2_*. W2: each Wave 2 flow (v2_offer, v2_accept, v2_schedule, v2_start, v2_hold, v2_resume, v2_complete, v2_close, v2_reopen, v2_cancel, v2_reassign, v2_emergency, v2_info) changes only private.v2_flow_columns(flow, role), on v2 rows only, and a non-admin passes only as a party to the request. Then, for non-admins: cannot rewrite submission fields (incl. priority, vendor, property), schedule, pool or tenant-confirmation fields, nor touch a Closed request or move it to Open; started_at/closed_at are server-set; maintenance cannot reassign and needs a stored work photo to complete. accept/release/tenant_fix/tenant_reopen RPCs pass through shape-checked.';

-- ── 3. keep_visit_window ───────────────────────────────────────────

CREATE OR REPLACE FUNCTION private.keep_visit_window()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  -- Only admins (or the database itself) set the window.
  IF auth.uid() IS NOT NULL AND NOT private.is_admin()
    -- W2 (plan §3 rule 9): the tenant's v2 reopen (lg.mr_flow 'v2_reopen')
    -- clears the old visit, both columns to NULL, and nothing else.
    AND NOT (
      TG_OP = 'UPDATE'
      AND current_setting('lg.mr_flow', true) = 'v2_reopen'
      AND OLD.workflow_version = 2
      AND NEW.scheduled_for IS NULL
      AND NEW.scheduled_end_at IS NULL
    )
  THEN
    IF TG_OP = 'INSERT' AND NEW.scheduled_end_at IS NOT NULL THEN
      RAISE EXCEPTION 'Only admins can Accept & schedule maintenance requests';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.scheduled_end_at IS DISTINCT FROM OLD.scheduled_end_at THEN
      RAISE EXCEPTION 'Only admins can Accept & schedule maintenance requests';
    END IF;
  END IF;

  IF NEW.scheduled_for IS NULL THEN
    NEW.scheduled_end_at := NULL;
  ELSIF TG_OP = 'UPDATE'
    AND NEW.scheduled_for IS DISTINCT FROM OLD.scheduled_for
    AND NEW.scheduled_end_at IS NOT DISTINCT FROM OLD.scheduled_end_at
  THEN
    NEW.scheduled_end_at := NULL;
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION private.keep_visit_window() IS
  'Visit window: admin-only (W2: a tenant''s v2 reopen may clear it); cleared when scheduled_for is cleared or moved without a new end.';

-- ── 4. Settings defaults (contract §0.3) ───────────────────────────

INSERT INTO public."Settings" (key, value) VALUES
  ('maintenance_offer_ttl_hours', '24'),
  ('maintenance_offer_ttl_hours_urgent', '4'),
  ('maintenance_approval_ttl_hours', '48'),
  ('maintenance_approval_ttl_hours_urgent', '4'),
  ('maintenance_reapproval_min_cents', '10000'),
  ('maintenance_reapproval_pct_bps', '1000'),
  ('maintenance_emergency_cap_cents', '50000'),
  ('maintenance_emergency_window_hours', '72')
ON CONFLICT (key) DO NOTHING;

-- ── 5. Offer preview ───────────────────────────────────────────────

-- A worker holds a live offer on a v2 request that nobody is assigned to yet:
-- open, countered, waiting on a question, or accepted and waiting for the
-- owner. Withdrawn, declined, expired and superseded offers do not count, and
-- once the job is assigned the ordinary assignment rule takes over.
CREATE OR REPLACE FUNCTION private.has_open_offer_to_me(target_request bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT (SELECT private.is_approved_worker())
     AND EXISTS (
       SELECT 1
       FROM public."MaintenanceJobOffers" AS offer
       JOIN public."MaintenanceRequests" AS request ON request.id = offer.request_id
       WHERE offer.request_id = target_request
         AND offer.staff_id = (SELECT private.current_staff_id())
         AND offer.status IN ('open', 'countered', 'info_requested', 'accepted')
         AND request.workflow_version = 2
         AND request.work_stage IN ('submitted', 'reviewing')
         AND request.assigned_staff_id IS NULL
     )
$function$;

COMMENT ON FUNCTION private.has_open_offer_to_me(bigint) IS
  'W2: the calling approved worker holds a live (open / countered / info_requested / accepted) offer on this unassigned v2 request in submitted/reviewing. Grants the limited preview: request row, photos, address; never comments or tenant contact.';

REVOKE ALL ON FUNCTION private.has_open_offer_to_me(bigint) FROM public, anon;
GRANT EXECUTE ON FUNCTION private.has_open_offer_to_me(bigint) TO authenticated, service_role;

-- Base: 20261201120400_w0_landlord_owns_property_level (which already folds in
-- staging #111, 20261130140000). The landlord arm stays a column predicate, not
-- landlord_owns_request(id), so a landlord's report-an-issue INSERT ... RETURNING
-- still sees its own new row. Only the offer-preview branch is new.
DROP POLICY IF EXISTS maintenance_requests_select ON public."MaintenanceRequests";
CREATE POLICY maintenance_requests_select ON public."MaintenanceRequests"
  FOR SELECT TO authenticated
  USING (
    ((SELECT private.current_role()) = 'admin'::public.app_role)
    OR (submitted_by_tenant_id = (SELECT private.current_tenant_id()))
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

DROP POLICY IF EXISTS maintenance_photos_select ON public."MaintenanceRequestPhotos";
CREATE POLICY maintenance_photos_select ON public."MaintenanceRequestPhotos"
  FOR SELECT TO authenticated
  USING (
    (SELECT private.can_select_maintenance_request("MaintenanceRequestPhotos".maintenance_request_id))
    OR (SELECT private.job_available_to_me("MaintenanceRequestPhotos".maintenance_request_id))
    OR (SELECT private.has_open_offer_to_me("MaintenanceRequestPhotos".maintenance_request_id))
  );

DROP POLICY IF EXISTS maintenance_photos_storage_select ON storage.objects;
CREATE POLICY maintenance_photos_storage_select ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'maintenance-photos'
    AND (
      (SELECT private.can_select_maintenance_request(NULLIF(split_part(objects.name, '/', 1), '')::bigint))
      OR (SELECT private.job_available_to_me(NULLIF(split_part(objects.name, '/', 1), '')::bigint))
      OR (SELECT private.has_open_offer_to_me(NULLIF(split_part(objects.name, '/', 1), '')::bigint))
    )
  );

-- Address fields only (no notes, rent or listing data): the legacy pool as
-- before, plus the v2 requests the worker holds a live offer on.
CREATE OR REPLACE FUNCTION public.list_available_job_locations()
RETURNS TABLE (
  maintenance_request_id bigint,
  unit_label text,
  property_name text,
  street_address text,
  city text,
  state text,
  zip text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT found.id, found.unit_label, found.property_name, found.street_address, found.city, found.state, found.zip
  FROM (
    SELECT request.id,
           unit.unit_label,
           property.property_name,
           property.street_address,
           property.city,
           property.state,
           property.zip,
           request.scheduled_for AS sort_at
    FROM public."Staff" AS me
    JOIN public."MaintenanceRequests" AS request
      ON request.category = ANY (me.services)
    JOIN public."MaintenanceRequestWorkerPrices" AS price
      ON price.maintenance_request_id = request.id
    LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
    LEFT JOIN public."Properties" AS property
      ON property.id = COALESCE(request.property_id, unit.property_id)
    WHERE (SELECT private.is_approved_worker())
      AND me.id = (SELECT private.current_staff_id())
      AND request.status = 'Open'
      AND request.offered_at IS NOT NULL
      AND request.assigned_staff_id IS NULL
    UNION ALL
    SELECT request.id,
           unit.unit_label,
           property.property_name,
           property.street_address,
           property.city,
           property.state,
           property.zip,
           NULL::timestamptz
    FROM public."MaintenanceRequests" AS request
    LEFT JOIN public."Units" AS unit ON unit.id = request.unit_id
    LEFT JOIN public."Properties" AS property
      ON property.id = COALESCE(request.property_id, unit.property_id)
    WHERE request.workflow_version = 2
      AND request.assigned_staff_id IS NULL
      AND (SELECT private.has_open_offer_to_me(request.id))
  ) AS found
  ORDER BY found.sort_at, found.id
$function$;

COMMENT ON FUNCTION public.list_available_job_locations() IS
  'Address fields (no notes, rent or listing data) for the pooled jobs the calling worker can accept, and (W2) for the v2 requests it holds a live offer on.';

REVOKE ALL ON FUNCTION public.list_available_job_locations() FROM public, anon;
GRANT EXECUTE ON FUNCTION public.list_available_job_locations() TO authenticated, service_role;

-- ── 6. OfficeMessages request link (contract §4) ───────────────────

ALTER TABLE public."OfficeMessages"
  ADD COLUMN IF NOT EXISTS maintenance_request_id bigint
    REFERENCES public."MaintenanceRequests"(id) ON DELETE SET NULL;

COMMENT ON COLUMN public."OfficeMessages".maintenance_request_id IS
  'W2: the request this office-thread message is about (NULL = general). Set by the v2 workflow RPCs for worker and landlord questions and answers; a client may link only a request its author can see.';

CREATE INDEX IF NOT EXISTS office_messages_request_idx
  ON public."OfficeMessages" (maintenance_request_id)
  WHERE maintenance_request_id IS NOT NULL;

CREATE OR REPLACE FUNCTION private.can_link_office_message(target_request bigint)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO ''
AS $function$
  SELECT (SELECT private.is_admin())
    OR (
      (SELECT private.current_role()) = 'maintenance'::public.app_role
      AND (SELECT private.current_staff_id()) IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM public."MaintenanceRequests" AS request
        WHERE request.id = target_request
          AND (
            request.assigned_staff_id = (SELECT private.current_staff_id())
            OR EXISTS (
              SELECT 1 FROM public."MaintenanceJobOffers" AS offer
              WHERE offer.request_id = request.id
                AND offer.staff_id = (SELECT private.current_staff_id())
            )
          )
      )
    )
    OR (
      (SELECT private.current_role()) = 'landlord'::public.app_role
      AND (SELECT private.landlord_owns_request(target_request))
    )
$function$;

COMMENT ON FUNCTION private.can_link_office_message(bigint) IS
  'W2: may the caller link an OfficeMessages row to this request? Admin; the assigned worker or a worker with an offer on it; the owning landlord.';

REVOKE ALL ON FUNCTION private.can_link_office_message(bigint) FROM public, anon;
GRANT EXECUTE ON FUNCTION private.can_link_office_message(bigint) TO authenticated, service_role;

DROP POLICY IF EXISTS office_messages_insert ON public."OfficeMessages";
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
    -- W2 (contract §4): a request link only to a request the author can see.
    AND (
      maintenance_request_id IS NULL
      OR (SELECT private.can_link_office_message(maintenance_request_id))
    )
  );
