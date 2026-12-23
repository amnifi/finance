import { useId } from "react";
import type { Tone } from "@/components/brand/tone";
import { formatMoney } from "@/lib/finance/model";
import { cn } from "@/lib/utils";

/**
 * Small charts for the finance overview, drawn as SVG and CSS on the server:
 * nothing here needs the browser, so none of it ships JavaScript. Every
 * class is spelled out in full so Tailwind can see it at build time.
 */

/*
 * Tones resolve to the Postmark chart palette and state colours; the old
 * hue names stay as keys so callers keep working. Every class is spelled
 * out in full so Tailwind can see it at build time.
 */
export const toneStroke: Partial<Record<Tone, string>> = {
  violet: "stroke-chart-4",
  fuchsia: "stroke-chart-5",
  rose: "stroke-destructive",
  orange: "stroke-chart-2",
  amber: "stroke-chart-2",
  emerald: "stroke-chart-3",
  teal: "stroke-chart-4",
  sky: "stroke-chart-1",
  slate: "stroke-muted-foreground/50",
};

export const toneFill: Partial<Record<Tone, string>> = {
  violet: "bg-chart-4",
  fuchsia: "bg-chart-5",
  rose: "bg-destructive",
  orange: "bg-chart-2",
  amber: "bg-chart-2",
  emerald: "bg-chart-3",
  teal: "bg-chart-4",
  sky: "bg-chart-1",
  slate: "bg-muted-foreground/50",
};

const toneText: Partial<Record<Tone, string>> = {
  rose: "text-destructive",
  amber: "text-warning",
  emerald: "text-success",
  sky: "text-info",
  violet: "text-foreground",
};

/** A circle whose circumference is 100 user units, so dash lengths read as percent. */
const R = 15.9155;

/**
 * A ring filled to `percent`, with an optional tick at `marker` (also
 * 0-100), e.g. how far through the cycle you are against how much is spent.
 */
export function RingGauge({
  percent,
  tone,
  marker,
  label,
  size = "md",
  children,
  className,
}: {
  percent: number;
  tone: Tone;
  marker?: number;
  label: string;
  size?: "sm" | "md" | "lg";
  children?: React.ReactNode;
  className?: string;
}) {
  const value = Math.min(100, Math.max(0, percent));
  // A tick only part way round: at 0 or 100 it would sit on the ring's ends.
  const angle =
    marker !== undefined && marker > 0 && marker < 100
      ? (marker / 100) * 2 * Math.PI
      : null;
  return (
    <div
      role="img"
      aria-label={label}
      className={cn(
        "relative shrink-0",
        size === "sm" && "size-12",
        size === "md" && "size-20",
        size === "lg" && "size-28 sm:size-32",
        className,
      )}
    >
      <svg
        aria-hidden="true"
        viewBox="0 0 36 36"
        className="size-full -rotate-90"
      >
        <circle
          cx="18"
          cy="18"
          r={R}
          fill="none"
          className="stroke-muted"
          strokeWidth={size === "sm" ? 4 : 3.2}
        />
        {value > 0 ? (
          <circle
            cx="18"
            cy="18"
            r={R}
            fill="none"
            className={toneStroke[tone] ?? "stroke-primary"}
            strokeWidth={size === "sm" ? 4 : 3.2}
            strokeLinecap="round"
            strokeDasharray={`${value} ${100 - value}`}
          />
        ) : null}
        {angle !== null ? (
          <line
            x1={18 + 12.4 * Math.cos(angle)}
            y1={18 + 12.4 * Math.sin(angle)}
            x2={18 + 19.4 * Math.cos(angle)}
            y2={18 + 19.4 * Math.sin(angle)}
            className="stroke-foreground/60"
            strokeWidth="1"
            strokeLinecap="round"
          />
        ) : null}
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center leading-tight">
        {children}
      </div>
    </div>
  );
}

