/**
 * Reads dates, money figures, Cr/Dr marks and columns from a statement's
 * lines. Every figure the check relies on comes from here, never from the AI.
 * Offsets are kept as printed, since they say which column a figure is in.
 */

import { parseAmount } from "./model";
import { isColumnLine } from "./statement-text";

export type Kind = "bank" | "card";
export type Direction = "debit" | "credit";

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
const MONTH = `(?:${MONTHS})[a-z]{0,6}`;
const YEAR = String.raw`(?:\d{4}|\d{2})`;
/** The forms banks print, as `statement-text.ts` accepts them. */
const DATE_SOURCE = [
  String.raw`\d{1,2}[/.-]\d{1,2}[/.-]${YEAR}`,
  String.raw`\d{1,2}[ /-]${MONTH}[ /,-]{1,2}${YEAR}`,
  String.raw`${MONTH}[ -]\d{1,2}(?:, ?| )${YEAR}`,
  String.raw`\d{4}-\d{2}-\d{2}`,
]
  .map((form) => String.raw`(?<![\w./-])(?:${form})(?!\w|[./-]\d)`)
  .join("|");
const DATES = new RegExp(DATE_SOURCE, "gi");
const FIRST_DATE = new RegExp(DATE_SOURCE, "i");
/** A row's first line: a date, perhaps after a serial number. */
const DATED = new RegExp(
  String.raw`^\s*(?:\d{1,4}[.)]?\s+)?(?:${DATE_SOURCE})`,
  "i",
);
const SERIAL = new RegExp(
  String.raw`^\s*\d{1,4}[.)]?\s+(?=(?:${DATE_SOURCE}))`,
  "i",
);

/** A figure with its sign or Cr/Dr mark; not part of a word or longer number. */
const FIGURE =
  /(?<![\w.,/-])(-₹?|₹)?((?:\d{1,3}(?:,\d{2,3})+|\d+)(\.\d{2})?)(\s?\((?:cr|dr)\)|\s?(?:cr|dr)\b\.?|-(?![\w-]))?(?![\w/%]|[.,]\d)/gi;
/** Longer bare numbers are references, not rupees. */
const WHOLE_DIGITS_MAX = 9;

const HEADING_DATE = /\b(?:date|dt)\b/i;
const HEADING_WORDS =
  /\b(?:debits?|credits?|withdrawals?|deposits?|purchases?|payments?|charges|amount|amt|balance)\b/i;
/** Words that mark a line as stating a figure rather than a transaction. */
const NAMES = /\b(?:opening|closing|previous|total|dues?|balance)\b/i;
/**
 * All that a dated balance line says beside its date and figures. Anything more
 * is a narration, however much it sounds like a total.
 */
const BALANCE_LABELS =
  /^(?:(?:(?:opening|closing|previous) (?:balance|bal|dues?)|balance (?:b\/f|c\/f|brought forward|carried forward)|balance|b\/f|c\/f|brought forward|carried forward|total (?:amount )?dues?|total (?:debits?|credits?))(?: as (?:on|at|of))? ?)+$/i;

/**
 * What a balance line calls its figure, grouped as: minimum due (which is
 * neither), closing, opening.
 */
const FIGURE_NAMES =
  /(\bmin(?:imum|\.)?\s+(?:total\s+)?(?:amount\s+)?dues?\b)|(\bclosing\b|\btotal\s+(?:amount\s+)?dues?\b|\bamount\s+dues?\b|\bc\/f\b|\bcarried\s+forward\b)|(\bopening\b|\bprevious\b|\bb\/f\b|\bbrought\s+forward\b)/gi;

export const oneLine = (text: string) => text.replace(/\s+/g, " ");
export const isDated = (text: string) => DATED.test(text);
export const isHeading = (text: string) =>
  !isDated(text) && HEADING_DATE.test(text) && HEADING_WORDS.test(text);

const spaces = (found: string) => " ".repeat(found.length);
/** The line with dates and currency words blanked, every offset unchanged. */
const blanked = (text: string) =>
  text.replace(DATES, spaces).replace(/\b(?:rs\.?|inr)/gi, spaces);

/** Whether a dated line only states a balance. */
export const isSummary = (text: string) =>
  BALANCE_LABELS.test(
    oneLine(
      blanked(text.replace(SERIAL, spaces))
        .replace(FIGURE, " ")
        .replace(/[₹:=().-]/g, " "),
    ).trim(),
  );

