-- Wave 0 review fix M4: the request-delete archive keeps every table that
-- cascades with the request.
--
-- 20261201120300 archived the request row, status history, comments and photo
-- rows. These also go with the request (ON DELETE CASCADE) and are now kept:
--   * MaintenanceRequestWorkerPrices   (what the worker was to be paid)
--   * MaintenanceRequestLandlordPrices (what the landlord was billed)
--   * MaintenanceRequestStaffNotes     (internal notes)
--   * MaintenanceThreadReads           (who had read the threads, and when)
-- Each is a jsonb array ([] when there was none). Rows archived before this
-- migration keep [] in the new columns.

ALTER TABLE private.maintenance_request_archive
  ADD COLUMN IF NOT EXISTS worker_prices jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS landlord_prices jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS staff_notes jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS thread_reads jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE OR REPLACE FUNCTION private.archive_deleted_maintenance_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  INSERT INTO private.maintenance_request_archive (
    request_id, deleted_at, deleted_by, request, status_history, comments, photos,
    worker_prices, landlord_prices, staff_notes, thread_reads
  ) VALUES (
    OLD.id,
    now(),
    auth.uid(),
    to_jsonb(OLD),
    COALESCE((
      SELECT jsonb_agg(to_jsonb(history) ORDER BY history.id)
      FROM public."MaintenanceRequestStatusHistory" AS history
      WHERE history.maintenance_request_id = OLD.id
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(to_jsonb(comment) ORDER BY comment.id)
      FROM public."MaintenanceRequestComments" AS comment
      WHERE comment.maintenance_request_id = OLD.id
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(to_jsonb(photo) ORDER BY photo.id)
      FROM public."MaintenanceRequestPhotos" AS photo
      WHERE photo.maintenance_request_id = OLD.id
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(to_jsonb(price))
      FROM public."MaintenanceRequestWorkerPrices" AS price
      WHERE price.maintenance_request_id = OLD.id
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(to_jsonb(price))
      FROM public."MaintenanceRequestLandlordPrices" AS price
      WHERE price.maintenance_request_id = OLD.id
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(to_jsonb(note))
      FROM public."MaintenanceRequestStaffNotes" AS note
      WHERE note.maintenance_request_id = OLD.id
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(to_jsonb(read) ORDER BY read.user_id, read.thread)
      FROM public."MaintenanceThreadReads" AS read
      WHERE read.maintenance_request_id = OLD.id
    ), '[]'::jsonb)
  );
  RETURN OLD;
END;
$function$;

COMMENT ON FUNCTION private.archive_deleted_maintenance_request() IS
  'BEFORE DELETE on MaintenanceRequests: snapshots the row, status history, comments, photo rows, both prices, staff notes and thread reads into private.maintenance_request_archive before the cascade.';
