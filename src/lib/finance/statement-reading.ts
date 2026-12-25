/**
 * What a refused statement did read, for its owner to see which line or
 * balance is wrong. Built only after the refusal: nothing here takes part in
 * accepting a statement, and a failure here leaves the refusal as it was.
 */

import { formatMoney } from "./model";
import {
  balanceFigures,
  daysIn,
  firstDay,
  isDated,
  type Kind,
  type Layout,
  layoutOf,
  type PrintedBalance,
  rowFigures,
  rowLines,
  signed,
} from "./statement-figures";
import {
  answered,
  dateOrders,
  isMoneyRow,
  movement,
  Refused,
  readRow,
  str,
} from "./statement-rows";
import type {
  StatementReading,
  StatementReadingBalance,
  StatementReadingLine,
} from "./statement-types";

const TEXT_MAX = 140;
const NOT_CHECKED = "Not checked: not every line was read.";

/** One question to the AI: the table lines it showed and the rows it gave. */
export type Asked = { numbers: number[]; rows: unknown[] };

/** `sound`: the row passed its own check, so its figures are the print's. */
type Item = StatementReadingLine & { at: number | null; sound: boolean };

/** Text a jsonb column takes: no control characters, no half of a pair. */
const storable = (text: string) =>
  text
    .replace(/[\p{Cc}\p{Cs}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, TEXT_MAX)
    .replace(/\p{Cs}/gu, "");

/** The result of a check that refuses, or the reason it gave. */
function attempt<T>(check: () => T): { value: T } | { reason: string } {
  try {
    return { value: check() };
  } catch (error) {
    if (error instanceof Refused) return { reason: error.message };
    throw error;
  }
}

const amountSaid = (value: unknown): number | null => {
  const said = attempt(() => answered(value));
  return "value" in said ? said.value || null : null;
};

const printedBalance = (layout: Layout, at: number, kind: Kind) => {
  const { balance } = rowFigures(layout, at, kind);
  return balance && signed(balance, kind);
};

/** A row as the AI gave it, whatever its shape, and what is wrong with it. */
function itemOf(
  raw: unknown,
  layout: Layout,
  shown: ReadonlySet<number>,
  kind: Kind,
): Item {
  const entry = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const line = Number(entry.line) - 1;
  const at = shown.has(line) ? line : null;
  const dated = at !== null && isDated(layout.table[at]);
  const debit = amountSaid(entry.debit);
  const credit = amountSaid(entry.credit);
  const one = (debit === null) !== (credit === null);
  const checked = attempt(() => readRow(raw, layout, shown, kind));
  return {
    at: dated ? at : null,
    sound: "value" in checked,
    day: dated
      ? firstDay(layout.table[at])
      : (daysIn(str(entry.date, 10) ?? "")[0] ?? null),
    description: storable(str(entry.description, 300) ?? "Statement line"),
    direction: one ? (debit === null ? "credit" : "debit") : null,
    amount: one ? (debit ?? credit) : null,
    balanceAfter: dated ? printedBalance(layout, at, kind) : null,
    expected: null,
    problem: "reason" in checked ? checked.reason : null,
  };
}

/** A line the AI was shown and gave no row for, as printed. */
const leftOut = (layout: Layout, at: number, kind: Kind): Item => ({
  at,
  sound: false,
  day: firstDay(layout.table[at]),
  description: storable(rowLines(layout.table, at).join(" ")),
  direction: null,
  amount: rowFigures(layout, at, kind).amount?.minor ?? null,
  balanceAfter: printedBalance(layout, at, kind),
  expected: null,
  problem: "The AI left this line out.",
});

/** What a line should lead to after `before`; null when that can't be told. */
function after(before: number | null, line: Item, kind: Kind): number | null {
  const { direction, amount } = line;
  if (before === null || direction === null || amount === null) return null;
  return before + movement({ direction, amount }, kind);
}

/** What the lines lead from and to; null for an end that can't be told. */
type Ends = { start: number | null; end: number | null };

/**
 * Marks each line whose balance doesn't follow, in the reading order with the
 * fewest such lines, then the one that meets more printed balances.
 */
function followBalances(lines: Item[], printed: PrintedBalance[]): Ends {
  if (lines.length === 0) return { start: null, end: null };
  const says = (side: PrintedBalance["side"], amount: number | null) =>
    printed.some((b) => b.side === side && b.amount === amount) ? 1 : 0;
  const dated = lines.map((line) => ({ line, day: line.day ?? "" }));
  const [best] = dateOrders(dated)
    .map((order) => {
      const expected = order.map(({ line }, i) =>
        i === 0 ? null : after(order[i - 1].line.balanceAfter, line, "bank"),
      );
      const breaks = order.filter(
        ({ line }, i) =>
          expected[i] !== null &&
          line.balanceAfter !== null &&
          expected[i] !== line.balanceAfter,
      ).length;
      const first = order[0].line;
      const start =
        first.sound && first.balanceAfter !== null
          ? first.balanceAfter - (after(0, first, "bank") ?? 0)
          : null;
      const end = order[order.length - 1].line.balanceAfter;
      const met = says("opening", start) + says("closing", end);
      return { order, expected, breaks, met, ends: { start, end } };
    })
    .sort((a, b) => a.breaks - b.breaks || b.met - a.met);
  best.order.forEach(({ line }, i) => {
    const expected = best.expected[i];
    line.expected = expected;
    if (
      expected !== null &&
      line.balanceAfter !== null &&
      expected !== line.balanceAfter
    ) {
      line.problem ??= `The balance printed here is ${formatMoney(line.balanceAfter)}, but ${formatMoney(expected)} follows from the line before.`;
    }
  });
  return best.ends;
}

/**
 * A bank's figure fits when it is the end it names or, for a page's carry
 * forward, a running balance beside one that is. As `ends` in
 * `statement-extract.ts` has it.
 */
function bankProblem(
  { side, amount }: PrintedBalance,
  printed: PrintedBalance[],
  { start, end }: Ends,
  running: ReadonlySet<number | null>,
): string | null {
  const own = side === "opening" ? start : end;
  if (amount === own) return null;
  const onLine = running.has(amount) || amount === start || amount === end;
  if (onLine && printed.some((b) => b.side === side && b.amount === own)) {
    return null;
  }
  if (own === null) return NOT_CHECKED;
  const from =
    side === "opening"
      ? ["start from", "not from this"]
      : ["end at", "not at this"];
  return `The lines as read ${from[0]} ${formatMoney(own)}, ${onLine ? from[1] : "and no line has this balance"}.`;
}

/** A card prints no running balance: its lines lead from one due to another. */
function cardProblem(
  { side, amount }: PrintedBalance,
  opening: number | null,
  total: number | null,
): string | null {
  if (side === "opening") {
    return opening === null || amount === opening
      ? null
      : `The statement also prints ${formatMoney(opening)} for this.`;
  }
  if (total === null) return NOT_CHECKED;
  return amount === total
    ? null
    : `The lines as read lead from the opening balance to ${formatMoney(total)}, not to this.`;
}

function build(
  table: string[],
  kind: Kind,
  asked: Asked[],
  refusal: { message: string; at?: number },
): StatementReading {
  const layout = layoutOf(table);
  const shown = new Set(asked.flatMap((a) => a.numbers));
  const items = asked.flatMap(({ numbers, rows }) => {
    const own = new Set(numbers);
    return rows.map((raw) => itemOf(raw, layout, own, kind));
  });

  /** One item for each line, in printed order. */
  const byLine = new Map<number, Item>();
  for (const item of items) {
    if (item.at === null) continue;
    if (byLine.has(item.at)) item.problem ??= "This line was read twice.";
    else byLine.set(item.at, item);
  }
  for (const at of shown) {
    if (!byLine.has(at) && isMoneyRow(layout, at)) {
      const item = leftOut(layout, at, kind);
      byLine.set(at, item);
      items.push(item);
    }
  }
  const place = (item: Item) => item.at ?? table.length;
  items.sort((a, b) => place(a) - place(b));
  const lines = [...byLine.values()].sort((a, b) => place(a) - place(b));

  const named = refusal.at === undefined ? undefined : byLine.get(refusal.at);
  if (named) named.problem ??= refusal.message;

  const printed = balanceFigures(table, layout.whole, kind);
  const complete = shown.size === table.length;
  let problemOf: (balance: PrintedBalance) => string | null;
  if (kind === "bank") {
    const found = followBalances(lines, printed);
    const ends = complete ? found : { start: null, end: null };
    const running = new Set(
      lines.map((l) => l.balanceAfter).filter((b) => b !== null),
    );
    problemOf = (balance) => bankProblem(balance, printed, ends, running);
  } else {
    const opening = printed.find((b) => b.side === "opening")?.amount ?? null;
    const total =
      complete && lines.every((l) => l.sound)
        ? lines.reduce<number | null>((sum, l) => after(sum, l, kind), opening)
        : null;
    problemOf = (balance) => cardProblem(balance, opening, total);
  }

  return {
    readAt: new Date().toISOString(),
    lines: items.map(({ at: _at, sound: _sound, ...line }) => line),
    balances: printed.map(
      (balance): StatementReadingBalance => ({
        label: storable(balance.label),
        side: balance.side,
        amount: balance.amount,
        problem: problemOf(balance),
      }),
    ),
  };
}

/** Null when it can't be built: the refusal stands without it. */
export function readingOfRefused(
  table: string[],
  kind: Kind,
  asked: Asked[],
  refusal: { message: string; at?: number },
): StatementReading | null {
  try {
    return build(table, kind, asked, refusal);
  } catch {
    return null;
  }
}