export type Figure = {
  /** Without its sign, in minor units. */
  minor: number;
  mark: "cr" | "dr" | "minus" | null;
  /** Offsets of the digits in the line. */
  start: number;
  end: number;
  paise: boolean;
  /**
   * Placed by its right edge, so `end` is where it is printed. Otherwise only
   * `start` is, and in small print `end` may fall either side of the truth.
   */
  byEnd: boolean;
  /** Clear of the text before it, so the renderer did not push it along. */
  spaced: boolean;
};

/**
 * Whether what starts here is clear of the text before it. Text that would
 * overlap is pushed two spaces past it, so a narrow gap may not be a position.
 */
const isSpaced = (line: string, at: number) =>
  at === 0 || /\s{3}$/.test(line.slice(0, at));

/** Every number on a line that could be money, left to right. */
function numbersIn(line: string): Figure[] {
  return [...blanked(line).matchAll(FIGURE)].flatMap((m) => {
    const [, prefix = "", digits, paise, suffix = ""] = m;
    const minor = parseAmount(digits);
    if (minor === null) return [];
    if (!paise && !digits.includes(",") && digits.length > WHOLE_DIGITS_MAX) {
      return [];
    }
    const word = suffix.replace(/[^a-z]/gi, "").toLowerCase();
    const mark =
      word === "cr" || word === "dr"
        ? word
        : suffix === "-" || prefix.startsWith("-")
          ? "minus"
          : null;
    const start = m.index + prefix.length;
    const end = start + digits.length;
    const spaced = isSpaced(line, m.index);
    // As `readPdf` aligns them: an amount with paise, alone or before others.
    const byEnd =
      !!paise &&
      !prefix.includes("₹") &&
      /^(?:$|\s{2}|\s[+-]?[\d,]+\.\d{2})/.test(
        line.slice(m.index + m[0].length),
      );
    return [{ minor, mark, start, end, paise: !!paise, byEnd, spaced }];
  });
}

/** Whether the statement prints whole rupees only. */
export const wholeRupees = (table: string[]) =>
  !table.some((line) => numbersIn(line).some((f) => f.paise));

type Span = { start: number; end: number };
type Heading = Span & { side: Direction | "balance"; spaced: boolean };
export type Columns = {
  /**
   * The Debit, Credit and Balance headings, left to right, when money out and
   * money in have columns of their own.
   */
  headings: Heading[] | null;
  /** Where the money columns lie: no figure outside this is under one. */
  money: Span | null;
  amount: boolean;
  balance: boolean;
};

const OUT_COLUMN = /\b(?:debits?|withdrawals?|purchases?|charges)\b/i;
const IN_COLUMN = /\b(?:credits?|deposits?|payments?)\b/i;
/** Cells that use a column's word without being one. */
const NOT_A_COLUMN = /\b(?:limit|card|due|date|details|mode)\b/i;
const BALANCE_COLUMN = /\bbalance\b/i;
const AMOUNT_COLUMN = /\b(?:amount|amt)\b/i;

/** A heading line's cells: the words up to a gap of two or more spaces. */
const cellsOf = (heading: string) =>
  [...heading.matchAll(/\S+(?: \S+)*/g)].map((m) => {
    const text = m[0];
    const column = !NOT_A_COLUMN.test(text);
    const out = column && OUT_COLUMN.test(text);
    const into = column && IN_COLUMN.test(text);
    const balance = BALANCE_COLUMN.test(text);
    const amount = AMOUNT_COLUMN.test(text);
    const end = m.index + text.length;
    const spaced = isSpaced(heading, m.index);
    return { text, start: m.index, end, spaced, out, into, balance, amount };
  });

/** How far a figure may sit from its heading and still be under it. */
const COLUMN_SLACK = 3;

type Cell = ReturnType<typeof cellsOf>[number];

/** A cell that only says its column holds money. */
const AMOUNT_ONLY = /^(?:amt|amount)\.?(?: ?\((?:rs|inr|₹)\.?\))?$/i;

/** The two sides a heading names, when it names each. */
const sidesIn = (cells: Cell[]) => ({
  debit: cells.findLast((c) => c.out && !c.into),
  credit: cells.findLast((c) => c.into && !c.out),
});

/**
 * Whether the line over a heading is its other half: column words only, with
 * money out and money in each over an amount cell of its own. Anything else,
 * such as a summary box's labels, says nothing of the columns below.
 */
