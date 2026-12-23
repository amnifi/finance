import { and, eq, inArray, sql } from "drizzle-orm";
import type { db } from "@/lib/db";
import {
  type FinanceTransaction,
  type FinanceTransactionStatus,
  financeAccounts,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { type PostingRow, postings } from "./model";
import { PERSONAL, type Sharing } from "./scope";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Applies a transaction to the stored balances it touches (`sign` 1), or
 * takes it back off (`sign` -1). Which accounts move, and by how much, is
 * `postings` in `model.ts`: nothing unless confirmed, and two legs for a bill
 * settlement. So an edit is "reverse the old row, apply the new one" whatever
 * changed between them, and a review or an ignore needs no special case.
 *
 * Shared by the manual actions and the Gmail importer, and always run inside
 * the transaction that writes the row, so a balance never drifts from the
 * rows that make it up.
 */
export async function postToBalance(
  tx: Tx,
  ownerId: string,
  row: PostingRow,
  sign: 1 | -1,
): Promise<void> {
  if (row.status !== "confirmed") return;
  const ids = [row.accountId, row.settledAccountId].filter((id): id is string =>
    Boolean(id),
  );
  if (ids.length === 0) return;

  const accounts = await tx
    .select({ id: financeAccounts.id, type: financeAccounts.type })
    .from(financeAccounts)
    .where(
      and(
        inArray(financeAccounts.id, ids),
        eq(financeAccounts.userId, ownerId),
      ),
    )
    .orderBy(financeAccounts.id)
    .for("update");
  const typeOf = (id: string) => accounts.find((a) => a.id === id)?.type;

  for (const { accountId, delta } of postings(row, typeOf)) {
    await tx
      .update(financeAccounts)
      .set({
        balance: sql`${financeAccounts.balance} + ${sign * delta}`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(financeAccounts.id, accountId),
          eq(financeAccounts.userId, ownerId),
        ),
      );
  }
}

/**
 * Moves one locked row to `status`: off the balances as it was, on again as
 * it now is. The Confirm and Ignore buttons, their bulk form and the mail
 * automation all change a status through here.
 *
 * `sharing` is what a row confirmed now is shared as, resolved by the caller
 * from `lib/finance/scope.ts`. A row that is not confirmed is always private,
 * whatever it was before: Family visibility only ever counts confirmed rows,
 * and a reopened row is asked about again when it is confirmed.
 *
 * A member's spend awaiting the owner's approval is the exception: it posts
 * only through `approveSpend`, which re-checks the submitter's membership and
 * grant first, so this refuses to move such a row unless told it is that
 * path (`viaApproval`). Every other caller (Confirm, bulk Confirm, the Gmail
 * automation) therefore cannot post one, whatever it checked before.
 */
export async function changeStatus(
  tx: Tx,
  ownerId: string,
  row: FinanceTransaction,
  status: FinanceTransactionStatus,
  sharing: Sharing,
  viaApproval = false,
): Promise<void> {
  if (
    !viaApproval &&
    (row.status === "awaiting_approval" || status === "awaiting_approval")
  ) {
    throw new Error("A spend awaiting approval changes only by approval.");
  }
  await postToBalance(tx, ownerId, row, -1);
  await tx
    .update(financeTransactions)
    .set({
      status,
      ...(status === "confirmed" ? sharing : PERSONAL),
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(financeTransactions.id, row.id),
        eq(financeTransactions.userId, ownerId),
      ),
    );
  await postToBalance(tx, ownerId, { ...row, status }, 1);
}

export type NewTransaction = typeof financeTransactions.$inferInsert & {
  id: string;
  userId: string;
};

/**
 * Inserts transactions and posts each to the balances it moves, inside the
 * caller's database transaction: the batch grid and a settlement's "paid"
 * tick both write through here, so they keep balances exactly as the
 * transaction form does.
 */
export async function recordTransactions(
  tx: Tx,
  rows: NewTransaction[],
): Promise<void> {
  if (rows.length === 0) return;
  await tx.insert(financeTransactions).values(rows);
  for (const row of rows) {
    await postToBalance(
      tx,
      row.userId,
      {
        type: row.type ?? "transaction",
        status: row.status ?? "confirmed",
        direction: row.direction,
        amount: row.amount,
        accountId: row.accountId ?? null,
        settledAccountId: row.settledAccountId ?? null,
      },
      1,
    );
  }
}
