import { createContext, useContext } from "react";

/**
 * Who is looking at the page: the signed-in user's id and portal role.
 *
 * Used to key per-person, per-role UI preferences (e.g. which home-screen
 * sections are collapsed) so one account's choices never leak into another
 * account — or into the same person's other role — on a shared device.
 * `null` outside the signed-in shell (tests, previews).
 */
export type ViewerScope = { userId: string; role: string };

export const ViewerScopeContext = createContext<ViewerScope | null>(null);

export function useViewerScope(): ViewerScope | null {
  return useContext(ViewerScopeContext);
}
