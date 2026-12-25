/**
 * Which column a row's amount stands in: debit, credit, or unknown. A PDF's
 * text keeps only some positions: a figure with paise ends where it is printed,
 * anything else starts where it is printed and is cut short. So nothing is
 * read from how figures group or overlap, only from where one ends against the
 * headings and against rows already proven. Unknown neither contradicts a
 * direction nor proves one.
 */

import type { Columns, Direction, Figure } from "./statement-figures";

export type ColumnRow = {
  amount: Figure;
  columns: Columns | null;
  /** The direction the running balances alone prove, if they do. */
  proven: Direction | null;
};

type Headings = NonNullable<Columns["headings"]>;

/**
 * The column the headings alone put a figure in. A column lies wholly before
 * the next one's heading starts, so a figure ending past that start is not in
 * it, and one ending within the first heading is not in a later column.
 */
function headedSide({ end }: Figure, headings: Headings): Direction | null {
  const sides = headings.filter((h) => h.side !== "balance");
  const [first, second] = sides;
  const after = headings[headings.indexOf(second) + 1];
  if (end > second.start && !(after && end > after.start)) {
    return second.side as Direction;
  }
  // A heading close behind other text may have been pushed along.
  if (first.spaced && end > first.start && end <= first.end + 1) {
    return first.side as Direction;
  }
  return null;
}

/** The sides of the rows that share one set of headings. */
function sidesUnder(rows: ColumnRow[], headings: Headings) {
  // Rows that end at the very same character stand in one column.
  const learned = new Map<number, Direction | null>();
  for (const { amount, proven } of rows) {
    if (!proven || !amount.spaced) continue;
    const before = learned.get(amount.end);
    learned.set(
      amount.end,
      before === undefined || before === proven ? proven : null,
    );
  }

  return (amount: Figure): Direction | null => {
    // Close behind other text, a figure may be pushed along, or be part of
    // one run with it, where its place is only a count of characters.
    if (!amount.spaced) return null;
    const headed = headedSide(amount, headings);
    const known = learned.get(amount.end);
    if (known === undefined) return headed;
    return headed && headed !== known ? null : known;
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