/** "▲ 12%" in red or green, depending on which way is good. */
export function DeltaPill({
  change,
  lowerIsBetter,
  className,
}: {
  /** current / previous - 1, null when there is nothing to compare. */
  change: number | null;
  lowerIsBetter: boolean;
  className?: string;
}) {
  if (change === null) return null;
  const percent = Math.round(change * 100);
  const good = lowerIsBetter ? percent <= 0 : percent >= 0;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-xs font-semibold tabular-nums",
        percent === 0
          ? "bg-muted text-muted-foreground"
          : good
            ? "bg-success/10 text-success"
            : "bg-destructive/10 text-destructive",
        className,
      )}
    >
      {percent === 0 ? "=" : percent > 0 ? "▲" : "▼"}{" "}
      {Math.abs(percent) > 999 ? "999%+" : `${Math.abs(percent)}%`}
    </span>
  );
}

/**
 * A change in rupees, for figures that can go negative (savings): a
 * percentage of a deficit flips its meaning, so the amount is shown instead.
 */
export function MoneyDeltaPill({
  change,
  lowerIsBetter,
  className,
}: {
  change: number;
  lowerIsBetter: boolean;
  className?: string;
}) {
  const rounded = Math.round(change);
  const good = lowerIsBetter ? rounded <= 0 : rounded >= 0;
  return (
    <span
      className={cn(
        "inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 text-xs font-semibold tabular-nums",
        rounded === 0
          ? "bg-muted text-muted-foreground"
          : good
            ? "bg-success/10 text-success"
            : "bg-destructive/10 text-destructive",
        className,
      )}
    >
      {rounded === 0 ? "=" : rounded > 0 ? "▲" : "▼"}{" "}
      {formatMoney(Math.abs(rounded))}
    </span>
  );
}

export type Segment = {
  key: string;
  label: string;
  value: number;
  tone: Tone;
  /** Shown in the legend beside the share, e.g. a change against last cycle. */
  note?: React.ReactNode;
};

