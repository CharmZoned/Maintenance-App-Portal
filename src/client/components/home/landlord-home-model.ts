import type { RequestStatus } from "@/components/patterns/status-chip";
import {
  documentScopeLabel,
  formatDocumentDate,
  landlordDocumentRowModel,
  type LandlordDocumentRowModel,
} from "@/lib/landlord-documents";
import { billedSpend, billedSpendText, type BilledRow } from "@/lib/billed-spend";
import { countUnreadConversations, type InboxConversation } from "@/lib/inbox";
import { formatMessageTime, portalInboxThreads } from "@/lib/messages";
import { isOpenRequest, requestNextStep, toRequestStatus } from "@/lib/request-status";
import { daysBetween, formatMoney, toIsoDate } from "@/lib/utils";
import {
  UNIT_READINESS_LABELS,
  type Lease,
  type Property,
  type PropertyDocument,
  type RentCharge,
  type Unit,
  type WorkOrder,
} from "@/types";

export const LEASE_SOON_DAYS = 60;
export const NEW_DOCUMENT_DAYS = 21;
export const ATTENTION_CAP = 5;
export const MAINTENANCE_CAP = 3;
export const MESSAGE_CAP = 3;
export const ACTIVITY_CAP = 6;

export type AttentionTone = "warning" | "info" | "muted";
export type AttentionIcon = "alert" | "calendar" | "wrench" | "building";
export type ActivityIcon = "wrench" | "file" | "dollar";
export type ChipTone = "neutral" | "warning" | "info" | "success";

export type AttentionItem =
  | {
      kind: "link";
      id: string;
      score: number;
      tone: AttentionTone;
      icon: AttentionIcon;
      title: string;
      context: string;
      href: string;
    }
  | {
      kind: "document";
      id: string;
      score: number;
      documentId: number;
      model: LandlordDocumentRowModel;
    };

export type PropertyCardModel = {
  id: number;
  name: string;
  address: string;
  href: string;
  chips: { label: string; tone: ChipTone }[];
  unread: number;
  phoneMeta: string;
};

export type RentCardModel = {
  title: string;
  unavailable: boolean;
  headline: string;
  percent: number;
  caption: string;
  badges: { label: string; tone: ChipTone }[];
  pendingLine: string | null;
};

export type MaintenanceRowModel = {
  id: number;
  title: string;
  href: string;
  status: RequestStatus;
  nextStep?: string;
};

export type ThreadRowModel = {
  id: string;
  name: string;
  preview: string;
  time: string;
  unread: boolean;
  href: string;
  icon: "user" | "wrench";
};

export type ActivityItemModel = {
  id: string;
  icon: ActivityIcon;
  event: string;
  meta: string;
  href?: string;
  at: string;
};

export type ReadyHomeModel = {
  greeting: string;
  subtitle: string;
  kpis: { id: string; label: string; value: string; detail: string; href: string }[];
  attention: AttentionItem[];
  attentionAll: AttentionItem[];
  attentionUrgent: number;
  attentionPartial: boolean;
  properties: PropertyCardModel[];
  rent: RentCardModel;
  maintenance: {
    unavailable: boolean;
    countLine: string;
    /** "Billed: $120 this month · $120 this year"; null when the billed read failed. */
    billedLine: string | null;
    rows: MaintenanceRowModel[];
  };
  messages: { unavailable: boolean; unread: number; threads: ThreadRowModel[] };
  activity: { unavailable: boolean; days: { label: string; items: ActivityItemModel[] }[] };
};

export type PendingPayment = { amount: number; method: string; propertyId: number | null };

export function greetingTitle(now: Date, name: string | null): string {
  const hour = now.getHours();
  const hello = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
  const who = name?.trim();
  return who ? `${hello}, ${who}.` : `${hello}.`;
}

export function portfolioSubtitle(
  kind: "ready" | "empty" | "error",
  counts: { properties: number; units: number },
  now: Date,
): string {
  const month = now.toLocaleDateString(undefined, { month: "long", year: "numeric" });
  if (kind === "error") return month;
  if (kind === "empty") return `No properties linked yet · ${month}`;
  return `${plural(counts.properties, "property", "properties")} · ${plural(counts.units, "unit", "units")} · ${month}`;
}

