import {
  AlertTriangle,
  BadgeIndianRupee,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleCheck,
  ClipboardCheck,
  Landmark,
  LayoutTemplate,
  type LucideIcon,
  Pencil,
  PiggyBank,
  Receipt,
  Repeat,
  Scale,
  Trash2,
} from "lucide-react";
import type { Metadata, Route } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { redirect } from "next/navigation";
import {
  IconTile,
  PageHeader,
  StatusPill,
} from "@/components/brand/primitives";
import type { Tone } from "@/components/brand/tone";
import { buttonVariants } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { hasApp } from "@/lib/app-access";
import { auth } from "@/lib/auth";
import {
  type CycleReport,
  currentCycle,
  cycleReport,
  dayStart,
  loadCardBillLines,
  loadCardDues,
  loadCategoryNodes,
  loadCycles,
  pendingSalary,
  today,
} from "@/lib/finance/analytics";
import { accountChoices } from "@/lib/finance/batch";
import { billCycles } from "@/lib/finance/cards";
import {
  addDays,
  cycleEnd,
  defaultCycleMonth,
  formatDay,
  formatMoment,
  lastWeekday,
  monthLabel,
  neighbours,
  shiftMonth,
  toWallClock,
} from "@/lib/finance/cycle";
import {
  amountInputValue,
  billCards,
  financeDayKey,
  formatMoney,
  isLiability,
  parseMonth,
  projectSettlement,
} from "@/lib/finance/model";
import {
  loadCategories,
  loadFinance,
  loadRecurringBills,
  loadSettlement,
  loadTemplates,
} from "@/lib/finance/queries";
import {
  coveredBills,
  cycleTitle,
  heroFigures,
  shortMonth,
} from "@/lib/finance/settlement-sheet";
import { single } from "@/lib/list-query";
import { cn } from "@/lib/utils";
import { BudgetMeter, PACE_LABEL } from "../_components/budget-meter";
import {
  AiSummary,
  EditCycleButton,
  StartCycleButton,
  SweepUnspentButton,
} from "../_components/cycle-controls";
import { CycleMenu, RefreshChip } from "../_components/cycle-menu";
import { DashboardLauncher } from "../_components/dashboard-launcher";
import { cardBills } from "../_components/overview-accounts";
import { SettlementBalances } from "../_components/settlement-balances";
import { SettlementBoard } from "../_components/settlement-board";
import { SettlementHero } from "../_components/settlement-flow";
import {
  BeamCallout,
  StaggerItem,
  StaggerList,
} from "../_components/settlement-motion";
import {
  SaveTemplateButton,
  TemplatesList,
} from "../_components/settlement-templates";
import type { BudgetView, CardPrompt } from "../_components/settlement-types";
import {
  RecurringBillAddButton,
  RecurringBillsList,
  type SettlementLookups,
} from "../_components/settlement-view";
import { deleteSettlement } from "../settlement-actions";
import { buildLineViews } from "./line-views";

export const metadata: Metadata = {
  title: "Settlement",
  description:
    "Each pay cycle's bills, transfers and budget, from one salary day to the next.",
};

export const dynamic = "force-dynamic";

const BASE_PATH = "/app/finance/settlement";

/** A card holding one sheet: title and totals on top, the rows below. */
function SheetCard({
  icon,
  tone,
  title,
  description,
  action,
  children,
}: {
  icon: LucideIcon;
  tone: Tone;
  title: string;
  description: React.ReactNode;
  action: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section aria-label={title} className="overflow-hidden surface rounded-2xl">
      <header className="flex items-center gap-3 border-b border-border px-4 py-3.5 sm:px-5">
        <IconTile icon={icon} tone={tone} size="sm" />
        <div className="min-w-0 flex-1">
          <h2 className="text-base font-semibold tracking-tight text-balance">
            {title}
          </h2>
          <p className="truncate text-xs text-muted-foreground">
            {description}
          </p>
        </div>
        {action}
      </header>
      {children}
    </section>
  );
}

const plural = (n: number, one: string, many: string) =>
  `${n} ${n === 1 ? one : many}`;

