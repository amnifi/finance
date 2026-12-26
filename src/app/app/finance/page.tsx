import {
  Activity,
  AlertTriangle,
  ArrowRight,
  BadgeIndianRupee,
  CalendarClock,
  ChevronDown,
  CreditCard,
  Gauge,
  Inbox,
  type LucideIcon,
  PieChart,
  Receipt,
  Scale,
  Sparkles,
  Tags,
  Target,
  Wallet,
} from "lucide-react";
import type { Metadata, Route } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";
import { IconTile } from "@/components/brand/primitives";
import { SourceStamp } from "@/components/brand/source-stamp";
import type { Tone } from "@/components/brand/tone";
import { buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import { offerFamilySetup } from "@/lib/family/setup";
import {
  balanceDrift,
  type CategoryNode,
  type CycleReport,
  countUncategorised,
  loadPrefs,
  today,
} from "@/lib/finance/analytics";
import { type BudgetPace, dailySpend } from "@/lib/finance/budget";
import {
  addDays,
  daysBetween,
  defaultCycleMonth,
  formatDay,
  monthLabel,
  toWallClock,
} from "@/lib/finance/cycle";
import { loadFamilyScope } from "@/lib/finance/family-scope";
import {
  FINANCE_TIME_ZONE,
  financeDayKey,
  formatMoney,
} from "@/lib/finance/model";
import { countNeedsReview } from "@/lib/finance/queries";
import { ribbonStyle } from "@/lib/ribbon";
import { cn } from "@/lib/utils";
import { AccountsToolbar } from "./_components/accounts-view";
import { BudgetMeter, PACE_LABEL } from "./_components/budget-meter";
import { StartCycleButton } from "./_components/cycle-controls";
import { FamilySetupCard } from "./_components/family-setup-card";
import {
  AccountsPanel,
  AccountsRow,
  cardBills,
  creditLimits,
  HIGH_USE_PERCENT,
  HoldingsPanel,
  NetWorthHero,
  Panel,
  PanelSkeleton,
  Pill,
  TINT_TEXT,
  WalletPanel,
} from "./_components/overview-accounts";
import {
  DeltaPill,
  DonutChart,
  MoneyDeltaPill,
  PaceChart,
  type Segment,
  Sparkline,
} from "./_components/overview-charts";
import {
  cardDuesFor,
  cycleStateFor,
  financeFor,
  latestTransactionsFor,
  nodesFor,
  type OverviewTransaction,
} from "./_components/overview-data";
import { ArrowLink, RefreshStatus } from "./_components/overview-motion";
import { FamilyDefaultDialog, PrefsDialog } from "./_components/prefs-dialog";

export const metadata: Metadata = {
  title: "Finance",
  description:
    "What you can spend today across your accounts and cash, your credit cards, and this pay cycle against its budget.",
};

export const dynamic = "force-dynamic";

const longDate = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: FINANCE_TIME_ZONE,
});

const REVIEW_HREF = "/app/finance/transactions?status=needs_review" as Route;

/**
 * The overview in rows on a 12-column grid: one hero tile with its figures,
 * then the spending chart beside the accounts, then the latest transactions,
 * then the budget and cards, and holdings folded away at the bottom. On a
 * phone it is a single column, hero first, with the accounts as a swipeable
 * row.
 *
 * Everything but the balances streams in behind its own boundary, so a slow
 * bill or cycle query never holds back the rest.
 */
