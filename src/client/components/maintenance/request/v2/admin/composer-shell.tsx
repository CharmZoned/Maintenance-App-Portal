/**
 * Where a long admin form lives (KIT_GUIDE: dialogs stay at six fields or
 * fewer): a full-screen sheet with a sticky submit bar on phone, a section of
 * the side panel on desktop.
 */
import type { ReactNode } from "react";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { useMediaQuery } from "@/hooks/use-media-query";
import { PanelSection } from "./admin-ui";

export const PHONE_QUERY = "(max-width: 767px)";

export function ComposerShell({
  open,
  onClose,
  title,
  description,
  children,
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  /** Cancel + submit: sticky at the bottom of the phone sheet. */
  footer: ReactNode;
}) {
  const phone = useMediaQuery(PHONE_QUERY);
  if (!open) return null;
  if (phone) {
    return (
      <Dialog open onOpenChange={(next) => (next ? undefined : onClose())}>
        <DialogContent
          className="fixed inset-0 flex h-full max-w-none flex-col gap-0 overflow-y-auto rounded-none p-0"
          // No description: tell Radix so rather than pointing at nothing.
          {...(description ? {} : { "aria-describedby": undefined })}
        >
          <div className="flex flex-col gap-1 border-b border-border px-4 pb-3 pt-4 pr-14">
            <DialogTitle>{title}</DialogTitle>
            {description ? <DialogDescription>{description}</DialogDescription> : null}
          </div>
          <div className="flex flex-1 flex-col gap-4 px-4 py-4">{children}</div>
          <div className="sticky bottom-0 flex flex-col-reverse gap-2 border-t border-border bg-card px-4 py-3">{footer}</div>
        </DialogContent>
      </Dialog>
    );
  }
  return (
    <PanelSection title={title} description={description}>
      <div className="flex flex-col gap-4">{children}</div>
      <div className="flex flex-wrap justify-end gap-2 border-t border-border pt-3">{footer}</div>
    </PanelSection>
  );
}
