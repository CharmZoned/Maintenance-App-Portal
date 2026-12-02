import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ArrowDown, ArrowLeft, ArrowUp, ExternalLink, ImagePlus, RotateCcw, Star, Trash2 } from "lucide-react";
import { useApp } from "@/context";
import { PageShell } from "@/components/page-shell";
import { ErrorRetry, SkeletonRow, SuccessNotice } from "@/components/patterns";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { ListingPreview, type PreviewPhoto } from "@/components/listings/listing-preview";
import { TakeDownDialog } from "@/components/listings/take-down-dialog";
import { unitWord } from "@/components/listings/listings-page";
import * as data from "@/lib/data";
import {
  EMPTY_LISTING_FIELDS,
  LISTING_PHOTO_TYPES,
  LISTING_PROPERTY_TYPES,
  LISTING_PROPERTY_TYPE_LABELS,
  ListingConflictError,
  MARKETING_SITE_URL,
  MAX_LISTING_PHOTOS,
  draftFromPublished,
  isStructuralBlocker,
  listingFieldProblems,
  listingPhotoFileProblem,
  marketingListingUrl,
  normalizeListingFields,
  rentChange,
  sameListingContent,
  withOneCover,
  type ListingDraft,
  type ListingDraftPhoto,
  type ListingFields,
  type ListingPropertyType,
  type PublishedListing,
  type UnitListingEvent,
  type UnitListingStatus,
} from "@/lib/listing-publishing";
import { cn, formatDate, formatMoney } from "@/lib/utils";
import { PROPERTY_TYPE_LABELS, UNIT_READINESS_LABELS, type Property, type Unit } from "@/types";

/**
 * Listing editor (admin, `/listings/:unitId`).
 *
 * The unit's facts are read only. The admin edits the public copy, asking
 * rent, availability, photos and the private inquiry contact, saves drafts
 * (each save is a new revision), previews the saved draft, and publishes it.
 * The live listing does not change until a draft is published. Rules and
 * order of operations: docs/ux-ui-plans/Website Listing Publishing.md.
 */

interface FormState {
  headline: string;
  description: string;
  rent: string;
  neighborhood: string;
  available_on: string;
  listing_property_type: ListingPropertyType | "";
  inquiry_email: string;
  inquiry_phone: string;
}

type PhotoState = "ready" | "uploading" | "failed";

interface EditorPhoto extends ListingDraftPhoto {
  key: string;
  state: PhotoState;
  progress: number;
  error?: string;
  /** Kept so a failed upload can be retried. */
  file?: File;
  /** A local preview while uploading (object URL). */
  localUrl?: string;
}

interface Loaded {
  unit: Unit;
  property: Property;
  published: PublishedListing;
  status: UnitListingStatus | null;
  events: UnitListingEvent[];
}

function toForm(fields: ListingFields): FormState {
  return {
    headline: fields.headline ?? "",
    description: fields.description ?? "",
    rent: fields.market_rent == null ? "" : String(fields.market_rent),
    neighborhood: fields.neighborhood ?? "",
    available_on: fields.available_on ?? "",
    listing_property_type: fields.listing_property_type ?? "",
    inquiry_email: fields.inquiry_email ?? "",
    inquiry_phone: fields.inquiry_phone ?? "",
  };
}

function fromForm(form: FormState): ListingFields {
  const rent = form.rent.trim() === "" ? null : Number(form.rent.replace(/[$,\s]/g, ""));
  return normalizeListingFields({
    headline: form.headline,
    description: form.description,
    market_rent: rent == null || Number.isNaN(rent) ? null : rent,
    neighborhood: form.neighborhood,
    available_on: form.available_on,
    listing_property_type: form.listing_property_type || null,
    inquiry_email: form.inquiry_email,
    inquiry_phone: form.inquiry_phone,
  });
}

function readyPhoto(p: ListingDraftPhoto): EditorPhoto {
  return { ...p, key: `${p.bucket}:${p.path}`, state: "ready", progress: 1 };
}

function photoUrlKey(p: Pick<ListingDraftPhoto, "bucket" | "path">): string {
  return `${p.bucket}:${p.path}`;
}

async function imageSize(file: File): Promise<{ width: number; height: number }> {
  if (typeof createImageBitmap === "function") {
    try {
      const bitmap = await createImageBitmap(file);
      const size = { width: bitmap.width, height: bitmap.height };
      bitmap.close();
      return size;
    } catch {
      /* fall back to an <img> */
    }
  }
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      resolve({ width: img.naturalWidth, height: img.naturalHeight });
      URL.revokeObjectURL(url);
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error("This file could not be read as an image."));
    };
    img.src = url;
  });
}

const PHONE_STICKY = "sticky bottom-0 z-10 -mx-4 border-t border-border bg-background/95 px-4 py-3 backdrop-blur md:mx-0 md:rounded-md md:border";

