/**
 * The bell: what happened to the signed-in user, built from real events.
 *
 * Sources (one capped query each, read in parallel):
 *   - messages      — the inbox (lib/inbox.ts): the latest message from the
 *                     other side of each conversation. Read state IS the
 *                     inbox's, so the bell and Messages can never disagree.
 *   - status        — MaintenanceRequestStatusHistory: a visit booked, work
 *                     started, work completed (never the user's own change).
 *   - urgent        — owners only: new High / Emergency requests on their
 *                     properties.
 * plus one lookup for the requests those rows name (titles, who reported it).
 *
 * Status and urgent items keep their read marks in NotificationReads (own rows
 * only); its '*' row is the "Mark all read" point.
 *
 * Copy speaks to the reader ("Your request “Kitchen tap” was completed") and
 * never tells someone about themselves.
 */
import {
  hasRequestConversations,
  isOurs,
  loadInbox,
  markConversationRead,
  type InboxConversation,
  type InboxViewer,
} from "@/lib/inbox";
import { formatMessageTime, type NotificationItemData } from "@/lib/messages";
import {
  markNotificationRelationMissing,
  notificationBackend,
  notificationRelationUnavailable,
} from "@/lib/notification-backend";
import {
  ACTIVITY_TABLE,
  isNotificationEventType,
  type NotificationActivityRow,
  type NotificationEventType,
} from "@/lib/notification-contract";
import { messagesThreadHref, requestHref } from "@/lib/notification-navigation";
import { requestDayInSentence } from "@/lib/request-status";
import { supabase } from "@/lib/supabase";
import type { AppRole } from "@/types.supabase";

/** The reader, with the record their role is linked to. */
export interface NotificationViewer extends InboxViewer {
  tenantId: number | null;
  staffId: number | null;
}

export interface StatusEventRow {
  id: number;
  created_at: string;
  maintenance_request_id: number;
  from_status: string | null;
  to_status: string;
  changed_by_user_id: string | null;
  changed_by_role: AppRole | null;
}

export interface NotificationRequestRow {
  id: number;
  title: string;
  priority: string;
  created_at: string;
  scheduled_for: string | null;
  submitted_by_tenant_id: number | null;
  assigned_staff_id: number | null;
  property_id: number | null;
}

export interface NotificationReadRow {
  item_key: string;
  read_at: string;
}

/** The "Mark all read" point's key in NotificationReads. */
export const READ_ALL_KEY = "*";
/** Status changes and urgent requests older than this are not shown. */
export const NOTIFICATION_WINDOW_DAYS = 30;
/** At most this many rows in the panel, newest first. */
export const NOTIFICATION_CAP = 30;
const MESSAGE_CAP = 20;
const STATUS_SCAN = 40;
const URGENT_SCAN = 20;

const REQUEST_COLUMNS =
  "id, title, priority, created_at, scheduled_for, submitted_by_tenant_id, assigned_staff_id, property_id";

const ms = (iso: string | null | undefined) => {
  const t = iso ? Date.parse(iso) : Number.NaN;
  return Number.isNaN(t) ? Number.NEGATIVE_INFINITY : t;
};

const quote = (title: string | null | undefined) => `“${title?.trim() || "Untitled request"}”`;

const snippet = (body: string, max = 90) => {
  const text = body.replace(/\s+/g, " ").trim();
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text;
};

type StatusKind = "scheduled" | "started" | "completed" | "reopened";

function statusKind(toStatus: string): Exclude<StatusKind, "reopened"> | null {
  switch (toStatus.trim().toLowerCase()) {
    case "scheduled":
      return "scheduled";
    case "in progress":
      return "started";
    case "closed":
      return "completed";
    default:
      return null;
  }
}

/** Classify a history row: Closed→Open/Scheduled is a reopen, never a new booking. */
export function classifyStatusEvent(event: Pick<StatusEventRow, "from_status" | "to_status">): StatusKind | null {
  const from = event.from_status?.trim().toLowerCase() ?? null;
  const to = event.to_status.trim().toLowerCase();
  if (from === "closed" && (to === "open" || to === "scheduled")) return "reopened";
  return statusKind(event.to_status);
}

