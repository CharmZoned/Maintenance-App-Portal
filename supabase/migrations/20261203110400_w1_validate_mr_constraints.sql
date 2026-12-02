-- Wave 1 review fix (Comment #12):
-- Validate all `mr_*` CHECK constraints added NOT VALID in
-- 20261202100000_w1_request_workflow_columns.sql so `pg_constraint.convalidated`
-- is true and Postgres can use them for query planning.
-- VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE (does not block reads/writes).

ALTER TABLE public."MaintenanceRequests"
  VALIDATE CONSTRAINT mr_workflow_version_check,
  VALIDATE CONSTRAINT mr_work_stage_check,
  VALIDATE CONSTRAINT mr_hold_kind_check,
  VALIDATE CONSTRAINT mr_cancel_code_check,
  VALIDATE CONSTRAINT mr_v2_stage_present,
  VALIDATE CONSTRAINT mr_v1_no_v2_fields,
  VALIDATE CONSTRAINT mr_v2_hold_kind_on_hold,
  VALIDATE CONSTRAINT mr_v2_cancel_details,
  VALIDATE CONSTRAINT mr_v2_closed_details,
  VALIDATE CONSTRAINT mr_v2_no_pool;
