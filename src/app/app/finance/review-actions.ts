"use server";

import type { ActionResult } from "@/lib/actions";
import { AiUnavailableError } from "@/lib/ai/chat";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { db } from "@/lib/db";
import { financeReviewDismissals } from "@/lib/db/schema/finance";
import { audit, authorize } from "@/lib/finance/action-context";
import {
  AI_REVIEW_LIMIT,
  type AiReviewItem,
  aiReviewTransactions,
} from "@/lib/finance/ai";
import { aiLimitReached } from "@/lib/finance/ai-limit";
import { transactionKey } from "@/lib/finance/categorize";
import { FINANCE_TIME_ZONE } from "@/lib/finance/model";
import {
  mergeAiReview,
  payeeStats,
  REVIEW_DAYS,
  type ReviewRow,
  reviewByRules,
  type TransactionReview,
} from "@/lib/finance/review";
import {
  loadDismissed,
  loadReviewRows,
  loadSamePayee,
} from "@/lib/finance/review-report";

const whenFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: FINANCE_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** `YYYY-MM-DDTHH:mm` in IST, as the AI prompts read times. */
function when(at: Date): string {
  const part = Object.fromEntries(
    whenFormat.formatToParts(at).map((p) => [p.type, p.value]),
  );
  return `${part.year}-${part.month}-${part.day}T${part.hour}:${part.minute}`;
}

/**
 * Looks for the same payment recorded twice and for payments worth a second
 * look. The rules run every time; with `useAi` the AI model also judges the
 * close duplicate calls and reads the last few weeks of spending. Nothing is
 * changed: the owner decides what to ignore.
 */
export async function reviewTransactions(
  useAi: boolean,
): Promise<ActionResult<TransactionReview>> {
  const ctx = await authorize("finance.transaction.review");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const [rows, dismissed] = await Promise.all([
    loadReviewRows(ctx.ownerId),
    loadDismissed(ctx.ownerId),
  ]);
  const now = new Date();
  const samePayee = await loadSamePayee(ctx.ownerId, rows, now);
  if (!useAi) {
    return {
      ok: true,
      data: {
        ...reviewByRules(rows, now, dismissed, { samePayee }),
        ai: { asked: false, error: null },
      },
    };
  }

  const base = reviewByRules(rows, now, dismissed, {
    loose: true,
    samePayee,
  });
  // Accounts go to the model as stand-ins, never by name or number.
  const alias = new Map<string, string>();
  const account = (row: ReviewRow) => {
    if (!row.accountId) return null;
    if (!alias.has(row.accountId)) {
      alias.set(row.accountId, `A${alias.size + 1}`);
    }
    return alias.get(row.accountId) ?? null;
  };
  const toItem = (row: ReviewRow): AiReviewItem => ({
    id: row.id,
    when: when(row.occurredAt),
    text: [row.counterparty, row.description].filter(Boolean).join(" | "),
    direction: row.direction,
    amount: row.amount,
    account: account(row),
    source: row.source,
  });

  const since = new Date(now.getTime() - REVIEW_DAYS * 86_400_000);
  const stats = payeeStats(rows);
  const signals = new Map(
    base.flags.map((f) => [f.row.id, f.signals.map((s) => s.text)]),
  );
  // Flagged rows first so the cap never drops them, then the newest.
  const recent = rows
    .filter(
      (r) =>
        r.type === "transaction" &&
        r.occurredAt >= since &&
        !dismissed.has(`flag:${r.id}`),
    )
    .sort(
      (x, y) =>
        Number(signals.has(y.id)) - Number(signals.has(x.id)) ||
        y.occurredAt.getTime() - x.occurredAt.getTime(),
    )
    .slice(0, AI_REVIEW_LIMIT);

  try {
    const limited = await aiLimitReached("action", ctx.user.id);
    if (limited) throw new AiUnavailableError(limited);
    const answer = await aiReviewTransactions({
      duplicateGroups: base.duplicates.map((g) => ({
        group: g.key,
        items: g.rows.map(toItem),
      })),
      transactions: recent.map((row) => ({
        ...toItem(row),
        payeeHistory:
          row.direction === "debit" && transactionKey(row)
            ? (stats.get(row.id) ?? null)
            : null,
        signals: signals.get(row.id) ?? [],
      })),
    });
    return {
      ok: true,
      data: {
        ...mergeAiReview(base, answer, rows, dismissed),
        ai: { asked: true, error: null },
      },
    };
  } catch (error) {
    if (!(error instanceof AiUnavailableError)) throw error;
    // The rules' answer still stands when the model can't be reached.
    return {
      ok: true,
      data: {
        ...reviewByRules(rows, now, dismissed, { samePayee }),
        ai: { asked: true, error: error.message },
      },
    };
  }
}

const FINDING_KEY =
  /^(dup:[A-Za-z0-9_]+(\+[A-Za-z0-9_]+)+|flag:[A-Za-z0-9_]+)$/;

/** Keeps a finding as it is: those rows are not raised again. */
export async function dismissReviewFinding(key: string): Promise<ActionResult> {
  const ctx = await authorize("finance.transaction.review");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  if (key.length > 2000 || !FINDING_KEY.test(key)) {
    return { ok: false, error: "That finding could not be read." };
  }
  await db
    .insert(financeReviewDismissals)
    .values({ userId: ctx.ownerId, key })
    .onConflictDoNothing();
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.review.dismissed",
    "finance_review",
    key.slice(0, 200),
  );
  return { ok: true };
}
