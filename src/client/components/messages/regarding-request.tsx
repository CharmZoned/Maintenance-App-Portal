import { useEffect, useMemo, useState } from "react";
import { listRequestNumbers } from "@/lib/data";
import { officeRegardingLabel } from "@/lib/messages";

/**
 * Request numbers for the office messages that link to a request. A request
 * the viewer can't see stays out of the map and reads "Regarding a request".
 */
export function useRequestNumbers(requestIds: Array<number | null | undefined>): Map<number, string> {
  const key = useMemo(
    () =>
      [...new Set(requestIds.filter((id): id is number => id != null))]
        .sort((a, b) => a - b)
        .join(","),
    [requestIds],
  );
  const [numbers, setNumbers] = useState<Map<number, string>>(() => new Map());

  useEffect(() => {
    if (!key) return;
    let cancelled = false;
    listRequestNumbers(key.split(",").map(Number))
      .then((found) => {
        if (cancelled) return;
        setNumbers((prev) => new Map([...prev, ...found]));
      })
      .catch(() => {
        /* keep "Regarding a request" */
      });
    return () => {
      cancelled = true;
    };
  }, [key]);

  return numbers;
}

/** "Regarding #MR-001000" under an office message; opens the request. */
export function RegardingRequest({
  requestId,
  requestNumber,
  navigate,
}: {
  requestId: number;
  requestNumber?: string | null;
  navigate: (to: string) => void;
}) {
  return (
    <button
      type="button"
      onClick={() => navigate(`/maintenance/${requestId}`)}
      className="lg-caption self-start rounded-xs font-medium text-foreground underline underline-offset-4 outline-none hover:text-muted-foreground focus-visible:ring-[3px] focus-visible:ring-ring/40"
    >
      {officeRegardingLabel(requestNumber)}
    </button>
  );
}
