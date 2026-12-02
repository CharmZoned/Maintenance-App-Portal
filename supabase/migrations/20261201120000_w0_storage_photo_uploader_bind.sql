-- Wave 0 / D1: a stored maintenance photo can only be replaced or removed by
-- the person who uploaded it (or an admin).
--
-- Before: the maintenance-photos UPDATE and DELETE storage policies
-- (20261114120000) checked the request, not the uploader, so the assigned
-- worker could overwrite or delete any file on the job: the tenant's photos of
-- the problem and earlier visits' proof photos included.
--
-- Landlords (PR #111 / LP-B1, 20261130140000, which sorts before this file):
-- private.can_upload_maintenance_photo passes for a landlord only on a request
-- they created themselves (owned, no submitting tenant, still Open and
-- unassigned), and #111 already bound the landlord's UPDATE/DELETE to their own
-- file. The role-agnostic uploader rule below keeps exactly that: a landlord
-- can upload to, retry and remove their own photo on their own Open draft, and
-- never touch a tenant's, worker's or office photo. (The UPDATE policy here is
-- re-created again by 20261201130000_w0_photo_path_unique, C1.)
--
-- Now, for UPDATE, DELETE and INSERT on bucket maintenance-photos:
--   * admin; or
--   * the MaintenanceRequestPhotos row for that path was uploaded by the caller
--     (uploaded_by_user_id = auth.uid()) AND the caller can still upload photos
--     on the request (private.can_upload_maintenance_photo).
-- INSERT is bound the same way so nobody can plant a file under someone
-- else's photo row whose upload never finished. Every portal path already
-- uploads its own row's file: uploadMaintenancePhoto writes the row with
-- uploaded_by_user_id = the caller, and "retry missing photo" is offered to
-- the uploader only.
--
-- The MaintenanceRequestPhotos row DELETE policy (20261124120000) was checked
-- for the same issue: every non-admin branch already requires
-- uploaded_by_user_id = auth.uid(), so it is unchanged.

DROP POLICY IF EXISTS maintenance_photos_storage_insert ON storage.objects;
CREATE POLICY maintenance_photos_storage_insert
  ON storage.objects
  FOR INSERT
  TO authenticated
  WITH CHECK (
    bucket_id = 'maintenance-photos'
    AND name ~ '^[0-9]+/[^/]+$'
    AND EXISTS (
      SELECT 1
      FROM public."MaintenanceRequestPhotos" AS photo
      WHERE photo.storage_path = name
        AND photo.maintenance_request_id = (NULLIF(split_part(name, '/', 1), ''))::bigint
        AND (
          (SELECT private.current_role()) = 'admin'::public.app_role
          OR (
            photo.uploaded_by_user_id = (SELECT auth.uid())
            AND (SELECT private.can_upload_maintenance_photo(photo.maintenance_request_id))
          )
        )
    )
  );

DROP POLICY IF EXISTS maintenance_photos_storage_update ON storage.objects;
CREATE POLICY maintenance_photos_storage_update
  ON storage.objects
  FOR UPDATE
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
          )
        )
    )
  )
  WITH CHECK (
    bucket_id = 'maintenance-photos'
    AND name ~ '^[0-9]+/[^/]+$'
    AND EXISTS (
      SELECT 1
      FROM public."MaintenanceRequestPhotos" AS photo
      WHERE photo.storage_path = name
        AND photo.maintenance_request_id = (NULLIF(split_part(name, '/', 1), ''))::bigint
        AND (
          (SELECT private.current_role()) = 'admin'::public.app_role
          OR (
            photo.uploaded_by_user_id = (SELECT auth.uid())
            AND (SELECT private.can_upload_maintenance_photo(photo.maintenance_request_id))
          )
        )
    )
  );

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
          )
        )
    )
  );
