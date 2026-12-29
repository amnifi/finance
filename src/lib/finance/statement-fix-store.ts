import { and, eq, inArray, like, or, sql } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  type FinanceTransaction,
  financeAttachments,
  financeSettlementItemSends,
  financeSettlementItems,
  financeStatementLines,
  financeStatements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { newFinanceTransactionId } from "@/lib/ids";
import { settleChecks } from "./balance-check";
import { fromWallClock } from "./cycle";
import { postToBalance, recordTransactions } from "./ledger";
import { financeDayKey, NO_CONVERSION, toWallClock } from "./model";
import { loadScopeContext, sharingFor } from "./scope-store";
import { lockAccounts, poolMembersOf } from "./settlement-link";
import { PAIRED_PREFIX } from "./settlement-match";
import { bothSides, sidesOf } from "./statement-claims";
import {
  type FixAction,
  type FixChange,
  type FixLine,
  planFix,
} from "./statement-fix";
import { fuelPairs } from "./statement-fuel";
import { compareStatement, loadHolds } from "./statement-importer";

/**
 * Applies the owner's fix to an entry the statement lacks. Everything happens
 * in one database transaction, under the statement's lock and then its
 * accounts', and is planned again there from the rows as they are.
 */

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

export type FixResult =
  | { ok: true; change: FixChange; removed: string[]; confirmed: string[] }
  | { ok: false; error: string };

const refuse = (error: string): FixResult => ({ ok: false, error });

export const ENTRY_GONE =
  "That entry isn't one this statement lacks any more. Open the statement again.";

/** Refusals found after something was written, so all of it is undone. */
class Undo extends Error {}

/** Whether a settlement's line was paid by one of these transactions. */
async function inSettlement(tx: Tx, ownerId: string, ids: string[]) {
  const [item] = await tx
    .select({ id: financeSettlementItems.id })
    .from(financeSettlementItems)
    .where(
      and(
        eq(financeSettlementItems.userId, ownerId),
        inArray(financeSettlementItems.transactionId, ids),
      ),
    )
    .limit(1);
  if (item) return true;
  const [send] = await tx
    .select({ id: financeSettlementItemSends.transactionId })
    .from(financeSettlementItemSends)
    .where(inArray(financeSettlementItemSends.transactionId, ids))
    .limit(1);
  return Boolean(send);
}

/** Whether an alert email was set aside because of one of these rows. */
async function hasPairedAlert(tx: Tx, ownerId: string, ids: string[]) {
  const t = financeTransactions;
  const [alert] = await tx
    .select({ id: t.id })
    .from(t)
    .where(
      and(
        eq(t.userId, ownerId),
        eq(t.status, "ignored"),
        or(...ids.map((id) => like(t.notes, `${PAIRED_PREFIX}${id}:%`))),
      ),
    )
    .limit(1);
  return Boolean(alert);
}

export async function applyFix(
  ownerId: string,
  input: {
    statementId: string;
    transactionId: string;
    action: FixAction | "merge_fuel";
    version?: string;
    lineIds: string[];
  },
): Promise<FixResult> {
  const { statementId, transactionId, action } = input;
  const lineIds = [...new Set(input.lineIds)];
  const compared = await compareStatement(ownerId, statementId);
  if (
    !compared?.booksOnly.includes(transactionId) &&
    !compared?.kept.includes(transactionId)
  ) {
    return refuse(ENTRY_GONE);
  }
  try {
    return await db.transaction((tx) =>
      fix(tx, ownerId, {
        statementId,
        transactionId,
        action,
        lineIds,
        version: input.version,
        books: compared.booksOnly,
      }),
    );
  } catch (error) {
    if (error instanceof Undo) return refuse(error.message);
    throw error;
  }
}

