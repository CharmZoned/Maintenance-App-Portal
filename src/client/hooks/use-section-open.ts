import { useState } from "react";
import { useViewerScope, type ViewerScope } from "./use-viewer-scope";

export function sectionStorageKey(scope: ViewerScope, sectionId: string): string | null {
  if (!scope.userId) return null;
  return `lg:section:v1:${JSON.stringify([scope.userId, scope.role, scope.page, sectionId])}`;
}

export function readSectionOpen(key: string | null, defaultOpen: boolean): boolean {
  try {
    const saved = key ? window.localStorage.getItem(key) : null;
    return saved === "true" ? true : saved === "false" ? false : defaultOpen;
  } catch {
    return defaultOpen;
  }
}

/** Defaults are read once per scope/mount. Only an explicit choice is saved. */
export function useSectionOpen(sectionId: string, defaultOpen = false) {
  const scope = useViewerScope();
  const key = sectionStorageKey(scope, sectionId);
  const identity = JSON.stringify([scope.userId, scope.role, scope.page, sectionId]);
  const [state, setState] = useState(() => ({ identity, open: readSectionOpen(key, defaultOpen) }));
  let open = state.open;
  // Prevent even one render showing another account/page's choice.
  if (state.identity !== identity) {
    open = readSectionOpen(key, defaultOpen);
    setState({ identity, open });
  }
  const setOpen = (next: boolean) => {
    setState({ identity, open: next });
    try {
      if (key) window.localStorage.setItem(key, String(next));
    } catch {
      // Browser storage can be unavailable; the current visit still works.
    }
  };
  return { open, setOpen, toggle: () => setOpen(!open) };
}
