import type { ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

/**
 * The request page's short form dialog: title, optional description, fields,
 * Cancel + one primary. A bottom sheet on phone. Enter submits unless the
 * primary is disabled or busy.
 */
export function ShortDialog({
  open,
  onOpenChange,
  title,
  description,
  children,
  primaryLabel,
  primaryDisabled,
  busy,
  onPrimary,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  children: ReactNode;
  primaryLabel: string;
  primaryDisabled?: boolean;
  busy?: boolean;
  onPrimary: () => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-[400px] max-md:fixed max-md:inset-x-0 max-md:bottom-0 max-md:max-w-none max-md:rounded-b-none">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          {description ? <DialogDescription>{description}</DialogDescription> : null}
        </DialogHeader>
        <form
          className="grid gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            if (!primaryDisabled && !busy) onPrimary();
          }}
        >
          {children}
          <DialogFooter className="gap-2">
            <Button
              type="button"
              variant="ghost"
              size="touch"
              className="w-full md:h-7 md:w-auto md:px-2"
              disabled={busy}
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="touch"
              className="w-full md:h-7 md:w-auto md:px-2"
              disabled={primaryDisabled || busy}
            >
              {primaryLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

/** One line under a field: muted help, or an error in destructive text. */
export function FieldHint({ children, tone = "muted" }: { children: ReactNode; tone?: "muted" | "error" }) {
  return (
    <p className={cn("text-xs leading-4", tone === "error" ? "text-destructive" : "text-muted-foreground")}>
      {children}
    </p>
  );
}
