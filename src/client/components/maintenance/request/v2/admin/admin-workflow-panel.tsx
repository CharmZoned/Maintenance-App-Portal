/**
 * Admin v2 workflow panel (plan §7 admin rows), mounted by the request page
 * in `workflowSlot` for v2 rows.
 *
 * Top to bottom: the superseded / expired notice (when a mutation found the
 * request stale), the emergency banner, the summary, the section for
 * `view.my_action`, more actions, the finance card (W3), and the negotiation history. Every
 * mutation goes through `useAdminAction` (busy, idempotency key, row_version
 * guard, error mapping); success shows the floating banner and calls
 * `onChanged()` so the page refetches.
 *
 * States: Loading / Error belong to the container that fetches the view;
 * here, Empty ("No offers yet"), Superseded and Expired are handled.
 */
import { useCallback, useContext, useEffect, useMemo, useState } from "react";
import { RefreshCw, TriangleAlert } from "lucide-react";
import { AppContext } from "@/context";
import { FloatingBanner, type FloatingBannerTone } from "@/components/patterns";
import { Button } from "@/components/ui/button";
import { useMediaQuery } from "@/hooks/use-media-query";
import { useResource } from "@/hooks/use-resource";
import * as data from "@/lib/data";
import type { StaffMember } from "@/lib/data";
import { formatVisit } from "@/lib/request-status";
import { nextActionCopy, stageLabel } from "@/lib/workflow-copy";
import { offerableStaff } from "../../request-helpers";
import type { AdminPanelProps } from "../types";
import { useWorkflowApi, type ActionFailure, type AdminPanelContext } from "./admin-action";
import { FlagChip, PanelSection, ReadOnly } from "./admin-ui";
import { ChangeOrderReview } from "./change-order-review";
import { CompletionReview } from "./completion-review";
import { PHONE_QUERY } from "./composer-shell";
import { EmergencyBanner } from "./emergency";
import { FinanceCard } from "./finance-card";
import { LandlordResponseReview } from "./landlord-response-review";
import { NegotiationHistory } from "./negotiation-history";
import { OfferComposer } from "./offer-composer";
import { OtherActions, WorkStepSection } from "./other-actions";
import { draftFromVersion, isCostUnknown, money, staffName } from "./pricing-draft";
import { ScheduleSection } from "./schedule-section";
import { TriageSection } from "./triage-section";
import { currentVersion, latestOffer, versionById } from "./version-figures";
import { WorkerResponseReview } from "./worker-response-review";

const WAITING_LABEL = {
  office: "the office",
  worker: "the worker",
  landlord: "the landlord",
  tenant: "the tenant",
} as const;

export interface AdminWorkflowPanelExtras {
  /** Staff the page already loaded; the panel loads them itself when absent. */
  staff?: readonly StaffMember[];
}

/** Active staff a v2 job can be offered to: only those with an approved worker login (no-login staff are hidden). */
async function loadOfferableStaff(listStaff: () => Promise<StaffMember[]>): Promise<StaffMember[]> {
  const [staff, accounts] = await Promise.all([
    listStaff(),
    data.listUserAccounts().catch(() => [] as data.UserAccountRow[]),
  ]);
  return offerableStaff(staff, accounts);
}

export function AdminWorkflowPanel(props: AdminPanelProps & AdminWorkflowPanelExtras) {
  const { requestId, order, view, onChanged } = props;
  const api = useWorkflowApi();
  const app = useContext(AppContext);
  const listStaff = app?.listStaff ?? data.listStaff;
  const staffRes = useResource(() => loadOfferableStaff(listStaff), [requestId], {
    enabled: !props.staff,
    refetchOnFocus: false,
    refetchOnVisible: false,
  });
  const staff = props.staff ?? staffRes.data ?? EMPTY_STAFF;

  const [banner, setBanner] = useState<{ tone: FloatingBannerTone; message: string } | null>(null);
  const dismissBanner = useCallback(() => setBanner(null), []);
  const [stale, setStale] = useState<{ failure: ActionFailure; atVersion: number } | null>(null);

  // A newer view clears the stale notice.
  useEffect(() => {
    if (stale && view.row_version !== stale.atVersion) setStale(null);
  }, [view.row_version, stale]);

  const notifyStale = useCallback(
    (failure: ActionFailure) => {
      setStale({ failure, atVersion: view.row_version });
      void onChanged();
    },
    [onChanged, view.row_version],
  );
  const notifySuccess = useCallback((message: string) => setBanner({ tone: "success", message }), []);
  const staffLoading = !props.staff && staffRes.loading;

  const ctx: AdminPanelContext = useMemo(
    () => ({ requestId, order, view, staff, staffLoading, api, notifySuccess, notifyStale, onChanged }),
    [requestId, order, view, staff, staffLoading, api, notifySuccess, notifyStale, onChanged],
  );

  return (
    <div className="flex min-w-0 flex-col gap-4" data-testid="admin-workflow-panel" aria-label="Workflow" role="region">
      {stale ? (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-md bg-warning-tint px-3 py-2 text-sm text-warning"
          data-testid="stale-notice"
        >
          <TriangleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
          <span className="min-w-0 flex-1 font-medium">{stale.failure.message}</span>
          <Button type="button" variant="secondary" size="sm" onClick={() => void onChanged()}>
            <RefreshCw aria-hidden />
            Reload
          </Button>
        </div>
      ) : null}
      <EmergencyBanner ctx={ctx} />
      <WorkflowSummary ctx={ctx} />
      {/* Keyed by row_version: a new view starts each section fresh (and a new idempotency intent). */}
      <ActionSection key={`${view.my_action ?? "none"}:${view.row_version}`} ctx={ctx} />
      <OtherActions key={`more:${view.row_version}`} ctx={ctx} />
      {/* W3: invoice, ledger, payouts, adjustments (finance changes do not move row_version). */}
      <FinanceCard ctx={ctx} />
      <NegotiationHistory view={view} />
      {banner ? (
        <FloatingBanner tone={banner.tone} message={banner.message} onDismiss={dismissBanner} placement="above-bar" />
      ) : null}
    </div>
  );
}

