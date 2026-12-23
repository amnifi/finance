import { and, desc, eq, gte, notInArray } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  financeAccounts,
  financeReviewDismissals,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { samePayeePairs } from "./embedding-store";
import {
  loosePairs,
  type ReviewRow,
  reviewByRules,
  type TransactionReview,
} from "./review";

/** Rows the review reads: the window itself plus the history it compares to. */
const HISTORY_DAYS = 400;
const HISTORY_LIMIT = 5000;

export async function loadReviewRows(ownerId: string): Promise<ReviewRow[]> {
  const t = financeTransactions;
  return db
    .select({
      id: t.id,
      accountId: t.accountId,
      accountName: financeAccounts.name,
      categoryId: t.categoryId,
      type: t.type,
      direction: t.direction,
      amount: t.amount,
      occurredAt: t.occurredAt,
      description: t.description,
      counterparty: t.counterparty,
      reference: t.reference,
      source: t.source,
      status: t.status,
      createdAt: t.createdAt,
    })
    .from(t)
    .leftJoin(financeAccounts, eq(financeAccounts.id, t.accountId))
    .where(
      and(
        eq(t.userId, ownerId),
        // A member's spend awaiting approval is not the owner's to review.
        notInArray(t.status, ["ignored", "awaiting_approval"]),
        // A row still in another currency is compared once it is in rupees.
        eq(t.currency, "INR"),
        gte(t.occurredAt, new Date(Date.now() - HISTORY_DAYS * 86_400_000)),
      ),
    )
    .orderBy(desc(t.occurredAt))
    .limit(HISTORY_LIMIT);
}

export async function loadDismissed(ownerId: string): Promise<Set<string>> {
  const rows = await db
    .select({ key: financeReviewDismissals.key })
    .from(financeReviewDismissals)
    .where(eq(financeReviewDismissals.userId, ownerId));
  return new Set(rows.map((r) => r.key));
}

/**
 * The near-duplicate pairs whose differently spelled payees read the same,
 * for `reviewByRules`' `samePayee`.
 */
export async function loadSamePayee(
  ownerId: string,
  rows: readonly ReviewRow[],
  now: Date,
): Promise<Set<string>> {
  return samePayeePairs(ownerId, loosePairs(rows, now));
}

/** The rule-only review the transactions page opens with. */
export async function loadTransactionReview(
  ownerId: string,
): Promise<TransactionReview> {
  const [rows, dismissed] = await Promise.all([
    loadReviewRows(ownerId),
    loadDismissed(ownerId),
  ]);
  const now = new Date();
  const samePayee = await loadSamePayee(ownerId, rows, now);
  return {
    ...reviewByRules(rows, now, dismissed, { samePayee }),
    ai: { asked: false, error: null },
  };
}