export default async function FinancePage() {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  if (!(await hasApp(session.user, "finance"))) redirect("/app");
  const ownerId = session.user.id;
  const on = today();
  const [data, prefs, review, offerSetup] = await Promise.all([
    financeFor(ownerId),
    loadPrefs(ownerId),
    countNeedsReview(ownerId),
    offerFamilySetup(session.user),
  ]);
  const family = await loadFamilyScope(ownerId, []);

  const header = (
    <header className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3">
      <h1 className="flex min-w-0 flex-wrap items-baseline gap-x-3 text-2xl font-bold tracking-tight text-balance">
        Overview
        <span className="text-sm font-medium text-muted-foreground">
          {longDate.format(new Date())}
        </span>
      </h1>
      {data.accounts.length > 0 || family ? (
        <div className="flex flex-wrap items-center gap-2">
          {data.accounts.length > 0 ? (
            <RefreshStatus loadedAt={Date.now()} />
          ) : null}
          {family ? (
            <FamilyDefaultDialog
              value={family.familyDefault}
              familyName={family.familyName}
            />
          ) : null}
          {data.accounts.length > 0 ? <PrefsDialog prefs={prefs} /> : null}
        </div>
      ) : null}
    </header>
  );

  if (data.accounts.length === 0) {
    return (
      <div className="flex flex-col gap-4 lg:gap-6">
        {header}
        {offerSetup ? <FamilySetupCard /> : null}
        <section className="surface mx-auto flex w-full max-w-lg flex-col items-center gap-3 rounded-2xl p-6 text-center sm:p-8">
          <span
            aria-hidden="true"
            className="flex size-12 items-center justify-center rounded-xl bg-muted text-muted-foreground"
          >
            <Wallet className="size-6" />
          </span>
          <h2 className="text-lg font-bold tracking-tight text-balance">
            No accounts yet
          </h2>
          <p className="text-pretty text-sm text-muted-foreground">
            Add your banks, accounts and cards to see balances, dues and shared
            credit limits in one place.
          </p>
          <div className="flex flex-wrap justify-center gap-2 pt-1">
            <AccountsToolbar data={data} />
          </div>
        </section>
      </div>
    );
  }

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
      <div className="min-w-0 lg:col-span-12">{header}</div>
      {offerSetup ? (
        <div className="min-w-0 lg:col-span-12">
          <FamilySetupCard />
        </div>
      ) : null}

      <div className="min-w-0 lg:col-span-5">
        <NetWorthHero data={data}>
          <Suspense fallback={null}>
            <HeroTrend ownerId={ownerId} on={on} />
          </Suspense>
        </NetWorthHero>
      </div>
      <section
        aria-label="This cycle in figures"
        className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2 sm:gap-4 lg:col-span-7 lg:gap-5"
      >
        <Suspense fallback={<TileSkeleton />}>
          <SpentTile ownerId={ownerId} review={review} />
        </Suspense>
        <Suspense fallback={<TileSkeleton />}>
          <SafeTile ownerId={ownerId} />
        </Suspense>
        <Suspense fallback={<TileSkeleton />}>
          <BillsTile ownerId={ownerId} on={on} />
        </Suspense>
        <ReviewTile count={review} />
      </section>

      <div className="min-w-0 lg:hidden">
        <AccountsRow data={data} />
      </div>

      <div className="min-w-0 lg:col-span-12">
        <Suspense fallback={null}>
          <AlertsSection ownerId={ownerId} prefs={prefs} />
        </Suspense>
      </div>

      <div className="min-w-0 lg:col-span-8">
        <Suspense fallback={<PanelSkeleton className="h-96" />}>
          <SpendingPanel ownerId={ownerId} on={on} />
        </Suspense>
      </div>
      <div className="hidden min-w-0 lg:col-span-4 lg:block">
        <AccountsPanel data={data} />
      </div>

      <div className="min-w-0 lg:col-span-12">
        <Suspense fallback={<PanelSkeleton className="h-72" />}>
          <LatestTransactions ownerId={ownerId} />
        </Suspense>
      </div>

      <div className="min-w-0 lg:col-span-7">
        <Suspense fallback={<PanelSkeleton className="h-64" />}>
          <BudgetPanel ownerId={ownerId} />
        </Suspense>
      </div>
      <div className="min-w-0 lg:col-span-5">
        <Suspense fallback={<PanelSkeleton className="h-64" />}>
          <WalletPanel ownerId={ownerId} on={on} />
        </Suspense>
      </div>

      <div className="min-w-0 lg:col-span-12">
        <HoldingsPanel data={data} on={on} />
      </div>
    </div>
  );
}

/** Stand-in while a figure tile loads. */
function TileSkeleton() {
  return <Skeleton aria-busy="true" className="min-h-40 rounded-2xl" />;
}

/** Progress fill colours matching the budget pace tones. */
const BAR_TONE: Partial<Record<Tone, string>> = {
  emerald: "bg-success",
  amber: "bg-warning",
  rose: "bg-destructive",
};

/**
 * One headline metric tile: icon + label + optional status badge on the top
 * row, left-aligned figure with optional suffix, a concise subtitle, and a
 * footer (meter, insight strip, or primary action) anchored to the bottom.
 */
