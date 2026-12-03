import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import type { CommentVisibility } from "@/types";

/** Figma `Message bubble` — Incoming (muted) / Outgoing (brand-tint). */
export function MessageBubble({
  sender,
  body,
  time,
  side = "incoming",
  visibility,
  showVisibilityLabel = false,
  footer,
}: {
  sender: string;
  body: string;
  time: string;
  side?: "incoming" | "outgoing";
  visibility?: CommentVisibility;
  showVisibilityLabel?: boolean;
  /** Extra line under the body, e.g. "Regarding #MR-…" on office messages. */
  footer?: ReactNode;
}) {
  const outgoing = side === "outgoing";
  return (
    <div
      className={cn(
        "flex max-w-[280px] flex-col gap-1 rounded-md px-3 py-2.5",
        outgoing ? "bg-brand-tint" : "bg-muted",
      )}
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <p
          className={cn(
            "lg-micro",
            outgoing ? "text-brand-text" : "text-muted-foreground",
          )}
        >
          {sender}
        </p>
        {showVisibilityLabel && visibility ? (
          <span
            className={cn(
              "lg-micro rounded-xs px-1.5 py-px",
              visibility === "internal"
                ? "bg-background text-muted-foreground shadow-edge"
                : "bg-brand-tint text-brand-text",
            )}
          >
            {visibility === "internal" ? "Internal Message" : "Shared Message"}
          </span>
        ) : null}
      </div>
      <p className="text-sm text-foreground whitespace-pre-wrap">{body}</p>
      {footer}
      <p className="lg-micro text-muted-foreground">{time}</p>
    </div>
  );
}