export default async function FinanceSettlementPage({
  searchParams,
}: PageProps<"/app/finance/settlement">) {
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session?.user) redirect("/login");
  if (!(await hasApp(session.user, "finance"))) redirect("/app");
  const ownerId = session.user.id;
  const query = await searchParams;
  const now = new Date();
  const on = today();
  const [cycles, nodes] = await Promise.all([
    loadCycles(ownerId),
    loadCategoryNodes(ownerId),
  ]);
  // Without a month asked for, the cycle running today: on salary day, once
  // it is started, that is the new one even though the calendar month isn't.
  const runningMonth =
    currentCycle(cycles, now)?.month ?? defaultCycleMonth(on);
  const month = parseMonth(single(query.month)) ?? runningMonth;

  const [data, categories, recurring, settlement, salary, templates] =
    await Promise.all([
      loadFinance(ownerId),
      loadCategories(ownerId),
      loadRecurringBills(ownerId),
      loadSettlement(ownerId, month),
      pendingSalary(ownerId, cycles, nodes, now),
      loadTemplates(ownerId),
    ]);
  const templateChoices = templates.map(({ id, name }) => ({ id, name }));
  const cycle = cycles.find((c) => c.month === month) ?? null;
  // Card bills are where each card stands today. Each shows on the cycle
  // whose sheet pays it (paid since its statement, or planned), and a bill
  // no sheet pays yet on the cycle running now: November's payments keep
  // November's bills there once December is running.
  const [dues, billLines] = await Promise.all([
    loadCardDues(ownerId, data.accounts, on),
    loadCardBillLines(ownerId),
  ]);
  const owners = billCycles(
    [...dues].map(([key, due]) => ({
      key,
      cardIds: due.cardIds,
      since: dayStart(addDays(due.statementDay, 1)),
    })),
    billLines,
    new Map(
      cycles.map((c) => [
        c.id,
        { start: c.periodStart, end: cycleEnd(cycles, c) },
      ]),
    ),
  );
  const bills = cardBills(
    data.accounts.filter((a) => a.type === "credit_card"),
    dues,
  ).filter(({ card }) => {
    const owner = owners.get(card.id);
    return owner ? owner === cycle?.id : month === runningMonth;
  });
  const report = cycle
    ? await cycleReport(ownerId, cycles, cycle, nodes, now)
    : null;

  const lookups: SettlementLookups = {
    accounts: accountChoices(data.accounts, data.institutions),
    categories: categories.map(({ id, parentId, kind, name }) => ({
      id,
      parentId,
      kind,
      name,
    })),
  };

  const label = monthLabel(month);
  const monthHref = (m: string) => `${BASE_PATH}?month=${m}` as Route;
  // Step between started cycles in order; past either end, a month not
  // started yet.
  const around = cycle ? neighbours(cycles, cycle.id) : null;
  const previousMonth = around?.previous?.month ?? shiftMonth(month, -1);
  const followingMonth = around?.next?.month ?? shiftMonth(month, 1);
  // A cycle for this month starts on salary day: when the salary credit found
  // for it arrived, else now when today belongs to it, else the morning of
  // the payday the calendar suggests.
  const startAt =
    salary && defaultCycleMonth(salary.day) === month
      ? toWallClock(salary.at)
      : defaultCycleMonth(on) === month
        ? toWallClock(now)
        : `${lastWeekday(month)}T09:00`;
  const salaryBanner =
    salary && defaultCycleMonth(salary.day) !== cycle?.month ? (
      <BeamCallout>
        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:gap-4">
          <IconTile icon={BadgeIndianRupee} tone="emerald" size="sm" />
          <p className="min-w-0 flex-1 text-sm">
            <span className="font-semibold">
              Salary of {formatMoney(salary.amount)} credited{" "}
              {formatDay(salary.day)}.
            </span>{" "}
            <span className="text-muted-foreground">
              Settle your bills and start the{" "}
              {monthLabel(defaultCycleMonth(salary.day))} cycle from that day.
            </span>
          </p>
          <StartCycleButton
            month={defaultCycleMonth(salary.day)}
            periodStart={toWallClock(salary.at)}
            salaryTransactionId={salary.transactionId}
            label="Start the cycle"
            templates={templateChoices}
          />
        </div>
      </BeamCallout>
    ) : null;

  const stepClass = cn(
    buttonVariants({ variant: "ghost", size: "icon" }),
    "size-11 rounded-none sm:size-9",
  );
  const monthNav = (
    <nav
      aria-label="Cycle"
      className="inline-flex items-center overflow-hidden rounded-xl border border-border bg-card shadow-soft"
    >
      <Link
        href={monthHref(previousMonth)}
        aria-label="Previous cycle"
        className={stepClass}
      >
        <ChevronLeft className="size-4" />
      </Link>
      <span className="border-x border-border px-3.5 text-center text-[13.5px] font-semibold leading-11 sm:leading-9">
        <span className="sm:hidden">
          {shortMonth(month)} {month.slice(0, 4)}
        </span>
        <span className="hidden sm:inline">{label}</span>
      </span>
      <Link
        href={monthHref(followingMonth)}
        aria-label="Next cycle"
        className={stepClass}
      >
        <ChevronRight className="size-4" />
      </Link>
    </nav>
  );
  const prevName = monthLabel(shiftMonth(month, -1)).split(" ")[0];
  const nextName = label.split(" ")[0];

  const accountName = new Map(data.accounts.map((a) => [a.id, a.name]));
  const recurringSection = (
    <SheetCard
      icon={Repeat}
      tone="slate"
      title="Recurring bills"
      description="Every new cycle starts with these."
      action={<RecurringBillAddButton lookups={lookups} />}
    >
      <RecurringBillsList bills={recurring} lookups={lookups} />
    </SheetCard>
  );

  const templatesSection = (
    <SheetCard
      icon={LayoutTemplate}
      tone="violet"
      title="Templates"
      description="Whole cycles, bills and budget, to reuse."
      action={
        settlement && settlement.items.length > 0 ? (
          <SaveTemplateButton
            settlementId={settlement.settlement.id}
            label={label}
            templates={templates}
          />
        ) : null
      }
    >
      <TemplatesList
        templates={templates}
        settlementId={settlement?.settlement.id ?? null}
        label={label}
      />
    </SheetCard>
  );

  if (data.accounts.length === 0) {
    return (
      <div className="space-y-4 sm:space-y-6">
        <PageHeader title="Settlement" />
        <div className="surface flex flex-col items-center gap-3 rounded-2xl px-4 py-10 text-center sm:py-14">
          <IconTile icon={Landmark} tone="amber" size="lg" />
          <h2 className="text-lg font-semibold tracking-tight text-balance">
            Add an account first
          </h2>
          <p className="text-pretty text-sm text-muted-foreground">
            Bills are paid from your accounts, so start by adding your banks and
            cards.
          </p>
          <Link
            href="/app/finance/accounts"
            className={cn(buttonVariants({ size: "sm" }), "")}
          >
            Go to accounts
          </Link>
        </div>
      </div>
    );
  }

  const controlsRow = (right: React.ReactNode, middle: React.ReactNode) => (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
        {monthNav}
        {middle}
      </div>
      <div className="flex items-center gap-2">{right}</div>
    </div>
  );

  if (!settlement || !cycle || !report) {
    const salaryForThis =
      salary && defaultCycleMonth(salary.day) === month ? salary : null;
    const before = await loadSettlement(ownerId, shiftMonth(month, -1));
    const sum = (rows: { amount: number | null }[]) =>
      rows.reduce((t, r) => t + (r.amount ?? 0), 0);
    const fixed = recurring.filter((r) => r.type !== "bill_settlement");
    const prevItems = before?.items.map((v) => v.item) ?? [];
    const sendLines = prevItems.filter((i) => i.sendLater && i.repeats);
    const budgetLines = prevItems.filter((i) => i.section === "budget");
    const owing = [...dues.values()].filter((d) => !d.paid && d.remaining > 0);
    const chips: [string, string][] = [
      [
        plural(owing.length, "card bill", "card bills"),
        formatMoney(sum(owing.map((d) => ({ amount: d.remaining })))),
      ],
      [
        plural(fixed.length, "fixed bill", "fixed bills"),
        formatMoney(sum(fixed)),
      ],
      ["Send later", formatMoney(sum(sendLines))],
      [
        plural(budgetLines.length, "budget line", "budget lines"),
        formatMoney(sum(budgetLines)),
      ],
    ];
    return (
      <div className="space-y-4 sm:space-y-5">
        {controlsRow(
          <RefreshChip loadedAt={Date.now()} />,
          <StatusPill tone="slate">Not started</StatusPill>,
        )}
        {salaryForThis ? null : salaryBanner}
        <section
          aria-label={`Start ${label}`}
          className="mx-auto mt-3 flex w-full max-w-[680px] flex-col items-center gap-3.5 rounded-[18px] bg-hero p-5 text-center sm:p-9"
        >
          <IconTile icon={BadgeIndianRupee} tone="emerald" size="lg" />
          {salaryForThis ? (
            <StatusPill tone="emerald" dot>
              Salary received · {formatMoment(salaryForThis.at)}
            </StatusPill>
          ) : null}
          <h1 className="text-xl font-bold tracking-tight text-balance sm:text-2xl">
            Settle {prevName} &amp; start {nextName}
          </h1>
          <p className="max-w-[520px] text-pretty text-sm leading-relaxed text-muted-foreground sm:text-[14px]">
            {salaryForThis ? (
              <>
                <strong className="text-foreground">
                  {formatMoney(salaryForThis.amount)}
                </strong>{" "}
                landed on {formatDay(salaryForThis.day)}.{" "}
              </>
            ) : (
              "Start it on the day the salary arrives. "
            )}
            Starting this cycle brings in your card statements, fixed bills,
            family set-aside and {prevName}&rsquo;s budget, pre-filled to tweak.
          </p>
          <ul className="grid w-full grid-cols-2 gap-2.5 text-left sm:grid-cols-4">
            {chips.map(([k, v]) => (
              <li
                key={k}
                className="rounded-[13px] border border-border bg-muted/70 px-3 py-2.5"
              >
                <p className="text-[11.5px] font-semibold text-muted-foreground">
                  {k}
                </p>
                <p className="mt-0.5 text-[14.5px] font-bold tabular-nums">
                  {v}
                </p>
              </li>
            ))}
          </ul>
          <StartCycleButton
            month={month}
            periodStart={startAt}
            salaryTransactionId={salaryForThis?.transactionId ?? null}
            label={`Settle ${prevName} & start ${nextName}`}
            templates={templateChoices}
            emphasis="launch"
          />
          <StartCycleButton
            month={month}
            periodStart={startAt}
            salaryTransactionId={salaryForThis?.transactionId ?? null}
            label="Change start time or use a template"
            templates={templateChoices}
            emphasis="link"
          />
        </section>
        <details className="surface rounded-2xl">
          <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-[13px] font-semibold text-muted-foreground sm:px-5 [&::-webkit-details-marker]:hidden">
            <span>
              Cycle setup ·{" "}
              {plural(recurring.length, "recurring bill", "recurring bills")} ·{" "}
              {plural(templates.length, "template", "templates")}
            </span>
            <ChevronDown className="size-4" />
          </summary>
          <div className="space-y-4 border-t border-border p-3 sm:p-4">
            {recurringSection}
            {templatesSection}
          </div>
        </details>
      </div>
    );
  }

  const views = settlement.items;
  const { progress, budget } = report;
  const f = heroFigures(views.map((v) => v.item));
  const total = f.total;
  const share = (n: number) => (total > 0 ? Math.round((n / total) * 100) : 0);

  // The sheet's balance block: each account holding money that a line
  // touches. Cards are liabilities, so no per-card figure ever shows.
  const touched = new Set(
    views.flatMap((v) => [v.item.accountId, v.item.targetAccountId]),
  );
  const projections = projectSettlement(
    data.accounts,
    views
      .filter(({ item }) => item.countInTotal)
      .map(({ item }) => ({
        type: item.type,
        section: item.section,
        accountId: item.accountId,
        targetAccountId: item.targetAccountId,
        amount: item.amount,
        done: Boolean(item.transactionId || item.doneAt),
      })),
  ).filter((p) => {
    const account = data.accounts.find((a) => a.id === p.accountId);
    return account && !isLiability(account.type) && touched.has(p.accountId);
  });
  const afterBudget = projections.reduce((t, p) => t + p.afterBudget, 0);
  const nowTotal = projections.reduce((t, p) => t + p.current, 0);

  const categoryNames = new Map(categories.map((c) => [c.id, c.name]));
  const lines = await buildLineViews({
    ownerId,
    items: views,
    accounts: data.accounts,
    categoryNames,
    dues,
    opens: month,
  });
  const budgetOf = new Map(budget.lines.map((l) => [l.id, l]));
  const budgets: BudgetView[] = views
    .filter(({ item }) => item.section === "budget")
    .map(({ item }) => {
      const b = budgetOf.get(item.id);
      return {
        id: item.id,
        categoryId: item.categoryId ?? "",
        name:
          (item.categoryId && categoryNames.get(item.categoryId)) || item.name,
        accountId: item.accountId ?? "",
        amount: item.amount,
        amountInput: amountInputValue(item.amount),
        notes: item.notes ?? "",
        planned: b?.planned ?? item.amount ?? 0,
        spent: b?.spent ?? 0,
        elapsed: progress.elapsed,
        pace: b?.pace ?? null,
      };
    });
  const billing = billCards(data.accounts);
  const covered = coveredBills(lines, billing);
  // Every card with a bill of its own is listed: one still owing offers its
  // statement, one with nothing due shows grey. A card on a shared limit is
  // one line under the card the bill is paid to.
  const ownBills = new Map(bills.map((b) => [b.card.id, b.due]));
  const prompts: CardPrompt[] = data.accounts
    .filter(
      (a) =>
        a.type === "credit_card" &&
        (billing.get(a.id) ?? a.id) === a.id &&
        !covered.has(a.id),
    )
    .map((card) => {
      const due = ownBills.get(card.id) ?? null;
      const members = [...billing]
        .filter(([id, head]) => head === card.id && id !== card.id)
        .map(([id]) => accountName.get(id) ?? "")
        .filter(Boolean);
      return {
        cardId: card.id,
        name: card.name,
        alsoCovers: members,
        remaining: due && !due.paid ? due.remaining : 0,
        dueLabel: due ? formatDay(due.dueDay) : "",
      };
    });

  const anyPaid = views.some((v) => v.item.transactionId || v.item.doneAt);
  const prev = shiftMonth(month, -1);
  const status = progress.closed ? (
    <StatusPill tone="slate">Closed</StatusPill>
  ) : progress.elapsed <= 0 ? (
    <StatusPill tone="sky">Upcoming</StatusPill>
  ) : (
    <StatusPill tone="emerald" dot>
      In progress · Day {progress.day} of {progress.length}
    </StatusPill>
  );
  const periodNote = `Settling ${prevName} · ${formatDay(financeDayKey(cycle.periodStart))} – ${formatDay(progress.lastDay)}${progress.ended ? "" : " (expected)"}`;
  const budgetPlanned = budgets.reduce((t, b) => t + b.planned, 0);
  const asideCount = views.filter(
    ({ item }) => item.sendLater && (item.transactionId || item.doneAt),
  ).length;
  const billsTotal = f.settled + f.leftToSettle;
  const familyTotal = f.setAside + f.toSetAside;

  const balances = (
    <SettlementBalances
      projections={projections}
      names={Object.fromEntries(data.accounts.map((a) => [a.id, a.name]))}
    />
  );

  return (
    <div className="mx-auto w-full max-w-[1180px] space-y-4 sm:space-y-5">
      <h1 className="text-xl font-bold tracking-tight text-balance sm:text-2xl">
        {cycleTitle(prev, month)}
      </h1>
      <DashboardLauncher
        title="Settlement review"
        panels={["Settlement", "Cards"]}
        month={month}
      />
      {controlsRow(
        <>
          <RefreshChip loadedAt={Date.now()} />
          <CycleMenu>
            <EditCycleButton
              id={cycle.id}
              month={cycle.month}
              periodStart={toWallClock(cycle.periodStart)}
              periodEnd={cycle.periodEnd ? toWallClock(cycle.periodEnd) : null}
              trigger={
                <button
                  type="button"
                  className={cn(
                    buttonVariants({ variant: "ghost" }),
                    "gap-2 font-medium",
                  )}
                >
                  <Pencil className="size-4" />
                  Edit cycle dates
                </button>
              }
            />
            {!anyPaid ? (
              <ConfirmDialog
                tone="destructive"
                title={`Remove ${label}?`}
                description="Its list goes. Your recurring bills stay, and you can start the month again."
                confirmLabel="Remove"
                successMessage="Month removed"
                action={deleteSettlement.bind(null, settlement.settlement.id)}
                trigger={
                  <button
                    type="button"
                    className={cn(
                      buttonVariants({ variant: "ghost" }),
                      "gap-2 font-medium text-destructive hover:text-destructive",
                    )}
                  >
                    <Trash2 className="size-4" />
                    Remove cycle
                  </button>
                }
              />
            ) : null}
          </CycleMenu>
        </>,
        <>
          <span className="hidden sm:inline-flex">{status}</span>
          <span className="hidden text-[12.5px] text-muted-foreground sm:inline">
            {periodNote}
          </span>
        </>,
      )}

      <div
        className={cn(
          "grid gap-4 sm:gap-5 xl:items-start",
          projections.length > 0 &&
            "xl:grid-cols-[minmax(0,1fr)_312px] xl:gap-[22px]",
        )}
      >
        <div className="min-w-0 space-y-4 sm:space-y-5">
          <SettlementHero
            intro={
              <div className="space-y-1 sm:hidden">
                <p className="flex items-center gap-2 text-xs">{status}</p>
                <p className="text-[13px] text-hero-muted">{periodNote}</p>
              </div>
            }
            headline={formatMoney(f.settled)}
            of={
              <>
                <div>
                  of{" "}
                  <b className="text-hero-foreground">
                    {formatMoney(billsTotal)}
                  </b>{" "}
                  {prevName} bills
                </div>
                {familyTotal > 0 ? (
                  <div>
                    +{" "}
                    <b className="text-hero-foreground">
                      {formatMoney(familyTotal)}
                    </b>{" "}
                    set aside to send later
                  </div>
                ) : null}
              </>
            }
            settledShare={share(f.settled)}
            setAsideShare={share(f.setAside)}
            progressLabel={`${formatMoney(f.settled)} settled and ${formatMoney(f.setAside)} set aside of ${formatMoney(total)}`}
            legend={
              <>
                <span className="inline-flex items-center gap-1.5">
                  <span className="size-2 rounded-full bg-success" />
                  {f.settledCount} of {f.settleCount} settled
                  <span className="hidden sm:inline">
                    {" "}
                    ({formatMoney(f.settled)})
                  </span>
                </span>
                {familyTotal > 0 ? (
                  <span className="inline-flex items-center gap-1.5">
                    <span className="size-2 rounded-full bg-info" />
                    {asideCount} set aside
                    <span className="hidden sm:inline">
                      {" "}
                      ({formatMoney(f.setAside)})
                    </span>
                  </span>
                ) : null}
                {f.leftCount > 0 ? (
                  <span className="inline-flex items-center gap-1.5 sm:hidden">
                    <span className="size-2 rounded-full bg-accent" />
                    {f.leftCount} left
                  </span>
                ) : null}
              </>
            }
            remaining={
              f.leftCount > 0
                ? `${plural(f.leftCount, "bill", "bills")} remaining · ${formatMoney(f.leftToSettle)}`
                : "Everything settled"
            }
            metrics={[
              {
                label: "Left to settle",
                value: formatMoney(f.leftToSettle),
                caption:
                  f.leftCount > 0
                    ? `${plural(f.leftCount, "bill", "bills")} pending`
                    : "All settled",
              },
              {
                label: "Send later",
                value: formatMoney(familyTotal),
                tone: "info",
                caption:
                  familyTotal > 0
                    ? `Set aside · ${f.toSendCount} open`
                    : "Nothing to send",
              },
              {
                label: "Left after budget",
                value: formatMoney(afterBudget),
                tone: afterBudget < 0 ? "negative" : "success",
                caption: `${formatMoney(budgetPlanned)} ${nextName.slice(0, 3)} budget`,
              },
            ]}
          />

          {projections.length > 0 ? (
            <details className="surface group rounded-2xl xl:hidden">
              <summary className="flex min-h-14 cursor-pointer list-none items-center gap-3 px-4 py-3 [&::-webkit-details-marker]:hidden">
                <IconTile icon={Scale} tone="brand" size="sm" />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm font-bold">
                    Account balances
                  </span>
                  <span className="block text-xs text-muted-foreground tabular-nums">
                    Now {formatMoney(nowTotal)} → After budget{" "}
                    <span
                      className={cn(
                        afterBudget < 0 ? "text-destructive" : "text-success",
                      )}
                    >
                      {formatMoney(afterBudget)}
                    </span>
                  </span>
                </span>
                <ChevronDown className="size-4 text-muted-foreground transition-transform group-open:rotate-180" />
              </summary>
              <div className="border-t border-border">{balances}</div>
            </details>
          ) : null}

          <SettlementBoard
            settlementId={settlement.settlement.id}
            lookups={lookups}
            lines={lines}
            budgets={budgets}
            prompts={prompts}
            monthName={prevName}
            nextName={nextName}
            unbudgeted={budget.unbudgeted}
          />

          <CycleReview
            report={report}
            settlementId={settlement.settlement.id}
            accounts={lookups.accounts}
            names={Object.fromEntries(categories.map((c) => [c.id, c.name]))}
          />

          <details className="surface rounded-2xl">
            <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2 px-4 py-3 text-[13px] font-semibold text-muted-foreground sm:px-5 [&::-webkit-details-marker]:hidden">
              <span>
                Cycle setup ·{" "}
                {plural(recurring.length, "recurring bill", "recurring bills")}{" "}
                · {plural(templates.length, "template", "templates")}
              </span>
              <ChevronDown className="size-4" />
            </summary>
            <div className="space-y-4 border-t border-border p-3 sm:p-4">
              {recurringSection}
              {templatesSection}
            </div>
          </details>
        </div>

        {projections.length > 0 ? (
          <aside className="hidden xl:sticky xl:top-4 xl:block">
            {balances}
          </aside>
        ) : null}
      </div>
    </div>
  );
}

