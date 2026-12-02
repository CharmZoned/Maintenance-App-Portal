/**
 * Issue the per-job invoice (fin_issue_invoice): the total is the final
 * approved landlord price (server side); the due date defaults to net 15
 * (decision #20).
 */
import { useEffect, useState } from "react";
import { defaultDueDate, money } from "@/lib/finance";
import { useFinanceApi } from "./finance-api-context";
import { FinanceDialogShell } from "./finance-dialog-shell";
import { FormError, PlainField, todayIso } from "./finance-ui";
import { useFinanceSubmit } from "./use-finance-submit";

export function IssueInvoiceDialog({
  open,
  onOpenChange,
  requestId,
  rowVersion,
  totalCents,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  requestId: number;
  rowVersion: number;
  /** The final approved landlord price, for the summary (the server decides). */
  totalCents: number | null;
  onSaved?: (invoiceNumber: string) => void | Promise<void>;
}) {
  const api = useFinanceApi();
  const [opens, setOpens] = useState(0);
  const [due, setDue] = useState(defaultDueDate());
  useEffect(() => {
    if (!open) return;
    setOpens((n) => n + 1);
    setDue(defaultDueDate());
  }, [open]);
  const submit = useFinanceSubmit(`fin-issue:${requestId}:${rowVersion}:${opens}:${due}`);
  const dueError = due && due < todayIso() ? "The due date can't be in the past." : null;

  async function save() {
    let number = "";
    const ok = await submit.run(async (key) => {
      const res = await api.issueInvoice({ requestId, dueDate: due || null, expectedVersion: rowVersion, idempotencyKey: key });
      number = res.result.invoice_number;
    });
    if (ok) {
      await onSaved?.(number);
      onOpenChange(false);
    }
  }

  return (
    <FinanceDialogShell
      open={open}
      onOpenChange={onOpenChange}
      title="Issue invoice"
      description={`The landlord is billed the final approved price${totalCents != null ? ` of ${money(totalCents)}` : ""}.`}
      submitLabel="Issue invoice"
      submitDisabled={Boolean(dueError)}
      busy={submit.busy}
      onSubmit={() => void save()}
      testId="issue-invoice-dialog"
    >
      <PlainField id="fin-issue-due" label="Due date" type="date" value={due} onChange={setDue} error={dueError} hint="Net 15 by default." />
      <FormError message={submit.failure?.message ?? null} />
    </FinanceDialogShell>
  );
}
