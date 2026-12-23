import {
  ArrowDown,
  ChartColumn,
  Coffee,
  CreditCard,
  Lightbulb,
  type LucideIcon,
  Repeat,
  Store,
  Table2,
  TrendingUp,
  TriangleAlert,
} from "lucide-react";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { type CSSProperties, type ReactNode, Suspense } from "react";
import {
  IconTile,
  PageHeader,
  StatusPill,
} from "@/components/brand/primitives";
import type { Tone } from "@/components/brand/tone";
import {
  AnimatedTabs,
  AnimatedTabsContent,
  AnimatedTabsList,
  AnimatedTabsTrigger,
} from "@/components/motiq/animated-tabs";
import { buttonVariants } from "@/components/ui/button";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { daysBetween, formatDay } from "@/lib/finance/cycle";
import type { Cadence, MerchantTotal } from "@/lib/finance/insights";
import {
  DUE_SOON_DAYS,
  type InsightWindow,
  loadInsights,
  type Mover,
  percentChange,
} from "@/lib/finance/insights-report";
import { financeDayKey, formatMoney } from "@/lib/finance/model";
import { ribbonStyle } from "@/lib/ribbon";
import { getAiConfig } from "@/lib/settings/store";
import { cn } from "@/lib/utils";
import { InsightsAi } from "../_components/insights-ai";
import {
  CardSpend,
  PanelSkeleton,
  Pill,
  TINT_TEXT,
} from "../_components/overview-accounts";
import { RingGauge } from "../_components/overview-charts";
import { financeFor } from "../_components/overview-data";
import { RefreshStatus } from "../_components/overview-motion";
import { StaggerItem, StaggerList } from "../_components/settlement-motion";
import { SubscriptionButtons } from "../_components/subscription-buttons";

export const metadata: Metadata = {
  title: "Insights",
  description:
    "Repeating payments, small spends that add up, how each category moves from cycle to cycle, and an AI read of it all.",
};

export const dynamic = "force-dynamic";

const CADENCE_LABEL: Record<Cadence, string> = {
  weekly: "Weekly",
  monthly: "Monthly",
  quarterly: "Quarterly",
  yearly: "Yearly",
};

/** "Netflix" -> "N": a monogram for a recurring merchant row. */
function initial(text: string) {
  return (text.trim()[0] ?? "?").toUpperCase();
}

