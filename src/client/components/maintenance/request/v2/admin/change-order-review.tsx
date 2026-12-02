/**
 * Change-order review (`review_change_order`): the proposal and its deltas;
 * accept with the pricing editor (preview + whether landlord re-approval
 * will be needed) or reject (`mr_decide_change_order`).
 *
 * The re-approval indicator uses the contract's default threshold (more than
 * max($100, 10%) over the price the landlord last approved — not a price the
 * office approved alone, contract amendment 2); the server decides with its
 * own settings (and the emergency cap) and reports `material` in the result.
 * When the worker's comp changes, the worker must accept the new amount
 * before anything is approved or sent to the landlord (PR #122 review).
 */
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import type { AdminWorkflowView, WorkflowAdminChangeOrder } from "@/lib/maintenance-workflow";
import { fieldError, useAdminAction, type AdminPanelContext } from "./admin-action";
import { ActionError, FieldNote, PanelSection, ReadOnly, TextAreaField, TOUCH_BUTTON } from "./admin-ui";
import { ConfirmActionDialog } from "./confirm-action-dialog";
import { PricingEditor } from "./pricing-editor";
import {
  draftForChangeOrder,
  hasErrors,
  isMaterialIncrease,
  markupArgsFor,
  money,
  parseDraft,
  previewDraft,
  ruleOf,
  signedMoney,
  type PricingDraft,
} from "./pricing-draft";
import { versionById } from "./version-figures";

export function pendingChangeOrder(changeOrders: readonly WorkflowAdminChangeOrder[]): WorkflowAdminChangeOrder | null {
  const proposed = changeOrders.filter((c) => c.status === "proposed");
  return proposed.sort((a, b) => b.id - a.id)[0] ?? null;
}

/** The landlord price the owner last approved or ratified (amendment 2), else the running approved price. */
export function ownerApprovedPrice(view: AdminWorkflowView): number | null {
  const last = view.approvals
    .filter((a) => a.status === "approved" || a.status === "ratified")
    .sort((a, b) => b.id - a.id)[0];
  if (last) return last.landlord_price_cents;
  return versionById(view, view.approved_version_id)?.landlord_price_cents ?? null;
}

