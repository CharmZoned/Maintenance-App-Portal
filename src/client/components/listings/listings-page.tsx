import { useEffect, useMemo, useState } from "react";
import { ExternalLink, ImageOff, Search } from "lucide-react";
import { useApp } from "@/context";
import { PageShell } from "@/components/page-shell";
import { EmptyState, ErrorRetry, SkeletonRow } from "@/components/patterns";
import { AdminButton, navProps } from "@/components/dashboard/dashboard-primitives";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { TakeDownDialog } from "@/components/listings/take-down-dialog";
import * as data from "@/lib/data";
import {
  MARKETING_SITE_URL,
  marketingListingUrl,
  missingInformation,
  type UnitListingStatus,
} from "@/lib/listing-publishing";
import {
  marketedUnits,
  statusByUnit,
  takenDownUnits,
  vacantUnlistedUnits,
  type ListingStatusByUnit,
} from "@/lib/listings-overview";
import { cn, formatDate, formatMoney } from "@/lib/utils";
import { UNIT_READINESS_LABELS, type Property, type Unit } from "@/types";

/**
 * Website listings (admin, `/listings`).
 *
 * Three views of the same units: vacant homes waiting to be listed, homes live
 * on the marketing site, and homes taken down. Rows open the listing editor
 * (`/listings/:unitId`). Every status comes from `list_unit_listing_status`, the
 * database's one eligibility rule, so this page, the Dashboard and the public
 * feed agree (lib/listings-overview.ts).
 */

type View = "vacant" | "live" | "taken-down";

