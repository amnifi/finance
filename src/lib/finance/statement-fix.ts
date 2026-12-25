/**
 * Putting right an entry the bank's statement lacks: which lines can fix it,
 * what a fix would change, and which fix to suggest. Pure, and shared by the
 * server, the screen and the tools, so a button never offers what the server
 * refuses. The bank's lines are never changed, only what the books say.
 */

import { daysBetween } from "./cycle";
import { WINDOW_DAYS } from "./statement-match";
import type { StatementLine } from "./statement-types";

type Direction = StatementLine["direction"];

export type FixAction = "link" | "split" | "correct";

/** The entry as the statement's account sees it. */
export type FixEntry = {
  id: string;
  day: string;
  direction: Direction;
  /** Minor units of `currency`. */
  amount: number;
  currency: string;
  type: "transaction" | "bill_settlement" | "transfer";
};

export type FixLine = {
  id: string;
  day: string;
  direction: Direction;
  amount: number;
  outcome: "matched" | "added" | "unclear" | "before_tracking" | "dismissed";
  /** The status of the transaction it was matched or added as, if any. */
  transactionStatus: string | null;
};

/** A line of a statement's page, as the rules here read it. */
export function asFixLine(
  line: Omit<FixLine, "transactionStatus"> & {
    transaction: { status: string } | null;
  },
): FixLine {
  const { id, day, direction, amount, outcome, transaction } = line;
  return {
    id,
    day,
    direction,
    amount,
    outcome,
    transactionStatus: transaction?.status ?? null,
  };
}

/** What a correction writes; only what differs is there. */
export type FixChange = {
  amount?: number;
  direction?: Direction;
  /** `YYYY-MM-DD`: only when the days are too far apart to match. */
  day?: string;
};

export type FixPlan =
  | { ok: true; change: FixChange }
  | { ok: false; error: string };

export type FixSuggestion = {
  lineIds: string[];
  /** Every fix those lines allow, the plainest first. */
  actions: FixAction[];
  change: FixChange;
};

/** Lines one entry can be tied to. */
export const FIX_LINES_MAX = 20;
/** Lines a suggestion adds up at most: more would fit by chance. */
const SUGGEST_LINES_MAX = 6;
/** Sums tried for one entry before giving up on a suggestion. */
const SUGGEST_TRIES = 20_000;
/** Days a suggested date correction may span. */
export const SUGGEST_DAYS_MAX = 31;

/**
 * Whether a line can still be tied to an entry: nothing recorded for it, or
 * only the row added from this statement, waiting for review. A line from
 * before tracking is in the account's opening balance already.
 */
export function isFixLine(line: FixLine): boolean {
  if (line.outcome === "before_tracking") return false;
  return (
    line.transactionStatus === null ||
    (line.outcome === "added" && line.transactionStatus === "needs_review")
  );
}

const apart = (a: string, b: string) => Math.abs(daysBetween(a, b));

const refuse = (error: string): FixPlan => ({ ok: false, error });

/** What a fix would change, or why these lines don't allow it. */
export function planFix(
  action: FixAction,
  entry: FixEntry,
  lines: FixLine[],
): FixPlan {
  if (lines.length === 0) return refuse("Choose at least one bank line.");
  if (lines.length > FIX_LINES_MAX) {
    return refuse(`Choose at most ${FIX_LINES_MAX} bank lines.`);
  }
  if (!lines.every(isFixLine)) {
    return refuse("One of those bank lines is already in your books.");
  }
  if (entry.currency !== "INR") {
    return refuse(
      `This entry is still in ${entry.currency}. Convert it to INR on the Transactions page first.`,
    );
  }

  if (action === "correct") {
    if (lines.length > 1) {
      return refuse("An entry can be corrected to one bank line only.");
    }
    const [line] = lines;
    const change: FixChange = {};
    if (line.amount !== entry.amount) change.amount = line.amount;
    if (line.direction !== entry.direction) change.direction = line.direction;
    if (apart(line.day, entry.day) > WINDOW_DAYS) change.day = line.day;
    if (change.direction && entry.type !== "transaction") {
      return refuse(
        "A transfer or card bill can't change direction here. Edit it on the Transactions page.",
      );
    }
    return { ok: true, change };
  }

  if (action === "split") {
    if (entry.type !== "transaction") {
      return refuse("A transfer or card bill can't be split.");
    }
    if (lines.length < 2) {
      return refuse("Choose at least two bank lines to split this entry.");
    }
  }
  if (lines.some((line) => line.direction !== entry.direction)) {
    return refuse("Those bank lines go the other way.");
  }
  if (lines.some((line) => apart(line.day, entry.day) > WINDOW_DAYS)) {
    return refuse(
      `Those bank lines are more than ${WINDOW_DAYS} days from this entry.`,
    );
  }
  if (lines.reduce((sum, line) => sum + line.amount, 0) !== entry.amount) {
    return refuse("Those bank lines don't add up to this entry.");
  }
  return { ok: true, change: {} };
}

