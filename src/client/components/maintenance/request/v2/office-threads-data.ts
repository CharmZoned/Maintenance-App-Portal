/**
 * Request-linked office threads on the request page (contract §2.5; plan §8.4, decision #11).
 *
 * The private negotiation channels are the existing per-user office threads
 * (OfficeMessages, one thread per portal user with "the office"), narrowed to the messages
 * linked to this request through OfficeMessages.request_id (staging #127's column, which W2
 * adopted in 20261203190000). RLS is unchanged: a worker or a landlord reads only their own
 * thread, an admin reads every thread, a tenant never reads anyone else's.
 *
 *   "Office ↔ worker"   — the worker on the offer or the assignment, and the office
 *   "Office ↔ landlord" — the owning landlord, and the office
 *
 * Pure helpers (threadsFor, speakerFor) are unit tested; the two reads go through Supabase.
 */
import type { OfficeMessage } from "@/lib/data";
import { supabase } from "@/lib/supabase";
import type { AppRole } from "@/types.supabase";

export type OfficeThreadKind = "worker" | "landlord";

export interface OfficeThreadSpec {
  kind: OfficeThreadKind;
  /** OfficeMessages.thread_user_id: whose office thread this is. */
  threadUserId: string;
  /** "Office ↔ worker" / "Office ↔ landlord". */
  label: string;
  /** The audience chip: who can read this thread. */
  chip: string;
}

export const OFFICE_THREAD_LABEL: Record<OfficeThreadKind, string> = {
  worker: "Office ↔ worker",
  landlord: "Office ↔ landlord",
};

export const OFFICE_THREAD_CHIP: Record<OfficeThreadKind, string> = {
  worker: "Private · office and technician",
  landlord: "Private · office and owner",
};

const spec = (kind: OfficeThreadKind, threadUserId: string): OfficeThreadSpec => ({
  kind,
  threadUserId,
  label: OFFICE_THREAD_LABEL[kind],
  chip: OFFICE_THREAD_CHIP[kind],
});

/**
 * Which request-linked office threads a viewer sees. The viewer role is the SERVER's
 * (get_request_workflow's viewer_role), so a worker only gets here while on the offer or
 * the assignment, and a landlord only as the owner.
 *   - admin:    both, for the people known (worker on the job / offer, owning landlord);
 *   - worker:   their own thread only;
 *   - landlord: their own thread only;
 *   - tenant:   none.
 */
export function threadsFor(input: {
  viewerRole: "admin" | "worker" | "landlord" | "tenant";
  myUserId: string | null;
  workerUserId?: string | null;
  landlordUserId?: string | null;
}): OfficeThreadSpec[] {
  switch (input.viewerRole) {
    case "admin": {
      const out: OfficeThreadSpec[] = [];
      if (input.workerUserId) out.push(spec("worker", input.workerUserId));
      if (input.landlordUserId) out.push(spec("landlord", input.landlordUserId));
      return out;
    }
    case "worker":
      return input.myUserId ? [spec("worker", input.myUserId)] : [];
    case "landlord":
      return input.myUserId ? [spec("landlord", input.myUserId)] : [];
    default:
      return [];
  }
}

/** Who wrote a message, as the viewer reads it, and whether it is their own side's. */
export function speakerFor(
  message: Pick<OfficeMessage, "author_role" | "author_user_id">,
  viewer: { role: "admin" | "worker" | "landlord" | "tenant"; userId: string | null },
): { name: string; ours: boolean } {
  // Admins speak as one office (lib/inbox isOurs).
  if (viewer.role === "admin") {
    if (message.author_role === "admin") return { name: "Office", ours: true };
    return { name: message.author_role === "landlord" ? "Owner" : "Technician", ours: false };
  }
  if (viewer.userId != null && message.author_user_id === viewer.userId) return { name: "You", ours: true };
  return { name: message.author_role === "admin" ? "Landlord Gopher" : "Someone", ours: false };
}

const COLUMNS = "id, created_at, thread_user_id, author_user_id, author_role, body, request_id";
export const OFFICE_THREAD_PAGE = 200;

/** One thread's messages about this request, oldest first (RLS decides what comes back). */
export async function listRequestOfficeMessages(requestId: number, threadUserId: string): Promise<OfficeMessage[]> {
  const { data, error } = await supabase
    .from("OfficeMessages")
    .select(COLUMNS)
    .eq("request_id", requestId)
    .eq("thread_user_id", threadUserId)
    .order("created_at", { ascending: false })
    .limit(OFFICE_THREAD_PAGE);
  if (error) throw new Error(error.message);
  return ((data ?? []) as OfficeMessage[]).slice().reverse();
}

/** The owner of a property (admin read), or null. */
export async function landlordIdForProperty(propertyId: number): Promise<number | null> {
  const { data, error } = await supabase.from("Properties").select("landlord_id").eq("id", propertyId).maybeSingle();
  if (error) throw new Error(error.message);
  return (data?.landlord_id as number | null | undefined) ?? null;
}

/** The signed-in user's id (null when signed out). */
export async function currentUserId(): Promise<string | null> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  return session?.user.id ?? null;
}

/** Admin view: the worker on the job, else the one holding the live or accepted offer. */
export function workerStaffIdFor(
  assignedStaffId: number | null | undefined,
  offers: ReadonlyArray<{ staff_id: number | null; status: string }> | undefined,
): number | null {
  if (assignedStaffId != null) return assignedStaffId;
  const live = (offers ?? []).find((o) =>
    o.staff_id != null && ["open", "countered", "info_requested", "accepted"].includes(o.status),
  );
  return live?.staff_id ?? null;
}

/** An approved login for a linked record, from the admin accounts list. */
export function loginFor(
  accounts: ReadonlyArray<{
    user_id: string;
    role: AppRole | null;
    staff_id: number | null;
    landlord_id: number | null;
    account_status: string | null;
  }>,
  link: { staffId?: number | null; landlordId?: number | null },
): string | null {
  const match = accounts.find((a) =>
    a.account_status === "approved" &&
    ((link.staffId != null && a.role === "maintenance" && a.staff_id === link.staffId) ||
      (link.landlordId != null && a.role === "landlord" && a.landlord_id === link.landlordId)),
  );
  return match?.user_id ?? null;
}
