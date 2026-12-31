import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  lte,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { db } from "@/lib/db";
import { auditLogs } from "@/lib/db/schema/audit";
import type { FinanceTransaction } from "@/lib/db/schema/finance";
import {
  financeSettlementItemSends,
  financeSettlementItems,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { newAuditLogId } from "@/lib/ids";
import { settleChecks } from "./balance-check";
import { postToBalance } from "./ledger";
import { lockPayments, pairCardCredits } from "./settlement-link";
import { AUTO_TOLERANCE, DAY_MS } from "./settlement-match";

const t = financeTransactions;
const items = financeSettlementItems;
const sends = financeSettlementItemSends;

/** How long after it was ticked a line is still looked at. */
const LOOKBACK_DAYS = 60;
/** How far from the tick's own time an ignored alert may sit. */
const WINDOW_MS = 3 * DAY_MS;

export type Rematched = { itemId: string; ticked: string; alert: string };

/**
 * Links ticked lines that still wait for an alert to an imported row that was
 * set `ignored` as a duplicate before matching existed. The import-time merge
 * only looks at an alert when it first arrives, so these never linked.
 *
 * For a line whose payment a tick recorded (no `matched_at`), an ignored
 * debit from the same account, the same amount (to the paisa), within three
 * days and used by no line is folded into the ticked row as the import-time
 * merge would: its moment, reference, payee and mail source, with the ticked
 * row's posting kept (the money moves once, balances do not change). The
 * ignored row stays as ignored history with its reference and mail link
 * cleared, because a reference is unique per account, `mergedInto` set so it
 * is spent and never matches a second payment, and a note saying where it
 * went. An ignored CRED credit on the card stays ignored.
 * Bounded to lines ticked in the last 60 days. Safe to run repeatedly.
 */
/**
 * A genuine, unspent mail import: it came from a bank alert, and was not
 * already folded into a payment. A confirmed one is only offered while it
 * is an uncategorised ordinary payment, so no spending the owner filed is
 * ever swallowed.
 */
const genuineAlert = () =>
  and(
    isNotNull(t.emailImportId),
    isNull(t.mergedInto),
    or(
      ne(t.status, "confirmed"),
      and(isNull(t.categoryId), eq(t.type, "transaction")),
    ),
  );

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/**
 * Folds an imported row into the ticked row that is its payment: the ticked
 * row takes the alert's moment, amount, reference, payee and mail source and
 * keeps its own posting (the money moves once), the line is marked matched,
 * and a card bill's paired credit is closed. The alert row stays as ignored
 * history with its reference and mail link cleared, because a reference is
 * unique per account, and a note saying where it went. Null, changing
 * nothing, when the line or the rows are no longer in that state.
 */
export async function foldAlertIntoTick(
  tx: Tx,
  ownerId: string,
  lineId: string,
  alertId: string,
  now: Date,
) {
  // Take the account lock before locking either row, just like manual
  // linking and undo. Recheck the payment after waiting for the lock.
  const [initial] = await tx
    .select({ accountId: t.accountId, transactionId: t.id })
    .from(items)
    .innerJoin(t, eq(t.id, items.transactionId))
    .where(
      and(
        eq(items.id, lineId),
        eq(items.userId, ownerId),
        eq(t.userId, ownerId),
      ),
    );
  if (!initial?.accountId) return null;
  await lockPayments(tx, ownerId, initial.accountId);
  const [locked] = await tx
    .select({ line: items, row: t })
    .from(items)
    .innerJoin(t, eq(t.id, items.transactionId))
    .where(
      and(
        eq(items.id, lineId),
        eq(items.userId, ownerId),
        isNull(items.matchedAt),
        eq(t.id, initial.transactionId),
        eq(t.userId, ownerId),
        eq(t.accountId, initial.accountId),
        isNull(t.emailImportId),
        eq(t.status, "confirmed"),
      ),
    )
    .for("update");
  if (!locked?.row.accountId) return null;
  const { line, row } = locked;

  const [best] = await tx
    .select()
    .from(t)
    .where(
      and(
        eq(t.id, alertId),
        eq(t.userId, ownerId),
        eq(t.accountId, initial.accountId),
        eq(t.currency, row.currency),
        eq(t.balanceCheck, false),
        eq(t.direction, "debit"),
        ne(t.id, row.id),
        inArray(t.status, ["ignored", "needs_review", "confirmed"]),
        genuineAlert(),
        notExists(
          tx
            .select({ one: sql`1` })
            .from(items)
            .where(eq(items.transactionId, t.id)),
        ),
        notExists(
          tx
            .select({ one: sql`1` })
            .from(sends)
            .where(eq(sends.transactionId, t.id)),
        ),
      ),
    )
    .for("update");
  if (!best) return null;

  // An imported row that was counted is taken back out of the balances: the
  // ticked row is the payment now.
  if (best.status === "confirmed") {
    await postToBalance(tx, ownerId, best, -1);
    await settleChecks(tx, ownerId, best, null);
  }
  await tx
    .update(t)
    .set({
      status: "ignored",
      reference: null,
      emailImportId: null,
      mergedInto: row.id,
      notes: `Folded into payment ${row.id}${best.reference ? ` (reference ${best.reference})` : ""}.`,
      updatedAt: now,
    })
    .where(eq(t.id, best.id));
  await postToBalance(tx, ownerId, row, -1);
  const [updated] = await tx
    .update(t)
    .set({
      amount: best.amount,
      occurredAt: best.occurredAt,
      description: best.description,
      counterparty: best.counterparty,
      reference: best.reference,
      balanceAfter: best.balanceAfter,
      instrumentId: best.instrumentId ?? row.instrumentId,
      emailImportId: best.emailImportId,
      source: "gmail",
      updatedAt: now,
    })
    .where(eq(t.id, row.id))
    .returning();
  await postToBalance(tx, ownerId, updated, 1);
  await settleChecks(tx, ownerId, row, updated);
  await tx
    .update(items)
    .set({ amount: best.amount, matchedAt: now, updatedAt: now })
    .where(eq(items.id, line.id));
  if (row.type === "bill_settlement" && row.settledAccountId) {
    await pairCardCredits(tx, ownerId, {
      id: row.id,
      cardId: row.settledAccountId,
      amount: best.amount,
      at: best.occurredAt,
    });
  }
  return {
    itemId: line.id,
    ticked: row.id,
    alert: best.id,
    detail: {
      transactionId: row.id,
      alertTransactionId: best.id,
      reference: best.reference,
      amountBefore: row.amount,
      amountAfter: best.amount,
      occurredAtBefore: row.occurredAt.toISOString(),
      occurredAtAfter: best.occurredAt.toISOString(),
    },
  };
}

export type AlertCandidate = {
  id: string;
  description: string;
  counterparty: string | null;
  reference: string | null;
  occurredAt: Date;
  amount: number;
  status: FinanceTransaction["status"];
  /** The alert's amount less the line's, paise. */
  difference: number;
};

/** How far from the tick a person may look for its alert. */
const FIND_WINDOW_MS = 7 * DAY_MS;

/**
 * Imported rows that could be the alert for a ticked line the bank has not
 * matched: debits from the same account within a week of the tick, ignored
 * duplicates included, not linked to any line, nearest amount first.
 */
export async function findAlertCandidates(
  reader: Tx | typeof db,
  ownerId: string,
  lineId: string,
): Promise<AlertCandidate[]> {
  const [found] = await reader
    .select({ item: items, row: t })
    .from(items)
    .innerJoin(t, eq(t.id, items.transactionId))
    .where(and(eq(items.id, lineId), eq(items.userId, ownerId)));
  if (!found || found.item.matchedAt || !found.row.accountId) return [];
  const { row } = found;
  const rows = await reader
    .select()
    .from(t)
    .where(
      and(
        eq(t.userId, ownerId),
        eq(t.accountId, row.accountId as string),
        eq(t.direction, "debit"),
        ne(t.id, row.id),
        eq(t.currency, row.currency),
        eq(t.balanceCheck, false),
        inArray(t.status, ["ignored", "needs_review", "confirmed"]),
        genuineAlert(),
        gte(t.occurredAt, new Date(row.occurredAt.getTime() - FIND_WINDOW_MS)),
        lte(t.occurredAt, new Date(row.occurredAt.getTime() + FIND_WINDOW_MS)),
        notExists(
          reader
            .select({ one: sql`1` })
            .from(items)
            .where(eq(items.transactionId, t.id)),
        ),
        notExists(
          reader
            .select({ one: sql`1` })
            .from(sends)
            .where(eq(sends.transactionId, t.id)),
        ),
      ),
    )
    .orderBy(asc(t.occurredAt))
    .limit(200);
  return rows
    .map((r) => ({
      id: r.id,
      description: r.description,
      counterparty: r.counterparty,
      reference: r.reference,
      occurredAt: r.occurredAt,
      amount: r.amount,
      status: r.status,
      difference: r.amount - row.amount,
    }))
    .sort(
      (a, b) =>
        Math.abs(a.difference) - Math.abs(b.difference) ||
        Math.abs(a.occurredAt.getTime() - row.occurredAt.getTime()) -
          Math.abs(b.occurredAt.getTime() - row.occurredAt.getTime()),
    )
    .slice(0, 12);
}

export async function rematchTickedLines(
  now = new Date(),
  /** Only this owner's lines; every owner's when omitted. */
  ownerId?: string,
): Promise<Rematched[]> {
  const since = new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS);
  const ticks = await db
    .select({ itemId: items.id, ownerId: items.userId, txId: t.id })
    .from(items)
    .innerJoin(t, eq(t.id, items.transactionId))
    .where(
      and(
        ownerId ? eq(items.userId, ownerId) : undefined,
        isNull(items.matchedAt),
        eq(t.source, "manual"),
        isNull(t.emailImportId),
        eq(t.status, "confirmed"),
        eq(t.direction, "debit"),
        gte(t.createdAt, since),
      ),
    );

  const done: Rematched[] = [];
  for (const tick of ticks) {
    const merged = await db.transaction(async (tx) => {
      const [row] = await tx.select().from(t).where(eq(t.id, tick.txId));
      if (!row?.accountId) return null;
      const found = await tx
        .select()
        .from(t)
        .where(
          and(
            eq(t.userId, tick.ownerId),
            eq(t.accountId, row.accountId),
            eq(t.direction, "debit"),
            eq(t.status, "ignored"),
            genuineAlert(),
            eq(t.currency, row.currency),
            eq(t.balanceCheck, false),
            gte(t.amount, row.amount - AUTO_TOLERANCE),
            lte(t.amount, row.amount + AUTO_TOLERANCE),
            gte(t.occurredAt, new Date(row.occurredAt.getTime() - WINDOW_MS)),
            lte(t.occurredAt, new Date(row.occurredAt.getTime() + WINDOW_MS)),
            notExists(
              tx
                .select({ one: sql`1` })
                .from(items)
                .where(eq(items.transactionId, t.id)),
            ),
            notExists(
              tx
                .select({ one: sql`1` })
                .from(sends)
                .where(eq(sends.transactionId, t.id)),
            ),
          ),
        );
      if (found.length === 0) return null;
      // The nearest in amount, then in time. Two equally near are
      // ambiguous, and left for a person to pick.
      const rank = (c: (typeof found)[number]) => [
        Math.abs(c.amount - row.amount),
        Math.abs(c.occurredAt.getTime() - row.occurredAt.getTime()),
      ];
      found.sort((a, b) => rank(a)[0] - rank(b)[0] || rank(a)[1] - rank(b)[1]);
      const [best, next] = found;
      if (
        next &&
        rank(best)[0] === rank(next)[0] &&
        Math.abs(rank(best)[1] - rank(next)[1]) < 60 * 60_000
      ) {
        return null;
      }
      const folded = await foldAlertIntoTick(
        tx,
        tick.ownerId,
        tick.itemId,
        best.id,
        now,
      );
      if (!folded) return null;
      await tx.insert(auditLogs).values({
        id: newAuditLogId(),
        actorType: "system",
        actorId: "worker.settlement-rematch",
        userId: tick.ownerId,
        action: "finance.settlement.item.rematched",
        targetType: "finance_settlement_item",
        targetId: tick.itemId,
        metadata: folded.detail,
      });
      return {
        itemId: folded.itemId,
        ticked: folded.ticked,
        alert: folded.alert,
      };
    });
    if (merged) done.push(merged);
  }
  return done;
}
