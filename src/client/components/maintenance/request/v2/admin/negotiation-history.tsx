/**
 * Negotiation history (plan §7): every price version, newest first, with the
 * figures that changed from the version before highlighted. Legacy versions
 * whose cost was never recorded show "Cost unknown" and no profit figures.
 */
import type { ReactNode } from "react";
import { History } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { EmptyState } from "@/components/patterns";
import { formatBps, type AdminWorkflowView, type WorkflowPriceVersion } from "@/lib/maintenance-workflow";
import { formatActivityStamp } from "@/lib/request-status";
import { cn } from "@/lib/utils";
import { FlagChip, PanelSection } from "./admin-ui";
import { isCostUnknown, money, versionDiff, type DiffField } from "./pricing-draft";

const KIND_LABEL: Record<WorkflowPriceVersion["kind"], string> = {
  initial: "Offer",
  worker_counter: "Worker counter",
  admin_counter: "Office counter",
  change_order: "Change order",
  reconsideration: "Reconsideration",
  emergency: "Emergency",
  final: "Final cost",
  legacy: "Legacy",
  warranty: "Warranty",
  cancellation: "Cancellation",
};

const STATUS_LABEL: Record<WorkflowPriceVersion["status"], string> = {
  draft: "Draft",
  proposed: "Proposed",
  approved: "Approved",
  superseded: "Replaced",
  rejected: "Rejected",
  legacy: "Legacy",
};

/** Who created a version, as a role (the view has user ids, not names). */
function whoFor(version: WorkflowPriceVersion): string {
  if (version.kind === "worker_counter" || version.kind === "final") return "Worker";
  if (version.kind === "legacy") return "Imported";
  return "Office";
}

/** The reason that goes with a version: an override reason, or the response on its offer / approval. */
export function reasonFor(version: WorkflowPriceVersion, view: Pick<AdminWorkflowView, "offers" | "approvals">): string | null {
  if (version.override_reason?.trim()) return version.override_reason.trim();
  const approval = view.approvals.find((a) => a.price_version_id === version.id && a.response_note?.trim());
  if (approval?.response_note) return approval.response_note.trim();
  const offer = view.offers.find((o) => o.price_version_id === version.id);
  if (offer?.response_reason?.trim()) return offer.response_reason.trim();
  const event = offer?.events.filter((e) => e.reason?.trim()).at(-1);
  return event?.reason?.trim() ?? null;
}

function Cell({
  changed,
  children,
  className,
  previous,
}: {
  changed: boolean;
  children: ReactNode;
  className?: string;
  /** Screen-reader text for the old value. */
  previous?: string;
}) {
  return (
    <td
      className={cn(
        "whitespace-nowrap px-2 py-2 text-right tabular-nums",
        changed && "bg-brand-tint font-semibold text-brand-text",
        className,
      )}
      data-changed={changed ? "true" : undefined}
    >
      {children}
      {changed && previous ? <span className="sr-only"> (was {previous})</span> : null}
    </td>
  );
}

export function NegotiationHistory({ view }: { view: AdminWorkflowView }) {
  const versions = view.versions;
  return (
    <PanelSection title="Negotiation history" description={versions.length ? "Newest first. Changes from the version before are highlighted." : undefined}>
      {versions.length === 0 ? (
        <EmptyState icon={<History className="size-5" aria-hidden />} message="No offers yet" className="py-6" />
      ) : (
        <div className="-mx-4 overflow-x-auto px-4" tabIndex={0} role="region" aria-label="Negotiation history table">
          <table className="w-full min-w-[56rem] border-collapse text-xs">
            <caption className="sr-only">Price versions for this request</caption>
            <thead>
              <tr className="border-b border-border text-left text-muted-foreground">
                <th scope="col" className="px-2 py-2 font-medium">v#</th>
                <th scope="col" className="px-2 py-2 font-medium">Kind</th>
                <th scope="col" className="px-2 py-2 font-medium">Status</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Worker comp</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Landlord price</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Markup</th>
                <th scope="col" className="px-2 py-2 text-right font-medium">Margin</th>
                <th scope="col" className="px-2 py-2 font-medium">Flag</th>
                <th scope="col" className="px-2 py-2 font-medium">Reason</th>
                <th scope="col" className="px-2 py-2 font-medium">Who</th>
                <th scope="col" className="px-2 py-2 font-medium">When</th>
              </tr>
            </thead>
            <tbody>
              {versions.map((v, i) => {
                const previous = versions[i + 1];
                const unknown = isCostUnknown(v);
                const diff: Set<DiffField> = unknown || (previous && isCostUnknown(previous)) ? new Set() : versionDiff(v, previous);
                const current = v.id === view.current_version_id;
                return (
                  <tr
                    key={v.id}
                    className={cn("border-b border-border last:border-b-0", current && "bg-muted/50")}
                    data-version={v.version_no}
                    aria-current={current ? "true" : undefined}
                  >
                    <th scope="row" className="whitespace-nowrap px-2 py-2 text-left font-semibold">
                      v{v.version_no}
                    </th>
                    <td className="whitespace-nowrap px-2 py-2">
                      {KIND_LABEL[v.kind]}
                      {v.is_override ? <span className="ml-1 text-muted-foreground">(override)</span> : null}
                    </td>
                    <td className="whitespace-nowrap px-2 py-2">{STATUS_LABEL[v.status]}</td>
                    {unknown ? (
                      <>
                        <td className="px-2 py-2 text-right text-muted-foreground">—</td>
                        <td className="whitespace-nowrap px-2 py-2 text-right tabular-nums">{money(v.landlord_price_cents)}</td>
                        <td className="px-2 py-2 text-right text-muted-foreground">—</td>
                        <td className="px-2 py-2 text-right text-muted-foreground">—</td>
                        <td className="px-2 py-2">
                          <Badge variant="neutral" data-badge="cost-unknown">
                            Cost unknown
                          </Badge>
                        </td>
                      </>
                    ) : (
                      <>
                        <Cell changed={diff.has("worker_comp_cents")} previous={previous ? money(previous.worker_comp_cents) : undefined}>
                          {money(v.worker_comp_cents)}
                        </Cell>
                        <Cell
                          changed={diff.has("landlord_price_cents")}
                          previous={previous ? money(previous.landlord_price_cents) : undefined}
                        >
                          {money(v.landlord_price_cents)}
                        </Cell>
                        <Cell
                          changed={diff.has("effective_markup_bps")}
                          previous={previous ? formatBps(previous.effective_markup_bps) : undefined}
                        >
                          {formatBps(v.effective_markup_bps)}
                        </Cell>
                        <Cell changed={diff.has("margin_bps")} previous={previous ? formatBps(previous.margin_bps) : undefined}>
                          {formatBps(v.margin_bps)}
                        </Cell>
                        <td className="px-2 py-2">
                          <FlagChip flag={v.markup_flag} />
                        </td>
                      </>
                    )}
                    <td className="max-w-[14rem] px-2 py-2">{reasonFor(v, view) ?? <span className="text-muted-foreground">—</span>}</td>
                    <td className="whitespace-nowrap px-2 py-2">{whoFor(v)}</td>
                    <td className="whitespace-nowrap px-2 py-2">{formatActivityStamp(v.created_at)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </PanelSection>
  );
}
