/**
 * A short confirm dialog (≤ 6 fields; a bottom sheet on phone) that says
 * what will happen before an admin action runs, with the action's inline
 * error. Built on the request page's `ShortDialog`.
 */
import type { ReactNode } from "react";
import { ShortDialog } from "../../dialogs/short-dialog";
import type { ActionFailure } from "./admin-action";
import { ActionError } from "./admin-ui";

export function ConfirmActionDialog({
  open,
  onOpenChange,
  title,
  description,
  consequences,
  children,
  primaryLabel,
  primaryDisabled,
  busy,
  failure,
  onConfirm,
  onReload,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  /** What will happen, one line each. */
  consequences?: readonly string[];
  children?: ReactNode;
  primaryLabel: string;
  primaryDisabled?: boolean;
  busy: boolean;
  failure: ActionFailure | null;
  onConfirm: () => void;
  onReload?: () => void;
}) {
  return (
    <ShortDialog
      open={open}
      onOpenChange={(next) => {
        if (!busy) onOpenChange(next);
      }}
      title={title}
      description={description}
      primaryLabel={busy ? "Working…" : primaryLabel}
      primaryDisabled={primaryDisabled}
      busy={busy}
      onPrimary={onConfirm}
    >
      {consequences?.length ? (
        <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-foreground" aria-label="What happens">
          {consequences.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      ) : null}
      {children}
      <ActionError failure={failure} onReload={onReload} />
    </ShortDialog>
  );
}