async function fix(
  tx: Tx,
  ownerId: string,
  {
    statementId,
    transactionId,
    action,
    lineIds,
    version,
    books,
  }: {
    books: string[];
    statementId: string;
    transactionId: string;
    action: FixAction | "merge_fuel";
    version?: string;
    lineIds: string[];
  },
): Promise<FixResult> {
  const t = financeTransactions;
  const l = financeStatementLines;
  const [statement] = await tx
    .select()
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.userId, ownerId),
        eq(financeStatements.id, statementId),
      ),
    )
    .for("update");
  if (statement?.status !== "checked" || !statement.accountId) {
    return refuse(ENTRY_GONE);
  }
  const accounts = await poolMembersOf(tx, ownerId, statement.accountId);
  const mine = and(eq(t.userId, ownerId), eq(t.id, transactionId));
  const [seen] = await tx
    .select({ from: t.accountId, to: t.settledAccountId })
    .from(t)
    .where(mine);
  // A transfer's other account too, in one go, so locks are taken in order.
  await lockAccounts(tx, ownerId, [
    ...new Set([
      ...accounts,
      ...[seen?.from, seen?.to].filter((id): id is string => Boolean(id)),
    ]),
  ]);
  const [entry] = await tx.select().from(t).where(mine).for("update");
  if (
    entry?.status !== "confirmed" ||
    entry.balanceCheck ||
    entry.mergedInto ||
    entry.accountId !== seen.from ||
    entry.settledAccountId !== seen.to
  ) {
    return refuse(ENTRY_GONE);
  }

  const lines = await tx
    .select()
    .from(l)
    .where(and(eq(l.userId, ownerId), eq(l.statementId, statementId)))
    .orderBy(l.position);
  const chosen = lines.filter((line) => lineIds.includes(line.id));
  if (chosen.length !== lineIds.length) {
    return refuse("One of those bank lines is gone. Open the statement again.");
  }

  // The side of the entry these accounts' statement prints, by a line's word
  // where a transfer between two of its cards has both.
  const sides = sidesOf(accounts, entry);
  const two = bothSides(accounts, entry);
  const direction = two ? (chosen[0]?.direction ?? sides[0]) : sides[0];
  if (!direction) return refuse(ENTRY_GONE);
  const holds = [
    ...lines,
    ...(await loadHolds(tx, { ownerId, statementId, accountIds: accounts })),
  ].filter((h) => h.transactionId === entry.id);
  if (holds.some((h) => !two || h.direction === direction)) {
    return refuse(ENTRY_GONE);
  }

  const addedIds = chosen.flatMap((line) => line.transactionId ?? []);
  const added = addedIds.length
    ? await tx
        .select()
        .from(t)
        .where(and(eq(t.userId, ownerId), inArray(t.id, addedIds)))
        .for("update")
    : [];
  const rowOf = (line: { transactionId: string | null }) =>
    added.find((row) => row.id === line.transactionId);
  const merging = action === "merge_fuel";
  if (merging) {
    const pair = (await fuelPairs(tx, ownerId, books, lines)).get(entry.id);
    if (
      !pair ||
      pair.version !== version ||
      chosen.length !== 1 ||
      pair.lineId !== chosen[0].id ||
      statement.keptTransactionIds.includes(entry.id)
    ) {
      return refuse(
        "This fuel match changed. Open the statement again to review it.",
      );
    }
    if (await inSettlement(tx, ownerId, [entry.id]))
      return refuse("This fuel payment is part of a settlement.");
  }
  const plan = merging
    ? { ok: true as const, change: { amount: chosen[0].amount } }
    : planFix(
        action,
        {
          id: entry.id,
          day: financeDayKey(entry.occurredAt),
          direction,
          amount: entry.amount,
          currency: entry.currency,
          type: entry.type,
        },
        chosen.map(
          (line): FixLine => ({
            ...line,
            transactionStatus: rowOf(line)?.status ?? null,
          }),
        ),
      );
  if (!plan.ok) return plan;
  // Only a row the statement itself added may be replaced or confirmed here.
  if (added.some((row) => row.source !== "statement")) {
    return refuse("One of those bank lines is already in your books.");
  }
  if (added.length > 0) {
    if (await hasPairedAlert(tx, ownerId, addedIds)) {
      return refuse(
        "A bank email is already paired with one of those lines. Confirm that line, then delete this entry if it is the same money.",
      );
    }
    if (await inSettlement(tx, ownerId, addedIds)) {
      return refuse("One of those bank lines is part of a settlement.");
    }
  }

  if (action === "split") {
    if (await inSettlement(tx, ownerId, [entry.id])) {
      return refuse(
        "This entry is part of a settlement, so it can't be split. Match it to the lines as one entry instead.",
      );
    }
    const [first, ...others] = chosen;
    // The entry becomes the first line, so its own added row goes.
    await absorb(tx, ownerId, entry.id, rowOf(first));
    await rewrite(tx, ownerId, entry, { amount: first.amount });
    const confirmed: string[] = [];
    for (const line of others) {
      const id = await confirmPart(tx, ownerId, entry, line, rowOf(line));
      confirmed.push(id);
      await tx
        .update(l)
        .set({
          transactionId: id,
          ...(rowOf(line) ? {} : { outcome: "added" as const }),
        })
        .where(and(eq(l.userId, ownerId), eq(l.id, line.id)));
    }
    await hold(tx, ownerId, entry.id, [first.id]);
    const gone = rowOf(first);
    return {
      ok: true,
      change: {},
      removed: gone ? [gone.id] : [],
      confirmed,
    };
  }

  if (
    (merging || action === "correct") &&
    Object.keys(plan.change).length > 0
  ) {
    // Another account's statement may already agree with a transfer as it is.
    const [elsewhere] = await tx
      .select({ id: l.id })
      .from(l)
      .where(and(eq(l.userId, ownerId), eq(l.transactionId, entry.id)))
      .limit(1);
    if (elsewhere) {
      return refuse(
        "Another statement already agrees with this entry as it is, so it can't be corrected here.",
      );
    }
  }
  for (const row of added) {
    if (merging && row.status === "confirmed") {
      await postToBalance(tx, ownerId, row, -1);
      await settleChecks(tx, ownerId, row, null);
    }
    await absorb(tx, ownerId, entry.id, row);
  }
  const now =
    merging || action === "correct"
      ? await rewrite(tx, ownerId, entry, plan.change)
      : entry;
  await hold(
    tx,
    ownerId,
    entry.id,
    chosen.map((line) => line.id),
  );
  await settleChecks(tx, ownerId, entry, now, { fixed: true });
  return {
    ok: true,
    change: plan.change,
    removed: added.map((row) => row.id),
    confirmed: [],
  };
}

