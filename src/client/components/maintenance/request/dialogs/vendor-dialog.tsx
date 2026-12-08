import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import type { Vendor } from "@/types";
import { ShortDialog } from "./short-dialog";

/** Admin "Select Vendor" (terminology D07): pick one of the vendors, or None. */
export function VendorDialog({
  open,
  onOpenChange,
  vendors,
  choice,
  onChoiceChange,
  busy,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  vendors: readonly Vendor[];
  /** Vendor id as a string, or "none". */
  choice: string;
  onChoiceChange: (choice: string) => void;
  busy: boolean;
  onSave: () => void;
}) {
  return (
    <ShortDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Select Vendor"
      primaryLabel="Save"
      busy={busy}
      onPrimary={onSave}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="vendor-choice">Vendor</Label>
        <Select value={choice} onValueChange={onChoiceChange}>
          <SelectTrigger id="vendor-choice" className="h-11 md:h-8">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="none">None</SelectItem>
            {vendors.map((v) => (
              <SelectItem key={v.id} value={String(v.id)}>
                {v.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </ShortDialog>
  );
}
