-- Wave 1 review fix (Comment #3):
-- Backfilled v1 requests carry `MaintenancePriceVersions` and
-- `MaintenancePriceLines` rows that cascade on DELETE. Snapshot both into
-- `private.maintenance_request_archive` alongside the legacy price tables so a
-- hard-deleted v1 request leaves no silent pricing history gap.

ALTER TABLE private.maintenance_request_archive
  ADD COLUMN IF NOT EXISTS price_versions jsonb NOT NULL DEFAULT '[]'::jsonb,
  ADD COLUMN IF NOT EXISTS price_lines jsonb NOT NULL DEFAULT '[]'::jsonb;

CREATE OR REPLACE FUNCTION private.archive_deleted_maintenance_request()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO ''
AS $function$
BEGIN
  INSERT INTO private.maintenance_request_archive (
    request_id, deleted_at, deleted_by, request, status_history, comments, photos,
    worker_prices, landlord_prices, staff_notes, thread_reads,
    price_versions, price_lines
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
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(to_jsonb(version) ORDER BY version.version_no, version.id)
      FROM public."MaintenancePriceVersions" AS version
      WHERE version.request_id = OLD.id
    ), '[]'::jsonb),
    COALESCE((
      SELECT jsonb_agg(to_jsonb(line) ORDER BY line.version_id, line.line_no, line.id)
      FROM public."MaintenancePriceLines" AS line
      JOIN public."MaintenancePriceVersions" AS version
        ON version.id = line.version_id
      WHERE version.request_id = OLD.id
    ), '[]'::jsonb)
  );
  RETURN OLD;
END;
$function$;

COMMENT ON FUNCTION private.archive_deleted_maintenance_request() IS
  'BEFORE DELETE on MaintenanceRequests: snapshots the row, status history, comments, photo rows, legacy prices, staff notes, thread reads, MaintenancePriceVersions and MaintenancePriceLines into private.maintenance_request_archive before the cascade.';
