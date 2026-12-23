"use client";

import { formatDistanceToNowStrict } from "date-fns";
import { useRelativeTimeTick } from "@/lib/relative-time-ticker";

/**
 * Rendered on the client and re-rendered on a shared 10s ticker.
 *
 * "4 seconds ago" computed on the server would be wrong by the time it reached
 * the browser and would then never update, which for a liveness indicator is
 * worse than showing nothing.
 */
export function RelativeTime({
  date,
  fallback = "never",
}: {
  date: Date | string | null;
  fallback?: string;
}) {
  useRelativeTimeTick();

  if (!date) return <span>{fallback}</span>;
  const value = typeof date === "string" ? new Date(date) : date;

  return (
    <time
      dateTime={value.toISOString()}
      title={new Intl.DateTimeFormat("en-IN", {
        dateStyle: "short",
        timeStyle: "medium",
      }).format(value)}
      suppressHydrationWarning
    >
      {formatDistanceToNowStrict(value, { addSuffix: true })}
    </time>
  );
}