export function ChangeOrderReview({ ctx }: { ctx: AdminPanelContext }) {
  const { view } = ctx;
  const co = pendingChangeOrder(view.change_orders);
  const approved = versionById(view, view.approved_version_id);
  const rule = ruleOf(view);
  const [accepting, setAccepting] = useState(false);
  const [rejectOpen, setRejectOpen] = useState(false);
  const [draft, setDraft] = useState<PricingDraft>(() =>
    draftForChangeOrder(approved, co?.worker_delta_cents ?? 0, co?.materials_delta_cents ?? 0),
  );
  const [reason, setReason] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const accept = useAdminAction(ctx, `accept-co:${co?.id ?? 0}`);
  const parsed = useMemo(() => parseDraft(draft, rule.bps), [draft, rule.bps]);
  const preview = useMemo(() => previewDraft(parsed, rule.band), [parsed, rule.band]);

  if (!co) {
    return (
      <PanelSection title="Change order">
        <p className="text-sm text-muted-foreground">No change order waiting.</p>
      </PanelSection>
    );
  }

  const approvedPrice = approved?.landlord_price_cents ?? null;
  const ownerPrice = ownerApprovedPrice(view);
  const material = preview.ok && isMaterialIncrease(preview.priceCents, ownerPrice);
  const compChanges = preview.ok && approved != null && preview.preview.worker_comp !== approved.worker_comp_cents;
  const serverErrors = {
    lines: fieldError(accept.failure, "lines"),
    markup: fieldError(accept.failure, "markupBps", "markupFlatCents", "markup", "markup_bps", "markup_flat_cents"),
    override: fieldError(accept.failure, "overrideCents", "override_cents"),
  };

  async function submit() {
    if (!co) return;
    setSubmitted(true);
    if (hasErrors(parsed.errors) || !preview.ok) return;
    const changeOrderId = co.id;
    const ok = await accept.run(
      (guard) =>
        ctx.api.mrDecideChangeOrder({
          ...guard,
          changeOrderId,
          action: "accept",
          lines: parsed.lines,
          ...markupArgsFor(parsed),
          overrideCents: parsed.overrideCents,
          reason: reason.trim() || null,
        }),
      compChanges
        ? "Change order accepted. The worker is asked to accept the new amount."
        : material
          ? "Change order accepted. The landlord is asked to approve the new price."
          : "Change order accepted.",
    );
    if (ok) setAccepting(false);
  }

  return (
    <PanelSection
      title="Change order"
      description={co.requested_by_role === "worker" ? "Proposed by the worker. Work is on hold until you decide." : "Proposed by the office."}
    >
      <ReadOnly label="Scope change" value={co.scope_change} />
      <div className="grid grid-cols-2 gap-3">
        <ReadOnly label="Worker comp" value={signedMoney(co.worker_delta_cents)} />
        <ReadOnly label="Materials" value={signedMoney(co.materials_delta_cents)} />
        {co.reason ? <ReadOnly label="Reason" value={co.reason} className="col-span-2" /> : null}
        <ReadOnly label="Last approved price" value={money(approvedPrice)} className="col-span-2" />
      </div>
      {!accepting ? (
        <div className="flex flex-col gap-2 md:flex-row">
          <Button size="touch" className={TOUCH_BUTTON} onClick={() => setAccepting(true)}>
            Accept and price
          </Button>
          <Button variant="destructive" size="touch" className={TOUCH_BUTTON} onClick={() => setRejectOpen(true)}>
            Reject
          </Button>
        </div>
      ) : (
        <form
          className="flex flex-col gap-3 border-t border-border pt-3"
          aria-label="Accept change order"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <PricingEditor
            idPrefix="co"
            draft={draft}
            onChange={setDraft}
            ruleBps={rule.bps}
            ruleSource={rule.source}
            band={rule.band}
            errors={parsed.errors}
            showErrors={submitted}
            serverErrors={serverErrors}
            preview={preview}
          />
          <div
            role="status"
            data-testid="co-material"
            data-material={preview.ok ? String(material) : undefined}
            className={material ? "rounded-sm bg-warning-tint px-3 py-2 text-sm text-warning" : "rounded-sm bg-muted px-3 py-2 text-sm text-muted-foreground"}
          >
            {!preview.ok
              ? "Enter the amounts to see whether the landlord must re-approve."
              : material
                ? `Landlord re-approval needed: ${signedMoney(preview.priceCents - (ownerPrice ?? 0))} over the price the landlord approved. Work stays on hold until they approve.`
                : `No landlord re-approval expected (${signedMoney(preview.priceCents - (ownerPrice ?? 0))} over the price the landlord approved).${compChanges ? "" : " Work resumes."}`}
            {compChanges ? " The worker's amount changes, so the worker must accept it first; work stays on hold until then." : null}
          </div>
          <TextAreaField id="co-reason" label="Note (optional)" value={reason} onChange={setReason} />
          {submitted && !preview.ok ? <FieldNote tone="error">{preview.error}</FieldNote> : null}
          {serverErrors.lines || serverErrors.markup || serverErrors.override ? null : (
            <ActionError failure={accept.failure} onReload={() => void ctx.onChanged()} />
          )}
          <div className="flex flex-col-reverse gap-2 md:flex-row md:justify-end">
            <Button type="button" variant="ghost" size="touch" className={TOUCH_BUTTON} onClick={() => setAccepting(false)} disabled={accept.busy}>
              Cancel
            </Button>
            <Button type="submit" size="touch" className={TOUCH_BUTTON} disabled={accept.busy}>
              {accept.busy ? "Accepting…" : "Accept change order"}
            </Button>
          </div>
        </form>
      )}
      <RejectChangeOrder ctx={ctx} co={co} open={rejectOpen} onOpenChange={setRejectOpen} />
    </PanelSection>
  );
}

function RejectChangeOrder({
  ctx,
  co,
  open,
  onOpenChange,
}: {
  ctx: AdminPanelContext;
  co: WorkflowAdminChangeOrder;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const action = useAdminAction(ctx, `reject-co:${co.id}`);
  const [reason, setReason] = useState("");
  return (
    <ConfirmActionDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Reject the change order?"
      description="The proposed change is turned down."
      consequences={["The job continues at the approved price and scope.", "The worker is told it was rejected."]}
      primaryLabel="Reject change order"
      busy={action.busy}
      failure={action.failure}
      onReload={() => void ctx.onChanged()}
      onConfirm={async () => {
        const ok = await action.run(
          (guard) => ctx.api.mrDecideChangeOrder({ ...guard, changeOrderId: co.id, action: "reject", reason: reason.trim() || null }),
          "Change order rejected.",
        );
        if (ok) onOpenChange(false);
      }}
    >
      <TextAreaField id="co-reject-reason" label="Reason (optional)" value={reason} onChange={setReason} hint="The worker sees this." />
    </ConfirmActionDialog>
  );
}
