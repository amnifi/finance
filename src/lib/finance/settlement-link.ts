import {
  and,
  asc,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lte,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import type { db } from "@/lib/db";
import {
  type FinanceSettlementItem,
  type FinanceTransaction,
  financeAccounts,
  financeSettlementItemSends,
  financeSettlementItems,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { settleChecks } from "./balance-check";
import { isCardPaymentCredit } from "./card-payments";
import { billMembers } from "./cards";
import { changeStatus, postToBalance } from "./ledger";
import { billCards } from "./model";
import { PERSONAL, type Sharing } from "./scope";
import {
  AUTO_TOLERANCE,
  CARD_SIDE_CONFIRMED,
  type CardCredit,
  cardSideNote,
  cardSideOf,
  DAY_MS,
  findSuggestions,
  findTicksFor,
  MATCH_WINDOW_MS,
  PAIRED_PREFIX,
  type PaymentPlan,
  type PaymentRow,
  pairedNote,
  suggestTolerance,
} from "./settlement-match";

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

const t = financeTransactions;
const items = financeSettlementItems;
const sends = financeSettlementItemSends;

/**
 * One payer account's payments are matched one at a time: a tick and an
 * import racing over the same payment queue here, so whichever runs second
 * sees the first's row. Held until the surrounding transaction ends. Always
 * taken before any row lock, so two paths never wait on each other.
 */
export async function lockPayments(
  tx: Tx,
  ownerId: string,
  accountId: string,
): Promise<void> {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtextextended(${`payments:${ownerId}:${accountId}`}, 0))`,
  );
}

/**
 * Locks accounts so that whatever adds or claims their payments takes turns.
 * In id order, so two callers never wait on each other. Taken after a
 * statement's row lock, where there is one.
 */
export async function lockAccounts(
  tx: Tx,
  ownerId: string,
  accountIds: string[],
): Promise<void> {
  await tx
    .select({ id: financeAccounts.id })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.userId, ownerId),
        inArray(financeAccounts.id, accountIds),
      ),
    )
    .orderBy(asc(financeAccounts.id))
    // Not `update`: that would also stall an alert importing its row.
    .for("no key update");
}

function asPaymentRow(row: FinanceTransaction): PaymentRow {
  return {
    id: row.id,
    accountId: row.accountId,
    settledAccountId: row.settledAccountId,
    type: row.type,
    direction: row.direction,
    amount: row.amount,
    currency: row.currency,
    occurredAt: row.occurredAt,
    status: row.status,
    linked: false,
  };
}

/** What the matching reads run against: a transaction, or the database. */
type Reader = Tx | typeof import("@/lib/db").db;

/**
 * Every card on the same statement as `cardId`, the card included: cards on
 * one shared limit with one due day are paid by paying any of them, so a
 * payment to one settles the bill of all.
 */
export async function poolMembersOf(
  reader: Reader,
  ownerId: string,
  cardId: string,
): Promise<string[]> {
  const cards = await reader
    .select({
      id: financeAccounts.id,
      type: financeAccounts.type,
      limitGroupId: financeAccounts.limitGroupId,
      dueDay: financeAccounts.dueDay,
    })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.userId, ownerId),
        eq(financeAccounts.type, "credit_card"),
      ),
    );
  const bills = billCards(cards);
  const bill = bills.get(cardId);
  return bill ? billMembers(bills, bill) : [cardId];
}

/** The accounts a plan's payment may land on: the card's whole pool. */
export async function planTargets(
  reader: Reader,
  ownerId: string,
  plan: { type: string; targetAccountId: string | null },
): Promise<string[]> {
  if (!plan.targetAccountId) return [];
  return plan.type === "bill_settlement"
    ? poolMembersOf(reader, ownerId, plan.targetAccountId)
    : [plan.targetAccountId];
}

export type Candidate = { row: FinanceTransaction; kind: "exact" | "near" };

/**
 * The unlinked transactions that could be the payment `plan` describes,
 * closest date first, exact ones before near ones. Imported alerts and
 * hand-typed rows alike: one payment is one row whoever entered it. With
 * `lock`, the rows are locked for the caller's transaction. `dismissed` are
 * ids the owner said are not this line's payment.
 */
export async function loadMatchCandidates(
  reader: Reader,
  ownerId: string,
  plan: PaymentPlan,
  options: {
    lock?: boolean;
    dismissed?: readonly string[];
    /** The line's category: a categorised confirmed row is only its payment when it is the same. */
    categoryId?: string | null;
  } = {},
): Promise<Candidate[]> {
  const slack = Math.max(AUTO_TOLERANCE, suggestTolerance(plan.amount));
  const query = reader
    .select()
    .from(t)
    .where(
      and(
        eq(t.userId, ownerId),
        eq(t.accountId, plan.accountId),
        eq(t.direction, "debit"),
        gte(t.amount, plan.amount - slack),
        lte(t.amount, plan.amount + slack),
        eq(t.currency, "INR"),
        eq(t.balanceCheck, false),
        inArray(t.status, ["needs_review", "confirmed"]),
        // Converting a row to the plan rewrites its category, so a row the
        // owner already filed under another one is a different payment.
        or(
          isNull(t.categoryId),
          eq(t.status, "needs_review"),
          plan.type === "transaction" && options.categoryId
            ? eq(t.categoryId, options.categoryId)
            : sql`false`,
        ),
        gte(t.occurredAt, new Date(plan.at.getTime() - MATCH_WINDOW_MS)),
        lte(t.occurredAt, new Date(plan.at.getTime() + MATCH_WINDOW_MS)),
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
    );
  const rows = options.lock ? await query.for("update") : await query;
  const hidden = new Set(options.dismissed ?? []);
  const byId = new Map(rows.map((row) => [row.id, row]));
  return findSuggestions(plan, rows.map(asPaymentRow)).flatMap((m) => {
    const row = byId.get(m.id);
    return row && !hidden.has(row.id) ? [{ row, kind: m.kind }] : [];
  });
}

/**
 * Turns a real transaction into the payment a line plans: its type, target
 * and category come from the plan, it is confirmed and posted, and its date,
 * reference, description and mail source stay as the bank said them.
 */
export async function convertToPlan(
  tx: Tx,
  ownerId: string,
  row: FinanceTransaction,
  plan: {
    type: FinanceTransaction["type"];
    targetAccountId: string | null;
    categoryId: string | null;
    notes: string | null;
  },
  sharing: Sharing,
): Promise<FinanceTransaction> {
  await postToBalance(tx, ownerId, row, -1);
  const [updated] = await tx
    .update(t)
    .set({
      type: plan.type,
      settledAccountId:
        plan.type === "transaction" ? null : plan.targetAccountId,
      categoryId: plan.type === "transaction" ? plan.categoryId : null,
      status: "confirmed",
      ...sharing,
      notes: plan.notes ?? row.notes,
      updatedAt: new Date(),
    })
    .where(and(eq(t.id, row.id), eq(t.userId, ownerId)))
    .returning();
  await postToBalance(tx, ownerId, updated, 1);
  await settleChecks(tx, ownerId, row, updated);
  return updated;
}

/**
 * The card's side of a bill payment: a "payment received" credit imported
 * from mail or a statement on the card that was paid. It would reduce what the
 * card owes a second time, so it is ignored (and noted, so undoing the payment
 * reopens it). Returns how many it paired.
 *
 * A confirmed credit read from a statement is never changed: the owner agreed
 * to it. Nor is any confirmed credit with `reviewOnly`, so that no balance
 * moves. "confirmed" says the only credit found was left alone for that; the
 * payment's note then says so.
 */
export async function pairCardCredits(
  tx: Tx,
  ownerId: string,
  payment: { id: string; cardId: string; amount: number; at: Date },
  options: { reviewOnly?: boolean } = {},
): Promise<number | "confirmed"> {
  // The credit lands on whichever card on the bill's statement was paid.
  const cardIds = await poolMembersOf(tx, ownerId, payment.cardId);
  const rows = await tx
    .select()
    .from(t)
    .where(
      and(
        eq(t.userId, ownerId),
        inArray(t.accountId, cardIds),
        eq(t.direction, "credit"),
        eq(t.type, "transaction"),
        eq(t.amount, payment.amount),
        eq(t.currency, "INR"),
        or(isNotNull(t.emailImportId), eq(t.source, "statement")),
        inArray(t.status, ["needs_review", "confirmed"]),
        gte(t.occurredAt, new Date(payment.at.getTime() - MATCH_WINDOW_MS)),
        lte(t.occurredAt, new Date(payment.at.getTime() + MATCH_WINDOW_MS)),
        notExists(
          tx
            .select({ one: sql`1` })
            .from(items)
            .where(eq(items.transactionId, t.id)),
        ),
      ),
    )
    .for("update");
  const credits: CardCredit[] = rows.map((row) => ({
    id: row.id,
    accountId: row.accountId,
    direction: row.direction,
    type: row.type,
    amount: row.amount,
    currency: row.currency,
    occurredAt: row.occurredAt,
    status: row.status,
    // Read from a bank's own paper, mail or statement: not typed by hand.
    fromMail: row.emailImportId !== null || row.source === "statement",
    linked: false,
    words: `${row.description} ${row.counterparty ?? ""}`,
  }));
  const sideAmong = (among: CardCredit[]) =>
    cardSideOf(
      { cardIds, amount: payment.amount, at: payment.at },
      among,
      isCardPaymentCredit,
    );
  const kept = new Set(
    rows
      .filter(
        (row) =>
          row.status === "confirmed" &&
          (options.reviewOnly || row.source === "statement"),
      )
      .map((row) => row.id),
  );
  const side = sideAmong(credits.filter((c) => !kept.has(c.id)));
  const credit = side ? rows.find((row) => row.id === side.id) : undefined;
  if (!credit) {
    if (!sideAmong(credits.filter((c) => kept.has(c.id)))) return 0;
    await noteCardSide(tx, ownerId, payment.id);
    return "confirmed";
  }
  await changeStatus(tx, ownerId, credit, "ignored", PERSONAL);
  await tx
    .update(t)
    .set({ notes: pairedNote(payment.id, credit.description) })
    .where(eq(t.id, credit.id));
  return 1;
}

/** Says on a payment, once, that its card credit is posted already. */
async function noteCardSide(tx: Tx, ownerId: string, paymentId: string) {
  const [payment] = await tx
    .select({ status: t.status, notes: t.notes })
    .from(t)
    .where(and(eq(t.userId, ownerId), eq(t.id, paymentId)));
  if (!payment || payment.notes?.includes(CARD_SIDE_CONFIRMED)) return;
  await tx
    .update(t)
    .set({
      notes: [payment.notes, cardSideNote(payment.status)]
        .filter(Boolean)
        .join(" "),
    })
    .where(and(eq(t.userId, ownerId), eq(t.id, paymentId)));
}

/** Reopens the card-side credits a payment had ignored, as it is undone. */
export async function reopenPairedCredits(
  tx: Tx,
  ownerId: string,
  paymentId: string,
): Promise<void> {
  await tx
    .update(t)
    .set({ status: "needs_review", notes: null, updatedAt: new Date() })
    .where(
      and(
        eq(t.userId, ownerId),
        eq(t.status, "ignored"),
        like(t.notes, `${PAIRED_PREFIX}${paymentId}:%`),
      ),
    );
}

export type MergedAlert = { transactionId: string; itemId: string };

/**
 * A bank alert arrives for a payment whose line was already ticked, without
 * an alert to match: the tick's synthetic row is the payment, so the alert
 * is merged into it instead of becoming a second one. The row keeps its
 * type, target, category and balance posting (the money moves once) and
 * takes the alert's moment, reference, payee and mail source. Null when no
 * single tick fits, or the alert's reference is already recorded.
 */
export async function mergeAlertIntoTick(
  tx: Tx,
  ownerId: string,
  alert: {
    accountId: string;
    direction: "debit" | "credit";
    amount: number;
    currency: string;
    occurredAt: Date;
    description: string;
    counterparty: string | null;
    reference: string | null;
    balanceAfter: number | null;
    instrumentId: string | null;
  },
  importId: string,
): Promise<MergedAlert | null> {
  if (alert.direction !== "debit") return null;
  await lockPayments(tx, ownerId, alert.accountId);
  const ticks = await tx
    .select({ item: items, row: t })
    .from(items)
    .innerJoin(t, eq(t.id, items.transactionId))
    .where(
      and(
        eq(items.userId, ownerId),
        isNull(items.matchedAt),
        eq(t.source, "manual"),
        isNull(t.emailImportId),
        eq(t.status, "confirmed"),
        eq(t.accountId, alert.accountId),
        eq(t.direction, "debit"),
        gte(t.amount, alert.amount - AUTO_TOLERANCE),
        lte(t.amount, alert.amount + AUTO_TOLERANCE),
        eq(t.currency, alert.currency),
        gte(
          t.occurredAt,
          new Date(alert.occurredAt.getTime() - MATCH_WINDOW_MS),
        ),
        lte(
          t.occurredAt,
          new Date(alert.occurredAt.getTime() + MATCH_WINDOW_MS),
        ),
      ),
    )
    .for("update");
  const fits = findTicksFor(
    { ...alert },
    ticks.map(({ item, row }) => ({
      itemId: item.id,
      transactionId: row.id,
      accountId: row.accountId,
      direction: row.direction,
      amount: row.amount,
      currency: row.currency,
      occurredAt: row.occurredAt,
    })),
  );
  if (fits.length !== 1) return null;
  const [tick] = fits;
  if (alert.reference) {
    const [same] = await tx
      .select({ id: t.id })
      .from(t)
      .where(
        and(
          eq(t.accountId, alert.accountId),
          eq(t.direction, "debit"),
          eq(t.reference, alert.reference),
        ),
      )
      .limit(1);
    if (same) return null;
  }
  const found = ticks.find(({ row }) => row.id === tick.transactionId);
  if (!found) return null;
  // The bank's alert is the real record: the ticked row takes its time and
  // details (the amount is the same, to the paisa).
  await postToBalance(tx, ownerId, found.row, -1);
  const [merged] = await tx
    .update(t)
    .set({
      amount: alert.amount,
      occurredAt: alert.occurredAt,
      description: alert.description,
      counterparty: alert.counterparty,
      reference: alert.reference,
      balanceAfter: alert.balanceAfter,
      instrumentId: alert.instrumentId,
      emailImportId: importId,
      source: "gmail",
      updatedAt: new Date(),
    })
    .where(eq(t.id, tick.transactionId))
    .returning();
  await postToBalance(tx, ownerId, merged, 1);
  await settleChecks(tx, ownerId, found.row, merged);
  await tx
    .update(items)
    .set({
      amount: alert.amount,
      matchedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(items.id, tick.itemId));
  if (found.row.type === "bill_settlement" && found.row.settledAccountId) {
    await pairCardCredits(tx, ownerId, {
      id: found.row.id,
      cardId: found.row.settledAccountId,
      amount: alert.amount,
      at: alert.occurredAt,
    });
  }
  return { transactionId: tick.transactionId, itemId: tick.itemId };
}

/**
 * Later debits from a send-later line's parking account that could be the
 * money going out (ATM cash, UPI to family): within a week after it was set
 * aside, not linked to any line's payment or send already.
 */
export async function loadSendCandidates(
  reader: Reader,
  ownerId: string,
  parkingId: string,
  setAsideAt: Date,
): Promise<FinanceTransaction[]> {
  return reader
    .select()
    .from(t)
    .where(
      and(
        eq(t.userId, ownerId),
        eq(t.accountId, parkingId),
        eq(t.direction, "debit"),
        eq(t.balanceCheck, false),
        inArray(t.status, ["needs_review", "confirmed"]),
        gte(t.occurredAt, new Date(setAsideAt.getTime() - 60 * 60_000)),
        lte(t.occurredAt, new Date(setAsideAt.getTime() + 7 * DAY_MS)),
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
    .orderBy(t.occurredAt);
}

/**
 * The one imported payment worth offering for an unpaid line, with how it
 * fits, or null when there is none or more than one (a tick asks then).
 */
export async function suggestFor(
  reader: Reader,
  ownerId: string,
  item: FinanceSettlementItem,
): Promise<Candidate | null> {
  if (
    item.section === "budget" ||
    item.transactionId ||
    item.doneAt ||
    !item.recordTransaction ||
    !item.accountId ||
    !item.amount
  ) {
    return null;
  }
  const candidates = await loadMatchCandidates(
    reader,
    ownerId,
    {
      accountId: item.accountId,
      type: item.type,
      targetAccountIds: await planTargets(reader, ownerId, item),
      amount: item.amount,
      at: item.payAt ?? new Date(),
    },
    { dismissed: item.dismissedMatches, categoryId: item.categoryId },
  );
  return candidates.length === 1 ? candidates[0] : null;
}