/** One finding in the review: an icon in its tone and a sentence. */
function Finding({
  icon: Icon,
  tone,
  children,
}: {
  icon: LucideIcon;
  tone: "rose" | "amber" | "emerald";
  children: React.ReactNode;
}) {
  return (
    <p
      className={cn(
        "flex items-start gap-2.5 rounded-xl border px-3 py-2.5 text-sm",
        tone === "rose" && "border-destructive/25 bg-destructive/10",
        tone === "amber" && "border-warning/25 bg-warning/10",
        tone === "emerald" && "border-success/25 bg-success/10",
      )}
    >
      <Icon
        aria-hidden="true"
        className={cn(
          "mt-0.5 size-4 shrink-0",
          tone === "rose" && "text-destructive",
          tone === "amber" && "text-warning",
          tone === "emerald" && "text-success",
        )}
      />
      <span className="min-w-0">{children}</span>
    </p>
  );
}

/**
 * The cycle in review: each budget line's plan against what it spent, where
 * it went most wrong, and what is left to move to savings. Shown from the
 * last week of a cycle, and on every cycle that has ended.
 */
function CycleReview({
  report,
  settlementId,
  accounts,
  names,
}: {
  report: CycleReport;
  settlementId: string;
  accounts: SettlementLookups["accounts"];
  names: Record<string, string>;
}) {
  const { budget, progress, totals } = report;
  if (progress.daysLeft > 7) return null;
  const worst = [...budget.lines]
    .filter((line) => line.left < 0)
    .sort((a, b) => a.left - b.left)[0];
  const unspent = Math.max(
    0,
    budget.planned - budget.spentInBudget - Math.max(0, budget.unbudgeted),
  );
  const stats: [string, string, boolean?][] = [
    ["Income", formatMoney(totals.income)],
    ["Spent", formatMoney(totals.spending)],
    ["Saved", formatMoney(totals.saved), totals.saved < 0],
    [
      "Savings rate",
      totals.savingsRate === null
        ? "–"
        : `${Math.round(totals.savingsRate * 100)}%`,
    ],
  ];
  return (
    <SheetCard
      icon={ClipboardCheck}
      tone="violet"
      title={progress.daysLeft > 0 ? "Cycle review (so far)" : "Cycle review"}
      description="Plan against actual, before the next salary."
      action={null}
    >
      <div className="space-y-5 p-4 sm:p-5">
        <dl className="grid grid-cols-2 gap-px overflow-hidden rounded-xl border border-border bg-border sm:grid-cols-4">
          {stats.map(([term, value, negative]) => (
            <div key={term} className="bg-card px-3 py-3">
              <dt className="text-xs font-medium text-muted-foreground">
                {term}
              </dt>
              <dd
                className={cn(
                  "mt-1 text-xl font-bold tabular-nums",
                  negative && "text-destructive",
                )}
              >
                {value}
              </dd>
            </div>
          ))}
        </dl>

        {budget.lines.length > 0 ? (
          <StaggerList className="grid gap-x-6 gap-y-4 md:grid-cols-2">
            {budget.lines.map((line, index) => (
              <StaggerItem key={line.id} index={index} className="space-y-1.5">
                <p className="flex justify-between gap-2 text-sm font-medium">
                  <span className="truncate">
                    {(line.categoryId && names[line.categoryId]) ||
                      "No category"}
                  </span>
                  <span className="shrink-0 text-xs text-muted-foreground">
                    {PACE_LABEL[line.pace]}
                  </span>
                </p>
                <BudgetMeter
                  planned={line.planned}
                  spent={line.spent}
                  pace={line.pace}
                  elapsed={progress.elapsed}
                />
              </StaggerItem>
            ))}
          </StaggerList>
        ) : (
          <p className="text-pretty text-sm text-muted-foreground">
            No budget this cycle, so there is nothing to review against. Plan a
            few categories in the budget above.
          </p>
        )}

        <div className="grid gap-2">
          {worst ? (
            <Finding icon={AlertTriangle} tone="rose">
              <span className="font-semibold">Biggest overspend:</span>{" "}
              {(worst.categoryId && names[worst.categoryId]) || "a category"},{" "}
              {formatMoney(-worst.left)} over its plan.
            </Finding>
          ) : budget.lines.length > 0 ? (
            <Finding icon={CircleCheck} tone="emerald">
              Every budget line stayed within its plan.
            </Finding>
          ) : null}
          {budget.unbudgeted > 0 ? (
            <Finding icon={Receipt} tone="amber">
              <span className="font-semibold">Outside the budget:</span>{" "}
              {formatMoney(budget.unbudgeted)} spent in categories with no plan.
            </Finding>
          ) : null}
          {unspent > 0 ? (
            <Finding icon={PiggyBank} tone="emerald">
              <span className="font-semibold">Unspent:</span>{" "}
              {formatMoney(unspent)} of the budget is left.
            </Finding>
          ) : null}
        </div>

        <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-start">
          {unspent > 0 ? (
            <SweepUnspentButton
              settlementId={settlementId}
              amount={unspent}
              accounts={accounts}
            />
          ) : null}
          <div className="min-w-0 flex-1">
            <AiSummary settlementId={settlementId} />
          </div>
        </div>
      </div>
    </SheetCard>
  );
}
