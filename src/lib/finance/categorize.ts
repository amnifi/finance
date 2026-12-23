import type {
  FinanceAccountType,
  FinanceCategoryKind,
  FinanceTransactionDirection,
} from "@/lib/db/schema/finance";

/**
 * Filing a transaction under a category without being asked, so the budget
 * and the insights see where money went. Three sources, most trusted first:
 *
 * 1. A rule: the owner filed this merchant by hand before.
 * 2. History: most of this merchant's earlier transactions share a category.
 * 3. A bank or card charge, recognised by its wording.
 *
 * What none of them knows is left for the AI pass (`lib/finance/ai.ts`) or
 * for the owner. Everything here is pure.
 */

/** Words that say how a payment was made, not who was paid. */
const NOISE = new Set([
  "upi",
  "imps",
  "neft",
  "rtgs",
  "pos",
  "ecom",
  "ref",
  "txn",
  "to",
  "from",
  "by",
  "for",
  "at",
  "in",
  "on",
  "the",
  "payment",
  "paid",
  "pay",
  "via",
  "india",
  "pvt",
  "ltd",
  "private",
  "limited",
  "llp",
  "dr",
  "cr",
  "debit",
  "credit",
  "card",
  "purchase",
  "transfer",
  "trf",
  "bill",
  "mandate",
  "autopay",
  "si",
  "ach",
  "nach",
  "www",
  "com",
  "co",
  "and",
  "of",
  "p2m",
  "p2a",
  "collect",
  "request",
]);

/**
 * The part of a payee or description that stays the same from one payment
 * to the next: `UPI/SWIGGY@ICICI/Ref 5521` and `swiggy@axisbank` both become
 * `swiggy`. Reference numbers, UPI handles' bank part, and the words a bank
 * adds around every payment are dropped; the first two words left are the
 * key. Null when nothing recognisable is left.
 */
export function merchantKey(text: string | null | undefined): string | null {
  if (!text) return null;
  const words = text
    .toLowerCase()
    // A UPI handle's bank half says nothing about who was paid.
    .replace(/@[a-z0-9.]+/g, " ")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter(
      (word) =>
        word.length > 1 &&
        !NOISE.has(word) &&
        // Reference numbers, card digits, dates.
        !/\d{3,}/.test(word) &&
        !/^\d+$/.test(word),
    );
  return words.length > 0 ? words.slice(0, 2).join(" ") : null;
}

/** The key a transaction is known by: its payee, else its description. */
export function transactionKey(row: {
  counterparty: string | null;
  description: string;
}): string | null {
  return merchantKey(row.counterparty) ?? merchantKey(row.description);
}

/** Interest, late fees, annual fees and the GST charged on them. */
export const FEE_PATTERN =
  /\b(late (payment )?(fee|charge)s?|annual fee|joining fee|renewal fee|finance charges?|interest charged|interest on|overlimit|over limit|penal|penalty|bounce|min(imum)? (bal|balance)|non[- ]maintenance|sms (alert )?charges?|cash advance fee|fuel surcharge|forex markup|gst on|igst on|service charges?)\b/i;

export function isFee(text: string): boolean {
  return FEE_PATTERN.test(text);
}

type CategoryRef = { id: string; name: string; kind: FinanceCategoryKind };

/**
 * The category a fee is filed under: "Credit card charges" for a card,
 * "Bank charges" otherwise, as the default categories name them. Falls back
 * to any expense category with "charges" or "fees" in its name.
 */
export function feeCategory(
  categories: readonly CategoryRef[],
  accountType: FinanceAccountType | null,
): string | null {
  const expense = categories.filter((c) => c.kind === "expense");
  const named = (name: string) =>
    expense.find((c) => c.name.toLowerCase() === name)?.id ?? null;
  const preferred =
    accountType === "credit_card"
      ? named("credit card charges")
      : named("bank charges");
  return (
    preferred ??
    named("bank charges") ??
    named("credit card charges") ??
    expense.find((c) => /charges|fees/i.test(c.name))?.id ??
    null
  );
}

export type HistoryRow = {
  counterparty: string | null;
  description: string;
  categoryId: string | null;
};

/**
 * For each merchant, the category most of its categorised transactions are
 * filed under, when one clearly leads: at least two of them and more than
 * half. A merchant filed all over the place teaches nothing.
 */
export function historyIndex(rows: readonly HistoryRow[]): Map<string, string> {
  const counts = new Map<string, Map<string, number>>();
  for (const row of rows) {
    if (!row.categoryId) continue;
    const key = transactionKey(row);
    if (!key) continue;
    const byCategory = counts.get(key) ?? new Map<string, number>();
    byCategory.set(row.categoryId, (byCategory.get(row.categoryId) ?? 0) + 1);
    counts.set(key, byCategory);
  }
  const index = new Map<string, string>();
  for (const [key, byCategory] of counts) {
    const total = [...byCategory.values()].reduce((a, b) => a + b, 0);
    const [best, count] = [...byCategory.entries()].sort(
      (a, b) => b[1] - a[1],
    )[0];
    if (count >= 2 && count * 2 > total) index.set(key, best);
  }
  return index;
}

export type SuggestionSource = "rule" | "history" | "fee";

export type Suggestion = { categoryId: string; source: SuggestionSource };

export type SuggestInput = {
  counterparty: string | null;
  description: string;
  direction: FinanceTransactionDirection;
  accountType: FinanceAccountType | null;
};

export type SuggestContext = {
  /** merchant key -> category id, the owner's rules. */
  rules: ReadonlyMap<string, string>;
  history: ReadonlyMap<string, string>;
  categories: readonly CategoryRef[];
};

/**
 * The category a transaction most likely belongs to, or null. Money out is
 * never filed as income. A refund from a merchant does take the merchant's
 * expense category, which is what nets it off that category's spending.
 */
export function suggestCategory(
  row: SuggestInput,
  context: SuggestContext,
): Suggestion | null {
  const kindOf = (id: string) =>
    context.categories.find((c) => c.id === id)?.kind;
  const fits = (id: string | undefined): id is string => {
    if (!id) return false;
    const kind = kindOf(id);
    if (!kind) return false;
    // A refund (money in) keeps an expense category; income must be money in.
    return kind === "expense" || row.direction === "credit";
  };

  const key = transactionKey(row);
  if (key) {
    const rule = context.rules.get(key);
    if (fits(rule)) return { categoryId: rule, source: "rule" };
  }
  const text = `${row.description} ${row.counterparty ?? ""}`;
  if (row.direction === "debit" && isFee(text)) {
    const fee = feeCategory(context.categories, row.accountType);
    if (fee) return { categoryId: fee, source: "fee" };
  }
  if (key) {
    const learned = context.history.get(key);
    if (fits(learned)) return { categoryId: learned, source: "history" };
  }
  return null;
}
