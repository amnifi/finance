import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { monthLabel, nextMonth, previousMonth } from "@/lib/family/month";
import { cn } from "@/lib/utils";

const STEP =
  "inline-flex size-11 items-center justify-center rounded-lg border border-input bg-card text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring sm:size-9";

/**
 * Previous and next month as links, so the month lives in the address and
 * back/forward work. `href` builds a link for a month, keeping the other
 * filters.
 */
export function MonthNav({
  month,
  href,
}: {
  month: string;
  href: (month: string) => string;
}) {
  return (
    <div className="flex items-center gap-2">
      <Link
        href={href(previousMonth(month)) as Route}
        aria-label="Previous month"
        className={cn(STEP)}
      >
        <ChevronLeft className="size-4" />
      </Link>
      <p className="min-w-32 flex-1 text-center text-sm font-semibold sm:flex-none">
        {monthLabel(month)}
      </p>
      <Link
        href={href(nextMonth(month)) as Route}
        aria-label="Next month"
        className={cn(STEP)}
      >
        <ChevronRight className="size-4" />
      </Link>
    </div>
  );
}
