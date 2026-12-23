import type { FinanceSettlementItem } from "@/lib/db/schema/finance";

/**
 * The previous cycle's bills and transfers that start the next one when the
 * owner keeps no recurring bill for them. Fixed payments (rent, a loan EMI)
 * are planned line by line the first time and then repeat: carrying them is
 * what keeps the sheet from starting empty, the way the budget already is.
 *
 * Only lines with `repeats` carry: a one-off (a gift, a repair) is switched
 * off on its line and stays behind. Budget lines are not here (they carry on their own), and a line already
 * covered by a recurring bill is left to that bill, so nothing is planned
 * twice. A card bill carries without an amount: it starts at what the card
 * owes now, not at what last month's statement was.
 */
export type RecurringKey = {
  id: string;
  name: string;
  type: string;
  accountId: string | null;
  targetAccountId: string | null;
};

const keyer =
  (pool: ReadonlyMap<string, string>) =>
  (line: {
    name: string;
    type: string;
    accountId: string | null;
    targetAccountId: string | null;
  }) =>
    // Cards on one statement are one bill: a line to either is the same line,
    // and a card bill is named by the bill, not by what it was last called.
    line.type === "bill_settlement"
      ? [
          line.type,
          line.accountId ?? "",
          pool.get(line.targetAccountId ?? "") ?? line.targetAccountId ?? "",
        ].join("|")
      : [
          line.type,
          line.accountId ?? "",
          line.targetAccountId ?? "",
          line.name.trim().toLowerCase(),
        ].join("|");

export function carriedBills(
  previous: readonly FinanceSettlementItem[],
  recurring: readonly RecurringKey[],
  /** Each card's bill (`billCards`): cards on one statement carry once. */
  pool: ReadonlyMap<string, string> = new Map(),
) {
  const keyOf = keyer(pool);
  const covered = new Set(recurring.map(keyOf));
  const recurringIds = new Set(recurring.map((bill) => bill.id));
  const seen = new Set<string>();
  const lines: {
    recurringBillId: null;
    section: "bills";
    name: string;
    type: FinanceSettlementItem["type"];
    accountId: string | null;
    targetAccountId: string | null;
    categoryId: string | null;
    amount: number | null;
    notes: string | null;
    recordTransaction: boolean;
    countInTotal: boolean;
    repeats: true;
    sendLater: boolean;
  }[] = [];
  for (const line of previous) {
    // Only a line marked to repeat starts the next cycle.
    if (line.section !== "bills" || !line.repeats) continue;
    if (line.recurringBillId && recurringIds.has(line.recurringBillId)) {
      continue;
    }
    const key = keyOf(line);
    if (covered.has(key) || seen.has(key)) continue;
    seen.add(key);
    lines.push({
      recurringBillId: null,
      section: "bills",
      name: line.name,
      type: line.type,
      accountId: line.accountId,
      targetAccountId: line.targetAccountId,
      categoryId: line.categoryId,
      amount: line.type === "bill_settlement" ? null : line.amount,
      notes: line.notes,
      recordTransaction: line.recordTransaction,
      countInTotal: line.countInTotal,
      repeats: true,
      sendLater: line.sendLater,
    });
  }
  return lines;
}
