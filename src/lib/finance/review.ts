import type {
  FinanceTransactionDirection,
  FinanceTransactionSource,
  FinanceTransactionStatus,
  FinanceTransactionType,
} from "@/lib/db/schema/finance";
import { isFee, transactionKey } from "./categorize";
import { pairKey } from "./embeddings";
import { formatMoney } from "./model";

/**
 * A second look at the transactions: the same payment recorded twice, and
 * payments worth checking. Rules find what they can explain on their own;
 * the AI pass (`aiReviewTransactions` in `ai.ts`) judges the close calls and
 * adds what the rules miss. Everything here is pure.
 */

export type ReviewRow = {
  id: string;
  accountId: string | null;
  accountName: string | null;
  categoryId: string | null;
  type: FinanceTransactionType;
  direction: FinanceTransactionDirection;
  amount: number;
  occurredAt: Date;
  description: string;
  counterparty: string | null;
  reference: string | null;
  source: FinanceTransactionSource;
  status: FinanceTransactionStatus;
  createdAt: Date;
};

const DAY_MS = 86_400_000;

/** How far back the review looks; older rows only teach what is usual. */
export const REVIEW_DAYS = 90;
/** Two records of one payment rarely land further apart than this. */
export const DUPLICATE_WINDOW_MS = 3 * DAY_MS;

/**
 * Two rows that could be one payment recorded twice. `strict` when the rules
 * alone would say so: the same payee (or one with none), or the owner's own
 * entry beside an imported email within a day. Otherwise only the account,
 * amount and timing match, and only the AI pass decides.
 */
type Pair = { a: ReviewRow; b: ReviewRow; strict: boolean };

function pairOf(a: ReviewRow, b: ReviewRow): Pair | null {
  if (
    a.accountId !== b.accountId ||
    a.type !== b.type ||
    a.direction !== b.direction ||
    a.amount !== b.amount ||
    Math.abs(a.occurredAt.getTime() - b.occurredAt.getTime()) >
      DUPLICATE_WINDOW_MS
  ) {
    return null;
  }
  // Two different bank references are two movements of money.
  if (a.reference && b.reference && a.reference !== b.reference) return null;
  const keyA = transactionKey(a);
  const keyB = transactionKey(b);
  const typedAndImported =
    a.source !== b.source &&
    Math.abs(a.occurredAt.getTime() - b.occurredAt.getTime()) <= DAY_MS;
  return {
    a,
    b,
    strict: !keyA || !keyB || keyA === keyB || typedAndImported,
  };
}

export type DuplicateGroup = {
  /** Stable for the same rows, so a dismissal sticks. */
  key: string;
  rows: ReviewRow[];
  /** The row to keep: the one the others most likely repeat. */
  keepId: string;
  strict: boolean;
  /** The AI model's view, when it was asked. */
  ai: { duplicate: boolean; reason: string } | null;
};

export const duplicateKey = (ids: readonly string[]) =>
  `dup:${[...ids].sort().join("+")}`;
export const flagKey = (id: string) => `flag:${id}`;

const STATUS_RANK: Record<FinanceTransactionStatus, number> = {
  confirmed: 0,
  needs_review: 1,
  ignored: 2,
  awaiting_approval: 1,
};

/**
 * Which copy to keep: a confirmed one over one waiting for review, then one
 * carrying a bank reference, then one already filed, then the first recorded.
 */
export function keeper(rows: readonly ReviewRow[]): ReviewRow {
  return [...rows].sort(
    (x, y) =>
      STATUS_RANK[x.status] - STATUS_RANK[y.status] ||
      Number(!x.reference) - Number(!y.reference) ||
      Number(!x.categoryId) - Number(!y.categoryId) ||
      x.createdAt.getTime() - y.createdAt.getTime(),
  )[0];
}

/** Rows still in the review window, oldest first. */
function recentRows(rows: readonly ReviewRow[], since: Date): ReviewRow[] {
  return rows
    .filter((r) => r.status !== "ignored" && r.occurredAt >= since)
    .sort((x, y) => x.occurredAt.getTime() - y.occurredAt.getTime());
}

