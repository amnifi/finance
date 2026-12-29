/**
 * What the rules leave open on a statement, each with every answer the figures
 * allow. The AI only picks among these, and the page looks its pick up here
 * again before showing it, so nothing it says can add a line or an amount.
 * Pure.
 */

import { daysBetween } from "./cycle";
import {
  asFixLine,
  type FixEntry,
  type FixLine,
  isFixLine,
  looksMistyped,
  planFix,
  SUGGEST_DAYS_MAX,
  sumsTo,
} from "./statement-fix";
import { WINDOW_DAYS } from "./statement-match";
import type {
  BooksOnlyEntry,
  StatementDetail,
  StatementLineView,
  StatementTransaction,
} from "./statement-queries";

export type Option =
  /** The entry is these bank lines, matched, split or corrected. */
  | { key: string; kind: "lines"; lines: StatementLineView[] }
  /** The entry is a second copy of this one, which a line already has. */
  | { key: string; kind: "copy"; transaction: StatementTransaction }
  /** The line is this entry. */
  | { key: string; kind: "match"; transaction: StatementTransaction };

export type Leftover =
  | { id: string; kind: "entry"; entry: BooksOnlyEntry; options: Option[] }
  | { id: string; kind: "line"; line: StatementLineView; options: Option[] };

/** The AI's pick for one leftover, by the option's key. */
export type AiPick = { id: string; option: string; reason: string };

/** Answers offered for one leftover: more would be guessing. */
const OPTIONS_MAX = 10;

/** Whether one mistake, or a price that changed a little, fits this line. */
function couldBe(entry: FixEntry, line: FixLine): boolean {
  const days = Math.abs(daysBetween(line.day, entry.day));
  if (days > SUGGEST_DAYS_MAX) return false;
  if (line.amount === entry.amount) {
    return line.direction === entry.direction || days <= WINDOW_DAYS;
  }
  const near =
    line.amount <= entry.amount * 2 && entry.amount <= line.amount * 2;
  return (
    line.direction === entry.direction &&
    days <= WINDOW_DAYS &&
    (near || looksMistyped(line.amount, entry.amount))
  );
}

/**
 * Confirmed entries a bank line already has that this one could be a second
 * copy of. Only a hint: two real payments can look the same.
 */
export function copiesOf(
  entry: StatementTransaction,
  lines: Pick<StatementLineView, "transaction">[],
): StatementTransaction[] {
  return lines.flatMap(({ transaction }) =>
    transaction &&
    transaction.id !== entry.id &&
    transaction.status === "confirmed" &&
    transaction.currency === entry.currency &&
    transaction.amount === entry.amount &&
    transaction.direction === entry.direction &&
    Math.abs(daysBetween(transaction.day, entry.day)) <= WINDOW_DAYS
      ? [transaction]
      : [],
  );
}

function entryOptions(
  entry: BooksOnlyEntry,
  lines: StatementLineView[],
  free: StatementLineView[],
): Option[] {
  const usable = free.map(asFixLine);
  const near = usable.filter(
    (line) =>
      line.direction === entry.direction &&
      Math.abs(daysBetween(line.day, entry.day)) <= WINDOW_DAYS,
  );
  const sums = (sumsTo(entry.amount, near, OPTIONS_MAX + 1) ?? []).filter(
    (some) => planFix("link", entry, some).ok,
  );
  const singles = usable
    .filter(
      (line) => couldBe(entry, line) && planFix("correct", entry, [line]).ok,
    )
    .sort(
      (a, b) =>
        Math.abs(a.amount - entry.amount) - Math.abs(b.amount - entry.amount),
    );
  const sets = [...sums, ...singles.map((line) => [line])].map((some) => {
    // In printed order, so a set has one key.
    const chosen = free.filter((line) => some.some((s) => s.id === line.id));
    return {
      key: `lines:${chosen.map((line) => line.id).join(",")}`,
      kind: "lines" as const,
      lines: chosen,
    };
  });
  const copies = copiesOf(entry, lines).map((transaction) => ({
    key: `copy:${transaction.id}`,
    kind: "copy" as const,
    transaction,
  }));
  return [...copies, ...sets].slice(0, OPTIONS_MAX);
}

export function leftoversOf({
  lines,
  booksOnly,
}: Pick<StatementDetail, "lines" | "booksOnly">): Leftover[] {
  // Lines a rule has a use for aren't offered twice.
  const spoken = new Set(
    booksOnly.flatMap((e) =>
      e.fuelPair ? [e.fuelPair.lineId] : (e.suggestion?.lineIds ?? []),
    ),
  );
  const free = lines.filter(
    (line) =>
      isFixLine(asFixLine(line)) &&
      line.outcome !== "dismissed" &&
      !spoken.has(line.id),
  );
  const entries = booksOnly
    .filter((entry) => !entry.suggestion && !entry.fuelPair)
    .map(
      (entry): Leftover => ({
        id: entry.id,
        kind: "entry",
        entry,
        options: entryOptions(entry, lines, free),
      }),
    );
  const unclear = lines
    .filter((line) => line.outcome === "unclear")
    .map(
      (line): Leftover => ({
        id: line.id,
        kind: "line",
        line,
        options: line.candidates.slice(0, OPTIONS_MAX).map((transaction) => ({
          key: `match:${transaction.id}`,
          kind: "match",
          transaction,
        })),
      }),
    );
  return [...entries, ...unclear].filter((left) => left.options.length > 0);
}

/** What an option takes: no two leftovers may take the same thing. */
const takes = (left: Leftover, option: Option): string[] =>
  option.kind === "lines"
    ? option.lines.map((line) => line.id)
    : option.kind === "match"
      ? [option.transaction.id, left.id]
      : [];

/**
 * The picks that still hold, by leftover. One that names something not on
 * offer is dropped, and so are picks that want the same line or entry.
 */
export function heldPicks(
  leftovers: Leftover[],
  picks: AiPick[],
): Map<string, { option: Option; reason: string }> {
  const found = leftovers.flatMap((left) => {
    const mine = picks.filter((pick) => pick.id === left.id);
    const option = left.options.find((o) => o.key === mine[0]?.option);
    return mine.length === 1 && option
      ? [{ left, option, reason: mine[0].reason }]
      : [];
  });
  const wanted = new Map<string, number>();
  for (const { left, option } of found) {
    for (const id of takes(left, option)) {
      wanted.set(id, (wanted.get(id) ?? 0) + 1);
    }
  }
  return new Map(
    found
      .filter(({ left, option }) =>
        takes(left, option).every((id) => wanted.get(id) === 1),
      )
      .map(({ left, option, reason }) => [left.id, { option, reason }]),
  );
}
