/**
 * Which column a row's amount stands in: debit, credit, or unknown. Decided
 * from every row of the table at once, since how near a figure ends to a
 * heading says nothing when headings and figures are aligned differently.
 * Unknown neither contradicts a direction nor proves one.
 */

import type { Columns, Direction, Figure } from "./statement-figures";

export type ColumnRow = {
  amount: Figure;
  balance: Figure | null;
  columns: Columns | null;
  /** The direction the running balances alone prove, if they do. */
  proven: Direction | null;
};

type Headings = NonNullable<Columns["headings"]>;
type Span = { start: number; end: number };

/** Figures that overlap one another stand in one column, however aligned. */
function columnsFilled(figures: Figure[]): Span[] {
  const filled: Span[] = [];
  for (const { start, end } of [...figures].sort((a, b) => a.start - b.start)) {
    const last = filled.at(-1);
    if (last && start < last.end) last.end = Math.max(last.end, end);
    else filled.push({ start, end });
  }
  return filled;
}

/**
 * A figure's heading read both ways: as headings that start their column, and
 * as headings that end it. One of the two is right for any such layout.
 */
function readings({ end }: Figure, headings: Headings) {
  return [
    headings.findLast((h) => h.start < end)?.side,
    headings.find((h) => end <= h.end + 1)?.side,
  ];
}

/** The sides of the rows that share one set of headings. */
function sidesUnder(rows: ColumnRow[], headings: Headings) {
  const filled = columnsFilled(
    rows.flatMap((r) => [r.amount, ...(r.balance ? [r.balance] : [])]),
  );
  const at = (figure: Figure) =>
    filled.findIndex((c) => figure.start >= c.start && figure.end <= c.end);

  // With every heading's column filled, they go in order.
  let inOrder =
    filled.length === headings.length &&
    rows.every(
      (r) =>
        (!r.balance || headings[at(r.balance)].side === "balance") &&
        headings[at(r.amount)].side !== "balance" &&
        readings(r.amount, headings).includes(headings[at(r.amount)].side),
    );

  const learned = new Map<number, Direction | null>();
  for (const { amount, proven } of rows) {
    if (!proven) continue;
    const column = at(amount);
    const before = learned.get(column);
    learned.set(
      column,
      before === undefined || before === proven ? proven : null,
    );
  }
  // Proven rows that disagree with the order mean it is not to be trusted.
  for (const [column, side] of learned) {
    if (side !== headings[column]?.side) inOrder = false;
  }
  const taken = new Set(learned.values());

  return (amount: Figure): Direction | null => {
    const column = at(amount);
    const known = learned.get(column);
    if (known !== undefined) return known;
    let side: string | undefined;
    if (inOrder) {
      side = headings[column].side;
    } else if (filled.length < headings.length) {
      const [starting, ending] = readings(amount, headings);
      side = starting === ending ? starting : undefined;
    }
    return (side === "debit" || side === "credit") && !taken.has(side)
      ? side
      : null;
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
