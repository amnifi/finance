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

const DATE = new RegExp(DATE_SOURCE, "i");
const DATES = new RegExp(DATE_SOURCE, "gi");
const MONEY = new RegExp(MONEY_SOURCE, "i");
/** A serial number, then the date a row begins with. */
const ROW_START = new RegExp(
  `^\\s*(?:(?=${DATE_SOURCE})|\\d{1,4}[.)]?\\s+(?=${DATE_SOURCE}))`,
  "i",
);
/** An amount without paise: only trusted in a line that begins with a date. */
const WHOLE =
  /(?<=\s|₹|(?<![a-z])(?:rs\.?|inr))(?:\d{1,3}(?:,\d{2,3})+|\d{1,7})(?= ?(?:cr|dr)(?![a-z])| {2}|\s*$)/i;

/** The names banks give a balance, a total or the period. */
const LABEL =
  /(?<![a-z/])(?:opening bal(?:ance|\.)?|closing bal(?:ance|\.)?|balance [bc]\/f|[bc]\/f|brought forward|carried forward|previous (?:balance|dues?)|last statement balance|total amount due|total dues?|total amount|total|minimum (?:amount )?due|amount due|payment due|statement period|period)(?![a-z])/gi;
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

/** Where the date of a row starts, or null if the line is not a row. */
function rowDateColumn(text: string): number | null {
  const start = ROW_START.exec(text);
  if (!start) return null;
  const rest = text.slice(start[0].length).replace(DATES, " ");
  return MONEY.test(rest) || WHOLE.test(rest) ? start[0].length : null;
}

const isRow = (text: string) => rowDateColumn(text) !== null;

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
      parts.push({
        at: index + label.index,
        text: piece.slice(label.index, values.end),
      });
      figure ||= values.figure;
      done = values.end;
    }
  }
  return named ? { text: keepParts(parts), figure } : null;
}

/**
 * Where a page's table starts: the column heading above its first row, or that
 * row itself. Null for a page without rows.
 */
function tableStart(page: string[]): number | null {
  const first = page.findIndex(isRow);
  if (first < 0) return null;
  // An opening balance or a second line of headings may sit between.
  for (let i = first - 1; i >= Math.max(0, first - 4); i--) {
    if (isHeading(page[i])) return i;
    const words = page[i].trim().split(/\s+/);
    if (!factIn(page[i]) && !words.every(isColumnWord)) break;
  }
  return first;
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

/** Page 1 above its table: where the account and the owner are named. */
function headerOf(lines: PdfLine[]): string[] {
  const page = pagesOf(lines)[0] ?? [];
  return page.slice(0, tableStart(page) ?? page.length);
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
  for (const line of headerOf(lines)) {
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

/** One page's lines that may be sent, before masking. */
function tableOf(page: string[]): string[] {
  const start = tableStart(page) ?? page.length;
  const kept: string[] = [];
  let dateColumn = 0;
  // How many more lines may wrap from the row above; none until a row.
  let wraps = 0;
  page.forEach((text, i) => {
    const column = rowDateColumn(text);
    const inside = i >= start;
    if (inside && column !== null) {
      kept.push(text);
      dateColumn = column;
      wraps = MAX_WRAPPED;
      return;
    }
    if (inside && isHeading(text)) {
      kept.push(columnWords(text));
      wraps = 0;
      return;
    }
    const fact = factIn(text);
    const wrapped =
      wraps > 0 && text.search(/\S/) > dateColumn && !DATE.test(text);
    if (wrapped && !fact?.figure) {
      kept.push(text);
      wraps--;
      return;
    }
    if (fact) kept.push(fact.text);
    wraps = 0;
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
  const pages = pagesOf(lines);
  if (!pages.some((page) => page.some(isRow))) return [];
  const mask = masker(headerOf(lines), owner);
  return pages.flatMap(tableOf).map(mask);
}