/** Ties lines to a transaction. */
async function hold(
  tx: Tx,
  ownerId: string,
  transactionId: string,
  lineIds: string[],
) {
  await tx
    .update(financeStatementLines)
    .set({ outcome: "matched", transactionId })
    .where(
      and(
        eq(financeStatementLines.userId, ownerId),
        inArray(financeStatementLines.id, lineIds),
      ),
    );
}

/**
 * Deletes a statement row the entry stands for. Its files, and any overlapping
 * statement's line for the same money, move to the entry. The caller reverses any posting first.
 */
async function absorb(
  tx: Tx,
  ownerId: string,
  entryId: string,
  row: FinanceTransaction | undefined,
) {
  if (!row) return;
  await tx
    .update(financeAttachments)
    .set({ transactionId: entryId })
    .where(
      and(
        eq(financeAttachments.userId, ownerId),
        eq(financeAttachments.transactionId, row.id),
      ),
    );
  await tx
    .update(financeStatementLines)
    .set({ outcome: "matched", transactionId: entryId })
    .where(
      and(
        eq(financeStatementLines.userId, ownerId),
        eq(financeStatementLines.transactionId, row.id),
      ),
    );
  await tx
    .delete(financeTransactions)
    .where(
      and(
        eq(financeTransactions.userId, ownerId),
        eq(financeTransactions.id, row.id),
      ),
    );
}

