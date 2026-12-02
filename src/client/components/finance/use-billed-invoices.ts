/**
 * Issued v2 maintenance invoices for the viewer (landlord: their own; admin:
 * all) around the current calendar year, for the "Billed" figures (decision
 * #24, wave 3 contract §1.4). A failed read (or the workflow switched off and
 * nothing invoiced) degrades to [] so the legacy v1 figure still shows.
 */
import { useResource } from "@/hooks/use-resource";
import { financeApi, type BilledInvoice } from "@/lib/finance";

const EMPTY: readonly BilledInvoice[] = [];

export async function loadBilledInvoices(now: Date = new Date()): Promise<BilledInvoice[]> {
  try {
    return await financeApi.myBilled(now.getFullYear());
  } catch {
    return [];
  }
}

export function useBilledInvoices(enabled = true): readonly BilledInvoice[] {
  const res = useResource(() => loadBilledInvoices(), [], { enabled, refetchOnFocus: false, refetchOnVisible: false });
  return res.data ?? EMPTY;
}
