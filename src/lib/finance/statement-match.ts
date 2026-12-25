/**
 * Which recorded transaction each statement line is.
 *
 * A "missing" line is later added to the books, so calling a recorded payment
 * missing counts it twice, and matching a missing one hides it. Nothing is
 * guessed: whatever the passes below cannot settle is left to the owner. These
 * rules are pure; the database side is `statement-importer.ts`.
 */

import { addDays, daysBetween } from "./cycle";
import type { StatementLine } from "./statement-types";

/** How far apart a line and a row can be and still be one payment. */
const WINDOW_DAYS = 3;
/** A foreign charge may differ from its rupee line by 1 part in this: 5%. */
const FOREIGN_PARTS = 20;
/** Shorter references are too common to tell two payments apart. */
const MIN_REFERENCE = 6;
/** Hidden from the AI, or starred out by the bank: not the whole number. */
const MASKED = /\[hidden\]|[*\u2022]|x{4,}/;

/** A transaction as the comparison needs it. */
export type BookRow = {
  id: string;
  accountId: string | null;
  settledAccountId: string | null;
  direction: "debit" | "credit";
  /** Minor units of `currency`. */
  amount: number;
  currency: string;
  originalCurrency: string | null;
  /** `YYYY-MM-DD`. */
  day: string;
  reference: string | null;
  status: string;
  balanceCheck: boolean;
  mergedInto: string | null;
};

export type LineMatch = {
  position: number;
  outcome: "matched" | "missing" | "unclear" | "before_tracking";
  transactionId: string | null;
  /** The rows the line could be, when unclear. */
  candidates: string[];
};

type Side = StatementLine["direction"];

/**
 * One side of a row as this statement would print it. A transfer between two
 * pooled cards has two, and each can be a different line.
 */
type Leg = {
  row: BookRow;
  side: Side;
  reference: string | null;
  /** Matched, or named by an unclear line: not offered again. */
  taken: boolean;
  /** Named by an unclear line, so which line it is stays open. */
  held: boolean;
};

type Entry = { line: StatementLine; reference: string | null };

/** The reference as compared, or null when it cannot identify a payment. */
function usableReference(reference: string | null): string | null {
  const text = (reference ?? "").replace(/\s+/g, "").toLowerCase();
  if (text.length < MIN_REFERENCE || /^(.)\1*$/.test(text)) return null;
  return MASKED.test(text) ? null : text;
}

/** One holds the other: banks print "UPI/612345678901/PAY". */
function sameReference(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && (a.includes(b) || b.includes(a));
}

/** Two usable references that differ are two payments. */
function differentPayments(a: string | null, b: string | null): boolean {
  return a !== null && b !== null && !sameReference(a, b);
}

/** An amount in another currency says nothing about the rupee line. */
function sameAmount(line: StatementLine, row: BookRow): boolean {
  return row.currency === "INR" && row.amount === line.amount;
}

function daysApart(entry: Entry, leg: Leg): number {
  return Math.abs(daysBetween(entry.line.day, leg.row.day));
}

