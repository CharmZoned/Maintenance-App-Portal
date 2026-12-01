/**
 * "Ask for information" (`mr_request_info`): a question to the tenant (posted
 * as a tenant-visible comment), the worker or the landlord (their
 * request-linked office thread). Allowed while submitted or in review.
 */
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { ChoiceGroup } from "@/components/patterns";
import type { InfoParty } from "@/lib/maintenance-workflow";
import { fieldError, useAdminAction, type AdminPanelContext } from "./admin-action";
import { TextAreaField, TOUCH_BUTTON } from "./admin-ui";
import { ConfirmActionDialog } from "./confirm-action-dialog";

const WHERE: Record<InfoParty, string> = {
  tenant: "Posted on the request for the tenant to answer.",
  worker: "Sent to the worker's office thread for this request.",
  landlord: "Sent to the landlord's office thread for this request.",
};

export function InfoRequestButton({ ctx }: { ctx: AdminPanelContext }) {
  const [open, setOpen] = useState(false);
  const [from, setFrom] = useState<InfoParty>("tenant");
  const [question, setQuestion] = useState("");
  const [submitted, setSubmitted] = useState(false);
  const action = useAdminAction(ctx, "request-info");
  // Only a worker who has been offered the job can be asked.
  const hasWorker = ctx.view.offers.length > 0 || ctx.order.assigned_staff_id != null;
  const options = [
    { value: "tenant" as const, label: "Tenant" },
    ...(hasWorker ? [{ value: "worker" as const, label: "Worker" }] : []),
    { value: "landlord" as const, label: "Landlord" },
  ];
  const questionError =
    fieldError(action.failure, "question") ?? (submitted && !question.trim() ? "Write the question." : undefined);
  return (
    <>
      <Button variant="secondary" size="touch" className={TOUCH_BUTTON} onClick={() => setOpen(true)}>
        Ask for information
      </Button>
      <ConfirmActionDialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) setSubmitted(false);
        }}
        title="Ask for information"
        description="The request waits for their answer."
        primaryLabel="Send question"
        busy={action.busy}
        failure={questionError && fieldError(action.failure, "question") ? null : action.failure}
        onReload={() => void ctx.onChanged()}
        onConfirm={async () => {
          setSubmitted(true);
          if (!question.trim()) return;
          const ok = await action.run(
            (guard) => ctx.api.mrRequestInfo({ ...guard, requestId: ctx.requestId, from, question: question.trim() }),
            `Question sent to the ${from}.`,
          );
          if (ok) {
            setOpen(false);
            setQuestion("");
          }
        }}
      >
        <ChoiceGroup<InfoParty>
          label="Ask"
          name="info-from"
          value={from}
          onChange={setFrom}
          options={options}
          hint={WHERE[from]}
        />
        <TextAreaField
          id="info-question"
          label="Question"
          value={question}
          onChange={setQuestion}
          error={questionError}
          required
          hint={from === "tenant" ? "Keep prices out: the tenant never sees money." : undefined}
        />
      </ConfirmActionDialog>
    </>
  );
}