export function buildReadyHome(input: {
  now: Date;
  name: string | null;
  properties: Property[];
  orders: WorkOrder[] | null;
  /**
   * Requests completed this year, with prices (see `billedSpend`). Defaults to
   * the completed requests in `orders`; null when that read failed.
   */
  billed?: BilledRow[] | null;
  charges: RentCharge[] | null;
  leases: Lease[] | null;
  units: Unit[] | null;
  documents: PropertyDocument[] | null;
  pending: PendingPayment[] | null;
  marketed: Map<number, boolean> | null;
  /** The owner's inbox (lib/inbox.ts); null or absent = it could not be loaded. */
  inbox?: InboxConversation[] | null;
  userId?: string | null;
}): ReadyHomeModel {
  const ids = new Set(input.properties.map((property) => property.id));
  const orders = owned(input.orders, ids);
  const billed = input.billed === undefined ? orders : owned(input.billed, ids);
  const charges =
    owned(input.charges, ids)?.filter((charge) => charge.period === currentPeriodFrom(input.now)) ?? null;
  const leases = owned(input.leases, ids);
  const units = input.units?.filter((unit) => ids.has(unit.property_id)) ?? null;
  const documents = owned(input.documents, ids);
  const pending =
    input.pending?.filter((row) => row.propertyId == null || ids.has(row.propertyId)) ?? null;

  const unitCount = input.properties.reduce((sum, property) => sum + (property.unit_count ?? 0), 0);
  const occupied = input.properties.reduce((sum, property) => sum + (property.occupied_count ?? 0), 0);
  const vacant = Math.max(0, unitCount - occupied);
  const openOrders = (orders ?? []).filter(isOpenRequest);
  const holdOrders = openOrders.filter((order) => order.status === "on_hold");
  const names = input.properties.map((property) => property.name);
  const nameDetail =
    names.length <= 2 ? names.join(" · ") : `${names.slice(0, 2).join(" · ")} · +${names.length - 2}`;

  const lateByProperty = lateCounts(charges ?? [], input.now);
  // Unread request threads roll up onto the owning property (same inbox rule).
  const unreadByProperty = new Map<number, number>();
  if (orders != null && input.inbox) {
    const propertyByRequest = new Map(
      orders
        .filter((order) => order.property_id != null)
        .map((order) => [order.id, order.property_id as number]),
    );
    for (const conversation of input.inbox) {
      if (conversation.kind !== "request" || !conversation.unread) continue;
      const propertyId = propertyByRequest.get(conversation.requestId);
      if (propertyId == null) continue;
      unreadByProperty.set(propertyId, (unreadByProperty.get(propertyId) ?? 0) + 1);
    }
  }

  const attentionAll = rankAttention({
    now: input.now, properties: input.properties, orders, charges, leases, units,
    documents, marketed: input.marketed,
  });
  return {
    greeting: greetingTitle(input.now, input.name),
    subtitle: portfolioSubtitle("ready", { properties: input.properties.length, units: unitCount }, input.now),
    kpis: [
      {
        id: "properties",
        label: "Properties",
        value: String(input.properties.length),
        detail: nameDetail || "None linked",
        href: "/properties",
      },
      {
        id: "units",
        label: "Units",
        value: String(unitCount),
        detail: `${occupied} occupied · ${vacant} vacant`,
        href: "/properties",
      },
      {
        id: "occupancy",
        label: "Occupancy",
        value: unitCount === 0 ? "—" : `${Math.round((occupied / unitCount) * 100)}%`,
        detail: unitCount === 0 ? "No units yet" : `${occupied} of ${unitCount} occupied`,
        href: "/properties",
      },
      {
        id: "requests",
        label: "Open requests",
        value: orders == null ? "—" : String(openOrders.length),
        detail: orders == null ? "Couldn't load requests" : holdOrders.length ? `${holdOrders.length} on hold` : "None on hold",
        href: "/maintenance",
      },
    ],
    attention: attentionAll.slice(0, ATTENTION_CAP),
    attentionAll,
    attentionUrgent: openOrders.filter((order) => order.priority === "urgent").length,
    attentionPartial: orders == null || charges == null || leases == null || documents == null,
    properties: input.properties.map((property) =>
      propertyCard(property, {
        open: (orders ?? []).filter((order) => order.property_id === property.id && isOpenRequest(order)).length,
        late: lateByProperty.get(property.id) ?? 0,
        unread: unreadByProperty.get(property.id) ?? 0,
        ordersKnown: orders != null,
        chargesKnown: charges != null,
      }),
    ),
    rent: rentCard({
      now: input.now,
      charges,
      vacant,
      pending,
    }),
    maintenance: maintenanceCard(orders, billed, input.now),
    messages: messageCard(input.inbox ?? null, input.userId ?? null, orders, input.now),
    activity:
      orders == null
        ? { unavailable: true, days: [] }
        : {
            unavailable: false,
            days: groupActivity(activityItems({ now: input.now, orders, documents }), input.now),
          },
  };
}

