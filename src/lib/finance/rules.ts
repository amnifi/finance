import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  type FinanceAccountType,
  type FinanceTransactionDirection,
  financeCategoryRules,
} from "@/lib/db/schema/finance";
import { newFinanceCategoryRuleId } from "@/lib/ids";
import { loadSuggestContext } from "./analytics";
import { suggestCategory, transactionKey } from "./categorize";

/**
 * Merchant rules: learned from what the owner files by hand, applied to what
 * arrives without a category. See `lib/finance/categorize.ts`.
 */

type Filed = {
  counterparty: string | null;
  description: string;
  categoryId: string | null;
};

/**
 * Remembers each hand-filed merchant's category. The latest choice wins, so
 * re-filing one transaction is how a wrong rule is corrected.
 */
export async function learnRules(
  ownerId: string,
  rows: readonly Filed[],
): Promise<void> {
  const latest = new Map<string, string>();
  for (const row of rows) {
    const key = transactionKey(row);
    if (key && row.categoryId) latest.set(key, row.categoryId);
  }
  if (latest.size === 0) return;
  await db
    .insert(financeCategoryRules)
    .values(
      [...latest].map(([merchantKey, categoryId]) => ({
        id: newFinanceCategoryRuleId(),
        userId: ownerId,
        merchantKey,
        categoryId,
      })),
    )
    .onConflictDoUpdate({
      target: [financeCategoryRules.userId, financeCategoryRules.merchantKey],
      set: {
        categoryId: sql`excluded.category_id`,
        updatedAt: new Date(),
      },
    });
}

type Unfiled = {
  counterparty: string | null;
  description: string;
  direction: FinanceTransactionDirection;
  accountType: FinanceAccountType | null;
};

/**
 * A category for each row that has none, where one can be told: the index of
 * each row in `rows` to the category it gets.
 */
export async function suggestMany(
  ownerId: string,
  rows: readonly Unfiled[],
): Promise<Map<number, string>> {
  const filed = new Map<number, string>();
  if (rows.length === 0) return filed;
  const context = await loadSuggestContext(ownerId);
  rows.forEach((row, index) => {
    const suggestion = suggestCategory(row, context);
    if (suggestion) filed.set(index, suggestion.categoryId);
  });
  return filed;
}
