"use server";

import { and, eq, inArray, isNull, ne, sql } from "drizzle-orm";
import type { ActionResult } from "@/lib/actions";
import { AiUnavailableError } from "@/lib/ai/chat";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { db } from "@/lib/db";
import {
  type FinanceSubscriptionDecision,
  financeAccounts,
  financeCategories,
  financeCategoryRules,
  financePreferences,
  financeSubscriptions,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { audit, authorize, done } from "@/lib/finance/action-context";
import {
  AI_BATCH,
  type AiInsights,
  aiAskInsights,
  aiCategorize,
  aiCycleSummary,
  aiInsights,
} from "@/lib/finance/ai";
import { aiLimitReached } from "@/lib/finance/ai-limit";
import {
  cycleReport,
  loadCategoryNodes,
  loadCycles,
  loadPrefs,
  loadSuggestContext,
} from "@/lib/finance/analytics";
import {
  merchantKey,
  suggestCategory,
  transactionKey,
} from "@/lib/finance/categorize";
import { formatMoment, monthLabel } from "@/lib/finance/cycle";
import { filedNeighbours } from "@/lib/finance/embedding-store";
import { voteCategory } from "@/lib/finance/embeddings";
import { insightFacts, loadInsights } from "@/lib/finance/insights-report";
import { formatMoney, parseAmount } from "@/lib/finance/model";
import {
  DEFAULT_FINANCE_PREFS,
  type FinancePrefs,
  validatePrefs,
} from "@/lib/finance/preferences";
import { newFinanceSubscriptionId } from "@/lib/ids";

/** How many uncategorised rows one "auto-categorise" pass looks at. */
const CATEGORIZE_LIMIT = 500;
/** How many of those may go to the AI model in one pass. */
const AI_LIMIT = 200;

/**
 * Files uncategorised transactions: the owner's rules, recognised charges
 * and their own history first, then what their nearest filed neighbours
 * agree on (when an embedding model is set up), then (when `useAi` and a
 * model is set up) the AI model for what is left. Only the category changes; status and balances
 * are left alone, so a row waiting for review still waits.
 */
export async function autoCategorize(useAi: boolean): Promise<
  ActionResult<{
    filed: number;
    bySimilar: number;
    byAi: number;
    left: number;
    aiError: string | null;
  }>
> {
  const ctx = await authorize("finance.transaction.categorize");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const t = financeTransactions;
  const [rows, context, categories] = await Promise.all([
    db
      .select({
        id: t.id,
        description: t.description,
        counterparty: t.counterparty,
        direction: t.direction,
        amount: t.amount,
        accountType: financeAccounts.type,
      })
      .from(t)
      .leftJoin(financeAccounts, eq(financeAccounts.id, t.accountId))
      .where(
        and(
          eq(t.userId, ctx.ownerId),
          eq(t.type, "transaction"),
          ne(t.status, "ignored"),
          isNull(t.categoryId),
        ),
      )
      .limit(CATEGORIZE_LIMIT),
    loadSuggestContext(ctx.ownerId),
    loadCategoryNodes(ctx.ownerId),
  ]);

  const filed = new Map<string, string>();
  const ruleHits = new Map<string, number>();
  for (const row of rows) {
    const suggestion = suggestCategory(row, context);
    if (!suggestion) continue;
    filed.set(row.id, suggestion.categoryId);
    if (suggestion.source === "rule") {
      const key = transactionKey(row) as string;
      ruleHits.set(key, (ruleHits.get(key) ?? 0) + 1);
    }
  }

  let bySimilar = 0;
  const unfiled = rows.filter((row) => !filed.has(row.id));
  const neighbours = await filedNeighbours(
    ctx.ownerId,
    unfiled.map((row) => row.id),
  );
  for (const row of unfiled) {
    const categoryId = voteCategory(
      neighbours.get(row.id) ?? [],
      row.direction,
      categories,
    );
    if (!categoryId) continue;
    filed.set(row.id, categoryId);
    bySimilar += 1;
  }

  let byAi = 0;
  let aiError: string | null = null;
  if (useAi) {
    const rest = rows.filter((row) => !filed.has(row.id)).slice(0, AI_LIMIT);
    try {
      const limited =
        rest.length > 0 ? await aiLimitReached("action", ctx.user.id) : null;
      if (limited) throw new AiUnavailableError(limited);
      for (let i = 0; i < rest.length; i += AI_BATCH) {
        const answers = await aiCategorize(
          rest.slice(i, i + AI_BATCH),
          categories,
        );
        for (const [id, categoryId] of answers) {
          filed.set(id, categoryId);
          byAi += 1;
        }
      }
    } catch (error) {
      // What was filed before the failure is still worth keeping.
      if (error instanceof AiUnavailableError) aiError = error.message;
      else throw error;
    }
  }

  await db.transaction(async (tx) => {
    const byCategory = new Map<string, string[]>();
    for (const [id, categoryId] of filed) {
      byCategory.set(categoryId, [...(byCategory.get(categoryId) ?? []), id]);
    }
    for (const [categoryId, ids] of byCategory) {
      await tx
        .update(t)
        .set({ categoryId, updatedAt: new Date() })
        .where(
          and(
            eq(t.userId, ctx.ownerId),
            inArray(t.id, ids),
            // Filed by hand meanwhile: the owner's choice wins.
            isNull(t.categoryId),
          ),
        );
    }
    for (const [key, hits] of ruleHits) {
      await tx
        .update(financeCategoryRules)
        .set({ hits: sql`${financeCategoryRules.hits} + ${hits}` })
        .where(
          and(
            eq(financeCategoryRules.userId, ctx.ownerId),
            eq(financeCategoryRules.merchantKey, key),
          ),
        );
    }
  });

  if (filed.size > 0) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.transaction.categorized",
      "finance_transaction",
      ctx.ownerId,
    );
  }
  done();
  return {
    ok: true,
    data: {
      filed: filed.size,
      bySimilar,
      byAi,
      left: rows.length - filed.size,
      aiError,
    },
  };
}

