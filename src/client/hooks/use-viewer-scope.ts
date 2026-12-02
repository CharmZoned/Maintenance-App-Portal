import { createContext, useContext } from "react";

export interface ViewerScope {
  userId: string | null;
  role: string;
  page: string;
  /** The shell's live inbox count; undefined means unavailable/loading. */
  unreadMessages?: number;
}

const ViewerScopeContext = createContext<ViewerScope>({ userId: null, role: "preview", page: "/" });
export const ViewerScopeProvider = ViewerScopeContext.Provider;
export const useViewerScope = () => useContext(ViewerScopeContext);
