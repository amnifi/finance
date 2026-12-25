/**
 * Reads dates, money figures, Cr/Dr marks and columns from a statement's
 * lines. Every figure the check relies on comes from here, never from the AI.
 * Offsets are kept as printed, since they say which column a figure is in.
 */

import { parseAmount } from "./model";

export type Kind = "bank" | "card";
export type Direction = "debit" | "credit";

const MONTHS = "jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec";
const DATE_SOURCE = [
  String.raw`\b\d{4}-\d{2}-\d{2}\b`,
  String.raw`\b\d{1,2}([/.-])\d{1,2}\1(?:\d{4}|\d{2})\b`,
  String.raw`\b\d{1,2}[ -](?:${MONTHS})[a-z]*(?:,? |-)(?:\d{4}|\d{2})\b`,
].join("|");
const DATES = new RegExp(DATE_SOURCE, "gi");
/** A row's first line: a date, perhaps after a serial number. */
const DATED = new RegExp(
  String.raw`^\s*(?:\d{1,4}[.)]?\s+)?(?:${DATE_SOURCE})`,
  "i",
);

/** A figure with its sign or Cr/Dr mark; not part of a word or longer number. */
const FIGURE =
  /(?<![\w.,/-])(-₹?|₹)?((?:\d{1,3}(?:,\d{2,3})+|\d+)(\.\d{2})?)(\s?\((?:cr|dr)\)|\s?(?:cr|dr)\b\.?|-(?![\w-]))?(?![\w/%]|[.,]\d)/gi;
/** Longer bare numbers are references, not rupees. */
const WHOLE_DIGITS_MAX = 9;

const HEADING_DATE = /\bdate\b/i;
const HEADING_WORDS =
  /\b(?:debits?|credits?|withdrawals?|deposits?|purchases?|payments?|amount|balance)\b/i;
/** Words that mark a line as stating a figure rather than a transaction. */
const NAMES = /\b(?:opening|closing|previous|total|dues?|balance)\b/i;
/** The stricter form for a dated line, where "total" may be a shop's name. */
const DATED_SUMMARY =
  /\b(?:(?:opening|closing|previous) (?:balance|bal|dues?)|balance (?:b\/f|c\/f|brought|carried)|(?:brought|carried) forward|b\/f|c\/f|total (?:amount )?dues?|total (?:debits?|credits?))(?!\w)/i;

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
export const isSummary = (text: string) => DATED_SUMMARY.test(oneLine(text));

/** The line with dates and currency words blanked, every offset unchanged. */
const blanked = (text: string) =>
  text
    .replace(DATES, (found) => " ".repeat(found.length))
    .replace(/\b(?:rs\.?|inr)/gi, (found) => " ".repeat(found.length));

export type Figure = {
  /** Without its sign, in minor units. */
  minor: number;
  mark: "cr" | "dr" | "minus" | null;
  /** Offsets of the digits in the line. */
  start: number;
  end: number;
  paise: boolean;
};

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
    return [{ minor, mark, start, end: start + digits.length, paise: !!paise }];
  });
}

/** Whether the statement prints whole rupees only. */
export const wholeRupees = (table: string[]) =>
  !table.some((line) => numbersIn(line).some((f) => f.paise));

type Span = { start: number; end: number };
export type Columns = {
  /** Separate money-out and money-in columns, when the heading has both. */
  pair: { debit: Span; credit: Span } | null;
  amount: Span | null;
  balance: Span | null;
};

const PAIRS = [
  [/\bdebits?\b/i, /\bcredits?\b(?! (?:limit|card))/i],
  [/\bwithdrawals?\b/i, /\bdeposits?\b/i],
  [/\bpurchases?\b/i, /\bpayments?\b(?! due)/i],
] as const;

function spanOf(line: string, word: RegExp): Span | null {
  const found = word.exec(line);
  return found
    ? { start: found.index, end: found.index + found[0].length }
    : null;
}

export function columnsOf(heading: string): Columns {
  let pair: Columns["pair"] = null;
  for (const [out, into] of PAIRS) {
    const debit = spanOf(heading, out);
    const credit = spanOf(heading, into);
    // "Debit / Credit" names one column, so two need real space between.
    if (
      debit &&
      credit &&
      /\s{2}/.test(heading.slice(debit.end, credit.start))
    ) {
      pair = { debit, credit };
      break;
    }
  }
  return {
    pair,
    amount: spanOf(heading, /\bamount\b/i),
    balance: spanOf(heading, /\bbalance\b/i),
  };
}

/** How far a figure may sit from its heading and still be under it. */
const COLUMN_SLACK = 3;

/**
 * The money on a line. With paise printed, only figures with paise count.
 * Otherwise only those under an amount or balance column.
 */
export function moneyOn(
  line: string,
  whole: boolean,
  columns: Columns | null,
): Figure[] {
  if (!whole) return numbersIn(line).filter((f) => f.paise);
  const spans = columns
    ? [
        columns.pair?.debit,
        columns.pair?.credit,
        columns.amount,
        columns.balance,
      ].filter((s): s is Span => !!s)
    : [];
  return numbersIn(line).filter((f) =>
    spans.some(
      (s) => f.start < s.end + COLUMN_SLACK && f.end > s.start - COLUMN_SLACK,
    ),
  );
}

/** Which column a figure ending at `end` is in; null when it is not clear. */
export function columnSide(
  pair: NonNullable<Columns["pair"]>,
  end: number,
): Direction | null {
  const debit = Math.abs(end - pair.debit.end);
  const credit = Math.abs(end - pair.credit.end);
  if (Math.abs(debit - credit) < COLUMN_SLACK) return null;
  return debit < credit ? "debit" : "credit";
}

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

/**
 * The opening and closing balances the statement prints: the first figure
 * after each name on a balance line, before the next name.
 */
export function printedBalances(
  table: string[],
  whole: boolean,
  kind: Kind,
): { opening: number[]; closing: number[] } {
  const found = { opening: [] as number[], closing: [] as number[] };
  for (const line of table) {
    if (isHeading(line) || (isDated(line) && !isSummary(line))) continue;
    const names = [...line.matchAll(FIGURE_NAMES)];
    const figures = numbersIn(line).filter((f) => whole || f.paise);
    names.forEach((name, i) => {
      const from = name.index + name[0].length;
      const to = names[i + 1]?.index ?? line.length;
      const figure = figures.find((f) => f.start >= from && f.start < to);
      if (!figure || name[1]) return;
      found[name[3] ? "opening" : "closing"].push(signed(figure, kind));
    });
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

/** The real days printed in a line, read day first. */
export function daysIn(text: string): string[] {
  return [...text.matchAll(DATES)].flatMap(([raw]) => {
    const iso = raw.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const [d, m, y] = iso ? [iso[3], iso[2], iso[1]] : raw.split(/[^0-9a-z]+/i);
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

export function layoutOf(table: string[]): Layout {
  let latest: Columns | null = null;
  const columns = table.map((line) => {
    if (isHeading(line)) latest = columnsOf(line);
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
