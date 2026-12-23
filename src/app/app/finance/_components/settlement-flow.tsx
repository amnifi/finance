import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * One step of the salary-day flow: a soft numbered circle, a bold title and
 * a one-line subtitle, with an action at the right.
 */
export function FlowStepCard({
  step,
  title,
  subtitle,
  action,
  badge,
  children,
  className,
}: {
  step: number | string;
  title: string;
  subtitle: ReactNode;
  action?: ReactNode;
  /** A status pill beside the title, such as "1 open · ₹42,000". */
  badge?: ReactNode;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section
      aria-label={title}
      className={cn("overflow-hidden surface rounded-2xl", className)}
    >
      <header className="flex items-center gap-3 border-b border-border px-4 py-3.5 sm:px-5">
        <span
          aria-hidden="true"
          className="grid size-8 shrink-0 place-items-center rounded-full bg-accent text-sm font-bold text-accent-foreground sm:size-[30px]"
        >
          {step}
        </span>
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold tracking-tight text-balance">
            {title}
          </h2>
          <p className="text-xs text-pretty text-muted-foreground sm:text-[12.5px]">
            {subtitle}
          </p>
        </div>
        {badge}
        {action}
      </header>
      {children}
    </section>
  );
}

/** A group label inside a step: "CARD BILLS (5) · ₹57,671.10 total" and a right-hand summary. */
export function SubHead({
  left,
  right,
}: {
  left: ReactNode;
  right?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-3 border-b border-border bg-muted/70 px-4 py-2 text-[11px] font-bold tracking-[0.045em] text-muted-foreground uppercase sm:px-5">
      <span className="min-w-0">{left}</span>
      {right ? (
        <span className="inline-flex shrink-0 items-center gap-2 text-xs font-semibold tracking-normal normal-case">
          {right}
        </span>
      ) : null}
    </div>
  );
}

type Metric = {
  label: string;
  value: string;
  caption: string;
  tone?: "negative" | "info" | "success";
};

/**
 * The hero of a started cycle: one tinted card with the settled figure, a
 * two-segment bar and its legend, then three tinted tiles.
 */
export function SettlementHero({
  intro,
  headline,
  of,
  settledShare,
  setAsideShare,
  progressLabel,
  legend,
  remaining,
  metrics,
}: {
  /** Status line shown inside the card on a phone. */
  intro?: ReactNode;
  headline: string;
  of: ReactNode;
  /** 0-100 of the bar. */
  settledShare: number;
  setAsideShare: number;
  progressLabel: string;
  legend: ReactNode;
  remaining: ReactNode;
  metrics: Metric[];
}) {
  return (
    <section
      aria-label="Cycle progress"
      className="flex flex-col gap-4 rounded-[18px] bg-hero p-4 text-hero-foreground sm:p-6"
    >
      {intro}
      <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between sm:gap-5">
        <div className="min-w-0">
          <p className="text-xs font-semibold text-hero-muted sm:text-[12.5px]">
            Settled so far
          </p>
          <p className="mt-0.5 text-[32px] leading-[1.1] font-bold tracking-[-0.025em] tabular-nums sm:text-[38px]">
            {headline}
          </p>
        </div>
        <div className="text-[13px] text-hero-muted sm:text-right">{of}</div>
      </div>
      <div>
        <div
          role="img"
          aria-label={progressLabel}
          className="flex h-[9px] gap-0.5 overflow-hidden rounded-full bg-accent"
        >
          <div
            className="h-full bg-success"
            style={{ width: `${settledShare}%` }}
          />
          <div
            className="h-full bg-info"
            style={{ width: `${setAsideShare}%` }}
          />
        </div>
        <div className="mt-2 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-xs text-hero-muted">
          <div className="flex flex-wrap gap-x-3.5 gap-y-1">{legend}</div>
          <span className="hidden sm:inline">{remaining}</span>
        </div>
      </div>
      <dl className="grid grid-cols-2 gap-2.5 border-t border-dashed border-border pt-3.5 sm:grid-cols-3 sm:gap-3">
        {metrics.map((m, index) => (
          <div
            key={m.label}
            className={cn(
              "min-w-0 rounded-[13px] bg-muted/70 px-3 py-2.5 sm:px-3.5",
              index === 2 &&
                "col-span-2 flex items-center justify-between gap-3 sm:col-span-1 sm:block",
            )}
          >
            <div className="min-w-0">
              <dt className="text-[11.5px] font-semibold text-muted-foreground">
                {m.label}
              </dt>
              {index === 2 ? (
                <dd className="text-[11.5px] text-muted-foreground sm:hidden">
                  {m.caption}
                </dd>
              ) : null}
            </div>
            <dd
              className={cn(
                "mt-0.5 text-lg font-bold tabular-nums",
                m.tone === "negative" && "text-destructive",
                m.tone === "info" && "text-info",
                m.tone === "success" && "text-success",
              )}
            >
              {m.value}
            </dd>
            <dd
              className={cn(
                "mt-0.5 text-[11.5px] text-muted-foreground",
                index === 2 && "hidden sm:block",
              )}
            >
              {m.caption}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
