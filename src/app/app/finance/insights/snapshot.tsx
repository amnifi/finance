import {
  ArrowDownLeft,
  ArrowUpRight,
  CalendarDays,
  ChartColumn,
} from "lucide-react";
import Link from "next/link";
import { formatDay } from "@/lib/finance/cycle";
import {
  DUE_SOON_DAYS,
  type InsightsReport,
} from "@/lib/finance/insights-report";
import { formatMoney as money } from "@/lib/finance/model";
import { cn } from "@/lib/utils";

function CashFlow({ report }: { report: InsightsReport }) {
  const { income, spending, saved, savingsRate, needs, wants } = report.totals;
  const parts = [
    { label: "Needs", amount: needs, color: "bg-violet-400" },
    { label: "Other spending", amount: wants, color: "bg-amber-300" },
    ...(saved > 0 && spending >= 0 && income > 0
      ? [{ label: "Unspent", amount: saved, color: "bg-teal-300" }]
      : []),
  ];
  const total = parts.reduce((sum, p) => sum + p.amount, 0);
  const rate =
    savingsRate === null ? null : Math.round(Math.abs(savingsRate) * 100);
  return (
    <section className="flex min-w-0 flex-col rounded-3xl bg-linear-to-br from-[#292653] to-[#15152c] p-5 text-white shadow-soft md:p-6 lg:col-span-5">
      <h2 className="text-sm font-medium text-indigo-100">
        {!income
          ? "Net cash flow"
          : saved < 0
            ? "Spending above income"
            : spending < 0
              ? "Net cash flow"
              : "Income left after spending"}
      </h2>
      <p
        className={cn(
          "mt-2 text-4xl font-bold tracking-tight tabular-nums wrap-anywhere md:text-[2.6rem] lg:text-[clamp(1.7rem,2.9vw,2.6rem)]",
          saved < 0 ? "text-rose-300" : "text-teal-200",
        )}
      >
        {money(income ? Math.abs(saved) : saved)}
      </p>
      <p className="mt-2 text-sm text-indigo-100">
        {!income
          ? "No income recorded for this period."
          : spending < 0
            ? "Refunds exceeded purchases this period."
            : !saved
              ? "Spending matches your income."
              : saved < 0
                ? `Spending is ${rate || "<1"}% above recorded income.`
                : `You’ve kept ${rate || "<1"}% of your income so far.`}
      </p>
      <dl className="my-6 space-y-3 text-sm">
        {(
          [
            ["Income", income, ArrowDownLeft],
            ["Spending after refunds", spending, ArrowUpRight],
          ] as const
        ).map(([label, value, Icon]) => (
          <div
            key={label}
            className="flex flex-wrap items-center justify-between gap-2"
          >
            <dt className="flex items-center gap-2 text-indigo-100">
              <Icon
                className={cn(
                  "size-5",
                  Icon === ArrowDownLeft ? "text-teal-300" : "text-amber-300",
                )}
              />
              {label}
            </dt>
            <dd className="font-semibold tabular-nums">{money(value)}</dd>
          </div>
        ))}
      </dl>
      <div className="mt-auto border-t border-white/15 pt-5">
        {total > 0 && parts.every((p) => p.amount >= 0) && (
          <div
            aria-hidden
            className="mb-4 flex h-3 overflow-hidden rounded-full"
          >
            {parts.map((p) => (
              <span
                key={p.label}
                className={p.color}
                style={{ width: `${(100 * p.amount) / total}%` }}
              />
            ))}
          </div>
        )}
        <dl className="flex flex-wrap justify-between gap-3">
          {parts.map((p) => (
            <div key={p.label}>
              <dt className="flex items-center gap-1.5 text-xs text-indigo-100">
                <span className={cn("size-2 rounded-full", p.color)} />
                {p.label}
              </dt>
              <dd className="mt-1 text-sm font-semibold tabular-nums">
                {money(p.amount)}
              </dd>
            </div>
          ))}
        </dl>
        {wants !== 0 && (
          <p className="mt-3 text-xs leading-relaxed text-indigo-100">
            Other spending includes wants and expenses you haven’t marked as
            needs.
          </p>
        )}
      </div>
    </section>
  );
}