export async function deleteCategoryRule(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.category_rule.delete");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const deleted = await db
    .delete(financeCategoryRules)
    .where(
      and(
        eq(financeCategoryRules.id, id),
        eq(financeCategoryRules.userId, ctx.ownerId),
      ),
    )
    .returning({ id: financeCategoryRules.id });
  if (deleted.length === 0) {
    return { ok: false, error: "That rule no longer exists." };
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.category_rule.deleted",
    "finance_category_rule",
    id,
  );
  return done();
}

/** Marks a category a need or a want, or back to following its parent. */
export async function setCategoryEssential(
  id: string,
  essential: boolean | null,
): Promise<ActionResult> {
  const ctx = await authorize("finance.category.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const updated = await db
    .update(financeCategories)
    .set({ essential, updatedAt: new Date() })
    .where(
      and(
        eq(financeCategories.id, id),
        eq(financeCategories.userId, ctx.ownerId),
        eq(financeCategories.kind, "expense"),
      ),
    )
    .returning({ id: financeCategories.id });
  if (updated.length === 0) {
    return { ok: false, error: "Only expense categories are needs or wants." };
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.category.updated",
    "finance_category",
    id,
  );
  return done();
}

/**
 * Marks several categories a need (true), a want (false) or back to
 * following their parent (null) in one transaction. Expense categories only:
 * if any selected id is income or gone, nothing changes and the error says so.
 */
export async function setCategoriesEssential(
  ids: string[],
  essential: boolean | null,
): Promise<ActionResult<{ changed: number }>> {
  const ctx = await authorize("finance.category.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const wanted = [...new Set(ids)];
  if (wanted.length === 0 || wanted.length > 50) {
    return { ok: false, error: "Choose between 1 and 50 categories." };
  }
  const updated = await db.transaction(async (tx) => {
    const rows = await tx
      .select({ id: financeCategories.id })
      .from(financeCategories)
      .where(
        and(
          inArray(financeCategories.id, wanted),
          eq(financeCategories.userId, ctx.ownerId),
          eq(financeCategories.kind, "expense"),
        ),
      )
      .for("update");
    if (rows.length !== wanted.length) return null;
    await tx
      .update(financeCategories)
      .set({ essential, updatedAt: new Date() })
      .where(inArray(financeCategories.id, wanted));
    return wanted;
  });
  if (!updated) {
    return {
      ok: false,
      error:
        "Only expense categories are needs or wants. Deselect income ones.",
    };
  }
  for (const id of updated) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.category.updated",
      "finance_category",
      id,
      { batch: updated.length },
    );
  }
  done();
  return { ok: true, data: { changed: updated.length } };
}

