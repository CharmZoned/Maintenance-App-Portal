import { formatMoney } from "@/lib/utils";
import type { WorkOrder } from "@/types";
import type { RequestSectionVisibility } from "./role-visibility";

/**
 * "$42" / "$42.50": the app's one money rule (formatMoney), so a price reads
 * the same here as in the landlord queue and on the dashboard (D8).
 */
export function formatPrice(amount: number): string {
  return formatMoney(amount);
}

/**
 * Cost value for the viewer (mirrors the price-table RLS):
 * admin "Technician Pay $42 · Landlord Price $55.50" (only parts that are set; D12);
 * worker "$42"; landlord "$55.50"; null when nothing is recorded.
 * The landlord's value is shown only once it is a real bill (landlordBilledLabel).
 */
export function costLabelFor(
  order: Pick<WorkOrder, "worker_price" | "landlord_price">,
  cost: RequestSectionVisibility["cost"],
): string | null {
  if (cost === "worker") return order.worker_price != null ? formatPrice(order.worker_price) : null;
  if (cost === "landlord") return order.landlord_price != null ? formatPrice(order.landlord_price) : null;
  if (cost === "both") {
    const parts = [
      order.worker_price != null ? `Technician Pay ${formatPrice(order.worker_price)}` : "",
      order.landlord_price != null ? `Landlord Price ${formatPrice(order.landlord_price)}` : "",
    ].filter(Boolean);
    return parts.length ? parts.join(" · ") : null;
  }
  return null;
}

/**
 * Landlord "Completed Maintenance Amount $55" (D12): the landlord price is what Landlord Gopher bills,
 * but until the job is completed it is only the office's estimate (set when
 * the job is offered or assigned), so a New or in-progress request shows no
 * cost at all rather than a number that may change.
 */
export function landlordBilledLabel(
  order: Pick<WorkOrder, "status" | "landlord_price">,
): string | null {
  if (order.status !== "closed" || order.landlord_price == null) return null;
  return formatPrice(order.landlord_price);
}