/** One message notification: the other side's latest word in a conversation. */
function messageItem(
  conversation: InboxConversation,
  viewer: NotificationViewer,
  requests: ReadonlyMap<number, NotificationRequestRow>,
  now: Date,
): NotificationItemData | null {
  const last = conversation.last;
  // Nothing new from the other side: the reader wrote last.
  if (isOurs(viewer, { author_role: last.authorRole, author_user_id: last.authorUserId })) return null;
  const base = {
    id: `msg:${conversation.key}`,
    at: last.at,
    time: formatMessageTime(last.at, now),
    unread: conversation.unread,
    href: messagesThreadHref(conversation.key),
    detail: last.body ? snippet(last.body) : undefined,
  };

  if (conversation.kind === "office") {
    if (viewer.role !== "admin") return { ...base, sentence: "The Landlord Gopher Team sent you a message" };
    const who =
      last.authorRole === "tenant"
        ? "A tenant"
        : last.authorRole === "landlord"
          ? "A landlord"
          : last.authorRole === "maintenance"
            ? "A technician"
            : "Someone";
    return { ...base, sentence: `${who} messaged the Landlord Gopher Team` };
  }

  const request = requests.get(conversation.requestId);
  const title = quote(request?.title ?? `Request ${conversation.requestId}`);
  const author = last.authorRole;
  switch (viewer.role) {
    case "tenant": {
      const yours = request?.submitted_by_tenant_id != null && request.submitted_by_tenant_id === viewer.tenantId;
      const onIt = yours ? `your request ${title}` : `the request ${title} for your home`;
      const who =
        author === "admin"
          ? "The Landlord Gopher Team"
          : author === "maintenance"
            ? "Your technician"
            : author === "landlord"
              ? "The landlord"
              : "Someone in your home";
      return { ...base, sentence: `${who} replied on ${onIt}` };
    }
    case "maintenance": {
      const who =
        author === "admin"
          ? "The Landlord Gopher Team"
          : author === "tenant"
            ? "The tenant"
            : author === "landlord"
              ? "The landlord"
              : "Another technician";
      const mine = request?.assigned_staff_id != null && request.assigned_staff_id === viewer.staffId;
      return { ...base, sentence: `${who} wrote on ${mine ? "your job " : ""}${title}` };
    }
    case "landlord": {
      // Same label tenants see — admin authors read as the Landlord Gopher Team.
      const who =
        author === "admin"
          ? "The Landlord Gopher Team"
          : author === "tenant"
            ? "The tenant"
            : author === "maintenance"
              ? "The technician"
              : "Someone";
      return { ...base, sentence: `${who} wrote on ${title}` };
    }
    default: {
      const who =
        author === "tenant"
          ? "The tenant"
          : author === "maintenance"
            ? "The technician"
            : author === "landlord"
              ? "The landlord"
              : "Someone";
      return { ...base, sentence: `${who} wrote on ${title}` };
    }
  }
}