export default async function FinanceInsightsPage() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  if (!(await hasApp(session.user, "finance"))) redirect("/app");
  const ownerId = session.user.id;
  const [report, ai, finance] = await Promise.all([
    loadInsights(ownerId),
    getAiConfig(),
    financeFor(ownerId),
  ]);
  const hasCards = finance.accounts.some((a) => a.type === "credit_card");
  const aiReady = Boolean(ai?.models.text);
  const {
    on,
    day,
    name,
    windows,
    current,
    previous,
    totals,
    totalsBefore,
    movers,
    biggestRise,
    decided,
    recurring,
    active,
    recurringYearly,
    recurringMonthly,
    dueSoon,
    cancelledCharged,
    leaks,
    merchants,
    grossSpending,
    trends,
    prefs,
  } = report;

  if (report.rows.length === 0) {
    return (
      <div className="space-y-4 sm:space-y-6">
        <PageHeader title="Insights" />
        <div className="surface mx-auto flex max-w-lg flex-col items-center gap-3 rounded-2xl px-6 py-10 text-center sm:py-14">
          <IconTile icon={Lightbulb} tone="amber" size="lg" />
          <h2 className="text-lg font-bold tracking-tight text-balance">
            Nothing to read yet
          </h2>
          <p className="text-pretty text-sm text-muted-foreground">
            Insights come from your confirmed transactions. Add a few weeks of
            them and repeating payments, small-spend leaks and trends show up
            here.
          </p>
          <Link
            href="/app/finance/transactions"
            className={buttonVariants({ size: "sm" })}
          >
            Go to transactions
          </Link>
        </div>
      </div>
    );
  }

  const spendChange = percentChange(
    totals.spending,
    totalsBefore?.spending ?? null,
  );
  const biggestRisePercent = biggestRise
    ? percentChange(biggestRise.now, biggestRise.before)
    : null;
  const leakShare =
    grossSpending > 0 ? Math.round((leaks.total / grossSpending) * 100) : 0;
  const avgLeak = leaks.count > 0 ? Math.round(leaks.total / leaks.count) : 0;
  const topMerchant = merchants[0] ?? null;
  const topMerchantShare =
    topMerchant && grossSpending > 0
      ? Math.round((topMerchant.total / grossSpending) * 100)
      : 0;
  // Whether spending as a whole fell against the same point last time.
  const spendingFell =
    totalsBefore !== null && totals.spending < totalsBefore.spending;
  const cancelledCount = recurring.length - active.length;
  const compareLabel = previous
    ? `same point, ${previous.title.toLowerCase()}`
    : null;
  const kept =
    totals.savingsRate === null ? null : Math.round(totals.savingsRate * 100);
  const splitTotal = Math.max(0, totals.needs) + Math.max(0, totals.wants);
  const needsPct =
    splitTotal > 0
      ? Math.round((Math.max(0, totals.needs) / splitTotal) * 100)
      : 0;
  const wantsPct = splitTotal > 0 ? 100 - needsPct : 0;
  const moversUp = movers.filter((m) => m.change > 0).length;
  const moversDown = movers.length - moversUp;

  return (
    <div className="space-y-4 lg:space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
        <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1.5">
          <h1 className="text-2xl font-bold tracking-tight text-balance">
            Insights
          </h1>
          <span className="text-sm font-medium text-muted-foreground">
            {current.title}
          </span>
          <Pill tone="amber">Day {day}</Pill>
        </div>
        <RefreshStatus loadedAt={Date.now()} />
      </header>

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
        <section
          aria-label="Cycle spending pulse"
          className="@container flex h-full min-w-0 flex-col rounded-2xl bg-hero p-5 text-hero-foreground shadow-soft sm:p-6 lg:col-span-5"
        >
          <div className="flex items-center justify-between gap-2">
            <div className="flex min-w-0 items-center gap-2">
              <IconTile icon={Lightbulb} tone="amber" size="xs" />
              <p className="text-xs font-semibold text-hero-muted sm:text-[13px]">
                Spent so far
              </p>
            </div>
            {spendChange !== null ? (
              <PercentPill percent={spendChange} lowerIsBetter />
            ) : null}
          </div>

          {/* Side by side only where the hero is wide enough for a long
              amount beside the gauge; stacked otherwise, whatever the
              viewport, since a sidebar can leave the hero narrow. */}
          <div className="mt-3 flex flex-col items-start gap-4 @md:flex-row @md:items-center @md:justify-between">
            <div className="min-w-0 max-w-full">
              <p className="text-[32px] leading-none font-bold tracking-tight break-words tabular-nums @md:text-[40px]">
                {formatMoney(totals.spending)}
              </p>
              <p className="mt-2 text-xs text-pretty text-hero-muted">
                {previous
                  ? `Against ${compareLabel}`
                  : "Confirmed spending in this window"}
              </p>
              {totals.income > 0 ? (
                <p className="mt-2.5 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs tabular-nums">
                  <span className="text-hero-muted">
                    Income {formatMoney(totals.income)}
                  </span>
                  <span aria-hidden="true" className="text-hero-muted">
                    ·
                  </span>
                  <span
                    className={cn(
                      "font-semibold",
                      totals.saved >= 0
                        ? "text-hero-accent"
                        : "text-destructive",
                    )}
                  >
                    {totals.saved >= 0 ? "+" : "−"}
                    {formatMoney(Math.abs(totals.saved))} saved
                  </span>
                </p>
              ) : null}
            </div>
            {kept !== null ? (
              <RingGauge
                percent={Math.max(0, kept)}
                tone={kept >= 0 ? "emerald" : "rose"}
                label={`Kept ${kept}% of income so far`}
                size="md"
              >
                <span className="flex flex-col items-center leading-none">
                  <span
                    className={cn(
                      "text-base font-bold tabular-nums",
                      kept < 0 && "text-destructive",
                    )}
                  >
                    {kept}%
                  </span>
                  <span className="mt-0.5 text-[11px] font-medium text-hero-muted">
                    kept
                  </span>
                </span>
              </RingGauge>
            ) : null}
          </div>

          {splitTotal > 0 ? (
            <div className="mt-auto pt-5">
              <div className="space-y-2.5 border-t border-border/70 pt-4">
                <div className="flex items-center justify-between gap-2 text-xs">
                  <span className="font-medium text-hero-muted">
                    Needs vs wants
                  </span>
                  <span className="text-hero-muted tabular-nums">
                    {needsPct}% / {wantsPct}%
                  </span>
                </div>
                <div
                  role="img"
                  aria-label={`Needs ${formatMoney(totals.needs)} (${needsPct}%), wants ${formatMoney(totals.wants)} (${wantsPct}%)`}
                  className="flex h-2 gap-1 overflow-hidden rounded-full bg-muted/80"
                >
                  {totals.needs > 0 ? (
                    <span
                      className="h-full min-w-1.5 rounded-full bg-chart-1"
                      style={{ width: `${needsPct}%` }}
                    />
                  ) : null}
                  {totals.wants > 0 ? (
                    <span
                      className="h-full min-w-1.5 rounded-full bg-chart-2"
                      style={{ width: `${wantsPct}%` }}
                    />
                  ) : null}
                </div>
                <dl className="grid grid-cols-2 gap-4 text-xs">
                  <div className="min-w-0">
                    <dt className="flex items-center gap-1.5 text-hero-muted">
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0 rounded-full bg-chart-1"
                      />
                      Needs
                    </dt>
                    <dd className="mt-0.5 truncate text-sm font-semibold tabular-nums">
                      {formatMoney(totals.needs)}
                    </dd>
                  </div>
                  <div className="min-w-0 text-right">
                    <dt className="flex items-center justify-end gap-1.5 text-hero-muted">
                      <span
                        aria-hidden="true"
                        className="size-2 shrink-0 rounded-full bg-chart-2"
                      />
                      Wants
                    </dt>
                    <dd className="mt-0.5 truncate text-sm font-semibold tabular-nums">
                      {formatMoney(totals.wants)}
                    </dd>
                  </div>
                </dl>
              </div>
            </div>
          ) : null}
        </section>

        <section
          aria-label="Spending signals"
          className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:col-span-7 lg:gap-5"
        >
          <InsightTile
            icon={Repeat}
            iconTone="violet"
            label="Repeating"
            badge={
              dueSoon.length > 0 ? (
                <Pill tone="amber">{dueSoon.length} due soon</Pill>
              ) : active.length > 0 ? (
                <Pill tone="slate">{active.length} active</Pill>
              ) : undefined
            }
            figure={formatMoney(recurringMonthly)}
            figureSuffix={active.length > 0 ? "/ month" : undefined}
            subtitle={
              active.length > 0
                ? `${formatMoney(recurringYearly)} a year`
                : recurring.length > 0
                  ? "Every one is marked to cancel"
                  : "None repeating steadily yet"
            }
          >
            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
              <span className="min-w-0 truncate tabular-nums">
                {active.length > 0
                  ? `${active.length} ${active.length === 1 ? "payment" : "payments"} tracked`
                  : cancelledCount > 0
                    ? `${cancelledCount} marked to cancel`
                    : "None detected yet"}
              </span>
              <SectionJump href="#repeating">Review</SectionJump>
            </div>
          </InsightTile>

          <InsightTile
            icon={Coffee}
            iconTone="amber"
            label="Small spends"
            badge={
              leakShare > 0 ? (
                <Pill tone="amber">{leakShare}% of spend</Pill>
              ) : undefined
            }
            figure={formatMoney(leaks.total)}
            subtitle={`${leaks.count} ${leaks.count === 1 ? "spend" : "spends"} under ${formatMoney(prefs.smallSpendThreshold)}`}
          >
            <div className="space-y-2">
              <div
                role="img"
                aria-label={`${leakShare}% of spending went to small spends`}
                className="h-1.5 overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full rounded-full bg-chart-2"
                  style={{
                    width: `${Math.min(100, Math.max(leakShare > 0 ? 3 : 0, leakShare))}%`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
                <span className="min-w-0 truncate">
                  {leaks.count > 0
                    ? `avg ${formatMoney(avgLeak)} each`
                    : "No small-spend leaks"}
                </span>
                <SectionJump href="#small-spends">Breakdown</SectionJump>
              </div>
            </div>
          </InsightTile>

          <InsightTile
            icon={TrendingUp}
            iconTone={biggestRise ? "rose" : totalsBefore ? "emerald" : "slate"}
            label="Biggest rise"
            badge={
              biggestRise ? (
                biggestRisePercent !== null ? (
                  <PercentPill percent={biggestRisePercent} lowerIsBetter />
                ) : (
                  <Pill tone="rose">New</Pill>
                )
              ) : totalsBefore ? (
                <Pill tone="emerald">None up</Pill>
              ) : undefined
            }
            figure={
              <span
                className="block truncate"
                title={biggestRise ? name(biggestRise.categoryId) : undefined}
              >
                {biggestRise
                  ? name(biggestRise.categoryId)
                  : totalsBefore
                    ? "None"
                    : "—"}
              </span>
            }
            subtitle={
              biggestRise
                ? `+${formatMoney(biggestRise.change)} vs prior period`
                : totalsBefore
                  ? "No category up on last time"
                  : "Needs a prior cycle to compare"
            }
          >
            <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs">
              <span
                className={cn(
                  "min-w-0 truncate tabular-nums",
                  biggestRise || !totalsBefore
                    ? "font-medium text-muted-foreground"
                    : TINT_TEXT.emerald,
                )}
              >
                {biggestRise
                  ? `${formatMoney(biggestRise.now)} now · ${formatMoney(biggestRise.before)} before`
                  : !totalsBefore
                    ? "No history yet"
                    : spendingFell
                      ? "Spending down overall"
                      : "Every category level or lower"}
              </span>
              {movers.length > 0 && previous ? (
                <SectionJump href="#movers">Movers</SectionJump>
              ) : null}
            </div>
          </InsightTile>

          <InsightTile
            icon={Store}
            iconTone="sky"
            label="Top merchant"
            badge={
              topMerchantShare > 0 ? (
                <Pill tone="slate">{topMerchantShare}% of spend</Pill>
              ) : undefined
            }
            figure={topMerchant ? formatMoney(topMerchant.total) : "—"}
            subtitle={
              topMerchant
                ? `${topMerchant.label} · ${topMerchant.count} ${topMerchant.count === 1 ? "spend" : "spends"}`
                : "No merchant spending yet"
            }
          >
            <div className="space-y-2">
              <div
                role="img"
                aria-label={
                  topMerchant
                    ? `${topMerchant.label} is ${topMerchantShare}% of spending`
                    : "No merchant spending yet"
                }
                className="h-1.5 overflow-hidden rounded-full bg-muted"
              >
                <div
                  className="h-full rounded-full bg-chart-1"
                  style={{
                    width: `${Math.min(100, Math.max(topMerchantShare > 0 ? 3 : 0, topMerchantShare))}%`,
                  }}
                />
              </div>
              <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
                <span className="min-w-0 truncate">
                  {topMerchant ? name(topMerchant.categoryId) : "—"}
                </span>
                {merchants.length > 0 ? (
                  <SectionJump href="#top-merchants">Top list</SectionJump>
                ) : null}
              </div>
            </div>
          </InsightTile>
        </section>
      </div>

      {cancelledCharged.length > 0 ? (
        <section
          aria-label="Cancelled payments charged again"
          className="rounded-2xl border border-destructive/30 bg-destructive/[0.04] p-4 shadow-soft sm:p-5"
        >
          <div className="flex items-start gap-3">
            <IconTile icon={TriangleAlert} tone="rose" size="sm" />
            <div className="min-w-0 flex-1 space-y-2">
              <h2 className="text-sm font-bold tracking-tight text-destructive">
                {cancelledCharged.length === 1
                  ? "A cancelled payment charged again"
                  : `${cancelledCharged.length} cancelled payments charged again`}
              </h2>
              <ul className="space-y-1.5">
                {cancelledCharged.map(({ decision, charge }) => (
                  <li
                    key={decision.id}
                    role="alert"
                    className="text-sm text-pretty text-foreground"
                  >
                    <span className="font-semibold">{decision.label}</span>{" "}
                    charged{" "}
                    <span className="font-semibold tabular-nums">
                      {formatMoney(charge?.amount ?? 0)}
                    </span>{" "}
                    on {formatDay(charge?.day ?? on)}, after you marked it to
                    cancel on {formatDay(financeDayKey(decision.decidedAt))}.
                    Check it was really cancelled.
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </section>
      ) : null}

      <InsightsAi ready={aiReady} />

      <Panel
        id="repeating"
        icon={Repeat}
        tone="violet"
        title="Repeating payments"
        description={
          active.length > 0
            ? `${active.length} active · ${formatMoney(recurringMonthly)}/mo · ${formatMoney(recurringYearly)}/yr`
            : "Same merchant, steady interval and amount."
        }
        action={
          dueSoon.length > 0 ? (
            <StatusPill tone="amber" dot>
              {dueSoon.length} due in {DUE_SOON_DAYS}d
            </StatusPill>
          ) : null
        }
      >
        {recurring.length > 0 ? (
          <StaggerList className="gap-0 divide-y divide-border">
            {recurring.map((r, index) => {
              const decision = decided.get(r.key)?.decision ?? null;
              const inDays = daysBetween(on, r.nextDay);
              const share =
                recurringYearly > 0 && decision !== "cancel"
                  ? (r.yearlyCost / recurringYearly) * 100
                  : 0;
              return (
                <StaggerItem
                  key={r.key}
                  index={index}
                  className={cn(
                    "flex flex-col gap-3 px-4 py-3.5 transition-colors hover:bg-muted/30 sm:flex-row sm:items-center sm:px-5",
                    decision === "cancel" && "opacity-60",
                  )}
                >
                  <div className="flex min-w-0 flex-1 items-start gap-3">
                    <span
                      aria-hidden="true"
                      style={ribbonStyle(r.key)}
                      className="flex size-10 shrink-0 items-center justify-center rounded-xl bg-(--ribbon)/12 text-sm font-bold text-(--ribbon)"
                    >
                      {initial(r.label)}
                    </span>
                    <div className="min-w-0 flex-1 space-y-1.5">
                      <p className="flex flex-wrap items-center gap-2 text-sm font-semibold">
                        <span className="truncate">{r.label}</span>
                        {decision === "keep" ? (
                          <StatusPill tone="emerald">Keeping</StatusPill>
                        ) : decision === "cancel" ? (
                          <StatusPill tone="rose">To cancel</StatusPill>
                        ) : null}
                        {decision !== "cancel" &&
                        inDays >= 0 &&
                        inDays <= DUE_SOON_DAYS ? (
                          <StatusPill tone="amber">
                            {inDays === 0
                              ? "Due today"
                              : `Due in ${inDays} ${inDays === 1 ? "day" : "days"}`}
                          </StatusPill>
                        ) : null}
                      </p>
                      <p className="text-xs text-muted-foreground tabular-nums">
                        {CADENCE_LABEL[r.cadence]} · {formatMoney(r.amount)} ·
                        next {formatDay(r.nextDay)} · {r.count} payments
                      </p>
                      {share > 0 ? (
                        <ShareBar
                          percent={share}
                          className="bg-chart-1"
                          delay={index * 0.05}
                        />
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-3 pl-13 sm:justify-end sm:pl-0">
                    <p className="text-sm font-bold tabular-nums sm:w-28 sm:text-right">
                      {formatMoney(r.yearlyCost)}
                      <span className="block text-xs font-normal text-muted-foreground">
                        a year
                      </span>
                    </p>
                    <SubscriptionButtons
                      merchantKey={r.key}
                      label={r.label}
                      decision={decision}
                    />
                  </div>
                </StaggerItem>
              );
            })}
          </StaggerList>
        ) : (
          <EmptyLine>
            None found yet. A payment needs to repeat three times at a steady
            interval to show up.
          </EmptyLine>
        )}
      </Panel>

      {movers.length > 0 && previous ? (
        <Panel
          id="movers"
          icon={TrendingUp}
          tone="rose"
          title="What moved"
          description={`Each category so far against the ${compareLabel}.`}
          action={
            <div className="flex flex-wrap items-center justify-end gap-2">
              {moversUp > 0 ? <Pill tone="rose">{moversUp} up</Pill> : null}
              {moversDown > 0 ? (
                <Pill tone="emerald">{moversDown} down</Pill>
              ) : null}
              <span className="hidden items-center gap-3 pl-2 text-xs text-muted-foreground sm:flex">
                <span className="flex items-center gap-1.5">
                  <span className="size-2 rounded-full bg-success" />
                  Less
                </span>
                <span className="flex items-center gap-1.5">
                  <span className="size-2 rounded-full bg-destructive" />
                  More
                </span>
              </span>
            </div>
          }
        >
          <MoverList movers={movers} name={name} />
        </Panel>
      ) : null}

      <div className="grid items-start gap-4 lg:grid-cols-2 lg:gap-6">
        <Panel
          id="small-spends"
          icon={Coffee}
          tone="orange"
          title="Small spends"
          description={`Under ${formatMoney(prefs.smallSpendThreshold)} each, ${current.title.toLowerCase()}.`}
          action={
            leakShare > 0 ? (
              <Pill tone="amber">{leakShare}% of spending</Pill>
            ) : null
          }
        >
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 border-b border-border/70 bg-muted/25 px-4 py-3.5 sm:px-5">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-2xl font-bold tracking-tight tabular-nums">
                {formatMoney(leaks.total)}
              </span>
              <span className="text-xs text-muted-foreground tabular-nums">
                across {leaks.count} small{" "}
                {leaks.count === 1 ? "spend" : "spends"}
              </span>
            </div>
            {leaks.count > 0 ? (
              <span className="text-xs font-medium text-muted-foreground tabular-nums">
                avg {formatMoney(avgLeak)} each
              </span>
            ) : null}
          </div>
          {leaks.merchants.length > 0 ? (
            <div className="px-4 py-2 sm:px-5">
              <MerchantList
                entries={leaks.merchants}
                name={name}
                totalSpend={grossSpending}
                barClass="bg-chart-2"
              />
            </div>
          ) : (
            <EmptyLine>No merchant took three or more small spends.</EmptyLine>
          )}
        </Panel>

        <Panel
          id="top-merchants"
          icon={Store}
          tone="sky"
          title="Top merchants"
          description={`Where the most went, ${current.title.toLowerCase()}.`}
          action={
            merchants.length > 0 ? (
              <Pill tone="slate">Top {merchants.length}</Pill>
            ) : null
          }
        >
          {merchants.length > 0 ? (
            <div className="px-4 py-2 sm:px-5">
              <MerchantList
                entries={merchants}
                name={name}
                totalSpend={grossSpending}
                barClass="bg-chart-1"
                ranked
              />
            </div>
          ) : (
            <EmptyLine>No spending in this window yet.</EmptyLine>
          )}
        </Panel>
      </div>

      {hasCards ? (
        <Panel
          icon={CreditCard}
          tone="rose"
          title="Card spending"
          description="What went on your credit cards."
        >
          <div className="p-4 sm:p-5">
            <Suspense fallback={<PanelSkeleton className="h-64" />}>
              <CardSpend ownerId={ownerId} on={on} />
            </Suspense>
          </div>
        </Panel>
      ) : null}

      {trends.length > 0 && windows.length > 1 ? (
        <Panel
          icon={ChartColumn}
          tone="amber"
          title="Categories, cycle by cycle"
          description="Net spending per category across recent cycles. The highlighted bar is the current cycle."
        >
          <AnimatedTabs defaultValue="charts" className="p-4 sm:p-5">
            <AnimatedTabsList
              aria-label="Category trend views"
              className="border-border bg-muted/50"
            >
              <AnimatedTabsTrigger value="charts" className="min-h-10 text-xs">
                <ChartColumn aria-hidden="true" className="size-3.5" />
                Charts
              </AnimatedTabsTrigger>
              <AnimatedTabsTrigger value="table" className="min-h-10 text-xs">
                <Table2 aria-hidden="true" className="size-3.5" />
                Table
              </AnimatedTabsTrigger>
            </AnimatedTabsList>
            <AnimatedTabsContent value="charts" className="mt-4">
              <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {trends.map((category) => (
                  <li
                    key={category.id ?? "none"}
                    className="rounded-xl border border-border/80 bg-muted/20 p-4 transition-colors hover:border-border"
                  >
                    <TrendColumns
                      title={name(category.id)}
                      values={category.values}
                      windows={windows}
                    />
                  </li>
                ))}
              </ul>
            </AnimatedTabsContent>
            <AnimatedTabsContent value="table" className="mt-4">
              <div className="overflow-x-auto rounded-xl border border-border">
                <table className="w-full text-right text-xs tabular-nums">
                  <thead className="bg-muted/40">
                    <tr className="text-muted-foreground">
                      <th
                        scope="col"
                        className="px-3.5 py-2.5 text-left font-semibold"
                      >
                        Category
                      </th>
                      {windows.map((w, i) => (
                        <th
                          key={w.key}
                          scope="col"
                          className={cn(
                            "px-3.5 py-2.5 font-semibold whitespace-nowrap",
                            i === windows.length - 1 &&
                              "bg-accent/40 text-foreground",
                          )}
                        >
                          {w.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {trends.map((category) => (
                      <tr
                        key={category.id ?? "none"}
                        className="border-t border-border transition-colors hover:bg-muted/35"
                      >
                        <th
                          scope="row"
                          className="px-3.5 py-2.5 text-left font-medium whitespace-nowrap"
                        >
                          {name(category.id)}
                        </th>
                        {category.values.map((value, i) => (
                          <td
                            key={windows[i].key}
                            className={cn(
                              "px-3.5 py-2.5 whitespace-nowrap",
                              i === category.values.length - 1 &&
                                "bg-accent/25 font-semibold text-foreground",
                            )}
                          >
                            {formatMoney(value)}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </AnimatedTabsContent>
          </AnimatedTabs>
        </Panel>
      ) : null}
    </div>
  );
}

/**
 * One left-aligned signal tile beside the hero: icon + label + optional badge,
 * primary figure with inline suffix, concise subtitle, and a footer anchored
 * to the bottom.
 */
function InsightTile({
  icon,
  iconTone = "brand",
  label,
  badge,
  figure,
  figureSuffix,
  subtitle,
  tone,
  children,
}: {
  icon: LucideIcon;
  iconTone?: Tone;
  label: string;
  badge?: ReactNode;
  figure: ReactNode;
  figureSuffix?: ReactNode;
  subtitle?: ReactNode;
  tone?: Tone;
  children?: ReactNode;
}) {
  return (
    <div className="surface flex min-h-40 min-w-0 flex-col rounded-2xl p-4 sm:p-5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <IconTile icon={icon} tone={iconTone} size="xs" />
          <p className="min-w-0 truncate text-xs font-semibold text-muted-foreground">
            {label}
          </p>
        </div>
        {badge ? <div className="shrink-0">{badge}</div> : null}
      </div>

      <div className="mt-3 flex min-w-0 flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
        <p
          className={cn(
            "min-w-0 text-2xl leading-none font-bold tracking-tight tabular-nums sm:text-[26px]",
            tone && TINT_TEXT[tone],
          )}
        >
          {figure}
        </p>
        {figureSuffix ? (
          <span className="text-xs font-medium text-muted-foreground tabular-nums">
            {figureSuffix}
          </span>
        ) : null}
      </div>

      {subtitle ? (
        <p className="mt-1.5 truncate text-xs text-muted-foreground">
          {subtitle}
        </p>
      ) : null}

      {children ? <div className="mt-auto pt-4">{children}</div> : null}
    </div>
  );
}

/** Smooth in-page anchor from a top signal tile to its section below. */
function SectionJump({
  href,
  children,
}: {
  href: string;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      className="-my-2 inline-flex min-h-11 shrink-0 items-center gap-1 rounded-md text-xs font-medium text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring sm:min-h-7"
    >
      {children}
      <ArrowDown aria-hidden="true" className="size-3" />
    </a>
  );
}

/** Integer percent pill matching Overview's DeltaPill aesthetic. */
function PercentPill({
  percent,
  lowerIsBetter,
}: {
  percent: number;
  lowerIsBetter: boolean;
}) {
  const good = lowerIsBetter ? percent <= 0 : percent >= 0;
  return (
    <span
      className={cn(
        "inline-flex min-h-6 shrink-0 items-center gap-0.5 rounded-full px-2 text-xs font-semibold whitespace-nowrap tabular-nums",
        percent === 0
          ? "bg-muted text-muted-foreground"
          : good
            ? "bg-success/10 text-success"
            : "bg-destructive/10 text-destructive",
      )}
    >
      {percent === 0 ? "=" : percent > 0 ? "▲" : "▼"}{" "}
      {Math.abs(percent) > 999 ? "999%+" : `${Math.abs(percent)}%`}
    </span>
  );
}

/** A section card: icon + title + description header over its body. */
function Panel({
  id,
  icon,
  tone,
  title,
  description,
  action,
  children,
}: {
  id?: string;
  icon: LucideIcon;
  tone: Tone;
  title: string;
  description: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      aria-label={title}
      className="surface min-w-0 overflow-hidden rounded-2xl"
    >
      <header className="flex flex-wrap items-center gap-3 border-b border-border px-4 py-3.5 sm:px-5">
        <IconTile icon={icon} tone={tone} size="sm" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold tracking-tight text-balance">
            {title}
          </h2>
          <p className="text-xs text-pretty text-muted-foreground">
            {description}
          </p>
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </header>
      {children}
    </section>
  );
}

function EmptyLine({ children }: { children: ReactNode }) {
  return (
    <p className="text-pretty px-4 py-5 text-sm text-muted-foreground sm:px-5">
      {children}
    </p>
  );
}

/** A thin bar for one entry's share of its list, growing in on first paint. */
function ShareBar({
  percent,
  className,
  delay = 0,
}: {
  percent: number;
  className: string;
  delay?: number;
}) {
  return (
    <div aria-hidden="true" className="h-1.5 w-full rounded-full bg-muted">
      <div
        className={cn("grow-x h-full origin-left rounded-full", className)}
        style={
          {
            width: `${Math.max(2, Math.min(100, percent))}%`,
            "--d": `${Math.min(delay, 0.6)}s`,
          } as CSSProperties
        }
      />
    </div>
  );
}

/**
 * Categories that moved, as a diverging bar from a shared centre: more
 * spent to the right in rose, less to the left in emerald.
 */
function MoverList({
  movers,
  name,
}: {
  movers: Mover[];
  name: (id: string | null) => string;
}) {
  const max = Math.max(...movers.map((m) => Math.abs(m.change)), 1);
  return (
    <StaggerList className="gap-0 divide-y divide-border">
      {movers.map((m, index) => {
        const up = m.change > 0;
        const width = (Math.abs(m.change) / max) * 50;
        const percent = percentChange(m.now, m.before);
        return (
          <StaggerItem
            key={m.categoryId ?? "none"}
            index={index}
            className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2.5 px-4 py-3.5 transition-colors hover:bg-muted/30 sm:px-5 md:grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto]"
          >
            <div className="col-start-1 row-start-1 min-w-0">
              <p className="truncate text-sm font-semibold">
                {name(m.categoryId)}
              </p>
              <p className="text-xs text-muted-foreground tabular-nums">
                {formatMoney(m.now)} now · {formatMoney(m.before)} before
              </p>
            </div>
            <div
              aria-hidden="true"
              className="relative col-span-2 h-2.5 rounded-full bg-muted md:col-span-1 md:col-start-2 md:row-start-1"
            >
              <div className="absolute -inset-y-1 left-1/2 w-px bg-foreground/25" />
              <div
                className={cn(
                  "grow-x absolute inset-y-0 rounded-full",
                  up
                    ? "left-1/2 origin-left bg-destructive"
                    : "right-1/2 origin-right bg-success",
                )}
                style={
                  {
                    width: `${Math.max(1.5, width)}%`,
                    "--d": `${Math.min(index * 0.05, 0.5) + 0.1}s`,
                  } as CSSProperties
                }
              />
            </div>
            <div className="col-start-2 row-start-1 flex flex-col items-end gap-1 md:col-start-3">
              <p
                className={cn(
                  "text-right text-sm font-bold tabular-nums",
                  up ? "text-destructive" : "text-success",
                )}
              >
                {up ? "+" : "−"}
                {formatMoney(Math.abs(m.change))}
              </p>
              {percent === null ? (
                <Pill tone="rose" className="min-h-5 px-1.5 text-[11px]">
                  New
                </Pill>
              ) : (
                <span
                  className={cn(
                    "inline-flex items-center rounded-full px-1.5 py-0.5 text-[11px] font-semibold tabular-nums",
                    up
                      ? "bg-destructive/10 text-destructive"
                      : "bg-success/10 text-success",
                  )}
                >
                  {percent > 0 ? "+" : ""}
                  {percent}%
                </span>
              )}
            </div>
          </StaggerItem>
        );
      })}
    </StaggerList>
  );
}

function MerchantList({
  entries,
  name,
  totalSpend,
  barClass,
  ranked = false,
}: {
  entries: MerchantTotal[];
  name: (id: string | null) => string;
  totalSpend: number;
  barClass: string;
  /** Numbers each entry, largest first. */
  ranked?: boolean;
}) {
  const max = Math.max(...entries.map((m) => m.total), 1);
  return (
    <StaggerList stagger={50} className="gap-0 divide-y divide-border">
      {entries.map((m, index) => {
        const shareOfSpend =
          totalSpend > 0 ? Math.round((m.total / totalSpend) * 100) : 0;
        return (
          <StaggerItem
            key={m.key}
            index={index}
            className="space-y-2 py-3 text-sm"
          >
            <div className="flex items-center gap-3">
              {ranked ? (
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-lg text-xs font-bold tabular-nums",
                    index < 3
                      ? "bg-accent text-accent-foreground"
                      : "bg-muted text-muted-foreground",
                  )}
                >
                  {index + 1}
                </span>
              ) : null}
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold">{m.label}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {m.count} {m.count === 1 ? "spend" : "spends"} ·{" "}
                  {name(m.categoryId)}
                </p>
              </div>
              <div className="shrink-0 text-right tabular-nums">
                <p className="font-bold">{formatMoney(m.total)}</p>
                {shareOfSpend > 0 ? (
                  <p className="text-[11px] text-muted-foreground">
                    {shareOfSpend}% of spend
                  </p>
                ) : null}
              </div>
            </div>
            <div className={cn(ranked && "pl-10")}>
              <ShareBar
                percent={(m.total / max) * 100}
                className={barClass}
                delay={index * 0.05 + 0.1}
              />
            </div>
          </StaggerItem>
        );
      })}
    </StaggerList>
  );
}

/**
 * One category's spending per cycle as columns: a single series, so one
 * hue and no legend. The latest value and cycle average are labelled; the
 * rest show on hover and in the table view.
 */
function TrendColumns({
  title,
  values,
  windows,
}: {
  title: string;
  values: number[];
  windows: InsightWindow[];
}) {
  const max = Math.max(...values, 1);
  const last = values.at(-1) ?? 0;
  const previous = values.at(-2) ?? 0;
  const avg = Math.round(
    values.reduce((sum, v) => sum + v, 0) / Math.max(1, values.length),
  );
  const change = percentChange(last, previous);
  return (
    <figure className="space-y-3">
      <figcaption className="flex items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="truncate text-sm font-semibold">{title}</p>
          <p className="text-[11px] text-muted-foreground tabular-nums">
            avg {formatMoney(avg)}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
          <span className="text-sm font-bold">{formatMoney(last)}</span>
          {change !== null && change !== 0 ? (
            <span
              className={cn(
                "rounded-full px-1.5 py-0.5 text-[11px] font-semibold",
                change > 0
                  ? "bg-destructive/10 text-destructive"
                  : "bg-success/10 text-success",
              )}
            >
              {change > 0 ? "▲" : "▼"}{" "}
              {Math.abs(change) > 999 ? "999%+" : `${Math.abs(change)}%`}
            </span>
          ) : null}
        </div>
      </figcaption>
      <div
        className="relative flex h-24 items-end gap-1.5 border-b border-border"
        role="img"
        aria-label={`${title}: ${values.map((v, i) => `${windows[i].title} ${formatMoney(v)}`).join(", ")}`}
      >
        <span
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-1/2 border-t border-dashed border-border/80"
        />
        {values.map((value, i) => (
          <div
            key={windows[i].key}
            title={`${windows[i].title}: ${formatMoney(value)}`}
            className="relative flex h-full flex-1 items-end justify-center rounded-t-md hover:bg-muted/50"
          >
            <div
              className={cn(
                "grow-y w-full max-w-7 origin-bottom rounded-t-md",
                i === values.length - 1 ? "bg-chart-1" : "bg-chart-1/35",
              )}
              style={
                {
                  height: `${Math.max(value > 0 ? 4 : 0, (value / max) * 100)}%`,
                  "--d": `${i * 0.06}s`,
                } as CSSProperties
              }
            />
          </div>
        ))}
      </div>
      <div
        aria-hidden="true"
        className="flex gap-1.5 text-[11px] text-muted-foreground"
      >
        {windows.map((w, i) => (
          <span
            key={w.key}
            className={cn(
              "flex-1 truncate text-center",
              i === windows.length - 1 && "font-semibold text-foreground",
            )}
          >
            {w.label}
          </span>
        ))}
      </div>
    </figure>
  );
}
