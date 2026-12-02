import { cn } from "@/lib/utils";

/** Figma `Vendor row` — name, category, contact. Opens the vendor when `onClick` is set. */
export function VendorRow({
  name,
  meta,
  onClick,
  className,
}: {
  name: string;
  meta: string;
  onClick?: () => void;
  className?: string;
}) {
  const Comp = onClick ? "button" : "div";
  return (
    <Comp
      type={onClick ? "button" : undefined}
      onClick={onClick}
      className={cn(
        "flex h-[100px] w-full items-center justify-between gap-4 border-b border-border bg-card px-4 py-3 text-left",
        onClick && "hover:bg-muted/50",
        className,
      )}
    >
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-medium text-foreground">{name}</p>
        <p className="truncate text-xs text-muted-foreground">{meta}</p>
      </div>
    </Comp>
  );
}