/** One status notification, or null when it is not news to this reader. */
function statusItem(
  event: StatusEventRow,
  viewer: NotificationViewer,
  requests: ReadonlyMap<number, NotificationRequestRow>,
  propertyNames: ReadonlyMap<number, string>,
  now: Date,
): Omit<NotificationItemData, "unread"> | null {
  const kind = classifyStatusEvent(event);
  if (!kind || event.from_status == null) return null;
  // Their own change is not news. For admins the office is one voice.
  if (viewer.userId != null && event.changed_by_user_id === viewer.userId) return null;
  if (viewer.role === "admin" && event.changed_by_role === "admin") return null;
  const request = requests.get(event.maintenance_request_id);
  if (!request) return null;
  const title = quote(request.title);
  let sentence: string | null = null;

  switch (viewer.role) {
    case "tenant": {
      const yours = request.submitted_by_tenant_id != null && request.submitted_by_tenant_id === viewer.tenantId;
      const subject = yours ? `Your request ${title}` : `The request ${title} for your home`;
      const day = requestDayInSentence(request.scheduled_for, now);
      sentence =
        kind === "reopened"
          ? `${subject} was reopened`
          : kind === "scheduled"
            ? `${subject} is scheduled${day ? ` for ${day}` : ""}`
            : kind === "started"
              ? `Work started on ${yours ? "your request" : "the request"} ${title}`
              : `${subject} was completed`;
      break;
    }
    case "maintenance": {
      if (request.assigned_staff_id == null || request.assigned_staff_id !== viewer.staffId) return null;
      const day = requestDayInSentence(request.scheduled_for, now);
      sentence =
        kind === "reopened"
          ? `Your job ${title} was reopened`
          : kind === "scheduled"
            ? `You’re scheduled for ${title}${day ? (day === "today" || day === "yesterday" ? ` ${day}` : ` on ${day}`) : ""}`
            : kind === "started"
              ? `Your job ${title} was marked started`
              : `Your job ${title} was marked completed`;
      break;
    }
    case "landlord": {
      if (kind !== "completed" && kind !== "reopened") return null;
      const place = request.property_id != null ? propertyNames.get(request.property_id) : undefined;
      sentence =
        kind === "reopened"
          ? `${title}${place ? ` at ${place}` : ""} was reopened`
          : `${title}${place ? ` at ${place}` : ""} was completed`;
      break;
    }
    case "admin":
      if (kind === "scheduled") return null; // the office books visits itself
      sentence =
        kind === "reopened"
          ? `${title} was reopened`
          : kind === "started"
            ? `Work started on ${title}`
            : `${title} was completed`;
      break;
    default:
      return null;
  }

  return {
    id: `status:${event.id}`,
    sentence,
    at: event.created_at,
    time: formatMessageTime(event.created_at, now),
    href: requestHref(request.id),
  };
}

function urgentItem(
  request: NotificationRequestRow,
  propertyNames: ReadonlyMap<number, string>,
  now: Date,
): Omit<NotificationItemData, "unread"> | null {
  const priority = request.priority.trim().toLowerCase();
  if (priority !== "urgent" && priority !== "high") return null;
  const place = request.property_id != null ? propertyNames.get(request.property_id) : undefined;
  const label = priority === "urgent" ? "Emergency request" : "High Priority request";
  return {
    id: `urgent:${request.id}`,
    sentence: `${label}${place ? ` at ${place}` : ""}: ${quote(request.title)}`,
    at: request.created_at,
    time: formatMessageTime(request.created_at, now),
    href: requestHref(request.id),
  };
}

/**
 * The bell's rows, newest first. Pure — the loader below and the unit tests
 * feed it.
 *
 * Unread: a message row is unread exactly when its conversation is (the inbox
 * rule); any other row when it is newer than the "Mark all read" point and
 * has not been opened.
 */
const ACTIVITY_SENTENCE: Record<NotificationEventType, string> = {
  "request.created": "A new maintenance request was filed",
  "request.assigned": "A maintenance request was assigned",
  "visit.scheduled": "A visit was scheduled",
  "visit.rescheduled": "A visit was rescheduled",
  "work.started": "Work started on a maintenance request",
  "work.completed": "Work was completed on a maintenance request",
  "request.released": "A technician released an assignment",
  "request.reopened": "A maintenance request was reopened",
  "request.urgent": "A High Priority or Emergency request was filed",
  "office.message": "You have a new message",
  "request.message": "You have a new message on a request",
  "chat.office_message": "You have a new message",
  "chat.request_comment": "You have a new message on a request",
};

