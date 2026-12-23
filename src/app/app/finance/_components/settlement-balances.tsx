"use client";

import { ArrowDownRight, ArrowUpRight, Minus, Scale } from "lucide-react";
import { IconTile } from "@/components/brand/primitives";
import { type AccountProjection, formatMoney } from "@/lib/finance/model";
import { ribbonStyle } from "@/lib/ribbon";
import { cn } from "@/lib/utils";
import { MoneyFigure } from "./overview-motion";

type Figure = Exclude<keyof AccountProjection, "accountId">;

/** What a line does to the balance, and the colour it has in the bar. */
type Step = {
  key: Figure;
  label: string;
  /** A running balance rather than a change. */
  total?: boolean;
  /** The bar segment and legend dot, for the changes. */
  dot?: string;
};

/**
 * The balance block, top to bottom: what is there, what paying the month
 * moves, and what the budget would leave.
 */
const STEPS: Step[] = [
  { key: "current", label: "Balance now", total: true },
  { key: "bills", label: "Bills to pay", dot: "bg-destructive" },
  { key: "transfers", label: "Transfers", dot: "bg-chart-1" },
  { key: "afterSettlement", label: "After settlement", total: true },
  { key: "budget", label: "Budget (forecast)", dot: "bg-chart-2" },
  { key: "afterBudget", label: "Left if budget spent", total: true },
];

type Card = {
  key: string;
  name: string;
  value: (key: Figure) => number;
};

/**
 * Each account's balance through the month, the sheet's "Total" rows: the
 * total across accounts first, then one card per account. Each card leads
 * with what would be left, a bar splitting the balance now into what stays
 * and what the bills, transfers and budget take, and the steps between.
 * The last row is a forecast; the budget is never paid.
 */
export function SettlementBalances({
  projections,
  names,
}: {
  projections: AccountProjection[];
  names: Record<string, string>;
}) {
  const sum = (key: Figure) =>
    projections.reduce((total, p) => total + p[key], 0);
  const cards: Card[] = projections.map((p) => ({
    key: p.accountId,
    name: names[p.accountId] ?? "Account",
    value: (key) => p[key],
  }));
  const total: Card | null =
    projections.length > 1
      ? { key: "total", name: "All accounts", value: sum }
      : null;

  return (
    <section
      aria-label="Balances"
      className="overflow-hidden surface rounded-2xl"
    >
      <header className="flex items-center gap-3 border-b border-border bg-muted/30 px-4 py-3.5 sm:px-5">
        <IconTile icon={Scale} tone="brand" size="sm" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold tracking-tight text-balance">
            Balances
          </h2>
          <p className="text-pretty text-xs text-muted-foreground">
            Where each account lands once the month is paid.
          </p>
        </div>
      </header>

      <div className="space-y-3 p-4 sm:p-5">
        <BalanceCard card={total ?? cards[0]} featured />
        {total ? (
          <ul className="grid gap-x-6">
            {cards.map((card) => (
              <li
                key={card.key}
                className="min-w-0 border-t border-border pt-3 pb-3"
              >
                <BalanceCard card={card} />
              </li>
            ))}
          </ul>
        ) : null}
        <Legend />
      </div>
    </section>
  );
}

/** One account (or the total): the headline, the bar and the steps. */
function BalanceCard({
  card,
  featured = false,
}: {
  card: Card;
  featured?: boolean;
}) {
  const now = card.value("current");
  const left = card.value("afterBudget");
  const change = left - now;
  const account = card.key !== "total" && !featured;

  return (
    <div className="h-full space-y-3" style={ribbonStyle(card.key)}>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="flex items-center gap-2 text-sm font-semibold">
            {account ? (
              <span
                aria-hidden="true"
                className="size-2.5 shrink-0 rounded-full bg-(--ribbon)"
              />
            ) : null}
            <span className="truncate">{card.name}</span>
          </p>
          <p className="text-xs font-medium text-muted-foreground">
            Left if budget spent
          </p>
        </div>
        <ChangePill change={change} />
      </div>

      <MoneyFigure
        minor={left}
        label={`${card.name}, left if budget spent`}
        className={cn(
          "[&>span]:font-bold [&>span]:tracking-tight",
          featured ? "[&>span]:text-2xl" : "[&>span]:text-xl",
          left < 0 && "[&>span]:text-destructive",
        )}
      />

      <FlowBar card={card} />

      <dl className="space-y-0.5 text-xs">
        {STEPS.map((step) => (
          <StepRow key={step.key} step={step} value={card.value(step.key)} />
        ))}
      </dl>
    </div>
  );
}