/**
 * Set aside the uncategorised nudge: the transactions without a category now
 * stop counting towards it, and only ones added later raise it again. They
 * stay uncategorised and still show under the uncategorised filter.
 * `restore` brings every one of them back.
 */
export async function dismissUncategorised(
  restore = false,
): Promise<ActionResult> {
  const ctx = await authorize("finance.preferences.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const at = restore ? null : new Date();
  await db
    .insert(financePreferences)
    .values({
      userId: ctx.ownerId,
      ...DEFAULT_FINANCE_PREFS,
      uncategorisedDismissedAt: at,
    })
    .onConflictDoUpdate({
      target: financePreferences.userId,
      set: { uncategorisedDismissedAt: at, updatedAt: new Date() },
    });
  await audit(
    ctx.user.id,
    ctx.ownerId,
    restore
      ? "finance.uncategorised.restored"
      : "finance.uncategorised.dismissed",
    "finance_preferences",
    ctx.ownerId,
  );
  return done();
}

export async function saveFinancePrefs(
  formData: FormData,
): Promise<ActionResult> {
  const ctx = await authorize("finance.preferences.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const current = await loadPrefs(ctx.ownerId);
  const large = parseAmount(String(formData.get("largeSpendThreshold") ?? ""));
  const small = parseAmount(String(formData.get("smallSpendThreshold") ?? ""));
  const percent = Number(formData.get("budgetAlertPercent"));
  if (large == null || small == null) {
    return { ok: false, error: "Enter both amounts." };
  }
  const prefs: FinancePrefs = {
    largeSpendThreshold: large,
    smallSpendThreshold: small,
    budgetAlertPercent: percent,
    // A form that leaves these out keeps what is stored.
    summaryEnabled: formData.has("summaryEnabled")
      ? formData.get("summaryEnabled") !== "off"
      : current.summaryEnabled,
    summaryTime:
      String(formData.get("summaryTime") ?? "") || current.summaryTime,
  };
  const invalid = validatePrefs(prefs);
  if (invalid) return { ok: false, error: invalid };
  await db
    .insert(financePreferences)
    .values({ userId: ctx.ownerId, ...prefs })
    .onConflictDoUpdate({
      target: financePreferences.userId,
      set: { ...prefs, updatedAt: new Date() },
    });
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.preferences.updated",
    "finance_preferences",
    ctx.ownerId,
  );
  return done();
}

/**
 * Keep or cancel a repeating payment the app found. A cancelled one stays on
 * record so a charge after cancelling is flagged; `null` forgets the choice.
 */
export async function decideSubscription(input: {
  merchantKey: string;
  label: string;
  decision: FinanceSubscriptionDecision | null;
}): Promise<ActionResult> {
  const ctx = await authorize("finance.subscription.decide");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const key = merchantKey(input.merchantKey);
  if (!key || key !== input.merchantKey) {
    return { ok: false, error: "That payment is no longer recognised." };
  }
  if (input.decision === null) {
    await db
      .delete(financeSubscriptions)
      .where(
        and(
          eq(financeSubscriptions.userId, ctx.ownerId),
          eq(financeSubscriptions.merchantKey, key),
        ),
      );
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.subscription.undo",
      "finance_subscription",
      key,
    );
    return done();
  }
  const label = input.label.trim().slice(0, 120) || key;
  await db
    .insert(financeSubscriptions)
    .values({
      id: newFinanceSubscriptionId(),
      userId: ctx.ownerId,
      merchantKey: key,
      label,
      decision: input.decision,
    })
    .onConflictDoUpdate({
      target: [financeSubscriptions.userId, financeSubscriptions.merchantKey],
      set: { decision: input.decision, label, decidedAt: new Date() },
    });
  await audit(
    ctx.user.id,
    ctx.ownerId,
    `finance.subscription.${input.decision}`,
    "finance_subscription",
    key,
  );
  return done();
}

