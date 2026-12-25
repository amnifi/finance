import { and, asc, eq, inArray, isNotNull, isNull, or } from "drizzle-orm";
import type { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema/audit";
import {
  financeAccounts,
  financeAttachments,
  financeCategories,
  financeStatementLines,
  financeStatements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { newAuditLogId, newFinanceCategoryId } from "@/lib/ids";
import { type CoverView, coverOf } from "./balance-cover";
import { addDays } from "./cycle";
import { postToBalance } from "./ledger";
import { financeDayKey, isLiability, type PostingRow, postings } from "./model";

/** Balance checks: their rows, and keeping them true as entries are fixed. */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Reader = Tx | typeof db;

/** Where spending that was never recorded is filed when a balance is checked. */
const UNACCOUNTED = "Unaccounted spending";

export const checkDescription = (gap: number) =>
  gap < 0
    ? "Balance check: spending not recorded"
    : "Balance check: money not recorded";

/** The category for money missing, made on first use. */
export async function unaccountedCategory(
  tx: Tx,
  ownerId: string,
): Promise<string | null> {
  const [existing] = await tx
    .select({ id: financeCategories.id })
    .from(financeCategories)
    .where(
      and(
        eq(financeCategories.userId, ownerId),
        eq(financeCategories.name, UNACCOUNTED),
        isNull(financeCategories.parentId),
      ),
    );
  if (existing) return existing.id;
  // A concurrent check may create it first; then that one is used.
  const [created] = await tx
    .insert(financeCategories)
    .values({
      id: newFinanceCategoryId(),
      userId: ownerId,
      kind: "expense",
      name: UNACCOUNTED,
      essential: false,
    })
    .onConflictDoNothing()
    .returning({ id: financeCategories.id });
  return created?.id ?? null;
}

/**
 * An account's checked statements beside its books, and its balance checks.
 * Null for a card or a loan. The books of a past day are today's balance with
 * everything confirmed since taken off; an entry tied to a statement line
 * counts on the day the bank printed.
 */
export async function loadCoverView(
  reader: Reader,
  ownerId: string,
  accountId: string,
): Promise<CoverView | null> {
  const t = financeTransactions;
  const s = financeStatements;
  const l = financeStatementLines;
  const [account] = await reader
    .select({ type: financeAccounts.type, balance: financeAccounts.balance })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.id, accountId),
        eq(financeAccounts.userId, ownerId),
      ),
    );
  if (!account || isLiability(account.type)) return null;
  // One after another: inside a transaction these share a single connection.
  const rows = await reader
    .select()
    .from(t)
    .where(
      and(
        eq(t.userId, ownerId),
        eq(t.status, "confirmed"),
        or(eq(t.accountId, accountId), eq(t.settledAccountId, accountId)),
      ),
    );
  const statements = await reader
    .select()
    .from(s)
    .where(
      and(
        eq(s.userId, ownerId),
        eq(s.accountId, accountId),
        eq(s.status, "checked"),
        isNotNull(s.periodStart),
        isNotNull(s.periodEnd),
        isNotNull(s.opening),
        isNotNull(s.closing),
      ),
    )
    .orderBy(asc(s.periodStart), asc(s.id));
  const lines = statements.length
    ? await reader
        .select()
        .from(l)
        .where(
          and(
            eq(l.userId, ownerId),
            inArray(
              l.statementId,
              statements.map((statement) => statement.id),
            ),
          ),
        )
    : [];

  const printed = new Map<string, string>();
  for (const { transactionId, day } of lines) {
    if (transactionId && day > (printed.get(transactionId) ?? "")) {
      printed.set(transactionId, day);
    }
  }
  const moves = rows.map((row) => ({
    day: printed.get(row.id) ?? financeDayKey(row.occurredAt),
    delta: postings(row, (id) =>
      id === accountId ? account.type : undefined,
    ).reduce((sum, { delta }) => sum + delta, 0),
  }));
  const booksOn = (day: string) =>
    account.balance -
    moves.reduce((sum, m) => (m.day > day ? sum + m.delta : sum), 0);
  const bankOn = (day: string): number | null => {
    const at = statements.find(
      (st) =>
        // The day before a period starts ends on its opening balance.
        addDays(st.periodStart as string, -1) <= day &&
        day <= (st.periodEnd as string),
    );
    if (!at) return null;
    return lines.reduce(
      (sum, line) =>
        line.statementId === at.id && line.day <= day
          ? sum + (line.direction === "debit" ? -line.amount : line.amount)
          : sum,
      at.opening as number,
    );
  };

  return {
    statements: statements.map((st) => ({
      start: st.periodStart as string,
      end: st.periodEnd as string,
      books: booksOn(st.periodEnd as string),
      bank: st.closing as number,
    })),
    checks: rows
      .filter((row) => row.balanceCheck && row.accountId === accountId)
      .map((row) => {
        const day = financeDayKey(row.occurredAt);
        const bank = bankOn(day);
        return {
          id: row.id,
          day,
          madeAt: row.createdAt.toISOString(),
          madeDay: financeDayKey(row.createdAt),
          amount: row.direction === "debit" ? -row.amount : row.amount,
          off: bank === null ? null : booksOn(day) - bank,
        };
      }),
  };
}