/** Parts of a whole as a ring, with the total in the middle and a legend beside it. */
export function DonutChart({
  segments,
  title,
  centerLabel,
}: {
  segments: Segment[];
  title: string;
  centerLabel: string;
}) {
  // A category whose refunds outweigh its spending has no share of the whole.
  const shown = segments.filter((s) => s.value > 0);
  const total = shown.reduce((sum, s) => sum + s.value, 0);
  let offset = 0;
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-center">
      <div
        role="img"
        aria-label={`${title}: ${shown.map((s) => `${s.label} ${formatMoney(s.value)}`).join(", ")}`}
        className="relative size-36 shrink-0"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 36 36"
          className="size-full -rotate-90"
        >
          <circle
            cx="18"
            cy="18"
            r={R}
            fill="none"
            className="stroke-muted"
            strokeWidth="4.5"
          />
          {total > 0
            ? shown.map((s) => {
                const share = (s.value / total) * 100;
                // A hairline gap between slices, unless a slice is too thin to spare one.
                const gap = shown.length > 1 && share > 2 ? 0.8 : 0;
                const dash = `${Math.max(0, share - gap)} ${100 - share + gap}`;
                const circle = (
                  <circle
                    key={s.key}
                    cx="18"
                    cy="18"
                    r={R}
                    fill="none"
                    className={toneStroke[s.tone]}
                    strokeWidth="4.5"
                    strokeDasharray={dash}
                    strokeDashoffset={-offset}
                  >
                    <title>{`${s.label}: ${formatMoney(s.value)}`}</title>
                  </circle>
                );
                offset += share;
                return circle;
              })
            : null}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center leading-tight">
          <span className="text-xs text-muted-foreground">{centerLabel}</span>
          <span className="text-sm font-semibold tabular-nums">
            {formatMoney(total)}
          </span>
        </div>
      </div>
      <ul className="w-full min-w-0 flex-1 space-y-2">
        {shown.map((s) => {
          const share = total > 0 ? Math.round((s.value / total) * 100) : 0;
          return (
            <li key={s.key} className="flex items-center gap-2 text-sm">
              <span
                aria-hidden="true"
                className={cn(
                  "size-2.5 shrink-0 rounded-full",
                  toneFill[s.tone],
                )}
              />
              <span className="min-w-0 flex-1 truncate">{s.label}</span>
              {s.note}
              <span className="w-9 text-right text-xs text-muted-foreground tabular-nums">
                {share}%
              </span>
              <span className="text-right font-semibold tabular-nums">
                {formatMoney(s.value)}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** One bar split into parts, with a legend under it. */
export function StackedBar({
  segments,
  title,
  className,
}: {
  segments: Segment[];
  title: string;
  className?: string;
}) {
  const shown = segments.filter((s) => s.value > 0);
  const total = shown.reduce((sum, s) => sum + s.value, 0);
  if (total <= 0) return null;
  return (
    <div className={cn("space-y-2.5", className)}>
      <div
        role="img"
        aria-label={`${title}: ${shown.map((s) => `${s.label} ${formatMoney(s.value)}`).join(", ")}`}
        className="flex h-3 gap-0.5 overflow-hidden rounded-full bg-muted"
      >
        {shown.map((s) => (
          <div
            key={s.key}
            title={`${s.label}: ${formatMoney(s.value)}`}
            className={cn(
              "h-full first:rounded-l-full last:rounded-r-full",
              toneFill[s.tone],
            )}
            style={{ width: `${(s.value / total) * 100}%` }}
          />
        ))}
      </div>
      <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs">
        {shown.map((s) => (
          <li key={s.key} className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={cn("size-2 rounded-full", toneFill[s.tone])}
            />
            <span className="text-muted-foreground">{s.label}</span>
            <span className="font-medium tabular-nums">
              {formatMoney(s.value)}
            </span>
            <span className="text-muted-foreground tabular-nums">
              · {Math.round((s.value / total) * 100)}%
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** A labelled horizontal bar, scaled against `max`. */
export function MeterRow({
  label,
  value,
  max,
  tone,
  detail,
}: {
  label: React.ReactNode;
  value: number;
  max: number;
  tone: Tone;
  detail?: React.ReactNode;
}) {
  const width = max > 0 ? Math.max(value > 0 ? 2 : 0, (value / max) * 100) : 0;
  return (
    <div className="space-y-1.5">
      <p className="flex items-baseline justify-between gap-3 text-sm">
        <span className="min-w-0 truncate font-medium">{label}</span>
        <span className="shrink-0 font-semibold tabular-nums">
          {formatMoney(value)}
        </span>
      </p>
      <div className="h-2 overflow-hidden rounded-full bg-muted">
        <div
          className={cn("h-full rounded-full", toneFill[tone])}
          style={{ width: `${Math.min(100, width)}%` }}
        />
      </div>
      {detail ? (
        <p className="text-pretty text-xs text-muted-foreground">{detail}</p>
      ) : null}
    </div>
  );
}

/**
 * The cycle's spending so far as a running total, against the even pace that
 * would land exactly on the budget, with the current rate carried on to the
 * cycle's end. Daily spends sit under it as columns.
 */
export function PaceChart({
  daily,
  dayLabels,
  today,
  planned,
  closed = false,
}: {
  /** Spending per day of the cycle, the whole cycle long; future days 0. */
  daily: number[];
  /** A short label per day, e.g. "3 Oct". */
  dayLabels: string[];
  /** Index of today in `daily`. */
  today: number;
  /** The budget, or null without one. */
  planned: number | null;
  /** The cycle is over: there is no rate to carry on. */
  closed?: boolean;
}) {
  const length = daily.length;
  const running: number[] = [];
  let sum = 0;
  for (let i = 0; i <= today; i++) {
    sum += daily[i] ?? 0;
    running.push(sum);
  }
  const spent = sum;
  const perDay = spent / Math.max(1, today + 1);
  const projected = closed ? spent : Math.round(perDay * length);
  const top = Math.max(planned ?? 0, projected, spent, 1) * 1.08;
  // Refunds can take a day, or the running total, below zero.
  const floor = Math.min(0, ...running, projected) * 1.08;
  const past = daily.slice(0, today + 1);
  const peak = Math.max(0, ...past);
  const biggest = peak > 0 ? past.indexOf(peak) : -1;

  const W = 100;
  const H = 50;
  const x = (i: number) => (i / length) * W;
  const y = (v: number) => H - ((v - floor) / (top - floor)) * H;
  const zero = y(0);
  const points = [`0,${zero}`, ...running.map((v, i) => `${x(i + 1)},${y(v)}`)];
  const line = points.join(" ");
  const area = `${line} ${x(today + 1)},${zero}`;
  const over = planned !== null && projected > planned;
  const tone: Tone = planned === null ? "amber" : over ? "rose" : "emerald";

  return (
    <figure className="space-y-4">
      <figcaption className="grid grid-cols-3 gap-2 text-xs">
        <div>
          <p className="text-muted-foreground">{closed ? "Spent" : "So far"}</p>
          <p className="text-sm font-semibold tabular-nums sm:text-base">
            {formatMoney(spent)}
          </p>
        </div>
        <div>
          <p className="text-muted-foreground">Average a day</p>
          <p className="text-sm font-semibold tabular-nums sm:text-base">
            {formatMoney(Math.round(perDay))}
          </p>
        </div>
        <div>
          <p className="text-muted-foreground">
            {closed ? "Biggest day" : "At this rate"}
          </p>
          <p
            className={cn(
              "text-sm font-semibold tabular-nums sm:text-base",
              !closed && toneText[tone],
            )}
          >
            {formatMoney(closed ? peak : projected)}
          </p>
        </div>
      </figcaption>

      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          role="img"
          aria-label={`Spent ${formatMoney(spent)} in ${today + 1} days; at this rate ${formatMoney(projected)} by the cycle's end${planned !== null ? ` against a ${formatMoney(planned)} budget` : ""}.`}
          className="h-40 w-full overflow-visible sm:h-48"
        >
          {[0.25, 0.5, 0.75].map((f) => (
            <line
              key={f}
              x1="0"
              x2={W}
              y1={H * f}
              y2={H * f}
              className="stroke-border"
              strokeWidth="1"
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {planned !== null ? (
            <>
              <line
                x1="0"
                x2={W}
                y1={y(planned)}
                y2={y(planned)}
                className="stroke-chart-1"
                strokeWidth="1.5"
                strokeDasharray="4 3"
                vectorEffect="non-scaling-stroke"
              />
              <line
                x1="0"
                y1={zero}
                x2={W}
                y2={y(planned)}
                className="stroke-muted-foreground/50"
                strokeWidth="1.25"
                strokeDasharray="2 3"
                vectorEffect="non-scaling-stroke"
              />
            </>
          ) : null}
          <polygon
            points={area}
            className={over ? "fill-destructive/10" : "fill-chart-2/10"}
          />
          <polyline
            points={line}
            fill="none"
            className={over ? "stroke-destructive" : "stroke-chart-2"}
            strokeWidth="2.25"
            strokeLinejoin="round"
            vectorEffect="non-scaling-stroke"
          />
          {!closed && today + 1 < length ? (
            <line
              x1={x(today + 1)}
              y1={y(spent)}
              x2={W}
              y2={y(projected)}
              className={over ? "stroke-destructive/70" : "stroke-chart-2/70"}
              strokeWidth="1.5"
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          <line
            x1={x(today + 1)}
            x2={x(today + 1)}
            y1="0"
            y2={H}
            className="stroke-foreground/30"
            strokeWidth="1"
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        {/* The point for today, drawn in HTML so it stays round when the SVG stretches. */}
        <span
          aria-hidden="true"
          className={cn(
            "absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-background",
            over ? "bg-destructive" : "bg-chart-2",
          )}
          style={{
            left: `${(x(today + 1) / W) * 100}%`,
            top: `${(y(spent) / H) * 100}%`,
          }}
        />
        {planned !== null ? (
          <span
            className="absolute right-0 -translate-y-full pb-0.5 text-xs font-medium text-chart-1 tabular-nums"
            style={{ top: `${(y(planned) / H) * 100}%` }}
          >
            Budget {formatMoney(planned)}
          </span>
        ) : null}
      </div>

      <div
        role="img"
        aria-label={
          biggest >= 0
            ? `Biggest day: ${dayLabels[biggest]}, ${formatMoney(peak)}`
            : "No spending yet"
        }
        className="flex h-12 items-end gap-px border-b border-border"
      >
        {daily.map((value, i) => (
          <div
            key={dayLabels[i] ?? i}
            title={
              i <= today
                ? `${dayLabels[i]}: ${formatMoney(value)}`
                : dayLabels[i]
            }
            className="flex h-full flex-1 items-end"
          >
            <div
              className={cn(
                "w-full rounded-t-[2px]",
                i > today
                  ? "bg-muted"
                  : i === today
                    ? over
                      ? "bg-destructive"
                      : "bg-chart-2"
                    : i === biggest
                      ? "bg-chart-2/80"
                      : "bg-chart-2/40",
              )}
              style={{
                height:
                  i > today
                    ? "2px"
                    : `${value > 0 ? Math.max(4, (value / peak) * 100) : 0}%`,
              }}
            />
          </div>
        ))}
      </div>
      <div
        aria-hidden="true"
        className="flex justify-between text-xs text-muted-foreground"
      >
        <span>{dayLabels[0]}</span>
        <span>{dayLabels.at(-1)}</span>
      </div>

      <ul className="flex flex-wrap gap-x-4 gap-y-1.5 text-xs text-muted-foreground">
        <li className="flex items-center gap-1.5">
          <span
            aria-hidden="true"
            className={cn(
              "h-0.5 w-4 rounded",
              over ? "bg-destructive" : "bg-chart-2",
            )}
          />
          {closed ? "Spent" : "Spent so far"}
        </li>
        {closed ? null : (
          <li className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={cn(
                "h-0 w-4 border-t-2 border-dashed",
                over ? "border-destructive/70" : "border-chart-2/70",
              )}
            />
            At this rate
          </li>
        )}
        {planned !== null ? (
          <>
            <li className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-0 w-4 border-t-2 border-dotted border-muted-foreground/60"
              />
              Even pace
            </li>
            <li className="flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-0 w-4 border-t-2 border-dashed border-chart-1"
              />
              Budget
            </li>
          </>
        ) : null}
      </ul>
    </figure>
  );
}

/**
 * One ring per part, outermost largest, each filled against the largest:
 * a radial bar chart, for comparing a few amounts side by side.
 */
export function RadialBars({
  segments,
  title,
  centerLabel,
}: {
  segments: Segment[];
  title: string;
  centerLabel: string;
}) {
  const shown = segments
    .filter((s) => s.value > 0)
    .sort((a, b) => b.value - a.value);
  const total = shown.reduce((sum, s) => sum + s.value, 0);
  const max = Math.max(1, ...shown.map((s) => s.value));
  // Rings step inwards; more than fit leave the centre too small to read.
  const step = shown.length > 4 ? 6.5 : 8;
  const width = step - 2;
  return (
    <div className="flex flex-col items-center gap-4 sm:flex-row sm:items-center">
      <div
        role="img"
        aria-label={`${title}: ${shown.map((s) => `${s.label} ${formatMoney(s.value)}`).join(", ")}`}
        className="relative size-40 shrink-0"
      >
        <svg
          aria-hidden="true"
          viewBox="0 0 100 100"
          className="size-full -rotate-90"
        >
          {shown.map((s, i) => {
            const r = 47 - width / 2 - i * step;
            return (
              <g key={s.key}>
                <circle
                  cx="50"
                  cy="50"
                  r={r}
                  fill="none"
                  className="stroke-muted"
                  strokeWidth={width}
                />
                <circle
                  cx="50"
                  cy="50"
                  r={r}
                  fill="none"
                  pathLength={100}
                  className={toneStroke[s.tone]}
                  strokeWidth={width}
                  strokeLinecap="round"
                  strokeDasharray={`${Math.max(1, (s.value / max) * 75)} 100`}
                >
                  <title>{`${s.label}: ${formatMoney(s.value)}`}</title>
                </circle>
              </g>
            );
          })}
        </svg>
        {shown.length <= 4 ? (
          <div className="absolute inset-0 flex flex-col items-center justify-center text-center leading-tight">
            <span className="text-xs text-muted-foreground">{centerLabel}</span>
            <span className="text-xs font-semibold tabular-nums">
              {formatMoney(total)}
            </span>
          </div>
        ) : null}
      </div>
      <ul className="w-full min-w-0 flex-1 space-y-2">
        {shown.map((s) => {
          const share = total > 0 ? Math.round((s.value / total) * 100) : 0;
          return (
            <li key={s.key} className="flex items-center gap-2 text-sm">
              <span
                aria-hidden="true"
                className={cn(
                  "size-2.5 shrink-0 rounded-full",
                  toneFill[s.tone],
                )}
              />
              <span className="min-w-0 flex-1 truncate">{s.label}</span>
              <span className="w-9 text-right text-xs text-muted-foreground tabular-nums">
                {share}%
              </span>
              <span className="text-right font-semibold tabular-nums">
                {formatMoney(s.value)}
              </span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** A violet area trend that fills its parent's height; draws nothing for a flat or empty series. */
export function Sparkline({
  values,
  label,
  showEndDot = true,
  className,
}: {
  values: number[];
  label: string;
  showEndDot?: boolean;
  className?: string;
}) {
  const gradientId = useId();
  if (values.length < 2 || values.every((v) => v === values[0])) return null;
  const W = 100;
  const H = 30;
  // From zero (or the lowest value, if lower) to a fifth above the peak,
  // so the line never presses against the top edge.
  const min = Math.min(0, ...values);
  const max = Math.max(...values);
  const top = max + (max - min) * 0.2;
  const span = top - min || 1;
  const pts = values.map((v, i) => ({
    x: (i / (values.length - 1)) * W,
    y: H - 2 - ((v - min) / span) * (H - 5),
  }));
  const line = monotonePath(pts);
  const area = `${line} L${W},${H - 1} L0,${H - 1} Z`;
  const last = pts.at(-1);
  return (
    <div
      className={cn("relative h-full w-full", showEndDot && "pr-1", className)}
    >
      <svg
        role="img"
        aria-label={label}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="h-full w-full overflow-visible"
      >
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="var(--chart-1)" stopOpacity="0.22" />
            <stop offset="1" stopColor="var(--chart-1)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <line
          x1="0"
          x2={W}
          y1={H - 1}
          y2={H - 1}
          className="stroke-border/80"
          strokeWidth="1"
          strokeDasharray="2 2"
          vectorEffect="non-scaling-stroke"
        />
        <path d={area} fill={`url(#${gradientId})`} />
        <path
          d={line}
          fill="none"
          stroke="var(--chart-1)"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
      {showEndDot && last ? (
        <span
          aria-hidden="true"
          className="absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-chart-1 ring-2 ring-card"
          style={{
            left: "calc(100% - 0.25rem)",
            top: `${(last.y / H) * 100}%`,
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * A smooth path through the points that never overshoots them (monotone
 * cubic, Fritsch–Carlson), so a running total never appears to dip.
 */
function monotonePath(pts: { x: number; y: number }[]): string {
  const n = pts.length;
  if (n < 2) return "";
  const dx: number[] = [];
  const slope: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    dx.push(pts[i + 1].x - pts[i].x);
    slope.push((pts[i + 1].y - pts[i].y) / (dx[i] || 1));
  }
  const m: number[] = [slope[0]];
  for (let i = 1; i < n - 1; i++) {
    m.push(slope[i - 1] * slope[i] <= 0 ? 0 : (slope[i - 1] + slope[i]) / 2);
  }
  m.push(slope[n - 2]);
  for (let i = 0; i < n - 1; i++) {
    if (slope[i] === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i] / slope[i];
    const b = m[i + 1] / slope[i];
    const h = a * a + b * b;
    if (h > 9) {
      const t = 3 / Math.sqrt(h);
      m[i] = t * a * slope[i];
      m[i + 1] = t * b * slope[i];
    }
  }
  let d = `M${pts[0].x},${pts[0].y}`;
  for (let i = 0; i < n - 1; i++) {
    const h = dx[i] / 3;
    d += ` C${pts[i].x + h},${pts[i].y + m[i] * h} ${pts[i + 1].x - h},${pts[i + 1].y - m[i + 1] * h} ${pts[i + 1].x},${pts[i + 1].y}`;
  }
  return d;
}
