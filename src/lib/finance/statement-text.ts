/**
 * Which of the owner's accounts a statement is for, and the statement's table
 * with the owner's personal details hidden before the AI sees it. This is the
 * privacy boundary of statement checking, so it sends only what it knows to be
 * the table: column headings, rows, their wrapped narration, and the words and
 * figures of balance and period lines. Everything else is dropped.
 */

import { DATE_SOURCE, MONEY_SOURCE, masker, numbersIn } from "./statement-mask";
import type { PdfLine } from "./statement-pdf";

/** Wrapped lines of narration that may follow a row. */
const MAX_WRAPPED = 4;
/** Characters a column may wander and still be the same column. */
const COLUMN_SLACK = 2;

const DATE = new RegExp(DATE_SOURCE, "i");
const DATES = new RegExp(DATE_SOURCE, "gi");
const MONEY = new RegExp(MONEY_SOURCE, "i");
const AMOUNTS = new RegExp(MONEY_SOURCE, "gi");
/** A serial number, then the date a row begins with. */
const ROW_START = new RegExp(
  `^\\s*(?:(?=${DATE_SOURCE})|\\d{1,4}[.)]?\\s+(?=${DATE_SOURCE}))`,
  "i",
);
/** An amount without paise: only trusted in a line that begins with a date. */
const WHOLE =
  /(?<=\s|₹|(?<![a-z])(?:rs\.?|inr))(?:\d{1,3}(?:,\d{2,3})+|\d{1,7})(?= ?(?:cr|dr)(?![a-z])| {2}|\s*$)/i;

const WHOLES = new RegExp(WHOLE.source, "gi");

/** The names banks give a balance or a total; a longer name comes first. */
const BALANCE_NAMES = [
  "opening bal(?:ance|\\.)?",
  "closing bal(?:ance|\\.)?",
  "balance [bc]\\/f",
  "[bc]\\/f",
  "brought forward",
  "carried forward",
  "previous (?:balance|dues?)",
  "last statement balance",
  "balance as on",
  "outstanding balance",
  "total outstanding",
  "total amount due",
  "total dues?",
  "total debits?",
  "total credits?",
  "total withdrawals?",
  "total deposits?",
  "total amount",
  "total",
  "minimum (?:amount )?due",
  "amount due",
  "payment due date",
  "payment due",
].join("|");
const LABEL = new RegExp(
  `(?<![a-z/])(?:${BALANCE_NAMES}|statement period|period)(?![a-z])`,
  "gi",
);
const STARTS_WITH_BALANCE = new RegExp(
  `^\\s*(?:${BALANCE_NAMES})(?![a-z])`,
  "i",
);
/** A line that names someone or somewhere, so it is never narration. */
const ADDRESSEE = /\b(?:nominee|joint ?holder|address|[sdwc]\/o)\b/i;
const PIN_LAST = /(?<!\d)\d{3} ?\d{3}[.,]?\s*$/;
/** A date, an amount or a word that only joins them to their label. */
const VALUE = new RegExp(
  `\\s*(?:(${DATE_SOURCE}|${MONEY_SOURCE}|(?:(?:rs\\.?|inr|₹) ?)?(?:\\d{1,3}(?:,\\d{2,3})+|\\d{1,5})(?![\\w.,/-])(?: ?(?:cr|dr)(?![a-z]))?)|(?:to|from|date|as|on|of|is|amount|inr|rs\\.?|cr|dr)(?![a-z])|[:()₹=–-])`,
  "iy",
);
/** Words with single spaces between them: one column's worth of a line. */
const PIECE = /\S+(?: \S+)*/g;

const COLUMN_WORDS = new Set(
  "date dt value txn tran transaction posting post narration description particulars details remarks ref reference no number chq cheque instrument id mode type debit credit withdrawal withdrawals deposit deposits amount amt balance closing running serial sl sr s dr cr rs inr merchant category branch code reward points of in".split(
    " ",
  ),
);
const MONEY_COLUMN =
  /\b(?:debit|credit|withdrawals?|deposits?|amount|balance)\b/i;
const NARRATION_COLUMN =
  /\b(?:narration|description|particulars|details|remarks|transactions?)\b/i;

/** A row's columns: where each starts, and where its amounts end. */
type Row = {
  date: number;
  narration: number | undefined;
  reference: number | undefined;
  ends: number[];
};

/** The line as a row, or null: it must begin with a date and hold an amount. */
function rowIn(text: string): Row | null {
  const start = ROW_START.exec(text);
  if (!start) return null;
  const date = start[0].length;
  // Dates are blanked, not removed, so every position stays true.
  const rest = text
    .slice(date)
    .replace(DATES, (found) => " ".repeat(found.length));
  if (!MONEY.test(rest) && !WHOLE.test(rest)) return null;

  const amounts = [...rest.matchAll(MONEY.test(rest) ? AMOUNTS : WHOLES)];
  // Both where the digits end and where a trailing Cr or Dr does.
  const ends = amounts.flatMap((m) => {
    const digits = m[0].replace(/(?:-| ?\(?(?:cr|dr)\)?\.?)$/i, "");
    return [date + m.index + digits.length, date + m.index + m[0].length];
  });
  const words = [...rest.matchAll(PIECE)].filter((m) => {
    const values = valuesAt(m[0], 0);
    return !values.figure || values.end < m[0].length;
  });
  const [narration, reference] = words.map((m) => date + m.index);
  return { date, narration, reference, ends };
}