function pairsAmong(recent: readonly ReviewRow[]): Pair[] {
  const pairs: Pair[] = [];
  for (let i = 0; i < recent.length; i++) {
    for (let j = i + 1; j < recent.length; j++) {
      const gap =
        recent[j].occurredAt.getTime() - recent[i].occurredAt.getTime();
      if (gap > DUPLICATE_WINDOW_MS) break;
      const pair = pairOf(recent[i], recent[j]);
      if (pair) pairs.push(pair);
    }
  }
  return pairs;
}

/**
 * The pairs only the payee names stand between: same account, amount and
 * timing, but spelled differently. Their embeddings can say whether the two
 * spellings are one payee (`samePayeePairs` in `embedding-store.ts`).
 */
export function loosePairs(
  rows: readonly ReviewRow[],
  now: Date,
): [string, string][] {
  const since = new Date(now.getTime() - REVIEW_DAYS * DAY_MS);
  return pairsAmong(recentRows(rows, since))
    .filter((p) => !p.strict)
    .map((p) => [p.a.id, p.b.id]);
}

/**
 * Groups of rows that look like one payment recorded more than once, among
 * rows on or after `since`. A group is strict when every row in it is tied
 * to another by a strict pair. A pair in `samePayee` (keyed by `pairKey`)
 * is strict too: its payees are spelled differently but read the same.
 */
export function findDuplicates(
  rows: readonly ReviewRow[],
  since: Date,
  samePayee: ReadonlySet<string> = new Set(),
): DuplicateGroup[] {
  const recent = recentRows(rows, since);

  const parent = new Map<string, string>();
  const find = (id: string): string => {
    const up = parent.get(id) ?? id;
    if (up === id) return id;
    const root = find(up);
    parent.set(id, root);
    return root;
  };
  const strictIds = new Set<string>();
  for (const pair of pairsAmong(recent)) {
    parent.set(find(pair.b.id), find(pair.a.id));
    if (pair.strict || samePayee.has(pairKey(pair.a.id, pair.b.id))) {
      strictIds.add(pair.a.id);
      strictIds.add(pair.b.id);
    }
  }

  const groups = new Map<string, ReviewRow[]>();
  for (const row of recent) {
    const root = find(row.id);
    groups.set(root, [...(groups.get(root) ?? []), row]);
  }
  // A row never paired is a group of one, and is no duplicate.
  return [...groups.values()]
    .filter((members) => members.length > 1)
    .map((members) => ({
      key: duplicateKey(members.map((m) => m.id)),
      rows: members,
      keepId: keeper(members).id,
      strict: members.every((m) => strictIds.has(m.id)),
      ai: null,
    }));
}

export type SignalCode =
  | "unusual_amount"
  | "new_payee"
  | "burst"
  | "fee"
  | "foreign";

export type Signal = { code: SignalCode; text: string };

export type FlagLevel = "high" | "medium";

export type Flag = {
  key: string;
  row: ReviewRow;
  level: FlagLevel;
  signals: Signal[];
  /** The AI model's reason, when it flagged or explained the row. */
  aiReason: string | null;
};

/** Spending this far above a payee's usual is worth a look. */
const UNUSUAL_RATIO = 3;
/** Below this gap above the usual, a bigger bill is not news. */
const UNUSUAL_MIN_GAP = 1_000_00;
/** A first payment to someone new is worth a look from this much. */
const NEW_PAYEE_MIN = 10_000_00;
/** A first payment this large, or an amount this far off, is high. */
const NEW_PAYEE_HIGH = 50_000_00;
const UNUSUAL_HIGH_RATIO = 5;
/**
 * This many bank-reported charges from one payee within an hour: how a stolen
 * card is tried out. Typed rows are left out, as they often share a time.
 */
const BURST_COUNT = 3;
const BURST_WINDOW_MS = 3_600_000;
/** "Never paid before" means little until there is this much history. */
const NEW_PAYEE_HISTORY_MS = 60 * DAY_MS;

