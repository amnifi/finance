/**
 * Which column a row's amount stands in: debit, credit, or unknown. A PDF's
 * text keeps only some positions: a figure with paise ends where it is printed,
 * anything else starts where it is printed, and neither's other edge is to be
 * relied on. So nothing is read from how figures group or overlap, only from
 * where that exact edge stands against the headings and against rows already
 * proven. Unknown neither contradicts a direction nor proves one.
 */

import type { Columns, Direction, Figure } from "./statement-figures";

export type ColumnRow = {
  amount: Figure;
  columns: Columns | null;
  /** The direction the running balances alone prove, if they do. */
  proven: Direction | null;
};

type Headings = NonNullable<Columns["headings"]>;

/** The edge of a figure that is where it is printed. */
const edge = ({ start, end, byEnd }: Figure) => (byEnd ? end : start);

/**
 * How far past the first heading's start a figure is still surely under it:
 * the letters of "Debit". A heading's characters overstate its width in small
 * print, but that word and an amount with paise span more than this from 5pt.
 */
const FIRST_REACH = 5;

/**
 * The column the headings alone put a figure in. A column lies wholly before
 * the next one's heading starts, so a figure reaching past that start is not in
 * it. One with paise, whose end is exact, ending barely past the first
 * heading's start is not in a later column.
 */
function headedSide(figure: Figure, headings: Headings): Direction | null {
  const sides = headings.filter((h) => h.side !== "balance");
  const [first, second] = sides;
  const after = headings[headings.indexOf(second) + 1];
  const at = edge(figure);
  if (at > second.start && !(after && at > after.start)) {
    return second.side as Direction;
  }
  // A heading close behind other text may have been pushed along.
  const { end, paise } = figure;
  const near = end > first.start && end <= first.start + FIRST_REACH;
  if (paise && first.spaced && near) {
    return first.side as Direction;
  }
  return null;
}

/**
 * Whether two figures surely stand in one column: the same exact edge. Figures
 * placed by their left edge may also share a cut end, as a right-aligned column
 * does, but only when their lengths are close: a long one in small print
 * overruns far enough to meet a short one in the next column.
 */
function sameColumn(a: Figure, b: Figure): boolean {
  if (a.byEnd !== b.byEnd) return false;
  if (edge(a) === edge(b)) return true;
  const [short, long] = [a.end - a.start, b.end - b.start].sort(
    (x, y) => x - y,
  );
  return !a.byEnd && a.end === b.end && short * 2 > long;
}

/** The sides of the rows that share one set of headings. */
function sidesUnder(rows: ColumnRow[], headings: Headings) {
  const proven = rows.filter((r) => r.proven && r.amount.spaced);

  return (amount: Figure): Direction | null => {
    // Close behind other text, a figure may be pushed along, or be part of
    // one run with it, where its place is only a count of characters.
    if (!amount.spaced) return null;
    const headed = headedSide(amount, headings);
    const [known, other] = new Set(
      proven.flatMap((r) =>
        sameColumn(r.amount, amount) && r.proven ? [r.proven] : [],
      ),
    );
    if (known === undefined) return headed;
    return other || (headed && headed !== known) ? null : known;
  };
}

/** Each row's column, in the order given. */
export function columnSides(rows: ColumnRow[]): (Direction | null)[] {
  const layouts = Map.groupBy(rows, (r) => JSON.stringify(r.columns?.headings));
  const sides = new Map<ColumnRow, Direction | null>();
  for (const group of layouts.values()) {
    const headings = group[0].columns?.headings;
    if (!headings) continue;
    const side = sidesUnder(group, headings);
    for (const row of group) sides.set(row, side(row.amount));
  }
  return rows.map((r) => sides.get(r) ?? null);
}
