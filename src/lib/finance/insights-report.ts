import {
  type CategoryNode,
  type CycleRow,
  loadCategoryNodes,
  loadCycleRows,
  loadCycles,
  loadPrefs,
  loadSubscriptionDecisions,
  rowsBetween,
} from "./analytics";
import { cycleTotals, directSpend, topLevelSpend } from "./budget";
import { cycleEnd, daysBetween, formatDay, monthLabel } from "./cycle";
import { subscriptionAliases } from "./embedding-store";
import {
  chargedSince,
  detectRecurring,
  smallSpendLeaks,
  spendingPace,
  topMerchants,
} from "./insights";
import { financeDayKey, formatMoney } from "./model";

/**
 * Everything the insights page reads, loaded once so the page and the AI
 * actions measure the same thing. The AI is handed `insightFacts`, built
 * from this on the server; nothing the browser sends is trusted as a figure.
 */

/** How far back repeating payments are looked for: a yearly one needs two. */
const LOOKBACK_DAYS = 400;
/** Cycles the trends show. */
const TREND_CYCLES = 6;
/** How soon a repeating payment counts as due. */
export const DUE_SOON_DAYS = 7;
const DAY_MS = 86_400_000;

export type InsightWindow = {
  key: string;
  label: string;
  title: string;
  start: Date;
  end: Date | null;
};

export type Mover = {
  categoryId: string | null;
  now: number;
  before: number;
  change: number;
};