function rankAttention(input: {
  now: Date;
  properties: Property[];
  orders: WorkOrder[] | null;
  charges: RentCharge[] | null;
  leases: Lease[] | null;
  units: Unit[] | null;
  documents: PropertyDocument[] | null;
  marketed: Map<number, boolean> | null;
}): AttentionItem[] {
  const items: AttentionItem[] = [];
  const today = toIsoDate(input.now);

  for (const charge of input.charges ?? []) {
    if (charge.status === "paid" || charge.status === "waived") continue;
    const outstanding = Math.max(0, Number(charge.amount) - Number(charge.amount_paid));
    if (!Number.isFinite(outstanding) || outstanding <= 0) continue;
    const lateByStatus = charge.status === "overdue";
    const lateDays = daysBetween(dayKey(charge.due_date), today);
    const daysKnown = Number.isFinite(lateDays);
    if (!daysKnown && !lateByStatus) continue;
    if (daysKnown && !lateByStatus && lateDays <= 0) continue;
    const days = daysKnown ? Math.max(lateDays, lateByStatus ? 1 : 0) : null;
    const unit = charge.unit_name?.trim();
    const tenant = person(charge.tenant_first_name, charge.tenant_last_name);
    const property = charge.property_name?.trim() || "Property";
    const lateLabel = days == null ? "Overdue" : `Late ${days} ${days === 1 ? "day" : "days"}`;
    items.push({
      kind: "link",
      id: `rent-${charge.id}`,
      score: 1000 + (days ?? 0),
      tone: "warning",
      icon: "alert",
      title:
        days == null
          ? `${unit ? `Unit ${unit} ` : ""}rent overdue · ${formatMoney(outstanding)} outstanding`
          : `${unit ? `Unit ${unit} ` : ""}rent ${days} ${days === 1 ? "day" : "days"} late · ${formatMoney(outstanding)} outstanding`,
      context: [property, tenant, lateLabel].filter(Boolean).join(" · "),
      href: charge.property_id != null ? `/properties/${charge.property_id}` : "/properties",
    });
  }

  for (const lease of input.leases ?? []) {
    if (lease.status !== "active" || !lease.end_date) continue;
    const remaining = daysBetween(today, dayKey(lease.end_date));
    if (!Number.isFinite(remaining) || remaining < 0 || remaining > LEASE_SOON_DAYS) continue;
    const unit = lease.unit_name?.trim();
    const tenant = person(lease.tenant_first_name, lease.tenant_last_name);
    const when = new Date(`${dayKey(lease.end_date)}T00:00:00`).toLocaleDateString(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
      year: "numeric",
    });
    const place = [unit ? `Unit ${unit}` : null, tenant].filter(Boolean).join(" · ");
    items.push({
      kind: "link",
      id: `lease-${lease.id}`,
      score: 800 - remaining,
      tone: "info",
      icon: "calendar",
      title:
        remaining === 0
          ? `Lease ends today${place ? ` · ${place}` : ""}`
          : `Lease ends in ${plural(remaining, "day", "days")}${place ? ` · ${place}` : ""}`,
      context: `Lease ends ${when}`,
      href: lease.property_id != null ? `/properties/${lease.property_id}` : "/properties",
    });
  }

  for (const order of input.orders ?? []) {
    if (!isOpenRequest(order)) continue;
    const urgent = urgentAttention(order);
    if (urgent) {
      items.push(urgent);
      continue;
    }
    if (order.status !== "on_hold") continue;
    const follow = order.next_follow_up_date
      ? new Date(`${dayKey(order.next_follow_up_date)}T00:00:00`).toLocaleDateString(undefined, {
          weekday: "short",
          day: "numeric",
          month: "short",
        })
      : "";
    const reason = order.hold_reason?.trim();
    items.push({
      kind: "link",
      id: `hold-${order.id}`,
      score: 600,
      tone: "muted",
      icon: "wrench",
      title: `${order.title} on hold${follow ? ` · follow-up ${follow}` : ""}`,
      context: [requestLabel(order), order.property_name, reason].filter(Boolean).join(" · "),
      href: `/maintenance/${order.id}`,
    });
  }

  items.push(...vacantItems(input.properties, input.units, input.marketed));

  for (const doc of input.documents ?? []) {
    const age = daysBetween(dayKey(doc.created_at), today);
    const fromOffice = doc.uploaded_by_role === "admin" || doc.uploaded_by_role === "staff";
    if (!fromOffice || age < 0 || age > NEW_DOCUMENT_DAYS) continue;
    const model = landlordDocumentRowModel(doc, { now: input.now });
    items.push({
      kind: "document",
      id: `doc-${doc.id}`,
      score: 200 - age,
      documentId: doc.id,
      model: {
        ...model,
        title: `New document from Landlord Gopher · ${model.title}`,
      },
    });
  }

  return items.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