/**
 * The sets of 2 to 6 lines that add up to `total`, `most` of them at most;
 * null when there are too many lines to try them all.
 */
export function sumsTo(
  total: number,
  lines: FixLine[],
  most: number,
): FixLine[][] | null {
  const sorted = lines
    .filter((line) => line.amount < total)
    .sort((a, b) => b.amount - a.amount);
  const found: FixLine[][] = [];
  let tries = 0;
  const search = (from: number, left: number, picked: FixLine[]): void => {
    if (left === 0) {
      found.push(picked);
      return;
    }
    if (picked.length === SUGGEST_LINES_MAX) return;
    for (let i = from; i < sorted.length; i++) {
      if (found.length >= most || ++tries > SUGGEST_TRIES) return;
      if (sorted[i].amount <= left) {
        search(i + 1, left - sorted[i].amount, [...picked, sorted[i]]);
      }
    }
  };
  search(0, total, []);
  return tries > SUGGEST_TRIES ? null : found;
}

/** The one set of lines that adds up to `total`; null when none or several. */
function onlySum(total: number, lines: FixLine[]): FixLine[] | null {
  const found = sumsTo(total, lines, 2);
  return found?.length === 1 ? found[0] : null;
}

/**
 * Whether two amounts look like one figure typed wrong: a digit changed, two
 * neighbours swapped, or a zero too many or too few. Round figures such as
 * 2,000 and 8,000 differ by one digit too, so both need three digits that say
 * something.
 */
export function looksMistyped(a: number, b: number): boolean {
  if (a === b) return false;
  const [x, y] = [String(a), String(b)];
  const telling = (digits: string) => digits.replace(/0+$/, "").length >= 3;
  if (!telling(x) || !telling(y)) return false;
  if (a * 10 === b || b * 10 === a || a * 100 === b || b * 100 === a) {
    return true;
  }
  if (x.length !== y.length) return false;
  const off = [...x].flatMap((digit, i) => (digit === y[i] ? [] : [i]));
  return (
    off.length === 1 ||
    (off.length === 2 &&
      off[1] === off[0] + 1 &&
      x[off[0]] === y[off[1]] &&
      x[off[1]] === y[off[0]])
  );
}

/** Whether one mistake in the entry would explain this line. */
function nearMiss(entry: FixEntry, line: FixLine): boolean {
  const days = apart(line.day, entry.day);
  const sameSide = line.direction === entry.direction;
  if (line.amount === entry.amount) {
    return sameSide
      ? days > WINDOW_DAYS && days <= SUGGEST_DAYS_MAX
      : days <= WINDOW_DAYS;
  }
  return (
    sameSide && days <= WINDOW_DAYS && looksMistyped(line.amount, entry.amount)
  );
}

function suggestOne(entry: FixEntry, lines: FixLine[]): FixSuggestion | null {
  const near = lines.filter(
    (line) =>
      line.direction === entry.direction &&
      apart(line.day, entry.day) <= WINDOW_DAYS,
  );
  const several = onlySum(entry.amount, near);
  const single = lines.filter((line) => nearMiss(entry, line));
  // Two ways to explain it is a question for the owner, not a suggestion.
  if (several && single.length > 0) return null;
  const picked = several ?? (single.length === 1 ? single : null);
  if (!picked) return null;
  // In printed order.
  const chosen = lines.filter((line) => picked.includes(line));
  const plans = (["link", "split", "correct"] as const).flatMap((action) => {
    const plan = planFix(action, entry, chosen);
    return plan.ok ? [{ action, change: plan.change }] : [];
  });
  if (plans.length === 0) return null;
  return {
    lineIds: chosen.map((line) => line.id),
    actions: plans.map((plan) => plan.action),
    change: plans[0].change,
  };
}

/**
 * The fix that plainly explains each entry, by its id. A dismissed line isn't
 * suggested again, and lines that would explain two entries explain neither.
 */
export function suggestFixes(
  entries: FixEntry[],
  lines: FixLine[],
): Map<string, FixSuggestion> {
  const usable = lines.filter(
    (line) => isFixLine(line) && line.outcome !== "dismissed",
  );
  const found = entries.flatMap((entry) => {
    const suggestion = suggestOne(entry, usable);
    return suggestion ? [{ id: entry.id, suggestion }] : [];
  });
  const wanted = new Map<string, number>();
  for (const { suggestion } of found) {
    for (const id of suggestion.lineIds) {
      wanted.set(id, (wanted.get(id) ?? 0) + 1);
    }
  }
  return new Map(
    found
      .filter(({ suggestion }) =>
        suggestion.lineIds.every((id) => wanted.get(id) === 1),
      )
      .map(({ id, suggestion }) => [id, suggestion]),
  );
}
