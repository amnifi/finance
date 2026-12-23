import type {
  FinanceCategoryKind,
  FinanceTransactionDirection,
} from "@/lib/db/schema/finance";

/**
 * What a cycle's money did: how much came in, how much was spent and on
 * what, measured against the cycle's category budget. Pure; the rows are a
 * cycle's confirmed transactions of type `transaction` (card bills and
 * transfers move money between your own accounts and are neither spending
 * nor income).
 *
 * Money in under an expense category is a refund and comes off that
 * category's spending. Money in anywhere else is income.
 */

export type CategoryNodeLike = {
  id: string;
  parentId: string | null;
  kind: FinanceCategoryKind;
  essential?: boolean | null;
};

export type SpendRow = {
  categoryId: string | null;
  direction: FinanceTransactionDirection;
  amount: number;
  /** Paid through a settlement bill: planned already, not day-to-day. */
  settlement?: boolean;
};

/** Parent links as a map, for walking up a tree without a scan each step. */
function parents(categories: readonly CategoryNodeLike[]) {
  return new Map(categories.map((c) => [c.id, c]));
}

/** `id` and every category above it, nearest first. Cycle-safe. */
export function ancestry(
  categories: readonly CategoryNodeLike[] | Map<string, CategoryNodeLike>,
  id: string,
): string[] {
  const byId = categories instanceof Map ? categories : parents(categories);
  const chain: string[] = [];
  let current = byId.get(id);
  while (current && !chain.includes(current.id)) {
    chain.push(current.id);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return chain;
}

/**
 * A need or a want. A category left unset takes its parent's answer, and a
 * tree nobody marked is a want: the safe side when the point is spending
 * less.
 */
export function isEssential(
  categories: readonly CategoryNodeLike[] | Map<string, CategoryNodeLike>,
  id: string | null,
): boolean {
  if (!id) return false;
  const byId = categories instanceof Map ? categories : parents(categories);
  for (const ancestor of ancestry(byId, id)) {
    const flag = byId.get(ancestor)?.essential;
    if (flag != null) return flag;
  }
  return false;
}

/** Signed spending one row adds: money out counts, a refund takes off. */
function spendOf(
  row: SpendRow,
  kind: FinanceCategoryKind | undefined,
): number | null {
  if (row.direction === "debit") return row.amount;
  return kind === "expense" ? -row.amount : null;
}

export type CycleTotals = {
  income: number;
  /** Net of refunds. */
  spending: number;
  /** Income less spending; negative when the cycle spent more than it earned. */
  saved: number;
  /** 0-1, or null with no income to measure against. */
  savingsRate: number | null;
  needs: number;
  wants: number;
};

export function cycleTotals(
  rows: readonly SpendRow[],
  categories: readonly CategoryNodeLike[],
): CycleTotals {
  const byId = parents(categories);
  let income = 0;
  let needs = 0;
  let wants = 0;
  for (const row of rows) {
    const kind = row.categoryId ? byId.get(row.categoryId)?.kind : undefined;
    const spend = spendOf(row, kind);
    if (spend === null) {
      income += row.amount;
      continue;
    }
    if (isEssential(byId, row.categoryId)) needs += spend;
    else wants += spend;
  }
  const spending = needs + wants;
  const saved = income - spending;
  return {
    income,
    spending,
    saved,
    savingsRate: income > 0 ? saved / income : null,
    needs,
    wants,
  };
}

/**
 * Spending filed directly under each category, net of refunds. Uncategorised
 * spending is under the key `null`.
 */
export function directSpend(
  rows: readonly SpendRow[],
  categories: readonly CategoryNodeLike[],
): Map<string | null, number> {
  const byId = parents(categories);
  const totals = new Map<string | null, number>();
  for (const row of rows) {
    const kind = row.categoryId ? byId.get(row.categoryId)?.kind : undefined;
    const spend = spendOf(row, kind);
    if (spend === null) continue;
    const key =
      row.categoryId && byId.has(row.categoryId) ? row.categoryId : null;
    totals.set(key, (totals.get(key) ?? 0) + spend);
  }
  return totals;
}

/**
 * Day-to-day spending on each of `days` (`YYYY-MM-DD`), in order. Bills paid
 * through the settlement are left out, as the budget leaves them out; rows
 * on a day not listed are ignored.
 */
export function dailySpend(
  rows: readonly (SpendRow & { day: string })[],
  categories: readonly CategoryNodeLike[],
  days: readonly string[],
): number[] {
  const byId = parents(categories);
  const index = new Map(days.map((day, i) => [day, i]));
  const totals = days.map(() => 0);
  for (const row of rows) {
    if (row.settlement) continue;
    const i = index.get(row.day);
    if (i === undefined) continue;
    const kind = row.categoryId ? byId.get(row.categoryId)?.kind : undefined;
    const spend = spendOf(row, kind);
    if (spend !== null) totals[i] += spend;
  }
  return totals;
}

/** A category's spending with everything filed under its subcategories. */
export function subtreeSpend(
  direct: ReadonlyMap<string | null, number>,
  categories: readonly CategoryNodeLike[],
  id: string,
): number {
  const byId = parents(categories);
  let total = 0;
  for (const [categoryId, amount] of direct) {
    if (categoryId && ancestry(byId, categoryId).includes(id)) total += amount;
  }
  return total;
}

/** Spending per top-level category, largest first, uncategorised as null. */
export function topLevelSpend(
  direct: ReadonlyMap<string | null, number>,
  categories: readonly CategoryNodeLike[],
): { categoryId: string | null; amount: number }[] {
  const byId = parents(categories);
  const totals = new Map<string | null, number>();
  for (const [categoryId, amount] of direct) {
    const root = categoryId
      ? (ancestry(byId, categoryId).at(-1) ?? null)
      : null;
    totals.set(root, (totals.get(root) ?? 0) + amount);
  }
  return [...totals.entries()]
    .map(([categoryId, amount]) => ({ categoryId, amount }))
    .filter((entry) => entry.amount !== 0)
    .sort((a, b) => b.amount - a.amount);
}

export type BudgetLineInput = {
  id: string;
  categoryId: string | null;
  amount: number | null;
};

/**
 * - `ok`: spending no faster than the cycle is passing.
 * - `ahead`: more of the plan gone than of the cycle; on course to overrun.
 * - `over`: past the plan.
 * - `unplanned`: no amount set.
 */
export type BudgetPace = "ok" | "ahead" | "over" | "unplanned";

export type BudgetLineStatus = {
  id: string;
  categoryId: string | null;
  planned: number;
  spent: number;
  /** Negative once over. */
  left: number;
  /** Spent as a share of the plan, 0 and up, uncapped. */
  ratio: number;
  pace: BudgetPace;
};

/** How far ahead of the cycle spending may run before it is flagged. */
const PACE_SLACK = 0.1;

export function budgetPace(
  planned: number,
  spent: number,
  elapsed: number,
): BudgetPace {
  if (planned <= 0) return "unplanned";
  if (spent > planned) return "over";
  return spent / planned > elapsed + PACE_SLACK ? "ahead" : "ok";
}

export type BudgetSummary = {
  lines: BudgetLineStatus[];
  /** Each budgeted tree counted once, at its highest budgeted category. */
  planned: number;
  /** Spending inside the budgeted trees. */
  spentInBudget: number;
  /**
   * Day-to-day spending outside every budgeted tree. Bills paid through the
   * settlement are left out: they are planned there, not here.
   */
  unbudgeted: number;
  /** The plan less everything spent against it, never below zero. */
  left: number;
  /** `left` spread over the days still to go. */
  perDay: number;
};

/**
 * Each budget line against what its category tree spent, and the safe-to-
 * spend figure: what the budget still allows, less any spending it never
 * planned for, per day left.
 */
export function summarizeBudget(
  lines: readonly BudgetLineInput[],
  rows: readonly SpendRow[],
  categories: readonly CategoryNodeLike[],
  progress: { elapsed: number; daysLeft: number },
): BudgetSummary {
  const byId = parents(categories);
  const direct = directSpend(rows, categories);
  const budgeted = new Set(
    lines.flatMap((line) => (line.categoryId ? [line.categoryId] : [])),
  );

  const statuses = lines.map((line): BudgetLineStatus => {
    const planned = line.amount ?? 0;
    const spent = line.categoryId
      ? subtreeSpend(direct, categories, line.categoryId)
      : 0;
    return {
      id: line.id,
      categoryId: line.categoryId,
      planned,
      spent,
      left: planned - spent,
      ratio: planned > 0 ? spent / planned : 0,
      pace: budgetPace(planned, spent, progress.elapsed),
    };
  });

  // A line inside another budgeted tree is a sub-plan of it: its money is
  // already in the parent's plan and its spending in the parent's total.
  const outermost = statuses.filter(
    (s) =>
      s.categoryId &&
      !ancestry(byId, s.categoryId)
        .slice(1)
        .some((id) => budgeted.has(id)),
  );
  const planned = outermost.reduce((sum, s) => sum + s.planned, 0);
  const spentInBudget = outermost.reduce((sum, s) => sum + s.spent, 0);

  let unbudgeted = 0;
  for (const row of rows) {
    if (row.settlement) continue;
    const kind = row.categoryId ? byId.get(row.categoryId)?.kind : undefined;
    const spend = spendOf(row, kind);
    if (spend === null) continue;
    const inBudget =
      row.categoryId &&
      ancestry(byId, row.categoryId).some((id) => budgeted.has(id));
    if (!inBudget) unbudgeted += spend;
  }

  const left = Math.max(0, planned - spentInBudget - Math.max(0, unbudgeted));
  return {
    lines: statuses,
    planned,
    spentInBudget,
    unbudgeted,
    left,
    perDay: progress.daysLeft > 0 ? Math.floor(left / progress.daysLeft) : 0,
  };
}

export type Comparison = {
  current: number;
  previous: number | null;
  /** Mean of up to three cycles before this one. */
  average: number | null;
  /** current / previous - 1, null without a previous cycle. */
  change: number | null;
};

/** A figure against the cycle before and the average of the three before. */
export function compare(
  current: number,
  earlier: readonly number[],
): Comparison {
  const previous = earlier.at(-1) ?? null;
  const window = earlier.slice(-3);
  const average =
    window.length > 0
      ? Math.round(window.reduce((a, b) => a + b, 0) / window.length)
      : null;
  return {
    current,
    previous,
    average,
    change: previous ? current / previous - 1 : null,
  };
}