/** Whether two positions are the same column. */
const near = (a: number, b: number) => Math.abs(a - b) <= COLUMN_SLACK;

/** A heading that certainly opens a table, unlike a summary box's. */
const isTableHeading = (text: string) =>
  isHeading(text) &&
  NARRATION_COLUMN.test(text) &&
  // Columns stand apart; a sentence with the same words does not.
  [...text.matchAll(PIECE)].length > 1;

const isHeading = (text: string) =>
  /\b(?:date|dt)\b/i.test(text) &&
  MONEY_COLUMN.test(text) &&
  !DATE.test(text) &&
  !MONEY.test(text);

const isColumnWord = (token: string) =>
  (token.match(/\p{L}+/gu) ?? []).every((w) =>
    COLUMN_WORDS.has(w.toLowerCase()),
  );

/** Lays the kept parts of a line back at their own character positions. */
function keepParts(parts: { at: number; text: string }[]): string {
  let out = "";
  for (const { at, text } of parts) out = out.padEnd(at) + text;
  return out;
}

/** A heading as its column words only: anything else beside it is blanked. */
function columnWords(text: string): string {
  const parts = [...text.matchAll(/\S+/g)]
    .filter((m) => /\p{L}/u.test(m[0]) && isColumnWord(m[0]))
    .map((m) => ({ at: m.index, text: m[0] }));
  return keepParts(parts);
}

/** The values read from `from` on, and whether there was a figure in them. */
function valuesAt(piece: string, from: number) {
  let end = from;
  let figure = false;
  VALUE.lastIndex = from;
  for (let m = VALUE.exec(piece); m; m = VALUE.exec(piece)) {
    end = VALUE.lastIndex;
    figure ||= m[1] !== undefined;
  }
  return { end, figure };
}

/**
 * A balance or period line cut down to the words that name the fact and the
 * figures and dates that go with them. Null when the line names none.
 */
function factIn(text: string): { text: string; figure: boolean } | null {
  const parts: { at: number; text: string }[] = [];
  let named = false;
  let figure = false;
  for (const { 0: piece, index } of text.matchAll(PIECE)) {
    const labels = [...piece.matchAll(LABEL)];
    if (labels.length === 0) {
      const values = valuesAt(piece, 0);
      if (named && values.figure && values.end === piece.length) {
        parts.push({ at: index, text: piece });
        figure = true;
      }
      continue;
    }
    named = true;
    // Figures printed before their label, as in `9,750.00 C/F`.
    const lead = valuesAt(piece, 0);
    let done = 0;
    if (lead.figure && !piece.slice(lead.end, labels[0].index).trim()) {
      parts.push({ at: index, text: piece.slice(0, labels[0].index) });
      figure = true;
    }
    for (const label of labels) {
      if (label.index < done) continue;
      const values = valuesAt(piece, label.index + label[0].length);
      // Words after a label are kept only on the way to a figure.
      const end = values.figure ? values.end : label.index + label[0].length;
      parts.push({
        at: index + label.index,
        text: piece.slice(label.index, end),
      });
      figure ||= values.figure;
      done = values.end;
    }
  }
  return named ? { text: keepParts(parts), figure } : null;
}

function pagesOf(lines: PdfLine[]): string[][] {
  const pages = new Map<number, string[]>();
  for (const { page, text } of lines) {
    const found = pages.get(page);
    if (found) found.push(text);
    else pages.set(page, [text]);
  }
  return [...pages.values()];
}

/** The column heading above a first row, or that row itself. */
function headingAbove(page: string[], first: number): number {
  // An opening balance or a second line of headings may sit between.
  for (let i = first - 1; i >= Math.max(0, first - 4); i--) {
    if (isHeading(page[i])) return i;
    const words = page[i].trim().split(/\s+/);
    if (!factIn(page[i]) && !words.every(isColumnWord)) break;
  }
  return first;
}

type Page = { lines: string[]; start: number; rows: Map<number, Row> };

/**
 * Each page's rows and where its table starts. The first table heading in the
 * document settles what is above it, on earlier pages too: none of it is a row,
 * whatever it begins with. A later page without a heading takes only lines laid
 * out like the rows before it. A statement with no table heading at all takes
 * any row on page 1.
 */
