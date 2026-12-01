import { useEffect, useState } from "react";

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

export function UpdatedAgo({ updatedAt, className = "" }: { updatedAt: number | string | Date | null; className?: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [updatedAt]);
  const timestamp = updatedAt === null ? NaN : new Date(updatedAt).getTime();
  const text = !Number.isFinite(timestamp) ? "Not updated yet" : updatedAgoText(new Date(timestamp), new Date(now));
  return <p className={`text-xs leading-4 text-muted-foreground ${className}`}>
    {Number.isFinite(timestamp) ? <time dateTime={new Date(timestamp).toISOString()} title={new Date(timestamp).toLocaleString()}>{text}</time> : text}
  </p>;
}