function Tile({
  icon,
  iconTone = "brand",
  label,
  badge,
  figure,
  figureSuffix,
  subtitle,
  children,
  tone,
}: {
  icon: LucideIcon;
  iconTone?: Tone;
  label: string;
  badge?: React.ReactNode;
  figure: React.ReactNode;
  figureSuffix?: React.ReactNode;
  subtitle?: React.ReactNode;
  children?: React.ReactNode;
  tone?: Tone;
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
            "text-2xl leading-none font-bold tracking-tight tabular-nums sm:text-[26px]",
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

/** What was saved this cycle, with a compact spending curve beside it. */
async function HeroTrend({ ownerId, on }: { ownerId: string; on: string }) {
  const { nodes, report } = await cycleStateFor(ownerId);
  if (!report) return null;
  const f = cycleFigures(report, nodes, on);
  const saved = report.totals.saved;
  const savedBefore = report.comparison.saved.previous;
  // Everything spent this cycle, bills paid through the settlement included,
  // added up day by day from zero, so the line rises with each payment.
  const allDaily = dailySpend(
    report.rows.map((row) => ({ ...row, settlement: false })),
    nodes,
    f.days,
  );
  let sum = 0;
  const running = [
    0,
    ...allDaily.slice(0, f.todayIndex + 1).map((v) => {
      sum += v;
      return sum;
    }),
  ];
  const hasTrend = running.some((v) => v > 0);
  return (
    <div className="mt-auto pt-5">
      <div className="flex items-end justify-between gap-4 border-t border-border/70 pt-4">
        <div className="min-w-0">
          <p className="text-xs text-hero-muted">
            Saved · {monthLabel(report.cycle.month)}
          </p>
          <div className="mt-1 flex flex-wrap items-center gap-2">
            <p
              className={cn(
                "text-lg leading-tight font-bold tracking-tight tabular-nums",
                saved >= 0 ? "text-hero-accent" : "text-destructive",
              )}
            >
              {saved >= 0 ? "+" : "−"}
              {formatMoney(Math.abs(saved))}
            </p>
            {savedBefore === null ? null : savedBefore > 0 ? (
              <DeltaPill
                change={report.comparison.saved.change}
                lowerIsBetter={false}
              />
            ) : (
              // Against a deficit or nothing saved, a percentage would read
              // backwards: show the change in rupees.
              <MoneyDeltaPill
                change={saved - savedBefore}
                lowerIsBetter={false}
              />
            )}
          </div>
        </div>
        {hasTrend ? (
          <div className="flex w-28 shrink-0 flex-col items-end sm:w-36">
            <div className="h-10 w-full">
              <Sparkline
                values={running}
                label="Spent so far this cycle, bills included, day by day"
              />
            </div>
            <p className="mt-1 text-[11px] text-hero-muted tabular-nums">
              Spent · day {f.todayIndex + 1} of {f.days.length}
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/** Spent this cycle against the budget and earlier cycles; or start one. */
async function SpentTile({
  ownerId,
  review,
}: {
  ownerId: string;
  review: number;
}) {
  const { now, nodes, report, salary } = await cycleStateFor(ownerId);
  const on = today();
  if (!report) {
    return (
      <Tile
        icon={CalendarClock}
        iconTone="brand"
        label="Pay cycle"
        figure="Not started"
        subtitle="Runs from one salary day to the next"
      >
        <StartCycleButton
          month={salary ? defaultCycleMonth(salary.day) : defaultCycleMonth(on)}
          periodStart={toWallClock(salary?.at ?? now)}
          salaryTransactionId={salary?.transactionId ?? null}
          label="Start a cycle"
          emphasis={review > 0 ? "default" : "postbox"}
        />
      </Tile>
    );
  }
  const { totals, comparison, budget, progress } = report;
  const f = cycleFigures(report, nodes, on);
  const hasPlanned = budget.planned > 0;
  const compareNote =
    comparison.spending.average !== null
      ? `avg ${formatMoney(comparison.spending.average)}`
      : comparison.spending.previous !== null
        ? "vs last cycle"
        : "First cycle";

  return (
    <Tile
      icon={Receipt}
      iconTone={hasPlanned ? f.budgetTone : "brand"}
      label="Spent this cycle"
      badge={
        comparison.spending.change !== null ? (
          <DeltaPill change={comparison.spending.change} lowerIsBetter />
        ) : undefined
      }
      figure={formatMoney(totals.spending)}
      subtitle={hasPlanned ? "All spending, bills included" : undefined}
    >
      {hasPlanned ? (
        <div className="space-y-2">
          <div
            role="img"
            aria-label={`${Math.round(f.usedPercent)}% of ${formatMoney(budget.planned)} budget used`}
            className="relative h-1.5 overflow-hidden rounded-full bg-muted"
          >
            <div
              className={cn(
                "h-full rounded-full",
                BAR_TONE[f.budgetTone] ?? "bg-primary",
              )}
              style={{ width: `${Math.min(100, Math.max(0, f.usedPercent))}%` }}
            />
            {progress.elapsed > 0 && progress.elapsed < 1 ? (
              <span
                aria-hidden="true"
                className="absolute inset-y-0 w-0.5 bg-foreground/45"
                style={{ left: `${f.elapsedPercent}%` }}
              />
            ) : null}
          </div>
          <p className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
            {/* Budget lines only: spending outside the plan counts in the
                headline above but not here. */}
            <span>
              {formatMoney(budget.planned - budget.left)} of{" "}
              {formatMoney(budget.planned)} budget used
            </span>
            <span>{compareNote}</span>
          </p>
        </div>
      ) : (
        <p className="border-t border-border/60 pt-2.5 text-xs text-muted-foreground tabular-nums">
          {comparison.spending.previous !== null
            ? `vs last cycle · ${compareNote}`
            : "First cycle with figures"}
        </p>
      )}
    </Tile>
  );
}

/** What is safe to spend today, with how the budget pace is holding up. */
async function SafeTile({ ownerId }: { ownerId: string }) {
  const { nodes, report } = await cycleStateFor(ownerId);
  const on = today();
  if (!report) {
    return (
      <Tile
        icon={Gauge}
        iconTone="slate"
        label="Safe to spend today"
        figure="—"
        subtitle="Start a cycle to see a daily figure"
      />
    );
  }
  const { budget, progress } = report;
  const f = cycleFigures(report, nodes, on);
  if (!f.hasBudget) {
    return (
      <Tile
        icon={Gauge}
        iconTone="slate"
        label="Safe to spend today"
        figure="—"
        subtitle="Plan a budget to see a daily figure"
      >
        <div className="border-t border-border/60 pt-1">
          <ArrowLink
            href="/app/finance/settlement"
            className="-my-1 text-muted-foreground"
          >
            Open the budget
          </ArrowLink>
        </div>
      </Tile>
    );
  }
  const statusLabel =
    f.budgetTone === "emerald"
      ? "On track"
      : f.budgetTone === "amber"
        ? "Fast pace"
        : "Over budget";
  const verdict =
    f.budgetTone === "emerald"
      ? f.paceGap !== null && f.paceGap > 0 && !progress.closed
        ? `${formatMoney(f.paceGap)} under pace`
        : "Within budget"
      : f.budgetTone === "amber"
        ? "Ahead of calendar"
        : "Budget used up";
  return (
    <Tile
      icon={Gauge}
      iconTone={f.budgetTone}
      label="Safe to spend today"
      badge={<Pill tone={f.budgetTone}>{statusLabel}</Pill>}
      figure={formatMoney(budget.perDay)}
      figureSuffix="/ day"
      subtitle={`${formatMoney(budget.left)} left · ${progress.daysLeft} ${progress.daysLeft === 1 ? "day" : "days"} left`}
    >
      <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs">
        <span
          className={cn(
            "min-w-0 truncate font-semibold tabular-nums",
            TINT_TEXT[f.budgetTone],
          )}
        >
          {verdict}
        </span>
        <ArrowLink
          href="/app/finance/settlement"
          className="-my-2 shrink-0 text-muted-foreground"
        >
          Budget
        </ArrowLink>
      </div>
    </Tile>
  );
}

/** What is still to pay across the credit-card bills. */
async function BillsTile({ ownerId, on }: { ownerId: string; on: string }) {
  const [data, dues] = await Promise.all([
    financeFor(ownerId),
    cardDuesFor(ownerId, on),
  ]);
  const cards = data.accounts.filter((a) => a.type === "credit_card");
  const allBills = cardBills(cards, dues);
  const bills = allBills.filter((b) => !b.due.paid);
  const toPay = bills.reduce((sum, b) => sum + b.due.remaining, 0);
  const billedTotal = allBills.reduce((sum, b) => sum + b.due.billed, 0);
  const paidPercent =
    billedTotal > 0
      ? Math.min(100, Math.max(0, ((billedTotal - toPay) / billedTotal) * 100))
      : 100;
  const overdue = bills.filter((b) => b.due.overdue).length;
  const next = bills[0];
  const dueSoon =
    next !== undefined && !next.due.overdue && next.due.daysLeft <= 7;
  const iconTone: Tone =
    overdue > 0
      ? "rose"
      : dueSoon
        ? "amber"
        : cards.length > 0 && bills.length === 0
          ? "emerald"
          : "slate";
  const badge =
    overdue > 0 ? (
      <Pill tone="rose">{overdue} overdue</Pill>
    ) : bills.length > 0 && next ? (
      <Pill tone={dueSoon ? "amber" : "slate"}>
        Due {formatDay(next.due.dueDay)}
      </Pill>
    ) : cards.length > 0 && allBills.length > 0 ? (
      <Pill tone="emerald">All paid</Pill>
    ) : undefined;

  return (
    <Tile
      icon={CreditCard}
      iconTone={iconTone}
      label="Card bills due"
      badge={badge}
      figure={formatMoney(toPay)}
      tone={overdue > 0 ? "rose" : undefined}
      subtitle={
        cards.length === 0
          ? "No credit cards yet"
          : bills.length === 0
            ? `${cards.length} ${cards.length === 1 ? "card" : "cards"} · nothing due`
            : `${bills.length} ${bills.length === 1 ? "card" : "cards"}${next ? ` · ${next.card.name}` : ""}`
      }
    >
      {allBills.length > 0 && billedTotal > 0 ? (
        <div className="space-y-2">
          <div
            role="img"
            aria-label={`${Math.round(paidPercent)}% of ${formatMoney(billedTotal)} billed paid`}
            className="h-1.5 overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-success"
              style={{ width: `${paidPercent}%` }}
            />
          </div>
          <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground tabular-nums">
            <span className="min-w-0 truncate">
              {Math.round(paidPercent)}% of {formatMoney(billedTotal)} paid
            </span>
            <ArrowLink
              href="/app/finance/settlement"
              className="-my-2 shrink-0 text-muted-foreground"
            >
              Settle
            </ArrowLink>
          </div>
        </div>
      ) : cards.length === 0 ? (
        <div className="border-t border-border/60 pt-1">
          <ArrowLink
            href="/app/finance/accounts"
            className="-my-1 text-muted-foreground"
          >
            Add a card
          </ArrowLink>
        </div>
      ) : (
        <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2.5 text-xs text-muted-foreground">
          <span>No statement due</span>
          <ArrowLink
            href="/app/finance/accounts"
            className="-my-2 shrink-0 text-muted-foreground"
          >
            Cards
          </ArrowLink>
        </div>
      )}
    </Tile>
  );
}

/** Transactions waiting for review; the page's one violet call to action. */
function ReviewTile({ count }: { count: number }) {
  return (
    <Tile
      icon={Inbox}
      iconTone={count > 0 ? "brand" : "emerald"}
      label="To review"
      badge={
        count > 0 ? (
          <Pill tone="slate">From mail</Pill>
        ) : (
          <Pill tone="emerald">All clear</Pill>
        )
      }
      figure={count}
      figureSuffix={count === 1 ? "transaction" : "transactions"}
      subtitle={
        count === 0
          ? "Nothing waiting from your mail"
          : "Imported alerts waiting to confirm"
      }
    >
      {count > 0 ? (
        <Link
          href={REVIEW_HREF}
          className={cn(
            buttonVariants({ variant: "accent" }),
            "flex w-full justify-between px-4 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
          )}
        >
          <span>Review {count}</span>
          <ArrowRight aria-hidden="true" className="size-4" />
        </Link>
      ) : (
        <div className="border-t border-border/60 pt-1">
          <ArrowLink
            href="/app/finance/transactions"
            className="-my-1 text-muted-foreground"
          >
            All transactions
          </ArrowLink>
        </div>
      )}
    </Tile>
  );
}

/** "Swiggy" -> "S": a monogram for a row without an icon. */
function initial(text: string) {
  return (text.trim()[0] ?? "?").toUpperCase();
}

/**
 * The latest transactions: a table from `md`, a list on a phone. Rows that
 * were read from a bank-alert email carry its postmark; typed-in rows do not.
 */
async function LatestTransactions({ ownerId }: { ownerId: string }) {
  const [data, rows, nodes] = await Promise.all([
    financeFor(ownerId),
    latestTransactionsFor(ownerId),
    nodesFor(ownerId),
  ]);
  const accountOf = (id: string | null) =>
    id ? data.accounts.find((a) => a.id === id) : undefined;
  const bankOf = (id: string | null) => {
    const institution = accountOf(id)?.institutionId;
    return data.institutions.find((i) => i.id === institution)?.name;
  };
  const categoryName = (id: string | null) =>
    (id && nodes.find((c) => c.id === id)?.name) || "Uncategorised";
  const newCount = rows.filter((r) => r.status === "needs_review").length;

  const stamp = (row: OverviewTransaction, size: number) => {
    if (!row.email) return null;
    const domain = row.email.fromAddress?.split("@")[1]?.split(".")[0];
    return (
      <SourceStamp
        size={size}
        source={bankOf(row.accountId) ?? domain ?? "Mail"}
        date={row.email.receivedAt}
        href="/app/finance/automation"
        detail={[
          row.email.fromAddress,
          row.email.subject,
          row.email.mailbox ? `in ${row.email.mailbox}` : null,
        ]
          .filter(Boolean)
          .join(" · ")}
      />
    );
  };
  const amount = (row: OverviewTransaction) => (
    <span
      className={cn(
        "font-semibold tabular-nums",
        row.direction === "credit" && "text-success",
      )}
    >
      {row.direction === "credit" ? "+" : "−"}
      {formatMoney(row.amount, row.currency)}
    </span>
  );

  return (
    <Panel
      title="Latest transactions"
      action={
        <div className="flex items-center gap-3">
          {newCount > 0 ? <Pill tone="amber">{newCount} to review</Pill> : null}
          <ArrowLink
            href="/app/finance/transactions"
            className="text-muted-foreground"
          >
            Show all
          </ArrowLink>
        </div>
      }
    >
      {rows.length === 0 ? (
        <p className="text-pretty border-t border-border p-4 text-sm text-muted-foreground sm:px-5">
          No transactions yet.
        </p>
      ) : (
        <>
          <ul className="border-t border-border md:hidden">
            {rows.map((row) => {
              const name = row.counterparty || row.description;
              return (
                <li
                  key={row.id}
                  style={ribbonStyle(row.accountId ?? row.id)}
                  className="flex min-h-16 items-center gap-3 border-b border-border px-4 py-2 last:border-b-0"
                >
                  <span
                    aria-hidden="true"
                    className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-(--ribbon)/12 text-sm font-bold text-(--ribbon)"
                  >
                    {initial(name)}
                  </span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-semibold">{name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                      {categoryName(row.categoryId)} ·{" "}
                      {formatDay(financeDayKey(row.occurredAt))}
                      {row.status === "needs_review" ? (
                        <>
                          {" "}
                          <Pill tone="amber">Needs review</Pill>
                        </>
                      ) : null}
                    </p>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    {stamp(row, 36)}
                    <span className="text-[15px]">{amount(row)}</span>
                  </div>
                </li>
              );
            })}
          </ul>

          <div className="hidden overflow-x-auto border-t border-border px-5 pb-2 md:block">
            <table className="w-full border-collapse text-sm">
              <thead>
                <tr className="text-left text-xs font-semibold text-muted-foreground">
                  <th scope="col" className="py-2 pr-4 font-semibold">
                    Date
                  </th>
                  <th scope="col" className="py-2 pr-4 font-semibold">
                    Description
                  </th>
                  <th scope="col" className="py-2 pr-4 font-semibold">
                    Account
                  </th>
                  <th
                    scope="col"
                    className="py-2 pr-4 text-right font-semibold"
                  >
                    Amount
                  </th>
                  <th scope="col" className="w-16 py-2 pl-4 font-semibold">
                    Source
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const account = accountOf(row.accountId);
                  return (
                    <tr
                      key={row.id}
                      style={ribbonStyle(row.accountId ?? row.id)}
                      className="h-14 border-t border-border"
                    >
                      <td className="pr-4 text-xs whitespace-nowrap text-muted-foreground">
                        {formatDay(financeDayKey(row.occurredAt))}
                      </td>
                      <td className="max-w-0 min-w-40 pr-4">
                        <span className="flex items-center gap-2">
                          <span className="truncate font-semibold">
                            {row.counterparty || row.description}
                          </span>
                          {row.status === "needs_review" ? (
                            <Pill tone="amber">Needs review</Pill>
                          ) : null}
                        </span>
                        <span className="block truncate text-xs text-muted-foreground">
                          {categoryName(row.categoryId)}
                        </span>
                      </td>
                      <td className="pr-4 text-xs whitespace-nowrap text-muted-foreground">
                        {account ? (
                          <span className="inline-flex items-center gap-2">
                            <span
                              aria-hidden="true"
                              className="size-2.5 rounded-full bg-(--ribbon)"
                            />
                            {account.name}
                          </span>
                        ) : (
                          "—"
                        )}
                      </td>
                      <td className="pr-4 text-right text-[15px] whitespace-nowrap">
                        {amount(row)}
                      </td>
                      <td className="pl-4">{stamp(row, 36)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Panel>
  );
}

/** Everything that wants attention, most urgent first. */
async function AlertsSection({
  ownerId,
  prefs,
}: {
  ownerId: string;
  prefs: Awaited<ReturnType<typeof loadPrefs>>;
}) {
  const data = await financeFor(ownerId);
  const [{ nodes, report, salary }, drift, uncategorised] = await Promise.all([
    cycleStateFor(ownerId),
    balanceDrift(ownerId, data.accounts),
    countUncategorised(ownerId),
  ]);
  const categoryName = (id: string | null) =>
    (id && nodes.find((c) => c.id === id)?.name) || "Uncategorised";
  const accountName = (id: string) =>
    data.accounts.find((a) => a.id === id)?.name ?? "An account";

  const alerts: Alert[] = [];
  if (salary) {
    alerts.push({
      tone: "emerald",
      icon: BadgeIndianRupee,
      text: `Salary of ${formatMoney(salary.amount)} credited ${formatDay(salary.day)}. Settle your bills and start the ${monthLabel(defaultCycleMonth(salary.day))} cycle.`,
      href: "/app/finance/settlement",
    });
  }
  if (report) {
    for (const line of report.budget.lines) {
      if (line.pace === "over") {
        alerts.push({
          tone: "rose",
          icon: Target,
          text: `${categoryName(line.categoryId)} is ${formatMoney(-line.left)} over its ${formatMoney(line.planned)} budget.`,
          href: "/app/finance/settlement",
        });
      } else if (line.ratio * 100 >= prefs.budgetAlertPercent) {
        alerts.push({
          tone: "amber",
          icon: Target,
          text: `${categoryName(line.categoryId)} has used ${Math.round(line.ratio * 100)}% of its budget with ${report.progress.daysLeft} days to go.`,
          href: "/app/finance/settlement",
        });
      } else if (line.pace === "ahead") {
        alerts.push({
          tone: "amber",
          icon: Target,
          text: `${categoryName(line.categoryId)} is spending fast: ${Math.round(line.ratio * 100)}% gone, ${Math.round(report.progress.elapsed * 100)}% of the cycle.`,
          href: "/app/finance/settlement",
        });
      }
    }
    const feeIds = new Set(
      nodes
        .filter((c) => c.kind === "expense" && /charges|fees/i.test(c.name))
        .map((c) => c.id),
    );
    const fees = report.rows
      .filter(
        (r) =>
          r.direction === "debit" && r.categoryId && feeIds.has(r.categoryId),
      )
      .reduce((sum, r) => sum + r.amount, 0);
    if (fees > 0) {
      alerts.push({
        tone: "rose",
        icon: Receipt,
        text: `${formatMoney(fees)} paid in bank and card charges this cycle.`,
        href: "/app/finance/transactions" as Route,
      });
    }
    const large = report.rows.filter(
      (r) => r.direction === "debit" && r.amount >= prefs.largeSpendThreshold,
    );
    if (large.length > 0) {
      alerts.push({
        tone: "slate",
        icon: AlertTriangle,
        text: `${large.length} ${large.length === 1 ? "spend" : "spends"} of ${formatMoney(prefs.largeSpendThreshold)} or more this cycle, ${formatMoney(large.reduce((sum, r) => sum + r.amount, 0))} in all.`,
        href: "/app/finance/transactions" as Route,
      });
    }
  }
  for (const limit of creditLimits(data)) {
    if (limit.usage.percent <= HIGH_USE_PERCENT) continue;
    alerts.push({
      tone: "rose",
      icon: Gauge,
      text: `${limit.name} has ${Math.round(limit.usage.percent)}% of its ${formatMoney(limit.usage.limit)} limit used, ${formatMoney(limit.usage.available)} left. A charge past it can be declined or cost an over-limit fee.`,
      href: "/app/finance/accounts",
    });
  }
  for (const item of drift) {
    alerts.push({
      tone: "amber",
      icon: Scale,
      text: `${accountName(item.accountId)} shows ${formatMoney(item.stored)}, but the bank's last figure works out to ${formatMoney(item.expected)}. A transaction may be missing or doubled.`,
      href: "/app/finance/accounts",
    });
  }
  if (uncategorised > 0) {
    alerts.push({
      tone: "slate",
      icon: Tags,
      text: `${uncategorised} ${uncategorised === 1 ? "transaction has" : "transactions have"} no category, so the budget can't count ${uncategorised === 1 ? "it" : "them"}.`,
      href: "/app/finance/transactions?uncategorised=1" as Route,
    });
  }

  return alerts.length > 0 ? <AlertList alerts={alerts} /> : null;
}

type Alert = {
  tone: Tone;
  icon: LucideIcon;
  text: string;
  href: Route;
};

/** Alerts shown before the rest fold behind "Show more", so a long list
 * does not push the cycle and its figures off a phone's first screen. */
const ALERTS_SHOWN = 3;

function AlertList({ alerts }: { alerts: Alert[] }) {
  const shown = alerts.slice(0, ALERTS_SHOWN);
  const rest = alerts.slice(ALERTS_SHOWN);
  const urgent = alerts.some((a) => a.tone === "rose");
  return (
    <Panel
      title="Needs attention"
      action={<Pill tone={urgent ? "rose" : "amber"}>{alerts.length}</Pill>}
    >
      <ul className="border-t border-border">
        {shown.map((alert) => (
          <li
            key={alert.text}
            className="border-b border-border last:border-b-0"
          >
            <AlertLink alert={alert} />
          </li>
        ))}
      </ul>
      {rest.length > 0 ? (
        <details className="group border-t border-border">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-center gap-1.5 px-4 py-2 text-xs font-medium text-muted-foreground hover:bg-muted/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring group-open:border-b group-open:border-border [&::-webkit-details-marker]:hidden">
            <span className="group-open:hidden">Show {rest.length} more</span>
            <span className="hidden group-open:inline">Show fewer</span>
            <ChevronDown
              aria-hidden="true"
              className="size-3.5 transition-transform group-open:rotate-180"
            />
          </summary>
          <ul>
            {rest.map((alert) => (
              <li
                key={alert.text}
                className="border-b border-border last:border-b-0"
              >
                <AlertLink alert={alert} />
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Panel>
  );
}

function AlertLink({ alert }: { alert: Alert }) {
  const Icon = alert.icon;
  return (
    <div className="flex items-stretch">
      <Link
        href={alert.href}
        className="flex min-h-14 min-w-0 flex-1 items-start gap-3 py-3 pr-1 pl-4 text-sm hover:bg-muted/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:pl-5"
      >
        <Icon
          aria-hidden="true"
          className={cn(
            "mt-0.5 size-4 shrink-0",
            TINT_TEXT[alert.tone] ?? "text-muted-foreground",
          )}
        />
        <span className="min-w-0 flex-1 leading-snug">{alert.text}</span>
        <ArrowRight
          aria-hidden="true"
          className="mt-0.5 size-3.5 shrink-0 text-muted-foreground"
        />
      </Link>
      <Link
        href={askAssistantHref(alert.text)}
        aria-label="Ask the assistant about this"
        title="Ask the assistant about this"
        className="flex w-11 shrink-0 items-center justify-center text-muted-foreground hover:bg-muted/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
      >
        <Sparkles aria-hidden="true" className="size-4" />
      </Link>
    </div>
  );
}

/** Opens a new assistant chat with a question about one alert in the box. */
function askAssistantHref(text: string): Route {
  const ask = `This came up under "Needs attention" on my finance overview: "${text}" Look into the records behind it and tell me what is causing it and what I could do.`;
  return `/app/finance/assistant?ask=${encodeURIComponent(ask)}` as Route;
}

/** Hues for the top categories, in order; the rest fold into "Other". */
const CATEGORY_TONES: Tone[] = ["sky", "amber", "emerald", "teal", "rose"];

const PACE_ORDER: { pace: BudgetPace; tone: Tone }[] = [
  { pace: "over", tone: "rose" },
  { pace: "ahead", tone: "amber" },
  { pace: "ok", tone: "emerald" },
];

/**
 * The cycle's figures, worked out once per request and shared by every
 * panel that shows a part of them.
 */
function cycleFigures(report: CycleReport, nodes: CategoryNode[], on: string) {
  const { budget, progress, totals, cycle } = report;
  const hasBudget = budget.lines.length > 0;
  const usedPercent =
    budget.planned > 0
      ? ((budget.planned - budget.left) / budget.planned) * 100
      : 0;
  const elapsedPercent = progress.elapsed * 100;
  const budgetTone: Tone =
    usedPercent >= 100
      ? "rose"
      : usedPercent > elapsedPercent + 5
        ? "amber"
        : "emerald";

  // The cycle day by day, by calendar day so it lines up with each row's day.
  const firstDay = financeDayKey(cycle.periodStart);
  const length = Math.max(1, daysBetween(firstDay, progress.lastDay) + 1);
  const days = Array.from({ length }, (_, i) => addDays(firstDay, i));
  const daily = dailySpend(report.rows, nodes, days);
  const todayIndex = Math.min(
    length - 1,
    Math.max(0, daysBetween(firstDay, on)),
  );
  const projected =
    (daily.slice(0, todayIndex + 1).reduce((a, b) => a + b, 0) /
      (todayIndex + 1)) *
    length;
  const paceGap = hasBudget ? Math.round(budget.planned - projected) : null;
  const needsShare =
    totals.spending > 0
      ? (Math.max(0, totals.needs) / totals.spending) * 100
      : 0;

  return {
    hasBudget,
    usedPercent,
    elapsedPercent,
    budgetTone,
    days,
    daily,
    todayIndex,
    projected,
    paceGap,
    needsShare,
  };
}

/**
 * Where the money is going, in tabs: the pace of day-to-day spending and the
 * categories it went to. Card spending lives on the Insights page.
 */
async function SpendingPanel({ ownerId, on }: { ownerId: string; on: string }) {
  const { nodes, report } = await cycleStateFor(ownerId);
  if (!report) return null;
  const categoryName = (id: string | null) =>
    (id && nodes.find((c) => c.id === id)?.name) || "Uncategorised";

  const { progress, totals, comparison, categories, budget } = report;
  const f = cycleFigures(report, nodes, on);
  const top = categories.slice(0, CATEGORY_TONES.length);
  const rest = categories
    .slice(CATEGORY_TONES.length)
    .reduce((sum, c) => sum + c.amount, 0);
  const slices: Segment[] = [
    ...top.map((entry, i) => {
      const c = comparison.byCategory.get(entry.categoryId);
      return {
        key: entry.categoryId ?? "none",
        label: categoryName(entry.categoryId),
        value: entry.amount,
        tone: CATEGORY_TONES[i],
        note: c ? <DeltaPill change={c.change} lowerIsBetter /> : null,
      };
    }),
    ...(rest > 0
      ? [{ key: "other", label: "Other", value: rest, tone: "slate" as Tone }]
      : []),
  ];

  return (
    <Panel
      title="Spending this cycle"
      description="Day-to-day spending; settled bills are left out."
      className="h-full"
      action={
        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-1">
          {f.paceGap !== null && !progress.closed ? (
            <Pill tone={f.paceGap >= 0 ? "emerald" : "rose"}>
              {f.paceGap >= 0
                ? `${formatMoney(f.paceGap)} under`
                : `${formatMoney(-f.paceGap)} over`}
            </Pill>
          ) : null}
          <ArrowLink
            href="/app/finance/insights"
            className="text-muted-foreground"
          >
            Insights
          </ArrowLink>
        </div>
      }
    >
      <Tabs
        defaultValue="pace"
        className="gap-4 border-t border-border p-4 sm:p-5"
      >
        <TabsList aria-label="Spending views" className="h-11 sm:h-9">
          <TabsTrigger value="pace" className="min-h-9 px-4">
            <Activity aria-hidden="true" className="size-3.5" />
            Pace
          </TabsTrigger>
          <TabsTrigger value="categories" className="min-h-9 px-4">
            <PieChart aria-hidden="true" className="size-3.5" />
            Categories
          </TabsTrigger>
        </TabsList>

        <TabsContent value="pace">
          <PaceChart
            daily={f.daily}
            dayLabels={f.days.map(formatDay)}
            today={f.todayIndex}
            planned={f.hasBudget ? budget.planned : null}
            closed={progress.closed}
          />
        </TabsContent>

        <TabsContent value="categories" className="space-y-5">
          {slices.length > 0 ? (
            <DonutChart
              segments={slices}
              title="Spending by category"
              centerLabel="Spent"
            />
          ) : (
            <p className="text-pretty text-sm text-muted-foreground">
              No spending recorded this cycle yet.
            </p>
          )}
          {totals.spending > 0 ? (
            <div className="space-y-1.5 border-t border-border pt-4">
              <p className="text-xs font-semibold text-muted-foreground">
                Needs against wants
              </p>
              <div
                className="flex h-2.5 gap-0.5 overflow-hidden rounded-full bg-muted"
                role="img"
                aria-label={`Needs ${Math.round(f.needsShare)}%, wants ${100 - Math.round(f.needsShare)}%`}
              >
                <div
                  className="rounded-l-full bg-chart-1"
                  style={{ width: `${f.needsShare}%` }}
                />
                <div className="flex-1 rounded-r-full bg-chart-2" />
              </div>
              <p className="flex flex-wrap justify-between gap-x-4 gap-y-1 text-xs tabular-nums">
                <span>
                  <span
                    aria-hidden="true"
                    className="mr-1.5 inline-block size-2 rounded-full bg-chart-1"
                  />
                  Needs {formatMoney(totals.needs)} · {Math.round(f.needsShare)}
                  %
                </span>
                <span>
                  <span
                    aria-hidden="true"
                    className="mr-1.5 inline-block size-2 rounded-full bg-chart-2"
                  />
                  Wants {formatMoney(totals.wants)} ·{" "}
                  {100 - Math.round(f.needsShare)}%
                </span>
              </p>
            </div>
          ) : null}
        </TabsContent>
      </Tabs>
    </Panel>
  );
}

/** Each budget line against the calendar, riskiest first. */
async function BudgetPanel({ ownerId }: { ownerId: string }) {
  const { nodes, report } = await cycleStateFor(ownerId);
  if (!report || report.budget.lines.length === 0) return null;
  const { budget, progress } = report;
  const categoryName = (id: string | null) =>
    (id && nodes.find((c) => c.id === id)?.name) || "Uncategorised";
  // Riskiest first: over, then fastest-spending.
  const lines = [...budget.lines].sort((a, b) => b.ratio - a.ratio);
  const paceCounts = PACE_ORDER.map((entry) => ({
    ...entry,
    count: budget.lines.filter((l) => l.pace === entry.pace).length,
  })).filter((entry) => entry.count > 0);

  return (
    <Panel
      title="Budget"
      description="Each category against its plan."
      className="h-full"
      action={
        <ArrowLink
          href="/app/finance/settlement"
          className="text-muted-foreground"
        >
          Open the budget
        </ArrowLink>
      }
    >
      <div className="space-y-4 border-t border-border p-4 sm:p-5">
        {paceCounts.length > 0 ? (
          <div className="flex flex-wrap gap-2">
            {paceCounts.map((entry) => (
              <Pill key={entry.pace} tone={entry.tone}>
                {entry.count} {PACE_LABEL[entry.pace].toLowerCase()}
              </Pill>
            ))}
          </div>
        ) : null}
        <ul className="grid gap-x-8 gap-y-4 md:grid-cols-2">
          {lines.map((line) => (
            <li key={line.id} className="min-w-0 space-y-1.5">
              <p className="flex items-center justify-between gap-2 text-sm">
                <span className="truncate font-semibold">
                  {categoryName(line.categoryId)}
                </span>
                {line.planned > 0 ? (
                  <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
                    {Math.round(line.ratio * 100)}%
                  </span>
                ) : null}
              </p>
              <BudgetMeter
                planned={line.planned}
                spent={line.spent}
                pace={line.pace}
                elapsed={progress.elapsed}
                label={categoryName(line.categoryId)}
              />
            </li>
          ))}
        </ul>
      </div>
    </Panel>
  );
}
