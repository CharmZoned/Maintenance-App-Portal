-- W0 review (#128, must fix): freeze photo deletion once a request is Closed.
--
-- 20261201130000 stopped non-admins from REPLACING a photo file after Closed, but the
-- storage DELETE policy (20261201120000) still let the uploader remove the file:
-- private.can_upload_maintenance_photo() does not look at status, so it stays true for the
-- assigned worker and the submitting tenant after close. Once the file was gone, the
-- "failed upload" branch of the photo-row DELETE policy (20261124120000) let the uploader
-- delete the row too, so completion proof could vanish after close.
--
-- Changes (admin is unchanged and can still remove anything):
--   * storage DELETE: non-admin uploaders also need NOT maintenance_request_is_closed().
--   * photo-row DELETE: the tenant branch also needs NOT maintenance_request_is_closed().
--     The failed-upload branch stays as is: it only applies when no file is stored, and with
--     the storage freeze a stored file can no longer be removed after close.
-- On v2 requests both work_completed and closed map to status Closed, so both are frozen.

DROP POLICY IF EXISTS maintenance_photos_storage_delete ON storage.objects;
CREATE POLICY maintenance_photos_storage_delete
  ON storage.objects
  FOR DELETE
  TO authenticated
  USING (
    bucket_id = 'maintenance-photos'
    AND EXISTS (
      SELECT 1
      FROM public."MaintenanceRequestPhotos" AS photo
      WHERE photo.storage_path = name
        AND (
          (SELECT private.current_role()) = 'admin'::public.app_role
          OR (
            photo.uploaded_by_user_id = (SELECT auth.uid())
            AND (SELECT private.can_upload_maintenance_photo(photo.maintenance_request_id))
            AND NOT (SELECT private.maintenance_request_is_closed(photo.maintenance_request_id))
          )
        )
    )
  );

DROP POLICY IF EXISTS maintenance_photos_delete ON public."MaintenanceRequestPhotos";
CREATE POLICY maintenance_photos_delete ON public."MaintenanceRequestPhotos"
  FOR DELETE
  TO authenticated
  USING (
    ((SELECT private.current_role()) = 'admin'::public.app_role)
    OR (
      ((SELECT private.current_role()) = 'tenant'::public.app_role)
      AND uploaded_by_user_id = (SELECT auth.uid())
      AND (SELECT private.can_upload_maintenance_photo("MaintenanceRequestPhotos".maintenance_request_id))
      AND NOT (SELECT private.maintenance_request_is_closed("MaintenanceRequestPhotos".maintenance_request_id))
    )
    OR (
      -- Failed upload: the row was written but the file never arrived.
      uploaded_by_user_id = (SELECT auth.uid())
      AND (SELECT private.can_upload_maintenance_photo("MaintenanceRequestPhotos".maintenance_request_id))
      AND NOT private.maintenance_photo_stored("MaintenanceRequestPhotos".storage_path)
    )
  );
