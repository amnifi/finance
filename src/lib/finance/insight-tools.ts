import { z } from "zod";
import { decideSubscription } from "@/app/app/finance/insight-actions";
import { result, ToolError, tool, toRupees } from "./assistant-tool-kit";
import { loadInsights } from "./insights-report";
import { financeDayKey } from "./model";

export const getInsights = tool({
  name: "get_insights",
  title: "Read financial insights",
  description:
    "Read the current cycle (or last 30 days) from confirmed transactions. Choose summary for income, spending, savings, category changes and expected charges, pace for daily running totals, payments for detected repeats and decision keys, or details for merchants, small purchases and category trends. Amounts in rupees.",
  write: false,
  input: z.object({
    view: z.enum(["summary", "pace", "payments", "details"]).optional(),
  }),
  run: async ({ view }, { ownerId }) => {
    const r = await loadInsights(ownerId);
    const category = (categoryId: string | null) => ({
      categoryId,
      category: r.name(categoryId),
    });
    const period = {
      period: r.current.title,
      start: financeDayKey(r.current.start),
      through: r.on,
      day: r.day,
      comparison: r.priorPace ? r.previous?.title : null,
    };
    if (view === "pace")
      return {
        ...period,
        netSpendingByDay: r.pace.map(toRupees),
        previousByDay: r.priorPace?.map(toRupees) ?? null,
      };
    if (view === "payments")
      return {
        ...period,
        monthlyEstimate: toRupees(r.recurringMonthly),
        yearlyEstimate: toRupees(r.recurringYearly),
        payments: r.recurring.map((p) => ({
          merchantKey: p.key,
          label: p.label,
          ...category(p.categoryId),
          cadence: p.cadence,
          count: p.count,
          amount: toRupees(p.amount),
          yearly: toRupees(p.yearlyCost),
          next: p.nextDay,
          decision: r.decided.get(p.key)?.decision ?? null,
        })),
      };
    if (view === "details") {
      const merchants = (entries: typeof r.merchants) =>
        entries.map((m) => ({
          ...category(m.categoryId),
          key: m.key,
          label: m.label,
          count: m.count,
          total: toRupees(m.total),
        }));
      return {
        ...period,
        grossSpending: toRupees(r.grossSpending),
        merchants: merchants(r.merchants),
        smallPurchases: {
          under: toRupees(r.prefs.smallSpendThreshold),
          total: toRupees(r.leaks.total),
          count: r.leaks.count,
          merchants: merchants(r.leaks.merchants),
        },
        cycles: r.windows.map((w) => w.title),
        trends: r.trends.map((t) => ({
          ...category(t.id),
          values: t.values.map(toRupees),
        })),
      };
    }
    const t = r.totals;
    return {
      ...period,
      income: toRupees(t.income),
      spending: toRupees(t.spending),
      netFlow: toRupees(t.saved),
      savingsPercent:
        t.savingsRate === null ? null : Math.round(t.savingsRate * 100),
      needs: toRupees(t.needs),
      wants: toRupees(t.wants),
      previousSpendingAtSamePoint: toRupees(r.totalsBefore?.spending),
      estimatedRepeatsNext7Days: toRupees(r.dueTotal),
      upcoming: r.dueSoon.map((p) => ({
        merchantKey: p.key,
        label: p.label,
        amount: toRupees(p.amount),
        next: p.nextDay,
      })),
      chargedAfterMarkingToCancel: r.cancelledCharged.map(
        ({ decision, charge }) => ({
          merchantKey: decision.merchantKey,
          label: decision.label,
          markedOn: financeDayKey(decision.decidedAt),
          day: charge?.day,
          amount: toRupees(charge?.amount),
        }),
      ),
      categories: r.categories.map((c) => ({
        ...category(c.categoryId),
        amount: toRupees(c.amount),
      })),
      biggestIncrease: r.biggestRise
        ? {
            ...category(r.biggestRise.categoryId),
            change: toRupees(r.biggestRise.change),
          }
        : null,
      changes: r.movers.map((m) => ({
        ...category(m.categoryId),
        now: toRupees(m.now),
        before: toRupees(m.before),
        change: toRupees(m.change),
      })),
    };
  },
});
const decidePayment = tool({
  name: "decide_subscription",
  title: "Record a repeating payment decision",
  write: true,
  description:
    "Call get_insights with view payments first for the merchantKey. Record keep or cancel, or undo the decision. This does not cancel service with a provider.",
  input: z.object({
    merchantKey: z.string().min(1),
    decision: z.enum(["keep", "cancel", "undo"]),
  }),
  run: async ({ merchantKey, decision }, { ownerId }) => {
    const report = await loadInsights(ownerId);
    const payment = report.recurring.find((p) => p.key === merchantKey);
    if (!payment)
      throw new ToolError(
        "Refresh get_insights payments to find this merchant.",
      );
    return result(
      decideSubscription({
        merchantKey:
          report.decided.get(merchantKey)?.merchantKey ?? merchantKey,
        label: payment.label,
        decision: decision === "undo" ? null : decision,
      }),
      "Updated repeating payment decision.",
    );
  },
});
export const INSIGHT_TOOLS = [getInsights, decidePayment];