export async function loadInsights(ownerId: string, now = new Date()) {
  const on = financeDayKey(now);
  const [cycles, nodes, prefs, decisions, rows] = await Promise.all([
    loadCycles(ownerId),
    loadCategoryNodes(ownerId),
    loadPrefs(ownerId),
    loadSubscriptionDecisions(ownerId),
    loadCycleRows(
      ownerId,
      new Date(now.getTime() - LOOKBACK_DAYS * DAY_MS),
      new Date(now.getTime() + 1),
    ),
  ]);
  const name = (id: string | null) =>
    (id && nodes.find((c) => c.id === id)?.name) || "Uncategorised";
  const spends = rows.filter((r) => r.direction === "debit");

  // Windows: each recent cycle, or the last 30 days before cycles exist.
  const started = cycles.filter(
    (c) => c.periodStart.getTime() <= now.getTime(),
  );
  const windows: InsightWindow[] = started.slice(-TREND_CYCLES).map((c) => ({
    key: c.id,
    label: monthLabel(c.month).split(" ")[0].slice(0, 3),
    title: `${monthLabel(c.month)} cycle`,
    start: c.periodStart,
    end: cycleEnd(cycles, c),
  }));
  const current: InsightWindow = windows.at(-1) ?? {
    key: "recent",
    label: "30d",
    title: "Last 30 days",
    start: new Date(now.getTime() - 30 * DAY_MS),
    end: null,
  };
  const previousCycle = started.at(-2);
  const previous: InsightWindow | null = previousCycle
    ? {
        key: previousCycle.id,
        label: monthLabel(previousCycle.month).split(" ")[0].slice(0, 3),
        title: `${monthLabel(previousCycle.month)} cycle`,
        start: previousCycle.periodStart,
        end: cycleEnd(cycles, previousCycle),
      }
    : windows.length === 0
      ? {
          key: "before",
          label: "Prior 30d",
          title: "The 30 days before",
          start: new Date(current.start.getTime() - 30 * DAY_MS),
          end: current.start,
        }
      : null;

  const currentRows = rowsBetween(rows, current.start, current.end);
  const currentSpends = currentRows.filter((r) => r.direction === "debit");
  // The same stretch of the last window, so a cycle four days old is not
  // measured against a whole month.
  const elapsed = Math.min(
    now.getTime(),
    current.end?.getTime() ?? now.getTime(),
  );
  const elapsedMs = elapsed - current.start.getTime();
  const comparisonRows = previous
    ? rowsBetween(
        rows,
        previous.start,
        new Date(
          Math.min(
            previous.start.getTime() + elapsedMs,
            previous.end?.getTime() ?? Number.POSITIVE_INFINITY,
          ),
        ),
      )
    : null;
  const samePoint = comparisonRows?.length ? comparisonRows : null;
  const day = Math.max(1, Math.ceil(elapsedMs / DAY_MS));

  const categories = topLevelSpend(directSpend(currentRows, nodes), nodes);
  const pace = spendingPace(currentRows, nodes, current.start, day);
  const priorPace =
    samePoint && previous
      ? spendingPace(samePoint, nodes, previous.start, day)
      : null;
  const totals = cycleTotals(currentRows, nodes);
  const totalsBefore = samePoint ? cycleTotals(samePoint, nodes) : null;
  const allMovers = samePoint
    ? categoryMovers(currentRows, samePoint, nodes)
    : [];
  const movers = allMovers.slice(0, MOVERS_SHOWN);
  // From every category, not only the movers shown: six bigger falls must
  // not hide a smaller rise.
  const biggestRise =
    allMovers
      .filter((m) => m.change > 0)
      .sort((x, y) => y.change - x.change)[0] ?? null;

  const decided = new Map(decisions.map((d) => [d.merchantKey, d]));
  const recurring = detectRecurring(spends, on);
  // A payee the owner decided on, now arriving under another spelling,
  // carries that decision.
  const aliases = await subscriptionAliases(
    ownerId,
    new Map(
      recurring
        .filter((r) => !decided.has(r.key))
        .map((r) => [r.key, r.lastId]),
    ),
  );
  for (const [key, decidedKey] of aliases) {
    const decision = decided.get(decidedKey);
    if (decision) decided.set(key, decision);
  }
  const active = recurring.filter(
    (r) => decided.get(r.key)?.decision !== "cancel",
  );
  const recurringYearly = active.reduce((sum, r) => sum + r.yearlyCost, 0);
  const recurringMonthly = Math.round(recurringYearly / 12);
  // A next date already past is overdue or late, not coming up.
  const dueSoon = active.filter((r) => {
    const inDays = daysBetween(on, r.nextDay);
    return inDays >= 0 && inDays <= DUE_SOON_DAYS;
  });
  const cancelledCharged = decisions
    .filter((d) => d.decision === "cancel")
    .map((d) => ({
      decision: d,
      charge: chargedSince(spends, d.merchantKey, financeDayKey(d.decidedAt)),
    }))
    .filter((c) => c.charge !== null);

  const leaks = smallSpendLeaks(currentSpends, prefs.smallSpendThreshold);
  const merchants = topMerchants(currentSpends, 8);
  // Merchant and small-spend totals add up debits before refunds, so their
  // shares are of the same gross figure, never of net spending.
  const grossSpending = currentSpends.reduce((sum, r) => sum + r.amount, 0);
  const trends = trendTable(rows, windows, nodes);

  return {
    on,
    day,
    categories,
    pace,
    priorPace,
    dueTotal: dueSoon.reduce((sum, payment) => sum + payment.amount, 0),
    rows,
    nodes,
    name,
    prefs,
    windows,
    current,
    previous,
    totals,
    totalsBefore,
    movers,
    biggestRise,
    decided,
    recurring,
    active,
    recurringYearly,
    recurringMonthly,
    dueSoon,
    cancelledCharged,
    leaks,
    merchants,
    grossSpending,
    trends,
  };
}

export type InsightsReport = Awaited<ReturnType<typeof loadInsights>>;

/** Movers the page and the AI are shown. */
const MOVERS_SHOWN = 6;

/**
 * Top-level categories whose spending moved against the same point of the
 * window before, either way, the biggest move first.
 */
function categoryMovers(
  now: CycleRow[],
  before: CycleRow[],
  nodes: CategoryNode[],
): Mover[] {
  const a = new Map(
    topLevelSpend(directSpend(now, nodes), nodes).map((e) => [
      e.categoryId,
      e.amount,
    ]),
  );
  const b = new Map(
    topLevelSpend(directSpend(before, nodes), nodes).map((e) => [
      e.categoryId,
      e.amount,
    ]),
  );
  return [...new Set([...a.keys(), ...b.keys()])]
    .map((categoryId) => {
      const nowAmount = Math.max(0, a.get(categoryId) ?? 0);
      const beforeAmount = Math.max(0, b.get(categoryId) ?? 0);
      return {
        categoryId,
        now: nowAmount,
        before: beforeAmount,
        change: nowAmount - beforeAmount,
      };
    })
    .filter((m) => m.change !== 0)
    .sort((x, y) => Math.abs(y.change) - Math.abs(x.change));
}