/**
 * An open Emergency or High-priority request on the owner's property, linking
 * to the request. Emergency outranks everything; High sits just under late
 * rent. It replaces the plain on-hold line for the same request.
 */
function urgentAttention(order: WorkOrder): AttentionItem | null {
  const emergency = order.priority === "urgent";
  if (!emergency && order.priority !== "high") return null;
  const created = Date.parse(order.created_at);
  const unit = order.unit_name?.trim();
  return {
    kind: "link",
    id: `priority-${order.id}`,
    // The band sets the rank; newer requests come first within it.
    score: (emergency ? 3000 : 900) + (Number.isFinite(created) ? created / 1e13 : 0),
    tone: "warning",
    icon: "alert",
    title: `${emergency ? "Emergency" : "High priority"} · ${order.title}`,
    context: [requestLabel(order), order.property_name?.trim(), unit ? `Unit ${unit}` : null, toRequestStatus(order)]
      .filter(Boolean)
      .join(" · "),
    href: `/maintenance/${order.id}`,
  };
}

function vacantItems(
  properties: Property[],
  units: Unit[] | null,
  marketed: Map<number, boolean> | null,
): AttentionItem[] {
  if (units) {
    const byProperty = new Map<number, Unit[]>();
    for (const unit of units) {
      if (unit.status !== "vacant") continue;
      const list = byProperty.get(unit.property_id) ?? [];
      list.push(unit);
      byProperty.set(unit.property_id, list);
    }
    return [...byProperty.entries()].map(([propertyId, vacant]) => {
      const property = properties.find((row) => row.id === propertyId);
      const name = property?.name ?? vacant[0]?.property_name ?? "Property";
      const flags = vacant.map((unit) => marketed?.get(unit.id));
      const notMarketed = marketed != null && flags.every((flag) => flag === false);
      const readiness = new Set(vacant.map((unit) => unit.readiness_status));
      const label = readiness.size === 1 ? UNIT_READINESS_LABELS[vacant[0].readiness_status] : null;
      return {
        kind: "link" as const,
        id: `vacant-${propertyId}`,
        score: 400,
        tone: "muted" as const,
        icon: "building" as const,
        title: `${name} ${plural(vacant.length, "vacant", "vacant")}${notMarketed ? " and not marketed" : ""}`,
        context: label ? `Vacant · ${label}` : "Vacant",
        href: `/properties/${propertyId}`,
      };
    });
  }
  return properties.flatMap((property) => {
    const count = Math.max(0, (property.unit_count ?? 0) - (property.occupied_count ?? 0));
    if (count <= 0) return [];
    return [
      {
        kind: "link" as const,
        id: `vacant-${property.id}`,
        score: 400,
        tone: "muted" as const,
        icon: "building" as const,
        title: `${property.name} ${count} vacant`,
        context: "Vacant",
        href: `/properties/${property.id}`,
      },
    ];
  });
}

