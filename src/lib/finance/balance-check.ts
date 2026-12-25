import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
} from "drizzle-orm";
import type { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema/audit";
import {
  financeAccounts,
  financeAttachments,
  financeCategories,
  financeCheckAdjustments,
  financeStatementLines,
  financeStatements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  newAuditLogId,
  newFinanceCategoryId,
  newFinanceCheckAdjustmentId,
} from "@/lib/ids";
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
        inArray(t.status, ["confirmed", "needs_review"]),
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
  const deltaOf = (row: (typeof rows)[number]) =>
    postings({ ...row, status: "confirmed" }, (id) =>
      id === accountId ? account.type : undefined,
    ).reduce((sum, { delta }) => sum + delta, 0);
  const dayOf = (row: (typeof rows)[number]) =>
    printed.get(row.id) ?? financeDayKey(row.occurredAt);
  const confirmed = rows.filter((row) => row.status === "confirmed");
  const moves = confirmed.map((r) => ({ day: dayOf(r), delta: deltaOf(r) }));
  // Only what a statement line stands for: the bank has that for certain.
  const waiting = rows
    .filter(
      (row) =>
        row.status === "needs_review" &&
        row.currency === "INR" &&
        printed.has(row.id),
    )
    .map((r) => ({ day: dayOf(r), delta: deltaOf(r) }));
  const booksOn = (day: string) =>
    account.balance -
    moves.reduce((sum, m) => (m.day > day ? sum + m.delta : sum), 0);
  const waitingOn = (day: string) =>
    waiting.reduce((sum, m) => (m.day <= day ? sum + m.delta : sum), 0);

  const bank = new Map<string, number>();
  for (const st of statements) {
    const start = st.periodStart as string;
    const end = st.periodEnd as string;
    const mine = lines.filter((line) => line.statementId === st.id);
    const known = new Set([
      // The day before a period starts ends on its opening balance.
      addDays(start, -1),
      ...mine.map((line) => line.day),
      ...confirmed
        .filter((row) => row.balanceCheck)
        .map((row) => financeDayKey(row.occurredAt))
        .filter((day) => start <= day && day <= end),
      end,
    ]);
    for (const day of known) {
      // Where two statements overlap, the first says it.
      if (bank.has(day)) continue;
      bank.set(
        day,
        mine.reduce(
          (sum, line) =>
            line.day <= day
              ? sum + (line.direction === "debit" ? -line.amount : line.amount)
              : sum,
          st.opening as number,
        ),
      );
    }
  }

  return {
    statements: statements.map((st) => ({
      start: st.periodStart as string,
      end: st.periodEnd as string,
      books: booksOn(st.periodEnd as string),
      bank: st.closing as number,
    })),
    days: [...bank]
      .map(([day, amount]) => ({
        day,
        off: booksOn(day) - amount,
        waiting: waitingOn(day),
      }))
      .sort((a, b) => a.day.localeCompare(b.day)),
    checks: confirmed
      .filter((row) => row.balanceCheck && row.accountId === accountId)
      .map((row) => ({
        id: row.id,
        day: financeDayKey(row.occurredAt),
        madeAt: row.createdAt.toISOString(),
        madeDay: financeDayKey(row.createdAt),
        amount: row.direction === "debit" ? -row.amount : row.amount,
      })),
  };
}

type MovedRow = PostingRow & {
  id: string;
  occurredAt: Date;
  createdAt: Date;
  source: string;
  balanceCheck: boolean;
};

type Adjustment = typeof financeCheckAdjustments.$inferSelect;

/**
 * Called wherever an entry's posting changes, once the change is posted.
 * `before` is the entry as it was and `after` as it is now; null for one that
 * wasn't, or is no longer, there.
 *
 * What a balance check gave up for the entry earlier goes back first. Then, for
 * an entry read from a statement or one fixed on a statement's page
 * (`fixed`), a check that already counted the entry as it is now gives up the
 * same amount. So undoing a change undoes both halves of it, and every way of
 * making the same edit ends the same. Any other entry leaves checks alone.
 */
