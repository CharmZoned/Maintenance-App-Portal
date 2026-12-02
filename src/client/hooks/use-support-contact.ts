import { useEffect, useSyncExternalStore } from "react";
import { supabase } from "@/lib/supabase";
import { getOfficeContact } from "@/lib/data";
import {
  SUPPORT_CONTACT,
  resolveOfficeSupportContact,
  type SupportContact,
} from "@/lib/support-contact";

/**
 * The office contact every support and urgent-repair surface shows.
 *
 * Starts from the build-time VITE_SUPPORT_* values, then — for a signed-in
 * user — reads the `OfficeContact` row once and fills each line from it,
 * keeping the env value for any field the row leaves blank. RLS returns no row
 * to pending, rejected or suspended users, and a failed read keeps the env
 * values, so the notice never disappears.
 */

let current: SupportContact = SUPPORT_CONTACT;
let loadedFor: string | null | undefined;
let generation = 0;
const listeners = new Set<() => void>();

function publish(next: SupportContact) {
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function snapshot() {
  return current;
}

async function load(force: boolean): Promise<void> {
  let userId: string | null = null;
  try {
    const { data } = await supabase.auth.getSession();
    userId = data.session?.user.id ?? null;
  } catch {
    userId = null;
  }
  if (!force && loadedFor === userId) return;
  loadedFor = userId;
  const mine = ++generation;
  if (!userId) {
    publish(SUPPORT_CONTACT);
    return;
  }
  let next: SupportContact;
  try {
    next = resolveOfficeSupportContact(await getOfficeContact(), import.meta.env);
  } catch {
    next = SUPPORT_CONTACT;
  }
  // A later load (another user, or a refresh after a save) wins.
  if (mine === generation) publish(next);
}

/** Re-read the office row, e.g. after an admin saves Office contact. */
export function refreshSupportContact(): Promise<void> {
  return load(true);
}

export function useSupportContact(): SupportContact {
  const contact = useSyncExternalStore(subscribe, snapshot, snapshot);
  useEffect(() => {
    void load(false);
  }, []);
  return contact;
}
