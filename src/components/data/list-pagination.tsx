import { ChevronLeft, ChevronRight } from "lucide-react";
import type { Route } from "next";
import { PendingDot, PendingLink } from "@/components/app-shell/nav-progress";
import { buttonVariants } from "@/components/ui/button";
import { cn } from "@/lib/utils";

const TAP_TARGET = "rounded-full px-3 sm:px-4";

/**
 * Shared pagination for list pages. Uses `PendingLink` so a tap shows a
 * pending dot instead of nothing until the next page's RSC payload lands.
 */
export function ListPagination({
  basePath,
  page,
  totalPages,
  params,
}: {
  basePath: Route | string;
  page: number;
  totalPages: number;
  /** Active filters, carried onto every page link. */
  params: Record<string, string | undefined>;
}) {
  if (totalPages <= 1) return null;

  function href(target: number) {
    const search = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) {
      if (value) search.set(key, value);
    }
    if (target > 1) search.set("page", String(target));
    const query = search.toString();
    return `${basePath}${query ? `?${query}` : ""}`;
  }

  const buttonClass = cn(
    buttonVariants({ variant: "outline", size: "sm" }),
    TAP_TARGET,
    "gap-1.5",
  );
  const disabledClass = cn(buttonClass, "pointer-events-none opacity-50");

  return (
    <nav
      aria-label="Pagination"
      className="flex items-center justify-between gap-2"
    >
      {page > 1 ? (
        <PendingLink href={href(page - 1) as Route} className={buttonClass}>
          <ChevronLeft />
          Previous
          <PendingDot />
        </PendingLink>
      ) : (
        <span aria-disabled="true" className={disabledClass}>
          <ChevronLeft />
          Previous
        </span>
      )}

      <span
        aria-live="polite"
        aria-atomic="true"
        className="inline-flex h-8 items-center gap-1 rounded-full border border-primary/25 bg-primary/10 px-3.5 text-xs font-medium text-primary tabular-nums"
      >
        Page
        <span className="font-bold">{page}</span>
        <span className="opacity-70">of</span>
        <span className="font-bold">{totalPages}</span>
      </span>

      {page < totalPages ? (
        <PendingLink href={href(page + 1) as Route} className={buttonClass}>
          Next
          <ChevronRight />
          <PendingDot />
        </PendingLink>
      ) : (
        <span aria-disabled="true" className={disabledClass}>
          Next
          <ChevronRight />
        </span>
      )}
    </nav>
  );
}
