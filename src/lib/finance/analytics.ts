import {
  and,
  asc,
  desc,
  eq,
  gte,
  inArray,
  isNotNull,
  lt,
  or,
  sql,
} from "drizzle-orm";
import { db } from "@/lib/db";
import {
  type FinanceAccountType,
  type FinanceTransactionDirection,
  financeAccounts,
  financeCategories,
  financeCategoryRules,
  financePreferences,
  financeSettlementItems,
  financeSettlements,
  financeSubscriptions,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { wallClockToUtc } from "@/lib/wall-clock";
import {
  type BudgetSummary,
  type CategoryNodeLike,
  type Comparison,
  type CycleTotals,
  compare,
  cycleTotals,
  directSpend,
  type SpendRow,
  summarizeBudget,
  topLevelSpend,
} from "./budget";
import {
  billCards,
  billMembers,
  type CardBillDue,
  type CardBillLine,
  cardDue,
  currentBill,
} from "./cards";
import {
  historyIndex,
  type SuggestContext,
  suggestCategory,
} from "./categorize";
import {
  addDays,
  type CycleLike,
  type CycleProgress,
  cycleAt,
  cycleEnd,
  cycleProgress,
  sortCycles,
} from "./cycle";
import type { MerchantRow } from "./insights";
import { FINANCE_TIME_ZONE, financeDayKey, postings } from "./model";
import { type FinancePrefs, prefsOrDefault } from "./preferences";

/**
 * Reads for the cycle views: the dashboard, the settlement sheet's budget,
 * the insights page and the alert tick all measure a cycle the same way, so
 * they share these.
 */

/** Midnight at the start of `day` in the finance zone. */
export function dayStart(day: string): Date {
  // Midnight always exists in a zone without DST.
  return wallClockToUtc(`${day}T00:00`, FINANCE_TIME_ZONE) as Date;
}

export function today(): string {
  return financeDayKey(new Date());
}

const DAY_MS = 86_400_000;

export type Cycle = CycleLike & { salaryTransactionId: string | null };

/** The owner's cycles, oldest first. */
export async function loadCycles(ownerId: string): Promise<Cycle[]> {
  const rows = await db
    .select({
      id: financeSettlements.id,
      month: financeSettlements.month,
      periodStart: financeSettlements.periodStart,
      periodEnd: financeSettlements.periodEnd,
      salaryTransactionId: financeSettlements.salaryTransactionId,
    })
    .from(financeSettlements)
    .where(eq(financeSettlements.userId, ownerId))
    .orderBy(asc(financeSettlements.periodStart));
  return sortCycles(rows);
}

export type CycleRow = SpendRow &
  MerchantRow & {
    accountId: string | null;
    /** When it happened, epoch milliseconds. */
    at: number;
  };

/**
 * Confirmed spending and income between two moments, `end` exclusive (null
 * runs to now). Card bills and transfers are left out: they move money
 * between your own accounts. `settlement` marks a row paid through a
 * settlement bill.
 */
export async function loadCycleRows(
  ownerId: string,
  start: Date,
  end: Date | null,
): Promise<CycleRow[]> {
  const t = financeTransactions;
  const rows = await db
    .select({
      id: t.id,
      occurredAt: t.occurredAt,
      categoryId: t.categoryId,
      direction: t.direction,
      amount: t.amount,
      counterparty: t.counterparty,
      description: t.description,
      accountId: t.accountId,
      settlementItemId: financeSettlementItems.id,
    })
    .from(t)
    .leftJoin(
      financeSettlementItems,
      eq(financeSettlementItems.transactionId, t.id),
    )
    .where(
      and(
        eq(t.userId, ownerId),
        eq(t.status, "confirmed"),
        eq(t.type, "transaction"),
        gte(t.occurredAt, start),
        end ? lt(t.occurredAt, end) : undefined,
      ),
    )
    .orderBy(asc(t.occurredAt));
  return rows.map((row) => ({
    id: row.id,
    day: financeDayKey(row.occurredAt),
    at: row.occurredAt.getTime(),
    categoryId: row.categoryId,
    direction: row.direction as FinanceTransactionDirection,
    amount: row.amount,
    counterparty: row.counterparty,
    description: row.description,
    accountId: row.accountId,
    settlement: Boolean(row.settlementItemId),
  }));
}

/** Rows that fall in [start, end). */
export function rowsBetween<T extends { at: number }>(
  rows: readonly T[],
  start: Date,
  end: Date | null,
): T[] {
  return rows.filter(
    (row) => row.at >= start.getTime() && (!end || row.at < end.getTime()),
  );
}

export async function loadCategoryNodes(ownerId: string) {
  return db
    .select({
      id: financeCategories.id,
      parentId: financeCategories.parentId,
      kind: financeCategories.kind,
      name: financeCategories.name,
      essential: financeCategories.essential,
    })
    .from(financeCategories)
    .where(eq(financeCategories.userId, ownerId))
    .orderBy(asc(financeCategories.name));
}

export type CategoryNode = Awaited<
  ReturnType<typeof loadCategoryNodes>
>[number];

export async function loadPrefs(ownerId: string): Promise<FinancePrefs> {
  const [row] = await db
    .select()
    .from(financePreferences)
    .where(eq(financePreferences.userId, ownerId));
  return prefsOrDefault(row);
}

/** A cycle's budget lines: one category and a planned amount each. */
export async function loadBudgetLines(settlementId: string) {
  return db
    .select({
      id: financeSettlementItems.id,
      categoryId: financeSettlementItems.categoryId,
      amount: financeSettlementItems.amount,
    })
    .from(financeSettlementItems)
    .where(
      and(
        eq(financeSettlementItems.settlementId, settlementId),
        eq(financeSettlementItems.section, "budget"),
      ),
    )
    .orderBy(asc(financeSettlementItems.position));
}

export type CycleReport = {
  cycle: Cycle;
  end: Date | null;
  progress: CycleProgress;
  totals: CycleTotals;
  budget: BudgetSummary;
  /** Spending per top-level category, largest first. */
  categories: { categoryId: string | null; amount: number }[];
  comparison: {
    income: Comparison;
    spending: Comparison;
    saved: Comparison;
    /** Per top-level category: this cycle against the cycles before. */
    byCategory: Map<string | null, Comparison>;
  };
  rows: CycleRow[];
};

/** How many earlier cycles the comparisons look back over. */
const HISTORY_CYCLES = 3;

/**
 * Everything the dashboard says about one cycle: its money in and out, the
 * budget against what was spent, and how it compares with the cycles before.
 */
export async function cycleReport(
  ownerId: string,
  cycles: readonly Cycle[],
  cycle: Cycle,
  categories: readonly CategoryNodeLike[],
  now: Date = new Date(),
): Promise<CycleReport> {
  const sorted = sortCycles(cycles);
  const index = sorted.findIndex((c) => c.id === cycle.id);
  const end = cycleEnd(cycles, cycle);
  const earlier = sorted.slice(Math.max(0, index - HISTORY_CYCLES), index);
  const from = earlier[0]?.periodStart ?? cycle.periodStart;

  const [allRows, lines] = await Promise.all([
    loadCycleRows(ownerId, from, end),
    loadBudgetLines(cycle.id),
  ]);
  const rows = rowsBetween(allRows, cycle.periodStart, end);
  const progress = cycleProgress(cycle, end, now);
  const totals = cycleTotals(rows, categories);
  const budget = summarizeBudget(lines, rows, categories, progress);
  const byTop = topLevelSpend(directSpend(rows, categories), categories);

  const earlierTotals = earlier.map((c) => {
    const slice = rowsBetween(allRows, c.periodStart, cycleEnd(cycles, c));
    return {
      totals: cycleTotals(slice, categories),
      byTop: new Map(
        topLevelSpend(directSpend(slice, categories), categories).map((e) => [
          e.categoryId,
          e.amount,
        ]),
      ),
    };
  });
  const byCategory = new Map<string | null, Comparison>();
  for (const entry of byTop) {
    byCategory.set(
      entry.categoryId,
      compare(
        entry.amount,
        earlierTotals.map((e) => e.byTop.get(entry.categoryId) ?? 0),
      ),
    );
  }

  return {
    cycle,
    end,
    progress,
    totals,
    budget,
    categories: byTop,
    comparison: {
      income: compare(
        totals.income,
        earlierTotals.map((e) => e.totals.income),
      ),
      spending: compare(
        totals.spending,
        earlierTotals.map((e) => e.totals.spending),
      ),
      saved: compare(
        totals.saved,
        earlierTotals.map((e) => e.totals.saved),
      ),
      byCategory,
    },
    rows,
  };
}

/**
 * The cycle running now; or, between one ending and the next starting, the
 * one that just ended, so the dashboard still has a cycle to show. Null
 * before the first.
 */
export function currentCycle(cycles: readonly Cycle[], now = new Date()) {
  return (
    cycleAt(cycles, now) ??
    sortCycles(cycles)
      .filter((c) => c.periodStart.getTime() <= now.getTime())
      .at(-1) ??
    null
  );
}

export type SalaryCredit = {
  transactionId: string;
  at: Date;
  day: string;
  amount: number;
  description: string;
};

/**
 * Income categories that count as salary: the tree under a top-level
 * category called "Salary", as the defaults name it.
 */
function salaryCategoryIds(categories: readonly CategoryNode[]): Set<string> {
  const root = categories.find(
    (c) => c.kind === "income" && !c.parentId && /salary/i.test(c.name),
  );
  if (!root) return new Set();
  const ids = new Set([root.id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const c of categories) {
      if (c.parentId && ids.has(c.parentId) && !ids.has(c.id)) {
        ids.add(c.id);
        grew = true;
      }
    }
  }
  return ids;
}

/**
 * A salary credit that no cycle has claimed yet, arrived since the latest
 * cycle started: the cue to settle and start the next one. Only credits in
 * the last two weeks are offered, and never one inside the first three weeks
 * of a cycle (a mid-month bonus is not payday).
 */
export async function pendingSalary(
  ownerId: string,
  cycles: readonly Cycle[],
  categories: readonly CategoryNode[],
  now = new Date(),
): Promise<SalaryCredit | null> {
  const ids = salaryCategoryIds(categories);
  if (ids.size === 0) return null;
  const latest = sortCycles(cycles)
    .filter((c) => c.periodStart.getTime() <= now.getTime())
    .at(-1);
  const claimed = new Set(
    cycles.flatMap((c) =>
      c.salaryTransactionId ? [c.salaryTransactionId] : [],
    ),
  );
  const since = new Date(
    Math.max(
      now.getTime() - 14 * DAY_MS,
      latest ? latest.periodStart.getTime() + 21 * DAY_MS : 0,
    ),
  );
  const t = financeTransactions;
  const rows = await db
    .select({
      id: t.id,
      occurredAt: t.occurredAt,
      amount: t.amount,
      description: t.description,
    })
    .from(t)
    .where(
      and(
        eq(t.userId, ownerId),
        eq(t.status, "confirmed"),
        eq(t.type, "transaction"),
        eq(t.direction, "credit"),
        inArray(t.categoryId, [...ids]),
        gte(t.occurredAt, since),
      ),
    )
    .orderBy(desc(t.amount));
  const credit = rows.find((row) => !claimed.has(row.id));
  if (!credit) return null;
  // A cycle started by hand around that payday already covers it.
  const near = 3 * DAY_MS;
  if (
    cycles.some(
      (c) => c.periodStart.getTime() >= credit.occurredAt.getTime() - near,
    )
  ) {
    return null;
  }
  return {
    transactionId: credit.id,
    at: credit.occurredAt,
    day: financeDayKey(credit.occurredAt),
    amount: credit.amount,
    description: credit.description,
  };
}

/**
 * Where each card's current bill stands, for the cards with a due day set:
 * the statement's balance worked back from today's through every confirmed
 * row since, and what has been paid towards it. Cards on a shared limit that
 * share one statement (see `billCards`) are one bill, keyed by the card that
 * carries the due day: what they owe, spend and are paid counts together.
 */
export async function loadCardDues(
  ownerId: string,
  cards: readonly {
    id: string;
    type: FinanceAccountType;
    balance: number;
    dueDay: number | null;
    statementDay: number | null;
    billMarkedPaid: string | null;
    limitGroupId: string | null;
  }[],
  on: string = today(),
): Promise<Map<string, CardBillDue>> {
  const dues = new Map<string, CardBillDue>();
  const t = financeTransactions;
  const bills = billCards(cards);
  for (const card of cards) {
    if (card.type !== "credit_card" || bills.get(card.id) !== card.id) continue;
    const bill = currentBill(card, on);
    if (!bill) continue;
    const cardIds = billMembers(bills, card.id);
    const members = new Set(cardIds);
    // A statement covers everything to the end of its day.
    const since = dayStart(addDays(bill.statementDay, 1));
    const rows = await db
      .select()
      .from(t)
      .where(
        and(
          eq(t.userId, ownerId),
          eq(t.status, "confirmed"),
          or(
            inArray(t.accountId, cardIds),
            inArray(t.settledAccountId, cardIds),
          ),
          gte(t.occurredAt, since),
        ),
      );
    // Only the cards' own legs matter; the paying account's is left out.
    const typeOf = (id: string) =>
      members.has(id) ? ("credit_card" as const) : undefined;
    let change = 0;
    let paidSince = 0;
    for (const row of rows) {
      for (const leg of postings(row, typeOf)) change += leg.delta;
      if (
        row.type === "bill_settlement" &&
        row.settledAccountId &&
        members.has(row.settledAccountId)
      ) {
        paidSince += row.amount;
      }
    }
    // An overpaid card's credit offsets its partner's spending on one bill.
    const owedNow = cards
      .filter((c) => members.has(c.id))
      .reduce((sum, c) => sum + c.balance, 0);
    dues.set(card.id, {
      ...cardDue(
        bill,
        on,
        { owedNow, changeSince: change, paidSince },
        card.billMarkedPaid,
      ),
      cardIds,
    });
  }
  return dues;
}

/**
 * Every settlement's card bill lines, with when each was paid or ticked
 * done, for `billCycles` to place each card bill on the sheet that pays it.
 */
export async function loadCardBillLines(
  ownerId: string,
): Promise<CardBillLine[]> {
  const item = financeSettlementItems;
  const rows = await db
    .select({
      cycleId: item.settlementId,
      targetAccountId: item.targetAccountId,
      paidAt: financeTransactions.occurredAt,
      doneAt: item.doneAt,
    })
    .from(item)
    .leftJoin(
      financeTransactions,
      eq(financeTransactions.id, item.transactionId),
    )
    .where(
      and(
        eq(item.userId, ownerId),
        eq(item.section, "bills"),
        eq(item.type, "bill_settlement"),
        isNotNull(item.targetAccountId),
      ),
    );
  return rows.flatMap(({ cycleId, targetAccountId, paidAt, doneAt }) =>
    targetAccountId
      ? [{ cycleId, targetAccountId, paidAt: paidAt ?? doneAt }]
      : [],
  );
}

export type BalanceDrift = {
  accountId: string;
  /** What the bank last reported, carried forward by every later row. */
  expected: number;
  stored: number;
  /** stored - expected. */
  difference: number;
  /** When the bank's figure was reported. */
  reportedAt: Date;
};

/**
 * Accounts whose stored balance has drifted from the balance the bank last
 * reported on a transaction: a sign a transaction is missing or doubled.
 * The bank's figure is carried forward through every confirmed row after it,
 * so later spending does not read as drift.
 */
export async function balanceDrift(
  ownerId: string,
  accounts: readonly {
    id: string;
    type: FinanceAccountType;
    balance: number;
  }[],
): Promise<BalanceDrift[]> {
  const t = financeTransactions;
  const anchors = await db
    .selectDistinctOn([t.accountId], {
      id: t.id,
      accountId: t.accountId,
      occurredAt: t.occurredAt,
      createdAt: t.createdAt,
      balanceAfter: t.balanceAfter,
    })
    .from(t)
    .where(
      and(
        eq(t.userId, ownerId),
        eq(t.status, "confirmed"),
        isNotNull(t.balanceAfter),
        isNotNull(t.accountId),
      ),
    )
    .orderBy(t.accountId, desc(t.occurredAt), desc(t.createdAt));
  if (anchors.length === 0) return [];

  const typeOf = (id: string) => accounts.find((a) => a.id === id)?.type;
  const drift: BalanceDrift[] = [];
  for (const anchor of anchors) {
    const account = accounts.find((a) => a.id === anchor.accountId);
    if (!account || anchor.balanceAfter == null) continue;
    const later = await db
      .select()
      .from(t)
      .where(
        and(
          eq(t.userId, ownerId),
          eq(t.status, "confirmed"),
          sql`(${t.accountId} = ${account.id} or ${t.settledAccountId} = ${account.id})`,
          sql`(${t.occurredAt}, ${t.createdAt}) > (${anchor.occurredAt}, ${anchor.createdAt})`,
        ),
      );
    const moved = later
      .flatMap((row) => postings(row, typeOf))
      .filter((leg) => leg.accountId === account.id)
      .reduce((sum, leg) => sum + leg.delta, 0);
    // A card's balance is what is owed; banks report it the same way round.
    const expected = anchor.balanceAfter + moved;
    if (expected !== account.balance) {
      drift.push({
        accountId: account.id,
        expected,
        stored: account.balance,
        difference: account.balance - expected,
        reportedAt: anchor.occurredAt,
      });
    }
  }
  return drift;
}

/** The context `suggestCategory` needs, for one owner. */
export async function loadSuggestContext(
  ownerId: string,
): Promise<SuggestContext> {
  const t = financeTransactions;
  const [rules, history, categories] = await Promise.all([
    db
      .select({
        key: financeCategoryRules.merchantKey,
        categoryId: financeCategoryRules.categoryId,
      })
      .from(financeCategoryRules)
      .where(eq(financeCategoryRules.userId, ownerId)),
    db
      .select({
        counterparty: t.counterparty,
        description: t.description,
        categoryId: t.categoryId,
      })
      .from(t)
      .where(
        and(
          eq(t.userId, ownerId),
          eq(t.status, "confirmed"),
          isNotNull(t.categoryId),
          gte(t.occurredAt, new Date(Date.now() - 400 * 86_400_000)),
        ),
      ),
    db
      .select({
        id: financeCategories.id,
        name: financeCategories.name,
        kind: financeCategories.kind,
      })
      .from(financeCategories)
      .where(eq(financeCategories.userId, ownerId)),
  ]);
  return {
    rules: new Map(rules.map((r) => [r.key, r.categoryId])),
    history: historyIndex(history),
    categories,
  };
}

/** Suggests a category for one new row, or null. Loads its own context. */
export async function suggestFor(
  ownerId: string,
  row: Parameters<typeof suggestCategory>[0],
) {
  return suggestCategory(row, await loadSuggestContext(ownerId));
}

export async function loadSubscriptionDecisions(ownerId: string) {
  return db
    .select()
    .from(financeSubscriptions)
    .where(eq(financeSubscriptions.userId, ownerId));
}

/**
 * How many day-to-day transactions still have no category, leaving out those
 * added before the owner last set the nudge aside.
 */
export async function countUncategorised(ownerId: string): Promise<number> {
  const t = financeTransactions;
  const p = financePreferences;
  const [row] = await db
    .select({ count: sql<number>`count(*)`.mapWith(Number) })
    .from(t)
    .leftJoin(p, eq(p.userId, t.userId))
    .where(
      and(
        eq(t.userId, ownerId),
        eq(t.type, "transaction"),
        sql`${t.status} <> 'ignored'`,
        sql`${t.categoryId} is null`,
        sql`(${p.uncategorisedDismissedAt} is null or ${t.createdAt} > ${p.uncategorisedDismissedAt})`,
      ),
    );
  return row?.count ?? 0;
}

/** The held accounts and cards, for alerts that name them. */
export async function loadAccountsBrief(ownerId: string) {
  return db
    .select({
      id: financeAccounts.id,
      name: financeAccounts.name,
      type: financeAccounts.type,
      balance: financeAccounts.balance,
      statementDay: financeAccounts.statementDay,
      dueDay: financeAccounts.dueDay,
      billMarkedPaid: financeAccounts.billMarkedPaid,
      limitGroupId: financeAccounts.limitGroupId,
    })
    .from(financeAccounts)
    .where(eq(financeAccounts.userId, ownerId));
}