function completes(above: string, cells: Cell[]): boolean {
  if (!isColumnLine(above)) return false;
  const amounts = cells.filter((c) => AMOUNT_ONLY.test(c.text));
  const { debit, credit } = sidesIn(cellsOf(above));
  const under = [debit, credit].map((side) =>
    amounts.filter(
      (amount) =>
        side &&
        amount.start <= side.end + COLUMN_SLACK &&
        amount.end >= side.start - COLUMN_SLACK,
    ),
  );
  return (
    under.every((found) => found.length === 1) && under[0][0] !== under[1][0]
  );
}

/**
 * A heading's columns. `above` is the line over it: a bank may name money out
 * and money in there, and only `Amt.` under them.
 */
export function columnsOf(heading: string, above = ""): Columns {
  const cells = cellsOf(heading);
  const isMoney = (c: (typeof cells)[number]) =>
    c.out || c.into || c.balance || c.amount;
  const money = cells.filter(isMoney);
  // Both sides come from one line or the other, never one from each.
  const named =
    !cells.some((c) => c.out || c.into) && completes(above, cells)
      ? cellsOf(above)
      : cells;
  // "Debit / Credit" is one column, which says nothing of direction.
  const { debit, credit } = sidesIn(named);
  const balance =
    cells.findLast((c) => c.balance) ?? named.findLast((c) => c.balance);
  const headed = (
    { start, end, spaced }: Omit<Heading, "side">,
    side: Heading["side"],
  ): Heading => ({ start, end, spaced, side });
  const after = cells.slice(cells.findLastIndex(isMoney) + 1)[0];
  return {
    headings:
      debit && credit
        ? [
            headed(debit, "debit"),
            headed(credit, "credit"),
            ...(balance ? [headed(balance, "balance")] : []),
          ].sort((a, b) => a.start - b.start)
        : null,
    money:
      money.length > 0
        ? { start: money[0].start, end: after?.start ?? Infinity }
        : null,
    amount: cells.some((c) => c.amount || c.out || c.into),
    balance: !!balance,
  };
}

/**
 * The money on a line. With paise printed, only figures with paise count.
 * Otherwise only those from the first money column on, up to any column that
 * follows the last.
 */
export function moneyOn(
  line: string,
  whole: boolean,
  columns: Columns | null,
): Figure[] {
  if (!whole) return numbersIn(line).filter((f) => f.paise);
  const money = columns?.money;
  if (!money) return [];
  return numbersIn(line).filter(
    (f) => f.end > money.start - COLUMN_SLACK && f.start < money.end,
  );
}

/** Page labels and clock times, which a dated line may carry beside no money. */
const NOT_MONEY = /\bpage\s+\d+(?:\s+of\s+\d+)?|\b\d{1,2}:\d{2}(?::\d{2})?\b/gi;

/**
 * Whether a row's first line holds anything that could be money, wherever it
 * sits. A serial number before the date is not.
 */
export const couldHoldMoney = (line: string) =>
  numbersIn(line.replace(SERIAL, spaces).replace(NOT_MONEY, spaces)).some(
    (f) => f.minor > 0,
  );

/** An overdrawn bank balance and a card in credit are both negative. */
export function signed(figure: Figure, kind: Kind): number {
  const negative =
    figure.mark === "minus" || figure.mark === (kind === "bank" ? "dr" : "cr");
  return negative ? -figure.minor : figure.minor;
}

/** The direction a row's own mark states, if it has one. */
export function markedAs(figure: Figure, kind: Kind): Direction | null {
  if (figure.mark === "cr") return "credit";
  if (figure.mark === "dr") return "debit";
  if (figure.mark === "minus") return kind === "bank" ? "debit" : "credit";
  return null;
}

export type PrintedBalance = {
  side: "opening" | "closing";
  amount: number;
  /** The words between it and the figure before it. */
  label: string;
};

/**
 * The opening and closing balances the statement prints, in printed order:
 * the first figure after each name on a balance line, before the next name.
 */
