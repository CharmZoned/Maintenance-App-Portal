/**
 * Record a worker payout (fin_record_payout) for one or more closed jobs of
 * one worker. What each job records follows that worker's status on it
 * (`kind`): the job's pay (default the agreed pay, the final approved worker
 * comp), a top-up of what is still owed after a later adjustment, or a
 * clawback the worker paid back (entered positive, counted negative in the
 * total). A different amount than the default needs a note (kept in the
 * admin-only event). Cents in, `parseMoneyToCents`, one key per open dialog
 * and entry.
 */
import { useEffect, useMemo, useState } from "react";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { FINANCE_METHODS, METHOD_LABEL, money, type FinanceMethod, type PayoutItemKind } from "@/lib/finance";
import { sumCents } from "@/lib/money";
import { useFinanceApi } from "./finance-api-context";
import { FinanceDialogShell } from "./finance-dialog-shell";
import { amountCents, centsText, FormError, MoneyField, NativeSelect, PlainField, todayIso } from "./finance-ui";
import { useFinanceSubmit } from "./use-finance-submit";

export interface PayoutJob {
  requestId: number;
  label: string;
  /**
   * What the server records when no amount is sent, always positive: the
   * agreed pay for a payout, what is still outstanding for a top-up or a
   * clawback (abs of the signed balance). null when unknown (the server refuses).
   */
  defaultCents: number | null;
  /** What this job records (the worker's status on it); "payout" when left out. */
  kind?: PayoutItemKind;
}

/** The hint under a job's amount: what the default is, and which way the money goes. */
export function payoutHint(job: PayoutJob): string {
  if (job.defaultCents == null) return "Agreed pay unknown";
  switch (job.kind ?? "payout") {
    case "adjustment":
      return `Still owed to the worker ${money(job.defaultCents)}: pays a top-up`;
    case "clawback":
      return `Owed back by the worker ${money(job.defaultCents)}: records money received from them`;
    default:
      return `Agreed pay ${money(job.defaultCents)}`;
  }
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
  // Signed like the payout's total: a clawback is money coming back.
  const total = valid ? sumCents(parsed.map((p) => (p.job.kind === "clawback" ? -(p.cents as number) : (p.cents as number)))) : null;
  const allClawbacks = jobs.length > 0 && jobs.every((j) => j.kind === "clawback");
  const actionLabel = allClawbacks ? "Record clawback" : "Record payout";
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
          // Send an amount only when it is not the default. The server reads null
          // as that same default for this worker: the agreed pay for a payout, the
          // outstanding balance for a top-up / clawback (which is what
          // defaultCents holds then).
          amountCents: p.job.defaultCents !== null && p.cents === p.job.defaultCents ? null : p.cents,
          // What this dialog showed: if another admin changed the balance meanwhile
          // (a clawback became a top-up, or the outstanding moved), the server
          // refuses with BALANCE_CHANGED instead of settling the new figure.
          expectedKind: p.job.kind ?? "payout",
          expectedDefaultCents: p.job.defaultCents,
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
      title={actionLabel}
      description={`${workerName} · ${jobs.length === 1 ? "1 job" : `${jobs.length} jobs`}${
        total != null ? ` · ${total < 0 ? `${money(-total)} back from the worker` : money(total)}` : ""
      }`}
      submitLabel={actionLabel}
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
          hint={payoutHint(job)}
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
          <p className="text-xs text-muted-foreground">Required when an amount is not its default. Office only.</p>
        </div>
      ) : null}
      <FormError message={submit.failure?.message ?? null} />
    </FinanceDialogShell>
  );
}
