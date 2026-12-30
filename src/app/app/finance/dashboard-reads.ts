"use server";

import { z } from "zod";
import { authorize } from "@/lib/finance/action-context";
import { dashboardReads as reads } from "@/lib/finance/assistant-tools";
import { dashboardMonth, layoutSchema } from "@/lib/finance/dashboard";
import { scopeSpending } from "@/lib/finance/dashboard-tools";
import { getInsights } from "@/lib/finance/insight-tools";

const request = layoutSchema.pick({ panels: true }).extend({
  month: dashboardMonth,
  filters: reads.searchTransactions.input
    .pick({
      query: true,
      accountId: true,
      categoryId: true,
      offset: true,
      uncategorised: true,
    })
    .strict(),
  compare: z.boolean(),
});
export async function readDashboard(raw: z.infer<typeof request>) {
  const access = await authorize("finance.dashboard.read");
  if (!access) throw new Error("Finance access required.");
  const { panels, month, filters, compare } = request.parse(raw);
  const ctx = { ownerId: access.ownerId };
  const needsChoices =
    panels.includes("Expense") || panels.includes("Transactions");
  const [
    accounts,
    categories,
    transactions,
    settlement,
    cards,
    spending,
    family,
    rules,
    summary,
    pace,
  ] = await Promise.all([
    needsChoices || panels.includes("Cards")
      ? reads.listAccounts.run({}, ctx)
      : null,
    needsChoices ? reads.categoryList(ctx.ownerId) : null,
    panels.includes("Transactions")
      ? reads.searchTransactions.run({ ...filters, month, limit: 10 }, ctx)
      : null,
    panels.includes("Settlement")
      ? reads.getSettlement.run({ month }, ctx)
      : null,
    panels.includes("Cards") ? reads.listCardBills.run({}, ctx) : null,
    panels.includes("Spending")
      ? reads.spendingByCategory.run({ month }, ctx)
      : null,
    panels.includes("Family") ? scopeSpending.run({ month }, ctx) : null,
    panels.includes("Automation")
      ? reads.listMailQueriesTool.run({}, ctx)
      : null,
    panels.includes("Insights")
      ? getInsights.run({ view: "summary" }, ctx)
      : null,
    panels.includes("Insights") && compare
      ? getInsights.run({ view: "pace" }, ctx)
      : null,
  ]);
  return {
    accounts: accounts?.accounts.map(
      ({ id, name, type, last4, billBalance, creditLimit, limitGroupId }) => ({
        id,
        name,
        type,
        last4,
        billBalance,
        creditLimit,
        limitGroupId,
      }),
    ),
    sharedLimits: accounts?.sharedLimits,
    familyEnabled: accounts?.familySharingEnabled,
    categories: categories?.categories.map(({ id, kind }) => ({
      id,
      path: categories.path(id),
      kind,
    })),
    transactions: transactions && {
      matching: transactions.matching,
      moneyOut: transactions.moneyOut,
      moneyIn: transactions.moneyIn,
      rows: transactions.transactions.map(
        ({
          id,
          at,
          description,
          account,
          category,
          status,
          amount,
          direction,
          currency,
        }) => ({
          id,
          at,
          description,
          account,
          category,
          status,
          amount,
          direction,
          currency,
        }),
      ),
    },
    settlement: settlement?.items?.map(
      ({ id, name, amount, paid, section, link, suggestion, sendLater }) => ({
        id,
        name,
        amount,
        paid,
        section,
        link,
        suggestion,
        sendLater,
      }),
    ),
    bills: cards?.bills,
    spending,
    family,
    rules: rules?.map(({ id, name, autoImport, autoConfirm }) => ({
      id,
      name,
      autoImport,
      autoConfirm,
    })),
    summary: summary && "income" in summary ? summary : null,
    pace: pace && "netSpendingByDay" in pace ? pace : null,
  };
}
