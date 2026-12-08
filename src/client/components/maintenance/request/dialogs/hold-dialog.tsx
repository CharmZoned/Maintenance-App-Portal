import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { ShortDialog } from "./short-dialog";

/** "Put on hold": a reason and a follow-up date, both shown to the tenant. */
export function HoldDialog({
  open,
  onOpenChange,
  reason,
  onReasonChange,
  followUpDate,
  onFollowUpDateChange,
  busy,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reason: string;
  onReasonChange: (reason: string) => void;
  /** yyyy-mm-dd, "" for none. */
  followUpDate: string;
  onFollowUpDateChange: (date: string) => void;
  busy: boolean;
  onConfirm: () => void;
}) {
  return (
    <ShortDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Put on hold"
      description="The tenant sees the reason and the follow-up date."
      primaryLabel="Put on hold"
      primaryDisabled={!reason.trim() || !followUpDate}
      busy={busy}
      onPrimary={onConfirm}
    >
      <div className="grid gap-1.5">
        <Label htmlFor="hold-reason">Reason</Label>
        <Input
          id="hold-reason"
          className="h-11 md:h-8"
          value={reason}
          onChange={(e) => onReasonChange(e.target.value)}
          placeholder="e.g. Waiting for part"
        />
      </div>
      <div className="grid gap-1.5">
        <Label htmlFor="hold-follow-up">Follow-Up Date</Label>
        <Input
          id="hold-follow-up"
          type="date"
          className="h-11 md:h-8"
          value={followUpDate}
          onChange={(e) => onFollowUpDateChange(e.target.value)}
        />
      </div>
    </ShortDialog>
  );
}
