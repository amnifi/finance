/**
 * Which recorded transactions a statement's lines may take, and the comparison
 * that keeps to it. Pure; the database side is `statement-importer.ts`.
 *
 * A transaction is taken a side at a time: a transfer between two cards on one
 * bill is a line on each. Book rows are never narrowed and kept that way: what
 * is taken is a list of claims and other statements' holds, and `openSides`
 * answers from the whole row every time. A row is cut to its open sides only
 * on its way into `matchStatement`.
 */

import {
  type BookRow,
  type LineMatch,
  matchStatement,
} from "./statement-match";
import type { StatementLine } from "./statement-types";

type Direction = StatementLine["direction"];

/** A side this statement has taken: a kept line's, or one given in this run. */
export type Claim = { transactionId: string; direction: Direction };

/** A side another statement's line holds. */
export type Holder = Claim & {
  lineId: string;
  /** The holding statement's account. */
  accountId: string | null;
  /** The day printed on the line holding it. */
  day: string;
};

type Legs = { accountId: string | null; settledAccountId: string | null };

/** The sides of a row that these accounts' statement would print. */
export function sidesOf(
  accountIds: string[],
  row: Legs & { direction: Direction },
): Direction[] {
  const paid = row.accountId !== null && accountIds.includes(row.accountId);
  const settled =
    row.settledAccountId !== null && accountIds.includes(row.settledAccountId);
  if (settled) return paid ? ["debit", "credit"] : ["credit"];
  return paid ? [row.direction] : [];
}

/** Whether a row is a line on each side for these accounts. */
export function bothSides(accountIds: string[], row: Legs): boolean {
  return (
    row.accountId !== null &&
    accountIds.includes(row.accountId) &&
    row.settledAccountId !== null &&
    accountIds.includes(row.settledAccountId)
  );
}

/** The account the side of a row that reads as `direction` is on. */
function cardOf(
  accountIds: string[],
  row: Legs,
  direction: Direction,
): string | null {
  return direction === "credit" &&
    row.settledAccountId !== null &&
    accountIds.includes(row.settledAccountId)
    ? row.settledAccountId
    : row.accountId;
}

/**
 * Whether a line may take a row that other statements hold (`holds`, this
 * row's only). A transfer between pooled cards is a line on each side, held
 * apart.
 *
 * Overlapping statements of one account print the same line, so their row is
 * free to a line of that same day and to no other. Cards sharing a limit may
 * each have a statement: a row belongs to the statement of the card it is on.
 * Another card's statement keeps a row on its own card, and gives up a row on
 * this one: `release` are those lines, for `releaseLines`.
 */
export function holdOn(input: {
  row: Legs;
  holds: Holder[];
  line: { day: string; direction: Direction };
  statementAccountId: string;
  accountIds: string[];
}): { taken: boolean; release: string[] } {
  const { row, line, statementAccountId, accountIds } = input;
  const holds = bothSides(accountIds, row)
    ? input.holds.filter((h) => h.direction === line.direction)
    : input.holds;
  const overlap = holds.filter((h) => h.accountId === statementAccountId);
  const sibling = holds.filter((h) => h.accountId !== statementAccountId);
  const mine = cardOf(accountIds, row, line.direction) === statementAccountId;
  const taken =
    (overlap.length > 0 && !overlap.some((h) => h.day === line.day)) ||
    (sibling.length > 0 && !mine);
  return { taken, release: taken ? [] : sibling.map((h) => h.lineId) };
}

/**
 * The sides of a row that a line of `day` may take now; a null day asks what
 * any line may. `shared` marks a side an overlapping statement holds, open
 * only because it printed the same day.
 */
export function openSides(input: {
  row: Legs & { id: string; direction: Direction };
  day: string | null;
  claims: Claim[];
  holds: Holder[];
  statementAccountId: string;
  accountIds: string[];
}): { side: Direction; shared: boolean }[] {
  const { row, statementAccountId, accountIds } = input;
  const two = bothSides(accountIds, row);
  const claims = input.claims.filter((c) => c.transactionId === row.id);
  const holds = input.holds.filter((h) => h.transactionId === row.id);
  return sidesOf(accountIds, row).flatMap((side) => {
    // A row with one side is taken whole, however its claim reads.
    const claimed = claims.some((c) => !two || c.direction === side);
    const { taken } = holdOn({
      row,
      holds,
      line: { day: input.day ?? "", direction: side },
      statementAccountId,
      accountIds,
    });
    if (claimed || taken) return [];
    const shared = holds.some(
      (h) =>
        h.accountId === statementAccountId && (!two || h.direction === side),
    );
    return [{ side, shared }];
  });
}