function propertyCard(
  property: Property,
  facts: { open: number; late: number; unread: number; ordersKnown: boolean; chargesKnown: boolean },
): PropertyCardModel {
  const units = property.unit_count ?? 0;
  const occupied = property.occupied_count ?? 0;
  const chips: PropertyCardModel["chips"] = [
    { label: plural(units, "unit", "units"), tone: "neutral" },
    { label: `${occupied} of ${units} occupied`, tone: "neutral" },
  ];
  if (facts.chargesKnown && facts.late > 0) chips.push({ label: `Rent · ${facts.late} late`, tone: "warning" });
  if (facts.ordersKnown) {
    chips.push(
      facts.open > 0
        ? { label: plural(facts.open, "open request", "open requests"), tone: "info" }
        : { label: "No open requests", tone: "neutral" },
    );
  }
  const phone = [
    `${occupied} of ${units} occupied`,
    facts.chargesKnown && facts.late > 0 ? `Rent: ${facts.late} late` : null,
    facts.ordersKnown ? `${facts.open} open` : null,
    facts.unread > 0 ? `${facts.unread} unread` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    id: property.id,
    name: property.name,
    address: [property.address, property.city].filter(Boolean).join(", "),
    href: `/properties/${property.id}`,
    chips,
    unread: facts.unread,
    phoneMeta: phone,
  };
}

function rentCard(input: {
  now: Date;
  charges: RentCharge[] | null;
  vacant: number;
  pending: PendingPayment[] | null;
}): RentCardModel {
  const month = input.now.toLocaleDateString(undefined, { month: "long" });
  const title = `Rent · ${month}`;
  if (input.charges == null) {
    return {
      title,
      unavailable: true,
      headline: "",
      percent: 0,
      caption: "",
      badges: [],
      pendingLine: null,
    };
  }
  const active = input.charges.filter((charge) => charge.status !== "waived");
  const expected = active.reduce((sum, charge) => sum + Number(charge.amount), 0);
  const collected = active.reduce((sum, charge) => sum + Number(charge.amount_paid), 0);
  const outstanding = Math.max(0, expected - collected);
  const percent = expected <= 0 ? 0 : Math.min(100, Math.round((collected / expected) * 100));
  const lateCharges = active.filter((charge) => {
    if (charge.status === "paid") return false;
    return charge.status === "overdue" || daysBetween(dayKey(charge.due_date), toIsoDate(input.now)) > 0;
  });
  const lateUnits = new Set(lateCharges.map((charge) => charge.unit_id).filter((id) => id != null)).size || lateCharges.length;
  const paidCount = active.filter((charge) => charge.status === "paid").length;
  const headline =
    expected <= 0
      ? "No rent charges this month"
      : collected >= expected
        ? `All ${formatMoney(expected)} collected`
        : `${formatMoney(collected)} of ${formatMoney(expected)} collected`;
  const caption =
    outstanding <= 0
      ? "Nothing outstanding"
      : lateUnits > 0
        ? `${formatMoney(outstanding)} outstanding · ${plural(lateUnits, "unit", "units")} late`
        : `${formatMoney(outstanding)} outstanding`;
  const badges: RentCardModel["badges"] = [];
  if (active.length > 0) badges.push({ label: `Paid ${paidCount}`, tone: "success" });
  if (lateCharges.length > 0) badges.push({ label: `Late ${lateCharges.length}`, tone: "warning" });
  if (input.vacant > 0) badges.push({ label: `Vacant ${input.vacant}`, tone: "neutral" });
  return {
    title,
    unavailable: false,
    headline,
    percent,
    caption,
    badges,
    pendingLine: pendingLine(input.pending),
  };
}