function Pace({ report }: { report: InsightsReport }) {
  const { pace, priorPace, day, totals, totalsBefore, previous } = report;
  const values = [0, ...pace, ...(priorPace ?? [])];
  const min = Math.min(...values),
    max = Math.max(...values);
  const axis = new Intl.NumberFormat("en-IN", {
    style: "currency",
    currency: "INR",
    notation: "compact",
    maximumFractionDigits: 1,
  });
  const y = (n: number) => 154 - (144 * (n - min)) / (max - min || 1);
  const path = (series: number[]) =>
    [0, ...series]
      .map((n, i) => `${i ? "L" : "M"}${(i * 500) / day} ${y(n)}`)
      .join(" ");
  const delta = totals.spending - (totalsBefore?.spending ?? 0);
  return (
    <section className="surface min-w-0 rounded-3xl p-5 md:p-6 lg:col-span-7">
      <h2 className="text-lg font-bold tracking-tight">Spending pace</h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {totalsBefore && previous ? (
          <>
            <strong
              className={cn(
                delta > 0
                  ? "text-destructive"
                  : delta < 0
                    ? "text-success"
                    : "text-foreground",
              )}
            >
              {delta
                ? `${money(Math.abs(delta))} ${delta > 0 ? "more" : "less"}`
                : "Same spending"}
            </strong>{" "}
            compared with the same point in {previous.title}.
          </>
        ) : (
          "Cumulative spending after refunds. No earlier activity to compare yet."
        )}
      </p>
      <div className="mt-5 flex flex-wrap gap-x-4 gap-y-2 text-xs tabular-nums">
        <span className="flex items-center gap-2">
          <span className="w-5 border-t-[3px] border-chart-1" />
          Now <b>{money(totals.spending)}</b>
        </span>
        {totalsBefore && (
          <span className="flex items-center gap-2">
            <span className="w-5 border-t-2 border-dashed border-muted-foreground" />
            Previous <b>{money(totalsBefore.spending)}</b>
          </span>
        )}
      </div>
      <div className="mt-4 flex gap-2">
        <div
          aria-hidden
          className="flex h-40 shrink-0 flex-col justify-between py-0.5 text-[11px] text-muted-foreground tabular-nums"
        >
          {[3, 2, 1, 0].map((step) => (
            <span key={step}>
              {max === min && step > 0
                ? " "
                : axis.format((min + ((max - min) * step) / 3) / 100)}
            </span>
          ))}
        </div>
        <div className="min-w-0 flex-1">
          <svg
            aria-hidden="true"
            viewBox="0 0 500 164"
            preserveAspectRatio="none"
            className="h-40 w-full overflow-visible"
          >
            <defs>
              <linearGradient id="pace-fill" x2="0" y2="1">
                <stop stopColor="var(--chart-1)" stopOpacity=".23" />
                <stop
                  offset="1"
                  stopColor="var(--chart-1)"
                  stopOpacity=".015"
                />
              </linearGradient>
            </defs>
            {[10, 58, 106, 154].map((h) => (
              <path
                key={h}
                d={`M0 ${h}H500`}
                stroke="var(--border)"
                strokeDasharray="4 5"
              />
            ))}
            <path
              d={`${path(pace)} L500 ${y(0)} H0 Z`}
              fill="url(#pace-fill)"
            />
            {priorPace && (
              <path
                d={path(priorPace)}
                fill="none"
                stroke="var(--muted-foreground)"
                strokeWidth="2"
                strokeDasharray="5 6"
                vectorEffect="non-scaling-stroke"
              />
            )}
            <path
              d={path(pace)}
              stroke="var(--chart-1)"
              fill="none"
              strokeWidth="3"
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
            <circle
              cx="500"
              cy={y(totals.spending)}
              r="5"
              fill="var(--chart-1)"
              stroke="var(--hero)"
              strokeWidth="2"
            />
          </svg>
          <div className="flex justify-between text-xs text-muted-foreground">
            <span>Start</span>
            {day >= 4 && <span>Day {Math.round(day / 2)}</span>}
            <span>Day {day}</span>
          </div>
        </div>
      </div>
      <details className="mt-1 text-xs">
        <summary className="cursor-pointer py-4 font-medium text-chart-1">
          Daily running totals
        </summary>
        <div className="max-h-60 overflow-auto">
          <table className="w-full text-right tabular-nums">
            <thead>
              <tr>
                <th className="text-left">Day</th>
                <th>Now</th>
                {priorPace && <th>Previous</th>}
              </tr>
            </thead>
            <tbody>
              {pace.map((n, i) => (
                <tr key={String(i + 1)} className="border-t">
                  <th className="py-2 text-left">{i + 1}</th>
                  <td>{money(n)}</td>
                  {priorPace && <td>{money(priorPace[i])}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
    </section>
  );
}

export function Snapshot({ report }: { report: InsightsReport }) {
  const { categories, name, dueSoon, dueTotal, biggestRise, on } = report;
  const positive = categories.filter((c) => c.amount > 0);
  const upcoming = [...dueSoon].sort((a, b) =>
    a.nextDay.localeCompare(b.nextDay),
  );
  return (
    <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
      <CashFlow report={report} />
      <Pace report={report} />
      <section className="surface flex min-w-0 flex-col rounded-3xl p-5 md:p-6 lg:col-span-7">
        <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight">
          <ChartColumn className="size-5 text-chart-1" />
          Where your money went
        </h2>
        <p className="mt-1 text-sm text-muted-foreground wrap-anywhere">
          {biggestRise
            ? `Biggest increase · ${name(biggestRise.categoryId)} rose by ${money(biggestRise.change)}.`
            : "Top categories after refunds."}
        </p>
        <ol className="my-4 space-y-3">
          {positive.slice(0, 5).map((c, i) => (
            <li key={c.categoryId ?? "none"}>
              <div className="mb-1.5 flex justify-between gap-2 text-sm font-medium">
                <span className="truncate">{name(c.categoryId)}</span>
                <span className="tabular-nums">{money(c.amount)}</span>
              </div>
              <div className="h-2 overflow-hidden rounded-full bg-muted">
                <div
                  className={cn(
                    "h-full rounded-full",
                    [
                      "bg-chart-1",
                      "bg-chart-4",
                      "bg-chart-3",
                      "bg-chart-2",
                      "bg-chart-5",
                    ][i],
                  )}
                  style={{ width: `${(100 * c.amount) / positive[0].amount}%` }}
                />
              </div>
            </li>
          ))}
        </ol>
        {!positive.length && (
          <p className="text-sm text-muted-foreground">
            No positive category totals this period.
          </p>
        )}
        <Link
          href="/app/finance/transactions"
          className="mt-auto flex min-h-11 items-center gap-1 text-sm font-semibold text-chart-1"
        >
          Review transactions <ArrowUpRight className="size-4" />
        </Link>
      </section>
      <section className="surface flex min-w-0 flex-col rounded-3xl p-5 md:p-6 lg:col-span-5">
        <h2 className="flex items-center gap-2 text-lg font-bold tracking-tight">
          <CalendarDays className="size-5 text-chart-1" />
          Next {DUE_SOON_DAYS} days
        </h2>
        <p className="mt-3 text-3xl font-bold tracking-tight tabular-nums">
          {money(dueTotal)}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">
          {upcoming.length
            ? "Estimated from repeating payments. Dates and amounts can change."
            : "No repeating payments predicted this week."}
        </p>
        <ul className="my-3 divide-y">
          {upcoming.slice(0, 3).map((r) => (
            <li
              key={r.key}
              className="flex items-center justify-between gap-3 py-3 text-sm"
            >
              <div className="min-w-0">
                <p className="truncate font-medium">{r.label}</p>
                <p className="text-xs text-muted-foreground">
                  {on === r.nextDay ? "Today" : formatDay(r.nextDay)}
                </p>
              </div>
              <b className="tabular-nums">{money(r.amount)}</b>
            </li>
          ))}
        </ul>
        <a
          href="#repeating"
          className="mt-auto flex min-h-11 items-center text-sm font-semibold text-chart-1"
        >
          Review repeating payments ↓
        </a>
      </section>
    </div>
  );
}
