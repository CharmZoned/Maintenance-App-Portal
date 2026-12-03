import { NoteDialog } from "../note-dialog";

/** Worker "Release this job?" (FEATURES.workerSelfClaim): a reason only the office sees. */
export function ReleaseDialog({
  open,
  onOpenChange,
  reason,
  onReasonChange,
  error,
  busy,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  reason: string;
  onReasonChange: (reason: string) => void;
  error: string | null;
  busy: boolean;
  onConfirm: () => void;
}) {
  return (
    <NoteDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Release this job?"
      description="It goes back to the Landlord Gopher Team to reassign. The tenant isn't told why."
      label="Why are you releasing it?"
      hint="Only the Landlord Gopher Team sees this."
      placeholder="e.g. Need a part I can't get this week"
      value={reason}
      onChange={onReasonChange}
      primaryLabel="Release Job"
      primaryVariant="destructive"
      error={error}
      busy={busy}
      onSubmit={onConfirm}
    />
  );
}