function pendingLine(pending: PendingPayment[] | null): string | null {
  if (pending == null) return null;
  if (pending.length === 0) return "No payments awaiting verification";
  const total = pending.reduce((sum, row) => sum + row.amount, 0);
  const methods = new Set(pending.map((row) => paymentMethodLabel(row.method)));
  const method = methods.size === 1 ? [...methods][0] : "";
  return method
    ? `Awaiting verification ${formatMoney(total)} · ${method}`
    : `Awaiting verification ${formatMoney(total)}`;
}

function maintenanceCard(
  orders: WorkOrder[] | null,
  billed: BilledRow[] | null,
  now: Date,
): ReadyHomeModel["maintenance"] {
  if (orders == null) {
    return { unavailable: true, countLine: "", billedLine: null, rows: [] };
  }
  const open = orders.filter(isOpenRequest);
  const hold = open.filter((order) => order.status === "on_hold").length;
  return {
    unavailable: false,
    countLine: `${open.length} open · ${hold} on hold`,
    billedLine: billed == null ? null : billedSpendText(billedSpend(billed, now)).line,
    rows: open
      .slice()
      .sort((a, b) => b.created_at.localeCompare(a.created_at))
      .slice(0, MAINTENANCE_CAP)
      .map((order) => ({
        id: order.id,
        title: maintenanceTitle(order),
        href: `/maintenance/${order.id}`,
        status: toRequestStatus(order),
        nextStep: requestNextStep(order),
      })),
  };
}

function messageCard(
  inbox: InboxConversation[] | null,
  userId: string | null,
  orders: WorkOrder[] | null,
  now: Date,
): ReadyHomeModel["messages"] {
  if (inbox == null) return { unavailable: true, unread: 0, threads: [] };
  // Pass orders so request rows use workOrderThreadTitle (MR-… · title), matching Messages.
  const threads = portalInboxThreads({
    viewer: { role: "landlord", userId },
    workOrders: orders ?? [],
    inbox,
  });
  return {
    unavailable: false,
    // The shared count: the same number as the Messages badge and page.
    unread: countUnreadConversations(inbox),
    threads: threads.slice(0, MESSAGE_CAP).map((thread) => ({
      id: thread.id,
      name: thread.title,
      preview: thread.preview,
      time: formatMessageTime(thread.updatedAt, now),
      unread: thread.unread,
      href: `/messages?thread=${encodeURIComponent(thread.id)}`,
      icon: thread.kind === "request" ? "wrench" : "user",
    })),
  };
}

function activityItems(input: {
  now: Date;
  orders: WorkOrder[] | null;
  documents: PropertyDocument[] | null;
}): ActivityItemModel[] {
  const items: ActivityItemModel[] = [];
  for (const order of input.orders ?? []) {
    const tenant = person(order.tenant_first_name, order.tenant_last_name);
    items.push({
      id: `wo-${order.id}`,
      icon: "wrench",
      event: tenant ? `${tenant} reported "${order.title}"` : `Request opened "${order.title}"`,
      meta: activityPlace(order, clock(order.created_at)),
      href: `/maintenance/${order.id}`,
      at: order.created_at,
    });
    if (order.completed_at) {
      items.push({
        id: `wo-done-${order.id}`,
        icon: "wrench",
        event: `"${order.title}" was completed`,
        meta: activityPlace(order, clock(order.completed_at)),
        href: `/maintenance/${order.id}`,
        at: order.completed_at,
      });
    }
  }
  for (const doc of input.documents ?? []) {
    const model = landlordDocumentRowModel(doc, { now: input.now });
    const fromOffice = doc.uploaded_by_role === "admin" || doc.uploaded_by_role === "staff";
    items.push({
      id: `doc-${doc.id}`,
      icon: "file",
      event: fromOffice ? `Landlord Gopher shared "${model.title.replace(/^New document from Landlord Gopher · /, "")}"` : `Document added "${doc.title}"`,
      meta: [doc.property_name, documentScopeLabel(doc), formatDocumentDate(doc.created_at, input.now)]
        .filter(Boolean)
        .join(" · "),
      href: "/documents",
      at: doc.created_at,
    });
  }
  return items
    .filter((item) => item.at)
    .sort((a, b) => b.at.localeCompare(a.at))
    .slice(0, ACTIVITY_CAP);
}