/** A charge made abroad, whose rupee figure the books may only estimate. */
function couldBeForeign(entry: Entry, leg: Leg): boolean {
  const { row } = leg;
  if (row.currency === "INR" && row.originalCurrency === null) return false;
  if (daysApart(entry, leg) > WINDOW_DAYS) return false;
  if (row.currency !== "INR") return true;
  const gap = Math.abs(row.amount - entry.line.amount);
  return gap * FOREIGN_PARTS <= entry.line.amount;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
const byRow = (a: BookRow, b: BookRow) =>
  byText(a.day, b.day) || byText(a.id, b.id);
const byLine = (a: Entry, b: Entry) =>
  byText(a.line.day, b.line.day) || a.line.position - b.line.position;

/** The legs of the rows that are on these accounts. */
function legsOf(row: BookRow, accounts: ReadonlySet<string>): Leg[] {
  if (row.balanceCheck || row.mergedInto !== null) return [];
  const reference = usableReference(row.reference);
  const leg = (side: Side): Leg => ({
    row,
    side,
    reference,
    taken: false,
    held: false,
  });
  const paid = row.accountId !== null && accounts.has(row.accountId);
  if (row.settledAccountId !== null && accounts.has(row.settledAccountId)) {
    return paid ? [leg("debit"), leg("credit")] : [leg("credit")];
  }
  return paid ? [leg(row.direction)] : [];
}

export function matchStatement(input: {
  lines: StatementLine[];
  rows: BookRow[];
  accountIds: string[];
  /** `YYYY-MM-DD`: earlier lines are in the account's opening balance. */
  trackedSince: string;
  period: { start: string; end: string };
}): {
  lines: LineMatch[];
  booksOnly: { id: string; mayBeNext: boolean }[];
  balanceCheckInPeriod: boolean;
} {
  const { rows, trackedSince, period } = input;
  const accounts = new Set(input.accountIds);
  const legs = rows.flatMap((row) => legsOf(row, accounts));
  const entries: Entry[] = input.lines
    .map((line) => ({ line, reference: usableReference(line.reference) }))
    .sort(byLine);

  const results = new Map<number, LineMatch>();
  const waiting = () => entries.filter((e) => !results.has(e.line.position));

  const settle = (
    entry: Entry,
    outcome: LineMatch["outcome"],
    transactionId: string | null = null,
    candidates: string[] = [],
  ) => {
    const { position } = entry.line;
    results.set(position, { position, outcome, transactionId, candidates });
  };
  const match = (entry: Entry, leg: Leg) => {
    leg.taken = true;
    settle(entry, "matched", leg.row.id);
  };
  const unclear = (group: Entry[], choices: Leg[]) => {
    for (const leg of choices) {
      leg.taken = true;
      leg.held = true;
    }
    const named = choices.map((leg) => leg.row).sort(byRow);
    const candidates = [...new Set(named.map((row) => row.id))];
    for (const entry of group) {
      settle(entry, "unclear", null, [...candidates]);
    }
  };

  const free = (tier: Leg[]) => tier.filter((leg) => !leg.taken);

  /** The legs of `open` each waiting line could be, by `fits`. */
  const reach = (open: Leg[], fits: (entry: Entry, leg: Leg) => boolean) => {
    const found = new Map<Entry, Leg[]>();
    for (const entry of waiting()) {
      const mine = open.filter(
        (leg) => leg.side === entry.line.direction && fits(entry, leg),
      );
      if (mine.length > 0) found.set(entry, mine);
    }
    return found;
  };

  /** Pass 1: a reference that fits one line and one row, on any day. */
  const byReference = (tier: Leg[]) => {
    const found = reach(
      free(tier),
      (entry, leg) =>
        sameReference(entry.reference, leg.reference) &&
        sameAmount(entry.line, leg.row),
    );
    const claims = new Map<Leg, number>();
    for (const mine of found.values()) {
      for (const leg of mine) claims.set(leg, (claims.get(leg) ?? 0) + 1);
    }
    for (const [entry, [leg, ...others]] of found) {
      if (leg && others.length === 0 && claims.get(leg) === 1) {
        match(entry, leg);
      }
    }
  };

  /**
   * Passes 2 and 3: lines and rows that can reach each other form a group.
   * Equal counts pair in date order; anything else is the owner's call.
   */
  const byDay = (tier: Leg[], window: number) => {
    const found = reach(
      free(tier),
      (entry, leg) =>
        sameAmount(entry.line, leg.row) &&
        daysApart(entry, leg) <= window &&
        !differentPayments(entry.reference, leg.reference),
    );
    const reachedBy = new Map<Leg, Entry[]>();
    for (const [entry, mine] of found) {
      for (const leg of mine) {
        const claimants = reachedBy.get(leg);
        if (claimants) claimants.push(entry);
        else reachedBy.set(leg, [entry]);
      }
    }
    const seen = new Set<Entry>();
    for (const first of found.keys()) {
      if (seen.has(first)) continue;
      seen.add(first);
      const group = [first];
      const choices = new Set<Leg>();
      // `group` grows while it is walked, until nothing new is reachable.
      for (const entry of group) {
        for (const leg of found.get(entry) ?? []) {
          if (choices.has(leg)) continue;
          choices.add(leg);
          for (const other of reachedBy.get(leg) ?? []) {
            if (seen.has(other)) continue;
            seen.add(other);
            group.push(other);
          }
        }
      }
      group.sort(byLine);
      const ordered = [...choices].sort((a, b) => byRow(a.row, b.row));
      const pairs = group.flatMap((entry, i) => {
        const leg = ordered[i];
        return leg && found.get(entry)?.includes(leg) ? [{ entry, leg }] : [];
      });
      if (group.length === ordered.length && pairs.length === group.length) {
        for (const { entry, leg } of pairs) match(entry, leg);
      } else {
        unclear(group, ordered);
      }
    }
  };

  // Rows the owner ignored are tried only once the live ones are used up.
  for (const ignored of [false, true]) {
    const tier = legs.filter(
      (leg) => (leg.row.status === "ignored") === ignored,
    );
    byReference(tier);
    byDay(tier, 0);
    byDay(tier, WINDOW_DAYS);
  }

  // A group with more rows than lines leaves a payment over, and it may be a
  // line outside the group.
  const spare = reach(
    legs.filter((leg) => leg.held && leg.row.status !== "ignored"),
    (entry, leg) =>
      sameAmount(entry.line, leg.row) &&
      daysApart(entry, leg) <= WINDOW_DAYS &&
      !differentPayments(entry.reference, leg.reference),
  );
  for (const [entry, choices] of spare) unclear([entry], choices);

  // What is left may still be recorded: a foreign charge at another rate, or a
  // reference on several rows that are all too far off to pair by day. Lines
  // are looked at together, so two can name the same row.
  const doubtful = reach(
    free(legs),
    (entry, leg) =>
      couldBeForeign(entry, leg) ||
      (sameReference(entry.reference, leg.reference) &&
        (leg.row.currency !== "INR" || leg.row.amount === entry.line.amount)),
  );
  for (const [entry, choices] of doubtful) unclear([entry], choices);

  for (const entry of waiting()) {
    settle(
      entry,
      entry.line.day < trackedSince ? "before_tracking" : "missing",
    );
  }

  const inPeriod = (row: BookRow) =>
    row.day >= period.start && row.day <= period.end;
  const lastDays = addDays(period.end, 1 - WINDOW_DAYS);
  const taken = new Set(legs.filter((l) => l.taken).map((l) => l.row.id));
  const booksOnly = rows
    .filter(
      (row) =>
        row.status === "confirmed" &&
        inPeriod(row) &&
        !taken.has(row.id) &&
        legsOf(row, accounts).length > 0,
    )
    .sort(byRow)
    .map((row) => ({ id: row.id, mayBeNext: row.day >= lastDays }));

  return {
    lines: [...results.values()].sort((a, b) => a.position - b.position),
    booksOnly,
    balanceCheckInPeriod: rows.some(
      (row) =>
        row.balanceCheck &&
        row.status !== "ignored" &&
        inPeriod(row) &&
        [row.accountId, row.settledAccountId].some(
          (id) => id !== null && accounts.has(id),
        ),
    ),
  };
}