/** How much the month moves the balance, as a soft pill. */
function ChangePill({ change }: { change: number }) {
  const Icon = change < 0 ? ArrowDownRight : change > 0 ? ArrowUpRight : Minus;
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium tabular-nums ring-1 ring-inset",
        change < 0 && "bg-destructive/10 text-destructive ring-destructive/20 ",
        change > 0 && "bg-success/10 text-success ring-success/20 ",
        change === 0 && "bg-muted text-muted-foreground ring-border",
      )}
    >
      <Icon aria-hidden="true" className="size-3" />
      {change === 0 ? "No change" : formatMoney(Math.abs(change))}
    </span>
  );
}

/**
 * The balance now (plus any transfer coming in) as one bar: what stays, then
 * what the bills, transfers out and budget take. A balance the month overdraws ends in a lighter shortfall.
 */
function FlowBar({ card }: { card: Card }) {
  const now = Math.max(0, card.value("current"));
  const transfers = card.value("transfers");
  const left = card.value("afterBudget");
  const parts = [
    { key: "left", value: Math.max(0, left), className: "bg-success" },
    {
      key: "bills",
      value: Math.max(0, -card.value("bills")),
      className: "bg-destructive",
    },
    {
      key: "transfers",
      value: Math.max(0, -transfers),
      className: "bg-chart-1",
    },
    {
      key: "budget",
      value: Math.max(0, -card.value("budget")),
      className: "bg-chart-2",
    },
  ];
  const whole = Math.max(
    1,
    now + Math.max(0, transfers),
    parts.reduce((t, p) => t + p.value, 0),
  );
  // Spending the money can't cover: drawn over the end of the bar, so the
  // segments keep their true sizes and the uncovered share reads as striped.
  const short = Math.max(0, -left);

  return (
    <div
      role="img"
      aria-label={`${formatMoney(Math.max(0, left))} of ${formatMoney(now)} stays${short > 0 ? `, ${formatMoney(short)} short` : ""}`}
      className="relative h-2.5 overflow-hidden rounded-full bg-muted"
    >
      <div className="flex h-full gap-0.5">
        {parts.map((part) =>
          part.value > 0 ? (
            <span
              key={part.key}
              className={cn("h-full min-w-0.5", part.className)}
              style={{ width: `${(part.value / whole) * 100}%` }}
            />
          ) : null,
        )}
      </div>
      {short > 0 ? (
        <span
          aria-hidden="true"
          className="absolute inset-y-0 right-0 bg-destructive/60"
          style={{ width: `${Math.min(100, (short / whole) * 100)}%` }}
        />
      ) : null}
    </div>
  );
}

/** One step: a running balance in bold, or a change with its colour dot. */
function StepRow({ step, value }: { step: Step; value: number }) {
  const zero = !step.total && value === 0;
  return (
    <div
      className={cn(
        "flex items-baseline justify-between gap-3 py-1",
        step.total && "border-t border-dashed border-border first:border-t-0",
        zero && "opacity-50",
      )}
    >
      <dt
        className={cn(
          "flex min-w-0 items-center gap-2",
          step.total ? "font-medium text-foreground" : "text-muted-foreground",
        )}
      >
        {step.dot ? (
          <span
            aria-hidden="true"
            className={cn("size-1.5 shrink-0 rounded-full", step.dot)}
          />
        ) : null}
        <span className="truncate">{step.label}</span>
      </dt>
      <dd
        className={cn(
          "shrink-0 tabular-nums",
          step.total
            ? cn(
                "font-semibold",
                value < 0 ? "text-destructive" : "text-foreground",
              )
            : value > 0
              ? "text-success"
              : value < 0
                ? "text-foreground"
                : "text-muted-foreground",
        )}
      >
        {step.total
          ? formatMoney(value)
          : value === 0
            ? "–"
            : `${value > 0 ? "+" : "−"}${formatMoney(Math.abs(value))}`}
      </dd>
    </div>
  );
}

/** What the bar's colours stand for. */
function Legend() {
  return (
    <ul
      aria-hidden="true"
      className="flex flex-wrap gap-x-4 gap-y-1 px-1 text-xs text-muted-foreground"
    >
      {[
        ["bg-success", "Stays"],
        ["bg-destructive", "Bills"],
        ["bg-chart-1", "Transfers"],
        ["bg-chart-2", "Budget"],
      ].map(([dot, label]) => (
        <li key={label} className="inline-flex items-center gap-1.5">
          <span className={cn("size-2 rounded-full", dot)} />
          {label}
        </li>
      ))}
    </ul>
  );
}