function groupActivity(items: ActivityItemModel[], now: Date): { label: string; items: ActivityItemModel[] }[] {
  const groups: { label: string; items: ActivityItemModel[] }[] = [];
  for (const item of items) {
    const label = dayLabel(item.at, now);
    const last = groups[groups.length - 1];
    if (last && last.label === label) last.items.push(item);
    else groups.push({ label, items: [item] });
  }
  return groups;
}

function lateCounts(charges: RentCharge[], now: Date): Map<number, number> {
  const counts = new Map<number, number>();
  const today = toIsoDate(now);
  for (const charge of charges) {
    if (charge.property_id == null || charge.status === "paid" || charge.status === "waived") continue;
    const late = charge.status === "overdue" || daysBetween(dayKey(charge.due_date), today) > 0;
    if (!late) continue;
    counts.set(charge.property_id, (counts.get(charge.property_id) ?? 0) + 1);
  }
  return counts;
}

function maintenanceTitle(order: WorkOrder): string {
  const where = order.unit_name?.trim() || order.property_name?.trim() || "";
  return `${requestLabel(order)} ${order.title}${where ? ` · ${where}` : ""}`;
}

function activityPlace(order: WorkOrder, when: string): string {
  const place = order.unit_name?.trim()
    ? [order.property_name, order.unit_name.trim()].filter(Boolean).join(" · ")
    : [order.property_name, "common area"].filter(Boolean).join(" · ");
  return [place, when].filter(Boolean).join(" · ");
}

function requestLabel(order: WorkOrder): string {
  const num = order.request_number?.trim();
  if (!num) return `WO-${order.id}`;
  return num.startsWith("#") ? num : `#${num}`;
}

function person(first?: string | null, last?: string | null): string {
  return [first, last].map((part) => part?.trim()).filter(Boolean).join(" ");
}

function owned<T extends { property_id?: number | null }>(rows: T[] | null, ids: Set<number>): T[] | null {
  if (rows == null) return null;
  return rows.filter((row) => row.property_id == null || ids.has(row.property_id));
}

function dayKey(iso: string | null | undefined): string {
  if (!iso) return "";
  if (/^\d{4}-\d{2}-\d{2}/.test(iso)) return iso.slice(0, 10);
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "";
  return toIsoDate(parsed);
}

function dayLabel(iso: string, now: Date): string {
  const key = dayKey(iso);
  const date = key ? new Date(`${key}T00:00:00`) : new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diff = daysBetween(key || toIsoDate(date), toIsoDate(now));
  const weekday = date.toLocaleDateString(undefined, { weekday: "short" });
  const dayMonth = date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  if (diff === 0) return `Today · ${weekday} ${dayMonth}`;
  return `${weekday} ${dayMonth}`;
}

function clock(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime()) || /^\d{4}-\d{2}-\d{2}$/.test(iso)) return "";
  return parsed
    .toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })
    .replace(" AM", " am")
    .replace(" PM", " pm");
}

export function currentPeriodFrom(now: Date): string {
  return toIsoDate(now).slice(0, 7);
}

export function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function paymentMethodLabel(method: string): string {
  switch (method.toLowerCase()) {
    case "zelle":
      return "Zelle";
    case "ach":
      return "ACH";
    case "cash":
      return "Cash";
    case "check":
      return "Check";
    case "credit":
      return "Card";
    default:
      return method;
  }
}

export function firstName(displayName: string | null | undefined, email: string): string | null {
  const named = displayName?.trim().split(/\s+/)[0];
  if (named) return named;
  const local = email.split("@")[0] ?? "";
  const bit = local.split(/[._-]+/).filter(Boolean)[0];
  // "landlord@…" is a role, not a name: greet without one rather than "Landlord".
  if (!bit || ROLE_WORDS.has(bit.toLowerCase())) return null;
  return bit.charAt(0).toUpperCase() + bit.slice(1);
}

const ROLE_WORDS = new Set(["landlord", "owner", "admin", "office", "info", "tenant", "maintenance", "staff"]);
