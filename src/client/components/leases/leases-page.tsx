import { useEffect, useMemo, useState } from "react";
import { ClipboardList, Plus, Search } from "lucide-react";
import { useApp } from "@/context";
import { createSingleFlightLoader, type DeepLinkProps } from "@/lib/deep-link";
import { useDeepLinkOpen } from "@/hooks/use-deep-link-open";
import { cn, daysBetween, formatDate, formatMoney, toIsoDate } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { LeaseDialog } from "./lease-dialog";
import type { Lease } from "@/types";
import {
  LEASE_FILTERS,
  leaseAddressLines,
  leaseMatchesSearch,
  leasePeopleIncomplete,
  leaseTenantList,
  matchesLeaseFilter,
  type LeaseFilter,
} from "./lease-rows";
import { PageShell } from "@/components/page-shell";

const STATUS_TONE: Record<string, string> = {
  active: "default",
  upcoming: "secondary",
  ended: "outline",
  cancelled: "outline",
};

export function LeasesPage({
  navigate,
  search = "",
  replace,
}: { navigate: (to: string) => void } & DeepLinkProps) {
  const app = useApp();
  const [leases, setLeases] = useState<Lease[]>([]);
  const [loading, setLoading] = useState(true);
  const [filter, setFilter] = useState<LeaseFilter>("active");
  const [q, setQ] = useState("");
  const [dialogOpen, setDialogOpen] = useState(false);
  const [editing, setEditing] = useState<Lease | undefined>(undefined);

  const listLeases = app.listLeases;
  const setError = app.setError;
  const flight = useMemo(
    () =>
      createSingleFlightLoader(async () => {
        try {
          return await listLeases({ include_people: true });
        } catch (err) {
          setError((err as Error).message);
          return [] as Lease[];
        }
      }),
    [listLeases, setError],
  );

  async function load() {
    setLoading(true);
    try {
      const list = await flight.load();
      setLeases(list);
      return list;
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    let cancelled = false;
    (async () => {
      setLoading(true);
      try {
        const list = await flight.load();
        if (cancelled) return;
        setLeases(list);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [flight]);

  // Always replace so Back cannot re-enter ?lease= and re-fire this effect.
  useDeepLinkOpen({
    search,
    param: "lease",
    items: leases,
    loadList: () => flight.load(),
    onList: setLeases,
    onFound: (found) => {
      if (found.primary_tenant_id != null) {
        replace?.(`/tenants/${found.primary_tenant_id}`);
        return;
      }
      if (app.canMutatePortfolio) {
        setEditing(found);
        setDialogOpen(true);
        replace?.("/leases");
        return;
      }
      if (found.property_id != null) {
        replace?.(`/properties/${found.property_id}`);
        return;
      }
      replace?.("/leases");
    },
    onMiss: () => replace?.("/leases"),
  });

  const filtered = useMemo(() => {
    return leases.filter((l) => matchesLeaseFilter(l, filter) && leaseMatchesSearch(l, q));
  }, [leases, filter, q]);

  return (
    <PageShell
      title="Leases"
      meta={`${leases.length} total · ${leases.filter((l) => l.status === "active").length} active`}
      actions={
        app.canMutatePortfolio && leases.length > 0 ? (
          <Button onClick={() => { setEditing(undefined); setDialogOpen(true); }}>
            <Plus className="h-4 w-4" /> Add Lease
          </Button>
        ) : null
      }
    >

        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <Tabs value={filter} onValueChange={(v) => setFilter(v as LeaseFilter)}>
            <TabsList>
              {LEASE_FILTERS.map((option) => (
                <TabsTrigger key={option.value} value={option.value}>
                  {option.label}
                </TabsTrigger>
              ))}
            </TabsList>
          </Tabs>
          <div className="relative md:w-80">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input placeholder="Tenant, address or landlord" aria-label="Search leases by tenant, address or landlord" className="pl-9" value={q} onChange={(e) => setQ(e.target.value)} />
          </div>
        </div>

        {!loading && leasePeopleIncomplete(leases) ? (
          <p role="status" className="rounded-sm border border-border bg-warning-tint px-4 py-3 text-sm text-warning">
            Some co-tenant or landlord names couldn’t be loaded, so a lease may show only its main tenant. Reload the page to try again.
          </p>
        ) : null}

        {loading ? (
          <Card className="p-8 text-center text-sm text-muted-foreground">Loading…</Card>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 px-6 py-20 text-center">
            <ClipboardList className="size-7 text-faint" aria-hidden />
            <p className="font-medium">No leases here</p>
            <p className="max-w-sm text-sm leading-relaxed text-muted-foreground">{leases.length === 0 ? "Create your first lease to start collecting rent." : "Try a different filter."}</p>
            {leases.length === 0 && app.canMutatePortfolio && (
              <Button className="mt-2" onClick={() => { setEditing(undefined); setDialogOpen(true); }}>
                <Plus className="mr-1 h-4 w-4" /> Add Lease
              </Button>
            )}
          </div>
        ) : (
          <Card className="overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Tenants</TableHead>
                  <TableHead>Property Address</TableHead>
                  <TableHead>Landlord</TableHead>
                  <TableHead>Term</TableHead>
                  <TableHead className="text-right">Rent</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filtered.map((l) => {
                  const today = toIsoDate(new Date());
                  const daysToEnd = daysBetween(today, l.end_date);
                  const ending = l.status === "active" && daysToEnd >= 0 && daysToEnd <= 30;
                  const tenants = leaseTenantList(l);
                  const address = leaseAddressLines(l);
                  return (
                    <TableRow
                      key={l.id}
                      className="cursor-pointer"
                      onClick={() => { if (!app.canMutatePortfolio) return; setEditing(l); setDialogOpen(true); }}
                    >
                      <TableCell className="align-top">
                        {tenants.length > 0 ? (
                          <ul className="flex flex-col gap-1">
                            {tenants.map((tenant) => (
                              <li key={tenant.id}>
                                <button
                                  type="button"
                                  onClick={(e) => { e.stopPropagation(); navigate(`/tenants/${tenant.id}`); }}
                                  className="text-left font-medium hover:underline"
                                >
                                  {tenant.name}
                                </button>
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <span className="text-xs text-muted-foreground">No tenant</span>
                        )}
                      </TableCell>
                      <TableCell className="align-top">
                        <div className="text-sm font-medium">{address.street}</div>
                        {address.unit && <div className="text-xs text-muted-foreground">{address.unit}</div>}
                      </TableCell>
                      <TableCell className="align-top text-sm">
                        {l.landlord_name ? (
                          l.landlord_name
                        ) : (
                          <span className="text-xs text-muted-foreground">{l.landlord_name === undefined ? "—" : "Not set"}</span>
                        )}
                      </TableCell>
                      <TableCell className="align-top">
                        <div className="text-sm">{formatDate(l.start_date)} → {formatDate(l.end_date)}</div>
                        {ending && <div className="text-xs text-warning">Ends in {daysToEnd} day{daysToEnd === 1 ? "" : "s"}</div>}
                      </TableCell>
                      <TableCell className="text-right align-top tabular-nums">{formatMoney(l.monthly_rent, app.settings.currency)}/mo</TableCell>
                      <TableCell className="align-top">
                        <Badge variant={(STATUS_TONE[l.status] ?? "secondary") as never} className={cn("capitalize")}>
                          {l.status === "active" ? "Active Lease" : l.status}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </Card>
        )}

      <LeaseDialog
        open={dialogOpen}
        onOpenChange={(o) => { setDialogOpen(o); if (!o) load(); }}
        lease={editing}
      />
    </PageShell>
  );
}
