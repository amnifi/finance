import { and, count, eq, gte, lt, sql } from "drizzle-orm";
import { z } from "zod";
import {
  listDashboards,
  saveDashboard,
} from "@/app/app/finance/dashboard-actions";
import { db } from "@/lib/db";
import { financeTransactions as t } from "@/lib/db/schema/finance";
import { dayStart } from "./analytics";
import { result, ToolError, tool, toRupees } from "./assistant-tool-kit";
import { dashboardMonth, layoutSchema } from "./dashboard";
import { nextMonth } from "./model";

export const scopeSpending = tool({
  name: "spending_by_scope",
  title: "Compare spending by scope",
  write: false,
  description:
    "Compare this owner's confirmed personal and family expenses for a calendar month YYYY-MM. Excludes transfers and card payments. Use family_spending for the whole family.",
  input: z.object({ month: dashboardMonth }),
  run: async ({ month }, { ownerId }) =>
    db
      .select({
        scope: t.scope,
        transactions: count(),
        total: sql<number>`sum(${t.amount})`.mapWith((n) =>
          toRupees(Number(n)),
        ),
      })
      .from(t)
      .where(
        and(
          eq(t.userId, ownerId),
          eq(t.type, "transaction"),
          eq(t.direction, "debit"),
          eq(t.status, "confirmed"),
          gte(t.occurredAt, dayStart(`${month}-01`)),
          lt(t.occurredAt, dayStart(`${nextMonth(month)}-01`)),
        ),
      )
      .groupBy(t.scope),
});
export const DASHBOARD_TOOLS = [
  scopeSpending,
  tool({
    name: "save_dashboard",
    title: "Save dashboard",
    write: true,
    description:
      "Save a named layout as a new reusable assistant chat. Choose distinct panels in order. Optional month YYYY-MM pins calendar panels. Omit for current month. No drafts or balances are saved.",
    input: layoutSchema,
    run: (input) =>
      result(saveDashboard(input), "Dashboard saved in chat history."),
  }),
  tool({
    name: "list_dashboards",
    title: "List saved dashboards",
    write: false,
    description:
      "List the caller's saved Finance dashboard chat IDs and layouts. If more, advance offset by 20. Use the corresponding read tools for current data.",
    input: z.object({ offset: z.number().int().nonnegative().optional() }),
    run: async ({ offset }) => {
      const answer = await listDashboards(offset);
      if (!answer.ok) throw new ToolError(answer.error);
      return answer.data;
    },
  }),
];
