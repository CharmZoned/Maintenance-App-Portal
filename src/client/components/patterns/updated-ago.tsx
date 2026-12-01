import { useEffect, useState } from "react";

/** Compact elapsed time: "just now", "N min ago", "N hr ago", then "N day(s) ago". */
export function formatAgo(elapsedMs: number): string {
  const minutes = Math.max(0, Math.floor(elapsedMs / 60_000));
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr ago`;
  const days = Math.floor(hours / 24);
  return `${days} ${days === 1 ? "day" : "days"} ago`;
}

export function UpdatedAgo({ updatedAt, className = "" }: { updatedAt: number | string | Date | null; className?: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const timestamp = updatedAt === null ? NaN : new Date(updatedAt).getTime();
  const text = Number.isFinite(timestamp) ? `Updated ${formatAgo(now - timestamp)}` : "Not updated yet";
  return <p className={`text-xs leading-4 text-muted-foreground ${className}`}>
    {Number.isFinite(timestamp) ? <time dateTime={new Date(timestamp).toISOString()} title={new Date(timestamp).toLocaleString()}>{text}</time> : text}
  </p>;
}