const FOREIGN =
  /\b(intl|international|forex|foreign|cross[- ]?border|usd|eur|gbp|aed|sgd)\b/i;

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** A payee's history before a payment: how many and the usual amount. */
export type PayeeStats = { count: number; usual: number };

/**
 * Every debit's payee key and its earlier debits, oldest first, so a row is
 * only ever compared with what came before it.
 */
function debitHistory(rows: readonly ReviewRow[]) {
  const byKey = new Map<string, ReviewRow[]>();
  for (const row of rows) {
    if (row.type !== "transaction" || row.direction !== "debit") continue;
    if (row.status === "ignored") continue;
    const key = transactionKey(row);
    if (!key) continue;
    byKey.set(key, [...(byKey.get(key) ?? []), row]);
  }
  for (const list of byKey.values()) {
    list.sort((x, y) => x.occurredAt.getTime() - y.occurredAt.getTime());
  }
  return byKey;
}

export function payeeStats(
  rows: readonly ReviewRow[],
): Map<string, PayeeStats> {
  const stats = new Map<string, PayeeStats>();
  for (const list of debitHistory(rows).values()) {
    for (let i = 0; i < list.length; i++) {
      const before = list.slice(0, i).map((r) => r.amount);
      stats.set(list[i].id, {
        count: before.length,
        usual: before.length > 0 ? Math.round(median(before)) : 0,
      });
    }
  }
  return stats;
}

const payeeName = (row: ReviewRow) =>
  row.counterparty?.trim() || row.description.trim();

/**
 * Debits on or after `since` that a person would want to check: far above
 * what the payee usually charges, a large first payment to someone new,
 * several charges from one payee within a day, a bank fee or penalty, or a
 * charge in a foreign currency. Rows already in `skip` (duplicates) are not
 * flagged for a burst, which is the duplicate finder's job.
 */
export function findFlags(
  rows: readonly ReviewRow[],
  since: Date,
  skip: ReadonlySet<string> = new Set(),
): Flag[] {
  const history = debitHistory(rows);
  const stats = payeeStats(rows);
  const first = Math.min(...rows.map((r) => r.occurredAt.getTime()));
  const flags: Flag[] = [];
  for (const row of rows) {
    if (row.type !== "transaction" || row.direction !== "debit") continue;
    if (row.status === "ignored" || row.occurredAt < since) continue;
    const signals: Signal[] = [];
    let high = false;
    const key = transactionKey(row);
    const stat = stats.get(row.id);
    const name = payeeName(row);

    if (
      stat &&
      stat.count >= 3 &&
      row.amount >= stat.usual * UNUSUAL_RATIO &&
      row.amount - stat.usual >= UNUSUAL_MIN_GAP
    ) {
      signals.push({
        code: "unusual_amount",
        text: `${formatMoney(row.amount)} to ${name}, usually ${formatMoney(stat.usual)}.`,
      });
      if (row.amount >= stat.usual * UNUSUAL_HIGH_RATIO) high = true;
    }
    if (
      key &&
      stat?.count === 0 &&
      row.amount >= NEW_PAYEE_MIN &&
      row.occurredAt.getTime() - first >= NEW_PAYEE_HISTORY_MS
    ) {
      signals.push({
        code: "new_payee",
        text: `First payment to ${name}, and a large one.`,
      });
      if (row.amount >= NEW_PAYEE_HIGH) high = true;
    }
    if (key && row.source === "gmail" && !skip.has(row.id)) {
      // Flagged once, on the charge that completes the run.
      const near = (history.get(key) ?? []).filter(
        (other) =>
          other.source === "gmail" &&
          other.occurredAt <= row.occurredAt &&
          row.occurredAt.getTime() - other.occurredAt.getTime() <=
            BURST_WINDOW_MS,
      );
      if (near.length === BURST_COUNT) {
        signals.push({
          code: "burst",
          text: `${near.length} charges from ${name} within an hour.`,
        });
        high = true;
      }
    }
    const text = `${row.description} ${row.counterparty ?? ""}`;
    if (isFee(text)) {
      signals.push({ code: "fee", text: "A bank or card charge." });
    }
    if (FOREIGN.test(text)) {
      signals.push({ code: "foreign", text: "Looks like a foreign charge." });
    }
    if (signals.length === 0) continue;
    flags.push({
      key: flagKey(row.id),
      row,
      level: high ? "high" : "medium",
      signals,
      aiReason: null,
    });
  }
  return flags;
}

