import { createHash } from "node:crypto";
import type {
  FinanceCategoryKind,
  FinanceEmbeddingSource,
  FinanceSettlementSection,
  FinanceTransactionDirection,
} from "@/lib/db/schema/finance";

/**
 * What each finance row says to the embedding model, and how the vectors
 * that come back are read. Only words that describe a payment are sent: a
 * payee, a description, a note, a category name. Never an account, a card
 * number, a bank reference or an amount. Everything here is pure; the
 * database side is `embedding-store.ts`.
 *
 * The thresholds are cosine similarities, tuned on OpenAI's
 * `text-embedding-3` models and set high enough that a model which scores
 * everything a little higher still only matches near-identical wording.
 */

/** A bank reference, card digits, a phone number or a UPI id's digits. */
const NUMBER_RUN = /\d{4,}/g;

/** Collapses whitespace and drops reference-like digit runs. */
function clean(text: string | null | undefined): string {
  return (text ?? "").replace(NUMBER_RUN, " ").replace(/\s+/g, " ").trim();
}

function lines(parts: (string | false)[]): string {
  return parts.filter((p): p is string => Boolean(p)).join("\n");
}

export function transactionText(row: {
  direction: FinanceTransactionDirection;
  counterparty: string | null;
  description: string;
  notes: string | null;
}): string {
  const payee = clean(row.counterparty);
  const description = clean(row.description);
  const notes = clean(row.notes);
  return lines([
    row.direction === "debit" ? "Money out" : "Money in",
    payee !== "" && `Payee: ${payee}`,
    description !== "" && `Description: ${description}`,
    notes !== "" && `Notes: ${notes}`,
  ]);
}

/** `path` is the category's names from the top, e.g. `["Food", "Groceries"]`. */
export function categoryText(
  path: readonly string[],
  kind: FinanceCategoryKind,
): string {
  return `${kind === "income" ? "Income" : "Expense"} category: ${path.join(" > ")}`;
}

export function categoryRuleText(merchantKey: string): string {
  return `Payee: ${merchantKey}`;
}

export function settlementItemText(row: {
  section: FinanceSettlementSection;
  name: string;
  notes: string | null;
}): string {
  const notes = clean(row.notes);
  return lines([
    `${row.section === "budget" ? "Budget" : "Monthly bill"}: ${clean(row.name)}`,
    notes !== "" && `Notes: ${notes}`,
  ]);
}

export function recurringBillText(name: string): string {
  return `Monthly bill: ${clean(name)}`;
}

export function subscriptionText(label: string, merchantKey: string): string {
  const shown = clean(label);
  return shown.toLowerCase() === merchantKey
    ? `Payee: ${shown}`
    : `Payee: ${shown} (${merchantKey})`;
}

/** Stored beside the vector, so unchanged text is never sent twice. */
export function contentHash(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

/** How many vectors one `/embeddings` request carries. */
export const EMBED_BATCH = 64;
/** How many one sync run embeds, so a model switch is spread over runs. */
export const EMBED_PER_RUN = 512;

/** Neighbours consulted when filing a transaction. */
export const NEIGHBOURS = 8;
/** A neighbour this close or closer has a say in the filing. */
export const VOTE_MIN_SIMILARITY = 0.8;
/** One of the owner's own rules alone is enough from this close. */
const RULE_ALONE_SIMILARITY = 0.9;
/** A rule is the owner's explicit choice: it outweighs one guessed filing. */
const RULE_WEIGHT = 2;
/** The winning category's share of the votes. */
const MIN_SHARE = 0.6;

/** Two payee spellings this close name the same payee. */
export const SAME_PAYEE_SIMILARITY = 0.9;
/** A recurring payment this close to a decided subscription is that one. */
export const SAME_SUBSCRIPTION_SIMILARITY = 0.88;

/** Search keeps matches at least this close to the query... */
export const SEARCH_MIN_SIMILARITY = 0.3;
/** ...and within this much of the best one, so a vague query stays narrow. */
export const SEARCH_MARGIN = 0.08;
export const SEARCH_LIMIT = 100;
/** Categories a search may widen to, and how close each must be. */
export const SEARCH_CATEGORY_LIMIT = 3;
export const SEARCH_CATEGORY_MIN_SIMILARITY = 0.45;

export type Neighbour = {
  categoryId: string;
  similarity: number;
  source: FinanceEmbeddingSource;
};

type CategoryRef = { id: string; kind: FinanceCategoryKind };

/**
 * The category a transaction's nearest filed neighbours agree on, or null.
 * Close neighbours vote with their similarity, rules count double, and the
 * winner needs most of the vote and more than one voice behind it, unless
 * that voice is a near-identical rule. Money out is never filed as income.
 */
export function voteCategory(
  neighbours: readonly Neighbour[],
  direction: FinanceTransactionDirection,
  categories: readonly CategoryRef[],
): string | null {
  const kinds = new Map(categories.map((c) => [c.id, c.kind]));
  const tally = new Map<string, { weight: number; voices: number }>();
  let total = 0;
  let ruleAlone: string | null = null;
  for (const n of neighbours) {
    if (n.similarity < VOTE_MIN_SIMILARITY) continue;
    const kind = kinds.get(n.categoryId);
    if (!kind) continue;
    if (kind === "income" && direction === "debit") continue;
    const rule = n.source === "category_rule";
    const weight = n.similarity * (rule ? RULE_WEIGHT : 1);
    const entry = tally.get(n.categoryId) ?? { weight: 0, voices: 0 };
    entry.weight += weight;
    entry.voices += 1;
    tally.set(n.categoryId, entry);
    total += weight;
    if (rule && n.similarity >= RULE_ALONE_SIMILARITY && !ruleAlone) {
      ruleAlone = n.categoryId;
    }
  }
  const [best] = [...tally.entries()].sort((a, b) => b[1].weight - a[1].weight);
  if (!best) return null;
  const [categoryId, { weight, voices }] = best;
  if (weight / total < MIN_SHARE) return null;
  if (voices >= 2 || ruleAlone === categoryId) return categoryId;
  return null;
}

/**
 * The matches worth showing for a search: close enough on their own and not
 * far behind the best, in order. `rows` must come nearest first.
 */
export function searchHits<T extends { similarity: number }>(
  rows: readonly T[],
  limit = SEARCH_LIMIT,
  min = SEARCH_MIN_SIMILARITY,
): T[] {
  const best = rows[0]?.similarity ?? 0;
  const floor = Math.max(min, best - SEARCH_MARGIN);
  return rows.filter((r) => r.similarity >= floor).slice(0, limit);
}

/** Order-free key for a pair of rows. */
export const pairKey = (a: string, b: string) =>
  a < b ? `${a}+${b}` : `${b}+${a}`;
