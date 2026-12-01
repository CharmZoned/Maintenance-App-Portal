import { useCallback, useState } from "react";
import { useViewerScope } from "./use-viewer-scope";

/**
 * Open/closed state for a collapsible home-screen section, remembered per
 * account and role in this browser.
 *
 * Rules (mobile home redesign, shared behavior):
 * - Until the person toggles a section, it uses `defaultOpen`. The default is
 *   read once, when the section mounts, so a later data refresh never flips
 *   it open or shut under the reader. Mount the section once its data is
 *   ready if the default depends on that data.
 * - Once they toggle it, their choice wins on every later visit — even when
 *   new urgent work arrives. Urgency is shown in the collapsed header instead
 *   (see CollapsibleSection `status`), never by re-opening the section.
 * - Stored in localStorage under `lg-home-sections:v1:<userId>:<role>:<page>`.
 *   Storage failures (private mode, quota) fall back to in-memory state.
 */
const STORAGE_PREFIX = "lg-home-sections:v1";

export function sectionStorageKey(userId: string, role: string, page: string): string {
  return `${STORAGE_PREFIX}:${userId}:${role}:${page}`;
}

function readStore(key: string | null): Record<string, boolean> {
  if (!key || typeof window === "undefined") return {};
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object") return {};
    const out: Record<string, boolean> = {};
    for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof v === "boolean") out[k] = v;
    }
    return out;
  } catch {
    return {};
  }
}

function writeStore(key: string | null, sectionId: string, open: boolean): void {
  if (!key || typeof window === "undefined") return;
  try {
    const next = { ...readStore(key), [sectionId]: open };
    window.localStorage.setItem(key, JSON.stringify(next));
  } catch {
    /* storage unavailable — keep the in-memory choice only */
  }
}

/**
 * @param page      Stable page key, e.g. "admin-dashboard", "landlord-home".
 * @param sectionId Stable section key within the page, e.g. "attention".
 * @param defaultOpen Initial state when the person has never toggled it.
 */
export function useSectionOpen(
  page: string,
  sectionId: string,
  defaultOpen: boolean,
): [open: boolean, setOpen: (open: boolean) => void] {
  const scope = useViewerScope();
  const key = scope ? sectionStorageKey(scope.userId, scope.role, page) : null;
  const [open, setOpenState] = useState<boolean>(() => {
    const stored = readStore(key)[sectionId];
    return typeof stored === "boolean" ? stored : defaultOpen;
  });
  const setOpen = useCallback(
    (next: boolean) => {
      setOpenState(next);
      writeStore(key, sectionId, next);
    },
    [key, sectionId],
  );
  return [open, setOpen];
}
