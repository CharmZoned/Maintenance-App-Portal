import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { AppStateValue } from "@/hooks/use-app-state";
import * as data from "@/lib/data";
import type { StaffMember } from "@/lib/data";
import type { RequestViewerRole } from "@/lib/request-timeline";
import type { MaintenanceComment, MaintenancePhoto, MaintenanceStatusEvent, WorkOrder } from "@/types";
import { assigneeName, personName, staffById, staffIdForAccount } from "./request-helpers";
import type { RequestBannerTone } from "./request-states";

/** The page's one floating banner (success / error after an action). */
export type RequestBannerMessage = { tone: RequestBannerTone; message: string };

export interface UseRequestDetailOptions {
  id: number;
  app: AppStateValue;
  role: RequestViewerRole;
  /** Viewer's own Staff id (admin / worker), when the shell knows it. */
  viewerStaffId: number | null;
  viewerUserId: string | null;
  viewerDisplayName: string | null;
  /** A silent reload that fails says so in the banner (a stable state setter). */
  setBanner: Dispatch<SetStateAction<RequestBannerMessage | null>>;
}

/**
 * Loads one request for the page: the row (RLS-trimmed per role), then its
 * photos, comments, history, staff names and (admin) accounts in parallel.
 * `loadSeq` drops answers from a load that a newer one has replaced, so a
 * slow first load never overwrites a fresh reload. `refresh` reloads silently
 * (no skeleton; a failure shows the banner, not the error page). Photos fail
 * on their own (`photosError`, `retryPhotos`).
 *
 * Also works out who the viewer is (`myStaffId`) and how to name the people
 * behind status changes (`nameForUserId`, `soleAdminStaffId`).
 */
