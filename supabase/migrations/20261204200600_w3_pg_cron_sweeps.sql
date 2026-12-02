-- Wave 3 / WS-6: schedule private.run_workflow_sweeps every 15 minutes with pg_cron
-- (contract §2.3; decision #27: pg_cron in production).
--
-- Guarded: it schedules ONLY when the pg_cron extension is already installed on the database.
-- It never installs the extension (enabling it is a dashboard decision). The emulator and the
-- test databases have no pg_cron, so this is a no-op there; tests call the sweep directly.
-- cron.schedule with a job name is an upsert, so re-running keeps one job.

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    EXECUTE $cron$
      SELECT cron.schedule(
        'lg-workflow-sweeps',
        '*/15 * * * *',
        'SELECT private.run_workflow_sweeps(now())'
      )
    $cron$;
  ELSE
    RAISE NOTICE 'pg_cron is not installed: private.run_workflow_sweeps is not scheduled';
  END IF;
END
$$;
