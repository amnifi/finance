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
export const WINDOW_DAYS = 3;
/** A foreign charge may differ from its rupee line by 1 part in this: 5%. */
const FOREIGN_PARTS = 20;
/** Shorter references are too common to tell two payments apart. */
const MIN_REFERENCE = 6;
/** Long enough to identify a payment wherever it is printed. */
const LONG_REFERENCE = 10;
/** Hidden from the AI, or starred out by the bank: not the whole number. */
const MASKED = /\[hidden\]|[*\u2022]|x{4,}|xx+\d|\dxx+/;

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

type Entry = {
  line: StatementLine;
  reference: string | null;
  /** The description as references are compared. */
  words: string;
};

const compact = (text: string) => text.replace(/\s+/g, "").toLowerCase();

/** The reference as compared, or null when it cannot identify a payment. */
function usableReference(reference: string | null): string | null {
  const text = compact(reference ?? "");
  if (text.length < MIN_REFERENCE || !/\d/.test(text)) return null;
  return /^(.)\1*$/.test(text) || MASKED.test(text) ? null : text;
}

/**
 * Whether `long` holds `short` as a reference of its own. A short one must
 * stand apart, give or take leading zeros, or it is chance digits in a number.
 */
function holds(long: string, short: string): boolean {
  if (long === short) return true;
  if (short.length >= LONG_REFERENCE) return long.includes(short);
  if (short.replace(/\D/g, "").length < MIN_REFERENCE) return false;
  for (
    let at = long.indexOf(short);
    at >= 0;
    at = long.indexOf(short, at + 1)
  ) {
    const before = long.slice(0, at).replace(/0+$/, "");
    const after = long.charAt(at + short.length);
    if (!/[a-z0-9]$/.test(before) && !/[a-z0-9]/.test(after)) return true;
  }
  return false;
}

/**
 * The length of the reference a line and a row share, 0 when they share none.
 * A statement may print the bank's own number as the reference and the one
 * the row recorded only in the description.
 */
function sharedReference(entry: Entry, leg: Leg): number {
  const theirs = leg.reference;
  if (theirs === null) return 0;
  if (theirs.length >= LONG_REFERENCE && entry.words.includes(theirs)) {
    return theirs.length;
  }
  const mine = entry.reference;
  if (mine === null) return 0;
  const [short, long] =
    mine.length < theirs.length ? [mine, theirs] : [theirs, mine];
  return holds(long, short) ? short.length : 0;
}

/** Usable references that differ: never paired by day. */
function differingReferences(entry: Entry, leg: Leg): boolean {
  return (
    entry.reference !== null &&
    leg.reference !== null &&
    sharedReference(entry, leg) === 0
  );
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

/**
 * Whether a row no line accounts for is in the period's last days, so it may
 * be on the next statement.
 */
export function mayBeNext(day: string, periodEnd: string): boolean {
  return day >= addDays(periodEnd, 1 - WINDOW_DAYS);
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
    .map((line) => ({
      line,
      reference: usableReference(line.reference),
      words: compact(line.description),
    }))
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
  const unclear = (
    group: Entry[],
    choices: Leg[],
    /** Which of the group's choices a line can be by itself. */
    could: (entry: Entry, leg: Leg) => boolean = () => true,
  ) => {
    for (const leg of choices) {
      leg.taken = true;
      leg.held = true;
    }
    for (const entry of group) {
      const named = choices
        .filter((leg) => could(entry, leg))
        .map((leg) => leg.row)
        .sort(byRow);
      settle(entry, "unclear", null, [...new Set(named.map((row) => row.id))]);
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
        sharedReference(entry, leg) > 0 && sameAmount(entry.line, leg.row),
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
        !differingReferences(entry, leg),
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
        unclear(
          group,
          ordered,
          (entry, leg) =>
            leg.side === entry.line.direction &&
            daysApart(entry, leg) <= WINDOW_DAYS,
        );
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

  // Whatever is left that may already be recorded is asked about, not added:
  // the same figure within the window, even under another reference or held by
  // an unclear line; a foreign charge at another rate; or the line's reference
  // on a free row. Lines are looked at together, so two can name one row.
  const doubtful = reach(
    legs.filter((leg) => !leg.taken || leg.held),
    (entry, leg) => {
      const amount = sameAmount(entry.line, leg.row);
      if (amount && daysApart(entry, leg) <= WINDOW_DAYS) return true;
      if (leg.held) return false;
      if (couldBeForeign(entry, leg)) return true;
      const shared = sharedReference(entry, leg);
      if (shared >= LONG_REFERENCE) return true;
      return shared > 0 && (amount || leg.row.currency !== "INR");
    },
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
    .map((row) => ({ id: row.id, mayBeNext: mayBeNext(row.day, period.end) }));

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
