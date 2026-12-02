import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/** Ask for the reason, then take a live listing off the website. */
export function TakeDownDialog({
  open,
  onOpenChange,
  place,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** "Maple Court · Unit 1A" */
  place: string;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    const trimmed = reason.trim();
    if (!trimmed) {
      setError("Give a reason so the history shows why it came down.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onConfirm(trimmed);
      setReason("");
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={(o) => !busy && onOpenChange(o)}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Take down {place}?</DialogTitle>
          <DialogDescription>
            The listing leaves Current Listings and its page stops working. Its details are kept, so you can
            publish it again later.
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-1.5">
          <Label htmlFor="take-down-reason">Reason</Label>
          <Textarea
            id="take-down-reason"
            rows={3}
            maxLength={500}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Lease signed, owner asked to pause, photos need replacing…"
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? "take-down-error" : undefined}
          />
          {error ? (
            <p id="take-down-error" role="alert" className="text-sm text-destructive">
              {error}
            </p>
          ) : null}
        </div>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)} disabled={busy}>
            Cancel
          </Button>
          <Button type="button" variant="destructive" onClick={() => void submit()} disabled={busy}>
            {busy ? "Taking down…" : "Take down"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
