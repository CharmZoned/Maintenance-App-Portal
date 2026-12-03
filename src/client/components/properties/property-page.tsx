import { useEffect, useState } from "react";
import { unitPagePath } from "./property-requests";
import { withFrom } from "@/lib/back-link";
import { ArrowLeft, Building2, MapPin, Pencil, Plus, Wrench } from "lucide-react";
import { useApp } from "@/context";
import { cn, colorClasses, formatDate, formatMoney } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { PropertyDialog } from "./property-dialog";
import { UnitDialog } from "./unit-dialog";
import { PropertyDocumentsPanel } from "./property-documents-panel";
import { AdminNewRequestDialog } from "../maintenance/admin-new-request-dialog";
import { PriorityChip, StatusChip } from "@/components/patterns";
import { priorityLevel, toRequestStatus } from "@/lib/request-status";
import { PROPERTY_TYPE_LABELS, UNIT_READINESS_LABELS, type Property, type Unit, type WorkOrder } from "@/types";
import { PageShell } from "@/components/page-shell";

const STATUS_TONE: Record<string, string> = {
  vacant: "bg-warning-tint text-warning",
  occupied: "bg-success-tint text-success",
};

const READINESS_TONE: Record<string, string> = {
  ready: "bg-success-tint text-success",
  turnover_needed: "bg-info-tint text-info",
  turnover_in_progress: "bg-info-tint text-info",
  rehab_needed: "bg-warning-tint text-warning",
  rehab_in_progress: "bg-warning-tint text-warning",
};

