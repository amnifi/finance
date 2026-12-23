"use client";

import { type LucideIcon, X } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { ReactNode } from "react";
import { IconTile } from "@/components/brand/primitives";
import { buttonVariants } from "@/components/ui/button";
import { formatMoney } from "@/lib/finance/model";
import { cn } from "@/lib/utils";
import { MoneyFigure, RefreshStatus } from "./overview-motion";

/** A figure's soft icon tone, and the colour of the amount under it. */
const FIGURE_TONE = {
  in: { icon: "emerald", value: "[&>span]:text-success" },
  out: { icon: "brand", value: "" },
  negative: { icon: "rose", value: "[&>span]:text-destructive" },
  neutral: { icon: "sky", value: "" },
  bill: { icon: "slate", value: "" },
} as const;

/**
 * One of the hero's figures, on the StatCard anatomy: a label with a soft
 * icon, the amount counting up right-aligned and a caption under it. `minor`
 * is in paise.
 */
export function FlowFigure({
  icon,
  label,
  minor,
  tone,
  caption,
}: {
  icon: LucideIcon;
  label: string;
  minor: number;
  tone: keyof typeof FIGURE_TONE;
  caption?: ReactNode;
}) {
  return (
    <div className="surface flex min-h-32 min-w-0 flex-col rounded-2xl p-4">
      <div className="flex items-center gap-2">
        <IconTile icon={icon} tone={FIGURE_TONE[tone].icon} size="xs" />
        <p className="min-w-0 truncate text-xs font-semibold text-muted-foreground">
          {label}
        </p>
      </div>
      <MoneyFigure
        minor={minor}
        label={label}
        className={cn(
          "mt-auto justify-end pt-3 text-right [&>span]:text-[22px] [&>span]:leading-tight [&>span]:font-bold [&>span]:tracking-tight sm:[&>span]:text-2xl",
          FIGURE_TONE[tone].value,
        )}
      />
      {caption ? (
        <div className="mt-1 text-right text-xs text-pretty text-muted-foreground">
          {caption}
        </div>
      ) : null}
    </div>
  );
}

/**
 * The transactions page's opening: a toolbar (rows, filters, the review
 * call-to-action, add) over one hero tile holding the period and its net
 * figure, with money in, out and bills paid under it. Rows count confirmed
 * ones only, as `summarizeTransactions` does. Amounts are in paise.
 */
export function TransactionsHero({
  count,
  needsReview,
  reviewHref,
  clearHref,
  scope,
  scopeMeta,
  filterCount,
  moneyIn,
  moneyOut,
  billsPaid,
  loadedAt,
  actions,
}: {
  count: number;
  /** Rows waiting for review; 0 hides the link, e.g. while already filtered. */
  needsReview: number;
  reviewHref: Route;
  clearHref: Route;
  scope: string;
  scopeMeta: string;
  /** Filters on beyond the period. */
  filterCount: number;
  moneyIn: number;
  moneyOut: number;
  billsPaid: number;
  loadedAt: number;
  actions?: ReactNode;
}) {
  const net = moneyIn - moneyOut;

  return (
    <section aria-label="Transactions summary" className="space-y-3">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p className="text-sm text-muted-foreground tabular-nums">
          {count.toLocaleString("en-IN")} {count === 1 ? "row" : "rows"}
          {filterCount > 0
            ? ` · ${filterCount} ${filterCount === 1 ? "filter" : "filters"}`
            : ""}
        </p>
        {filterCount > 0 ? (
          <Link
            href={clearHref}
            className="inline-flex min-h-11 items-center gap-1 rounded-md px-1 text-sm font-medium text-foreground underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none md:min-h-9"
          >
            <X aria-hidden="true" className="size-3.5" />
            Clear
          </Link>
        ) : null}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          {/* Motiq's colour names, scoped: elsewhere --color-muted is a fill. */}
          <div className="motiq">
            <RefreshStatus loadedAt={loadedAt} />
          </div>
          {actions}
          {needsReview > 0 ? (
            <Link
              href={reviewHref}
              className={cn(
                buttonVariants({ variant: "accent" }),
                "focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
              )}
            >
              Review {needsReview}
            </Link>
          ) : null}
        </div>
      </div>

      {/* One band on a large screen, so the sheet starts higher up. */}
      <div className="rounded-2xl bg-hero p-4 text-hero-foreground sm:p-5 lg:grid lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] lg:items-center lg:gap-6">
        <div className="min-w-0">
          <h2 className="text-base font-semibold text-balance">{scope}</h2>
          <p className="mt-0.5 text-xs text-hero-muted sm:text-sm">
            {scopeMeta}
          </p>
          <p className="mt-4 text-xs font-medium text-hero-muted sm:text-sm">
            Net
          </p>
          <p
            className={cn(
              "text-[32px] leading-tight font-bold tracking-tight tabular-nums sm:text-[40px]",
              net > 0 && "text-hero-accent",
            )}
          >
            {formatMoney(net)}
          </p>
        </div>
        <dl className="mt-4 grid grid-cols-1 divide-y divide-border border-t border-border sm:grid-cols-3 sm:divide-x sm:divide-y-0 lg:mt-0 lg:border-t-0 lg:border-l">
          <HeroFigure label="Money in" minor={moneyIn} accent />
          <HeroFigure label="Money out" minor={moneyOut} />
          <HeroFigure label="Bills paid" minor={billsPaid} />
        </dl>
      </div>
    </section>
  );
}

function HeroFigure({
  label,
  minor,
  accent,
}: {
  label: string;
  minor: number;
  accent?: boolean;
}) {
  return (
    <div className="flex items-baseline justify-between gap-3 py-3 sm:block sm:px-4 sm:py-3 sm:first:pl-0 lg:first:pl-4">
      <dt className="text-xs font-medium text-hero-muted sm:text-sm">
        {label}
      </dt>
      <dd
        className={cn(
          "text-[22px] leading-tight font-bold tabular-nums sm:mt-0.5",
          accent && "text-hero-accent",
        )}
      >
        {formatMoney(minor)}
      </dd>
    </div>
  );
}
