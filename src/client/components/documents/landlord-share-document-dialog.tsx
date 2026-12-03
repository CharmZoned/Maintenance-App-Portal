import { useEffect, useMemo, useState } from "react";
import { useApp } from "@/context";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { PROPERTY_DOCUMENT_ACCEPT } from "@/lib/data";
import type { DocumentVisibility, PropertyDocument, Unit } from "@/types";

const WHOLE_PROPERTY = "all";

type DocCategory = "lease" | "addendum" | "notice" | "other";

/**
 * Landlord "Share a document" (Figma documents / property documents).
 *
 * Reuses the same upload path as admin (`uploadPropertyDocument`) with
 * landlord-only visibility choices: office (`landlord`) or tenant (`tenant`).
 */
export function LandlordShareDocumentDialog({
  open,
  onOpenChange,
  defaultPropertyId,
  defaultUnitId,
  lockProperty = false,
  onShared,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  defaultPropertyId?: number | null;
  defaultUnitId?: number | null;
  /** When true, property cannot be changed (property page). */
  lockProperty?: boolean;
  onShared: (doc: PropertyDocument) => void;
}) {
  const { properties, listUnits, uploadPropertyDocument, setError } = useApp();
  const [propertyId, setPropertyId] = useState("");
  const [units, setUnits] = useState<Unit[]>([]);
  /** Avoid coercing a unit preset to whole-building while the unit list is still loading. */
  const [unitsStatus, setUnitsStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [unitId, setUnitId] = useState(WHOLE_PROPERTY);
  const [title, setTitle] = useState("");
  const [visibility, setVisibility] = useState<Exclude<DocumentVisibility, "staff">>("landlord");
  const [category, setCategory] = useState<DocCategory>("other");
  const [file, setFile] = useState<File | null>(null);
  const [saving, setSaving] = useState(false);
  /** Shown inside the dialog: the page-level error banner sits behind the modal overlay. */
  const [saveError, setSaveError] = useState<string | null>(null);
  const [unitsReload, setUnitsReload] = useState(0);

  const propertyOptions = useMemo(
    () =>
      [...properties]
        .map((p) => ({ id: p.id, name: p.name?.trim() || `Property #${p.id}` }))
        .sort((a, b) => a.name.localeCompare(b.name) || a.id - b.id),
    [properties],
  );

  useEffect(() => {
    if (!open) return;
    // lockProperty (property page) must trust defaultPropertyId even when the
    // portfolio list is still empty/failed — otherwise Share stays disabled.
    const preset =
      defaultPropertyId != null &&
      (lockProperty || propertyOptions.some((p) => p.id === defaultPropertyId))
        ? String(defaultPropertyId)
        : propertyOptions.length === 1
          ? String(propertyOptions[0].id)
          : "";
    setPropertyId(preset);
    setUnitId(defaultUnitId != null ? String(defaultUnitId) : WHOLE_PROPERTY);
    setUnits([]);
    setUnitsStatus(preset ? "loading" : "idle");
    setTitle("");
    setVisibility("landlord");
    setCategory("other");
    setFile(null);
    setSaveError(null);
    // Reset only when the dialog opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    if (!propertyId) {
      setUnits([]);
      setUnitsStatus("idle");
      return;
    }
    let cancelled = false;
    setUnitsStatus("loading");
    listUnits(Number(propertyId))
      .then((rows) => {
        if (cancelled) return;
        setUnits(rows);
        setUnitsStatus("ready");
      })
      .catch((err) => {
        if (cancelled) return;
        setUnits([]);
        setUnitsStatus("error");
        setError((err as Error).message || "Could not load units for this property.");
      });
    return () => {
      cancelled = true;
    };
  }, [propertyId, listUnits, setError, unitsReload]);

  useEffect(() => {
    if (unitId === WHOLE_PROPERTY) return;
    // Keep a unit preset (or selection) until we know the property's units.
    if (unitsStatus !== "ready") return;
    if (!units.some((unit) => String(unit.id) === unitId)) setUnitId(WHOLE_PROPERTY);
  }, [units, unitId, unitsStatus]);

  const canSave = Boolean(propertyId && file && title.trim()) && !saving;

  async function save() {
    if (!propertyId || !file || !title.trim()) return;
    try {
      setSaving(true);
      setSaveError(null);
      const doc = await uploadPropertyDocument({
        property_id: Number(propertyId),
        unit_id: unitId === WHOLE_PROPERTY ? null : Number(unitId),
        title: title.trim(),
        file,
        visibility,
        category,
      });
      onShared(doc);
      onOpenChange(false);
    } catch (err) {
      const message = (err as Error).message || "Could not share this document. Try again.";
      setSaveError(message);
      setError(message);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Share a document</DialogTitle>
        </DialogHeader>
        <div className="grid gap-3 py-2">
          <div className="grid gap-1.5">
            <Label>Property</Label>
            {lockProperty || propertyOptions.length <= 1 ? (
              <p className="text-sm text-foreground">
                {propertyOptions.find((p) => String(p.id) === propertyId)?.name ??
                  (propertyId ? `Property #${propertyId}` : "No property available")}
              </p>
            ) : (
              <Select value={propertyId} onValueChange={setPropertyId}>
                <SelectTrigger>
                  <SelectValue placeholder="Choose a property" />
                </SelectTrigger>
                <SelectContent>
                  {propertyOptions.map((p) => (
                    <SelectItem key={p.id} value={String(p.id)}>
                      {p.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="landlord-doc-title">Title</Label>
            <Input
              id="landlord-doc-title"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Lease agreement"
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="landlord-doc-file">File</Label>
            <Input
              id="landlord-doc-file"
              type="file"
              accept={PROPERTY_DOCUMENT_ACCEPT}
              onChange={(e) => setFile(e.target.files?.[0] ?? null)}
            />
          </div>
          <div className="grid gap-1.5">
            <Label>Unit (optional)</Label>
            <Select value={unitId} onValueChange={setUnitId}>
              <SelectTrigger>
                <SelectValue placeholder="Entire Property" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={WHOLE_PROPERTY}>Entire Property</SelectItem>
                {units.map((u) => (
                  <SelectItem key={u.id} value={String(u.id)}>
                    {u.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            {unitsStatus === "error" ? (
              <p className="text-sm text-destructive">
                Couldn't load this property's units.{" "}
                <button
                  type="button"
                  className="underline"
                  onClick={() => setUnitsReload((n) => n + 1)}
                >
                  Retry
                </button>
              </p>
            ) : null}
          </div>
          <div className="grid gap-1.5">
            <Label>Shared With</Label>
            <Select
              value={visibility}
              onValueChange={(v) => setVisibility(v as Exclude<DocumentVisibility, "staff">)}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="landlord">You and the Landlord Gopher Team</SelectItem>
                <SelectItem value="tenant">
                  {unitId === WHOLE_PROPERTY
                    ? "Every tenant at this property, and you"
                    : "This unit's tenant, and you"}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid gap-1.5">
            <Label>Document Type</Label>
            <Select value={category} onValueChange={(v) => setCategory(v as DocCategory)}>
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="lease">Lease</SelectItem>
                <SelectItem value="addendum">Addendum</SelectItem>
                <SelectItem value="notice">Notice</SelectItem>
                <SelectItem value="other">Other</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
        {saveError ? (
          <p role="alert" className="text-sm text-destructive">
            {saveError}
          </p>
        ) : null}
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={saving}>
            Cancel
          </Button>
          <Button onClick={() => void save()} disabled={!canSave}>
            {saving ? "Sharing…" : "Share"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