/** Net spending per top-level category for each window, biggest now first. */
function trendTable(
  rows: CycleRow[],
  windows: InsightWindow[],
  nodes: CategoryNode[],
) {
  const perWindow = windows.map(
    (w) =>
      new Map(
        topLevelSpend(
          directSpend(rowsBetween(rows, w.start, w.end), nodes),
          nodes,
        ).map((e) => [e.categoryId, e.amount]),
      ),
  );
  const ids = new Set(perWindow.flatMap((m) => [...m.keys()]));
  return [...ids]
    .map((id) => ({
      id,
      values: perWindow.map((m) => Math.max(0, m.get(id) ?? 0)),
    }))
    .filter((c) => c.values.some((v) => v > 0))
    .sort((a, b) => (b.values.at(-1) ?? 0) - (a.values.at(-1) ?? 0))
    .slice(0, 9);
}

/** Change as a whole percent, or null with nothing to compare against. */
export function percentChange(now: number, before: number | null) {
  if (before === null || before <= 0) return null;
  return Math.round((now / before - 1) * 100);
}

/** A payee's wording, trimmed: UPI handles can run long. */
const clip = (text: string) =>
  text.length > 40 ? `${text.slice(0, 40)}…` : text;

/**
 * What the AI model is told about the insights page: income, spending and
 * savings rate; totals per category, cycle by cycle; each repeating payment
 * with its amount, cadence, next date and the owner's keep or cancel choice;
 * and per-payee spend counts and totals. Payee wording goes as the bank
 * printed it (the same text auto-categorise already sends), so it can name a
 * person paid by UPI. Account numbers, balances and individual transactions
 * do not go.
 */
export function insightFacts(report: InsightsReport) {
  const { name } = report;
  const money = formatMoney;
  return {
    window: report.current.title,
    dayOfWindow: report.day,
    comparedWith:
      report.totalsBefore && report.previous
        ? `${report.previous.title}, at the same point`
        : null,
    netFlow: money(report.totals.saved),
    estimatedRepeatsThroughNextWeek: money(report.dueTotal),
    categories: report.categories.map((c) => ({
      category: name(c.categoryId),
      net: money(c.amount),
    })),
    income: money(report.totals.income),
    spending: money(report.totals.spending),
    spendingSamePointBefore: report.totalsBefore
      ? money(report.totalsBefore.spending)
      : null,
    needs: money(report.totals.needs),
    wants: money(report.totals.wants),
    wantsDefinition:
      "Other spending includes wants and expenses not marked as needs.",
    savingsRate:
      report.totals.savingsRate === null
        ? "no income recorded"
        : `${Math.round(report.totals.savingsRate * 100)}%`,
    categoryMovers: report.movers.map((m) => ({
      category: name(m.categoryId),
      now: money(m.now),
      samePointBefore: money(m.before),
    })),
    categoryTrend: report.trends.map((c) => ({
      category: name(c.id),
      perCycle: Object.fromEntries(
        c.values.map((v, i) => [report.windows[i].title, money(v)]),
      ),
    })),
    repeatingPayments: report.recurring.map((r) => ({
      payee: clip(r.label),
      cadence: r.cadence,
      amount: money(r.amount),
      perYear: money(r.yearlyCost),
      nextAround: formatDay(r.nextDay),
      category: name(r.categoryId),
      ownerDecision: report.decided.get(r.key)?.decision ?? "undecided",
    })),
    smallSpends: {
      under: money(report.prefs.smallSpendThreshold),
      total: money(report.leaks.total),
      count: report.leaks.count,
      byPayee: report.leaks.merchants.map((m) => ({
        payee: clip(m.label),
        count: m.count,
        total: money(m.total),
      })),
    },
    topPayees: report.merchants.map((m) => ({
      payee: clip(m.label),
      count: m.count,
      total: money(m.total),
      category: name(m.categoryId),
    })),
    chargedAfterCancelling: report.cancelledCharged.map((c) =>
      clip(c.decision.label),
    ),
  };
}