export type TransactionReview = {
  duplicates: DuplicateGroup[];
  flags: Flag[];
  /** Whether the AI model was asked, and what went wrong if it failed. */
  ai: { asked: boolean; error: string | null };
};

/**
 * The rule-only review: strict duplicate groups and rule flags, minus what
 * the owner already dismissed. `loose` keeps the groups only the AI pass can
 * settle, for handing to it.
 */
export function reviewByRules(
  rows: readonly ReviewRow[],
  now: Date,
  dismissed: ReadonlySet<string>,
  options: { loose?: boolean; samePayee?: ReadonlySet<string> } = {},
): { duplicates: DuplicateGroup[]; flags: Flag[] } {
  const since = new Date(now.getTime() - REVIEW_DAYS * DAY_MS);
  const duplicates = findDuplicates(rows, since, options.samePayee).filter(
    (g) => !dismissed.has(g.key) && (options.loose || g.strict),
  );
  const grouped = new Set(
    duplicates.filter((g) => g.strict).flatMap((g) => g.rows.map((r) => r.id)),
  );
  const flags = findFlags(rows, since, grouped).filter(
    (f) => !dismissed.has(f.key),
  );
  return { duplicates, flags };
}

/** The smallest amount an AI-only "medium" flag is shown for. */
const AI_MEDIUM_MIN = 5_000_00;

export type AiReviewAnswer = {
  duplicates: Map<string, { duplicate: boolean; reason: string }>;
  flags: Map<string, { level: FlagLevel; reason: string }>;
};

/**
 * Folds the AI model's answer into the rule review. A loose group stays only
 * when the model calls it a duplicate; a strict one stays either way, with
 * the model's reason beside it. Rule flags always stay; the model can raise
 * their level, explain them, or add rows the rules did not catch.
 */
export function mergeAiReview(
  base: { duplicates: DuplicateGroup[]; flags: Flag[] },
  answer: AiReviewAnswer,
  rows: readonly ReviewRow[],
  dismissed: ReadonlySet<string>,
): { duplicates: DuplicateGroup[]; flags: Flag[] } {
  const duplicates = base.duplicates
    .map((group) => ({
      ...group,
      ai: answer.duplicates.get(group.key) ?? null,
    }))
    .filter((group) => group.strict || group.ai?.duplicate === true);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const flags = base.flags.map((flag) => {
    const ai = answer.flags.get(flag.row.id);
    return ai
      ? {
          ...flag,
          level: ai.level === "high" ? ("high" as const) : flag.level,
          aiReason: ai.reason,
        }
      : flag;
  });
  const flagged = new Set(flags.map((f) => f.row.id));
  for (const [id, ai] of answer.flags) {
    const row = byId.get(id);
    if (!row || flagged.has(id) || dismissed.has(flagKey(id))) continue;
    // Models flag every small new payee, however they are told; only a
    // "high" call is worth a line for a small amount.
    if (ai.level === "medium" && row.amount < AI_MEDIUM_MIN) continue;
    flags.push({
      key: flagKey(id),
      row,
      level: ai.level,
      signals: [],
      aiReason: ai.reason,
    });
  }
  return { duplicates, flags: sortFlags(flags) };
}

export function sortFlags(flags: readonly Flag[]): Flag[] {
  return [...flags].sort(
    (x, y) =>
      Number(y.level === "high") - Number(x.level === "high") ||
      y.row.occurredAt.getTime() - x.row.occurredAt.getTime(),
  );
}