const EMPTY_STAFF: readonly StaffMember[] = [];

/** Stage, who acts next, the current price and the visit, always visible. */
function WorkflowSummary({ ctx }: { ctx: AdminPanelContext }) {
  const { view, staff } = ctx;
  const copy = nextActionCopy(view);
  const version = currentVersion(view);
  const approved = versionById(view, view.approved_version_id);
  const offer = latestOffer(view);
  const worker = offer?.staff_id != null ? staff.find((s) => s.id === offer.staff_id) : undefined;
  const unknown = version ? isCostUnknown(version) : false;
  const visit = view.visit
    ? formatVisit({
        scheduled_at: view.visit.window_start,
        scheduled_end_at: view.visit.window_end,
        status: "scheduled",
        assigned_staff_id: 0,
      })
    : null;
  return (
    <PanelSection
      title={copy.title}
      description={[
        stageLabel(view.work_stage, "admin"),
        view.waiting_on && !view.my_action ? `Waiting for ${WAITING_LABEL[view.waiting_on]}` : null,
        view.info_requested_from ? `Question out to the ${view.info_requested_from}` : null,
      ]
        .filter(Boolean)
        .join(" · ")}
      actions={version && !unknown ? <FlagChip flag={version.markup_flag} /> : null}
    >
      {version ? (
        <div className="grid grid-cols-2 gap-3">
          <ReadOnly label="Worker gets" value={unknown ? "Cost unknown" : money(version.worker_comp_cents)} />
          <ReadOnly label="Landlord price" value={money(version.landlord_price_cents)} />
          {!unknown ? <ReadOnly label="Gross profit" value={money(version.gross_profit_cents)} /> : null}
          {approved && approved.id !== version.id ? (
            <ReadOnly label="Approved price" value={money(approved.landlord_price_cents)} />
          ) : null}
          {worker ? <ReadOnly label="Worker" value={staffName(worker)} /> : null}
          {visit ? <ReadOnly label="Visit" value={visit} /> : null}
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">Not priced yet.</p>
      )}
    </PanelSection>
  );
}

/** The section for `my_action`; nothing for the waiting states. */
function ActionSection({ ctx }: { ctx: AdminPanelContext }) {
  switch (ctx.view.my_action) {
    case "triage":
      return <TriageSection ctx={ctx} />;
    case "price_and_offer":
      return <PriceAndOffer ctx={ctx} />;
    case "review_worker_response":
      return <WorkerResponseReview ctx={ctx} />;
    case "review_landlord_response":
      return <LandlordResponseReview ctx={ctx} />;
    case "schedule_visit":
      return <ScheduleSection ctx={ctx} />;
    case "review_change_order":
      return <ChangeOrderReview ctx={ctx} />;
    case "verify_completion":
      return <CompletionReview ctx={ctx} />;
    case "start_work":
      return <WorkStepSection ctx={ctx} step="start" />;
    case "resolve_hold":
      return <WorkStepSection ctx={ctx} step="resume" />;
    default:
      return null;
  }
}

/**
 * `price_and_offer`: the composer, open in the side panel on desktop; on
 * phone a "Create offer" button opens it as a full-screen sheet. After a
 * reassignment or a withdrawn offer it starts from the last version.
 */
function PriceAndOffer({ ctx }: { ctx: AdminPanelContext }) {
  const phone = useMediaQuery(PHONE_QUERY);
  const [open, setOpen] = useState(!phone);
  const last = currentVersion(ctx.view);
  const lastOffer = latestOffer(ctx.view);
  const reoffer = Boolean(last);
  return (
    <>
      {!open ? (
        <PanelSection title="Price the job and offer it" description={reoffer ? "Starts from the last price." : undefined}>
          <Button size="touch" className="w-full md:h-8 md:w-auto md:px-3" onClick={() => setOpen(true)}>
            Create offer
          </Button>
        </PanelSection>
      ) : null}
      <OfferComposer
        ctx={ctx}
        open={open}
        onClose={() => setOpen(false)}
        title={reoffer ? "Re-offer" : "Price and offer"}
        description={reoffer ? "Creates a new price version and offer." : undefined}
        scope={reoffer ? "reoffer" : "create-offer"}
        initial={
          last
            ? {
                draft: draftFromVersion(last),
                staffId: lastOffer?.status === "declined" ? null : (lastOffer?.staff_id ?? null),
                scopeWorker: last.scope_text_worker ?? "",
                scopeLandlord: last.scope_text_landlord ?? "",
              }
            : undefined
        }
      />
    </>
  );
}
