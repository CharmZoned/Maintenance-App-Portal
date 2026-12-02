/**
 * The worker's payout status on the request page (wave 3 contract §1.5),
 * read-only: their own amount, the status, and when it was paid
 * (`get_request_workflow.my_payout`).
 */
import { Fact, PanelCard } from "@/components/maintenance/request/v2/workflow-ui";
import { MY_PAYOUT_STATUS_LABEL, money, type MyPayout, type MyPayoutStatus } from "@/lib/finance";
import { formatDate } from "@/lib/utils";

const CHIP_TONE: Record<MyPayoutStatus, "brand" | "muted" | "warning" | "success" | "destructive"> = {
  due: "warning",
  scheduled: "brand",
  paid: "success",
  failed: "destructive",
  void: "muted",
};

export function WorkerPayoutCard({ payout }: { payout: MyPayout }) {
  return (
    <PanelCard title="Your payment" chip={{ label: MY_PAYOUT_STATUS_LABEL[payout.status], tone: CHIP_TONE[payout.status] }}>
      <div className="grid grid-cols-2 gap-3" data-testid="worker-payout">
        <Fact label="Amount">{money(payout.amount_cents)}</Fact>
        {payout.paid_at ? <Fact label="Paid on">{formatDate(payout.paid_at)}</Fact> : null}
      </div>
      {payout.status === "due" ? (
        <p className="text-sm leading-5 text-muted-foreground">The office pays closed jobs. This shows as paid once the payment is recorded.</p>
      ) : null}
    </PanelCard>
  );
}
