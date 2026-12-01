import * as React from "react";
import { cn } from "@/lib/utils";

/** "just now" · "3 min ago" · "2 h ago" · "yesterday" · a date. Pure for tests. */
export function updatedAgoText(at: Date, now: Date): string {
  const seconds = Math.max(0, Math.round((now.getTime() - at.getTime()) / 1000));
  if (seconds < 60) return "Updated just now";
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `Updated ${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `Updated ${hours} h ago`;
  if (hours < 48) return "Updated yesterday";
  return `Updated ${at.toLocaleDateString(undefined, { month: "short", day: "numeric" })}`;
}

/**
 * "Updated 3 min ago" — tells the reader how fresh the home-screen numbers
 * are. Pass the time the page's data last loaded successfully; renders
 * nothing while that is unknown. Re-renders every 30s. Not a live region:
 * it changes too often to announce.
 */
export function UpdatedAgo({ at, className }: { at: Date | null | undefined; className?: string }) {
  const [now, setNow] = React.useState(() => new Date());
  React.useEffect(() => {
    if (!at) return;
    setNow(new Date());
    const id = window.setInterval(() => setNow(new Date()), 30_000);
    return () => window.clearInterval(id);
  }, [at]);
  if (!at) return null;
  return (
    <time dateTime={at.toISOString()} className={cn("lg-caption text-muted-foreground", className)}>
      {updatedAgoText(at, now)}
    </time>
  );
}
