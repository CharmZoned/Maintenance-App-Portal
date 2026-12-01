import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { FieldHint, ShortDialog } from "./short-dialog";

/**
 * Admin "Cost": the free-text worker and landlord prices (legacy rows; v2
 * replaces this with the pricing composer). Typing clears the error.
 */
export function CostDialog({
  open,
  onOpenChange,
  workerPrice,
  onWorkerPriceChange,
  landlordPrice,
  onLandlordPriceChange,
  error,
  busy,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  workerPrice: string;
  onWorkerPriceChange: (text: string) => void;
  landlordPrice: string;
  onLandlordPriceChange: (text: string) => void;
  /** Why the prices could not be saved (changedPriceFields), or null. */
  error: string | null;
  busy: boolean;
  onSave: () => void;
}) {
  return (
    <ShortDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Cost"
      description="The worker never sees the landlord price, and the landlord never sees the worker price."
      primaryLabel="Save"
      busy={busy}
      onPrimary={onSave}
    >
      <div className="grid gap-4 md:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="cost-worker">Worker price</Label>
          <Input
            id="cost-worker"
            inputMode="decimal"
            className={cn("h-11 md:h-8", error && "border-destructive")}
            value={workerPrice}
            onChange={(e) => onWorkerPriceChange(e.target.value)}
            placeholder="0.00"
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor="cost-landlord">Landlord price</Label>
          <Input
            id="cost-landlord"
            inputMode="decimal"
            className={cn("h-11 md:h-8", error && "border-destructive")}
            value={landlordPrice}
            onChange={(e) => onLandlordPriceChange(e.target.value)}
            placeholder="0.00"
          />
        </div>
      </div>
      {error ? <FieldHint tone="error">{error}</FieldHint> : null}
    </ShortDialog>
  );
}