function activityCoveredByExisting(
  row: NotificationActivityRow,
  items: readonly NotificationItemData[],
): boolean {
  if (row.conversation_key && items.some((item) => item.id === `msg:${row.conversation_key}`)) {
    return true;
  }
  if (row.request_id == null) return false;
  const requestItems = items.filter(
    (item) => item.href === requestHref(row.request_id!) || item.id === `urgent:${row.request_id}`,
  );
  switch (row.event_type) {
    case "request.urgent":
      return requestItems.some((item) => item.id === `urgent:${row.request_id}`);
    case "visit.scheduled":
      return requestItems.some((item) => item.id.startsWith("status:") && /is scheduled|You’re scheduled/.test(item.sentence));
    case "work.started":
      return requestItems.some((item) => item.id.startsWith("status:") && /started/.test(item.sentence));
    case "work.completed":
      return requestItems.some((item) => item.id.startsWith("status:") && /completed/.test(item.sentence));
    case "request.reopened":
      return requestItems.some((item) => item.id.startsWith("status:") && /reopened/.test(item.sentence));
    default:
      return false;
  }
}

function activityItem(
  row: NotificationActivityRow,
  viewer: NotificationViewer,
  requests: ReadonlyMap<number, NotificationRequestRow>,
  now: Date,
): Omit<NotificationItemData, "unread"> | null {
  if (row.event_type === "request.created" && viewer.role !== "admin") return null;
  if (row.event_type === "request.released" && viewer.role !== "admin") return null;
  const request = row.request_id != null ? requests.get(row.request_id) : undefined;
  if (row.request_id != null && !request) return null;
  const title = request ? quote(request.title) : row.headline?.trim() || null;
  let sentence = ACTIVITY_SENTENCE[row.event_type];
  if (title) {
    if (row.event_type === "request.created") sentence = `New maintenance request ${title}`;
    else if (row.event_type === "request.assigned") sentence = `${title} was assigned`;
    else if (row.event_type === "visit.rescheduled") sentence = `The visit for ${title} was rescheduled`;
    else if (row.event_type === "request.released") sentence = `A technician released the assignment for ${title}`;
    else if (row.event_type === "request.reopened") sentence = `${title} was reopened`;
    else if (row.event_type === "request.urgent") sentence = `High Priority or Emergency request ${title}`;
  }
  const href = row.conversation_key
    ? messagesThreadHref(row.conversation_key)
    : request
      ? requestHref(request.id)
      : undefined;
  return {
    id: `event:${row.event_id}`,
    sentence,
    at: row.occurred_at,
    time: formatMessageTime(row.occurred_at, now),
    href,
  };
}

export function buildNotifications(input: {
  viewer: NotificationViewer;
  inbox: readonly InboxConversation[];
  statusEvents: readonly StatusEventRow[];
  urgent: readonly NotificationRequestRow[];
  requests: readonly NotificationRequestRow[];
  reads: readonly NotificationReadRow[];
  activity?: readonly NotificationActivityRow[];
  propertyNames?: ReadonlyMap<number, string>;
  now?: Date;
}): NotificationItemData[] {
  const now = input.now ?? new Date();
  const since = now.getTime() - NOTIFICATION_WINDOW_DAYS * 24 * 60 * 60 * 1000;
  const propertyNames = input.propertyNames ?? new Map<number, string>();
  const requests = new Map<number, NotificationRequestRow>();
  for (const row of [...input.urgent, ...input.requests]) requests.set(row.id, row);

  const readAll = ms(input.reads.find((r) => r.item_key === READ_ALL_KEY)?.read_at);
  const opened = new Set(input.reads.map((r) => r.item_key));
  const unreadAfterMarks = (item: Omit<NotificationItemData, "unread">): NotificationItemData => ({
    ...item,
    unread: !opened.has(item.id) && ms(item.at) > readAll,
  });

  const items: NotificationItemData[] = [];

  const conversations = [...input.inbox].sort((a, b) => ms(b.last.at) - ms(a.last.at));
  let messages = 0;
  for (const conversation of conversations) {
    if (messages >= MESSAGE_CAP) break;
    const item = messageItem(conversation, input.viewer, requests, now);
    if (!item) continue;
    items.push(item);
    messages += 1;
  }

  // One row per request and kind of change: a request closed twice (reopened
  // in between) shows its latest completion only. Reopen is its own kind so
  // Closed→Scheduled is not kept as a booking.
  const seenStatus = new Set<string>();
  const events = [...input.statusEvents].sort((a, b) => ms(b.created_at) - ms(a.created_at) || b.id - a.id);
  for (const event of events) {
    if (ms(event.created_at) < since) continue;
    const kind = classifyStatusEvent(event);
    const dedupe = `${event.maintenance_request_id}:${kind ?? event.to_status}`;
    if (seenStatus.has(dedupe)) continue;
    const item = statusItem(event, input.viewer, requests, propertyNames, now);
    if (!item) continue;
    seenStatus.add(dedupe);
    items.push(unreadAfterMarks(item));
  }

  if (input.viewer.role === "landlord") {
    for (const request of input.urgent) {
      if (ms(request.created_at) < since) continue;
      const item = urgentItem(request, propertyNames, now);
      if (item) items.push(unreadAfterMarks(item));
    }
  }

  const seenEvents = new Set<string>();
  for (const row of input.activity ?? []) {
    if (ms(row.occurred_at) < since) continue;
    if (seenEvents.has(row.event_id)) continue;
    if (activityCoveredByExisting(row, items)) continue;
    const item = activityItem(row, input.viewer, requests, now);
    if (!item) continue;
    seenEvents.add(row.event_id);
    items.push(unreadAfterMarks(item));
  }

  return items
    .sort((a, b) => ms(b.at) - ms(a.at) || a.id.localeCompare(b.id))
    .slice(0, NOTIFICATION_CAP);
}

