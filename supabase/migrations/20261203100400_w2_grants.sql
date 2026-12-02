-- Wave 2 / WS-2, group 5: grants for the v2 workflow RPCs
-- (docs/plans/maintenance-workflow-v2-rpc-contract.md §0 "Function shape").
--
-- Public RPCs: EXECUTE for authenticated only (not public, not anon, not
-- service_role). Private helpers added by Wave 2 for the RPCs: no API role.
-- The two private helpers that RLS policies call (has_open_offer_to_me,
-- can_link_office_message) keep EXECUTE for authenticated (granted in
-- 20261203100000), since policies run as the caller.
-- The re-created legacy RPCs (reopen_maintenance_request_not_fixed,
-- confirm_maintenance_request_fixed, list_available_job_locations) keep the
-- grants they had (CREATE OR REPLACE does not change them).

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'public.get_request_workflow(bigint)',
    'public.list_my_offers()',
    'public.list_my_pending_approvals()',
    'public.admin_workflow_queue(text)',
    'public.mr_triage(bigint, text, text, integer, uuid)',
    'public.mr_request_info(bigint, text, text, integer, uuid)',
    'public.mr_provide_info(bigint, text, integer, uuid)',
    'public.mr_create_offer(bigint, bigint, jsonb, integer, bigint, bigint, text, text, text, timestamptz, integer, uuid)',
    'public.mr_worker_respond(bigint, text, bigint, text, integer, uuid)',
    'public.mr_admin_respond(bigint, text, bigint, integer, bigint, bigint, text, integer, uuid)',
    'public.mr_withdraw_offer(bigint, text, integer, uuid)',
    'public.mr_landlord_decide(bigint, text, text, bigint, integer, uuid)',
    'public.mr_record_verbal_approval(bigint, text, integer, uuid)',
    'public.mr_reassign(bigint, text, integer, uuid)',
    'public.mr_declare_emergency(bigint, text, bigint, jsonb, timestamptz, integer, uuid)',
    'public.mr_ratify_emergency(bigint, text, text, integer, uuid)',
    'public.mr_schedule_visit(bigint, timestamptz, timestamptz, integer, uuid)',
    'public.mr_start_work(bigint, integer, uuid)',
    'public.mr_hold(bigint, text, text, date, integer, uuid)',
    'public.mr_resume(bigint, integer, uuid)',
    'public.mr_propose_change_order(bigint, text, bigint, bigint, text, integer, uuid)',
    'public.mr_decide_change_order(bigint, text, jsonb, integer, bigint, bigint, text, integer, uuid)',
    'public.mr_mark_work_complete(bigint, text, jsonb, integer, uuid)',
    'public.mr_verify_and_close(bigint, text, integer, uuid)',
    'public.mr_reopen(bigint, text, integer, uuid)',
    'public.mr_cancel(bigint, text, text, bigint, integer, uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public, anon, service_role', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO authenticated', f);
  END LOOP;

  FOREACH f IN ARRAY ARRAY[
    'private.v2_can_see(bigint, text)',
    'private.v2_require_assigned(bigint, text)',
    'private.v2_is_authorized(bigint)',
    'private.v2_markup_mode(bigint)',
    'private.v2_lines_key(jsonb)',
    'private.v2_change_order_pending(bigint)',
    'private.v2_hold_reason(text)',
    'private.v2_on_offer_accepted(bigint, bigint, uuid)',
    'private.v2_apply_approval(bigint, text)',
    'private.v2_do_reopen(bigint, uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM public, anon, authenticated', f);
  END LOOP;
END;
$$;
