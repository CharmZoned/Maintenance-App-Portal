import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { X } from "lucide-react";
import {
  LandlordPageIntro,
  LandlordPortalTitle,
  sectionCardClass,
} from "@/components/landlord";
import { PageShell } from "@/components/page-shell";
import { ChoiceGroup, ErrorRetry, SupportContactNotice } from "@/components/patterns";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { useApp } from "@/context";
import { useSupportContact } from "@/hooks/use-support-contact";
import { cn } from "@/lib/utils";
import {
  MAINTENANCE_CATEGORIES,
  type MaintenanceCategory,
  type Property,
  type Unit,
  type WorkOrder,
  type WorkOrderPriority,
} from "@/types";
import { MAX_MAINTENANCE_PHOTOS } from "./work-order-status";

/**
 * `common` covers common areas and the whole property: both save `unit_id =
 * null` and there is no column to tell them apart, so the form offers one
 * choice that every place label (request page, queue) prints the same way.
 */
type WhereChoice = `unit:${number}` | "common";
type EmergencyChoice = "no" | "yes";
type DraftPhase = "editing" | "saving" | "failed" | "success";

const SAVE_ERROR = "We couldn’t submit your maintenance request. Check your connection and try again.";

function photoCountLabel(n: number): string {
  return n === 1 ? "1 photo" : `${n} photos`;
}

