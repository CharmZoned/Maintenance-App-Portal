/**
 * Allowlisted notification destinations. Email links and Web Push taps may
 * only open these relative routes. Keep the regexes here in sync with public/sw.js.
 */
import { parseRoute, splitLocation } from "../hooks/use-router";
import { isAccountSection } from "./account-sections";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const THREAD = /^(wo:\d+|office:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;
const DIGITS = /^\d+$/;
const OFFICE_PARAM = /^(me|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i;

const MESSAGES_KEYS = new Set(["thread", "request", "office", "regarding"]);

function allowedMessagesValue(key: string, value: string): boolean {
  switch (key) {
    case "thread":
      return THREAD.test(value);
    case "request":
    case "regarding":
      return DIGITS.test(value);
    case "office":
      return OFFICE_PARAM.test(value);
    default:
      return false;
  }
}

/**
 * Keep only allowlisted query keys/values for a portal pathname.
 * Unknown keys are dropped (not rejected), so a stray `utm_` cannot open-redirect.
 */
export function allowlistedSearch(pathname: string, search: string): string {
  const route = parseRoute(pathname);
  const raw = search.startsWith("?") ? search.slice(1) : search;
  if (!raw) return "";
  const params = new URLSearchParams(raw);
  const kept = new URLSearchParams();
  if (route.name === "messages") {
    for (const [key, value] of params) {
      if (!MESSAGES_KEYS.has(key)) continue;
      if (!allowedMessagesValue(key, value)) continue;
      kept.set(key, value);
    }
  }
  if (route.name === "account") {
    // Account settings deep links: only a known section id (role checks happen on the page).
    const section = params.get("section");
    if (isAccountSection(section)) kept.set("section", section);
  }
  const qs = kept.toString();
  return qs ? `?${qs}` : "";
}

/** Relative path + allowlisted search, or null when the destination is not a portal route. */
export function allowlistedDestination(candidate: string | null | undefined): string | null {
  if (candidate == null || candidate.length === 0) return null;
  if (/[\0\r\n\t\v\f]/.test(candidate)) return null;
  let path: string;
  let search = "";
  try {
    if (candidate.startsWith("/")) {
      const split = splitLocation(candidate);
      path = split.pathname;
      search = split.search;
    } else {
      const url = new URL(candidate);
      const origin = typeof window !== "undefined" ? window.location.origin : "";
      if (!origin || url.origin !== origin) return null;
      path = url.pathname;
      search = url.search;
    }
  } catch {
    return null;
  }
  if (!path.startsWith("/") || path.startsWith("//") || path.includes("//")) return null;
  const route = parseRoute(path);
  if (route.name === "not-found") return null;
  if (route.name !== "messages" && route.name !== "request") {
    return path;
  }
  return `${path}${allowlistedSearch(path, search)}`;
}

export function messagesThreadHref(threadKey: string): string {
  return `/messages?thread=${encodeURIComponent(threadKey)}`;
}

export function requestHref(requestId: number): string {
  return `/maintenance/${requestId}`;
}

export function isUuid(value: string): boolean {
  return UUID.test(value);
}
