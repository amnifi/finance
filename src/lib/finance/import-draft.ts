import { eq } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  financeAccounts,
  financeInstitutions,
  financeInstruments,
  type financeTransactions,
} from "@/lib/db/schema/finance";
import { newFinanceTransactionId } from "@/lib/ids";
import { loadCardDues } from "./analytics";
import { type AlertClass, classifyAlert } from "./card-payments";
import { financeDayKey } from "./model";
import { suggestMany } from "./rules";

/** A transaction an importer has read from a mail or a statement line. */
export type DraftRow = Omit<
  typeof financeTransactions.$inferInsert,
  "emailImportId"
>;

/** What the wording says a draft is, and the row built for it. */
export type ImportDraft = {
  row: DraftRow;
  /** What the wording says it is: a card bill payment, or its receipt. */
  card: AlertClass;
};

/** The owner's accounts, instruments and card dues, read once per run. */
export async function loadDraftContext(ownerId: string) {
  const [accounts, instruments] = await Promise.all([
    db
      .select({
        id: financeAccounts.id,
        name: financeAccounts.name,
        type: financeAccounts.type,
        last4: financeAccounts.last4,
        balance: financeAccounts.balance,
        dueDay: financeAccounts.dueDay,
        statementDay: financeAccounts.statementDay,
        billMarkedPaid: financeAccounts.billMarkedPaid,
        limitGroupId: financeAccounts.limitGroupId,
        institutionName: financeInstitutions.name,
      })
      .from(financeAccounts)
      .leftJoin(
        financeInstitutions,
        eq(financeInstitutions.id, financeAccounts.institutionId),
      )
      .where(eq(financeAccounts.userId, ownerId)),
    db
      .select({
        id: financeInstruments.id,
        accountId: financeInstruments.accountId,
        identifier: financeInstruments.identifier,
      })
      .from(financeInstruments)
      .where(eq(financeInstruments.userId, ownerId)),
  ]);
  const typeOf = new Map(accounts.map((a) => [a.id, a.type]));
  // What each card bill still asks, to tell which card a bank debit to CRED
  // or the issuer paid.
  const cardAccounts = accounts.filter((a) => a.type === "credit_card");
  const dues: Awaited<ReturnType<typeof loadCardDues>> =
    cardAccounts.length > 0
      ? await loadCardDues(ownerId, accounts, financeDayKey(new Date()))
      : new Map();
  const dueFacts = [...dues].map(([cardId, due]) => ({
    cardId,
    remaining: due.remaining,
    billed: due.billed,
  }));
  return { accounts, instruments, typeOf, cardAccounts, dueFacts };
}

export type DraftContext = Awaited<ReturnType<typeof loadDraftContext>>;

export type DraftFigures = {
  amount: number;
  currency: string;
  direction: "debit" | "credit";
  occurredAt: Date;
  description: string;
  counterparty: string | null;
  reference: string | null;
  balanceAfter: number | null;
};

export type DraftInput = {
  ownerId: string;
  context: DraftContext;
  source: "gmail" | "statement";
  match: { accountId: string; instrumentId: string | null };
  figures: DraftFigures;
  /** The whole mail or statement text, searched for card digits. */
  text: string;
};

/**
 * The row a read transaction is stored as, waiting for review, and what its
 * wording says it is. Pure apart from the new id.
 *
 * `needs_review` never posts to a balance, so the row is safe to write
 * before the person has looked at it.
 */
export function draftRow(input: DraftInput): ImportDraft {
  const { ownerId, context, source, match, figures, text } = input;
  const card = classifyAlert({
    direction: figures.direction,
    accountType: context.typeOf.get(match.accountId) ?? null,
    amount: figures.amount,
    words: `${figures.counterparty ?? ""} ${figures.description}`,
    text,
    cards: context.cardAccounts,
    dues: context.dueFacts,
  });
  const cardBill = card.kind === "card-bill" ? card : null;
  return {
    card,
    row: {
      id: newFinanceTransactionId(),
      userId: ownerId,
      accountId: match.accountId,
      instrumentId: match.instrumentId,
      // A payment to a card is a bill payment, not spending. When the
      // card can't be told it stays unfiled for the owner to choose.
      type: cardBill?.cardId ? "bill_settlement" : "transaction",
      settledAccountId: cardBill?.cardId ?? null,
      notes: cardBill
        ? cardBill.cardId
          ? `Card bill payment (${cardBill.payee}).`
          : `Looks like a card bill payment (${cardBill.payee}). Choose the card it paid to record it as a bill payment.`
        : card.kind === "card-credit"
          ? "Looks like a bill payment arriving on this card. It pairs with the bank payment when that is recorded; do not count it as a refund."
          : null,
      direction: figures.direction,
      amount: figures.amount,
      occurredAt: figures.occurredAt,
      description: figures.description,
      counterparty: figures.counterparty,
      reference: figures.reference,
      balanceAfter: figures.balanceAfter,
      status: "needs_review",
      source,
      // Left in the email's currency: the review converts it to rupees
      // before it can be confirmed.
      currency: figures.currency,
    },
  };
}

/**
 * Sets a category on each ordinary draft whose merchant was filed before.
 * Card bill drafts are left unfiled.
 */
export async function fileByMerchant(
  ownerId: string,
  drafts: readonly ImportDraft[],
  context: DraftContext,
): Promise<void> {
  const unfiled = drafts.filter((d) => d.card.kind === "ordinary");
  const categories = await suggestMany(
    ownerId,
    unfiled.map((d) => ({
      counterparty: d.row.counterparty ?? null,
      description: d.row.description,
      direction: d.row.direction,
      accountType: context.typeOf.get(d.row.accountId ?? "") ?? null,
    })),
  );
  unfiled.forEach((d, index) => {
    d.row.categoryId = categories.get(index) ?? null;
  });
}