export async function settleChecks(
  tx: Tx,
  ownerId: string,
  before: MovedRow | null,
  after: MovedRow | null,
  { fixed = false }: { fixed?: boolean } = {},
): Promise<void> {
  const row = before ?? after;
  if (!row || row.balanceCheck) return;
  const a = financeCheckAdjustments;
  const read = row.source === "statement";
  const history = await tx
    .select()
    .from(a)
    .where(and(eq(a.userId, ownerId), eq(a.transactionId, row.id)))
    .orderBy(asc(a.createdAt), asc(a.id));
  if (!read && !fixed && !history.some((h) => h.undoneAt === null)) return;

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
  const typeOf = (id: string) => accounts.find((acc) => acc.id === id)?.type;
  const moved = (r: MovedRow | null, accountId: string) =>
    r
      ? postings(r, typeOf)
          .filter((p) => p.accountId === accountId)
          .reduce((sum, p) => sum + p.delta, 0)
      : 0;

  for (const { id: accountId, type } of accounts) {
    const was = moved(before, accountId);
    const now = moved(after, accountId);
    if (was === now || isLiability(type)) continue;
    const mine = history.filter((h) => h.accountId === accountId);
    const active = mine.filter((h) => h.undoneAt === null);

    const undone: (Adjustment & { checkId: string })[] = [];
    for (const old of active) {
      const { checkId, amount } = old;
      const put =
        checkId === null
          ? null
          : await changeCheck(tx, ownerId, checkId, -amount);
      if (checkId && put) {
        undone.push({ ...old, checkId });
        await auditCheck(tx, ownerId, checkId, row.id);
      }
      await tx
        .update(a)
        .set({
          undoneAt: new Date(),
          // Even putting some back can leave nothing, until more goes back.
          ...(put?.removed ? { removedCheck: put.removed } : {}),
        })
        .where(eq(a.id, old.id));
    }
    // An entry read from a statement was in none of the checks it was taken from.
    const base =
      read && undone.length > 0
        ? 0
        : was - undone.reduce((sum, h) => sum + h.amount, 0);
    const delta = now - base;
    // Taken back out, or gone: what it did is undone and nothing is new.
    if (delta === 0 || (now === 0 && !fixed)) continue;

    const note = (checkId: string | null, amount: number, removed: Removed) =>
      tx.insert(a).values({
        id: newFinanceCheckAdjustmentId(),
        userId: ownerId,
        accountId,
        transactionId: row.id,
        checkId,
        amount,
        removedCheck: removed,
      });
    const since = active[0]?.createdAt ?? row.createdAt;
    const view = await loadCoverView(tx, ownerId, accountId);
    const cover =
      view &&
      coverOf(
        view,
        {
          delta,
          day: financeDayKey((after ?? row).occurredAt),
          recordedAt: base === 0 ? null : since.toISOString(),
          spells: mine.flatMap((h) =>
            h.undoneAt
              ? [
                  {
                    from: h.createdAt.toISOString(),
                    to: h.undoneAt.toISOString(),
                  },
                ]
              : [],
          ),
        },
        true,
      );
    if (cover) {
      const { check, amount } = cover;
      const done = await changeCheck(tx, ownerId, check.id, amount);
      await note(check.id, amount, done?.removed ?? null);
      await auditCheck(tx, ownerId, check.id, row.id);
    } else if (undone.length > 0) {
      // Nothing proves the new amount, but what was proven before still holds.
      for (const { checkId, amount } of undone) {
        const done = await changeCheck(tx, ownerId, checkId, amount);
        await note(checkId, amount, done?.removed ?? null);
      }
    } else if (read && now !== 0) {
      await note(null, 0, null);
    }
  }
}

/** Commits with the change, whichever action made it. */
async function auditCheck(
  tx: Tx,
  ownerId: string,
  checkId: string,
  because: string,
) {
  await tx.insert(auditLogs).values({
    id: newAuditLogId(),
    actorType: "system",
    userId: ownerId,
    action: "finance.balance_check.adjusted",
    targetType: "finance_transaction",
    targetId: checkId,
    metadata: { becauseOf: because },
  });
}

type CheckRow = typeof financeTransactions.$inferSelect;
type Removed = Record<string, unknown> | null;

/**
 * The check as it stands, or as it was when a change here removed it. Null when
 * the owner deleted it: then there is nothing to change.
 */
async function findCheck(tx: Tx, ownerId: string, checkId: string) {
  const t = financeTransactions;
  const a = financeCheckAdjustments;
  const [row] = await tx
    .select()
    .from(t)
    .where(and(eq(t.id, checkId), eq(t.userId, ownerId)))
    .for("update");
  if (row) return { row, there: true };
  const kept = and(
    eq(a.userId, ownerId),
    eq(a.checkId, checkId),
    isNotNull(a.removedCheck),
  );
  const [last] = await tx
    .select({ check: a.removedCheck })
    .from(a)
    .where(kept)
    .orderBy(desc(a.createdAt))
    .limit(1);
  if (!last?.check) return null;
  // Used once: deleted by the owner after this, it stays deleted.
  await tx.update(a).set({ removedCheck: null }).where(kept);
  const saved = last.check as unknown as CheckRow;
  const [category] = saved.categoryId
    ? await tx
        .select({ id: financeCategories.id })
        .from(financeCategories)
        .where(
          and(
            eq(financeCategories.id, saved.categoryId),
            eq(financeCategories.userId, ownerId),
          ),
        )
    : [];
  return {
    row: {
      ...saved,
      categoryId: category?.id ?? null,
      occurredAt: new Date(saved.occurredAt),
      createdAt: new Date(saved.createdAt),
      updatedAt: new Date(),
    },
    there: false,
  };
}

/**
 * Takes `delta` out of a check; a negative one puts it back. A check with
 * nothing left goes, and its row is returned as `removed` to be kept. Null when
 * there is no such check any more.
 */
async function changeCheck(
  tx: Tx,
  ownerId: string,
  checkId: string,
  delta: number,
): Promise<{ removed: Removed } | null> {
  const t = financeTransactions;
  const mine = and(eq(t.id, checkId), eq(t.userId, ownerId));
  const found = await findCheck(tx, ownerId, checkId);
  if (!found) return null;
  const { row: check, there } = found;
  const was = check.direction === "debit" ? -check.amount : check.amount;
  const left = (there ? was : 0) - delta;
  if (there) await postToBalance(tx, ownerId, check, -1);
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
    return { removed: JSON.parse(JSON.stringify(check)) };
  }
  const flipped = left < 0 !== was < 0;
  const next = {
    ...check,
    amount: Math.abs(left),
    direction: left < 0 ? ("debit" as const) : ("credit" as const),
    ...(flipped
      ? {
          categoryId: left < 0 ? await unaccountedCategory(tx, ownerId) : null,
          description:
            check.description === checkDescription(was)
              ? checkDescription(left)
              : check.description,
        }
      : {}),
    updatedAt: new Date(),
  };
  if (there) await tx.update(t).set(next).where(mine);
  else await tx.insert(t).values(next);
  await postToBalance(tx, ownerId, next, 1);
  return { removed: null };
}
