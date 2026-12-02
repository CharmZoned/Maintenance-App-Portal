/**
 * Completion review (`verify_completion`): final cost lines vs the approved
 * version, the variance, the tenant's fix check, then "Verify & close"
 * (`mr_verify_and_close`). A material final increase needs landlord
 * ratification first: the server answers `NEEDS_APPROVAL`, and the card warns
 * ahead of time when the final price crosses the default threshold.
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { fieldError, useAdminAction, type AdminPanelContext } from "./admin-action";
import { ActionError, FieldNote, PanelSection, ReadOnly, TextAreaField, TOUCH_BUTTON } from "./admin-ui";
import { compareCosts, isMaterialIncrease, money, signedMoney } from "./pricing-draft";
import { versionById } from "./version-figures";

function tenantCheck(response: string | null | undefined): string {
  if (response === "confirmed") return "Tenant confirmed it's fixed";
  if (response === "not_fixed") return "Tenant says it's not fixed";
  return "Tenant hasn't answered yet";
}

export function CompletionReview({ ctx }: { ctx: AdminPanelContext }) {
  const { view, order } = ctx;
  const approved = versionById(view, view.approved_version_id);
  const final = view.versions.find((v) => v.kind === "final" && v.status === "proposed") ?? null;
  const rows = final ? compareCosts(approved, final) : [];
  const approvedPrice = approved?.landlord_price_cents ?? null;
  const finalPrice = final?.landlord_price_cents ?? null;
  const variance = finalPrice !== null && approvedPrice !== null ? finalPrice - approvedPrice : null;
  const materialAhead = finalPrice !== null && isMaterialIncrease(finalPrice, approvedPrice);
  const [note, setNote] = useState("");
  const action = useAdminAction(ctx, "verify-close");
  const needsApproval = action.failure?.kind === "needs_approval";

  return (
    <PanelSection title="Completion review" description="Check the work and the final cost, then close.">
      <div className="grid grid-cols-2 gap-3">
        <ReadOnly label="Approved price" value={money(approvedPrice)} />
        <ReadOnly label="Final price" value={final ? money(finalPrice) : "Same as approved"} />
        {variance !== null ? <ReadOnly label="Variance" value={signedMoney(variance)} /> : null}
        <ReadOnly label="Fix check" value={tenantCheck(order.tenant_fix_response)} className={variance !== null ? undefined : "col-span-2"} />
      </div>
      {order.resolution_notes ? <ReadOnly label="Worker's notes" value={order.resolution_notes} /> : null}
      {rows.length > 0 ? (
        <table className="w-full text-xs" aria-label="Final cost against approved">
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th scope="col" className="py-1.5 text-left font-medium">Line</th>
              <th scope="col" className="py-1.5 text-right font-medium">Approved</th>
              <th scope="col" className="py-1.5 text-right font-medium">Final</th>
              <th scope="col" className="py-1.5 text-right font-medium">Variance</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.kind} className="border-b border-border last:border-b-0">
                <th scope="row" className="py-1.5 text-left font-normal">{r.label}</th>
                <td className="py-1.5 text-right tabular-nums">{money(r.approvedCents)}</td>
                <td className="py-1.5 text-right tabular-nums">{money(r.finalCents)}</td>
                <td className={r.varianceCents ? "py-1.5 text-right font-semibold tabular-nums" : "py-1.5 text-right tabular-nums"}>
                  {signedMoney(r.varianceCents)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : null}
      {order.tenant_fix_response === "not_fixed" ? (
        <FieldNote tone="warning">The tenant says it isn't fixed. Consider reopening instead of closing.</FieldNote>
      ) : null}
      {materialAhead && !needsApproval ? (
        <FieldNote tone="warning">
          The final price is well over the approved price; the landlord may need to ratify it before you can close.
        </FieldNote>
      ) : null}
      {needsApproval ? (
        <div role="alert" data-testid="needs-approval" className="rounded-sm bg-warning-tint px-3 py-2 text-sm text-warning">
          Waiting for the landlord: the final increase is material and needs their ratification before closing.
        </div>
      ) : null}
      <TextAreaField id="verify-note" label="Note (optional)" value={note} onChange={setNote} error={fieldError(action.failure, "note")} rows={2} />
      {needsApproval ? null : <ActionError failure={action.failure} onReload={() => void ctx.onChanged()} />}
      <Button
        size="touch"
        className={TOUCH_BUTTON}
        disabled={action.busy}
        onClick={() =>
          void action.run(
            (guard) => ctx.api.mrVerifyAndClose({ ...guard, requestId: ctx.requestId, note: note.trim() || null }),
            "Verified and closed.",
          )
        }
      >
        {action.busy ? "Closing…" : "Verify & close"}
      </Button>
    </PanelSection>
  );
}