function layoutOf(lines: PdfLine[]): Page[] {
  const dates = new Set<number>();
  const ends = new Set<number>();
  const alike = (row: Row) =>
    [...dates].some((date) => near(date, row.date)) &&
    row.ends.some((end) => [...ends].some((known) => near(known, end)));

  const pages = pagesOf(lines);
  const headings = pages.map((page) => page.findIndex(isTableHeading));
  const opening = headings.findIndex((heading) => heading >= 0);

  return pages.map((page, number) => {
    const heading = headings[number];
    const rows = new Map<number, Row>();
    // A page before the first table heading is all above the table.
    if (number >= opening) {
      page.forEach((text, i) => {
        const row = i > heading ? rowIn(text) : null;
        const anyRow = heading >= 0 || (opening < 0 && number === 0);
        if (row && (anyRow || alike(row))) rows.set(i, row);
      });
    }
    for (const row of rows.values()) {
      dates.add(row.date);
      for (const end of row.ends) ends.add(end);
    }
    const [first] = rows.keys();
    const start =
      heading >= 0
        ? heading
        : first === undefined
          ? page.length
          : headingAbove(page, first);
    return { lines: page, start, rows };
  });
}

/** Everything above the first table: where the account and the owner are named. */
function headerOf(pages: Page[]): string[] {
  // With no table heading anywhere, only page 1 is looked at.
  const opening = pages.findIndex((page) => page.lines.some(isTableHeading));
  const last = Math.max(0, opening);
  return pages
    .slice(0, last + 1)
    .flatMap((page, i) =>
      i < last ? page.lines : page.lines.slice(0, page.start),
    );
}

/**
 * The one account the statement is for, from the last four digits of a number
 * in the header. Labelled account and card numbers decide: when the header has
 * one and none matches, an unlabelled number is not trusted. Null when no
 * account, or more than one, matches.
 */
export function findStatementAccount(
  lines: PdfLine[],
  accounts: { id: string; last4: string | null }[],
): string | null {
  const labelled = new Set<string>();
  const plain = new Set<string>();
  let hasLabel = false;
  for (const line of headerOf(layoutOf(lines))) {
    for (const { value, kind } of numbersIn(line)) {
      if (kind !== "account" && kind !== "plain") continue;
      hasLabel ||= kind === "account";
      const tail = value.slice(-4);
      for (const account of accounts) {
        if (account.last4 !== tail) continue;
        (kind === "account" ? labelled : plain).add(account.id);
      }
    }
  }
  const found = hasLabel ? labelled : plain;
  return found.size === 1 ? ([...found][0] ?? null) : null;
}

/** A line's text without spaces and punctuation, to compare wordings. */
const squash = (text: string) =>
  text.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");

/** Whether a line says again what the header said. */
function repeatOf(header: string[]): (text: string) => boolean {
  const printed = header
    .flatMap((line) => [...line.matchAll(PIECE)])
    .map((m) => m[0]);
  const pieces = printed.map(squash);
  // One or two words, such as a name, turn up in narration of their own.
  const long = [
    ...new Set(
      printed.filter((piece) => piece.split(" ").length > 2).map(squash),
    ),
  ].filter((piece) => piece.length >= 8);

  const all = pieces.join(" ");
  return (text) => {
    const said = squash(text);
    return (
      (said.length >= 6 && all.includes(said)) ||
      long.some((piece) => said.includes(piece))
    );
  };
}

/** Whether a line under a row is more of that row's narration. */
function wraps(
  row: Row,
  text: string,
  repeats: (text: string) => boolean,
): boolean {
  const indent = text.search(/\S/);
  return (
    row.narration !== undefined &&
    (near(indent, row.narration) || indent === row.reference) &&
    !DATE.test(text) &&
    !STARTS_WITH_BALANCE.test(text) &&
    !ADDRESSEE.test(text) &&
    !PIN_LAST.test(text) &&
    !repeats(text)
  );
}

/** One page's lines that may be sent, before masking. */
function tableOf(
  { lines, start, rows }: Page,
  repeats: (text: string) => boolean,
): string[] {
  const kept: string[] = [];
  // The row that the next line may wrap from, and how many more may.
  let above: Row | undefined;
  let room = 0;
  lines.forEach((text, i) => {
    const row = rows.get(i);
    if (row) {
      kept.push(text);
      above = row;
      room = MAX_WRAPPED;
      return;
    }
    if (i >= start && isHeading(text)) {
      kept.push(columnWords(text));
      above = undefined;
      return;
    }
    const fact = factIn(text);
    if (above && room > 0 && !fact?.figure && wraps(above, text, repeats)) {
      kept.push(text);
      room--;
      return;
    }
    if (fact) kept.push(fact.text);
    above = undefined;
  });
  return kept;
}

/**
 * The statement's table, page by page, with the owner's details hidden. Empty
 * when no line begins with a date and holds an amount.
 */
export function statementTable(
  lines: PdfLine[],
  owner: { name: string; emails: string[] },
): string[] {
  const pages = layoutOf(lines);
  if (!pages.some((page) => page.rows.size > 0)) return [];
  const header = headerOf(pages);
  const mask = masker(header, owner);
  const repeats = repeatOf(header);
  return pages.flatMap((page) => tableOf(page, repeats)).map(mask);
}
