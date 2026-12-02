import { useState } from "react";
import { Button } from "@/components/ui/button";
import { workflowApi, type ViewerRole } from "@/lib/maintenance-workflow";
import { ActionError, TextField } from "./workflow-ui";
import { useWorkflowAction } from "./use-workflow-action";

/**
 * "The office asked you a question" (contract §1 `my_action = answer_info`):
 * the answer box for the party asked (`mr_provide_info`). The question itself
 * is in the place the office posted it: the request timeline for a tenant,
 * the request-linked office thread for a worker or landlord (contract §4).
 */
export function ProvideInfoBox({
  requestId,
  rowVersion,
  role,
  onChanged,
}: {
  requestId: number;
  rowVersion: number;
  role: Exclude<ViewerRole, "admin">;
  onChanged: () => void | Promise<void>;
}) {
  const [answer, setAnswer] = useState("");
  const action = useWorkflowAction(`mr_provide_info:${requestId}:${rowVersion}`, role, onChanged);
  const where =
    role === "tenant"
      ? "Their question is in the updates below."
      : "Their question is in your messages with the office.";
  return (
    <form
      className="flex flex-col gap-3 rounded-sm bg-brand-tint p-3"
      aria-label="Answer the office"
      onSubmit={(e) => {
        e.preventDefault();
        if (!answer.trim() || action.busy) return;
        void action
          .run((idempotencyKey) =>
            workflowApi.mrProvideInfo({ requestId, answer, expectedVersion: rowVersion, idempotencyKey }),
          )
          .then((ok) => {
            if (ok) setAnswer("");
          });
      }}
    >
      <div>
        <p className="text-sm font-semibold leading-5 text-foreground">The office asked you a question</p>
        <p className="text-sm leading-5 text-muted-foreground">{where}</p>
      </div>
      <TextField label="Your answer" value={answer} onChange={setAnswer} multiline required />
      <ActionError action={action} />
      <Button type="submit" size="touch" className="w-full md:w-auto md:self-end" disabled={!answer.trim() || action.busy}>
        {action.busy ? "Sending…" : "Send answer"}
      </Button>
    </form>
  );
}
