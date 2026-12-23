import {
  Building2,
  CalendarCheck,
  ChevronDown,
  CircleCheck,
  Gauge,
  HandCoins,
  Landmark,
  Layers,
  type LucideIcon,
  Scale,
  Wallet,
} from "lucide-react";
import Link from "next/link";
import { IconTile } from "@/components/brand/primitives";
import type { Tone } from "@/components/brand/tone";
import { usageTone } from "@/components/brand/tone";
import { Skeleton } from "@/components/ui/skeleton";
import { currentCycle, dayStart, loadCycleRows } from "@/lib/finance/analytics";
import { directSpend, topLevelSpend } from "@/lib/finance/budget";
import type { CardDue } from "@/lib/finance/cards";
import {
  cycleEnd,
  daysBetween,
  formatDay,
  monthLabel,
  sortCycles,
} from "@/lib/finance/cycle";
import {
  ACCOUNT_TYPE_LABEL,
  billBalance,
  cardUsage,
  financeTotals,
  formatDayWithYear,
  formatMoney,
  formatRate,
  groupUsage,
  isDeposit,
  isLiability,
  type LimitUsage,
  liabilitiesOwed,
  MATURITY_NOTICE_DAYS,
} from "@/lib/finance/model";
import type { FinanceData } from "@/lib/finance/queries";
import { ribbonStyle } from "@/lib/ribbon";
import { cn } from "@/lib/utils";
import { CardBillPaidButton } from "./card-bill-button";
import {
  DeltaPill,
  DonutChart,
  MeterRow,
  RadialBars,
  type Segment,
  StackedBar,
  toneFill,
} from "./overview-charts";
import { cardDuesFor, cyclesFor, financeFor, nodesFor } from "./overview-data";
import { ArrowLink } from "./overview-motion";

type Account = FinanceData["accounts"][number];

/** The accounts money is spent from day to day. */
const LIQUID_TYPES = ["savings", "current", "cash"] as const;

function isLiquid(account: Account) {
  return (LIQUID_TYPES as readonly string[]).includes(account.type);
}

/** Token-based tints for state: a soft fill with the state's own ink. */
const TINT: Partial<Record<Tone, string>> = {
  rose: "bg-destructive/10 text-destructive",
  amber: "bg-warning/10 text-warning",
  emerald: "bg-success/10 text-success",
  sky: "bg-info/10 text-info",
};

/** Ink for an icon or figure in a state colour. */
export const TINT_TEXT: Partial<Record<Tone, string>> = {
  rose: "text-destructive",
  amber: "text-warning",
  emerald: "text-success",
  sky: "text-info",
};

