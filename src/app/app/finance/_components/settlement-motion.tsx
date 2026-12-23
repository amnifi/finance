import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * The opening card of a cycle page: its name, the dates and how far through
 * the cycle is, and the controls for moving between cycles. `aside` sits
 * beside the heading from `sm` up, e.g. the paid ring. `eyebrow` carries the
 * status chips and is shown under the heading.
 */
export function CycleHero({
  eyebrow,
  title,
  meta,
  actions,
  aside,
  footer,
}: {
  eyebrow: ReactNode;
  title: string;
  meta?: ReactNode;
  actions?: ReactNode;
  aside?: ReactNode;
  footer?: ReactNode;
}) {
  return (
    <section className="surface space-y-5 rounded-2xl p-4 sm:p-6">
      <div className="flex items-start gap-4 sm:gap-6">
        <div className="min-w-0 flex-1 space-y-2">
          <h1 className="text-2xl font-bold tracking-tight text-balance text-foreground sm:text-3xl">
            {title}
          </h1>
          <div className="flex min-w-0 flex-wrap items-center gap-2 text-xs font-medium text-muted-foreground">
            {eyebrow}
          </div>
          {meta ? (
            <div className="text-sm text-muted-foreground">{meta}</div>
          ) : null}
        </div>
        {aside}
      </div>
      {actions ? (
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      ) : null}
      {footer}
    </section>
  );
}

/**
 * How far through the cycle today is: a flat bar filled to the share of days
 * gone, with the start and the end named underneath.
 */
export function CycleTimeline({
  elapsed,
  start,
  end,
  caption,
}: {
  /** 0-1, how much of the cycle has gone. */
  elapsed: number;
  start: string;
  end: string;
  caption: string;
}) {
  const percent = Math.round(Math.min(1, Math.max(0, elapsed)) * 100);
  return (
    <div className="space-y-1.5">
      <div
        role="progressbar"
        aria-label="Cycle elapsed"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={caption}
        className="relative h-2 overflow-hidden rounded-full bg-accent"
      >
        <div
          className="h-full rounded-full bg-postbox"
          style={{ width: `${percent}%` }}
        />
      </div>
      <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground tabular-nums">
        <span className="truncate">{start}</span>
        <span className="shrink-0 font-medium text-foreground">{caption}</span>
        <span className="truncate text-right">{end}</span>
      </div>
    </div>
  );
}

// Every tone renders the same white sheet now, matching `Callout`; the
// names stay so callers need not change.
const CALLOUT_TONE = {
  emerald: "",
  amber: "",
  rose: "",
  violet: "",
} satisfies Record<string, string>;

/**
 * A call-out that wants doing now, such as the salary having arrived: a plain
 * card tinted in the tone's state colour.
 */
export function BeamCallout({
  children,
  tone = "emerald",
  className,
}: {
  children: ReactNode;
  tone?: keyof typeof CALLOUT_TONE;
  className?: string;
}) {
  return (
    <div className={cn("surface rounded-2xl", CALLOUT_TONE[tone], className)}>
      {children}
    </div>
  );
}

/** A plain list; kept so callers need not change. */
export function StaggerList({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
  stagger?: number;
}) {
  return <div className={cn("grid", className)}>{children}</div>;
}

/** One entry of a `StaggerList`. */
export function StaggerItem({
  children,
  className,
}: {
  index?: number;
  children: ReactNode;
  className?: string;
}) {
  return <div className={cn("min-w-0", className)}>{children}</div>;
}
