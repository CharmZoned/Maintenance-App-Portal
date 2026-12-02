/**
 * Record an adjustment (fin_record_adjustment): landlord or worker side, a
 * signed amount in cents (a negative amount reduces what is owed), and a
 * reason. Also opens / resolves a landlord dispute (amount optional).
 */
import { useEffect, useState } from "react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import type { AdjustmentKind, AdjustmentSide } from "@/lib/finance";
import { useFinanceApi } from "./finance-api-context";
import { FinanceDialogShell } from "./finance-dialog-shell";
import { amountCents, FormError, MoneyField, NativeSelect } from "./finance-ui";
import { useFinanceSubmit } from "./use-finance-submit";

export function AdjustmentDialog({
  open,
  onOpenChange,
  requestId,
  rowVersion,
  disputeOpen,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  requestId: number;
  rowVersion: number;
  disputeOpen: boolean;
  onSaved?: () => void | Promise<void>;
}) {
  const api = useFinanceApi();
  const [opens, setOpens] = useState(0);
  const [kind, setKind] = useState<AdjustmentKind>("adjustment");
  const [side, setSide] = useState<AdjustmentSide>("landlord");
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (!open) return;
    setOpens((n) => n + 1);
    setKind("adjustment");
    setSide("landlord");
    setAmount("");
    setReason("");
  }, [open]);

  const dispute = kind !== "adjustment";
  const cents = dispute && amount.trim() === "" ? 0 : amountCents(amount, { allowNegative: true, allowZero: dispute });
  const valid = cents !== null && reason.trim() !== "";
  const submit = useFinanceSubmit(`fin-adjust:${requestId}:${rowVersion}:${opens}:${kind}:${side}:${cents}:${reason.trim()}`);

  async function save() {
    if (!valid || cents === null) return;
    const ok = await submit.run((key) =>
      api.recordAdjustment({
        requestId,
        side: dispute ? "landlord" : side,
        amountCents: cents,
        reason: reason.trim(),
        kind,
        expectedVersion: rowVersion,
        idempotencyKey: key,
      }),
    );
    if (ok) {
      await onSaved?.();
      onOpenChange(false);
    }
  }

  return (
    <FinanceDialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={kind === "dispute" ? "Open a dispute" : kind === "dispute_resolved" ? "Resolve the dispute" : "Record adjustment"}
      description="Office only. Adjustments never change an issued invoice; record a credit or refund for money owed back."
      submitLabel="Save"
      submitDisabled={!valid}
      busy={submit.busy}
      onSubmit={() => void save()}
      testId="adjustment-dialog"
    >
      <NativeSelect id="fin-adjust-kind" label="What" value={kind} onChange={(v) => setKind(v as AdjustmentKind)}>
        <option value="adjustment">Adjustment</option>
        {disputeOpen ? <option value="dispute_resolved">Resolve the landlord's dispute</option> : <option value="dispute">Landlord disputes the job</option>}
      </NativeSelect>
      {!dispute ? (
        <NativeSelect id="fin-adjust-side" label="Side" value={side} onChange={(v) => setSide(v as AdjustmentSide)}>
          <option value="landlord">Landlord</option>
          <option value="worker">Worker</option>
        </NativeSelect>
      ) : null}
      <MoneyField
        id="fin-adjust-amount"
        label={dispute ? "Amount in dispute (optional)" : "Amount"}
        value={amount}
        onChange={setAmount}
        allowNegative
        hint="Negative reduces what is owed, positive adds to it."
        error={amount.trim() !== "" && cents === null ? "Enter dollars and cents (at most two decimals)." : null}
      />
      <div className="grid gap-1.5">
        <Label htmlFor="fin-adjust-reason">Reason</Label>
        <Textarea id="fin-adjust-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
      </div>
      <FormError message={submit.failure?.message ?? null} />
    </FinanceDialogShell>
  );
}
