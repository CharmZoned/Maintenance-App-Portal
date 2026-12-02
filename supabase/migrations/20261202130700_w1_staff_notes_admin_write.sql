-- Wave 1 / WS-1 (docs/plans/maintenance-workflow-v2.md Appendix B, Wave 0
-- follow-up #1): internal staff notes are written by the office only.
--
-- MaintenanceRequestStaffNotes is never shown to workers in the portal and no
-- worker screen writes it: the only client writer is data.upsertStaffNotes,
-- reached from createWorkOrder / updateWorkOrder with a `notes` patch, which
-- only the admin screens send. Yet the INSERT and UPDATE policies allowed
-- anyone who can update the request (private.can_update_maintenance_request:
-- the admin and the assigned worker), so the assigned worker could write notes
-- through the API that every later assignee could read.
--
-- INSERT and UPDATE now require private.is_admin(). SELECT and DELETE are
-- unchanged (SELECT: admin and maintenance staff who can select the request;
-- DELETE: admin). The table's stray grants to anon are revoked (RLS already
-- refused anon; this only makes the grant match).

DROP POLICY IF EXISTS maintenance_staff_notes_insert ON public."MaintenanceRequestStaffNotes";
CREATE POLICY maintenance_staff_notes_insert
  ON public."MaintenanceRequestStaffNotes"
  FOR INSERT
  TO authenticated
  WITH CHECK ((SELECT private.is_admin()));

DROP POLICY IF EXISTS maintenance_staff_notes_update ON public."MaintenanceRequestStaffNotes";
CREATE POLICY maintenance_staff_notes_update
  ON public."MaintenanceRequestStaffNotes"
  FOR UPDATE
  TO authenticated
  USING ((SELECT private.is_admin()))
  WITH CHECK ((SELECT private.is_admin()));

REVOKE ALL ON TABLE public."MaintenanceRequestStaffNotes" FROM anon;