export function useRequestDetail({
  id,
  app,
  role,
  viewerStaffId,
  viewerUserId,
  viewerDisplayName,
  setBanner,
}: UseRequestDetailOptions) {
  const isWorker = role === "maintenance";
  const isAdmin = role === "admin";

  const [order, setOrder] = useState<WorkOrder | null>(null);
  const [photos, setPhotos] = useState<MaintenancePhoto[]>([]);
  const [comments, setComments] = useState<MaintenanceComment[]>([]);
  const [history, setHistory] = useState<MaintenanceStatusEvent[]>([]);
  const [staff, setStaff] = useState<StaffMember[]>([]);
  const [photosError, setPhotosError] = useState<string | null>(null);
  /** Admin only: auth user id → Staff / Tenant id (who changed a status). */
  const [accounts, setAccounts] = useState<data.UserAccountRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);

  const getWorkOrder = app.getWorkOrder;
  const listPhotos = app.listMaintenancePhotos;
  const listComments = app.listMaintenanceComments;
  const listHistory = app.listMaintenanceStatusHistory;
  const listStaff = app.listStaff;
  const getJobLocation = app.getAvailableJobLocation;

  // One request by id (RLS-trimmed per role). A row the viewer may not read
  // comes back null → "not available", not an error.
  const loadSeq = useRef(0);
  const load = useCallback(
    async (opts: { silent?: boolean } = {}) => {
      const mine = ++loadSeq.current;
      if (!opts.silent) {
        setLoading(true);
        setLoadError(false);
      }
      try {
        let found = await getWorkOrder(id);
        if (loadSeq.current !== mine) return;
        if (found && isWorker && found.status === "open" && found.assigned_staff_id == null && !found.property_name) {
          // Pooled job: Units/Properties stay closed until accepted; the RPC gives the address.
          try {
            const spot = await getJobLocation(found.id);
            if (spot) {
              found = {
                ...found,
                property_name: spot.property_name ?? spot.street_address ?? null,
                unit_name: spot.unit_label ?? null,
              };
            }
          } catch {
            /* address is a nicety */
          }
          if (loadSeq.current !== mine) return;
        }
        if (!found) {
          setOrder(null);
          setPhotos([]);
          setComments([]);
          setHistory([]);
          return;
        }
        const [p, c, h, s, a] = await Promise.all([
          // Photos fail on their own (the Photos card shows Retry).
          listPhotos(id).then(
            (rows) => ({ ok: true as const, rows }),
            () => ({ ok: false as const, rows: [] as MaintenancePhoto[] }),
          ),
          listComments(id),
          listHistory(id),
          // Names are a nicety: never fail the page over them.
          listStaff().catch(() => [] as StaffMember[]),
          isAdmin ? data.listUserAccounts().catch(() => [] as data.UserAccountRow[]) : Promise.resolve([]),
        ]);
        if (loadSeq.current !== mine) return;
        setOrder(found);
        setPhotos(p.rows);
        setPhotosError(p.ok ? null : "We couldn't load the photos.");
        setComments(c);
        setHistory(h);
        setStaff(s);
        setAccounts(a);
      } catch {
        if (loadSeq.current !== mine) return;
        if (opts.silent) setBanner({ tone: "error", message: "We couldn't refresh this request. Try again." });
        else setLoadError(true);
      } finally {
        if (loadSeq.current === mine && !opts.silent) setLoading(false);
      }
    },
    // setBanner is a state setter (stable), like the other setters here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id, isAdmin, isWorker, getJobLocation, getWorkOrder, listPhotos, listComments, listHistory, listStaff],
  );

  const retryPhotos = useCallback(async () => {
    try {
      const rows = await listPhotos(id);
      setPhotos(rows);
      setPhotosError(null);
    } catch {
      setPhotosError("We couldn't load the photos.");
    }
  }, [id, listPhotos]);

  useEffect(() => {
    void load();
    return () => {
      loadSeq.current += 1;
    };
  }, [load]);

  const refresh = useCallback(() => void load({ silent: true }), [load]);

  const staffMap = useMemo(() => staffById(staff), [staff]);

  // The viewer's own Staff record. An admin login is usually not linked to a
  // Staff row by id, so match it by email through the accounts list.
  const viewerAccount = useMemo(
    () => (viewerUserId ? accounts.find((a) => a.user_id === viewerUserId) ?? null : null),
    [accounts, viewerUserId],
  );
  const myStaffId = viewerStaffId ?? (viewerAccount ? staffIdForAccount(viewerAccount, staff) : null);
  // Admin messages saved without an author_staff_id: name them when there is one admin.
  const soleAdminStaffId = useMemo(() => {
    const admins = accounts.filter((a) => a.role === "admin" && a.account_status === "approved");
    return admins.length === 1 ? staffIdForAccount(admins[0], staff) : null;
  }, [accounts, staff]);

  // Status changes / comments carry the auth user id. The timeline shows the
  // viewer's own as "You" (with their real initials); admins also resolve other
  // staff and the reporting tenant through the accounts list. Landlords (and
  // anyone without a staff/tenant row) fall back to viewerDisplayName.
  const tenantIdOfOrder = order?.tenant_id ?? null;
  const tenantNameOfOrder = order ? personName(order.tenant_first_name, order.tenant_last_name) : "";
  const nameForUserId = useMemo(() => {
    const byUser = new Map(accounts.map((a) => [a.user_id, a]));
    const myName =
      role === "tenant"
        ? tenantNameOfOrder || null
        : myStaffId != null
          ? assigneeName({ assigned_staff_id: myStaffId }, staffMap)
          : viewerDisplayName?.trim() || null;
    return (userId: string): string | null => {
      if (viewerUserId && userId === viewerUserId) return myName;
      const account = byUser.get(userId);
      if (!account) return null;
      const staffId = staffIdForAccount(account, staff);
      if (staffId != null) return assigneeName({ assigned_staff_id: staffId }, staffMap);
      if (account.tenant_id != null && account.tenant_id === tenantIdOfOrder) return tenantNameOfOrder || null;
      return null;
    };
  }, [
    accounts,
    viewerUserId,
    viewerDisplayName,
    staff,
    staffMap,
    tenantIdOfOrder,
    tenantNameOfOrder,
    role,
    myStaffId,
  ]);

  return {
    order,
    photos,
    /** Show a photo the moment it is saved (the silent reload confirms it). */
    setPhotos,
    comments,
    history,
    staff,
    staffMap,
    accounts,
    photosError,
    loading,
    loadError,
    load,
    refresh,
    retryPhotos,
    myStaffId,
    soleAdminStaffId,
    nameForUserId,
  };
}

export type RequestDetailState = ReturnType<typeof useRequestDetail>;
