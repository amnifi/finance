"use client";

import Link from "next/link";
import type * as React from "react";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";

const STAMP_FORMAT = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Kolkata",
  day: "2-digit",
  month: "short",
  year: "2-digit",
});

/** "18 NOV 26", the way a post-office date-stamp prints it, in IST. */
function stampDate(date: Date): string {
  if (Number.isNaN(date.getTime())) return "";
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    STAMP_FORMAT.formatToParts(date).find((p) => p.type === type)?.value ?? "";
  return `${part("day")} ${part("month")} ${part("year")}`.toUpperCase();
}

/** Split a source name into at most two short lines that fit the ring. */
function stampLines(label: string): [string, string?] {
  const words = label.toUpperCase().trim().split(/\s+/).filter(Boolean);
  if (words.length <= 1) return [(words[0] ?? "MAIL").slice(0, 7)];
  return [words[0].slice(0, 7), words.slice(1).join(" ").slice(0, 7)];
}

/**
 * The postmark: a violet double-ring date-stamp that says where an imported
 * number came from and when. It is the one place violet appears, and it only
 * goes on figures that really have a source (a bank-alert mail, an agent
 * report). Hover, focus or tap shows the full source; with `href` it links
 * to it.
 */
export function SourceStamp({
  source,
  date,
  detail,
  href,
  size = 40,
  compact = false,
  className,
}: {
  /** Short source name, e.g. "HDFC Alerts" or the mailbox. */
  source: string;
  /** Longer description for the tooltip, e.g. sender and subject. */
  detail?: React.ReactNode;
  /** Where the source can be opened. */
  href?: string;
  size?: number;
  className?: string;
} & (
  | { compact: true; date?: Date | string }
  | { compact?: boolean; date: Date | string }
)) {
  const when = typeof date === "string" ? new Date(date) : date;
  const printed = when ? stampDate(when) : "";
  const [top, bottom] = stampLines(source);
  const label = printed
    ? `Imported from ${source}, received ${printed.toLowerCase()}`
    : `Imported from ${source}`;

  const mark = (
    <svg
      viewBox="0 0 44 44"
      width={size}
      height={size}
      aria-hidden="true"
      className="-rotate-8 text-stamp opacity-90 transition-transform duration-200 ease-out group-hover/stamp:rotate-0 group-focus-visible/stamp:rotate-0"
    >
      <g fill="none" stroke="currentColor">
        <circle cx="22" cy="22" r="20.5" strokeWidth="1.6" />
        <circle cx="22" cy="22" r="18" strokeWidth="0.8" />
        {compact ? null : (
          <circle
            cx="22"
            cy="22"
            r="13"
            strokeWidth="0.8"
            strokeDasharray="1.6 1.6"
          />
        )}
      </g>
      <g
        fill="currentColor"
        textAnchor="middle"
        fontFamily="var(--font-sans)"
        fontWeight={700}
      >
        {compact ? (
          <text x="22" y="28.5" fontSize="18">
            {top.charAt(0)}
          </text>
        ) : (
          <>
            <text x="22" y={bottom ? 19.5 : 22} fontSize="5.4">
              {top}
            </text>
            {bottom ? (
              <text x="22" y="25.5" fontSize="4.8">
                {bottom}
              </text>
            ) : null}
            <text x="22" y="32" fontSize="4.3" fontWeight={600}>
              {printed}
            </text>
          </>
        )}
      </g>
    </svg>
  );

  const triggerClass = cn(
    "group/stamp inline-flex shrink-0 items-center justify-center rounded-full outline-none focus-visible:ring-2 focus-visible:ring-ring",
    // 44px touch target around a smaller mark.
    "min-h-11 min-w-11",
    className,
  );

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          href ? (
            <Link
              href={href as never}
              aria-label={label}
              className={triggerClass}
            />
          ) : (
            <button type="button" aria-label={label} className={triggerClass} />
          )
        }
      >
        {mark}
      </TooltipTrigger>
      <TooltipContent>
        <span className="block font-semibold">{source}</span>
        {printed ? (
          <span className="block opacity-80">
            Received {printed.toLowerCase()}
          </span>
        ) : null}
        {detail ? (
          <span className="mt-0.5 block opacity-80">{detail}</span>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}