function newSubmissionId(): string {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now().toString(16)}-${Math.random().toString(16).slice(2)}`;
}

function propertyLabel(property: Property): string {
  const place = [property.address, property.city].filter(Boolean).join(", ");
  return place ? `${property.name} · ${place}` : property.name;
}

function parsePrefills(search: string): { propertyId: number | null; unitId: number | null } {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const propertyRaw = Number(params.get("property"));
  const unitRaw = Number(params.get("unit"));
  return {
    propertyId: Number.isFinite(propertyRaw) && propertyRaw > 0 ? propertyRaw : null,
    unitId: Number.isFinite(unitRaw) && unitRaw > 0 ? unitRaw : null,
  };
}

/**
 * Landlord Request Maintenance (Figma LRI "Report an issue"; terminology D18). Full page — property + where pickers,
 * then the same core fields as tenant submit. Photos upload after insert via
 * `uploadMaintenancePhoto` (RLS: the landlord's own Open, unassigned draft).
 *
 * If the request saves but a photo upload fails, the page stays on the form
 * with the saved request held in `savedRow`: "Try again" uploads the remaining
 * files to that same request instead of filing a second one.
 */
export function LandlordReportIssuePage({
  search = "",
  navigate,
}: {
  search?: string;
  navigate?: (to: string) => void;
}) {
  const app = useApp();
  const prefills = useMemo(() => parsePrefills(search), [search]);

  const [propertyId, setPropertyId] = useState<number | null>(prefills.propertyId);
  const [where, setWhere] = useState<WhereChoice | null>(
    prefills.unitId != null ? (`unit:${prefills.unitId}` as WhereChoice) : null,
  );
  const [units, setUnits] = useState<Unit[]>([]);
  const [unitsStatus, setUnitsStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [unitsError, setUnitsError] = useState<string | null>(null);
  const [unitsRetryKey, setUnitsRetryKey] = useState(0);

  const [category, setCategory] = useState<MaintenanceCategory | "">("");
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [emergency, setEmergency] = useState<EmergencyChoice>("no");
  const [contactTenant, setContactTenant] = useState(true);

  const [phase, setPhase] = useState<DraftPhase>("editing");
  const [saveError, setSaveError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [created, setCreated] = useState<WorkOrder | null>(null);
  /** Request already inserted whose photos still need to upload. */
  const [savedRow, setSavedRow] = useState<WorkOrder | null>(null);
  const uploadedRef = useRef(new Set<File>());

  const submissionIdRef = useRef(newSubmissionId());
  const savingRef = useRef(false);
  const titleRef = useRef<HTMLInputElement>(null);

  const properties = app.properties;
  const listUnits = app.listUnits;
  const submitLandlordRequest = app.submitLandlordRequest;
  const uploadMaintenancePhoto = app.uploadMaintenancePhoto;
  const setNotice = app.setNotice;

  const selectedUnit =
    where?.startsWith("unit:") && unitsStatus === "ready"
      ? units.find((u) => u.id === Number(where.slice(5))) ?? null
      : null;
  const showContactTenant = selectedUnit != null && Boolean(selectedUnit.active_tenant_name);

  useEffect(() => {
    if (propertyId == null) {
      setUnits([]);
      setUnitsStatus("idle");
      setUnitsError(null);
      return;
    }
    let cancelled = false;
    setUnitsStatus("loading");
    setUnitsError(null);
    (async () => {
      try {
        const list = await listUnits(propertyId);
        if (cancelled) return;
        setUnits(list);
        setUnitsStatus("ready");
        setWhere((prev) => {
          if (prev == null) return prev;
          if (prev === "common") return prev;
          const id = Number(prev.slice(5));
          return list.some((u) => u.id === id) ? prev : null;
        });
      } catch (err) {
        if (cancelled) return;
        setUnits([]);
        setUnitsError((err as Error).message || "Couldn’t load units.");
        setUnitsStatus("error");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [propertyId, listUnits, unitsRetryKey]);

  const previews = useMemo(
    () => files.map((f) => ({ file: f, url: URL.createObjectURL(f) })),
    [files],
  );
  useEffect(() => {
    return () => {
      for (const p of previews) URL.revokeObjectURL(p.url);
    };
  }, [previews]);

  const saving = phase === "saving";
  const fieldsDisabled = saving || phase === "success";
  // Once the request row exists only the photos can still change.
  const requestFieldsDisabled = fieldsDisabled || savedRow != null;

  function addFiles(list: FileList | null) {
    if (!list) return;
    setFiles((prev) => [...prev, ...Array.from(list)].slice(0, MAX_MAINTENANCE_PHOTOS));
  }

  function removeFile(index: number) {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  }

  function validate(): Record<string, string> {
    const next: Record<string, string> = {};
    if (propertyId == null) next.property = "Choose a property.";
    if (where == null) next.where = "Choose where the issue is.";
    if (!category) next.category = "Choose a category.";
    if (!title.trim()) next.title = "Add a short title.";
    if (!description.trim()) next.description = "Add a short description.";
    return next;
  }

  function finish(row: WorkOrder, photosSent: number) {
    setCreated(row);
    setSavedRow(null);
    setSaveError(null);
    setPhase("success");
    setNotice(
      photosSent
        ? "Maintenance request submitted with photos. The Landlord Gopher Team will review it."
        : "Maintenance request submitted. The Landlord Gopher Team will review it.",
    );
  }

  async function save() {
    const errors = savedRow ? {} : validate();
    setFieldErrors(errors);
    if (Object.keys(errors).length || savingRef.current) return;

    savingRef.current = true;
    setPhase("saving");
    setSaveError(null);

    const unitId = where?.startsWith("unit:") ? Number(where.slice(5)) : null;
    // Occupied unit: the checkbox decides (checked = contact the tenant first).
    // Vacant unit or Shared Area: no tenant to call, so technicians may enter.
    const permissionToEnter = showContactTenant ? !contactTenant : true;
    // Priority is admin-only (Wave 2 / product feedback F6). Landlord intake always Normal.
    // Optional "feels urgent" copy can be appended to the description for triage.
    const descriptionWithUrgency =
      emergency === "yes"
        ? `${description.trim()}\n\n(Landlord note: feels urgent — admin to set priority.)`
        : description.trim();

    try {
      const row =
        savedRow ??
        (await submitLandlordRequest({
          title: title.trim(),
          description: descriptionWithUrgency,
          category: category as MaintenanceCategory,
          property_id: propertyId!,
          unit_id: unitId,
          permission_to_enter: permissionToEnter,
          priority: "normal",
          client_submission_id: submissionIdRef.current,
        }));

      const wanted = files.slice(0, MAX_MAINTENANCE_PHOTOS);
      const pending = wanted.filter((file) => !uploadedRef.current.has(file));
      const results = await Promise.allSettled(
        pending.map(async (file) => {
          await uploadMaintenancePhoto(row.id, file);
          uploadedRef.current.add(file);
        }),
      );
      const failed = results.filter((r) => r.status === "rejected").length;

      if (failed) {
        setSavedRow(row);
        setPhase("failed");
        const ref = row.request_number?.trim() || `#${row.id}`;
        setSaveError(
          `Your maintenance request ${ref} was submitted, but ${photoCountLabel(failed)} didn’t upload. ` +
            "Try again to add them to the same request, or continue without them.",
        );
        return;
      }

      finish(row, wanted.length);
    } catch (err) {
      const raw = (err as Error)?.message?.trim();
      const message = raw && !/fetch|network/i.test(raw) ? raw : SAVE_ERROR;
      setPhase("failed");
      setSaveError(`${message} Your request is still here.`);
    } finally {
      savingRef.current = false;
    }
  }

  function goBack() {
    navigate?.("/maintenance");
  }

  function openCreated() {
    if (created) navigate?.(`/maintenance/${created.id}`);
  }

  const supportContact = useSupportContact();
  const phone = supportContact.officePhone;
  const email = supportContact.officeEmail;

  return (
    <PageShell
      title={
        <LandlordPortalTitle
          crumb="Landlord Portal / Maintenance Requests / Request Maintenance"
          mobileLabel="Request Maintenance"
        />
      }
      titleIsPageHeading={false}
    >
      <div className="flex flex-col gap-6 pb-24 md:pb-8">
        <button
          type="button"
          onClick={goBack}
          className="hidden w-fit rounded-sm px-2 py-2.5 lg-body-medium text-brand-text md:inline-flex"
        >
          ‹ Maintenance Requests
        </button>

        <LandlordPageIntro
          eyebrow="Maintenance Requests"
          title="Request Maintenance"
          description="Tell Landlord Gopher what needs fixing. We’ll assign someone and keep you posted."
        />

        {phase === "success" && created ? (
          <SuccessCard
            request={created}
            onOpen={openCreated}
            onAnother={() => {
              submissionIdRef.current = newSubmissionId();
              uploadedRef.current = new Set();
              setSavedRow(null);
              setTitle("");
              setDescription("");
              setCategory("");
              setFiles([]);
              setEmergency("no");
              setContactTenant(true);
              setCreated(null);
              setPhase("editing");
              setSaveError(null);
              setFieldErrors({});
              titleRef.current?.focus();
            }}
            onBack={goBack}
          />
        ) : (
          <div className="grid gap-6 xl:grid-cols-[minmax(0,720px)_minmax(280px,408px)] xl:items-start">
            <form
              className={cn(sectionCardClass("gap-5 p-5 md:p-6"), "border")}
              onSubmit={(e) => {
                e.preventDefault();
                void save();
              }}
              noValidate
            >
              <Field
                label="Property"
                required
                error={fieldErrors.property}
                htmlFor="landlord-property"
              >
                <Select
                  value={propertyId != null ? String(propertyId) : undefined}
                  onValueChange={(v) => {
                    setPropertyId(Number(v));
                    setWhere(null);
                    setFieldErrors((prev) => {
                      const { property: _, ...rest } = prev;
                      return rest;
                    });
                  }}
                  disabled={requestFieldsDisabled || properties.length === 0}
                >
                  <SelectTrigger
                    id="landlord-property"
                    className="h-12 min-h-11 w-full"
                    aria-invalid={Boolean(fieldErrors.property)}
                    aria-required
                  >
                    <SelectValue placeholder="Select a property" />
                  </SelectTrigger>
                  <SelectContent>
                    {properties.map((p) => (
                      <SelectItem key={p.id} value={String(p.id)}>
                        {propertyLabel(p)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {properties.length === 0 ? (
                  <p className="mt-1.5 text-sm text-destructive">
                    No properties are linked to your account yet. Message Landlord Gopher to get connected.
                  </p>
                ) : null}
              </Field>

              <Field label="Where is the issue?" required error={fieldErrors.where}>
                {propertyId == null ? (
                  <div className="flex min-h-14 items-center rounded-sm bg-muted px-4 py-3 lg-body text-muted-foreground">
                    Choose a property first to see its units and areas.
                  </div>
                ) : unitsStatus === "loading" ? (
                  <div className="flex min-h-14 items-center rounded-sm bg-muted px-4 py-3 lg-body text-muted-foreground">
                    Loading units…
                  </div>
                ) : unitsStatus === "error" ? (
                  <ErrorRetry
                    message={unitsError || "Couldn’t load units."}
                    onRetry={() => setUnitsRetryKey((k) => k + 1)}
                  />
                ) : (
                  <WhereGrid
                    units={units}
                    value={where}
                    disabled={requestFieldsDisabled}
                    onChange={(next) => {
                      setWhere(next);
                      setFieldErrors((prev) => {
                        const { where: _, ...rest } = prev;
                        return rest;
                      });
                      if (next.startsWith("unit:")) {
                        const unit = units.find((u) => u.id === Number(next.slice(5)));
                        setContactTenant(Boolean(unit?.active_tenant_name));
                      }
                    }}
                  />
                )}
              </Field>

              {showContactTenant ? (
                <label className="flex cursor-pointer gap-3 rounded-sm py-1">
                  <input
                    type="checkbox"
                    className="mt-1 size-[22px] shrink-0 rounded-xs border border-input accent-brand"
                    checked={contactTenant}
                    disabled={requestFieldsDisabled}
                    onChange={(e) => setContactTenant(e.target.checked)}
                  />
                  <span className="min-w-0">
                    <span className="block lg-body-medium text-foreground">
                      Schedule Entry with Tenant
                    </span>
                    <span className="mt-0.5 block lg-caption text-muted-foreground">
                      {contactTenant
                        ? `On by default. Landlord Gopher will contact ${selectedUnit?.active_tenant_name} to arrange a time.`
                        : "Technicians may enter if no one is home."}
                    </span>
                  </span>
                </label>
              ) : null}

              <Field
                label="Category"
                required
                error={fieldErrors.category}
                htmlFor="landlord-category"
              >
                <Select
                  value={category || undefined}
                  onValueChange={(v) => {
                    setCategory(v as MaintenanceCategory);
                    setFieldErrors((prev) => {
                      const { category: _, ...rest } = prev;
                      return rest;
                    });
                  }}
                  disabled={requestFieldsDisabled}
                >
                  <SelectTrigger
                    id="landlord-category"
                    className="h-12 min-h-11 w-full"
                    aria-invalid={Boolean(fieldErrors.category)}
                    aria-required
                  >
                    <SelectValue placeholder="Select a category" />
                  </SelectTrigger>
                  <SelectContent>
                    {MAINTENANCE_CATEGORIES.map((c) => (
                      <SelectItem key={c} value={c}>
                        {c}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>

              <Field label="Title" required error={fieldErrors.title} htmlFor="landlord-title">
                <Input
                  ref={titleRef}
                  id="landlord-title"
                  className="h-12 min-h-11"
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                    if (e.target.value.trim()) {
                      setFieldErrors((prev) => {
                        const { title: _, ...rest } = prev;
                        return rest;
                      });
                    }
                  }}
                  placeholder='Short summary, like "Sink draining slowly"'
                  disabled={requestFieldsDisabled}
                  aria-invalid={Boolean(fieldErrors.title)}
                  aria-required
                  required
                />
              </Field>

              <Field
                label="Description"
                required
                error={fieldErrors.description}
                htmlFor="landlord-description"
              >
                <Textarea
                  id="landlord-description"
                  value={description}
                  onChange={(e) => {
                    setDescription(e.target.value);
                    if (e.target.value.trim()) {
                      setFieldErrors((prev) => {
                        const { description: _, ...rest } = prev;
                        return rest;
                      });
                    }
                  }}
                  rows={4}
                  placeholder="What’s happening, where exactly, and since when?"
                  disabled={requestFieldsDisabled}
                  className="min-h-[104px]"
                  aria-invalid={Boolean(fieldErrors.description)}
                  aria-required
                  required
                />
              </Field>

              <div className="space-y-1.5">
                <Label className="text-sm font-medium text-foreground">Photos</Label>
                <p className="lg-caption text-muted-foreground">
                  Optional · up to {MAX_MAINTENANCE_PHOTOS} photos. They help us send the right person.
                </p>
                <div className="flex flex-wrap items-center gap-3 pt-1">
                  {previews.map((p, i) => (
                    <div
                      key={p.url}
                      className="relative size-[72px] overflow-hidden rounded-sm border border-border bg-muted"
                    >
                      <img src={p.url} alt={p.file.name} className="size-full object-cover" />
                      <button
                        type="button"
                        className="absolute right-1 top-1 rounded-sm bg-background/90 p-1"
                        onClick={() => removeFile(i)}
                        aria-label="Remove photo"
                        disabled={fieldsDisabled || uploadedRef.current.has(p.file)}
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  ))}
                  {files.length < MAX_MAINTENANCE_PHOTOS ? (
                    <label
                      className={cn(
                        "flex size-[72px] cursor-pointer items-center justify-center rounded-sm border border-dashed border-input bg-card lg-body-medium text-brand-text",
                        fieldsDisabled && "cursor-not-allowed opacity-60",
                      )}
                    >
                      + Add
                      <input
                        type="file"
                        accept="image/*"
                        multiple
                        className="sr-only"
                        disabled={fieldsDisabled}
                        onChange={(e) => {
                          addFiles(e.target.files);
                          e.target.value = "";
                        }}
                      />
                    </label>
                  ) : null}
                  <span className="lg-caption text-muted-foreground">
                    {files.length} of {MAX_MAINTENANCE_PHOTOS} added
                  </span>
                </div>
              </div>

              <fieldset disabled={requestFieldsDisabled} className="m-0 min-w-0 border-0 p-0 disabled:opacity-60">
                <ChoiceGroup
                  label="Is this an emergency? *"
                  name="landlord-emergency"
                  value={emergency}
                  onChange={setEmergency}
                  options={[
                    { value: "no", label: "No" },
                    { value: "yes", label: "Yes" },
                  ]}
                />
              </fieldset>

              <aside
                role="note"
                className="rounded-sm bg-warning-tint px-4 py-3 text-foreground"
              >
                <p className="lg-body-medium">
                  For fire, gas, flooding or anyone in danger, call 911 first.
                </p>
                <p className="mt-0.5 lg-caption text-muted-foreground">
                  Then call Landlord Gopher
                  {phone.configured ? ` on ${phone.value}` : ""}.
                </p>
              </aside>

              {phase === "failed" && saveError ? (
                <p
                  role="alert"
                  className="rounded-sm bg-destructive-tint px-3 py-2 text-sm leading-5 text-destructive"
                >
                  {saveError}
                </p>
              ) : null}

              <div className="flex flex-col-reverse gap-3 border-t border-border pt-5 sm:flex-row sm:items-center sm:justify-between">
                <Button
                  type="button"
                  variant="secondary"
                  size="touch"
                  className="w-full sm:w-[120px]"
                  onClick={goBack}
                  disabled={saving}
                >
                  Cancel
                </Button>
                <div className="flex flex-col-reverse gap-3 sm:flex-row">
                  {savedRow && phase === "failed" ? (
                    <Button
                      type="button"
                      variant="secondary"
                      size="touch"
                      className="w-full sm:w-auto"
                      onClick={() => finish(savedRow, uploadedRef.current.size)}
                    >
                      Continue without photos
                    </Button>
                  ) : null}
                  <Button
                    type="submit"
                    variant="brand"
                    size="touch"
                    className="w-full sm:w-[180px]"
                    disabled={saving || properties.length === 0}
                  >
                    {saving ? "Submitting…" : phase === "failed" ? "Try again" : "Submit Maintenance Request"}
                  </Button>
                </div>
              </div>
            </form>

            <aside className="hidden space-y-4 xl:block">
              <div className={sectionCardClass("gap-4 p-6")}>
                <h2 className="lg-section text-foreground">What happens next</h2>
                <ol className="space-y-4">
                  <NextStep n={1}>
                    Landlord Gopher reviews your request, usually the same business day.
                  </NextStep>
                  <NextStep n={2}>
                    We assign a pro and schedule a visit. Your tenant is contacted if entry is needed.
                  </NextStep>
                  <NextStep n={3}>Follow status and message us on the request page.</NextStep>
                </ol>
              </div>
              <div className={sectionCardClass("gap-2 p-6")}>
                <p className="lg-body-medium text-foreground">Need to talk it through?</p>
                <SupportContactNotice variant="list" audience="owner" className="mt-1" />
                {!supportContact.configured ? (
                  <p className="lg-caption text-muted-foreground">
                    {email.configured ? email.value : "Support contact not configured."}
                  </p>
                ) : null}
              </div>
            </aside>
          </div>
        )}
      </div>
    </PageShell>
  );
}

function Field({
  label,
  required,
  error,
  htmlFor,
  children,
}: {
  label: string;
  required?: boolean;
  error?: string;
  htmlFor?: string;
  children: ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor} className="text-sm font-medium text-foreground">
        {label}
        {required ? " *" : null}
      </Label>
      {children}
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function WhereGrid({
  units,
  value,
  onChange,
  disabled,
}: {
  units: Unit[];
  value: WhereChoice | null;
  onChange: (value: WhereChoice) => void;
  disabled?: boolean;
}) {
  const options: { id: WhereChoice; title: string; subtitle: string }[] = [
    ...units.map((u) => ({
      id: `unit:${u.id}` as WhereChoice,
      title: `Unit ${u.name}`,
      subtitle: u.active_tenant_name || "Vacant",
    })),
    {
      id: "common",
      title: "Shared Area",
      subtitle: "Hallways, outside, roof, heating — anything not in one unit",
    },
  ];

  return (
    <div className="grid gap-3 sm:grid-cols-2" role="radiogroup" aria-label="Where is the issue?">
      {options.map((option) => {
        const checked = value === option.id;
        return (
          <label
            key={option.id}
            className={cn(
              "flex min-h-[76px] cursor-pointer gap-3 rounded-sm border px-4 py-3",
              checked ? "border-brand bg-brand-tint" : "border-border bg-card",
              disabled && "cursor-not-allowed opacity-60",
            )}
          >
            <input
              type="radio"
              name="landlord-where"
              className="sr-only"
              checked={checked}
              disabled={disabled}
              onChange={() => onChange(option.id)}
            />
            <span
              aria-hidden
              className={cn(
                "mt-1 flex size-4 shrink-0 items-center justify-center rounded-full border",
                checked ? "border-brand" : "border-muted-foreground/60",
              )}
            >
              {checked ? <span className="size-2 rounded-full bg-brand" /> : null}
            </span>
            <span className="min-w-0">
              <span className="block lg-body-medium text-foreground">{option.title}</span>
              <span className="mt-0.5 block lg-caption text-muted-foreground">{option.subtitle}</span>
            </span>
          </label>
        );
      })}
    </div>
  );
}

function NextStep({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex gap-3">
      <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-brand-tint text-xs font-semibold text-brand-text">
        {n}
      </span>
      <p className="lg-body text-foreground">{children}</p>
    </li>
  );
}

function SuccessCard({
  request,
  onOpen,
  onAnother,
  onBack,
}: {
  request: WorkOrder;
  onOpen: () => void;
  onAnother: () => void;
  onBack: () => void;
}) {
  return (
    <div className={cn(sectionCardClass("max-w-[720px] gap-4 p-6"))}>
      <p className="lg-label uppercase text-muted-foreground">Request sent</p>
      <h2 className="lg-section text-foreground">Thanks — we’ve got it.</h2>
      <p className="lg-body text-muted-foreground">
        {request.request_number ? `${request.request_number} · ` : ""}
        {request.title}. Landlord Gopher will review it and update the request page.
      </p>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button type="button" variant="brand" size="touch" onClick={onOpen}>
          Open request
        </Button>
        <Button type="button" variant="secondary" size="touch" onClick={onAnother}>
          Report another
        </Button>
        <Button type="button" variant="secondary" size="touch" onClick={onBack}>
          Back to Maintenance
        </Button>
      </div>
    </div>
  );
}