interface Overview {
  vacant: Unit[];
  live: Unit[];
  takenDown: Unit[];
  statuses: ListingStatusByUnit;
  propertyById: Map<number, Property>;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

export function unitWord(label: string): string {
  return /^unit\b/i.test(label.trim()) ? label.trim() : `Unit ${label.trim()}`;
}

function placeOf(unit: Unit, propertyById: Map<number, Property>): string {
  const property = propertyById.get(unit.property_id)?.name ?? unit.property_name ?? null;
  return [property, unitWord(unit.name)].filter(Boolean).join(" · ");
}

function addressOf(unit: Unit, propertyById: Map<number, Property>): string {
  const p = propertyById.get(unit.property_id);
  return [p?.address ?? unit.property_address, p?.city ?? unit.property_city].filter(Boolean).join(", ");
}

/** Lower-cased text a search matches: property name, address and unit label. */
function searchText(unit: Unit, propertyById: Map<number, Property>): string {
  const p = propertyById.get(unit.property_id);
  return [p?.name, unit.property_name, p?.address, unit.property_address, p?.city, p?.zip, unit.name, unitWord(unit.name)]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
}

function readinessLine(unit: Unit): string {
  return unit.readiness_status === "ready" ? "Ready for move-in" : UNIT_READINESS_LABELS[unit.readiness_status];
}

function hasNewerDraft(s: UnitListingStatus): boolean {
  return s.draft_revision != null && (s.published_revision == null || s.draft_revision > s.published_revision);
}

/** Status chip text and tone for a row. */
function statusChip(view: View, s: UnitListingStatus): { label: string; tone: string } {
  if (view === "live") {
    if (!s.live) return { label: "Hidden from the website", tone: "bg-warning-tint text-warning" };
    return hasNewerDraft(s)
      ? { label: "Live · edit saved as draft", tone: "bg-info-tint text-info" }
      : { label: "Live", tone: "bg-success-tint text-success" };
  }
  if (view === "taken-down") return { label: "Taken down", tone: "bg-muted text-muted-foreground" };
  if (s.draft_revision == null) return { label: "Not started", tone: "bg-muted text-muted-foreground" };
  return missingInformation(s.draft_blockers).length > 0
    ? { label: "Draft · missing information", tone: "bg-warning-tint text-warning" }
    : { label: "Draft ready to publish", tone: "bg-brand-tint text-brand-text" };
}

/** One line under the row: what is missing, why it is hidden, or why it came down. */
function rowNote(view: View, s: UnitListingStatus): string | null {
  if (view === "live") {
    if (!s.live && s.blockers.length > 0) return `Not showing: ${s.blockers.join("; ")}`;
    return null;
  }
  if (view === "taken-down") {
    const when = s.last_event_at ? formatDate(s.last_event_at) : null;
    return [s.last_event_reason, when].filter(Boolean).join(" · ") || null;
  }
  const missing = missingInformation(s.draft_blockers);
  if (s.draft_revision == null) return null;
  return missing.length > 0 ? `Missing: ${missing.join("; ")}` : null;
}

export function ListingsPage({ navigate }: { navigate: (to: string) => void }) {
  const { properties, setError } = useApp();
  const [units, setUnits] = useState<Unit[] | null>(null);
  const [statusRows, setStatusRows] = useState<UnitListingStatus[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  const [view, setView] = useState<View>("vacant");
  const [query, setQuery] = useState("");
  const [coverUrls, setCoverUrls] = useState<Map<number, string>>(new Map());
  const [takingDown, setTakingDown] = useState<Unit | null>(null);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        setLoadFailed(false);
        setUnits(null);
        const [unitRows, rows] = await Promise.all([data.listUnits(), data.listUnitListingStatus()]);
        if (cancelled) return;
        setUnits(unitRows);
        setStatusRows(rows);
      } catch (err) {
        if (cancelled) return;
        setLoadFailed(true);
        setError((err as Error).message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [setError, reloadKey]);

  const overview = useMemo<Overview | null>(() => {
    if (!units || !statusRows) return null;
    const propertyById = new Map(properties.map((p) => [p.id, p]));
    const statuses = statusByUnit(statusRows);
    return {
      vacant: vacantUnlistedUnits({ units, statuses, propertyById }),
      live: marketedUnits({ units, statuses, propertyById }),
      takenDown: takenDownUnits({ units, statuses, propertyById }),
      statuses,
      propertyById,
    };
  }, [units, statusRows, properties]);

  // Cover thumbnails: published covers are public URLs; draft covers in the
  // private bucket need signed URLs.
  useEffect(() => {
    if (!overview) return;
    let cancelled = false;
    const wanted = [...overview.vacant, ...overview.live, ...overview.takenDown];
    const out = new Map<number, string>();
    const drafts: { unitId: number; path: string }[] = [];
    for (const unit of wanted) {
      const s = overview.statuses.get(unit.id);
      if (!s) continue;
      if (s.marketed && s.published_cover_path) out.set(unit.id, data.publicListingPhotoUrl(s.published_cover_path));
      else if (s.draft_cover_path && s.draft_cover_bucket === "listing-photos")
        out.set(unit.id, data.publicListingPhotoUrl(s.draft_cover_path));
      else if (s.draft_cover_path && s.draft_cover_bucket === "listing-drafts")
        drafts.push({ unitId: unit.id, path: s.draft_cover_path });
      else if (s.published_cover_path) out.set(unit.id, data.publicListingPhotoUrl(s.published_cover_path));
    }
    setCoverUrls(new Map(out));
    if (drafts.length === 0) return;
    data
      .listingPhotoUrls(drafts.map((d) => ({ bucket: "listing-drafts" as const, path: d.path })))
      .then((urls) => {
        if (cancelled) return;
        for (const d of drafts) {
          const url = urls.get(`listing-drafts:${d.path}`);
          if (url) out.set(d.unitId, url);
        }
        setCoverUrls(new Map(out));
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [overview]);

  const filter = (list: Unit[]): Unit[] => {
    const q = query.trim().toLowerCase();
    if (!q || !overview) return list;
    return list.filter((u) => searchText(u, overview.propertyById).includes(q));
  };

  const liveCount = overview ? overview.live.filter((u) => overview.statuses.get(u.id)?.live).length : 0;
  const meta = overview
    ? [
        `${plural(liveCount, "home")} live on your website`,
        overview.vacant.length > 0 ? `${overview.vacant.length} vacant to list` : null,
      ]
        .filter(Boolean)
        .join(" · ")
    : "Homes advertised on your website";

  const lists: Record<View, Unit[]> = overview
    ? { vacant: overview.vacant, live: overview.live, "taken-down": overview.takenDown }
    : { vacant: [], live: [], "taken-down": [] };

  return (
    <PageShell title="Website listings" meta={meta}>
      {loadFailed ? (
        <ErrorRetry
          message="Website listings could not load. Please try again."
          onRetry={() => setReloadKey((key) => key + 1)}
        />
      ) : !overview ? (
        <div className="space-y-2.5" aria-busy="true" aria-live="polite">
          <p className="lg-body text-muted-foreground">Loading website listings…</p>
          <SkeletonRow />
          <SkeletonRow />
          <SkeletonRow />
        </div>
      ) : (
        <Tabs value={view} onValueChange={(v) => setView(v as View)} className="flex min-w-0 flex-col gap-4">
          <div className="flex min-w-0 flex-col gap-3 md:flex-row md:items-center md:justify-between">
            <TabsList aria-label="Listing views" className="w-full justify-start overflow-x-auto md:w-auto">
              <TabsTrigger value="vacant">Vacant to list ({overview.vacant.length})</TabsTrigger>
              <TabsTrigger value="live">Live ({overview.live.length})</TabsTrigger>
              <TabsTrigger value="taken-down">Taken down ({overview.takenDown.length})</TabsTrigger>
            </TabsList>
            <label className="relative block w-full md:w-72">
              <span className="sr-only">Search listings</span>
              <Search
                aria-hidden
                className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
              />
              <Input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Property, address or unit"
                className="pl-9"
              />
            </label>
          </div>

          {(["vacant", "live", "taken-down"] as View[]).map((v) => {
            const rows = filter(lists[v]);
            return (
              <TabsContent key={v} value={v} className="mt-0">
                {lists[v].length === 0 ? (
                  <EmptyState
                    className="rounded-md border border-border bg-card"
                    icon={<ImageOff aria-hidden className="size-5" />}
                    message={
                      v === "vacant"
                        ? "No vacant homes are waiting to be listed. A home marked vacant shows up here."
                        : v === "live"
                          ? "No homes are on your website right now. Publish a vacant home and it appears here."
                          : "Nothing has been taken down. Homes you take down, or that are marked occupied, appear here."
                    }
                  />
                ) : rows.length === 0 ? (
                  <EmptyState
                    filtered
                    message={`No homes match “${query.trim()}”.`}
                    clearLabel="Clear search"
                    onClear={() => setQuery("")}
                  />
                ) : (
                  <ul className="flex flex-col divide-y divide-border rounded-md border border-border bg-card">
                    {rows.map((unit) => (
                      <ListingRow
                        key={unit.id}
                        unit={unit}
                        view={v}
                        status={overview.statuses.get(unit.id)!}
                        propertyById={overview.propertyById}
                        coverUrl={coverUrls.get(unit.id) ?? null}
                        navigate={navigate}
                        onTakeDown={() => setTakingDown(unit)}
                      />
                    ))}
                  </ul>
                )}
              </TabsContent>
            );
          })}
        </Tabs>
      )}

      {takingDown && overview ? (
        <TakeDownDialog
          open
          onOpenChange={(open) => {
            if (!open) setTakingDown(null);
          }}
          place={placeOf(takingDown, overview.propertyById)}
          onConfirm={async (reason) => {
            await data.takeDownListing(takingDown.id, reason);
            setTakingDown(null);
            setReloadKey((k) => k + 1);
          }}
        />
      ) : null}
    </PageShell>
  );
}

function ListingRow({
  unit,
  view,
  status,
  propertyById,
  coverUrl,
  navigate,
  onTakeDown,
}: {
  unit: Unit;
  view: View;
  status: UnitListingStatus;
  propertyById: Map<number, Property>;
  coverUrl: string | null;
  navigate: (to: string) => void;
  onTakeDown: () => void;
}) {
  const chip = statusChip(view, status);
  const note = rowNote(view, status);
  const editorHref = `/listings/${unit.id}`;
  const publicUrl = status.live ? marketingListingUrl(MARKETING_SITE_URL, status.source_id) : null;
  const place = placeOf(unit, propertyById);
  const address = addressOf(unit, propertyById);
  const nextAction =
    view === "live"
      ? "Edit listing"
      : view === "taken-down"
        ? "Open listing"
        : status.draft_revision == null
          ? "Create listing"
          : missingInformation(status.draft_blockers).length > 0
            ? "Continue draft"
            : "Review and publish";

  return (
    <li className="flex min-w-0 flex-col gap-3 p-3 sm:flex-row sm:items-center">
      <div className="flex min-w-0 flex-1 items-center gap-3">
        <div className="flex h-14 w-20 shrink-0 items-center justify-center overflow-hidden rounded-sm bg-muted">
          {coverUrl ? (
            <img src={coverUrl} alt="" className="size-full object-cover" loading="lazy" />
          ) : (
            <ImageOff aria-hidden className="size-5 text-muted-foreground" />
          )}
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <a
            {...navProps(editorHref, navigate)}
            className="lg-body-medium break-words text-foreground underline-offset-2 hover:underline"
          >
            {place}
          </a>
          {address ? <span className="lg-caption break-words text-muted-foreground">{address}</span> : null}
          <span className="lg-caption text-muted-foreground">
            {formatMoney(unit.market_rent)}/mo · {unit.status === "vacant" ? readinessLine(unit) : "Occupied"}
          </span>
          <span className="flex flex-wrap items-center gap-2 pt-0.5">
            <span className={cn("inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium", chip.tone)}>
              {chip.label}
            </span>
            {note ? <span className="lg-caption break-words text-muted-foreground">{note}</span> : null}
          </span>
        </div>
      </div>
      <div className="flex shrink-0 flex-wrap gap-2 sm:justify-end">
        {view === "live" && publicUrl ? (
          <AdminButton asChild>
            <a href={publicUrl} target="_blank" rel="noreferrer">
              View listing <ExternalLink aria-hidden className="size-4" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </AdminButton>
        ) : null}
        <AdminButton asChild variant={view === "vacant" ? "default" : "secondary"}>
          <a {...navProps(editorHref, navigate)} aria-label={`${nextAction}: ${place}`}>
            {nextAction}
          </a>
        </AdminButton>
        {view === "live" ? (
          <AdminButton type="button" onClick={onTakeDown} aria-label={`Take down: ${place}`}>
            Take down
          </AdminButton>
        ) : null}
      </div>
    </li>
  );
}
