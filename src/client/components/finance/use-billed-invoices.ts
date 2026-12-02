/**
 * Issued v2 maintenance invoices for the viewer (landlord: their own; admin:
 * all) around the current calendar year, for the "Billed" figures (decision
 * #24, wave 3 contract §1.4). A failed read (or the workflow switched off and
 * nothing invoiced) degrades to [] so the legacy v1 figure still shows.
 *
 * FEATURES.maintenanceV2 off: no call at all ([] at once), so the Billed
 * figures are exactly the legacy computation.
 */
import { useResource } from "@/hooks/use-resource";
import { FEATURES } from "@/lib/feature-flags";
import { financeApi, type BilledInvoice } from "@/lib/finance";

const EMPTY: readonly BilledInvoice[] = [];

export async function loadBilledInvoices(
  now: Date = new Date(),
  v2: boolean = FEATURES.maintenanceV2,
): Promise<BilledInvoice[]> {
  if (!v2) return [];
  try {
    return await financeApi.myBilled(now.getFullYear());
  } catch {
    return [];
  }
}

export function useBilledInvoices(enabled = true): readonly BilledInvoice[] {
  const on = enabled && FEATURES.maintenanceV2;
  const res = useResource(() => loadBilledInvoices(), [], { enabled: on, refetchOnFocus: false, refetchOnVisible: false });
  return on ? (res.data ?? EMPTY) : EMPTY;
}
