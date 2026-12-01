import { useEffect, useRef, useState, type Dispatch, type SetStateAction } from "react";
import type { AppStateValue } from "@/hooks/use-app-state";
import * as data from "@/lib/data";
import type { MaintenancePhoto, WorkOrder } from "@/types";
import { photoSlotsLeft, takePhotoFiles } from "../work-order-status";
import type { PendingPhoto } from "./photo-tiles";
import type { RequestBannerMessage } from "./use-request-detail";

let pendingSeq = 0;

export interface UseRequestPhotoUploadsOptions {
  /** The page's request id: leaving it frees the previews. */
  id: number;
  app: AppStateValue;
  /** The loaded request; null while loading (the upload callbacks are null then). */
  order: WorkOrder | null;
  isWorker: boolean;
  photos: MaintenancePhoto[];
  setPhotos: Dispatch<SetStateAction<MaintenancePhoto[]>>;
  /** completionProof().since: a worker's photo slots count from here. */
  proofSince: number | null;
  /** In the Complete dialog the tiles say it all: no banner. */
  quiet: boolean;
  refresh: () => void;
  retryPhotos: () => Promise<void>;
  setBanner: Dispatch<SetStateAction<RequestBannerMessage | null>>;
}

/**
 * Photo uploads: each picked file shows as a tile (uploading → photo, or
 * "Upload failed — Retry"). The data layer removes the row when the file
 * does not make it, so a failed upload never counts as proof.
 *
 * `pending` and `uploading` are always there; the callbacks are null until
 * the request has loaded.
 */
export function useRequestPhotoUploads({
  id,
  app,
  order,
  isWorker,
  photos,
  setPhotos,
  proofSince,
  quiet,
  refresh,
  retryPhotos,
  setBanner,
}: UseRequestPhotoUploadsOptions) {
  const [uploading, setUploading] = useState(false);
  /** Uploads picked in this session that are in flight or failed. */
  const [pending, setPending] = useState<PendingPhoto[]>([]);
  const pendingFiles = useRef(new Map<string, File>());

  // Free the previews' object URLs when the page goes away.
  useEffect(() => {
    const files = pendingFiles.current;
    return () => {
      setPending((items) => {
        for (const item of items) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
        return [];
      });
      files.clear();
    };
  }, [id]);

  if (!order) return { pending, uploading, callbacks: null };
  const current = order;

  const success = (message: string) => setBanner({ tone: "success", message });
  const failure = (message: string) => setBanner({ tone: "error", message });

  function setPendingStatus(key: string, status: PendingPhoto["status"]) {
    setPending((items) => items.map((item) => (item.key === key ? { ...item, status } : item)));
  }

  function dropPending(key: string) {
    pendingFiles.current.delete(key);
    setPending((items) => {
      const gone = items.find((item) => item.key === key);
      if (gone?.previewUrl) URL.revokeObjectURL(gone.previewUrl);
      return items.filter((item) => item.key !== key);
    });
  }

  /** Upload the files behind these pending keys, one after another. True when all made it. */
  async function uploadPending(keys: string[]): Promise<boolean> {
    setUploading(true);
    let added = 0;
    let failed = 0;
    try {
      for (const key of keys) {
        const file = pendingFiles.current.get(key);
        if (!file) continue;
        setPendingStatus(key, "uploading");
        try {
          const saved = await app.uploadMaintenancePhoto(current.id, file);
          added += 1;
          dropPending(key);
          // Show (and count) it at once; the silent reload below confirms it.
          setPhotos((list) => (list.some((p) => p.id === saved.id) ? list : [...list, saved]));
        } catch {
          failed += 1;
          setPendingStatus(key, "failed");
        }
      }
    } finally {
      setUploading(false);
      if (added > 0) refresh();
    }
    // In the Complete dialog the tiles say it all; elsewhere confirm with the banner.
    if (!quiet) {
      if (failed > 0) failure(failed === 1 ? "A photo didn't upload. Use Retry on it." : `${failed} photos didn't upload. Use Retry on them.`);
      else if (added > 0) success(added === 1 ? "Photo added." : `${added} photos added.`);
    }
    return failed === 0;
  }

  function addPhotos(files: FileList | File[]) {
    const inFlight = isWorker ? pending.length : 0;
    const picked = takePhotoFiles(files, Math.max(0, photoSlotsLeft(photos, isWorker, proofSince) - inFlight));
    if (picked.length === 0) return;
    const items: PendingPhoto[] = picked.map((file) => {
      const key = `pending-${++pendingSeq}`;
      pendingFiles.current.set(key, file);
      return {
        key,
        name: file.name || "Photo",
        previewUrl: typeof URL.createObjectURL === "function" ? URL.createObjectURL(file) : null,
        status: "uploading",
      };
    });
    setPending((list) => [...list, ...items]);
    void uploadPending(items.map((item) => item.key));
  }

  function retryPending(key: string) {
    if (uploading) return;
    void uploadPending([key]);
  }

  /** A saved photo whose file never arrived: upload a file into the same photo. */
  async function retryMissing(photo: MaintenancePhoto, file: File) {
    setUploading(true);
    try {
      await data.retryMissingMaintenancePhoto(photo, file);
      await retryPhotos();
      if (!quiet) success("Photo added.");
    } catch {
      failure("That photo still didn't upload. Try again.");
    } finally {
      setUploading(false);
    }
  }

  return {
    pending,
    uploading,
    callbacks: { addPhotos, retryPending, dropPending, retryMissing },
  };
}
