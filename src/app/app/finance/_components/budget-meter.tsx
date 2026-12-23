import type { BudgetPace } from "@/lib/finance/budget";
import { formatMoney } from "@/lib/finance/model";
import { cn } from "@/lib/utils";

export const PACE_LABEL: Record<BudgetPace, string> = {
  ok: "On track",
  ahead: "Spending fast",
  over: "Over budget",
  unplanned: "No amount",
};

const BAR: Record<BudgetPace, string> = {
  ok: "bg-success",
  ahead: "bg-warning",
  over: "bg-destructive",
  unplanned: "bg-muted-foreground/50",
};

const TEXT: Record<BudgetPace, string> = {
  ok: "text-success",
  ahead: "text-warning",
  over: "text-destructive",
  unplanned: "text-muted-foreground",
};

/**
 * How much of a plan is spent, as a bar with a tick where the cycle is up to:
 * a bar past the tick is spending faster than the month is passing.
 */
export function BudgetMeter({
  planned,
  spent,
  pace,
  elapsed,
  label,
  className,
}: {
  planned: number;
  spent: number;
  pace: BudgetPace;
  /** 0-1, how much of the cycle has gone. */
  elapsed: number;
  label?: string;
  className?: string;
}) {
  const percent = planned > 0 ? Math.min(100, (spent / planned) * 100) : 0;
  const left = planned - spent;
  return (
    <div className={cn("space-y-1", className)}>
      <div
        role="img"
        aria-label={`${label ? `${label}: ` : ""}${formatMoney(Math.max(0, spent))} spent of ${formatMoney(planned)}`}
        className="relative h-2 overflow-hidden rounded-full bg-muted"
      >
        <div
          className={cn("h-full rounded-full", BAR[pace])}
          style={{ width: `${percent}%` }}
        />
        {elapsed > 0 && elapsed < 1 ? (
          <span
            aria-hidden="true"
            className="absolute inset-y-0 w-0.5 bg-foreground/50"
            style={{ left: `${elapsed * 100}%` }}
          />
        ) : null}
      </div>
      <p className="flex flex-wrap justify-between gap-x-3 text-xs tabular-nums">
        <span className="text-muted-foreground">
          {formatMoney(Math.max(0, spent))} of {formatMoney(planned)}
        </span>
        <span className={cn("font-medium", TEXT[pace])}>
          {pace === "unplanned"
            ? PACE_LABEL.unplanned
            : left >= 0
              ? `${formatMoney(left)} left`
              : `${formatMoney(-left)} over`}
        </span>
      </p>
    </div>
  );
}