/**
 * A few sentences from the AI model on one cycle, built from the same
 * figures the dashboard shows. Category names and totals go to the model;
 * individual transactions do not.
 */
export async function summarizeCycle(
  settlementId: string,
): Promise<ActionResult<{ summary: string }>> {
  const ctx = await authorize("finance.settlement.summarize");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const [cycles, categories] = await Promise.all([
    loadCycles(ctx.ownerId),
    loadCategoryNodes(ctx.ownerId),
  ]);
  const cycle = cycles.find((c) => c.id === settlementId);
  // The owner's own cycles only, so a foreign id finds nothing.
  if (!cycle) return { ok: false, error: "That cycle no longer exists." };

  const report = await cycleReport(ctx.ownerId, cycles, cycle, categories);
  const name = (id: string | null) =>
    categories.find((c) => c.id === id)?.name ?? "Uncategorised";
  const facts = {
    cycle: `${monthLabel(cycle.month)}, from ${formatMoment(cycle.periodStart)}`,
    day: `${report.progress.day} of ${report.progress.length}`,
    income: formatMoney(report.totals.income),
    spending: formatMoney(report.totals.spending),
    needs: formatMoney(report.totals.needs),
    wants: formatMoney(report.totals.wants),
    saved: formatMoney(report.totals.saved),
    savingsRate:
      report.totals.savingsRate === null
        ? "no income recorded"
        : `${Math.round(report.totals.savingsRate * 100)}%`,
    previousCycleSpending:
      report.comparison.spending.previous === null
        ? null
        : formatMoney(report.comparison.spending.previous),
    topCategories: report.categories.slice(0, 6).map((c) => ({
      category: name(c.categoryId),
      spent: formatMoney(c.amount),
      lastCycle:
        report.comparison.byCategory.get(c.categoryId)?.previous == null
          ? null
          : formatMoney(
              report.comparison.byCategory.get(c.categoryId)
                ?.previous as number,
            ),
    })),
    budget: report.budget.lines.map((l) => ({
      category: name(l.categoryId),
      planned: formatMoney(l.planned),
      spent: formatMoney(l.spent),
      status: l.pace,
    })),
    spentOutsideBudget: formatMoney(report.budget.unbudgeted),
  };
  const limited = await aiLimitReached("action", ctx.user.id);
  if (limited) return { ok: false, error: limited };
  try {
    const summary = await aiCycleSummary(facts);
    return { ok: true, data: { summary: summary.trim() } };
  } catch (error) {
    if (error instanceof AiUnavailableError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

/** Longest question the insights page passes on to the AI model. */
const QUESTION_MAX = 300;

/**
 * A ranked read of the insights page from the AI model. The figures are
 * rebuilt here from the owner's records, never taken from the browser.
 */
export async function readInsights(): Promise<ActionResult<AiInsights>> {
  const ctx = await authorize("finance.insights.ai_read");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const report = await loadInsights(ctx.ownerId);
  if (report.rows.length === 0) {
    return { ok: false, error: "There are no transactions to read yet." };
  }
  const limited = await aiLimitReached("action", ctx.user.id);
  if (limited) return { ok: false, error: limited };
  try {
    return { ok: true, data: await aiInsights(insightFacts(report)) };
  } catch (error) {
    if (error instanceof AiUnavailableError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

/** One question about the owner's spending, answered from the same figures. */
export async function askInsights(
  question: string,
): Promise<ActionResult<{ answer: string }>> {
  const ctx = await authorize("finance.insights.ai_ask");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const asked = String(question ?? "").trim();
  if (!asked) return { ok: false, error: "Type a question first." };
  if (asked.length > QUESTION_MAX) {
    return {
      ok: false,
      error: `Keep the question under ${QUESTION_MAX} characters.`,
    };
  }
  const report = await loadInsights(ctx.ownerId);
  if (report.rows.length === 0) {
    return { ok: false, error: "There are no transactions to read yet." };
  }
  const limited = await aiLimitReached("action", ctx.user.id);
  if (limited) return { ok: false, error: limited };
  try {
    const answer = await aiAskInsights(insightFacts(report), asked);
    return { ok: true, data: { answer: answer.trim() } };
  } catch (error) {
    if (error instanceof AiUnavailableError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}
