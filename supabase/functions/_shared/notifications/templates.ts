import type { ClaimedDelivery } from "./types.ts";

const GENERIC_BODY = "You have a new notification.";

const COPY: Record<string, { subject: string; body: string }> = {
  "request.created": {
    subject: "New Maintenance Request",
    body: "A new maintenance request is waiting in Landlord Gopher.",
  },
  "request.assigned": {
    subject: "Maintenance Request Assigned",
    body: "A maintenance request was assigned to you.",
  },
  "visit.scheduled": {
    subject: "Visit Scheduled",
    body: "A maintenance visit was scheduled.",
  },
  "visit.rescheduled": {
    subject: "Visit Rescheduled",
    body: "A maintenance visit time was updated.",
  },
  "work.started": {
    subject: "Work Started",
    body: "Work on a maintenance request has started.",
  },
  "work.completed": {
    subject: "Work Completed",
    body: "A maintenance request was marked completed.",
  },
  "request.reopened": {
    subject: "Maintenance Request Reopened",
    body: "A maintenance request was reopened.",
  },
  "request.released": {
    subject: "Assignment Released",
    body: "A technician released their assignment on a maintenance request.",
  },
  "request.urgent": {
    subject: "High-Priority or Emergency Maintenance Request",
    body: "A new High Priority or Emergency maintenance request was submitted.",
  },
  "office.message": {
    subject: "New Message",
    body: "You have a new message.",
  },
  "request.message": {
    subject: "New Message",
    body: "You have a new message.",
  },
  "chat.office_message": {
    subject: "New Message",
    body: "You have a new message.",
  },
  "chat.request_comment": {
    subject: "New Message",
    body: "You have a new message.",
  },
};

const ALLOWED_PATH = /^\/(maintenance(?:\/\d+)?|messages|home|dashboard|account)(?:\?[A-Za-z0-9_=&%.:-]{0,200})?$/;

export function eventCopy(eventType: string): { subject: string; body: string } {
  return COPY[eventType] ?? { subject: "Landlord Gopher", body: GENERIC_BODY };
}

export function allowlistedPath(path: string | null | undefined): string {
  const raw = (path ?? "/home").trim();
  if (!raw.startsWith("/")) return "/home";
  if (raw.includes("://") || raw.startsWith("//") || raw.includes("\\")) return "/home";
  if (!ALLOWED_PATH.test(raw)) return "/home";
  return raw;
}

export function absoluteLink(portalOrigin: string, path: string): string {
  const origin = portalOrigin.replace(/\/+$/, "");
  const dest = allowlistedPath(path);
  if (!origin.startsWith("https://")) return dest;
  return `${origin}${dest}`;
}

export function renderEmail(item: ClaimedDelivery, portalOrigin: string): {
  subject: string;
  text: string;
  html: string;
} {
  const copy = eventCopy(item.eventType);
  const href = absoluteLink(portalOrigin, item.destinationPath);
  const text = `${copy.body}\n\nOpen: ${href}\n`;
  const html = `<!doctype html><html><body style="font-family:sans-serif;line-height:1.5">
<p>${escapeHtml(copy.body)}</p>
<p><a href="${escapeHtml(href)}">Open in Landlord Gopher</a></p>
</body></html>`;
  return { subject: copy.subject, text, html };
}

export function renderPushPayload(item: ClaimedDelivery): {
  title: string;
  body: string;
  tag: string;
  dest: string;
  eventId: string;
  data: { eventId: string; path: string; dest: string };
} {
  const copy = eventCopy(item.eventType);
  const dest = allowlistedPath(item.destinationPath);
  return {
    title: "Landlord Gopher",
    body: copy.body,
    tag: item.eventId,
    dest,
    eventId: item.eventId,
    data: { eventId: item.eventId, path: dest, dest },
  };
}

export function pushTtlSeconds(eventType: string): number {
  switch (eventType) {
    case "visit.scheduled":
    case "visit.rescheduled":
      return 6 * 60 * 60;
    case "office.message":
    case "request.message":
    case "chat.office_message":
    case "chat.request_comment":
      return 60 * 60;
    case "request.urgent":
      return 24 * 60 * 60;
    default:
      return 12 * 60 * 60;
  }
}

export function pushUrgency(eventType: string): "very-low" | "low" | "normal" | "high" {
  if (eventType === "request.urgent") return "high";
  if (
    eventType === "office.message" ||
    eventType === "request.message" ||
    eventType === "chat.office_message" ||
    eventType === "chat.request_comment"
  ) {
    return "normal";
  }
  return "low";
}

export function isMessageEvent(eventType: string): boolean {
  return (
    eventType === "office.message" ||
    eventType === "request.message" ||
    eventType === "chat.office_message" ||
    eventType === "chat.request_comment"
  );
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
