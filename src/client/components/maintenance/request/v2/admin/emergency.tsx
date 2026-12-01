/**
 * Emergency (decision #6): an admin declares it with a reason, a worker and
 * make-safe cost lines (`mr_declare_emergency`). The worker is assigned
 * directly and the landlord ratifies afterwards. The landlord price is capped
 * ($500 by default); the server refuses above it (`OVER_EMERGENCY_CAP`).
 * The markup is the resolved rule (the RPC takes no markup arguments).
 */
import { useMemo, useState } from "react";
import { Siren } from "lucide-react";
import { Button } from "@/components/ui/button";
import { pricingPreviewFromForm } from "@/lib/maintenance-workflow";
import { parseMoneyToCents } from "@/lib/money";
import { formatActivityStamp } from "@/lib/request-status";
import { fieldError, useAdminAction, type AdminPanelContext } from "./admin-action";
import { FieldNote, SelectField, TextAreaField, TextField, TOUCH_BUTTON } from "./admin-ui";
import { ConfirmActionDialog } from "./confirm-action-dialog";
import { expiryFromInput } from "./offer-composer";
import { PricingPreview } from "./pricing-editor";
import { money, ruleOf, staffName, workerChoices } from "./pricing-draft";

/** Contract §0.3 default; the server's setting decides. */
export const EMERGENCY_CAP_CENTS = 50000;

/** Stages before work starts (an emergency can be declared in any of them). */
export const PRE_WORK_STAGES = ["submitted", "reviewing", "authorized", "scheduled"] as const;

export function EmergencyBanner({ ctx }: { ctx: AdminPanelContext }) {
  const { view } = ctx;
  if (!view.is_emergency && !view.emergency) return null;
  const until = view.emergency?.until;
  return (
    <div role="status" className="flex items-start gap-2 rounded-md bg-warning-tint px-3 py-2 text-sm text-warning" data-testid="emergency-banner">
      <Siren className="mt-0.5 size-4 shrink-0" aria-hidden />
      <div className="flex min-w-0 flex-col">
        <span className="font-medium">Emergency authorization active{until ? ` until ${formatActivityStamp(until)}` : ""}</span>
        {view.emergency?.reason ? <span className="text-foreground">{view.emergency.reason}</span> : null}
        <span className="text-xs">The landlord ratifies the make-safe work afterwards.</span>
      </div>
    </div>
  );
}

export function DeclareEmergencyButton({ ctx }: { ctx: AdminPanelContext }) {
  const rule = ruleOf(ctx.view);
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [staffId, setStaffId] = useState("");
  const [labor, setLabor] = useState("");
  const [materials, setMaterials] = useState("");
  const [until, setUntil] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const action = useAdminAction(ctx, "declare-emergency");
  const choices = workerChoices(ctx.staff, ctx.order.category);

  const laborCents = labor.trim() ? parseMoneyToCents(labor) : null;
  const materialsCents = materials.trim() ? parseMoneyToCents(materials) : 0;
  const untilParsed = expiryFromInput(until);
  const lines = useMemo(() => {
    const out = [];
    if (laborCents !== null) out.push({ kind: "labor" as const, description: null, amount_cents: laborCents });
    if (materialsCents) out.push({ kind: "materials" as const, description: null, amount_cents: materialsCents });
    return out;
  }, [laborCents, materialsCents]);
  const preview = useMemo(
    () =>
      laborCents === null || materialsCents === null
        ? ({ ok: false, error: "Enter the make-safe amounts to see the price." } as const)
        : pricingPreviewFromForm(lines, { mode: "rule", bps: rule.bps }, null, rule.band),
    [lines, laborCents, materialsCents, rule.bps, rule.band],
  );
  const overCap = preview.ok && preview.priceCents > EMERGENCY_CAP_CENTS;

  const errors = {
    reason: !reason.trim() ? "Say why this is an emergency." : undefined,
    staff: !staffId ? "Choose a worker." : undefined,
    labor: laborCents === null ? "Enter the labor amount." : undefined,
    materials: materialsCents === null ? "Enter materials in dollars, or leave blank." : undefined,
    until: "error" in untilParsed ? untilParsed.error : undefined,
  };
  const show = (m?: string) => (submitted ? m : undefined);
  const capError = action.failure?.kind === "over_emergency_cap" ? action.failure.message : undefined;
  const linesError = capError ?? fieldError(action.failure, "lines");
  const anyFieldError = linesError || fieldError(action.failure, "reason", "staffId", "staff_id", "until");

  return (
    <>
      <Button variant="destructive" size="touch" className={TOUCH_BUTTON} onClick={() => setOpen(true)}>
        <Siren aria-hidden />
        Declare emergency
      </Button>
      <ConfirmActionDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setSubmitted(false);
        }}
        title="Declare emergency"
        description={`Make-safe work only. The landlord price must be ${money(EMERGENCY_CAP_CENTS)} or less.`}
        consequences={[
          "The worker is assigned right away, without a landlord approval first.",
          "The landlord is asked to ratify the work afterwards.",
        ]}
        primaryLabel="Declare emergency"
        busy={action.busy}
        failure={anyFieldError ? null : action.failure}
        onReload={() => void ctx.onChanged()}
        onConfirm={async () => {
          setSubmitted(true);
          if (Object.values(errors).some(Boolean) || "error" in untilParsed) return;
          const ok = await action.run(
            (guard) =>
              ctx.api.mrDeclareEmergency({
                ...guard,
                requestId: ctx.requestId,
                reason: reason.trim(),
                staffId: Number(staffId),
                lines,
                until: untilParsed.iso,
              }),
            "Emergency declared. The worker is assigned.",
          );
          if (ok) setOpen(false);
        }}
      >
        <TextAreaField id="emergency-reason" label="Reason" value={reason} onChange={setReason} required error={fieldError(action.failure, "reason") ?? show(errors.reason)} rows={2} />
        <SelectField id="emergency-worker" label="Worker" value={staffId} onChange={setStaffId} error={fieldError(action.failure, "staffId", "staff_id") ?? show(errors.staff)}>
          <option value="">Choose a worker</option>
          {[...choices.matching, ...choices.others].map((s) => (
            <option key={s.id} value={String(s.id)}>
              {staffName(s)}
            </option>
          ))}
        </SelectField>
        <div className="grid grid-cols-2 gap-3">
          <TextField id="emergency-labor" label="Labor" prefix="$" inputMode="decimal" value={labor} onChange={setLabor} error={show(errors.labor)} />
          <TextField id="emergency-materials" label="Materials" prefix="$" inputMode="decimal" value={materials} onChange={setMaterials} error={show(errors.materials)} />
        </div>
        <TextField
          id="emergency-until"
          label="Emergency until (optional)"
          type="datetime-local"
          value={until}
          onChange={setUntil}
          error={fieldError(action.failure, "until") ?? show(errors.until)}
          hint="Blank: 72 hours from now."
        />
        <PricingPreview preview={preview} idPrefix="emergency" title={`Priced by rule · cap ${money(EMERGENCY_CAP_CENTS)}`} />
        {linesError ? (
          <FieldNote tone="error">{linesError}</FieldNote>
        ) : overCap ? (
          <FieldNote tone="warning">This is over the {money(EMERGENCY_CAP_CENTS)} cap; the server will refuse it.</FieldNote>
        ) : null}
      </ConfirmActionDialog>
    </>
  );
}
