"use client";

import { ChevronLeft, ChevronRight, LoaderCircle } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import { startTransition, useOptimistic } from "react";
import { useNavigate } from "@/components/app-shell/nav-progress";
import {
  pageWindow,
  type SheetSort,
  type SortDirection,
  sheetHref,
} from "@/lib/finance/sheet-query";
import { cn } from "@/lib/utils";
import type { SheetFilterValues } from "./sheet-header";

const STEP_CLASS =
  "inline-flex h-11 min-w-11 items-center justify-center rounded-lg px-2 text-xs font-medium tabular-nums transition-colors disabled:pointer-events-none disabled:opacity-40 lg:h-7 lg:min-w-7 lg:rounded-md";

/**
 * The foot of the sheet: which rows of how many are shown, and the pages, in
 * the same segmented style as the status tabs at its head. On a phone only
 * the current page is named between the arrows.
 *
 * Like the filters, a page change reloads the saved rows, so it waits while
 * the sheet has unsaved edits to them (`locked`).
 */
export function SheetPagination({
  basePath,
  filters,
  order,
  page,
  totalPages,
  total,
  pageSize,
  locked,
  onLocked,
}: {
  basePath: string;
  filters: SheetFilterValues;
  order: { sort: SheetSort; dir: SortDirection };
  page: number;
  totalPages: number;
  /** Saved transactions matching the filters, over every page. */
  total: number;
  pageSize: number;
  locked: boolean;
  onLocked: () => void;
}) {
  const navigate = useNavigate();
  const [current, setCurrent] = useOptimistic(page);
  const [isPending, setIsPending] = useOptimistic(false);

  if (total === 0) return null;

  const hrefFor = (target: number) =>
    sheetHref(basePath, filters, order, target) as Route;

  /**
   * A page step is a real link, so it opens in a new tab on Cmd/Ctrl-click.
   * A plain click is taken over to wait for unsaved edits and to show the
   * pending state.
   */
  function go(event: React.MouseEvent<HTMLAnchorElement>, target: number) {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return;
    }
    event.preventDefault();
    if (target === current || target < 1 || target > totalPages) return;
    if (locked) {
      onLocked();
      return;
    }
    startTransition(() => {
      setCurrent(target);
      setIsPending(true);
      navigate(hrefFor(target));
    });
  }

  const first = (page - 1) * pageSize + 1;
  const last = Math.min(page * pageSize, total);

  return (
    <nav
      aria-label="Pages"
      data-pending={isPending ? "" : undefined}
      aria-busy={isPending}
      className="flex flex-wrap items-center justify-between gap-2 px-1 pt-1 text-xs lg:border-t lg:border-border lg:bg-muted/40 lg:px-3 lg:py-2"
    >
      <p className="flex items-center gap-2 text-muted-foreground tabular-nums">
        <span>
          <span className="font-semibold text-foreground">
            {first}–{last}
          </span>{" "}
          of <span className="font-semibold text-foreground">{total}</span>
        </span>
        {isPending ? (
          <LoaderCircle
            role="status"
            aria-label="Loading…"
            className="size-3.5 animate-spin"
          />
        ) : null}
      </p>

      {totalPages > 1 ? (
        <div className="flex items-center gap-0.5 rounded-xl bg-muted p-1 lg:rounded-lg">
          {current <= 1 ? (
            <button
              type="button"
              aria-label="Previous page"
              disabled
              className={cn(STEP_CLASS, "text-muted-foreground")}
            >
              <ChevronLeft className="size-4" />
            </button>
          ) : (
            <Link
              href={hrefFor(current - 1)}
              aria-label="Previous page"
              onClick={(event) => go(event, current - 1)}
              className={cn(
                STEP_CLASS,
                "text-muted-foreground hover:text-foreground",
              )}
            >
              <ChevronLeft className="size-4" />
            </Link>
          )}
          <span className="px-2 font-medium tabular-nums sm:hidden">
            {current} / {totalPages}
          </span>
          {pageWindow(current, totalPages).map((n, i) =>
            n === null ? (
              <span
                // Gaps have no page of their own; their place is their key.
                // biome-ignore lint/suspicious/noArrayIndexKey: see above
                key={`gap-${i}`}
                aria-hidden="true"
                className="hidden px-1 text-muted-foreground sm:inline"
              >
                …
              </span>
            ) : (
              <Link
                key={n}
                href={hrefFor(n)}
                aria-label={`Page ${n}`}
                aria-current={n === current ? "page" : undefined}
                onClick={(event) => go(event, n)}
                className={cn(
                  STEP_CLASS,
                  "hidden sm:inline-flex",
                  n === current
                    ? "bg-card text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {n}
              </Link>
            ),
          )}
          {current >= totalPages ? (
            <button
              type="button"
              aria-label="Next page"
              disabled
              className={cn(STEP_CLASS, "text-muted-foreground")}
            >
              <ChevronRight className="size-4" />
            </button>
          ) : (
            <Link
              href={hrefFor(current + 1)}
              aria-label="Next page"
              onClick={(event) => go(event, current + 1)}
              className={cn(
                STEP_CLASS,
                "text-muted-foreground hover:text-foreground",
              )}
            >
              <ChevronRight className="size-4" />
            </Link>
          )}
        </div>
      ) : null}
    </nav>
  );
}