/** Edits the entry as the form would: off the balances, changed, on again. */
async function rewrite(
  tx: Tx,
  ownerId: string,
  entry: FinanceTransaction,
  change: FixChange,
) {
  if (Object.keys(change).length === 0) return entry;
  const next = {
    type: entry.type,
    status: entry.status,
    accountId: entry.accountId,
    settledAccountId: entry.settledAccountId,
    direction: change.direction ?? entry.direction,
    amount: change.amount ?? entry.amount,
  };
  // Money in is never shared, so a flipped entry's sharing is decided again.
  const decided = sharingFor(
    await loadScopeContext(tx, ownerId, [entry.accountId]),
    next,
    null,
    entry,
  );
  if (!decided.ok) throw new Undo(decided.error);
  const occurredAt = change.day
    ? (fromWallClock(
        `${change.day}${toWallClock(entry.occurredAt).slice(10)}`,
      ) as Date)
    : entry.occurredAt;
  await postToBalance(tx, ownerId, entry, -1);
  await tx
    .update(financeTransactions)
    .set({
      amount: next.amount,
      direction: next.direction,
      ...decided.sharing,
      ...(change.amount === undefined ? {} : NO_CONVERSION),
      // A category for spending says nothing about money in.
      ...(change.direction ? { categoryId: null } : {}),
      occurredAt,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(financeTransactions.userId, ownerId),
        eq(financeTransactions.id, entry.id),
      ),
    );
  await postToBalance(tx, ownerId, next, 1);
  return {
    ...entry,
    ...next,
    occurredAt,
  };
}

/** One more part of a split entry, filed and shared as the entry is. */
async function confirmPart(
  tx: Tx,
  ownerId: string,
  entry: FinanceTransaction,
  line: { day: string; description: string; amount: number },
  row: FinanceTransaction | undefined,
): Promise<string> {
  const values = {
    type: "transaction" as const,
    status: "confirmed" as const,
    accountId: entry.accountId,
    settledAccountId: null,
    instrumentId: entry.instrumentId,
    direction: entry.direction,
    amount: line.amount,
    categoryId: entry.categoryId,
    counterparty: entry.counterparty,
    description: entry.description,
    notes: entry.notes,
    scope: entry.scope,
    sharedFamilyId: entry.sharedFamilyId,
    spentByUserId: entry.spentByUserId,
  };
  if (!row) {
    const id = newFinanceTransactionId();
    await recordTransactions(tx, [
      {
        ...values,
        id,
        userId: ownerId,
        source: "statement",
        occurredAt: fromWallClock(`${line.day}T12:00`) as Date,
      },
    ]);
    return id;
  }
  await tx
    .update(financeTransactions)
    .set({ ...values, updatedAt: new Date() })
    .where(
      and(
        eq(financeTransactions.userId, ownerId),
        eq(financeTransactions.id, row.id),
      ),
    );
  await postToBalance(tx, ownerId, values, 1);
  return row.id;
}

/**
 * Keeps an entry this statement lacks, so it stops being asked about, or
 * takes that back. Returns why not, or null.
 */
export async function setKept(
  ownerId: string,
  statementId: string,
  transactionId: string,
  keep: boolean,
): Promise<string | null> {
  const compared = await compareStatement(ownerId, statementId);
  const from = keep ? compared?.booksOnly : compared?.kept;
  if (!from?.includes(transactionId)) return ENTRY_GONE;
  const ids = financeStatements.keptTransactionIds;
  // In one statement, so two choices at once don't undo each other.
  await db
    .update(financeStatements)
    .set({
      keptTransactionIds: keep
        ? sql`array_append(array_remove(${ids}, ${transactionId}), ${transactionId})`
        : sql`array_remove(${ids}, ${transactionId})`,
    })
    .where(
      and(
        eq(financeStatements.userId, ownerId),
        eq(financeStatements.id, statementId),
      ),
    );
  return null;
}