export function ListingEditorPage({ unitId, navigate }: { unitId: number; navigate: (to: string) => void }) {
  const { setError } = useApp();
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  const [form, setForm] = useState<FormState>(toForm(EMPTY_LISTING_FIELDS));
  const [photos, setPhotos] = useState<EditorPhoto[]>([]);
  const [savedDraft, setSavedDraft] = useState<ListingDraft | null>(null);
  /** Content the dirty check compares with: the latest saved draft, or the starting point. */
  const [baseline, setBaseline] = useState<{ fields: ListingFields; photos: ListingDraftPhoto[] }>({
    fields: EMPTY_LISTING_FIELDS,
    photos: [],
  });
  const [draftBlockers, setDraftBlockers] = useState<string[]>([]);
  const [urls, setUrls] = useState<Map<string, string>>(new Map());

  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<keyof ListingFields, string>>>({});
  const [notice, setNotice] = useState<{ message: string; publicUrl?: string | null } | null>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [publishOpen, setPublishOpen] = useState(false);
  const [takeDownOpen, setTakeDownOpen] = useState(false);
  const [leaveTo, setLeaveTo] = useState<string | null>(null);

  /** Draft files uploaded or saved in this session; removing an unsaved one deletes its file. */
  const savedPaths = useRef(new Set<string>());
  const uploads = useRef(new Map<string, AbortController>());
  const fileInput = useRef<HTMLInputElement>(null);

  // ── Load ────────────────────────────────────────────────────────────
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoadFailed(false);
        setNotFound(false);
        setLoaded(null);
        const published = await data.getPublishedListing(unitId).catch((err: Error) => {
          if (/0 rows|no rows|not found|multiple \(or no\) rows/i.test(err.message)) return null;
          throw err;
        });
        if (!published) {
          if (!cancelled) setNotFound(true);
          return;
        }
        const [property, units, statusRows, draft, events] = await Promise.all([
          data.getProperty(published.property_id),
          data.listUnits(published.property_id),
          data.listUnitListingStatus(),
          data.getLatestListingDraft(unitId),
          data.listListingEvents(unitId),
        ]);
        if (cancelled) return;
        const unit = units.find((u) => u.id === unitId);
        if (!unit) {
          setNotFound(true);
          return;
        }
        const status = statusRows.find((r) => r.unit_id === unitId) ?? null;
        setLoaded({ unit, property, published, status, events });

        let start: { fields: ListingFields; photos: ListingDraftPhoto[] };
        if (draft) {
          start = { fields: draft, photos: draft.photos };
        } else if (published.marketed || published.headline || published.photos.length > 0) {
          start = draftFromPublished(published);
        } else {
          // A first listing: asking rent and inquiry contact come from the unit.
          start = {
            fields: normalizeListingFields({
              ...EMPTY_LISTING_FIELDS,
              market_rent: unit.market_rent > 0 ? unit.market_rent : null,
              inquiry_email: published.inquiry_email,
              inquiry_phone: published.inquiry_phone,
              neighborhood: published.neighborhood,
              available_on: published.available_on,
              listing_property_type: published.listing_property_type,
            }),
            photos: [],
          };
        }
        setSavedDraft(draft);
        setBaseline(start);
        setForm(toForm(start.fields));
        setPhotos(start.photos.map(readyPhoto));
        setDraftBlockers(draft ? (status?.draft_blockers ?? []) : []);
        savedPaths.current = new Set(start.photos.filter((p) => p.bucket === "listing-drafts").map((p) => p.path));
        setConflict(false);
        setFieldErrors({});
      } catch (err) {
        if (cancelled) return;
        setLoadFailed(true);
        setError((err as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [unitId, reloadKey, setError]);

  // Cancel uploads still running when the editor closes.
  useEffect(() => {
    const running = uploads.current;
    return () => {
      for (const controller of running.values()) controller.abort();
    };
  }, []);

  // Viewable URLs for saved photos (signed for drafts, public for published files).
  const readyKeys = photos
    .filter((p) => p.state === "ready")
    .map(photoUrlKey)
    .join("|");
  useEffect(() => {
    const ready = photos.filter((p) => p.state === "ready" && !urls.has(photoUrlKey(p)));
    if (ready.length === 0) return;
    let cancelled = false;
    data
      .listingPhotoUrls(ready)
      .then((found) => {
        if (cancelled) return;
        setUrls((prev) => new Map([...prev, ...found]));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [readyKeys]);

  // ── Derived ─────────────────────────────────────────────────────────
  const fields = useMemo(() => fromForm(form), [form]);
  const readyPhotos = photos.filter((p) => p.state === "ready");
  const busyPhotos = photos.some((p) => p.state === "uploading");
  const failedPhotos = photos.some((p) => p.state === "failed");
  const current = { fields, photos: readyPhotos.map(stripEditor) };
  const dirty = !sameListingContent(current, baseline) || photos.some((p) => p.state !== "ready");
  const revision = savedDraft?.revision ?? 0;
  const status = loaded?.status ?? null;
  const unitBlockers = (status?.blockers ?? []).filter(isStructuralBlocker);
  const publishedRevisionLive = status?.marketed && status.published_revision === revision && revision > 0;
  const publicUrl = status?.live && loaded ? marketingListingUrl(MARKETING_SITE_URL, loaded.published.source_id) : null;
  const canPublish =
    revision > 0 && !dirty && draftBlockers.length === 0 && !saving && !conflict && !publishedRevisionLive;

  // ── Leaving with unsaved edits ──────────────────────────────────────
  useEffect(() => {
    if (!dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    // In-app links (rail, breadcrumbs) are anchors the router handles on click.
    const onClick = (e: MouseEvent) => {
      if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const anchor = (e.target as Element | null)?.closest?.("a[href]") as HTMLAnchorElement | null;
      if (!anchor || anchor.target === "_blank" || anchor.dataset.editorSafe === "true") return;
      const href = anchor.getAttribute("href") ?? "";
      if (!href.startsWith("/") || href.startsWith("//")) return;
      e.preventDefault();
      e.stopPropagation();
      setLeaveTo(href);
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    document.addEventListener("click", onClick, true);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      document.removeEventListener("click", onClick, true);
    };
  }, [dirty]);

  const go = useCallback(
    (to: string) => {
      if (dirty) setLeaveTo(to);
      else navigate(to);
    },
    [dirty, navigate],
  );

  // ── Photos ──────────────────────────────────────────────────────────
  const startUpload = useCallback(
    async (key: string, file: File) => {
      const controller = new AbortController();
      uploads.current.set(key, controller);
      setPhotos((prev) =>
        prev.map((p) => (p.key === key ? { ...p, state: "uploading", progress: 0, error: undefined } : p)),
      );
      try {
        const size = await imageSize(file);
        if (size.width > 20000 || size.height > 20000) throw new Error("Photos can be up to 20,000 pixels on a side.");
        setPhotos((prev) => prev.map((p) => (p.key === key ? { ...p, width: size.width, height: size.height } : p)));
        const path = await data.uploadListingDraftPhoto(unitId, file, {
          signal: controller.signal,
          onProgress: (fraction) =>
            setPhotos((prev) => prev.map((p) => (p.key === key ? { ...p, progress: fraction } : p))),
        });
        setPhotos((prev) =>
          prev.map((p) =>
            p.key === key
              ? { ...p, bucket: "listing-drafts", path, state: "ready", progress: 1, file: undefined }
              : p,
          ),
        );
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setPhotos((prev) =>
          prev.map((p) => (p.key === key ? { ...p, state: "failed", error: (err as Error).message } : p)),
        );
      } finally {
        uploads.current.delete(key);
      }
    },
    [unitId],
  );

  function addFiles(files: FileList | null) {
    if (!files || files.length === 0) return;
    const room = MAX_LISTING_PHOTOS - photos.length;
    const picked = Array.from(files).slice(0, Math.max(0, room));
    const added: EditorPhoto[] = picked.map((file) => {
      const problem = listingPhotoFileProblem(file);
      return {
        key: `local:${crypto.randomUUID()}`,
        bucket: "listing-drafts",
        path: "",
        alt_text: "",
        width: 0,
        height: 0,
        cover: false,
        state: problem ? "failed" : "uploading",
        progress: 0,
        error: problem ?? undefined,
        file: problem ? undefined : file,
        localUrl: problem ? undefined : URL.createObjectURL(file),
      };
    });
    setPhotos((prev) => withOneCover([...prev, ...added]));
    for (const p of added) if (p.file) void startUpload(p.key, p.file);
    if (fileInput.current) fileInput.current.value = "";
  }

  function removePhoto(key: string) {
    const photo = photos.find((p) => p.key === key);
    uploads.current.get(key)?.abort();
    if (photo?.localUrl) URL.revokeObjectURL(photo.localUrl);
    if (photo?.state === "ready" && photo.bucket === "listing-drafts" && !savedPaths.current.has(photo.path)) {
      void data.removeListingDraftFiles([photo.path]).catch(() => undefined);
    }
    setPhotos((prev) => withOneCover(prev.filter((p) => p.key !== key)));
  }

  function movePhoto(key: string, delta: -1 | 1) {
    setPhotos((prev) => {
      const i = prev.findIndex((p) => p.key === key);
      const j = i + delta;
      if (i < 0 || j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });
  }

  function setCover(key: string) {
    setPhotos((prev) => prev.map((p) => ({ ...p, cover: p.key === key })));
  }

  function setAlt(key: string, alt: string) {
    setPhotos((prev) => prev.map((p) => (p.key === key ? { ...p, alt_text: alt } : p)));
  }

  // ── Save, publish, take down, restore ───────────────────────────────
  async function saveDraft(): Promise<ListingDraft | null> {
    const problems = listingFieldProblems(fields);
    setFieldErrors(problems);
    if (Object.keys(problems).length > 0) return null;
    setSaving(true);
    setNotice(null);
    try {
      const saved = await data.saveListingDraft({
        unitId,
        baseRevision: revision,
        fields,
        photos: readyPhotos.map(stripEditor),
      });
      for (const p of saved.photos) if (p.bucket === "listing-drafts") savedPaths.current.add(p.path);
      setSavedDraft(saved);
      setBaseline({ fields: normalizeListingFields(saved), photos: saved.photos });
      setForm(toForm(saved));
      setPhotos(saved.photos.map(readyPhoto));
      setDraftBlockers(await data.listingDraftBlockers(unitId, saved.revision).catch(() => []));
      setNotice({ message: `Draft saved (version ${saved.revision}). The website has not changed.` });
      return saved;
    } catch (err) {
      if (err instanceof ListingConflictError) setConflict(true);
      else setError((err as Error).message);
      return null;
    } finally {
      setSaving(false);
    }
  }

  async function refreshStatus() {
    const [published, statusRows, events] = await Promise.all([
      data.getPublishedListing(unitId),
      data.listUnitListingStatus(),
      data.listListingEvents(unitId),
    ]);
    setLoaded((prev) =>
      prev ? { ...prev, published, status: statusRows.find((r) => r.unit_id === unitId) ?? null, events } : prev,
    );
    return { published, status: statusRows.find((r) => r.unit_id === unitId) ?? null };
  }

  async function publish(): Promise<void> {
    if (!savedDraft) return;
    const result = await data.publishListingDraft(savedDraft);
    const { published } = await refreshStatus();
    setPublishOpen(false);
    setNotice({
      message: result.already_published
        ? "This version is already live."
        : `Published. ${published.headline ?? "The listing"} is live on Current Listings.`,
      publicUrl: marketingListingUrl(MARKETING_SITE_URL, result.source_id || published.source_id),
    });
  }

  async function restore(event: UnitListingEvent) {
    try {
      await data.restoreListingVersion(unitId, event.id);
      setReloadKey((k) => k + 1);
      setNotice({ message: "That version is now the latest draft. Review it, then publish." });
    } catch (err) {
      setError((err as Error).message);
    }
  }

  // ── Render ──────────────────────────────────────────────────────────
  const backLink = (
    <button
      type="button"
      onClick={() => go("/listings")}
      className="lg-title inline-flex max-w-full items-center gap-1.5 transition-colors duration-150 hover:text-muted-foreground"
    >
      <ArrowLeft className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="truncate">Website listings</span>
    </button>
  );

  if (loadFailed) {
    return (
      <PageShell title={backLink} section="Website listings">
        <ErrorRetry message="This listing could not load. Please try again." onRetry={() => setReloadKey((k) => k + 1)} />
      </PageShell>
    );
  }
  if (notFound) {
    return (
      <PageShell title={backLink} section="Website listings">
        <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
          <p className="text-sm text-muted-foreground">We couldn’t find this unit.</p>
          <Button variant="outline" onClick={() => navigate("/listings")}>
            Back to website listings
          </Button>
        </div>
      </PageShell>
    );
  }
  if (!loaded) {
    return (
      <PageShell title={backLink} section="Website listings">
        <div className="space-y-3" aria-busy="true" aria-live="polite">
          <p className="text-sm text-muted-foreground">Loading listing…</p>
          <SkeletonRow />
          <SkeletonRow />
          <SkeletonRow />
        </div>
      </PageShell>
    );
  }

  const { unit, property, events } = loaded;
  const place = `${property.name} · ${unitWord(unit.name)}`;
  const address = [property.address, property.city, property.state, property.zip].filter(Boolean).join(", ");
  const isOther = property.type === "other";
  const inTurnover = unit.readiness_status === "turnover_needed" || unit.readiness_status === "turnover_in_progress";
  const savedFields = savedDraft ? normalizeListingFields(savedDraft) : null;
  const previewPhotos: PreviewPhoto[] = (savedDraft?.photos ?? []).map((p) => ({
    url: urls.get(photoUrlKey(p)) ?? null,
    alt_text: p.alt_text,
    cover: p.cover,
  }));
  const typeLabel = isOther
    ? savedFields?.listing_property_type
      ? LISTING_PROPERTY_TYPE_LABELS[savedFields.listing_property_type]
      : null
    : PROPERTY_TYPE_LABELS[property.type];
  const statusLine = status?.live
    ? "Live on your website"
    : status?.marketed
      ? "Marked for the website, but hidden"
      : status?.last_event_type === "taken_down"
        ? "Taken down"
        : "Not on your website";

  const field = (key: keyof FormState) => ({
    value: form[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm((f) => ({ ...f, [key]: e.target.value })),
  });
  const errorFor = (key: keyof ListingFields) =>
    fieldErrors[key] ? (
      <p id={`listing-${key}-error`} role="alert" className="text-sm text-destructive">
        {fieldErrors[key]}
      </p>
    ) : null;

  return (
    <PageShell
      title={backLink}
      section="Website listings"
      meta={`${place} · ${statusLine}`}
      actions={
        publicUrl ? (
          <Button asChild variant="outline" size="header">
            <a href={publicUrl} target="_blank" rel="noreferrer">
              View listing <ExternalLink aria-hidden className="size-4" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </Button>
        ) : null
      }
    >
      <div className="flex min-w-0 flex-col gap-6">
        <header className="flex flex-col gap-1">
          <h1 className="lg-title break-words">{place}</h1>
          {address ? <p className="text-sm text-muted-foreground">{address}</p> : null}
        </header>

        {conflict ? (
          <div role="alert" className="flex flex-col gap-3 rounded-md border border-warning bg-warning-tint p-4 text-sm text-warning sm:flex-row sm:items-center">
            <p className="flex-1">
              Someone else saved a newer version of this listing. Reload to see it — your unsaved changes here will be lost.
            </p>
            <Button type="button" variant="outline" onClick={() => setReloadKey((k) => k + 1)}>
              Reload latest
            </Button>
          </div>
        ) : null}

        {unitBlockers.length > 0 ? (
          <div role="status" className="rounded-md border border-border bg-muted p-4 text-sm">
            <p className="font-medium">This home can’t be listed right now.</p>
            <ul className="mt-1 list-disc pl-5 text-muted-foreground">
              {unitBlockers.map((b) => (
                <li key={b}>{b}</li>
              ))}
            </ul>
            <p className="mt-2 text-muted-foreground">You can still save a draft for later.</p>
          </div>
        ) : null}

        {notice ? (
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <SuccessNotice message={notice.message} className="flex-1" />
            {notice.publicUrl ? (
              <Button asChild variant="outline">
                <a href={notice.publicUrl} target="_blank" rel="noreferrer">
                  View listing <ExternalLink aria-hidden className="size-4" />
                  <span className="sr-only">(opens in a new tab)</span>
                </a>
              </Button>
            ) : null}
          </div>
        ) : null}

        <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_320px] lg:items-start">
          <div className="flex min-w-0 flex-col gap-6">
            <section aria-labelledby="facts-heading" className="flex flex-col gap-3 rounded-md border border-border bg-card p-4">
              <h2 id="facts-heading" className="lg-section">Home facts</h2>
              <p className="lg-caption text-muted-foreground">From the unit record. Change them on the unit, not here.</p>
              <dl className="grid grid-cols-2 gap-3 text-sm sm:grid-cols-4">
                <Fact label="Unit" value={unitWord(unit.name)} />
                <Fact label="Bedrooms" value={String(unit.bedrooms)} />
                <Fact label="Bathrooms" value={String(unit.bathrooms)} />
                <Fact label="Size" value={unit.sqft ? `${unit.sqft.toLocaleString()} sq ft` : "Not recorded"} />
                <Fact label="Occupancy" value={unit.status === "vacant" ? "Vacant" : "Occupied"} />
                <Fact label="Readiness" value={UNIT_READINESS_LABELS[unit.readiness_status]} />
                <Fact label="Property type" value={PROPERTY_TYPE_LABELS[property.type]} />
                <Fact label="Current rent" value={formatMoney(unit.market_rent)} />
              </dl>
            </section>

            <section aria-labelledby="details-heading" className="flex flex-col gap-4 rounded-md border border-border bg-card p-4">
              <h2 id="details-heading" className="lg-section">Listing details</h2>
              <div className="grid gap-1.5">
                <Label htmlFor="listing-headline">Headline</Label>
                <Input id="listing-headline" maxLength={140} placeholder="Bright two-bedroom near the park" {...field("headline")} aria-describedby={fieldErrors.headline ? "listing-headline-error" : undefined} />
                {errorFor("headline")}
              </div>
              <div className="grid gap-1.5">
                <Label htmlFor="listing-description">Description</Label>
                <Textarea id="listing-description" rows={6} maxLength={5000} placeholder="What renters should know about the home and the area." {...field("description")} />
                <p className="lg-caption text-muted-foreground">Shown publicly. Don’t copy internal notes here.</p>
                {errorFor("description")}
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="listing-rent">Asking rent (per month)</Label>
                  <Input id="listing-rent" inputMode="decimal" placeholder="1450" {...field("rent")} />
                  {errorFor("market_rent")}
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="listing-available">Available from{inTurnover ? "" : " (optional)"}</Label>
                  <Input id="listing-available" type="date" {...field("available_on")} />
                  {inTurnover ? (
                    <p className="lg-caption text-muted-foreground">Required while the home is in turnover.</p>
                  ) : null}
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="listing-neighborhood">Neighborhood (optional)</Label>
                  <Input id="listing-neighborhood" maxLength={80} placeholder="Mount Vernon" {...field("neighborhood")} />
                  {errorFor("neighborhood")}
                </div>
                {isOther ? (
                  <div className="grid gap-1.5">
                    <Label htmlFor="listing-type">Listing type</Label>
                    <Select
                      value={form.listing_property_type || undefined}
                      onValueChange={(v) => setForm((f) => ({ ...f, listing_property_type: v as ListingPropertyType }))}
                    >
                      <SelectTrigger id="listing-type" aria-label="Listing type">
                        <SelectValue placeholder="Choose a type" />
                      </SelectTrigger>
                      <SelectContent>
                        {LISTING_PROPERTY_TYPES.map((t) => (
                          <SelectItem key={t} value={t}>
                            {LISTING_PROPERTY_TYPE_LABELS[t]}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="lg-caption text-muted-foreground">This property is classed as Other, so pick how the website shows it.</p>
                  </div>
                ) : null}
              </div>
              {rentChange(unit.market_rent, fields.market_rent) ? (
                <p className="lg-caption text-muted-foreground">
                  Publishing changes the unit’s rent from {formatMoney(unit.market_rent)} to {formatMoney(fields.market_rent)}. It is also
                  the starting rent for a new lease.
                </p>
              ) : null}
            </section>

            <section aria-labelledby="photos-heading" className="flex flex-col gap-4 rounded-md border border-border bg-card p-4">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 id="photos-heading" className="lg-section">Photos</h2>
                  <p className="lg-caption text-muted-foreground">
                    One to three JPEG, PNG or WebP photos, up to 10 MB each. The cover shows first.
                  </p>
                </div>
                <Button
                  type="button"
                  variant="outline"
                  disabled={photos.length >= MAX_LISTING_PHOTOS}
                  onClick={() => fileInput.current?.click()}
                >
                  <ImagePlus aria-hidden className="size-4" /> Add photos
                </Button>
                <input
                  ref={fileInput}
                  id="listing-photo-input"
                  type="file"
                  accept={LISTING_PHOTO_TYPES.join(",")}
                  multiple
                  className="sr-only"
                  aria-label="Add listing photos"
                  tabIndex={-1}
                  onChange={(e) => addFiles(e.target.files)}
                />
              </div>
              {photos.length === 0 ? (
                <p className="rounded-sm border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                  No photos yet. Add at least one to publish.
                </p>
              ) : (
                <ol className="flex flex-col gap-3">
                  {photos.map((photo, index) => (
                    <PhotoRow
                      key={photo.key}
                      photo={photo}
                      index={index}
                      count={photos.length}
                      url={photo.state === "ready" ? (urls.get(photoUrlKey(photo)) ?? photo.localUrl ?? null) : (photo.localUrl ?? null)}
                      onAlt={(alt) => setAlt(photo.key, alt)}
                      onCover={() => setCover(photo.key)}
                      onMove={(delta) => movePhoto(photo.key, delta)}
                      onRemove={() => removePhoto(photo.key)}
                      onRetry={photo.file ? () => void startUpload(photo.key, photo.file!) : undefined}
                    />
                  ))}
                </ol>
              )}
            </section>

            <section aria-labelledby="inquiry-heading" className="flex flex-col gap-4 rounded-md border border-border bg-card p-4">
              <div>
                <h2 id="inquiry-heading" className="lg-section">Inquiry contact</h2>
                <p className="lg-caption text-muted-foreground">Private. Inquiries are sent here; renters never see it.</p>
              </div>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="grid gap-1.5">
                  <Label htmlFor="listing-inquiry-email">Inquiry email</Label>
                  <Input id="listing-inquiry-email" type="email" maxLength={254} {...field("inquiry_email")} />
                  {errorFor("inquiry_email")}
                </div>
                <div className="grid gap-1.5">
                  <Label htmlFor="listing-inquiry-phone">Inquiry phone</Label>
                  <Input id="listing-inquiry-phone" type="tel" maxLength={40} {...field("inquiry_phone")} />
                  {errorFor("inquiry_phone")}
                </div>
              </div>
            </section>
          </div>

          <aside className="flex min-w-0 flex-col gap-4">
            <section aria-labelledby="status-heading" className="flex flex-col gap-2 rounded-md border border-border bg-card p-4">
              <h2 id="status-heading" className="lg-section">Status</h2>
              <p className="text-sm">{statusLine}</p>
              {status?.marketed && !status.live && status.blockers.length > 0 ? (
                <p className="lg-caption text-warning">Not showing: {status.blockers.join("; ")}</p>
              ) : null}
              <p className="lg-caption text-muted-foreground">
                {savedDraft
                  ? `Draft version ${savedDraft.revision}, saved ${formatDate(savedDraft.created_at)}`
                  : "No draft saved yet"}
                {publishedRevisionLive ? " · this version is live" : ""}
              </p>
              {dirty ? <p className="lg-caption font-medium text-foreground">Unsaved changes</p> : null}
              {savedDraft && !dirty ? (
                draftBlockers.length > 0 ? (
                  <div className="text-sm">
                    <p className="font-medium">Before you can publish</p>
                    <ul className="mt-1 list-disc pl-5 text-muted-foreground" aria-label="Before you can publish">
                      {draftBlockers.map((b) => (
                        <li key={b}>{b}</li>
                      ))}
                    </ul>
                  </div>
                ) : publishedRevisionLive ? null : (
                  <p className="text-sm text-success">Ready to publish.</p>
                )
              ) : null}
              {status?.marketed ? (
                <Button type="button" variant="outline" className="mt-2" onClick={() => setTakeDownOpen(true)}>
                  Take down
                </Button>
              ) : null}
            </section>

            <HistoryPanel events={events} dirty={dirty} onRestore={(e) => void restore(e)} />
          </aside>
        </div>

        <div className={PHONE_STICKY}>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {busyPhotos ? <span className="lg-caption mr-auto text-muted-foreground">Uploading photos…</span> : null}
            {!busyPhotos && failedPhotos ? (
              <span className="lg-caption mr-auto text-destructive">Retry or remove the failed photo to save.</span>
            ) : null}
            <Button
              type="button"
              variant="outline"
              disabled={!savedDraft}
              onClick={() => setPreviewOpen(true)}
            >
              Preview
            </Button>
            <Button
              type="button"
              variant="outline"
              disabled={saving || busyPhotos || failedPhotos || conflict || (!dirty && revision > 0)}
              onClick={() => void saveDraft()}
            >
              {saving ? "Saving…" : "Save draft"}
            </Button>
            <Button type="button" variant="brand" disabled={!canPublish} onClick={() => setPublishOpen(true)}>
              {status?.marketed ? "Publish changes" : "Publish"}
            </Button>
          </div>
        </div>
      </div>

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-w-4xl">
          <DialogHeader>
            <DialogTitle>Preview</DialogTitle>
            <DialogDescription>
              {dirty
                ? "Showing the last saved draft. Save to include your latest changes."
                : "How the saved draft will look on your website."}
            </DialogDescription>
          </DialogHeader>
          {savedFields ? (
            <ListingPreview
              fields={savedFields}
              photos={previewPhotos}
              facts={{
                bedrooms: unit.bedrooms,
                bathrooms: unit.bathrooms,
                sqft: unit.sqft,
                city: property.city,
                state: property.state,
                typeLabel,
              }}
            />
          ) : null}
          {draftBlockers.length > 0 ? (
            <div className="rounded-sm bg-warning-tint p-3 text-sm text-warning">
              <p className="font-medium">Before you can publish</p>
              <ul className="list-disc pl-5">
                {draftBlockers.map((b) => (
                  <li key={b}>{b}</li>
                ))}
              </ul>
            </div>
          ) : null}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setPreviewOpen(false)}>
              Close
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {savedDraft ? (
        <PublishDialog
          open={publishOpen}
          onOpenChange={setPublishOpen}
          place={place}
          address={address}
          isUpdate={Boolean(status?.marketed)}
          change={rentChange(unit.market_rent, savedDraft.market_rent)}
          onPublish={publish}
          onConflict={() => {
            setPublishOpen(false);
            setConflict(true);
          }}
        />
      ) : null}

      <TakeDownDialog
        open={takeDownOpen}
        onOpenChange={setTakeDownOpen}
        place={place}
        onConfirm={async (reason) => {
          await data.takeDownListing(unitId, reason);
          setTakeDownOpen(false);
          await refreshStatus();
          setNotice({ message: "Taken down. The listing is off your website; its details are kept." });
        }}
      />

      <Dialog open={leaveTo != null} onOpenChange={(o) => !o && setLeaveTo(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Leave without saving?</DialogTitle>
            <DialogDescription>Your changes to this listing haven’t been saved. If you leave now they’re lost.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={() => setLeaveTo(null)}>
              Keep editing
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                const to = leaveTo;
                setLeaveTo(null);
                for (const controller of uploads.current.values()) controller.abort();
                if (to) navigate(to);
              }}
            >
              Leave
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

    </PageShell>
  );
}

function stripEditor(p: EditorPhoto): ListingDraftPhoto {
  return { bucket: p.bucket, path: p.path, alt_text: p.alt_text, width: p.width, height: p.height, cover: p.cover };
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <dt className="lg-caption text-muted-foreground">{label}</dt>
      <dd className="font-medium">{value}</dd>
    </div>
  );
}

function PhotoRow({
  photo,
  index,
  count,
  url,
  onAlt,
  onCover,
  onMove,
  onRemove,
  onRetry,
}: {
  photo: EditorPhoto;
  index: number;
  count: number;
  url: string | null;
  onAlt: (alt: string) => void;
  onCover: () => void;
  onMove: (delta: -1 | 1) => void;
  onRemove: () => void;
  onRetry?: () => void;
}) {
  const label = `Photo ${index + 1}`;
  return (
    <li
      aria-label={label}
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-sm border border-border p-3 sm:flex-row",
        photo.state === "failed" && "border-destructive",
      )}
    >
      <div className="relative h-24 w-32 shrink-0 overflow-hidden rounded-sm bg-muted">
        {url ? <img src={url} alt="" className="size-full object-cover" /> : null}
        {photo.cover ? (
          <span className="absolute left-1 top-1 rounded-full bg-card px-2 py-0.5 text-xs font-medium shadow-raised">Cover</span>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        {photo.state === "uploading" ? (
          <div className="flex flex-col gap-1" role="status" aria-live="polite">
            <span className="lg-caption">Uploading… {Math.round(photo.progress * 100)}%</span>
            <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
              <div className="h-full bg-brand transition-[width]" style={{ width: `${Math.round(photo.progress * 100)}%` }} />
            </div>
          </div>
        ) : null}
        {photo.state === "failed" ? (
          <p role="alert" className="text-sm text-destructive">
            {photo.error ?? "The upload failed."}
          </p>
        ) : null}
        <div className="grid gap-1">
          <Label htmlFor={`photo-alt-${photo.key}`}>Describe {label.toLowerCase()}</Label>
          <Input
            id={`photo-alt-${photo.key}`}
            value={photo.alt_text}
            maxLength={300}
            placeholder="Living room with two large windows"
            onChange={(e) => onAlt(e.target.value)}
          />
          {photo.width > 0 ? (
            <span className="lg-caption text-muted-foreground">
              {photo.width} × {photo.height} px
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {photo.state === "failed" && onRetry ? (
            <Button type="button" size="sm" variant="outline" onClick={onRetry}>
              <RotateCcw aria-hidden className="size-4" /> Retry upload
            </Button>
          ) : null}
          <Button type="button" size="sm" variant="ghost" disabled={photo.cover || photo.state !== "ready"} onClick={onCover} aria-label={`Make ${label.toLowerCase()} the cover`}>
            <Star aria-hidden className="size-4" /> {photo.cover ? "Cover photo" : "Make cover"}
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={index === 0} onClick={() => onMove(-1)} aria-label={`Move ${label.toLowerCase()} up`}>
            <ArrowUp aria-hidden className="size-4" />
          </Button>
          <Button type="button" size="sm" variant="ghost" disabled={index === count - 1} onClick={() => onMove(1)} aria-label={`Move ${label.toLowerCase()} down`}>
            <ArrowDown aria-hidden className="size-4" />
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={onRemove} aria-label={`Remove ${label.toLowerCase()}`}>
            <Trash2 aria-hidden className="size-4" /> Remove
          </Button>
        </div>
      </div>
    </li>
  );
}

function HistoryPanel({
  events,
  dirty,
  onRestore,
}: {
  events: UnitListingEvent[];
  dirty: boolean;
  onRestore: (event: UnitListingEvent) => void;
}) {
  return (
    <section aria-labelledby="history-heading" className="flex flex-col gap-2 rounded-md border border-border bg-card p-4">
      <h2 id="history-heading" className="lg-section">History</h2>
      {events.length === 0 ? (
        <p className="text-sm text-muted-foreground">Nothing published yet.</p>
      ) : (
        <ol className="flex flex-col divide-y divide-border">
          {events.map((e) => (
            <li key={e.id} className="flex flex-col gap-1 py-2 text-sm">
              <span className="font-medium">
                {e.event_type === "published" ? "Published" : e.event_type === "taken_down" ? "Taken down" : "Restored as draft"}
                {e.draft_revision ? ` · version ${e.draft_revision}` : ""}
              </span>
              <span className="lg-caption text-muted-foreground">
                {formatDate(e.created_at, { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
                {e.reason ? ` · ${e.reason}` : ""}
              </span>
              {e.event_type === "published" && e.old_rent != null && e.new_rent != null && e.old_rent !== e.new_rent ? (
                <span className="lg-caption text-muted-foreground">
                  Rent {formatMoney(e.old_rent)} → {formatMoney(e.new_rent)}
                </span>
              ) : null}
              {e.event_type === "published" ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  className="self-start"
                  disabled={dirty}
                  title={dirty ? "Save or discard your changes first" : undefined}
                  onClick={() => onRestore(e)}
                >
                  Restore as draft
                </Button>
              ) : null}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function PublishDialog({
  open,
  onOpenChange,
  place,
  address,
  isUpdate,
  change,
  onPublish,
  onConflict,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  place: string;
  address: string;
  isUpdate: boolean;
  change: { from: number; to: number } | null;
  onPublish: () => Promise<void>;
  onConflict: () => void;
}) {
  const [rentConfirmed, setRentConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setRentConfirmed(false);
      setError(null);
    }
  }, [open]);

  async function submit() {
    setBusy(true);
    setError(null);
    try {
      await onPublish();
    } catch (err) {
      if (err instanceof ListingConflictError) {
        onConflict();
        return;
      }
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{isUpdate ? "Publish these changes?" : "Publish this listing?"}</DialogTitle>
          <DialogDescription>
            {isUpdate
              ? "The live listing is replaced with this draft on Current Listings."
              : "The home appears on Current Listings, where anyone can see it."}
          </DialogDescription>
        </DialogHeader>
        <dl className="grid gap-2 rounded-sm bg-muted p-3 text-sm">
          <div>
            <dt className="lg-caption text-muted-foreground">Property and unit</dt>
            <dd className="font-medium">{place}</dd>
          </div>
          {address ? (
            <div>
              <dt className="lg-caption text-muted-foreground">Address</dt>
              <dd>{address}</dd>
            </div>
          ) : null}
        </dl>
        {change ? (
          <div className="flex flex-col gap-2 rounded-sm border border-warning p-3 text-sm">
            <p>
              Rent changes from <strong>{formatMoney(change.from)}</strong> to <strong>{formatMoney(change.to)}</strong>. This
              updates the unit’s rent, which also fills in the rent for a new lease.
            </p>
            <label className="flex items-start gap-2">
              <input
                type="checkbox"
                className="mt-0.5 size-4"
                checked={rentConfirmed}
                onChange={(e) => setRentConfirmed(e.target.checked)}
              />
              <span>Change the unit’s rent to {formatMoney(change.to)}</span>
            </label>
          </div>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-destructive">
            Publishing failed: {error} The current listing has not changed. You can try again.
          </p>
        ) : null}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" variant="brand" disabled={busy || (change != null && !rentConfirmed)} onClick={() => void submit()}>
            {busy ? "Publishing…" : "Publish"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