/** A small state pill on tokens: tinted fill, state-coloured text. */
export function Pill({
  tone = "slate",
  className,
  children,
}: {
  tone?: Tone;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <span
      className={cn(
        "inline-flex min-h-6 shrink-0 items-center whitespace-nowrap rounded-full px-2.5 text-xs font-semibold",
        TINT[tone] ?? "bg-muted text-muted-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** "HDFC Bank · ••1234", leaving out whatever the account does not have. */
function accountDetail(account: Account, bankName: Map<string, string>) {
  return [
    bankName.get(account.institutionId ?? ""),
    account.last4 ? `••${account.last4}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
}

function bankNames(data: FinanceData) {
  return new Map(data.institutions.map((i) => [i.id, i.name]));
}

/** A panel on the overview: a titled sheet with an optional figure or action. */
export function Panel({
  title,
  description,
  icon: _icon,
  tone: _tone,
  action,
  className,
  children,
  ...props
}: {
  title: string;
  description?: React.ReactNode;
  /** Accepted for callers that still pass them; the header no longer draws them. */
  icon?: LucideIcon;
  tone?: Tone;
  action?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
} & Omit<React.HTMLAttributes<HTMLElement>, "title">) {
  return (
    <section
      aria-label={title}
      className={cn("surface overflow-hidden rounded-2xl", className)}
      {...props}
    >
      <header className="flex items-start gap-3 p-4 sm:px-5">
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-bold text-balance">{title}</h2>
          {description ? (
            <p className="text-pretty mt-0.5 text-xs text-muted-foreground">
              {description}
            </p>
          ) : null}
        </div>
        {action ? <div className="shrink-0">{action}</div> : null}
      </header>
      {children}
    </section>
  );
}

/**
 * The page's one hero tile: net worth, a proportional asset-and-liability
 * breakdown (in hand, deposits when present, and owed), and the streamed
 * cycle savings strip at the foot.
 */
export function NetWorthHero({
  data,
  children,
}: {
  data: FinanceData;
  children?: React.ReactNode;
}) {
  const totals = financeTotals(data.accounts, data.limitGroups);
  const owed = totals.outstanding + totals.loans;
  const net = totals.held - owed;
  const inHand = data.accounts
    .filter(isLiquid)
    .reduce((sum, a) => sum + a.balance, 0);
  const deposits = totals.held - inHand;
  const hasDeposits = deposits !== 0;

  const segments = [
    {
      key: "in-hand",
      label: "In hand",
      value: inHand,
      barValue: Math.max(0, inHand),
      dot: "bg-chart-1",
      bar: "bg-chart-1",
    },
    ...(hasDeposits
      ? [
          {
            key: "deposits",
            label: "Deposits",
            value: deposits,
            barValue: Math.max(0, deposits),
            dot: "bg-chart-4",
            bar: "bg-chart-4",
          },
        ]
      : []),
    {
      key: "owed",
      label: "Owed",
      value: owed,
      barValue: Math.max(0, owed),
      dot: owed > 0 ? "bg-destructive/75" : "bg-muted-foreground/35",
      bar: "bg-destructive/70",
    },
  ];
  const barTotal = segments.reduce((sum, s) => sum + s.barValue, 0);

  return (
    <section
      aria-label="Net worth"
      className="flex h-full flex-col rounded-2xl bg-hero p-5 text-hero-foreground shadow-soft sm:p-6"
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <IconTile icon={Landmark} tone="brand" size="xs" />
          <p className="text-xs font-semibold text-hero-muted sm:text-[13px]">
            Net worth
          </p>
        </div>
        <ArrowLink
          href="/app/finance/accounts"
          className="-my-2 text-hero-muted"
        >
          Accounts
        </ArrowLink>
      </div>

      <p
        className={cn(
          "mt-3 text-[34px] leading-none font-bold tracking-tight tabular-nums sm:text-[42px]",
          net < 0 && "text-destructive",
        )}
      >
        {formatMoney(net)}
      </p>

      <div className="mt-5 space-y-3">
        {barTotal > 0 ? (
          <div
            role="img"
            aria-label={segments
              .map((s) => `${s.label} ${formatMoney(s.value)}`)
              .join(", ")}
            className="flex h-2 gap-1 overflow-hidden rounded-full bg-muted/80"
          >
            {segments
              .filter((s) => s.barValue > 0)
              .map((s) => (
                <span
                  key={s.key}
                  className={cn("h-full min-w-1.5 rounded-full", s.bar)}
                  style={{ width: `${(s.barValue / barTotal) * 100}%` }}
                />
              ))}
          </div>
        ) : null}

        <dl
          className={cn(
            "grid grid-cols-2 gap-x-4 gap-y-2.5",
            hasDeposits && "sm:grid-cols-3",
          )}
        >
          {segments.map((s) => (
            <div key={s.key} className="min-w-0">
              <dt className="flex items-center gap-1.5 text-xs text-hero-muted">
                <span
                  aria-hidden="true"
                  className={cn("size-2 shrink-0 rounded-full", s.dot)}
                />
                <span className="truncate">{s.label}</span>
              </dt>
              <dd
                className={cn(
                  "mt-0.5 truncate text-sm font-semibold tabular-nums",
                  s.key === "owed" && s.value === 0 && "text-hero-muted",
                )}
              >
                {formatMoney(s.value)}
              </dd>
            </div>
          ))}
        </dl>
      </div>

      {children}
    </section>
  );
}

type Row = {
  account: Account;
  /** What the figure is: held, or owed. */
  amount: number;
  owed: boolean;
  note: string;
};

const TYPE_ORDER: Record<string, number> = {
  savings: 0,
  current: 1,
  cash: 2,
  credit_card: 3,
  fixed_deposit: 4,
  recurring_deposit: 5,
  loan: 6,
};

/** Every account in the order a person reaches for it: spendable first. */
function accountRows(data: FinanceData): Row[] {
  const bankName = bankNames(data);
  return [...data.accounts]
    .sort(
      (a, b) =>
        (TYPE_ORDER[a.type] ?? 9) - (TYPE_ORDER[b.type] ?? 9) ||
        b.balance - a.balance,
    )
    .map((account) => {
      const owed = isLiability(account.type);
      const bank = accountDetail(account, bankName);
      return {
        account,
        owed,
        amount:
          account.type === "credit_card"
            ? billBalance(account, data.accounts)
            : account.balance,
        note: owed
          ? `${ACCOUNT_TYPE_LABEL[account.type]} · owed`
          : [ACCOUNT_TYPE_LABEL[account.type], bank]
              .filter(Boolean)
              .join(" · "),
      };
    });
}

/** How many accounts the desktop card lists before "Show all". */
const ACCOUNTS_SHOWN = 6;

/** Accounts as a card beside the chart: ribbon band, name, amount right. */
export function AccountsPanel({ data }: { data: FinanceData }) {
  const rows = accountRows(data);
  const shown = rows.slice(0, ACCOUNTS_SHOWN);
  return (
    <Panel
      title="Accounts"
      description={`${shown.length} of ${rows.length}`}
      action={
        <ArrowLink
          href="/app/finance/accounts"
          className="text-muted-foreground"
        >
          Show all
        </ArrowLink>
      }
    >
      {shown.length > 0 ? (
        <ul>
          {shown.map(({ account, amount, owed, note }) => (
            <li
              key={account.id}
              style={ribbonStyle(account.id)}
              className="border-t border-border px-4 py-3 sm:px-5"
            >
              <span
                aria-hidden="true"
                className="mb-1.5 block h-1.5 w-7 rounded bg-(--ribbon)"
              />
              <div className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate text-sm font-semibold">
                  {account.name}
                </span>
                <span
                  className={cn(
                    "shrink-0 text-[15px] font-semibold tabular-nums",
                    !owed && amount < 0 && "text-destructive",
                  )}
                >
                  {formatMoney(amount)}
                </span>
              </div>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {note}
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-pretty border-t border-border p-4 text-sm text-muted-foreground sm:px-5">
          No accounts yet.{" "}
          <Link
            href="/app/finance/accounts"
            className="font-medium text-foreground hover:underline"
          >
            Add one
          </Link>
        </p>
      )}
    </Panel>
  );
}

/** Accounts as a swipeable row of cards for a phone; each carries its ribbon. */
export function AccountsRow({ data }: { data: FinanceData }) {
  const rows = accountRows(data);
  if (rows.length === 0) return null;
  return (
    <section aria-label="Accounts" className="min-w-0">
      <div className="mb-2 flex items-center justify-between gap-3">
        <h2 className="text-base font-bold text-balance">Accounts</h2>
        <ArrowLink
          href="/app/finance/accounts"
          className="text-muted-foreground"
        >
          Show all
        </ArrowLink>
      </div>
      <ul className="-mx-4 flex snap-x snap-mandatory gap-3 overflow-x-auto px-4 pb-2 [scrollbar-width:none]">
        {rows.map(({ account, amount, owed, note }) => (
          <li
            key={account.id}
            style={ribbonStyle(account.id)}
            className="surface min-h-24 w-40 shrink-0 snap-start overflow-hidden rounded-2xl"
          >
            <span aria-hidden="true" className="block h-1.5 bg-(--ribbon)" />
            <div className="flex flex-col gap-1 p-3">
              <span className="truncate text-xs font-semibold text-muted-foreground">
                {account.name}
              </span>
              <span
                className={cn(
                  "text-right text-lg font-bold tabular-nums",
                  !owed && amount < 0 && "text-destructive",
                )}
              >
                {formatMoney(amount)}
              </span>
              <span className="truncate text-right text-xs text-muted-foreground">
                {owed ? "Owed" : note.split(" · ")[0]}
              </span>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** Where card spending is measured: the pay cycle running now, else this month. */
async function spendWindow(ownerId: string, on: string, now: Date) {
  const cycles = await cyclesFor(ownerId);
  const cycle = currentCycle(cycles, now);
  if (cycle) {
    const previous = sortCycles(cycles)
      .filter((c) => c.periodStart.getTime() < cycle.periodStart.getTime())
      .at(-1);
    return {
      label: `${monthLabel(cycle.month)} cycle`,
      start: cycle.periodStart,
      end: cycleEnd(cycles, cycle),
      previousStart: previous?.periodStart ?? null,
      versus: "last cycle",
      empty: "this cycle",
    };
  }
  const month = on.slice(0, 7);
  const [year, m] = month.split("-").map(Number);
  const previousMonth =
    m === 1 ? `${year - 1}-12` : `${year}-${String(m - 1).padStart(2, "0")}`;
  return {
    label: "This month",
    start: dayStart(`${month}-01`),
    end: null,
    previousStart: dayStart(`${previousMonth}-01`),
    versus: "last month",
    empty: "this month",
  };
}

/** Card colours, in order of spend; the rest repeat. */
const CARD_TONES: Tone[] = [
  "rose",
  "violet",
  "sky",
  "amber",
  "teal",
  "emerald",
];

/** Hues for the top categories, in order; the rest fold into "Other". */
const CATEGORY_TONES: Tone[] = ["amber", "sky", "violet", "emerald", "rose"];

/**
 * What was spent on the credit cards this cycle, card by card and by
 * category. Loads on its own, since the spending is a query.
 */
export async function CardSpend({
  ownerId,
  on,
}: {
  ownerId: string;
  /** Today, `YYYY-MM-DD`. */
  on: string;
}) {
  const data = await financeFor(ownerId);
  const cards = data.accounts.filter((a) => a.type === "credit_card");
  if (cards.length === 0) return null;
  const now = new Date();
  const period = await spendWindow(ownerId, on, now);
  // The earlier period is cut at the same point, so a cycle half gone is
  // not set against a whole one.
  const elapsed = now.getTime() - period.start.getTime();
  const [nodes, rows, earlierRows] = await Promise.all([
    nodesFor(ownerId),
    loadCycleRows(ownerId, period.start, period.end),
    period.previousStart
      ? loadCycleRows(
          ownerId,
          period.previousStart,
          new Date(
            Math.min(
              period.previousStart.getTime() + elapsed,
              period.start.getTime(),
            ),
          ),
        )
      : null,
  ]);

  const cardIds = new Set(cards.map((c) => c.id));
  const onCards = <T extends { accountId: string | null }>(list: T[]) =>
    list.filter((r) => r.accountId && cardIds.has(r.accountId));
  const sum = (map: Map<string | null, number>) =>
    [...map.values()].reduce((a, b) => a + b, 0);

  const cardRows = onCards(rows);
  const spent = sum(directSpend(cardRows, nodes));
  const earlier = earlierRows
    ? sum(directSpend(onCards(earlierRows), nodes))
    : null;
  const change = earlier && earlier > 0 ? spent / earlier - 1 : null;
  const purchases = cardRows.filter((r) => r.direction === "debit").length;

  const perCard: Segment[] = cards
    .map((card) => ({
      key: card.id,
      label: card.name,
      value: sum(
        directSpend(
          cardRows.filter((r) => r.accountId === card.id),
          nodes,
        ),
      ),
    }))
    .sort((a, b) => b.value - a.value)
    .map((entry, i) => ({
      ...entry,
      tone: CARD_TONES[i % CARD_TONES.length],
    }));

  const categoryName = (id: string | null) =>
    (id && nodes.find((c) => c.id === id)?.name) || "Uncategorised";
  const byCategory = topLevelSpend(directSpend(cardRows, nodes), nodes).filter(
    (c) => c.amount > 0,
  );
  const top = byCategory.slice(0, CATEGORY_TONES.length);
  const rest = byCategory
    .slice(CATEGORY_TONES.length)
    .reduce((total, c) => total + c.amount, 0);
  const slices: Segment[] = [
    ...top.map((c, i) => ({
      key: c.categoryId ?? "none",
      label: categoryName(c.categoryId),
      value: c.amount,
      tone: CATEGORY_TONES[i],
    })),
    ...(rest > 0
      ? [{ key: "other", label: "Other", value: rest, tone: "slate" as Tone }]
      : []),
  ];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-x-6 gap-y-4">
        <div className="min-w-0 space-y-1">
          <p className="text-xs font-semibold text-muted-foreground">
            Spent on cards · {period.label}
          </p>
          <p className="text-2xl font-bold tracking-tight tabular-nums">
            {formatMoney(spent)}
          </p>
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-xs text-muted-foreground">
            {change !== null ? (
              <>
                <DeltaPill change={change} lowerIsBetter />
                <span>
                  vs {formatMoney(earlier ?? 0)} by now {period.versus}
                </span>
                <span aria-hidden="true">·</span>
              </>
            ) : null}
            <span>
              {purchases} {purchases === 1 ? "purchase" : "purchases"}
            </span>
          </div>
        </div>
      </div>

      {spent > 0 ? (
        <div className="grid gap-6 border-t border-border pt-5 md:grid-cols-2">
          <div className="min-w-0 space-y-4">
            <p className="text-sm font-semibold">By card</p>
            <RadialBars
              segments={perCard}
              title="Card spending by card"
              centerLabel="Spent"
            />
          </div>
          <div className="min-w-0 space-y-4">
            <p className="text-sm font-semibold">By category</p>
            <DonutChart
              segments={slices}
              title="Card spending by category"
              centerLabel="Spent"
            />
          </div>
        </div>
      ) : (
        <p className="text-pretty border-t border-border pt-4 text-sm text-muted-foreground">
          Nothing spent on your cards {period.empty} yet.
        </p>
      )}
    </div>
  );
}

/** Stand-in while a panel loads. */
export function PanelSkeleton({ className }: { className?: string }) {
  return (
    <Skeleton aria-busy="true" className={cn("h-64 rounded-2xl", className)} />
  );
}

/** "Due in 4 days", "Due today", "3d overdue", "Paid" or "Marked paid". */
function dueLabel(due: CardDue) {
  return due.markedPaid
    ? "Marked paid"
    : due.paid
      ? "Paid"
      : due.overdue
        ? `${-due.daysLeft}d overdue`
        : due.daysLeft === 0
          ? "Due today"
          : due.daysLeft === 1
            ? "Due tomorrow"
            : `Due in ${due.daysLeft} days`;
}

function dueTone(due: CardDue): Tone {
  return due.paid
    ? "emerald"
    : due.overdue || due.daysLeft <= 2
      ? "rose"
      : due.daysLeft <= 7
        ? "amber"
        : "sky";
}

/**
 * The credit cards and their current statements: what is left to pay, then
 * one row per card, soonest due first, each with its ribbon. Loads on its
 * own, since each bill is a query.
 */
export async function WalletPanel({
  ownerId,
  on,
}: {
  ownerId: string;
  /** Today, `YYYY-MM-DD`. */
  on: string;
}) {
  const [data, dues] = await Promise.all([
    financeFor(ownerId),
    cardDuesFor(ownerId, on),
  ]);
  const cards = data.accounts
    .filter((a) => a.type === "credit_card")
    .sort(
      (a, b) => billBalance(b, data.accounts) - billBalance(a, data.accounts),
    );
  if (cards.length === 0) return null;

  const bills = cardBills(cards, dues);
  const billed = new Set(bills.map((b) => b.card.id));
  const unbilled = cards.filter((c) => !billed.has(c.id));
  const overdue = bills.filter((b) => !b.due.paid && b.due.overdue).length;
  const dueSoon = bills.filter(
    (b) => !b.due.paid && !b.due.overdue && b.due.daysLeft <= 7,
  ).length;
  const toPay = bills
    .filter((b) => !b.due.paid)
    .reduce((total, b) => total + b.due.remaining, 0);
  const billedTotal = bills.reduce((total, b) => total + b.due.billed, 0);
  const paidPercent =
    billedTotal > 0 ? ((billedTotal - toPay) / billedTotal) * 100 : 100;

  return (
    <Panel
      title="Cards and bills"
      description={`${cards.length} ${cards.length === 1 ? "credit card" : "credit cards"}`}
      action={
        overdue > 0 ? (
          <Pill tone="rose">{overdue} overdue</Pill>
        ) : dueSoon > 0 ? (
          <Pill tone="amber">{dueSoon} due this week</Pill>
        ) : bills.length > 0 && toPay === 0 ? (
          <Pill tone="emerald">All paid</Pill>
        ) : null
      }
    >
      {bills.length > 0 ? (
        <div className="space-y-1.5 border-t border-border px-4 py-4 sm:px-5">
          <p className="flex items-baseline justify-between gap-3">
            <span
              className={cn(
                "text-2xl font-bold tracking-tight tabular-nums",
                overdue > 0 && "text-destructive",
              )}
            >
              {formatMoney(toPay)}
            </span>
            <span className="text-xs text-muted-foreground">
              to pay of {formatMoney(billedTotal)} billed
            </span>
          </p>
          <div
            role="img"
            aria-label={`${Math.round(paidPercent)}% of the current bills paid`}
            className="h-1.5 overflow-hidden rounded-full bg-muted"
          >
            <div
              className="h-full rounded-full bg-success"
              style={{ width: `${paidPercent}%` }}
            />
          </div>
        </div>
      ) : null}
      <ul className="divide-y divide-border border-t border-border">
        {bills.map(({ card, due }) => (
          <BillRow key={card.id} card={card} due={due} />
        ))}
        {unbilled.map((card) => {
          const usage = cardUsage(card, data.limitGroups, data.accounts);
          return (
            <li
              key={card.id}
              style={ribbonStyle(card.id)}
              className="flex min-h-16 items-center gap-3 px-4 py-3 sm:px-5"
            >
              <span
                aria-hidden="true"
                className="h-8 w-1.5 shrink-0 rounded bg-(--ribbon)"
              />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-semibold">{card.name}</p>
                <p className="truncate text-xs text-muted-foreground">
                  {usage
                    ? `${Math.round(usage.percent)}% of limit used`
                    : "No statement yet"}
                </p>
              </div>
              <span className="shrink-0 text-[15px] font-semibold tabular-nums">
                {formatMoney(billBalance(card, data.accounts))}
              </span>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}

/** Each card with a bill to track, unpaid first, soonest due first. */
export function cardBills<Due extends CardDue>(
  cards: readonly Account[],
  dues: ReadonlyMap<string, Due>,
) {
  return cards
    .flatMap((card) => {
      const due = dues.get(card.id);
      return due ? [{ card, due }] : [];
    })
    .sort(
      (a, b) =>
        Number(a.due.paid) - Number(b.due.paid) ||
        a.due.daysLeft - b.due.daysLeft,
    );
}

/**
 * One card's statement: how much is left to pay, and how long until it is
 * due. An unpaid bill can be marked paid by hand, and a mark taken back.
 */
export function BillRow({
  card,
  due,
  meter,
  action,
}: {
  card: Account;
  due: CardDue;
  /** Replaces the amount and bar, as the settlement's live plan does. */
  meter?: React.ReactNode;
  /** Shown beside Mark paid, as the settlement's "Plan payment" is. */
  action?: React.ReactNode;
}) {
  const name = card.name;
  const paidShare =
    due.paid || due.billed === 0
      ? 100
      : Math.min(100, (due.paidSince / due.billed) * 100);
  const tone = dueTone(due);
  return (
    <li
      style={ribbonStyle(card.id)}
      className="flex min-h-16 items-center gap-3 px-4 py-3.5 sm:px-5"
    >
      <div
        className={cn(
          "flex size-11 shrink-0 flex-col items-center justify-center rounded-xl text-center leading-none",
          TINT[tone],
        )}
      >
        {due.paid ? (
          <CircleCheck aria-hidden="true" className="size-5" />
        ) : (
          <>
            <span className="text-base font-semibold tabular-nums">
              {Math.abs(due.daysLeft)}
            </span>
            <span className="text-xs font-medium">
              {due.overdue ? "late" : due.daysLeft === 1 ? "day" : "days"}
            </span>
          </>
        )}
      </div>
      <div className="min-w-0 flex-1 space-y-1.5">
        {meter ?? (
          <>
            <p className="flex items-baseline justify-between gap-3 text-sm">
              <span className="flex min-w-0 items-center gap-2 font-semibold">
                <span
                  aria-hidden="true"
                  className="size-2.5 shrink-0 rounded-full bg-(--ribbon)"
                />
                <span className="truncate">{name}</span>
              </span>
              <span className="shrink-0 text-[15px] font-semibold tabular-nums">
                {formatMoney(due.paid ? due.billed : due.remaining)}
              </span>
            </p>
            <div
              role="img"
              aria-label={`${formatMoney(due.paidSince)} paid of ${formatMoney(due.billed)}`}
              className="h-1 overflow-hidden rounded-full bg-muted"
            >
              <div
                className="h-full rounded-full bg-success"
                style={{ width: `${paidShare}%` }}
              />
            </div>
          </>
        )}
        <p className="flex justify-between gap-3 text-xs text-muted-foreground">
          <span className="truncate">
            Due {formatDay(due.dueDay)}
            {due.paidSince > 0 && !due.paid
              ? ` · ${formatMoney(due.paidSince)} paid`
              : ""}
          </span>
          <span className="shrink-0">{dueLabel(due)}</span>
        </p>
        {!due.paid || due.markedPaid ? (
          <div className="flex flex-wrap justify-end gap-2">
            {action}
            <CardBillPaidButton
              cardId={card.id}
              cardName={name}
              amount={formatMoney(due.remaining)}
              marked={due.markedPaid}
            />
          </div>
        ) : null}
      </div>
    </li>
  );
}

/** Utilisation at which a limit is flagged, matching `usageTone`'s red band. */
export const HIGH_USE_PERCENT = 85;

export type CreditLimit = {
  id: string;
  /** A shared pool rather than one card's own limit. */
  shared: boolean;
  name: string;
  detail: string;
  usage: LimitUsage;
};

/**
 * Each shared pool as one line, and each card that shares nothing as its
 * own, most used first.
 */
export function creditLimits(data: FinanceData): CreditLimit[] {
  const bankName = bankNames(data);
  const cards = data.accounts.filter((a) => a.type === "credit_card");
  return (
    [
      ...data.limitGroups.map((group) => {
        const members = cards.filter((c) => c.limitGroupId === group.id);
        return {
          id: group.id,
          shared: true,
          name: group.name,
          detail:
            members.length > 0
              ? `Shared by ${members.map((m) => m.name).join(", ")}`
              : "No cards yet",
          usage: groupUsage(group, data.accounts),
        };
      }),
      ...cards.flatMap((card) => {
        if (card.limitGroupId) return [];
        const usage = cardUsage(card, data.limitGroups, data.accounts);
        if (!usage) return [];
        return [
          {
            id: card.id,
            shared: false,
            name: card.name,
            detail: bankName.get(card.institutionId ?? "") ?? "",
            usage,
          },
        ];
      }),
    ]
      // A zero limit reads as fully used; it is a missing figure, not a maxed card.
      .filter((limit) => limit.usage.limit > 0)
      .sort((a, b) => b.usage.percent - a.usage.percent)
  );
}

/** One fold of the holdings: its name, a summary and a figure, then the detail. */
function HoldingItem({
  icon: Icon,
  title,
  summary,
  figure,
  defaultOpen = false,
  children,
}: {
  icon: LucideIcon;
  title: string;
  summary: React.ReactNode;
  figure: React.ReactNode;
  defaultOpen?: boolean;
  children: React.ReactNode;
}) {
  return (
    <details
      open={defaultOpen}
      className="group border-b border-border last:border-b-0"
    >
      <summary className="flex min-h-16 cursor-pointer list-none items-center gap-3 px-4 py-3.5 outline-none hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset sm:px-5 [&::-webkit-details-marker]:hidden">
        <span
          aria-hidden="true"
          className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"
        >
          <Icon className="size-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="block text-sm font-semibold">{title}</span>
          <span className="block truncate text-xs font-normal text-muted-foreground">
            {summary}
          </span>
        </span>
        <span className="shrink-0 text-[15px] font-semibold tabular-nums">
          {figure}
        </span>
        <ChevronDown
          aria-hidden="true"
          className="size-4 shrink-0 text-muted-foreground transition-transform group-open:rotate-180"
        />
      </summary>
      <div className="border-t border-border">{children}</div>
    </details>
  );
}

/**
 * What is held and owed beyond the day-to-day: net worth, credit limits,
 * deposits and loans, each folded to one line. A fold that needs attention,
 * a limit nearly used up or a deposit about to mature, starts open.
 */
export function HoldingsPanel({
  data,
  on,
}: {
  data: FinanceData;
  /** Today, `YYYY-MM-DD`. */
  on: string;
}) {
  const limits = creditLimits(data);
  const highLimits = limits.filter((l) => l.usage.percent > HIGH_USE_PERCENT);
  const deposits = depositsOf(data, on);
  const maturing = deposits.filter(
    (d) =>
      d.days !== null &&
      d.days <= MATURITY_NOTICE_DAYS &&
      d.account.balance > 0,
  );

  return (
    <Panel
      title="Holdings"
      description="Net worth, credit, deposits and loans"
      icon={Scale}
    >
      <div className="border-t border-border">
        <NetWorthItem data={data} />
        <CreditLimitsItem data={data} limits={limits} high={highLimits} />
        <DepositsItem data={data} deposits={deposits} maturing={maturing} />
        <LoansItem data={data} />
      </div>
    </Panel>
  );
}

function CreditLimitsItem({
  data,
  limits,
  high,
}: {
  data: FinanceData;
  limits: CreditLimit[];
  high: CreditLimit[];
}) {
  if (limits.length === 0) return null;
  const totals = financeTotals(data.accounts, data.limitGroups);
  const used =
    totals.totalCredit > 0
      ? ((totals.totalCredit - totals.availableCredit) / totals.totalCredit) *
        100
      : 0;

  return (
    <HoldingItem
      defaultOpen={high.length > 0}
      icon={Gauge}
      title="Credit limits"
      summary={
        high.length > 0
          ? `${high.length} nearly used up`
          : `${Math.round(used)}% used across ${limits.length} ${limits.length === 1 ? "limit" : "limits"}`
      }
      figure={
        <span className="flex flex-col items-end leading-tight">
          {formatMoney(totals.availableCredit)}
          <span className="text-xs font-normal text-muted-foreground">
            available
          </span>
        </span>
      }
    >
      <ul className="divide-y divide-border">
        {limits.map((limit) => {
          const tone = usageTone(limit.usage.percent);
          return (
            <li key={limit.id} className="space-y-1.5 px-4 py-3.5 sm:px-5">
              <div className="flex items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-1.5 text-sm font-medium">
                    {limit.shared ? (
                      <Layers
                        aria-hidden="true"
                        className="size-3.5 shrink-0 text-muted-foreground"
                      />
                    ) : null}
                    <span className="truncate">{limit.name}</span>
                  </p>
                  {limit.detail ? (
                    <p className="truncate text-xs text-muted-foreground">
                      {limit.detail}
                    </p>
                  ) : null}
                </div>
                <Pill tone={tone}>{Math.round(limit.usage.percent)}% used</Pill>
              </div>
              <div
                role="img"
                aria-label={`${limit.name}: ${Math.round(limit.usage.percent)}% of the limit used`}
                className="h-1.5 overflow-hidden rounded-full bg-muted"
              >
                <div
                  className={cn("h-full rounded-full", toneFill[tone])}
                  style={{ width: `${limit.usage.percent}%` }}
                />
              </div>
              <p className="flex justify-between gap-3 text-xs text-muted-foreground tabular-nums">
                <span>
                  <span className="font-semibold text-foreground">
                    {formatMoney(limit.usage.available)}
                  </span>{" "}
                  available
                </span>
                <span>of {formatMoney(limit.usage.limit)}</span>
              </p>
            </li>
          );
        })}
      </ul>
    </HoldingItem>
  );
}

type Deposit = { account: Account; days: number | null };

/** Fixed and recurring deposits, soonest to mature first. */
function depositsOf(data: FinanceData, on: string): Deposit[] {
  return data.accounts
    .filter((a) => isDeposit(a.type))
    .map((account) => ({
      account,
      days: account.maturityDate ? daysBetween(on, account.maturityDate) : null,
    }))
    .sort(
      (a, b) =>
        (a.days ?? Number.POSITIVE_INFINITY) -
        (b.days ?? Number.POSITIVE_INFINITY),
    );
}

function DepositsItem({
  data,
  deposits,
  maturing,
}: {
  data: FinanceData;
  deposits: Deposit[];
  maturing: Deposit[];
}) {
  if (deposits.length === 0) return null;
  const bankName = bankNames(data);
  const total = deposits.reduce(
    (sum, d) => sum + Math.max(0, d.account.balance),
    0,
  );
  const next = deposits.find((d) => d.days !== null && d.days >= 0);

  return (
    <HoldingItem
      defaultOpen={maturing.length > 0}
      icon={Landmark}
      title="Deposits"
      summary={
        maturing.length > 0
          ? `${maturing.length} maturing within ${MATURITY_NOTICE_DAYS} days`
          : next?.account.maturityDate
            ? `${deposits.length} fixed and recurring · next matures ${formatDayWithYear(next.account.maturityDate)}`
            : `${deposits.length} fixed and recurring`
      }
      figure={formatMoney(total)}
    >
      <ul className="divide-y divide-border">
        {deposits.map(({ account, days }) => {
          const detail = [
            ACCOUNT_TYPE_LABEL[account.type],
            accountDetail(account, bankName),
            account.interestRate != null
              ? formatRate(account.interestRate)
              : null,
          ]
            .filter(Boolean)
            .join(" · ");
          const near = days !== null && days <= MATURITY_NOTICE_DAYS;
          return (
            <li
              key={account.id}
              className="flex items-center gap-3 px-4 py-3.5 sm:px-5"
            >
              <CalendarCheck
                aria-hidden="true"
                className="size-4 shrink-0 text-muted-foreground"
              />
              <div className="min-w-0 flex-1 space-y-0.5">
                <p className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate font-medium">
                    {account.name}
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums">
                    {formatMoney(account.balance)}
                  </span>
                </p>
                <p className="truncate text-xs text-muted-foreground">
                  {detail}
                </p>
                {account.maturityDate && days !== null ? (
                  <p className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>
                      {days <= 0 ? "Matured" : "Matures"}{" "}
                      {formatDayWithYear(account.maturityDate)}
                    </span>
                    {near ? (
                      <Pill tone={days <= 0 ? "amber" : "sky"}>
                        {days <= 0
                          ? "Move or renew"
                          : days === 1
                            ? "Tomorrow"
                            : `In ${days} days`}
                      </Pill>
                    ) : null}
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>
    </HoldingItem>
  );
}

function LoansItem({ data }: { data: FinanceData }) {
  const loans = data.accounts.filter((a) => a.type === "loan");
  if (loans.length === 0) return null;
  const bankName = bankNames(data);
  const owed = loans.reduce((sum, a) => sum + Math.max(0, a.balance), 0);
  const emi = loans.reduce((sum, a) => sum + (a.installment ?? 0), 0);

  return (
    <HoldingItem
      icon={HandCoins}
      title="Loans"
      summary={`${loans.length} ${loans.length === 1 ? "loan" : "loans"}${emi > 0 ? ` · ${formatMoney(emi)} a month in EMIs` : ""}`}
      figure={formatMoney(owed)}
    >
      <ul className="divide-y divide-border">
        {loans.map((loan) => {
          const repaid =
            loan.loanAmount && loan.loanAmount > 0
              ? Math.min(
                  100,
                  Math.max(
                    0,
                    ((loan.loanAmount - loan.balance) / loan.loanAmount) * 100,
                  ),
                )
              : null;
          const detail = [
            accountDetail(loan, bankName),
            loan.interestRate != null ? formatRate(loan.interestRate) : null,
            loan.installment
              ? `EMI ${formatMoney(loan.installment)}${loan.dueDay ? ` on the ${loan.dueDay}${ordinal(loan.dueDay)}` : ""}`
              : null,
          ]
            .filter(Boolean)
            .join(" · ");
          return (
            <li key={loan.id} className="space-y-1.5 px-4 py-3.5 sm:px-5">
              <p className="flex items-baseline justify-between gap-3 text-sm">
                <span className="min-w-0 truncate font-medium">
                  {loan.name}
                </span>
                <span className="shrink-0 font-semibold tabular-nums">
                  {formatMoney(loan.balance)}
                </span>
              </p>
              {repaid !== null ? (
                <div
                  role="img"
                  aria-label={`${Math.round(repaid)}% repaid`}
                  className="h-1.5 overflow-hidden rounded-full bg-muted"
                >
                  <div
                    className="h-full rounded-full bg-success"
                    style={{ width: `${repaid}%` }}
                  />
                </div>
              ) : null}
              <p className="flex justify-between gap-3 text-xs text-muted-foreground">
                <span className="min-w-0 truncate">{detail}</span>
                {repaid !== null ? (
                  <span className="shrink-0 tabular-nums">
                    {Math.round(repaid)}% repaid
                  </span>
                ) : null}
              </p>
            </li>
          );
        })}
      </ul>
    </HoldingItem>
  );
}

function ordinal(n: number) {
  if (n % 100 >= 11 && n % 100 <= 13) return "th";
  return ["th", "st", "nd", "rd"][n % 10] ?? "th";
}

/** Everything held less everything owed, and how it splits by bank. */
function NetWorthItem({ data }: { data: FinanceData }) {
  const totals = financeTotals(data.accounts, data.limitGroups);
  const netPosition = totals.held - totals.outstanding - totals.loans;
  const owedTotal = totals.outstanding + totals.loans;

  // What the money held sits in: spendable accounts, cash, and deposits.
  const heldIn = (types: readonly string[]) =>
    data.accounts
      .filter((a) => types.includes(a.type))
      .reduce((sum, a) => sum + Math.max(0, a.balance), 0);
  const holdings: Segment[] = [
    {
      key: "liquid",
      label: "In hand",
      value: heldIn(LIQUID_TYPES),
      tone: "emerald",
    },
    {
      key: "deposits",
      label: "Deposits",
      value: heldIn(["fixed_deposit", "recurring_deposit"]),
      tone: "violet",
    },
  ];

  const bankRows = [
    ...data.institutions.map((institution) => ({
      id: institution.id,
      name: institution.name,
      accounts: data.accounts.filter((a) => a.institutionId === institution.id),
    })),
    {
      id: "cash",
      name: "Cash",
      accounts: data.accounts.filter((a) => a.institutionId === null),
    },
  ]
    .filter((bank) => bank.accounts.length > 0)
    .map((bank) => ({
      ...bank,
      held: bank.accounts
        .filter((a) => !isLiability(a.type))
        .reduce((sum, a) => sum + Math.max(0, a.balance), 0),
      owed: liabilitiesOwed(bank.accounts),
    }));
  const bankMax = Math.max(
    1,
    ...bankRows.map((bank) => Math.max(bank.held, bank.owed)),
  );

  return (
    <HoldingItem
      icon={Scale}
      title="Net worth"
      summary="Everything you hold, less cards and loans"
      figure={
        <span className={cn(netPosition < 0 && "text-destructive")}>
          {formatMoney(netPosition)}
        </span>
      }
    >
      <div className="space-y-5 px-4 py-4 sm:px-5">
        <div className="space-y-3">
          <MeterRow
            label="Held"
            value={totals.held}
            max={Math.max(totals.held, owedTotal)}
            tone="emerald"
          />
          <MeterRow
            label="Owed"
            value={owedTotal}
            max={Math.max(totals.held, owedTotal)}
            tone="rose"
            detail={
              owedTotal > 0
                ? `${formatMoney(totals.outstanding)} on cards${totals.loans > 0 ? `, ${formatMoney(totals.loans)} on loans` : ""}`
                : "Nothing owed. Every card is clear."
            }
          />
        </div>
        <StackedBar
          segments={holdings}
          title="Money held by kind"
          className="border-t border-border pt-4"
        />
        <ul className="space-y-4 border-t border-border pt-4">
          {bankRows.map((bank) => (
            <li key={bank.id} className="flex items-start gap-3">
              <span
                aria-hidden="true"
                className="flex size-9 shrink-0 items-center justify-center rounded-xl bg-muted text-muted-foreground"
              >
                {bank.id === "cash" ? (
                  <Wallet className="size-4" />
                ) : (
                  <Building2 className="size-4" />
                )}
              </span>
              <div className="min-w-0 flex-1 space-y-1.5">
                <p className="flex items-baseline justify-between gap-3 text-sm">
                  <span className="min-w-0 truncate font-medium">
                    {bank.name}
                  </span>
                  <span className="shrink-0 font-semibold tabular-nums">
                    {formatMoney(bank.held)}
                  </span>
                </p>
                <div className="space-y-1">
                  <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                    <div
                      className="h-full rounded-full bg-success"
                      style={{ width: `${(bank.held / bankMax) * 100}%` }}
                    />
                  </div>
                  {bank.owed > 0 ? (
                    <div className="h-1.5 overflow-hidden rounded-full bg-muted">
                      <div
                        className="h-full rounded-full bg-destructive"
                        style={{ width: `${(bank.owed / bankMax) * 100}%` }}
                      />
                    </div>
                  ) : null}
                </div>
                <p className="flex justify-between gap-3 text-xs text-muted-foreground">
                  <span>
                    {bank.accounts.length}{" "}
                    {bank.accounts.length === 1 ? "account" : "accounts"}
                  </span>
                  {bank.owed > 0 ? (
                    <span className="text-destructive tabular-nums">
                      {formatMoney(bank.owed)} owed
                    </span>
                  ) : null}
                </p>
              </div>
            </li>
          ))}
        </ul>
      </div>
    </HoldingItem>
  );
}
