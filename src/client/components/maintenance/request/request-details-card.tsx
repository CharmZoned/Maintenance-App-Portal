import type { ReactNode } from "react";
import { formatVisit, type RequestStatus } from "@/lib/request-status";
import { cn } from "@/lib/utils";
import type { WorkOrder } from "@/types";

function ReadOnlyField({ label, value, className }: { label: string; value: ReactNode; className?: string }) {
  return (
    <div className={cn("flex min-w-0 flex-col gap-0.5", className)}>
      <p className="text-xs font-medium leading-[18px] text-muted-foreground">{label}</p>
      <div className="text-sm leading-[22px] text-foreground">{value}</div>
    </div>
  );
}

export function RequestDetailsCard({
  order,
  assignee,
  assigneeRole,
  status,
  completed,
  billed,
  tenantCheck,
}: {
  order: WorkOrder;
  assignee: string | null;
  assigneeRole: string;
  status: RequestStatus;
  completed: boolean;
  /** Landlord: Completed Maintenance Amount, once the job is completed (landlordBilledLabel). */
  billed: string | null;
  /** Staff / landlord on a completed request: what the tenant said (tenantFixSummary). */
  tenantCheck: string | null;
}) {
  return (
    <section
      aria-labelledby="request-details-heading"
      className="flex flex-col gap-4 rounded-md border border-border bg-card p-4 md:p-5"
    >
      <h2 id="request-details-heading" className="lg-section text-foreground">
        Details
      </h2>
      <ReadOnlyField label="Category" value={order.category || "Not set"} />
      <ReadOnlyField
        label="Description"
        value={<p className="whitespace-pre-wrap break-words">{order.description?.trim() || "No description."}</p>}
      />
      <div className="flex flex-col gap-4 md:grid md:grid-cols-3 md:gap-6">
        <ReadOnlyField
          label="Permission to Enter"
          value={order.permission_to_enter ? "OK to Enter if No One Is Home" : "Schedule Entry with Tenant"}
        />
        <ReadOnlyField label="Assignee" value={assignee ? `${assignee} · ${assigneeRole}` : "Not assigned yet"} />
        <ReadOnlyField
          label="Scheduled Visit"
          // New = open with nobody assigned: never "scheduled", whatever scheduled_at holds (spec §1).
          value={(status !== "New" && formatVisit(order)) || "Not scheduled yet"}
        />
      </div>
      {completed ? (
        <ReadOnlyField
          label="Work Summary"
          value={<p className="whitespace-pre-wrap break-words">{order.resolution_notes?.trim() || "Not recorded"}</p>}
        />
      ) : null}
      {completed && tenantCheck ? <ReadOnlyField label="Tenant Feedback" value={tenantCheck} /> : null}
      {billed ? <ReadOnlyField label="Completed Maintenance Amount" value={billed} /> : null}
    </section>
  );
}
