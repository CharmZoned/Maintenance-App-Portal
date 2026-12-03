import { NoteDialog } from "../note-dialog";

/** Tenant "Still a problem?" on a completed request: what is still wrong; reopens it. */
export function NotFixedDialog({
  open,
  onOpenChange,
  note,
  onNoteChange,
  error,
  busy,
  onConfirm,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  note: string;
  onNoteChange: (note: string) => void;
  error: string | null;
  busy: boolean;
  onConfirm: () => void;
}) {
  return (
    <NoteDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Still a problem?"
      description="We'll reopen the request and let the Landlord Gopher Team and the technician know."
      label="What's still wrong?"
      hint="A sentence is enough, e.g. “Still dripping under the sink.”"
      value={note}
      onChange={onNoteChange}
      primaryLabel="Reopen request"
      error={error}
      busy={busy}
      onSubmit={onConfirm}
    />
  );
}