export function balanceFigures(
  table: string[],
  whole: boolean,
  kind: Kind,
): PrintedBalance[] {
  const found: PrintedBalance[] = [];
  for (const line of table) {
    if (isHeading(line) || (isDated(line) && !isSummary(line))) continue;
    const names = [...line.matchAll(FIGURE_NAMES)];
    const figures = numbersIn(line).filter((f) => whole || f.paise);
    names.forEach((name, i) => {
      const from = name.index + name[0].length;
      const to = names[i + 1]?.index ?? line.length;
      const at = figures.findIndex((f) => f.start >= from && f.start < to);
      const figure = figures[at];
      if (!figure || name[1]) return;
      const words = line.slice(figures[at - 1]?.end ?? 0, figure.start);
      found.push({
        side: name[3] ? "opening" : "closing",
        amount: signed(figure, kind),
        label: oneLine(words)
          .replace(/^ ?(?:\((?:cr|dr)\)|(?:cr|dr)\b\.?|-)/i, "")
          .replace(/(?:\b(?:rs\.?|inr)|[₹:=(. +-])+$/i, "")
          .trim(),
      });
    });
  }
  return found;
}

/** Their amounts alone, by side. */
export function printedBalances(
  table: string[],
  whole: boolean,
  kind: Kind,
): { opening: number[]; closing: number[] } {
  const found = { opening: [] as number[], closing: [] as number[] };
  for (const { side, amount } of balanceFigures(table, whole, kind)) {
    found[side].push(amount);
  }
  return found;
}

/** A line that states a figure, so it ends the row above. */
export const isFigureLine = (line: string) =>
  NAMES.test(line) && numbersIn(line).length > 0;

/** A calendar day as `YYYY-MM-DD`; null when there is no such day. */
function calendarDay(year: number, month: number, day: number): string | null {
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day)
    return null;
  return date.toISOString().slice(0, 10);
}

/** The day a line starts with; null when it is no real day. */
export const firstDay = (text: string) =>
  daysIn(text.match(FIRST_DATE)?.[0] ?? "")[0] ?? null;

/** The real days printed in a line, read day first. */
export function daysIn(text: string): string[] {
  return [...text.matchAll(DATES)].flatMap(([raw]) => {
    const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const parts = raw.split(/[^0-9a-z]+/i);
    const [d, m, y] = iso
      ? [iso[3], iso[2], iso[1]]
      : /^[a-z]/i.test(raw)
        ? [parts[1], parts[0], parts[2]]
        : parts;
    const month = /^\d+$/.test(m)
      ? Number(m)
      : MONTHS.split("|").indexOf(m.slice(0, 3).toLowerCase()) + 1;
    const day = calendarDay(
      y.length === 2 ? 2000 + Number(y) : Number(y),
      month,
      Number(d),
    );
    return day ? [day] : [];
  });
}

export type Layout = {
  table: string[];
  whole: boolean;
  /** The columns of the latest heading above each line. */
  columns: (Columns | null)[];
};

/** A heading's lower half that names no money: `Date   Date`. */
const isDateLine = (line: string) =>
  isColumnLine(line) && HEADING_DATE.test(line) && !columnsOf(line).money;

/** The columns named over such a line, when it names debit, credit, balance. */
function namedAbove(over: string): Columns | null {
  const columns = isColumnLine(over) ? columnsOf(over) : null;
  return columns?.headings?.length === 3 ? columns : null;
}

export function layoutOf(table: string[]): Layout {
  let latest: Columns | null = null;
  const columns = table.map((line, i) => {
    const over = table[i - 1] ?? "";
    if (isHeading(line)) latest = columnsOf(line, over);
    else if (isDateLine(line)) latest = namedAbove(over) ?? latest;
    return latest;
  });
  return { table, whole: wholeRupees(table), columns };
}

/** A row's dated line and the wrapped lines under it. */
export function rowLines(table: string[], at: number): string[] {
  let end = at + 1;
  while (
    end < table.length &&
    !isDated(table[end]) &&
    !isHeading(table[end]) &&
    !isFigureLine(table[end])
  ) {
    end++;
  }
  return table.slice(at, end);
}

/**
 * A row's own amount and balance. The balance is the last figure and the
 * amount the last before it, so wording further left is never taken for
 * either. Wrapped lines are read only when the dated line falls short.
 */
export function rowFigures(
  { table, whole, columns }: Layout,
  at: number,
  kind: Kind,
): { amount: Figure | null; balance: Figure | null } {
  const [dated, ...wrapped] = rowLines(table, at).map((line) =>
    moneyOn(line, whole, columns[at]),
  );
  const needed = kind === "bank" ? 2 : 1;
  const figures = dated.length >= needed ? dated : [dated, ...wrapped].flat();
  const balance =
    kind === "bank" && figures.length > 1 ? (figures.at(-1) ?? null) : null;
  const before = balance ? figures.slice(0, -1) : figures;
  // A nil figure is an empty column.
  return { amount: before.findLast((f) => f.minor > 0) ?? null, balance };
}
