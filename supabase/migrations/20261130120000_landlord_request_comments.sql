-- Landlords may post tenant_visible comments on requests they can already read
-- (owned-property ACL via can_select_maintenance_request). Mirrors the tenant
-- insert branch; internal notes stay staff-only.

drop policy if exists maintenance_comments_insert on public."MaintenanceRequestComments";
create policy maintenance_comments_insert on public."MaintenanceRequestComments"
  for insert
  to authenticated
  with check (
    (visibility = any (array['tenant_visible'::text, 'internal'::text]))
    and author_user_id = (select auth.uid())
    and not (author_role is distinct from (select private.current_role()))
    and not (author_staff_id is distinct from (select private.current_staff_id()))
    and not (author_tenant_id is distinct from (select private.current_tenant_id()))
    and (
      (select private.can_update_maintenance_request("MaintenanceRequestComments".maintenance_request_id))
      or (
        (select private.current_role()) = 'tenant'::public.app_role
        and visibility = 'tenant_visible'::text
        and (select private.can_select_maintenance_request("MaintenanceRequestComments".maintenance_request_id))
      )
      or (
        (select private.current_role()) = 'landlord'::public.app_role
        and visibility = 'tenant_visible'::text
        and (select private.can_select_maintenance_request("MaintenanceRequestComments".maintenance_request_id))
      )
    )
  );
