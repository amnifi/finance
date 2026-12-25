/**
 * Whether a balance check already counts money that is now being recorded.
 *
 * A balance check books the gap between the books and the real balance as one
 * row, so it stands for everything missing at that moment. When one of those
 * things is recorded after all, the check has to give up the same amount, or
 * the money counts twice. The bank's statements say when: the check gives it
 * up only if that brings the books closer to the bank, and on no known day takes
 * them further away.
 *
 * Pure, and shared by the server and the statement's page. Accounts that hold
 * money only: a card or a loan has no balance checks.
 */

/** Minor units. `books` counts what is confirmed. */
export type CoverView = {
  /**
   * Each checked statement of the account: balances at the end of `end`.
   */
  statements: {
    start: string;
    end: string;
    books: number;
    bank: number;
  }[];
  /**
   * Every day the bank's balance is known, with the books less the bank, and
   * what the entries waiting on statement lines by then would add.
   */
  days: { day: string; off: number; waiting: number }[];
  checks: BalanceCheck[];
};

export type BalanceCheck = {
  id: string;
  /** The day it is dated, `YYYY-MM-DD` in India. */
  day: string;
  /** When it was recorded: what was in the books then, it doesn't cover. */
  madeAt: string;
  madeDay: string;
  /** Money found is positive, money missing negative. */
  amount: number;
};

export type BalanceMove = {
  /** What it does to the account's balance. */
  delta: number;
  day: string;
  /**
   * When the entry being changed or removed was recorded; null for one that
   * is new to the books.
   */
  recordedAt: string | null;
  /** It is an entry waiting on a statement line: part of `days`' `waiting`. */
  waiting?: boolean;
  /** For a new entry: when it was in the books before, and taken out again. */
  spells?: { from: string; to: string }[];
};

const closer = (off: number, by: number) => Math.abs(off - by) < Math.abs(off);

/**
 * The check that covers a move, if any, and how much of the move it covers:
 * exactly what the bank shows the check is out by, and never more than the
 * move. The check then changes by `-amount`.
 * `posted` says the view already has the move in it.
 */
export function coverOf(
  { statements, days, checks }: CoverView,
  move: BalanceMove,
  posted = false,
): { check: BalanceCheck; amount: number } | null {
  const { delta, day } = move;
  if (delta === 0) return null;
  const period = statements.find((s) => s.start <= day && day <= s.end);
  const absent = (check: BalanceCheck) =>
    check.madeDay > day &&
    (move.recordedAt === null
      ? !move.spells?.some((s) => s.from <= check.madeAt && check.madeAt < s.to)
      : move.recordedAt <= check.madeAt);

  // Two ways to see the books: as they are, and once every waiting entry is
  // confirmed. The second sees past others not settled yet, but it can't tell
  // whose money a check is out by, so it counts only for money from before.
  const added = (on: string) => (posted || day > on ? 0 : delta);
  const asIs = days.map((d) => ({ day: d.day, off: d.off + added(d.day) }));
  const settled = days.map((d) => ({
    day: d.day,
    off: d.off + d.waiting + (move.waiting ? 0 : added(d.day)),
  }));

  const proven = (
    check: BalanceCheck,
    known: { day: string; off: number }[],
  ) => {
    const own = known.find((point) => point.day === check.day);
    // With no bank balance for its day, only how it was made can tell.
    if (!own && !absent(check)) return 0;
    const amount = !own
      ? delta
      : delta < 0
        ? Math.min(0, Math.max(delta, own.off))
        : Math.max(0, Math.min(delta, own.off));
    // Changing a check moves the books on its own day and all later ones.
    const fits = known
      .filter((point) => point.day >= check.day)
      .every(({ day: on, off }) =>
        // At the period's end it has to help, not just do no harm.
        on === period?.end
          ? closer(off, amount)
          : Math.abs(off - amount) <= Math.abs(off),
      );
    return fits ? amount : 0;
  };
  // The first check made after the money moved took it in; failing that, the
  // last one before may be wrong by it.
  const later = checks
    .filter(absent)
    .sort((a, b) => a.madeAt.localeCompare(b.madeAt));
  const others = checks
    .filter((check) => !absent(check))
    .sort((a, b) => b.day.localeCompare(a.day));
  for (const check of [...later, ...others]) {
    const amount =
      proven(check, asIs) || (absent(check) ? proven(check, settled) : 0);
    if (amount !== 0) return { check, amount };
  }
  return null;
}
