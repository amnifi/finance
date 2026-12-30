"use client";

import {
  AlertTriangle,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  CreditCard,
  Info,
  Landmark,
  Lightbulb,
  Sparkles,
  XCircle,
} from "lucide-react";
import { motion, useReducedMotion } from "motion/react";
import { type ReactNode, useState } from "react";
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  Line,
  LineChart,
  Pie,
  PieChart,
  XAxis,
  YAxis,
} from "recharts";
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from "@/components/ui/chart";
import {
  type AssistantBlock,
  parseAssistantBlock,
  type ValueFormat,
} from "@/lib/finance/assistant-blocks";
import { cn } from "@/lib/utils";

/**
 * Rich blocks in an assistant reply. The model writes a fenced block such
 * as ```ui-chart with JSON inside (the shapes are in
 * lib/finance/assistant-blocks.ts); the reply's Markdown hands each one
 * here. A block that doesn't parse stays a plain code block, so a bad
 * answer shows its working rather than nothing.
 *
 * `animate` is true only for a reply that just arrived: reopening a chat
 * shows every block settled, without replaying its entrance.
 */
export function assistantBlockRenderer(animate: boolean) {
  return (lang: string, source: string): ReactNode | null => {
    const block = parseAssistantBlock(lang, source);
    return block ? (
      <AssistantBlockView block={block} animate={animate} />
    ) : null;
  };
}

function AssistantBlockView({
  block,
  animate,
}: {
  block: AssistantBlock;
  animate: boolean;
}) {
  switch (block.kind) {
    case "stats":
      return <StatsBlock block={block} />;
    case "chart":
      return <ChartBlock block={block} animate={animate} />;
    case "progress":
      return <ProgressBlock block={block} animate={animate} />;
    case "list":
      return <ListBlock block={block} />;
    case "card":
      return <CardBlock block={block} />;
    case "board":
      return <BoardBlock block={block} />;
    case "gauge":
      return <GaugeBlock block={block} />;
    case "cards":
      return <CardsBlock block={block} />;
    case "callout":
      return <CalloutBlock block={block} />;
    case "headline":
      return <HeadlineBlock block={block} />;
  }
}

const INR_FULL = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 2,
});
const INR_ROUND = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  maximumFractionDigits: 0,
});
const INR_COMPACT = new Intl.NumberFormat("en-IN", {
  style: "currency",
  currency: "INR",
  notation: "compact",
  maximumFractionDigits: 1,
});
const NUMBER = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const NUMBER_COMPACT = new Intl.NumberFormat("en-IN", {
  notation: "compact",
  maximumFractionDigits: 1,
});

function formatValue(value: number, format: ValueFormat): string {
  if (format === "inr")
    return (Number.isInteger(value) ? INR_ROUND : INR_FULL).format(value);
  if (format === "percent") return `${NUMBER.format(value)}%`;
  return NUMBER.format(value);
}

function formatTick(value: number, format: ValueFormat): string {
  if (format === "inr") return INR_COMPACT.format(value);
  if (format === "percent") return `${NUMBER_COMPACT.format(value)}%`;
  return NUMBER_COMPACT.format(value);
}

function BlockTitle({ children }: { children?: string }) {
  return children ? (
    <p className="mb-2 text-xs font-medium text-muted-foreground text-pretty">
      {children}
    </p>
  ) : null;
}

function StatTile({
  item,
}: {
  item: Extract<AssistantBlock, { kind: "stats" }>["items"][number];
}) {
  const format = item.format ?? "inr";
  const change = item.change;
  return (
    <div className="rounded-xl bg-muted/50 p-3">
      <p className="text-xs text-muted-foreground text-pretty">{item.label}</p>
      <p className="text-xl font-bold tabular-nums">
        {formatValue(item.value, format)}
      </p>
      {change !== undefined ? (
        <p
          className={cn(
            "text-xs tabular-nums",
            change > 0 && "text-success",
            change < 0 && "text-destructive",
            change === 0 && "text-muted-foreground",
          )}
        >
          {change > 0 ? "+" : ""}
          {item.changeAsPercent
            ? `${NUMBER.format(change)}%`
            : formatValue(change, format)}
          {item.changeLabel ? ` ${item.changeLabel}` : ""}
        </p>
      ) : null}
    </div>
  );
}