export function PropertyPage({ id, navigate }: { id: number; navigate: (to: string) => void }) {
  const app = useApp();
  const [property, setProperty] = useState<Property | null>(null);
  const [units, setUnits] = useState<Unit[]>([]);
  const [workOrders, setWorkOrders] = useState<WorkOrder[]>([]);
  const [loading, setLoading] = useState(true);
  const [editingProperty, setEditingProperty] = useState(false);
  const [editingUnit, setEditingUnit] = useState<Unit | undefined>(undefined);
  const [unitDialogOpen, setUnitDialogOpen] = useState(false);
  const [woDialogOpen, setWoDialogOpen] = useState(false);

  async function load() {
    try {
      setLoading(true);
      const [p, ulist, wlist] = await Promise.all([
        app.getProperty(id),
        app.listUnits(id),
        app.listWorkOrders({ property_id: id }),
      ]);
      setProperty(p);
      setUnits(ulist);
      setWorkOrders(wlist);
    } catch (err) {
      app.setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  if (loading) {
    return (
      <div className="flex flex-1 items-center justify-center text-muted-foreground">
        Loading property…
      </div>
    );
  }
  if (!property) {
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2">
        <p className="text-sm text-muted-foreground">Property not found.</p>
        <Button variant="outline" onClick={() => navigate("/properties")}>Back to properties</Button>
      </div>
    );
  }

  const palette = colorClasses(property.color);
  const occupied = units.filter((u) => u.status === "occupied").length;
  const totalRent = units.reduce((sum, u) => sum + (u.market_rent ?? 0), 0);
  const openWorkOrders = workOrders.filter((w) => w.status !== "closed");

  return (
    <PageShell
      title={
        <button
          type="button"
          onClick={() => navigate("/properties")}
          className="lg-title inline-flex items-center gap-1.5 transition-colors duration-150 hover:text-muted-foreground"
        >
          <ArrowLeft className="size-4 text-muted-foreground" aria-hidden />
          Properties
        </button>
      }
      width="max-w-7xl"
    >
        <header className="flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className={cn("flex size-12 items-center justify-center rounded-md", palette.bg, palette.text)}>
              <Building2 className="size-6" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="lg-title">{property.name}</h1>
                <span className="lg-micro rounded-full border bg-muted/30 px-2 py-0.5 text-muted-foreground">
                  {PROPERTY_TYPE_LABELS[property.type] ?? property.type}
                </span>
              </div>
              {(property.address || property.city) && (
                <p className="mt-1 flex items-center gap-1 text-sm text-muted-foreground">
                  <MapPin className="h-3 w-3" />
                  {[property.address, property.city, property.state, property.zip].filter(Boolean).join(", ")}
                </p>
              )}
              {property.landlord_name && (
                <p className="mt-1 text-sm text-muted-foreground">
                  Landlord: {property.landlord_name}
                </p>
              )}
            </div>
          </div>
          {app.canMutatePortfolio && (
            <Button variant="outline" onClick={() => setEditingProperty(true)}>
              <Pencil className="mr-1 h-4 w-4" /> Edit Property
            </Button>
          )}
        </header>

        <section className="grid grid-cols-2 gap-4 md:grid-cols-4">
          <SummaryCard label="Units" value={String(units.length)} />
          <SummaryCard label="Occupied" value={`${occupied}/${units.length}`} />
          <SummaryCard label="Market rent" value={formatMoney(totalRent, app.settings.currency)} />
          <SummaryCard label="Open Requests" value={String(openWorkOrders.length)} tone={openWorkOrders.length > 0 ? "warn" : "default"} />
        </section>

        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="lg-section">Units</h2>
            {app.canMutatePortfolio && (
              <Button size="sm" onClick={() => { setEditingUnit(undefined); setUnitDialogOpen(true); }}>
                <Plus className="mr-1 h-4 w-4" /> Add Unit
              </Button>
            )}
          </div>
          {units.length === 0 ? (
            <Card className="p-8 text-center text-sm text-muted-foreground">
              No units yet. Add one to start tracking leases and rent.
            </Card>
          ) : (
            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
              {units.map((u) => (
                <Card key={u.id} className={cn("p-4", app.canMutatePortfolio && "cursor-pointer transition-colors duration-150 hover:bg-muted")} onClick={() => { if (!app.canMutatePortfolio) return; setEditingUnit(u); setUnitDialogOpen(true); }}>
                  <div className="flex items-start justify-between">
                    <div>
                      <h3 className="font-semibold">
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            navigate(unitPagePath(id, u.id));
                          }}
                          className="rounded-xs text-left underline-offset-4 outline-none hover:underline focus-visible:ring-[3px] focus-visible:ring-ring/40"
                        >
                          {u.name}
                        </button>
                      </h3>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {u.bedrooms} bd · {u.bathrooms} ba{u.sqft ? ` · ${u.sqft} sqft` : ""}
                      </p>
                    </div>
                    <div className="flex flex-col items-end gap-1">
                      <span className={cn("lg-micro inline-flex items-center rounded-full border px-2 py-0.5 capitalize", STATUS_TONE[u.status])}>
                        {u.status}
                      </span>
                      {u.readiness_status !== "ready" && (
                        <span className={cn("lg-micro inline-flex items-center rounded-full border px-2 py-0.5", READINESS_TONE[u.readiness_status])}>
                          {UNIT_READINESS_LABELS[u.readiness_status] ?? u.readiness_status}
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="mt-3 flex items-end justify-between border-t pt-3">
                    <div>
                      <div className="stat-label">Market rent</div>
                      <div className="text-sm font-semibold tabular-nums">{formatMoney(u.market_rent, app.settings.currency)}</div>
                    </div>
                    {u.active_tenant_name && (
                      <div className="text-right text-xs text-muted-foreground">{u.active_tenant_name}</div>
                    )}
                  </div>
                </Card>
              ))}
            </div>
          )}
        </section>

        <section>
          <div className="mb-3 flex items-center justify-between">
            <h2 className="lg-section">Maintenance Requests</h2>
            {app.canCreateWorkOrders && (
              <Button size="sm" variant="outline" onClick={() => setWoDialogOpen(true)}>
                <Plus className="mr-1 h-4 w-4" /> Request Maintenance
              </Button>
            )}
          </div>
          {workOrders.length === 0 ? (
            <Card className="p-8 text-center text-sm text-muted-foreground">No maintenance requests for this property.</Card>
          ) : (
            <Card className="divide-y">
              {workOrders.map((w) => (
                <a
                  key={w.id}
                  href={withFrom(`/maintenance/${w.id}`)}
                  onClick={(e) => {
                    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
                    e.preventDefault();
                    navigate(withFrom(`/maintenance/${w.id}`));
                  }}
                  className="flex items-center justify-between gap-4 p-4 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <div className="flex min-w-0 items-start gap-3">
                    <Wrench className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium">{w.title}</p>
                      <p className="truncate text-xs text-muted-foreground">
                        {[w.unit_name ? `Unit ${w.unit_name}` : "Shared Area", w.vendor_name, formatDate(w.created_at)]
                          .filter(Boolean)
                          .join(" · ")}
                      </p>
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    {priorityLevel(w.priority) ? <PriorityChip level={priorityLevel(w.priority)!} /> : null}
                    <StatusChip status={toRequestStatus(w)} />
                  </div>
                </a>
              ))}
            </Card>
          )}
        </section>

        <PropertyDocumentsPanel propertyId={property.id} units={units} />

      <PropertyDialog
        open={editingProperty}
        onOpenChange={(o) => { setEditingProperty(o); if (!o) load(); }}
        property={property}
      />
      <UnitDialog
        open={unitDialogOpen}
        onOpenChange={(o) => { setUnitDialogOpen(o); if (!o) load(); }}
        propertyId={property.id}
        unit={editingUnit}
      />
      {app.canCreateWorkOrders ? (
        <AdminNewRequestDialog
          open={woDialogOpen}
          onOpenChange={(o) => { setWoDialogOpen(o); if (!o) load(); }}
          defaults={{ property_id: property.id }}
        />
      ) : null}
    </PageShell>
  );
}

function SummaryCard({ label, value, tone = "default" }: { label: string; value: string; tone?: "default" | "warn" }) {
  return (
    <Card className="p-4">
      <div className="stat-label">{label}</div>
      <div className={cn("lg-stat mt-1 tabular-nums", tone === "warn" && "text-warning")}>{value}</div>
    </Card>
  );
}
