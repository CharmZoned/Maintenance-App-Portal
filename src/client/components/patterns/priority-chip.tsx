import { CircleAlert } from "lucide-react";
import { cn } from "@/lib/utils";
import { PRIORITY_LEVEL_LABEL, type PriorityLevel } from "@/lib/request-status";

/** Priority badge — Emergency / High Priority only (Figma Patterns, D09). Map DB values with `priorityLevel()`. */
export type { PriorityLevel };

export function PriorityChip({
  level,
  className,
}: {
  level: PriorityLevel;
  className?: string;
}) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium",
        level === "Emergency" ? "bg-destructive-tint text-destructive" : "bg-warning-tint text-warning",
        className,
      )}
    >
      {level === "Emergency" ? <CircleAlert className="size-3 shrink-0" aria-hidden /> : null}
      {PRIORITY_LEVEL_LABEL[level]}
    </span>
  );
}
