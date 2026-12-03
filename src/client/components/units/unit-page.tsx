import { useCallback, useEffect, useMemo, useState } from "react";
import { ArrowLeft, DoorOpen, Globe, MapPin, Plus } from "lucide-react";
import { useApp } from "@/context";
import { cn, colorClasses } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PageShell } from "@/components/page-shell";
import { ErrorRetry, SkeletonRow } from "@/components/patterns";
import { LandlordDocumentRow } from "@/components/landlord";
import { landlordDocumentRowModel } from "@/lib/landlord-documents";
import { isOpenRequest } from "@/lib/request-status";
import { AdminNewRequestDialog } from "@/components/maintenance/admin-new-request-dialog";
import { RequestGroups } from "@/components/properties/request-groups";
import type { Property, PropertyDocument, Unit, WorkOrder } from "@/types";

const STATUS_TONE: Record<string, string> = {
  vacant: "bg-warning-tint text-warning",
  occupied: "bg-success-tint text-success",
};

/** "Shared With" words for administrators; the landlord copy says "you" for the landlord. */
function staffAudienceLabel(visibility: PropertyDocument["visibility"]): string {
  switch (visibility) {
    case "tenant":
      return "Tenants, Landlord and Administrators";
    case "landlord":
      return "Landlord and Administrators";
    default:
      return "Administrators Only";
  }
}

/** "1A" → "Unit 1A"; a name that already says "Unit …" is kept as is. */
export function unitDisplayName(name: string): string {
  const trimmed = name.trim();
  return /^unit\b/i.test(trimmed) ? trimmed : `Unit ${trimmed}`;
}

function initials(name: string): string {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join("");
}

/**
 * Unit page (`/properties/:id/units/:unitId`, LG-E).
 *
 * Unit facts, the current tenant's name (never their contact details), open
 * and completed requests, the unit's documents, and "New request for this
 * unit". Landlords go to "Request Maintenance" with this unit chosen; admins use
 * the work-order dialog and open the unit's website listing editor. Other
 * staff read only.
 */