// ── Supabase access ─────────────────────────────────────────────────

function fail(error: { message: string } | null): void {
  if (error) throw new Error(error.message);
}

function conversationKeyFromHref(href: string): string | null {
  const match = /(?:\?|&)thread=([^&]+)/.exec(href);
  if (!match?.[1]) return null;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

async function loadActivityRows(): Promise<NotificationActivityRow[]> {
  if (notificationRelationUnavailable(ACTIVITY_TABLE)) return [];
  const { data, error } = await notificationBackend
    .from(ACTIVITY_TABLE)
    .select("event_id, event_type, created_at, request_id, href")
    .order("created_at", { ascending: false })
    .limit(STATUS_SCAN);
  if (markNotificationRelationMissing(ACTIVITY_TABLE, error) || error) return [];
  return parseActivityRows(data);
}

function parseActivityRows(data: unknown): NotificationActivityRow[] {
  if (!Array.isArray(data)) return [];
  const rows: NotificationActivityRow[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== "object") continue;
    const row = raw as Record<string, unknown>;
    if (typeof row.event_id !== "string") continue;
    if (typeof row.event_type !== "string" || !isNotificationEventType(row.event_type)) continue;
    const occurredAt =
      typeof row.occurred_at === "string"
        ? row.occurred_at
        : typeof row.created_at === "string"
          ? row.created_at
          : null;
    if (!occurredAt) continue;
    const href = typeof row.href === "string" ? row.href : "";
    rows.push({
      event_id: row.event_id,
      event_type: row.event_type,
      occurred_at: occurredAt,
      request_id:
        typeof row.request_id === "number"
          ? row.request_id
          : typeof row.request_id === "string" && /^\d+$/.test(row.request_id)
            ? Number(row.request_id)
            : null,
      conversation_key:
        typeof row.conversation_key === "string" ? row.conversation_key : conversationKeyFromHref(href),
      headline: typeof row.headline === "string" ? row.headline : null,
    });
  }
  return rows;
}

let viewerCache: { key: string; viewer: Promise<NotificationViewer | null> } | null = null;

function viewerKeyOf(row: { userId: string; role: string; tenantId: number | null; staffId: number | null }): string {
  return `${row.userId}:${row.role}:${row.tenantId ?? ""}:${row.staffId ?? ""}`;
}

/** Drop the cached viewer after sign-out, role change, or a relationship change. */
export function invalidateNotificationViewer(): void {
  viewerCache = null;
}

