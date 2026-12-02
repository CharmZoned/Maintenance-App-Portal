/**
 * Record a worker payout (fin_record_payout) for one or more closed jobs of
 * one worker. Each job's amount defaults to the agreed pay (final approved
 * worker comp); a different amount needs a note (kept in the admin-only
 * event). Cents in, `parseMoneyToCents`, one key per open dialog and entry.
 */
import { useEffect, useMemo, useState } from "react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FINANCE_METHODS, METHOD_LABEL, money, type FinanceMethod } from "@/lib/finance";
import { sumCents } from "@/lib/money";
import { useFinanceApi } from "./finance-api-context";
import { FinanceDialogShell } from "./finance-dialog-shell";
import { amountCents, centsText, FormError, MoneyField, NativeSelect, PlainField, todayIso } from "./finance-ui";
import { useFinanceSubmit } from "./use-finance-submit";

export interface PayoutJob {
  requestId: number;
  label: string;
  /** The agreed pay; null when unknown (the server refuses). */
  defaultCents: number | null;
}

export function PayoutDialog({
  open,
  onOpenChange,
  staffId,
  workerName,
  jobs,
  onSaved,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  staffId: number;
  workerName: string;
  jobs: readonly PayoutJob[];
  onSaved?: () => void | Promise<void>;
}) {
  const api = useFinanceApi();
  const [opens, setOpens] = useState(0);
  const [amounts, setAmounts] = useState<Record<number, string>>({});
  const [method, setMethod] = useState<FinanceMethod>("ach");
  const [paidOn, setPaidOn] = useState(todayIso());
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const jobKey = jobs.map((j) => j.requestId).join(",");

  useEffect(() => {
    if (!open) return;
    setOpens((n) => n + 1);
    setAmounts(Object.fromEntries(jobs.map((j) => [j.requestId, j.defaultCents != null ? centsText(j.defaultCents) : ""])));
    setMethod("ach");
    setPaidOn(todayIso());
    setReference("");
    setNote("");
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, jobKey]);

  const parsed = jobs.map((j) => ({ job: j, cents: amountCents(amounts[j.requestId] ?? "", { allowZero: true }) }));
  const valid = parsed.every((p) => p.cents !== null);
  const differs = parsed.some((p) => p.cents !== null && p.job.defaultCents !== null && p.cents !== p.job.defaultCents);
  const noteMissing = differs && !note.trim();
  const total = valid ? sumCents(parsed.map((p) => p.cents as number)) : null;
  const identity = useMemo(
    () => [parsed.map((p) => `${p.job.requestId}:${p.cents}`).join(","), method, paidOn, reference.trim(), note.trim()].join("|"),
    [parsed, method, paidOn, reference, note],
  );
  const submit = useFinanceSubmit(`fin-payout:${staffId}:${jobKey}:${opens}:${identity}`);

  async function save() {
    if (!valid || noteMissing) return;
    const ok = await submit.run((key) =>
      api.recordPayout({
        staffId,
        items: parsed.map((p) => ({
          requestId: p.job.requestId,
          // Send an amount only when it is not the agreed pay.
          amountCents: p.job.defaultCents !== null && p.cents === p.job.defaultCents ? null : p.cents,
        })),
        method,
        paidAt: paidOn,
        reference: reference.trim() || null,
        note: note.trim() || null,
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
      title="Record payout"
      description={`${workerName} · ${jobs.length === 1 ? "1 job" : `${jobs.length} jobs`}${total != null ? ` · ${money(total)}` : ""}`}
      submitLabel="Record payout"
      submitDisabled={!valid || noteMissing}
      busy={submit.busy}
      onSubmit={() => void save()}
      testId="payout-dialog"
    >
      {parsed.map(({ job, cents }) => (
        <MoneyField
          key={job.requestId}
          id={`fin-payout-amount-${job.requestId}`}
          label={job.label}
          value={amounts[job.requestId] ?? ""}
          onChange={(v) => setAmounts((prev) => ({ ...prev, [job.requestId]: v }))}
          hint={job.defaultCents != null ? `Agreed pay ${money(job.defaultCents)}` : "Agreed pay unknown"}
          error={(amounts[job.requestId] ?? "").trim() !== "" && cents === null ? "Enter dollars and cents (at most two decimals)." : null}
        />
      ))}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <NativeSelect id="fin-payout-method" label="Method" value={method} onChange={(v) => setMethod(v as FinanceMethod)}>
          {FINANCE_METHODS.map((m) => (
            <option key={m} value={m}>
              {METHOD_LABEL[m]}
            </option>
          ))}
        </NativeSelect>
        <PlainField id="fin-payout-date" label="Paid on" type="date" value={paidOn} onChange={setPaidOn} />
      </div>
      <PlainField id="fin-payout-reference" label="Reference" value={reference} onChange={setReference} placeholder="Transfer ID, check #" />
      {differs ? (
        <div className="grid gap-1.5">
          <Label htmlFor="fin-payout-note">Why the amount differs</Label>
          <Textarea id="fin-payout-note" rows={2} value={note} onChange={(e) => setNote(e.target.value)} aria-invalid={noteMissing || undefined} />
          <p className="text-xs text-muted-foreground">Required when the amount is not the agreed pay. Office only.</p>
        </div>
      ) : null}
      <FormError message={submit.failure?.message ?? null} />
    </FinanceDialogShell>
  );
}
