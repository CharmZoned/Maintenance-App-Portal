import { useEffect, useState } from "react";

export function UpdatedAgo({ updatedAt, className = "" }: { updatedAt: number | string | Date | null; className?: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  const timestamp = updatedAt === null ? NaN : new Date(updatedAt).getTime();
  const minutes = Math.max(0, Math.floor((now - timestamp) / 60_000));
  const text = !Number.isFinite(timestamp) ? "Not updated yet" : minutes < 1 ? "Updated just now" : `Updated ${minutes} min ago`;
  return <p className={`text-xs leading-4 text-muted-foreground ${className}`}>
    {Number.isFinite(timestamp) ? <time dateTime={new Date(timestamp).toISOString()} title={new Date(timestamp).toLocaleString()}>{text}</time> : text}
  </p>;
}
