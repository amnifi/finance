import { and, eq, inArray } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  type FinanceAccountType,
  financeSettlementItemSends,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { loadCardDues } from "@/lib/finance/analytics";
import type { CardBillDue } from "@/lib/finance/cards";
import { BASE_CURRENCY } from "@/lib/finance/currencies";
import { formatDay, formatMoment } from "@/lib/finance/cycle";
import {
  amountInputValue,
  billCards,
  financeDayKey,
  toWallClock,
} from "@/lib/finance/model";
import type { SettlementData } from "@/lib/finance/queries";
import { loadSendCandidates, suggestFor } from "@/lib/finance/settlement-link";
import {
  billLabel,
  isSettled,
  lineKind,
  lineState,
} from "@/lib/finance/settlement-sheet";
import type { LineView } from "../_components/settlement-types";

type Account = {
  id: string;
  name: string;
  type: FinanceAccountType;
  balance: number;
  limitGroupId: string | null;
  dueDay: number | null;
  statementDay: number | null;
  billMarkedPaid: string | null;
};

/**
 * Turns the loaded sheet into the rows the screen draws: state, bank alert
 * suggestion, the card's pooled bill and the family-money send links.
 */
export async function buildLineViews({
  ownerId,
  items,
  accounts,
  categoryNames,
  dues,
  opens,
}: {
  ownerId: string;
  items: SettlementData["items"];
  accounts: readonly Account[];
  categoryNames: ReadonlyMap<string, string>;
  dues: ReadonlyMap<string, CardBillDue>;
  /** The month the sheet opens, `YYYY-MM`: where an unpaid card bill will settle. */
  opens: string;
}): Promise<LineView[]> {
  const name = new Map(accounts.map((a) => [a.id, a.name]));
  const billing = billCards(accounts);
  const payable = items.filter(({ item }) => item.section === "bills");
  const txIds = payable.flatMap(({ item }) =>
    item.transactionId ? [item.transactionId] : [],
  );
  const rows = txIds.length
    ? await db
        .select()
        .from(financeTransactions)
        .where(
          and(
            eq(financeTransactions.userId, ownerId),
            inArray(financeTransactions.id, txIds),
          ),
        )
    : [];
  const bank = new Map(rows.map((r) => [r.id, r]));
  const itemIds = payable.map(({ item }) => item.id);
  const sends = itemIds.length
    ? await db
        .select({
          itemId: financeSettlementItemSends.itemId,
          amount: financeTransactions.amount,
        })
        .from(financeSettlementItemSends)
        .innerJoin(
          financeTransactions,
          eq(financeTransactions.id, financeSettlementItemSends.transactionId),
        )
        .where(inArray(financeSettlementItemSends.itemId, itemIds))
    : [];
  const linked = new Map<string, number>();
  for (const s of sends) {
    linked.set(s.itemId, (linked.get(s.itemId) ?? 0) + s.amount);
  }

  // A paid line belongs to the statement its payment was made against, not to
  // today's: after the next statement an old line must keep its own bill
  // month, billed amount and gap. One lookup per payment day.
  const dueAt = new Map<string, Promise<ReadonlyMap<string, CardBillDue>>>();
  const duesOn = (day: string) => {
    let found = dueAt.get(day);
    if (!found) {
      found = loadCardDues(ownerId, accounts, day);
      dueAt.set(day, found);
    }
    return found;
  };

  return Promise.all(
    payable.map(async ({ item, paidAt }): Promise<LineView> => {
      const settled = isSettled(item);
      const suggested = settled ? null : await suggestFor(db, ownerId, item);
      const row = item.transactionId ? bank.get(item.transactionId) : null;
      const kind = lineKind(item);
      let card: LineView["card"] = null;
      if (item.type === "bill_settlement" && item.targetAccountId) {
        const head = billing.get(item.targetAccountId) ?? item.targetAccountId;
        const due =
          settled && paidAt
            ? (await duesOn(financeDayKey(paidAt))).get(head)
            : dues.get(head);
        if (due) {
          card = {
            alsoCovers: due.cardIds
              .filter((id) => id !== item.targetAccountId)
              .map((id) => name.get(id) ?? "")
              .filter(Boolean),
            billed: due.billed,
            remaining: due.remaining,
            dueLabel: formatDay(due.dueDay),
            daysLeft: due.daysLeft,
            overdue: due.overdue,
            settlesLabel: billLabel(due.statementDay, paidAt, opens, (d) =>
              toWallClock(d).slice(0, 7),
            ),
          };
        }
      }
      let send: LineView["send"] = null;
      if (kind === "send") {
        const aside = settled && item.targetAccountId && paidAt;
        const found =
          aside && !item.sentAt && item.targetAccountId
            ? await loadSendCandidates(
                db,
                ownerId,
                item.targetAccountId,
                paidAt as Date,
              )
            : [];
        send = {
          sent: Boolean(item.sentAt),
          sentLabel: item.sentAt ? formatMoment(item.sentAt) : null,
          route: `${name.get(item.accountId ?? "") ?? ""} → ${name.get(item.targetAccountId ?? "") ?? ""}`,
          candidates: found.map((t) => ({
            id: t.id,
            label: t.counterparty ?? t.description,
            amount: t.amount,
            atLabel: formatMoment(t.occurredAt),
          })),
          linked: linked.get(item.id) ?? 0,
        };
      }
      return {
        id: item.id,
        kind,
        name: item.name,
        type: item.type,
        accountId: item.accountId ?? "",
        accountName: name.get(item.accountId ?? "") ?? "",
        targetAccountId: item.targetAccountId ?? "",
        targetName: name.get(item.targetAccountId ?? "") ?? "",
        categoryId: item.categoryId ?? "",
        categoryName: categoryNames.get(item.categoryId ?? "") ?? "",
        amount: item.amount,
        amountInput: amountInputValue(item.originalAmount ?? item.amount),
        currency: item.originalCurrency ?? BASE_CURRENCY,
        notes: item.notes ?? "",
        repeats: item.repeats,
        countInTotal: item.countInTotal,
        recordTransaction: item.recordTransaction,
        paidAtInput:
          (paidAt ?? item.payAt)
            ? toWallClock(new Date((paidAt ?? item.payAt) as Date))
            : "",
        state: lineState(item, suggested !== null, {
          paidAt: paidAt ? new Date(paidAt) : null,
          now: new Date(),
        }),
        settledLabel: paidAt ? formatMoment(paidAt) : null,
        matchedPayee: item.matchedAt && row ? row.description : null,
        matchedAtLabel:
          item.matchedAt && row ? formatMoment(row.occurredAt) : null,
        matchedReference: item.matchedAt && row ? row.reference : null,
        creditPaired: false,
        suggestion: suggested
          ? {
              transactionId: suggested.row.id,
              near: suggested.kind === "near",
              amount: suggested.row.amount,
              difference: suggested.row.amount - (item.amount ?? 0),
              payee: suggested.row.counterparty ?? suggested.row.description,
              atLabel: formatMoment(suggested.row.occurredAt),
              reference: suggested.row.reference,
            }
          : null,
        card,
        send,
      };
    }),
  );
}