export function UnitPage({
  propertyId,
  unitId,
  navigate,
}: {
  propertyId: number;
  unitId: number;
  navigate: (to: string) => void;
}) {
  const app = useApp();
  const {
    getProperty,
    listUnits,
    listWorkOrders,
    listPropertyDocuments,
    getPropertyDocumentDownloadUrl,
    setError,
  } = app;
  const [property, setProperty] = useState<Property | null>(null);
  const [unit, setUnit] = useState<Unit | null>(null);
  const [orders, setOrders] = useState<WorkOrder[]>([]);
  const [docs, setDocs] = useState<PropertyDocument[]>([]);
  const [docsFailed, setDocsFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadFailed, setLoadFailed] = useState(false);
  const [downloadingId, setDownloadingId] = useState<number | null>(null);
  const [woDialogOpen, setWoDialogOpen] = useState(false);

  const load = useCallback(
    async (opts?: { quiet?: boolean }) => {
      try {
        if (!opts?.quiet) setLoading(true);
        setLoadFailed(false);
        // Requests and documents are read for this unit only, so a busy
        // property can't push them past a row cap.
        const docsRead = listPropertyDocuments({ property_id: propertyId, unit_id: unitId }).then(
          (list) => ({ ok: true as const, list }),
          () => ({ ok: false as const, list: [] as PropertyDocument[] }),
        );
        const [p, units, wos, docResult] = await Promise.all([
          getProperty(propertyId),
          listUnits(propertyId),
          listWorkOrders({ property_id: propertyId, unit_id: unitId, skip_staff_notes: true }),
          docsRead,
        ]);
        const u = units.find((row) => row.id === unitId && row.property_id === propertyId) ?? null;
        setProperty(p);
        setUnit(u);
        setOrders(wos.filter((w) => w.unit_id === unitId));
        setDocsFailed(!docResult.ok);
        setDocs(docResult.list.filter((d) => d.unit_id === unitId));
      } catch (err) {
        setLoadFailed(true);
        setError((err as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [getProperty, listUnits, listWorkOrders, listPropertyDocuments, setError, propertyId, unitId],
  );

  useEffect(() => {
    void load();
  }, [load]);

  // Stable object: the dialog resets its fields whenever `defaults` changes.
  const woDefaults = useMemo(
    () => ({ property_id: propertyId, unit_id: unitId }),
    [propertyId, unitId],
  );

  async function downloadDoc(doc: PropertyDocument) {
    try {
      setDownloadingId(doc.id);
      const url = await getPropertyDocumentDownloadUrl(doc);
      const a = document.createElement("a");
      a.href = url;
      a.download = doc.file_name;
      a.rel = "noreferrer";
      a.target = "_blank";
      a.click();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDownloadingId(null);
    }
  }

  const propertyPath = `/properties/${propertyId}`;
  const backLabel = property?.name?.trim() || "Property";
  const title = (
    <button
      type="button"
      onClick={() => navigate(propertyPath)}
      className="lg-title inline-flex max-w-full items-center gap-1.5 transition-colors duration-150 hover:text-muted-foreground"
    >
      <ArrowLeft className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <span className="truncate">{backLabel}</span>
    </button>
  );

  if (loading) {
    return (
      <PageShell title={title} width="max-w-6xl">
        <div className="space-y-3" aria-busy="true" aria-live="polite">
          <p className="text-sm text-muted-foreground">Loading unit…</p>
          <SkeletonRow />
          <SkeletonRow />
          <SkeletonRow />
        </div>
      </PageShell>
    );
  }

  if (loadFailed) {
    return (
      <PageShell title={title} width="max-w-6xl">
        <ErrorRetry message="This unit could not load. Please try again." onRetry={() => void load()} />
      </PageShell>
    );
  }

  if (!property || !unit) {
    return (
      <PageShell title={title} width="max-w-6xl">
        <div className="flex flex-col items-center gap-3 px-6 py-16 text-center">
          <p className="text-sm text-muted-foreground">We couldn’t find this unit.</p>
          <Button variant="outline" onClick={() => navigate(property ? propertyPath : "/properties")}>
            {property ? `Back to ${backLabel}` : "Back to properties"}
          </Button>
        </div>
      </PageShell>
    );
  }

  const palette = colorClasses(property.color);
  const unitName = unitDisplayName(unit.name);
  const openCount = orders.filter((w) => isOpenRequest(w)).length;
  const address = [property.address, property.city, property.state, property.zip]
    .filter(Boolean)
    .join(", ");
  const canFileForUnit = app.canCreateWorkOrders;
  const tenantName = unit.active_tenant_name?.trim() || null;

  return (
    <PageShell title={title} width="max-w-6xl">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-start gap-3">
          <div className={cn("flex size-12 shrink-0 items-center justify-center rounded-md", palette.bg, palette.text)}>
            <DoorOpen className="size-6" aria-hidden />
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h1 className="lg-title">{unitName}</h1>
              <span
                className={cn(
                  "lg-micro inline-flex items-center rounded-full border px-2 py-0.5 capitalize",
                  STATUS_TONE[unit.status],
                )}
              >
                {unit.status}
              </span>
            </div>
            <p className="mt-1 text-sm text-muted-foreground">{property.name}</p>
            {address ? (
              <p className="mt-0.5 flex items-center gap-1 text-sm text-muted-foreground">
                <MapPin className="h-3 w-3 shrink-0" aria-hidden />
                <span className="truncate">{address}</span>
              </p>
            ) : null}
          </div>
        </div>
        <div className="flex w-full flex-col gap-2 sm:w-auto sm:flex-row">
        {app.isAdmin ? (
          <Button asChild variant="outline" size="touch" className="w-full sm:w-auto">
            <a
              href={`/listings/${unitId}`}
              onClick={(e) => {
                if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                e.preventDefault();
                navigate(`/listings/${unitId}`);
              }}
            >
              <Globe className="h-4 w-4" aria-hidden /> Rental Listing
            </a>
          </Button>
        ) : null}
        {canFileForUnit ? (
          <Button
            variant="brand"
            size="touch"
            className="w-full sm:w-auto"
            onClick={() =>
              app.isLandlord
                ? navigate(`/maintenance/new?property=${propertyId}&unit=${unitId}`)
                : setWoDialogOpen(true)
            }
          >
            <Plus className="h-4 w-4" aria-hidden /> Request Maintenance
          </Button>
        ) : null}
        </div>
      </header>

      <section aria-label="Unit facts" className="grid grid-cols-2 gap-4 md:grid-cols-4">
        <Fact label="Bedrooms" value={String(unit.bedrooms)} />
        <Fact label="Bathrooms" value={String(unit.bathrooms)} />
        <Fact label="Size" value={unit.sqft ? `${unit.sqft} sqft` : "Not recorded"} />
        <Fact label="Open Requests" value={String(openCount)} tone={openCount > 0 ? "warn" : "default"} />
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="lg-section">Current tenant</h2>
        <Card className="flex items-center gap-3 p-4">
          {tenantName ? (
            <>
              <span
                className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-xs font-semibold text-muted-foreground"
                aria-hidden
              >
                {initials(tenantName)}
              </span>
              <p className="min-w-0 truncate text-sm font-medium">{tenantName}</p>
            </>
          ) : unit.status === "occupied" ? (
            <p className="text-sm text-muted-foreground">Occupied. The current tenant isn’t shown here.</p>
          ) : (
            <p className="text-sm text-muted-foreground">No current tenant. This unit is vacant.</p>
          )}
        </Card>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="lg-section">Maintenance Requests</h2>
        <RequestGroups
          orders={orders}
          showPlace={false}
          navigate={navigate}
          emptyText="No requests for this unit yet."
        />
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="lg-section">Documents</h2>
        {docsFailed ? (
          <ErrorRetry
            message="Documents could not load. Please try again."
            onRetry={() => void load({ quiet: true })}
          />
        ) : docs.length === 0 ? (
          <p className="rounded-md border border-border bg-card px-6 py-8 text-center text-sm text-muted-foreground">
            No documents for this unit yet.
          </p>
        ) : (
          <div className="flex flex-col gap-3">
            {docs.map((doc) => (
              <LandlordDocumentRow
                key={doc.id}
                model={
                  app.isLandlord
                    ? landlordDocumentRowModel(doc)
                    : { ...landlordDocumentRowModel(doc), audienceLabel: staffAudienceLabel(doc.visibility) }
                }
                showScope={false}
                onDownload={() => void downloadDoc(doc)}
                downloading={downloadingId === doc.id}
              />
            ))}
          </div>
        )}
      </section>

      {!app.isLandlord && app.canCreateWorkOrders ? (
        <AdminNewRequestDialog
          open={woDialogOpen}
          onOpenChange={(o) => {
            setWoDialogOpen(o);
            if (!o) void load({ quiet: true });
          }}
          defaults={woDefaults}
        />
      ) : null}
    </PageShell>
  );
}

function Fact({ label, value, tone = "default" }: { label: string; value: string; tone?: "default" | "warn" }) {
  return (
    <Card className="p-4">
      <div className="stat-label">{label}</div>
      <div className={cn("lg-stat mt-1 tabular-nums", tone === "warn" && "text-warning")}>{value}</div>
    </Card>
  );
}
