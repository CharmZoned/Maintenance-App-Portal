/**
 * The landlord's invoice on the request page (wave 3 contract §1.5): number,
 * total, paid, balance, status and due date — their own amounts only
 * (`get_request_workflow.my_invoice`). Never the worker's pay.
 */
import { Fact, PanelCard } from "@/components/maintenance/request/v2/workflow-ui";
import { INVOICE_STATUS_LABEL, money, type InvoiceStatus, type MyInvoice } from "@/lib/finance";
import { formatDate } from "@/lib/utils";

const CHIP_TONE: Record<InvoiceStatus, "brand" | "muted" | "warning" | "success" | "destructive"> = {
  draft: "muted",
  invoiced: "warning",
  partially_paid: "warning",
  paid: "success",
  credit_balance: "brand",
  written_off: "muted",
  void: "muted",
};

export function LandlordInvoiceCard({ invoice }: { invoice: MyInvoice }) {
  const isVoid = invoice.status === "void";
  return (
    <PanelCard title="Invoice" chip={{ label: INVOICE_STATUS_LABEL[invoice.status], tone: CHIP_TONE[invoice.status] }}>
      <div className="grid grid-cols-2 gap-3" data-testid="landlord-invoice">
        <Fact label="Invoice">{invoice.invoice_number}</Fact>
        <Fact label="Total">{money(invoice.total_cents)}</Fact>
        {!isVoid ? (
          <>
            <Fact label="Paid">{money(invoice.paid_cents)}</Fact>
            <Fact label={invoice.balance_cents < 0 ? "Credit" : "Balance"}>
              <span data-figure="balance">{money(Math.abs(invoice.balance_cents))}</span>
            </Fact>
            {invoice.due_date && invoice.balance_cents > 0 ? <Fact label="Due">{formatDate(invoice.due_date)}</Fact> : null}
          </>
        ) : null}
      </div>
      {isVoid ? (
        <p className="text-sm leading-5 text-muted-foreground">This invoice was cancelled. Nothing is owed on it.</p>
      ) : invoice.balance_cents > 0 ? (
        <p className="text-sm leading-5 text-muted-foreground">Pay Landlord Gopher by the due date. Payments show here once recorded.</p>
      ) : null}
    </PanelCard>
  );
}
