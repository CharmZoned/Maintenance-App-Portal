import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** One Account settings section: full width on phones, a card beside the rail on desktop. */
export function SectionCard({
  title,
  description,
  children,
  className,
}: {
  title: string;
  description?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={cn("flex flex-col gap-3 rounded-md border border-border bg-card p-4", className)}>
      <div className="flex flex-col gap-1">
        <h2 className="lg-section">{title}</h2>
        {description ? <p className="text-xs text-muted-foreground">{description}</p> : null}
      </div>
      {children}
    </section>
  );
}

/** A row-style link to another part of the portal. */
export function SectionLink({
  label,
  detail,
  onClick,
}: {
  label: string;
  detail?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="flex min-h-11 w-full items-center justify-between gap-3 rounded-sm border border-border px-3 py-2.5 text-left hover:bg-accent"
    >
      <span className="flex flex-col">
        <span className="text-sm font-medium text-foreground">{label}</span>
        {detail ? <span className="text-xs text-muted-foreground">{detail}</span> : null}
      </span>
      <span aria-hidden className="text-muted-foreground">
        ›
      </span>
    </button>
  );
}
