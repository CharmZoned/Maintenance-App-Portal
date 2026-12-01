/**
 * `useResource`: load one thing, keep it fresh, drop stale answers.
 *
 * - A sequence guard (the same idea as `loadSeq` in use-request-detail.ts)
 *   drops any response from a load that a newer load, a deps change or an
 *   unmount has replaced, so a slow first load never overwrites a reload.
 * - Refetches silently when the window regains focus or the tab becomes
 *   visible, unless the data is younger than `staleMs`.
 * - `reload({ silent })`: a silent reload keeps the data on screen and sets
 *   `refreshing`; a loud one sets `loading`.
 * - `setData` for optimistic or locally-known updates.
 *
 * No dependencies beyond React.
 */
import { useCallback, useEffect, useRef, useState, type DependencyList, type Dispatch, type SetStateAction } from "react";

export interface UseResourceOptions {
  /** Refetch (silently) on window `focus`. Default true. */
  refetchOnFocus?: boolean;
  /** Refetch (silently) when the document becomes visible. Default true. */
  refetchOnVisible?: boolean;
  /** Skip focus / visibility refetches while the last successful load is younger than this. Default 30 s. */
  staleMs?: number;
  /** When false, nothing loads (and focus refetches are off). Default true. */
  enabled?: boolean;
  /** Keep the previous data while loading after a deps change. Default false (data resets to null). */
  keepPreviousData?: boolean;
}

export interface ReloadOptions {
  /** Keep the data on screen and set `refreshing` instead of `loading`. */
  silent?: boolean;
}

export interface ResourceState<T> {
  data: T | null;
  /** The last load's error; cleared when a load succeeds. A failed silent reload keeps `data`. */
  error: Error | null;
  /** A loud load is in flight. */
  loading: boolean;
  /** A silent reload is in flight. */
  refreshing: boolean;
  reload: (opts?: ReloadOptions) => Promise<void>;
  setData: Dispatch<SetStateAction<T | null>>;
}

export const DEFAULT_STALE_MS = 30_000;

function asError(error: unknown): Error {
  if (error instanceof Error) return error;
  return new Error(typeof error === "string" ? error : "Something went wrong.");
}

export function useResource<T>(
  loader: () => Promise<T>,
  deps: DependencyList,
  options: UseResourceOptions = {},
): ResourceState<T> {
  const {
    refetchOnFocus = true,
    refetchOnVisible = true,
    staleMs = DEFAULT_STALE_MS,
    enabled = true,
    keepPreviousData = false,
  } = options;

  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [loading, setLoading] = useState<boolean>(enabled);
  const [refreshing, setRefreshing] = useState(false);

  // The latest loader, without making it a dependency: `deps` decide when to reload.
  const loaderRef = useRef(loader);
  loaderRef.current = loader;

  const seq = useRef(0);
  const inFlight = useRef(false);
  const lastLoadedAt = useRef<number | null>(null);
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;

  const reload = useCallback(async (opts: ReloadOptions = {}) => {
    if (!enabledRef.current) return;
    const mine = ++seq.current;
    inFlight.current = true;
    if (opts.silent) {
      setRefreshing(true);
    } else {
      setLoading(true);
      setError(null);
    }
    try {
      const result = await loaderRef.current();
      if (seq.current !== mine) return;
      lastLoadedAt.current = Date.now();
      setData(() => result);
      setError(null);
    } catch (e) {
      if (seq.current !== mine) return;
      setError(asError(e));
    } finally {
      if (seq.current === mine) {
        inFlight.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, []);

  // Load on mount and whenever deps change; invalidate in-flight loads on change / unmount.
  useEffect(() => {
    if (!keepPreviousData) setData(null);
    lastLoadedAt.current = null;
    if (enabled) {
      void reload();
    } else {
      seq.current += 1;
      inFlight.current = false;
      setLoading(false);
      setRefreshing(false);
    }
    return () => {
      seq.current += 1;
      inFlight.current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, ...deps]);

  useEffect(() => {
    if (!enabled || (!refetchOnFocus && !refetchOnVisible)) return;
    if (typeof window === "undefined") return;
    const maybeRefetch = () => {
      if (inFlight.current) return;
      const at = lastLoadedAt.current;
      if (at !== null && Date.now() - at < staleMs) return;
      void reload({ silent: true });
    };
    const onFocus = () => maybeRefetch();
    const onVisibility = () => {
      if (document.visibilityState === "visible") maybeRefetch();
    };
    if (refetchOnFocus) window.addEventListener("focus", onFocus);
    if (refetchOnVisible && typeof document !== "undefined") document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("focus", onFocus);
      if (typeof document !== "undefined") document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [enabled, refetchOnFocus, refetchOnVisible, staleMs, reload]);

  return { data, error, loading, refreshing, reload, setData };
}