/** The signed-in user with their role and linked tenant / staff record, or null. Cached per identity. */
export async function currentNotificationViewer(): Promise<NotificationViewer | null> {
  const {
    data: { session },
  } = await supabase.auth.getSession();
  const userId = session?.user.id ?? null;
  if (!userId) {
    viewerCache = null;
    return null;
  }
  if (!viewerCache || !viewerCache.key.startsWith(userId)) {
    const viewer = (async (): Promise<NotificationViewer | null> => {
      const { data, error } = await supabase
        .from("user_roles")
        .select("role, tenant_id, staff_id")
        .eq("user_id", userId)
        .maybeSingle();
      if (error || !data?.role) return null;
      return {
        role: data.role as AppRole,
        userId,
        tenantId: data.tenant_id ?? null,
        staffId: data.staff_id ?? null,
      };
    })();
    viewerCache = { key: userId, viewer };
    void viewer.then((resolved) => {
      if (!resolved) {
        if (viewerCache?.viewer === viewer) viewerCache = null;
        return;
      }
      if (viewerCache?.viewer === viewer) {
        viewerCache = {
          key: viewerKeyOf({
            userId,
            role: resolved.role,
            tenantId: resolved.tenantId,
            staffId: resolved.staffId,
          }),
          viewer,
        };
      }
    });
  }
  return viewerCache.viewer;
}

export interface NotificationsSnapshot {
  items: NotificationItemData[];
  /** Kept so a message row can be marked read through its conversation. */
  inbox: InboxConversation[];
}

