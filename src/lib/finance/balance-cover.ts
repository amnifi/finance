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

/** Minor units. `off` and `books` count what is confirmed. */
export type CoverView = {
  /** Each checked statement of the account: balances at the end of `end`. */
  statements: { start: string; end: string; books: number; bank: number }[];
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
  /** Books less bank at the end of `day`; null when no statement tells. */
  off: number | null;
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
};

const closer = (off: number, by: number) => Math.abs(off - by) < Math.abs(off);

/**
 * The check that covers a move, if any; it then changes by `-move.delta`.
 * `posted` says the view already has the move in it.
 */
export function coverOf(
  { statements, checks }: CoverView,
  move: BalanceMove,
  posted = false,
): BalanceCheck | null {
  const { delta, day } = move;
  if (delta === 0) return null;
  const period = statements.find((s) => s.start <= day && day <= s.end);
  const after = (off: number, on: string) =>
    posted || day > on ? off : off + delta;
  const absent = (check: BalanceCheck) =>
    check.madeDay > day &&
    (move.recordedAt === null || move.recordedAt <= check.madeAt);

  // Every day the bank's balance is known, with the books' distance from it.
  const known = [
    ...statements.map((s) => ({ day: s.end, off: s.books - s.bank })),
    ...checks.flatMap(({ day: on, off }) =>
      off === null ? [] : [{ day: on, off }],
    ),
  ].map((point) => ({ ...point, off: after(point.off, point.day) }));

  const covers = (check: BalanceCheck) => {
    // Changing a check moves the books on its own day and all later ones.
    const moved = known.filter((point) => point.day >= check.day);
    if (moved.some(({ off }) => Math.abs(off - delta) > Math.abs(off))) {
      return false;
    }
    // Where it matters most it has to help, not just do no harm.
    const own = moved.filter(
      (point) => point.day === check.day || point.day === period?.end,
    );
    if (!own.every(({ off }) => closer(off, delta))) return false;
    // With no bank balance for its day, only how it was made can tell.
    return check.off !== null || absent(check);
  };
  // The first check made after the money moved took it in; failing that, the
  // last one before may be wrong by it.
  const later = checks
    .filter(absent)
    .sort((a, b) => a.madeAt.localeCompare(b.madeAt));
  const others = checks
    .filter((check) => !absent(check))
    .sort((a, b) => b.day.localeCompare(a.day));
  return [...later, ...others].find(covers) ?? null;
}