type MovedRow = PostingRow & {
  id: string;
  occurredAt: Date;
  createdAt: Date;
  source: string;
  balanceCheck: boolean;
};

/**
 * Called once a statement's fix is posted: takes what it moved back out of the
 * balance check that already counted it. `before` is the entry as it was and
 * `after` as it is now; null for one that wasn't, or is no longer, there.
 */
export async function settleChecks(
  tx: Tx,
  ownerId: string,
  before: MovedRow | null,
  after: MovedRow | null,
): Promise<void> {
  const row = after ?? before;
  if (!row || row.balanceCheck) return;
  const ids = [
    ...new Set(
      [before, after].flatMap((r) =>
        r ? [r.accountId, r.settledAccountId] : [],
      ),
    ),
  ].filter((id): id is string => id !== null);
  if (ids.length === 0) return;
  const accounts = await tx
    .select({ id: financeAccounts.id, type: financeAccounts.type })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.userId, ownerId),
        inArray(financeAccounts.id, ids),
      ),
    )
    .orderBy(asc(financeAccounts.id));
  const typeOf = (id: string) => accounts.find((a) => a.id === id)?.type;
  const moved = (r: MovedRow | null, accountId: string) =>
    r
      ? postings(r, typeOf)
          .filter((p) => p.accountId === accountId)
          .reduce((sum, p) => sum + p.delta, 0)
      : 0;

  for (const { id: accountId, type } of accounts) {
    const delta = moved(after, accountId) - moved(before, accountId);
    if (delta === 0 || isLiability(type)) continue;
    const view = await loadCoverView(tx, ownerId, accountId);
    // A row added from a statement was missing when any check was made.
    const known = before && row.source !== "statement";
    const check =
      view &&
      coverOf(
        view,
        {
          delta,
          day: financeDayKey(row.occurredAt),
          recordedAt: known ? before.createdAt.toISOString() : null,
        },
        true,
      );
    if (!check) continue;
    await changeCheck(tx, ownerId, check.id, delta);
    // Commits with the change, whichever action made it.
    await tx.insert(auditLogs).values({
      id: newAuditLogId(),
      actorType: "system",
      userId: ownerId,
      action: "finance.balance_check.adjusted",
      targetType: "finance_transaction",
      targetId: check.id,
      metadata: { becauseOf: row.id },
    });
  }
}

/** Takes `delta` out of a check, which goes when nothing is left of it. */
async function changeCheck(
  tx: Tx,
  ownerId: string,
  checkId: string,
  delta: number,
): Promise<void> {
  const t = financeTransactions;
  const mine = and(eq(t.id, checkId), eq(t.userId, ownerId));
  const [check] = await tx.select().from(t).where(mine).for("update");
  if (!check) throw new Error("The balance check is gone.");
  const was = check.direction === "debit" ? -check.amount : check.amount;
  const left = was - delta;
  await postToBalance(tx, ownerId, check, -1);
  if (left === 0) {
    // Files on it are left for the sweep, which removes their stored copies.
    await tx
      .update(financeAttachments)
      .set({ transactionId: null })
      .where(
        and(
          eq(financeAttachments.userId, ownerId),
          eq(financeAttachments.transactionId, checkId),
        ),
      );
    await tx.delete(t).where(mine);
    return;
  }
  const flipped = left < 0 !== was < 0;
  const next = {
    amount: Math.abs(left),
    direction: left < 0 ? ("debit" as const) : ("credit" as const),
  };
  await tx
    .update(t)
    .set({
      ...next,
      ...(flipped
        ? {
            categoryId:
              left < 0 ? await unaccountedCategory(tx, ownerId) : null,
            ...(check.description === checkDescription(was)
              ? { description: checkDescription(left) }
              : {}),
          }
        : {}),
      updatedAt: new Date(),
    })
    .where(mine);
  await postToBalance(tx, ownerId, { ...check, ...next }, 1);
}