/** Everything the bell shows for `viewer`. */
export async function loadNotifications(
  viewer: NotificationViewer,
  opts?: { propertyNames?: ReadonlyMap<number, string>; now?: Date },
): Promise<NotificationsSnapshot> {
  const now = opts?.now ?? new Date();
  const since = new Date(now.getTime() - NOTIFICATION_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString();
  const none = Promise.resolve({ data: [] as never[], error: null });
  const toStatuses = viewer.role === "landlord" ? ["Closed"] : ["Scheduled", "In Progress", "Closed"];
  const historySelect =
    "id, created_at, maintenance_request_id, from_status, to_status, changed_by_user_id, changed_by_role";

  const [inbox, history, reopens, urgent, reads, activityRows] = await Promise.all([
    loadInbox(viewer),
    supabase
      .from("MaintenanceRequestStatusHistory")
      .select(historySelect)
      .in("to_status", toStatuses)
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(STATUS_SCAN),
    supabase
      .from("MaintenanceRequestStatusHistory")
      .select(historySelect)
      .eq("from_status", "Closed")
      .in("to_status", ["Open", "Scheduled"])
      .gte("created_at", since)
      .order("created_at", { ascending: false })
      .limit(STATUS_SCAN),
    viewer.role === "landlord"
      ? supabase
          .from("MaintenanceRequests")
          .select(REQUEST_COLUMNS)
          .in("priority", ["High", "Urgent"])
          .gte("created_at", since)
          .order("created_at", { ascending: false })
          .limit(URGENT_SCAN)
      : none,
    supabase.from("NotificationReads").select("item_key, read_at"),
    loadActivityRows(),
  ]);
  fail(history.error);
  fail(reopens.error);
  fail(urgent.error);
  fail(reads.error);

  const statusEvents = [
    ...((history.data ?? []) as StatusEventRow[]),
    ...((reopens.data ?? []) as StatusEventRow[]),
  ].filter((row, index, all) => all.findIndex((other) => other.id === row.id) === index);
  const urgentRows = (urgent.data ?? []) as NotificationRequestRow[];

  // Titles for the requests the other sources name (one lookup, bounded).
  const known = new Set(urgentRows.map((r) => r.id));
  const wanted = new Set<number>();
  for (const event of statusEvents) if (!known.has(event.maintenance_request_id)) wanted.add(event.maintenance_request_id);
  for (const row of activityRows) {
    if (row.request_id != null && !known.has(row.request_id)) wanted.add(row.request_id);
  }
  if (hasRequestConversations(viewer.role)) {
    const recent = inbox
      .filter((c): c is Extract<InboxConversation, { kind: "request" }> => c.kind === "request")
      .sort((a, b) => ms(b.last.at) - ms(a.last.at))
      .slice(0, MESSAGE_CAP);
    for (const c of recent) if (!known.has(c.requestId)) wanted.add(c.requestId);
  }
  const ids = [...wanted].slice(0, STATUS_SCAN + MESSAGE_CAP);
  // The lookup starts only after the first batch returns. A role switch can
  // sign out in that gap; sending it then is a 401 with no session.
  if (ids.length > 0) {
    const {
      data: { session },
    } = await supabase.auth.getSession();
    if (session?.user.id !== viewer.userId) return { inbox: [], items: [] };
  }
  const lookup = ids.length
    ? await supabase.from("MaintenanceRequests").select(REQUEST_COLUMNS).in("id", ids)
    : { data: [] as NotificationRequestRow[], error: null };
  fail(lookup.error);

  return {
    inbox,
    items: buildNotifications({
      viewer,
      inbox,
      statusEvents,
      urgent: urgentRows,
      requests: (lookup.data ?? []) as NotificationRequestRow[],
      reads: (reads.data ?? []) as NotificationReadRow[],
      activity: activityRows,
      propertyNames: opts?.propertyNames,
      now,
    }),
  };
}

/** Save that the reader opened one row. Message rows mark their conversation read. */
export async function markNotificationRead(
  item: NotificationItemData,
  snapshot: NotificationsSnapshot,
  viewer: InboxViewer,
): Promise<void> {
  if (item.id.startsWith("msg:")) {
    const conversation = snapshot.inbox.find((c) => `msg:${c.key}` === item.id);
    if (conversation?.unread) await markConversationRead(conversation, conversation.last.at, viewer);
    return;
  }
  const { error } = await supabase
    .from("NotificationReads")
    .upsert({ item_key: item.id, read_at: new Date().toISOString() }, { onConflict: "user_id,item_key" });
  fail(error);
}

/**
 * Conversations "Mark all read" marks: every unread one in the inbox, not only
 * the newest few the bell shows (it caps message rows), so the Messages badge
 * and inbox clear along with the bell.
 */
export function conversationsToMarkRead(snapshot: Pick<NotificationsSnapshot, "inbox">) {
  return snapshot.inbox.filter((c) => c.unread);
}

/**
 * "Mark all read": every unread conversation is read through its latest
 * message (so Messages agrees), and the '*' point moves up to the newest
 * event shown — a server time, so an event that lands meanwhile stays unread.
 * Per-row marks at or before that point are dropped to keep the table small;
 * newer ones stay.
 */
export async function markAllNotificationsRead(
  snapshot: NotificationsSnapshot,
  viewer: InboxViewer,
): Promise<void> {
  const conversations = conversationsToMarkRead(snapshot);
  const newest = snapshot.items
    .filter((i) => !i.id.startsWith("msg:"))
    .reduce<string | null>((best, i) => (i.at && ms(i.at) > ms(best) ? i.at : best), null);

  const writes: Promise<unknown>[] = conversations.map((c) => markConversationRead(c, c.last.at, viewer));
  if (newest) {
    writes.push(
      (async () => {
        const { error } = await supabase
          .from("NotificationReads")
          .upsert({ item_key: READ_ALL_KEY, read_at: newest }, { onConflict: "user_id,item_key" });
        fail(error);
        // Drop per-row marks the new point already covers; best effort. A
        // mark newer than the point (an event read meanwhile) is kept.
        await supabase
          .from("NotificationReads")
          .delete()
          .neq("item_key", READ_ALL_KEY)
          .lte("read_at", newest);
      })(),
    );
  }
  const results = await Promise.allSettled(writes);
  const failed = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
  if (failed) throw failed.reason instanceof Error ? failed.reason : new Error(String(failed.reason));
}
