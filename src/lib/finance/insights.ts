import { type CategoryNodeLike, cycleTotals, type SpendRow } from "./budget";
import { dayInMonth } from "./cards";
import { transactionKey } from "./categorize";
import { addDays, daysBetween, shiftMonth } from "./cycle";

/**
 * Patterns in spending that a list of transactions hides: payments that
 * repeat (subscriptions nobody remembers), many small spends that add up,
 * and the merchants money goes to most. Pure; the rows are confirmed money
 * out of type `transaction`.
 */

export type MerchantRow = {
  id: string;
  /** `YYYY-MM-DD` in the finance zone. */
  day: string;
  amount: number;
  counterparty: string | null;
  description: string;
  categoryId: string | null;
};

export type Cadence = "weekly" | "monthly" | "quarterly" | "yearly";

const CADENCE: Record<
  Cadence,
  { min: number; max: number; perYear: number; months: number }
> = {
  weekly: { min: 6, max: 8, perYear: 52, months: 0 },
  monthly: { min: 26, max: 35, perYear: 12, months: 1 },
  quarterly: { min: 85, max: 97, perYear: 4, months: 3 },
  yearly: { min: 350, max: 380, perYear: 1, months: 12 },
};

/** The next payment after `day`: same weekday, or same day of the month. */
function nextPayment(day: string, cadence: Cadence): string {
  const { months } = CADENCE[cadence];
  if (months === 0) return addDays(day, 7);
  return dayInMonth(shiftMonth(day.slice(0, 7), months), Number(day.slice(8)));
}

export type RecurringPayment = {
  key: string;
  /** The latest payment's payee or description, as the owner would know it. */
  label: string;
  /** The latest payment's transaction. */
  lastId: string;
  cadence: Cadence;
  /** The median payment. */
  amount: number;
  yearlyCost: number;
  count: number;
  lastDay: string;
  nextDay: string;
  categoryId: string | null;
};

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[mid]
    : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
}

function groupByMerchant(rows: readonly MerchantRow[]) {
  const groups = new Map<string, MerchantRow[]>();
  for (const row of rows) {
    const key = transactionKey(row);
    if (!key) continue;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }
  return groups;
}

const labelOf = (row: MerchantRow) => row.counterparty || row.description;

/**
 * Payments to one merchant at a steady interval and a steady amount: three
 * or more (two for a yearly one), most of them within 15% of the usual
 * amount, and still going (the last one no more than two intervals ago).
 */
export function detectRecurring(
  rows: readonly MerchantRow[],
  today: string,
): RecurringPayment[] {
  const found: RecurringPayment[] = [];
  for (const [key, list] of groupByMerchant(rows)) {
    // Several payments on one day are one purchase split, not a pattern.
    const byDay = new Map<string, MerchantRow>();
    for (const row of list) {
      const same = byDay.get(row.day);
      byDay.set(
        row.day,
        same ? { ...same, amount: same.amount + row.amount } : row,
      );
    }
    const payments = [...byDay.values()].sort((a, b) =>
      a.day.localeCompare(b.day),
    );
    if (payments.length < 2) continue;
    const gaps = payments
      .slice(1)
      .map((row, i) => daysBetween(payments[i].day, row.day));
    const gap = median(gaps);
    const cadence = (Object.keys(CADENCE) as Cadence[]).find(
      (c) => gap >= CADENCE[c].min && gap <= CADENCE[c].max,
    );
    if (!cadence) continue;
    if (payments.length < (cadence === "yearly" ? 2 : 3)) continue;
    const steadyGaps = gaps.filter(
      (g) => g >= CADENCE[cadence].min && g <= CADENCE[cadence].max,
    ).length;
    if (steadyGaps / gaps.length < 0.6) continue;

    const amount = median(payments.map((p) => p.amount));
    const steady = payments.filter(
      (p) => Math.abs(p.amount - amount) <= amount * 0.15,
    ).length;
    if (steady / payments.length < 0.7) continue;

    const last = payments.at(-1) as MerchantRow;
    if (daysBetween(last.day, today) > gap * 2) continue;
    found.push({
      key,
      label: labelOf(last),
      lastId: last.id,
      cadence,
      amount,
      yearlyCost: amount * CADENCE[cadence].perYear,
      count: payments.length,
      lastDay: last.day,
      nextDay: nextPayment(last.day, cadence),
      categoryId: last.categoryId,
    });
  }
  return found.sort((a, b) => b.yearlyCost - a.yearlyCost);
}

export type MerchantTotal = {
  key: string;
  label: string;
  count: number;
  total: number;
  categoryId: string | null;
};

function totals(rows: readonly MerchantRow[]): MerchantTotal[] {
  return [...groupByMerchant(rows)]
    .map(([key, list]) => {
      const latest = [...list].sort((a, b) => b.day.localeCompare(a.day))[0];
      return {
        key,
        label: labelOf(latest),
        count: list.length,
        total: list.reduce((sum, row) => sum + row.amount, 0),
        categoryId: latest.categoryId,
      };
    })
    .sort((a, b) => b.total - a.total);
}

export type Leaks = {
  /** Every small spend together. */
  total: number;
  count: number;
  /** Merchants with at least three small spends, biggest total first. */
  merchants: MerchantTotal[];
};

/**
 * Spends under `threshold`: each one too small to notice, together often a
 * real share of the month. Food delivery and snacks live here.
 */
export function smallSpendLeaks(
  rows: readonly MerchantRow[],
  threshold: number,
  limit = 8,
): Leaks {
  const small = rows.filter((row) => row.amount < threshold);
  return {
    total: small.reduce((sum, row) => sum + row.amount, 0),
    count: small.length,
    merchants: totals(small)
      .filter((m) => m.count >= 3)
      .slice(0, limit),
  };
}

export function topMerchants(
  rows: readonly MerchantRow[],
  limit = 10,
): MerchantTotal[] {
  return totals(rows).slice(0, limit);
}

/** Whether a merchant the owner meant to cancel has charged since. */
export function chargedSince(
  rows: readonly MerchantRow[],
  key: string,
  since: string,
): MerchantRow | null {
  return (
    rows
      .filter((row) => row.day >= since && transactionKey(row) === key)
      .sort((a, b) => b.day.localeCompare(a.day))[0] ?? null
  );
}

/** Cumulative net spending in elapsed 24-hour intervals from the cycle start. */
export function spendingPace(
  rows: readonly (SpendRow & { at: number })[],
  nodes: readonly CategoryNodeLike[],
  start: Date,
  days: number,
) {
  const buckets = Array.from({ length: days }, (): SpendRow[] => []);
  for (const row of rows) {
    const index = Math.floor((row.at - start.getTime()) / 86_400_000);
    buckets[Math.min(days - 1, index)]?.push(row);
  }
  let spent = 0;
  return buckets.map((bucket) => {
    spent += cycleTotals(bucket, nodes).spending;
    return spent;
  });
}
