import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import { FieldHint, ShortDialog } from "./short-dialog";

/**
 * Admin "Maintenance Amounts" (terminology D12): the free-text Technician Pay
 * and Landlord Price (legacy rows; v2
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
      title="Maintenance Amounts"
      description="The technician never sees the landlord price, and the landlord never sees the technician pay."
      primaryLabel="Save"
      busy={busy}
      onPrimary={onSave}
    >
      <div className="grid gap-4 md:grid-cols-2">
        <div className="grid gap-1.5">
          <Label htmlFor="cost-worker">Technician Pay</Label>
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
          <Label htmlFor="cost-landlord">Landlord Price</Label>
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