function StatsBlock({
  block,
}: {
  block: Extract<AssistantBlock, { kind: "stats" }>;
}) {
  return (
    <div className="my-3">
      <BlockTitle>{block.title}</BlockTitle>
      <div
        className={cn(
          "grid grid-cols-2 gap-2",
          block.items.length >= 3 && "sm:grid-cols-3",
        )}
      >
        {block.items.map((item) => (
          <StatTile key={item.label} item={item} />
        ))}
      </div>
    </div>
  );
}

const PALETTE = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
];
const OTHER_COLOR = "var(--muted-foreground)";
/** Slices past this many fold into "Other": six colours stay told apart. */
const MAX_SLICES = 6;

export function ChartBlock({
  block,
  animate,
}: {
  block: Extract<AssistantBlock, { kind: "chart" }>;
  animate: boolean;
}) {
  const format = block.format ?? "inr";
  // Series are keyed s0, s1… inside the chart: a model-supplied name never
  // becomes a CSS variable or an object key Recharts reads specially.
  const series = block.series.map((name, index) => ({
    key: `s${index}`,
    name,
    color: PALETTE[index % PALETTE.length],
  }));
  const config: ChartConfig = Object.fromEntries(
    series.map((s) => [s.key, { label: s.name, color: s.color }]),
  );
  const rows = block.data.map((row) => ({
    label: row.label,
    ...Object.fromEntries(series.map((s) => [s.key, row.values[s.name] ?? 0])),
  }));
  const tooltip = (
    <ChartTooltip
      cursor={block.type === "bar" || block.type === "hbar" ? undefined : false}
      content={
        <ChartTooltipContent
          formatter={(value, name, item) => (
            <div className="flex w-full items-center gap-2">
              <span
                className="size-2.5 shrink-0 rounded-[2px]"
                style={{ background: item.payload?.fill ?? item.color }}
              />
              <span className="text-muted-foreground">
                {config[String(name)]?.label ?? name}
              </span>
              <span className="ml-auto font-mono font-medium tabular-nums">
                {formatValue(Number(value), format)}
              </span>
            </div>
          )}
        />
      }
    />
  );
  const yAxis = (
    <YAxis
      width={52}
      tickLine={false}
      axisLine={false}
      tickFormatter={(v: number) => formatTick(v, format)}
    />
  );
  const xAxis = (
    <XAxis
      dataKey="label"
      tickLine={false}
      axisLine={false}
      tickMargin={8}
      minTickGap={12}
    />
  );

  if (block.type === "pie" || block.type === "donut") {
    return <PieBlock block={block} animate={animate} format={format} />;
  }

  return (
    <figure className="my-3 rounded-xl border border-border bg-card p-3">
      <BlockTitle>{block.title}</BlockTitle>
      <ChartContainer config={config} className="aspect-auto h-56 w-full">
        {block.type === "line" ? (
          <LineChart data={rows} margin={{ left: 0, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} />
            {xAxis}
            {yAxis}
            {tooltip}
            {series.map((s) => (
              <Line
                key={s.key}
                dataKey={s.key}
                name={s.key}
                type="monotone"
                stroke={`var(--color-${s.key})`}
                strokeWidth={2}
                dot={rows.length <= 12}
                isAnimationActive={animate}
              />
            ))}
          </LineChart>
        ) : block.type === "area" ? (
          <AreaChart data={rows} margin={{ left: 0, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} />
            {xAxis}
            {yAxis}
            {tooltip}
            {series.map((s) => (
              <Area
                key={s.key}
                dataKey={s.key}
                name={s.key}
                type="monotone"
                stroke={`var(--color-${s.key})`}
                fill={`var(--color-${s.key})`}
                fillOpacity={0.18}
                strokeWidth={2}
                stackId={block.stacked ? "a" : undefined}
                isAnimationActive={animate}
              />
            ))}
          </AreaChart>
        ) : block.type === "hbar" ? (
          <BarChart
            data={rows}
            layout="vertical"
            margin={{ left: 0, right: 8 }}
          >
            <CartesianGrid horizontal={false} />
            <XAxis
              type="number"
              tickLine={false}
              axisLine={false}
              tickFormatter={(v: number) => formatTick(v, format)}
            />
            <YAxis
              type="category"
              dataKey="label"
              width={96}
              tickLine={false}
              axisLine={false}
            />
            {tooltip}
            {series.map((s) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                name={s.key}
                fill={`var(--color-${s.key})`}
                radius={4}
                stackId={block.stacked ? "a" : undefined}
                isAnimationActive={animate}
              />
            ))}
          </BarChart>
        ) : (
          <BarChart data={rows} margin={{ left: 0, right: 8, top: 8 }}>
            <CartesianGrid vertical={false} />
            {xAxis}
            {yAxis}
            {tooltip}
            {series.map((s) => (
              <Bar
                key={s.key}
                dataKey={s.key}
                name={s.key}
                fill={`var(--color-${s.key})`}
                radius={[4, 4, 0, 0]}
                stackId={block.stacked ? "a" : undefined}
                isAnimationActive={animate}
              />
            ))}
          </BarChart>
        )}
      </ChartContainer>
      {series.length > 1 ? (
        <figcaption className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {series.map((s) => (
            <span key={s.key} className="inline-flex items-center gap-1.5">
              <span
                className="size-2.5 rounded-[2px]"
                style={{ background: s.color }}
              />
              {s.name}
            </span>
          ))}
        </figcaption>
      ) : null}
    </figure>
  );
}

function PieBlock({
  block,
  animate,
  format,
}: {
  block: Extract<AssistantBlock, { kind: "chart" }>;
  animate: boolean;
  format: ValueFormat;
}) {
  const name = block.series[0];
  const all = block.data
    .map((row) => ({ label: row.label, value: row.values[name] ?? 0 }))
    .filter((row) => row.value > 0)
    .sort((a, b) => b.value - a.value);
  const head = all.length > MAX_SLICES ? all.slice(0, MAX_SLICES - 1) : all;
  const rest = all.slice(head.length).reduce((sum, row) => sum + row.value, 0);
  const slices = [
    ...head.map((row, index) => ({
      ...row,
      fill: PALETTE[index % PALETTE.length],
    })),
    ...(rest > 0 ? [{ label: "Other", value: rest, fill: OTHER_COLOR }] : []),
  ];
  const total = slices.reduce((sum, row) => sum + row.value, 0);
  const config: ChartConfig = { value: { label: name } };

  return (
    <figure className="my-3 rounded-xl border border-border bg-card p-3">
      <BlockTitle>{block.title}</BlockTitle>
      <div className="grid items-center gap-3 sm:grid-cols-[12rem_minmax(0,1fr)]">
        <div className="relative mx-auto size-48">
          <ChartContainer config={config} className="aspect-square size-48">
            <PieChart>
              <ChartTooltip
                content={
                  <ChartTooltipContent
                    hideLabel
                    formatter={(value, _name, item) => (
                      <div className="flex w-full items-center gap-2">
                        <span
                          className="size-2.5 shrink-0 rounded-[2px]"
                          style={{ background: item.payload?.fill }}
                        />
                        <span className="text-muted-foreground">
                          {item.payload?.label}
                        </span>
                        <span className="ml-auto font-mono font-medium tabular-nums">
                          {formatValue(Number(value), format)}
                        </span>
                      </div>
                    )}
                  />
                }
              />
              <Pie
                data={slices}
                dataKey="value"
                nameKey="label"
                innerRadius={block.type === "donut" ? 56 : 0}
                outerRadius={88}
                paddingAngle={block.type === "donut" ? 2 : 0}
                stroke="var(--card)"
                strokeWidth={2}
                isAnimationActive={animate}
              />
            </PieChart>
          </ChartContainer>
          {block.type === "donut" ? (
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-xs text-muted-foreground">Total</span>
              <span className="text-sm font-semibold tabular-nums">
                {formatTick(total, format)}
              </span>
            </div>
          ) : null}
        </div>
        <ul className="grid gap-1.5 text-xs">
          {slices.map((slice) => (
            <li key={slice.label} className="flex items-center gap-2">
              <span
                className="size-2.5 shrink-0 rounded-[2px]"
                style={{ background: slice.fill }}
              />
              <span className="min-w-0 flex-1 truncate">{slice.label}</span>
              <span className="font-medium tabular-nums">
                {formatValue(slice.value, format)}
              </span>
              <span className="w-10 text-right text-muted-foreground tabular-nums">
                {total > 0 ? Math.round((slice.value / total) * 100) : 0}%
              </span>
            </li>
          ))}
        </ul>
      </div>
    </figure>
  );
}

function ProgressBlock({
  block,
  animate,
}: {
  block: Extract<AssistantBlock, { kind: "progress" }>;
  animate: boolean;
}) {
  const reduce = useReducedMotion();
  const format = block.format ?? "inr";
  return (
    <div className="my-3 rounded-xl border border-border bg-card p-3">
      <BlockTitle>{block.title}</BlockTitle>
      <ul className="grid gap-3">
        {block.items.map((item, index) => {
          const ratio = item.max > 0 ? item.value / item.max : 0;
          const over = ratio > 1;
          const width = `${Math.min(100, Math.max(0, ratio * 100))}%`;
          return (
            <li key={item.label} className="grid gap-1">
              <div className="flex items-baseline justify-between gap-2 text-xs">
                <span className="min-w-0 truncate font-medium">
                  {item.label}
                </span>
                <span
                  className={cn(
                    "shrink-0 tabular-nums text-muted-foreground",
                    over && "text-destructive",
                  )}
                >
                  {formatValue(item.value, format)}
                  {" of "}
                  {formatValue(item.max, format)}
                </span>
              </div>
              <div
                className="h-2 overflow-hidden rounded-full bg-muted"
                // The figures beside it already say this in text.
                aria-hidden
              >
                <motion.div
                  className={cn(
                    "h-full rounded-full",
                    over
                      ? "bg-destructive"
                      : ratio > 0.85
                        ? "bg-warning"
                        : "bg-postbox",
                  )}
                  initial={animate && !reduce ? { width: 0 } : false}
                  animate={{ width }}
                  transition={{
                    duration: 0.8,
                    ease: [0.2, 0, 0, 1],
                    delay: index * 0.08,
                  }}
                />
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function ListBlock({
  block,
}: {
  block: Extract<AssistantBlock, { kind: "list" }>;
}) {
  const format = block.format ?? "inr";
  return (
    <div className="my-3">
      <BlockTitle>{block.title}</BlockTitle>
      <ul className="divide-y divide-border rounded-xl bg-muted/50">
        {block.items.map((item, index) => (
          <li
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id and never reorder
            key={index}
            className="flex items-center gap-3 px-3 py-2"
          >
            <div className="min-w-0 flex-1">
              <p className="truncate font-medium">{item.title}</p>
              {item.subtitle || item.date ? (
                <p className="truncate text-xs text-muted-foreground">
                  {[item.date, item.subtitle].filter(Boolean).join(" · ")}
                </p>
              ) : null}
            </div>
            {item.amount !== undefined ? (
              <span
                className={cn(
                  "shrink-0 font-semibold tabular-nums",
                  item.tone === "positive" && "text-success",
                  item.tone === "negative" && "text-destructive",
                )}
              >
                {formatValue(item.amount, format)}
              </span>
            ) : null}
          </li>
        ))}
      </ul>
    </div>
  );
}

const CALLOUT = {
  info: { icon: Info, className: "border-info/40 bg-info/10 text-info" },
  success: {
    icon: CheckCircle2,
    className: "border-success/40 bg-success/10 text-success",
  },
  warning: {
    icon: AlertTriangle,
    className: "border-warning/40 bg-warning/10 text-warning",
  },
  danger: {
    icon: XCircle,
    className: "border-destructive/40 bg-destructive/10 text-destructive",
  },
} as const;

function CalloutBlock({
  block,
}: {
  block: Extract<AssistantBlock, { kind: "callout" }>;
}) {
  if (block.tone === "insight") {
    return (
      <div className="my-3 flex gap-2.5 rounded-xl bg-muted/50 p-3">
        <Sparkles className="mt-0.5 size-4 shrink-0 text-primary" />
        <div className="min-w-0 text-sm">
          {block.title ? <p className="font-semibold">{block.title}</p> : null}
          <p className="text-muted-foreground">{block.text}</p>
        </div>
      </div>
    );
  }
  const tone = CALLOUT[block.tone];
  const Icon = tone.icon;
  return (
    <div
      role={block.tone === "danger" ? "alert" : undefined}
      className={cn("my-3 flex gap-2.5 rounded-xl border p-3", tone.className)}
    >
      <Icon className="mt-0.5 size-4 shrink-0" />
      <div className="min-w-0 text-sm text-foreground">
        {block.title ? <p className="font-semibold">{block.title}</p> : null}
        <p className="text-muted-foreground">{block.text}</p>
      </div>
    </div>
  );
}

/** Text with `**…**` as real <strong>. */
function withStrong(text: string): ReactNode[] {
  return text.split(/\*\*(.+?)\*\*/).map((part, index) =>
    // biome-ignore lint/suspicious/noArrayIndexKey: parts of one fixed string
    index % 2 === 1 ? <strong key={index}>{part}</strong> : part,
  );
}

function HeadlineBlock({
  block,
}: {
  block: Extract<AssistantBlock, { kind: "headline" }>;
}) {
  const line = (
    <p className="text-xl font-semibold tracking-tight text-balance">
      {withStrong(block.text)}
    </p>
  );
  const kicker = block.kicker ? (
    <p className="text-xs text-muted-foreground text-pretty">{block.kicker}</p>
  ) : null;
  if (block.hero) {
    return (
      <div className="my-3 space-y-1 rounded-2xl bg-hero p-4 text-hero-foreground [&_strong]:text-hero-accent">
        {line}
        {kicker ? (
          <p className="text-xs text-hero-muted text-pretty">{block.kicker}</p>
        ) : null}
      </div>
    );
  }
  return (
    <div className="my-3 space-y-1">
      {line}
      {kicker}
    </div>
  );
}

const CARD_KIND = {
  credit_card: "Credit card",
  bank: "Bank account",
  loan: "Loan",
  deposit: "Deposit",
  wallet: "Wallet",
} as const;

function CardBlock({
  block,
}: {
  block: Extract<AssistantBlock, { kind: "card" }>;
}) {
  const Icon = block.type === "credit_card" ? CreditCard : Landmark;
  const used =
    block.limit && block.limit > 0
      ? Math.min(1, Math.max(0, block.balance / block.limit))
      : null;
  return (
    <div className="my-3 max-w-sm">
      <div className="grid gap-3 rounded-xl bg-muted/50 p-4">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-semibold">{block.name}</p>
            <p className="truncate text-xs text-muted-foreground">
              {[block.institution, block.type ? CARD_KIND[block.type] : null]
                .filter(Boolean)
                .join(" · ")}
            </p>
          </div>
          <Icon className="size-5 shrink-0 text-muted-foreground" />
        </div>
        {block.last4 ? (
          <p className="flex items-baseline gap-[0.6em] font-mono text-base whitespace-nowrap tracking-wider sm:text-lg sm:tracking-widest">
            {/* Only the real digits scramble: a run of random digits
                in every slot would read as a full card number. */}
            <span aria-hidden>•••• •••• ••••</span>
            <span role="img" aria-label={`ending ${block.last4}`}>
              {block.last4}
            </span>
          </p>
        ) : null}
        <div className="grid gap-1.5">
          <div className="flex items-end justify-between gap-2">
            <div>
              <p className="text-xs text-muted-foreground text-pretty">
                {block.balanceLabel ??
                  (block.type === "credit_card" || block.type === "loan"
                    ? "Owed"
                    : "Balance")}
              </p>
              <p className="text-xl font-semibold tabular-nums">
                {formatValue(block.balance, "inr")}
              </p>
            </div>
            {block.due ? (
              <p className="text-right text-xs text-muted-foreground">
                Due {block.due}
              </p>
            ) : null}
          </div>
          {used !== null && block.limit ? (
            <>
              <div
                className="h-1.5 overflow-hidden rounded-full bg-muted"
                aria-hidden
              >
                <div
                  className={cn(
                    "h-full rounded-full",
                    used > 0.85 ? "bg-destructive" : "bg-postbox",
                  )}
                  style={{ width: `${used * 100}%` }}
                />
              </div>
              <p className="text-xs text-muted-foreground tabular-nums">
                {Math.round(used * 100)}% of {formatValue(block.limit, "inr")}{" "}
                limit
              </p>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

function BoardBlock({
  block,
}: {
  block: Extract<AssistantBlock, { kind: "board" }>;
}) {
  return (
    <div className="my-3">
      <BlockTitle>{block.title}</BlockTitle>
      <div className="overflow-x-auto rounded-xl bg-muted/50">
        <table className="w-full text-sm">
          <tbody className="divide-y divide-border">
            {block.rows.map((row, index) => (
              <tr
                // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id and never reorder
                key={index}
              >
                <td className="px-3 py-2 font-medium">{row.label}</td>
                <td className="px-3 py-2 text-muted-foreground">{row.when}</td>
                <td className="px-3 py-2 text-right font-semibold tabular-nums">
                  {row.amount === undefined
                    ? ""
                    : INR_COMPACT.format(row.amount)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function GaugeBlock({
  block,
}: {
  block: Extract<AssistantBlock, { kind: "gauge" }>;
}) {
  const ratio = Math.max(0, block.value / block.max);
  const format = block.format ?? "percent";
  return (
    <div className="my-3 rounded-xl bg-muted/50 p-4">
      <p
        className={cn(
          "text-3xl font-bold tabular-nums",
          ratio > 1 && "text-destructive",
        )}
      >
        {Math.round(ratio * 100)}%
      </p>
      <div
        className="mt-2 h-1.5 overflow-hidden rounded-full bg-muted"
        aria-hidden
      >
        <div
          className={cn(
            "h-full rounded-full",
            ratio > 1 ? "bg-destructive" : "bg-postbox",
          )}
          style={{ width: `${Math.min(1, ratio) * 100}%` }}
        />
      </div>
      <p className="mt-2 text-sm text-muted-foreground text-pretty">
        {block.label}
        {format === "percent"
          ? null
          : ` · ${formatValue(block.value, format)} of ${formatValue(block.max, format)}`}
      </p>
    </div>
  );
}

function CardsBlock({
  block,
}: {
  block: Extract<AssistantBlock, { kind: "cards" }>;
}) {
  const [index, setIndex] = useState(0);
  const count = block.items.length;
  const item = block.items[Math.min(index, count - 1)];
  if (!item) return null;
  return (
    <div className="my-3 max-w-md">
      <BlockTitle>{block.title}</BlockTitle>
      <div className="space-y-2 rounded-xl bg-muted/50 p-4">
        <div className="flex items-center gap-2">
          <Lightbulb className="size-4 shrink-0 text-primary" />
          <p className="min-w-0 flex-1 text-sm font-semibold">{item.title}</p>
          {item.tag ? (
            <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs text-muted-foreground">
              {item.tag}
            </span>
          ) : null}
        </div>
        <p className="text-sm text-muted-foreground text-pretty">{item.text}</p>
        {count > 1 ? (
          <div className="flex items-center justify-between">
            <p className="text-xs text-muted-foreground tabular-nums">
              {index + 1} of {count}
            </p>
            <div className="flex gap-1">
              <button
                type="button"
                aria-label="Previous"
                disabled={index === 0}
                onClick={() => setIndex((n) => Math.max(0, n - 1))}
                className="inline-flex size-11 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted disabled:opacity-40 md:size-8"
              >
                <ChevronLeft className="size-4" />
              </button>
              <button
                type="button"
                aria-label="Next"
                disabled={index >= count - 1}
                onClick={() => setIndex((n) => Math.min(count - 1, n + 1))}
                className="inline-flex size-11 items-center justify-center rounded-xl text-muted-foreground hover:bg-muted disabled:opacity-40 md:size-8"
              >
                <ChevronRight className="size-4" />
              </button>
            </div>
          </div>
        ) : null}
      </div>
    </div>
  );
}
