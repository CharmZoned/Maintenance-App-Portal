/**
 * Void an invoice or a payout (fin_void_invoice / fin_void_payout): a reason,
 * kept in the admin-only event, then the call with one key per open dialog.
 */
import { useEffect, useState } from "react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FinanceDialogShell } from "./finance-dialog-shell";
import { FormError } from "./finance-ui";
import { useFinanceSubmit } from "./use-finance-submit";

export function ReasonDialog({
  open,
  onOpenChange,
  title,
  description,
  submitLabel,
  scope,
  onSubmit,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  submitLabel: string;
  /** Idempotency scope, e.g. `void-invoice:12`. */
  scope: string;
  onSubmit: (reason: string, idempotencyKey: string) => Promise<unknown>;
  onSaved?: () => void | Promise<void>;
}) {
  const [opens, setOpens] = useState(0);
  const [reason, setReason] = useState("");
  useEffect(() => {
    if (!open) return;
    setOpens((n) => n + 1);
    setReason("");
  }, [open]);
  const submit = useFinanceSubmit(`${scope}:${opens}:${reason.trim()}`);

  async function save() {
    const ok = await submit.run((key) => onSubmit(reason.trim(), key));
    if (ok) {
      await onSaved?.();
      onOpenChange(false);
    }
  }

  return (
    <FinanceDialogShell
      open={open}
      onOpenChange={onOpenChange}
      title={title}
      description={description}
      submitLabel={submitLabel}
      submitDisabled={!reason.trim()}
      busy={submit.busy}
      onSubmit={() => void save()}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="fin-reason">Reason</Label>
        <Textarea id="fin-reason" rows={3} value={reason} onChange={(e) => setReason(e.target.value)} />
        <p className="text-xs text-muted-foreground">Kept in the office's audit log only.</p>
      </div>
      <FormError message={submit.failure?.message ?? null} />
    </FinanceDialogShell>
  );
}