/**
 * Compares lines with the books, keeping to `openSides`. `claims` are the
 * sides this statement's other lines have. Rows an overlapping statement holds
 * are offered to the lines of their own day first, so a free neighbour isn't
 * taken instead.
 */
export function compare(
  target: {
    accountId: string;
    accountIds: string[];
    trackedSince: string;
    period: { start: string; end: string };
  },
  lines: StatementLine[],
  rows: BookRow[],
  holds: Holder[],
  claims: Claim[],
) {
  const early = new Map<number, LineMatch>();
  /** The claims so far, those of this run included. */
  const claimed = (): Claim[] => [
    ...claims,
    ...lines.flatMap(({ position, direction }) => {
      const found = early.get(position);
      return found?.outcome === "matched" && found.transactionId
        ? [{ transactionId: found.transactionId, direction }]
        : [];
    }),
  ];

  /**
   * The rows for one pass, each cut from the whole row to the sides it offers:
   * `shared` are those held by a line of `day`, `free` those nothing holds,
   * and `both` adds to the shared ones the free rows of that day.
   */
  const offered = (day: string | null, which: "shared" | "both" | "free") => {
    const taken = claimed();
    return rows.flatMap((row) => {
      const sides = openSides({
        row,
        day,
        claims: taken,
        holds,
        statementAccountId: target.accountId,
        accountIds: target.accountIds,
      }).filter((s) =>
        s.shared
          ? which !== "free"
          : which === "free" || (which === "both" && row.day === day),
      );
      if (sides.length === 0) return [];
      // A shared row is dated as the line holding it.
      const dated = day && sides.some((s) => s.shared) ? { ...row, day } : row;
      if (!bothSides(target.accountIds, row) || sides.length > 1)
        return [dated];
      return sides[0].side === "debit"
        ? [{ ...dated, settledAccountId: null }]
        : [{ ...dated, accountId: null }];
    });
  };

  const match = (some: StatementLine[], among: BookRow[]) =>
    matchStatement({
      lines: some,
      rows: among,
      accountIds: target.accountIds,
      trackedSince: target.trackedSince,
      period: target.period,
    });

  // A line naming by reference a free row that can be it goes to that row, on
  // whatever day. It can be it only with its side free, and its amount unless
  // the row is in another currency; otherwise the held rows stay on offer.
  const free = offered(null, "free");
  const sameDay = lines.filter(
    (line) =>
      !(
        line.reference &&
        free.some(
          (row) =>
            row.reference === line.reference &&
            (row.currency !== "INR" || row.amount === line.amount) &&
            sidesOf(target.accountIds, row).includes(line.direction),
        )
      ),
  );
  for (const day of new Set(sameDay.map((line) => line.day))) {
    if (offered(day, "shared").length === 0) continue;
    let waiting = sameDay.filter((line) => line.day === day);
    // The held rows alone, then with the day's free rows for any lines left
    // in doubt: two lines, one held row and one free, are one each.
    for (const which of ["shared", "both"] as const) {
      const found = match(waiting, offered(day, which)).lines;
      for (const line of found) {
        if (line.outcome === "matched" || line.outcome === "unclear") {
          early.set(line.position, line);
        }
      }
      const doubtful = new Set(
        found.flatMap((l) => (l.outcome === "unclear" ? [l.position] : [])),
      );
      waiting = waiting.filter((line) => doubtful.has(line.position));
      if (waiting.length === 0) break;
    }
  }

  const result = match(
    lines.filter((line) => !early.has(line.position)),
    offered(null, "free"),
  );
  const found = new Map(
    [...result.lines, ...early.values()].map((line) => [line.position, line]),
  );
  // Rows a line was given or asks about are accounted for.
  const spoken = new Set(
    [...early.values()].flatMap((line) => [
      ...line.candidates,
      ...(line.transactionId ? [line.transactionId] : []),
    ]),
  );
  return {
    ...result,
    lines: found,
    booksOnly: result.booksOnly.filter((row) => !spoken.has(row.id)),
  };
}
