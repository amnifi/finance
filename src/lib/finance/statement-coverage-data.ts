import { and, asc, eq, isNull } from "drizzle-orm";
import { db } from "@/lib/db";
import { financeAccounts, financeStatements } from "@/lib/db/schema/finance";
import { billCards, financeDayKey } from "./model";
import { assessStatementCoverage } from "./statement-coverage";
import { listStatementSources } from "./statement-queries";

export async function getStatementCoverage(ownerId: string) {
  const [sources, accounts, statements] = await Promise.all([
    listStatementSources(ownerId),
    db
      .select({
        id: financeAccounts.id,
        name: financeAccounts.name,
        type: financeAccounts.type,
        limitGroupId: financeAccounts.limitGroupId,
        dueDay: financeAccounts.dueDay,
        last4: financeAccounts.last4,
      })
      .from(financeAccounts)
      .where(
        and(
          eq(financeAccounts.userId, ownerId),
          eq(financeAccounts.currency, "INR"),
        ),
      )
      .orderBy(asc(financeAccounts.id)),
    db
      .select({
        accountId: financeStatements.accountId,
        sourceId: financeStatements.sourceId,
        receivedAt: financeStatements.receivedAt,
        periodStart: financeStatements.periodStart,
        periodEnd: financeStatements.periodEnd,
        status: financeStatements.status,
      })
      .from(financeStatements)
      .where(
        and(
          eq(financeStatements.userId, ownerId),
          isNull(financeStatements.deletedAt),
        ),
      ),
  ]);
  // Cards sharing one bill are covered by the same statement.
  const cards = billCards(accounts);
  const primary = (id: string | null) => (id ? (cards.get(id) ?? id) : null);
  return assessStatementCoverage({
    sources: sources.map((s) => ({ ...s, accountId: primary(s.accountId) })),
    accounts: accounts
      .filter((a) => primary(a.id) === a.id)
      .map((a) => ({
        ...a,
        name: a.last4 ? `${a.name} ··${a.last4}` : a.name,
      })),
    statements: statements.map(({ receivedAt, ...statement }) => ({
      ...statement,
      accountId: primary(statement.accountId),
      receivedDay: financeDayKey(receivedAt),
    })),
    today: financeDayKey(new Date()),
  });
}
