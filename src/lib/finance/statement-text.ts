/**
 * Which of the owner's accounts a statement is for, and the statement's table
 * with the owner's personal details hidden before the AI sees it. This is the
 * privacy boundary of statement checking, so it sends only what it knows to be
 * the table: column headings, rows, their wrapped narration, and the words and
 * figures of balance and period lines. Everything else is dropped.
 */

import {
  DATE_SOURCE,
  hide,
  MONEY_SOURCE,
  masker,
  numbersIn,
  type Part,
  type Span,
  withoutFigures,
  wrappedMasker,
} from "./statement-mask";
import type { PdfLine } from "./statement-pdf";

/** Wrapped lines of narration that may follow a row. */
const MAX_WRAPPED = 4;
/** Characters a column may wander and still be the same column. */
const COLUMN_SLACK = 2;
/** Rows this close together, laid out alike, look like a table of their own. */
const STRETCH = MAX_WRAPPED + 1;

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
/** A cell that is a balance's name and nothing more. */
const BALANCE_LABEL = new RegExp(
  `^(?!payment due)(?:${BALANCE_NAMES})(?: ?\\((?:rs\\.?|inr|₹)\\))?$`,
  "i",
);
/** A cell that is one figure and nothing more. */
const FIGURE_CELL =
  /^(?:(?:rs\.?|inr|₹) ?)?[+-]?(?:\d{1,3}(?:,\d{2,3})+|\d{1,7})(?:\.\d{2})?(?: ?(?:\((?:cr|dr)\)|(?:cr|dr)\.?))?$/i;
/** A currency or a Cr/Dr mark printed apart from its figure. */
const CURRENCY = /^(?:rs\.?|inr|₹)$/i;
const MARK = /^(?:\((?:cr|dr)\)|(?:cr|dr)\.?)$/i;
/** The words a box's labels are made of. A title has others: `Card Summary`. */
const LABEL_WORDS = new Set(
  "opening closing previous total min minimum amount amt balance bal due dues outstanding last payment payments purchase purchases credit credits debit debits charges limit card number no date net current of rs inr".split(
    " ",
  ),
);
/** Half of `Minimum Amount Due`, whatever else its cell says. */
const MINIMUM = /\bmin(?:imum)?\b/i;
/**
 * Words that, above a label, make it name a different figure. Those for an
 * earlier figure change nothing under a label that says it is one.
 */
const EARLIER = /\b(?:previous|opening|last|past)\b/i;
const SAYS_EARLIER = /\b(?:previous|opening)\b/i;
/** The signs a box may print between its figures. */
const OPERATOR = /^[+=−-]$/;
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
  "date dt value txn tran transaction posting post narration description particulars details remarks ref reference no number chq cheque instrument id mode type debit credit withdrawal withdrawals deposit deposits amount amt balance closing running serial sl sr s dr cr rs inr merchant category branch code reward points of in debits credits purchase purchases payment payments charge charges init br sol".split(
    " ",
  ),
);
const MONEY_WORDS =
  "debits?|credits?|withdrawals?|deposits?|amount|amt|balance|purchases?|payments?|charges?|dr|cr";
const MONEY_COLUMN = new RegExp(`\\b(?:${MONEY_WORDS})\\b`, "i");
const MONEY_COLUMNS = new RegExp(MONEY_COLUMN.source, "gi");
const NARRATION_COLUMN =
  /\b(?:narration|description|particulars|details|remarks|merchant|transactions?)\b/i;
/** Words of a summary box, which names no table. */
const SUMMARY_BOX =
  /\b(?:due|limit|minimum|outstanding)\b|\bstatement +(?:date|period)\b|\b(?:account|card) +(?:details|summary)\b/i;

/** A row's columns: where each starts, and where its amounts end. */
type Row = {
  date: number;
  narration: number | undefined;
  reference: number | undefined;
  ends: number[];
};

/** The line as a row, or null: it must begin with a date and hold an amount. */
export function rowIn(text: string): Row | null {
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
  !SUMMARY_BOX.test(text) &&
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

/** A line that holds column words and nothing else. */
export const isColumnLine = (text: string) =>
  /\p{L}/u.test(text) &&
  !/\d/.test(text) &&
  text.trim().split(/\s+/).every(isColumnWord);

type Headings = {
  /** Lines that are column headings, or a part of one. */
  lines: Set<number>;
  /** The first and last line of the heading that opens the table. */
  opening: [number, number] | undefined;
};

/**
 * A page's headings. Adjacent lines of column words are read together, since
 * banks print one heading over two or three lines.
 */
export function headingsIn(page: string[]): Headings {
  const lines = new Set<number>();
  let opening: [number, number] | undefined;
  for (let from = 0; from < page.length; ) {
    let to = from;
    while (to < page.length && isColumnLine(page[to])) to++;
    const block = to > from;
    if (!block) to = from + 1;
    const joined = page.slice(from, to).join("  ");
    if (block ? MONEY_COLUMN.test(joined) : isHeading(joined)) {
      for (let i = from; i < to; i++) lines.add(i);
    }
    if (isTableHeading(joined)) opening ??= [from, to - 1];
    from = to;
  }
  return { lines, opening };
}

/** Lays the kept parts of a line back at their own character positions. */
function keepParts(parts: { at: number; text: string }[]): string {
  let out = "";
  for (const { at, text } of parts) out = out.padEnd(at) + text;
  return out;
}

/** A heading as its column words only: anything else beside it is blanked. */
function columnWords(text: string): string {
  const parts = [...text.matchAll(/\S+/g)]
    .filter((m) => /[\p{L}₹]/u.test(m[0]) && isColumnWord(m[0]))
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
export function factIn(text: string): { text: string; figure: boolean } | null {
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

const cellsOf = (text: string) =>
  [...text.matchAll(PIECE)].filter((m) => !OPERATOR.test(m[0]));

type BoxCell = { at: number; text: string; from: number };
type Column = { at: number; end: number; above: string; below: string };

/** Whether a cell above a label may be the first half of it. */
function partOfLabel(text: string): boolean {
  const words = text.toLowerCase().match(/\p{L}+/gu) ?? [];
  return (
    MINIMUM.test(text) ||
    (words.length > 0 && words.every((word) => LABEL_WORDS.has(word)))
  );
}

/** The label cells of one line, or of two, gathered into columns. */
function labelColumns(
  above: { 0: string; index: number }[],
  labels: string,
): Column[] | null {
  const columns: Column[] = cellsOf(labels).map((m) => ({
    at: m.index,
    end: m.index + m[0].length,
    above: "",
    below: m[0],
  }));
  for (const { 0: text, index } of above) {
    const end = index + text.length;
    const [under, more] = columns.filter((c) => index < c.end && end > c.at);
    if (more) return null;
    if (under) {
      under.at = Math.min(under.at, index);
      under.above = text;
    } else if (partOfLabel(text)) {
      columns.push({ at: index, end, above: text, below: "" });
    }
  }
  return columns.sort((a, b) => a.at - b.at);
}

/**
 * The balance a column's labels name, or null. Words above that don't make a
 * longer label are a title, unless they would change which balance it is.
 */
function balanceName({ above, below }: Column): string | null {
  const joined = `${above} ${below}`.trim();
  if (BALANCE_LABEL.test(joined)) return joined;
  const changed =
    MINIMUM.test(above) || (EARLIER.test(above) && !SAYS_EARLIER.test(below));
  return !changed && BALANCE_LABEL.test(below) ? below : null;
}

/** The figure line's cells, each figure with the currency and mark beside it. */
function figureCells(line: string): BoxCell[] {
  const found: BoxCell[] = [];
  let unit: number | undefined;
  for (const { 0: text, index } of cellsOf(line)) {
    const last = found.at(-1);
    if (CURRENCY.test(text)) unit ??= index;
    else if (MARK.test(text) && last) last.text += ` ${text}`;
    else {
      found.push({ at: unit ?? index, text, from: index });
      unit = undefined;
    }
  }
  return found;
}

/**
 * A summary box's balance labels, each with the figure printed under it. Null
 * unless every cell stands in one label's column and each balance has exactly
 * one figure: a wrong pairing would give a balance the statement does not.
 */
export function boxedFacts(
  above: string,
  labels: string,
  figures: string,
): string | null {
  if (/\d/.test(labels)) return null;
  // A line of figures, or the table's own heading, is no first line of labels,
  // though a `Minimum` on it still belongs to what is under it.
  const other = /\d/.test(above) || isTableHeading(above);
  const upper = cellsOf(above).filter((m) => !other || MINIMUM.test(m[0]));
  const columns = labelColumns(upper, labels);
  const values = figureCells(figures);
  if (!columns) return null;
  const facts: string[] = [];
  let placed = 0;
  for (const [i, column] of columns.entries()) {
    const from = column.at - COLUMN_SLACK;
    const to = (columns[i + 1]?.at ?? Infinity) - COLUMN_SLACK;
    const under = values.filter(
      (v) => v.at >= from && v.at < to && v.from < to,
    );
    if (under.length === 0) return null;
    placed += under.length;
    const name = balanceName(column);
    if (name === null) continue;
    if (under.length > 1 || !FIGURE_CELL.test(under[0].text)) return null;
    facts.push(`${name} ${under[0].text}`);
  }
  return placed === values.length ? facts.join("   ") || null : null;
}

/** Whether a line prints a total due whose first word, `Minimum`, is above. */
function underMinimum(above: string, line: string): boolean {
  // A line with its own figure is complete: it is no half of this one.
  if (MONEY.test(above) || WHOLE.test(above)) return false;
  const due = /\b(?:total )?(?:amount )?dues?\b/i.exec(line);
  return (
    !!due &&
    [...above.matchAll(PIECE)].some(
      (m) =>
        // A whole `Minimum Amount Due` above says nothing of this line.
        MINIMUM.test(m[0]) &&
        !/\bdues?\b/i.test(m[0]) &&
        m.index < due.index + due[0].length &&
        m.index + m[0].length > due.index,
    )
  );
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

type Page = {
  lines: string[];
  headings: Set<number>;
  /** Where the header ends on the page that opens the table. */
  start: number;
  rows: Map<number, Row>;
  /** Lines laid out as rows that are not taken for rows. */
  others: Map<number, Row>;
};

type Layout = {
  pages: Page[];
  /** The page with the first table heading, or -1 when there is none. */
  opening: number;
  /** False when a row would be left out: the statement is then refused. */
  whole: boolean;
};

/** The columns of the rows taken so far and of the headings over them. */
function tableColumns() {
  const dates: number[] = [];
  const narrations: number[] = [];
  const ends = new Set<number>();
  /** From where to where each money word of a heading stands. */
  const spans: [number, number][] = [];
  /** One row of each layout, so that comparing stays quick. */
  const shapes = new Map<string, Row>();
  const known = (list: number[], value: number) => {
    if (!list.includes(value)) list.push(value);
  };
  return {
    heading(text: string) {
      for (const m of text.matchAll(MONEY_COLUMNS)) {
        spans.push([m.index, m.index + m[0].length]);
      }
    },
    row({ date, narration, ends: found }: Row) {
      known(dates, date);
      if (narration !== undefined) known(narrations, narration);
      for (const end of found) ends.add(end);
    },
    /** Keeps a row's own shape, to know it again on a page set differently. */
    shape(row: Row) {
      const { date, narration, ends: found } = row;
      shapes.set(`${date} ${narration} ${found.join()}`, row);
    },
    /** A row taken before, moved sideways as a whole. */
    moved: (row: Row) =>
      !dates.some((date) => near(date, row.date)) &&
      [...shapes.values()].some(
        (other) =>
          row.narration !== undefined &&
          other.narration !== undefined &&
          near(row.narration - row.date, other.narration - other.date) &&
          row.ends.some((end) =>
            other.ends.some((from) => near(end - row.date, from - other.date)),
          ),
      ),
    /** Dated as the rows are, with an amount in one of their money columns. */
    alike: (row: Row) =>
      dates.some((date) => near(date, row.date)) &&
      row.ends.some(
        (end) =>
          [...ends].some((other) => near(other, end)) ||
          spans.some(
            ([from, to]) =>
              end >= from - COLUMN_SLACK && end <= to + COLUMN_SLACK,
          ),
      ),
    narrated: ({ narration }: Row) =>
      narration !== undefined &&
      narrations.some((other) => near(other, narration)),
  };
}

/** Whether two rows close together share their columns. */
function hasStretch(rows: Map<number, Row>): boolean {
  return [...rows].some(([i, row]) =>
    Array.from({ length: STRETCH }, (_, step) => rows.get(i + step + 1)).some(
      (next) =>
        next &&
        near(next.date, row.date) &&
        next.ends.some((end) => row.ends.some((other) => near(other, end))),
    ),
  );
}

/** A line shortly under a heading that did not open the table. */
const underHeading = (page: Page, i: number) =>
  [i - 1, i - 2].some(
    (above) => page.headings.has(above) && !SUMMARY_BOX.test(page.lines[above]),
  );

/**
 * Each page's rows and where its table starts. The first table heading in the
 * document opens the table: nothing above it is a row. A later page without a
 * heading, and lines above a later page's heading, are rows only when laid out
 * like the rows before. Whatever else looks like a row of the same table means
 * the statement was not understood, and `whole` is false.
 */
function layoutOf(lines: PdfLine[]): Layout {
  const texts = pagesOf(lines);
  const headings = texts.map(headingsIn);
  const opening = headings.findIndex((found) => found.opening);
  const columns = tableColumns();

  const pages = texts.map((page, number): Page => {
    const { lines: heads, opening: own } = headings[number];
    const rows = new Map<number, Row>();
    const others = new Map<number, Row>();
    if (own) for (let i = own[0]; i <= own[1]; i++) columns.heading(page[i]);
    page.forEach((text, i) => {
      const row = rowIn(text);
      if (!row) return;
      // A dated line right under a summary box belongs to the box.
      const boxed = heads.has(i - 1) && SUMMARY_BOX.test(page[i - 1]);
      // With no heading anywhere, page 1's rows still mark where it starts.
      const taken =
        opening < 0
          ? number === 0
          : number < opening || (number === opening && i < (own?.[0] ?? 0))
            ? false
            : (own !== undefined && i > own[1]) || columns.alike(row);
      if (!taken || boxed) {
        others.set(i, row);
        return;
      }
      rows.set(i, row);
      columns.row(row);
      columns.shape(row);
    });
    const [first] = rows.keys();
    const start =
      own?.[0] ??
      (first === undefined ? page.length : headingAbove(page, first));
    return { lines: page, headings: heads, start, rows, others };
  });

  // Judged once every row is known, the later pages' too.
  const above = pages
    .slice(0, opening + 1)
    .flatMap((page) => [...page.others].map(([i, row]) => ({ page, i, row })));
  // A later page whose only rows are laid out differently has moved columns.
  const moved = pages
    .slice(opening + 1)
    .some(
      (page) =>
        page.rows.size === 0 &&
        [...page.others].some(
          ([i, row]) => row.narration !== undefined && !factIn(page.lines[i]),
        ),
    );
  const whole =
    !moved &&
    !pages
      .slice(opening + 1)
      .some((page) => [...page.others.values()].some(columns.moved)) &&
    !pages.some((page) => hasStretch(page.others)) &&
    above.filter(({ row }) => columns.alike(row)).length < 2 &&
    !above.some(({ page, i }) => underHeading(page, i)) &&
    // One line that reads as a row of this table, wherever it was left out.
    !pages.some((page) =>
      [...page.others.values()].some(
        (row) => columns.alike(row) && columns.narrated(row),
      ),
    );
  return { pages, opening, whole };
}

/** Everything above the first table: where the account and the owner are named. */
function headerOf({ pages, opening }: Layout): string[] {
  // With no table heading anywhere, only page 1 is looked at.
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

/** The line with `spans` blocked out, at the same length. */
const barred = (line: string, spans: Span[]) =>
  spans.reduce(
    (text, { start, end }) =>
      text.slice(0, start) +
      "|".repeat(end - start) +
      text.slice(end, text.length),
    line,
  );

/**
 * The ways a row's narration may run into the lines under it: its dated line
 * cut after each of its pieces, since a reference may stand beside it, then
 * every line that could be sent as its wrapped narration. Dates and amounts
 * are blocked out in `view`, so none is ever part of a number.
 */
function narrationRuns(
  { lines, rows }: Page,
  at: number,
  row: Row,
  money: Span[],
): { view: string[]; runs: Part[][] } {
  const view: string[] = [];
  const columns = MONEY.test(lines[at])
    ? []
    : wholeFigures(lines[at], money).columns;
  view[at] = barred(withoutFigures(lines[at]), columns);
  // Not `row.narration` alone: a narration of digits is not taken for one.
  const dated = ROW_START.exec(lines[at])?.[0].length ?? 0;
  const found = view[at].slice(dated).search(/[^\s|]/);
  if (found < 0) return { view, runs: [] };
  const from = dated + found;

  const wrapped: Part[] = [];
  for (let i = at + 1; i <= at + MAX_WRAPPED && i < lines.length; i++) {
    const text = lines[i];
    const start = text.search(/\S/);
    const narrated =
      near(start, from) ||
      (row.narration !== undefined && near(start, row.narration)) ||
      start === row.reference;
    if (rows.has(i) || ROW_START.test(text) || !narrated) break;
    view[i] = withoutFigures(text);
    // Money after the narration is left off, so it blocks no later line.
    const end = view[i].replace(/[\s|]+$/, "").length;
    if (end > start) wrapped.push({ line: i, start, end });
  }
  if (wrapped.length === 0) return { view, runs: [] };

  const pieces = view[at].slice(from).replaceAll("|", " ").matchAll(PIECE);
  const runs = [...pieces].map((piece) => [
    { line: at, start: from, end: from + piece.index + piece[0].length },
    ...wrapped,
  ]);
  return { view, runs };
}

/** A page's lines with the parts of any number broken over them hidden. */
function withoutBroken(
  page: Page,
  find: ReturnType<typeof wrappedMasker>,
  money: Span[],
): string[] {
  const spans = new Map<number, Span[]>();
  for (const [at, row] of page.rows) {
    const { view, runs } = narrationRuns(page, at, row, money);
    for (const parts of runs) {
      for (const [line, found] of find(view, parts)) {
        spans.set(line, [...(spans.get(line) ?? []), ...found]);
      }
    }
  }
  return page.lines.map((text, i) => {
    const found = spans.get(i);
    return found ? hide(text, found) : text;
  });
}

/**
 * One page's lines that may be sent, before masking. `inside` says whether a
 * line is within the table, where headings are sent.
 */
function tableOf(
  { lines, headings, rows }: Page,
  /** The same lines as they are sent, wrapped numbers already hidden. */
  shown: string[],
  inside: (i: number) => boolean,
  repeats: (text: string) => boolean,
): string[] {
  const kept: string[] = [];
  // The row that the next line may wrap from, and how many more may.
  let above: Row | undefined;
  let room = 0;
  lines.forEach((text, i) => {
    const row = rows.get(i);
    if (row) {
      kept.push(shown[i]);
      above = row;
      room = MAX_WRAPPED;
      return;
    }
    // The figure line under the labels names nothing, so it is not sent again.
    const over = lines[i - 1] ?? "";
    const boxed = rows.has(i + 1)
      ? null
      : boxedFacts(over, text, lines[i + 1] ?? "");
    if (boxed) {
      kept.push(boxed);
      above = undefined;
      return;
    }
    const heading = inside(i) && headings.has(i);
    const fact = factIn(text);
    // A wrapped line may be made of column words too, such as `payment`.
    if (
      above &&
      room > 0 &&
      !fact?.figure &&
      !(heading && isHeading(text)) &&
      wraps(above, text, repeats)
    ) {
      kept.push(shown[i]);
      room--;
      return;
    }
    if (heading) {
      kept.push(columnWords(text));
      above = undefined;
      return;
    }
    if (fact && !underMinimum(over, text)) kept.push(fact.text);
    above = undefined;
  });
  return kept;
}

/** Where the money words of the headings stand. */
const moneySpans = ({ pages }: Layout): Span[] =>
  pages.flatMap(({ lines, headings }) =>
    [...headings]
      .filter((i) => !SUMMARY_BOX.test(lines[i]))
      .flatMap((i) =>
        [...lines[i].matchAll(MONEY_COLUMNS)].map((m) => ({
          start: m.index,
          end: m.index + m[0].length,
        })),
      ),
  );

/**
 * The whole-rupee figures on a line, and those of them that are money: at most
 * an amount and a balance, standing under a money heading.
 */
function wholeFigures(text: string, money: Span[]) {
  const figures = [...text.matchAll(WHOLES)].map((m) => ({
    start: m.index,
    end: m.index + m[0].length,
  }));
  // Only the last two, so a number before them is never kept.
  const columns = figures
    .slice(-2)
    .filter(({ start, end }) =>
      money.some(
        (heading) =>
          start <= heading.end + COLUMN_SLACK &&
          end >= heading.start - COLUMN_SLACK,
      ),
    );
  return { figures, columns };
}

/**
 * A line with its personal details hidden. In whole rupees only the columns
 * tell a figure from part of a number, so the figures of a row or a balance
 * line that stand under a money heading are left alone. Null when a row's last
 * figure would still be hidden: it can't be told which it is.
 */
function hidden(
  text: string,
  mask: ReturnType<typeof masker>,
  money: Span[],
): string | null {
  const isRow = ROW_START.test(text);
  if (MONEY.test(text) || !(isRow || text.search(LABEL) >= 0)) {
    return mask(text);
  }
  const { figures, columns } = wholeFigures(text, money);
  const sent = mask(text, columns);
  const last = figures.at(-1);
  const lost =
    isRow && last && !sent.endsWith(text.slice(last.start).trimEnd());
  return lost ? null : sent;
}

/**
 * The statement's table, page by page, with the owner's details hidden. Empty,
 * so that nothing is sent, when there is no table heading or no row, when any
 * row would have to be left out, or when a row's figure can't be told from a
 * number to be hidden. `others` are the lines about the PDF's other accounts,
 * whose numbers are hidden too.
 */
export function statementTable(
  lines: PdfLine[],
  owner: { name: string; emails: string[] },
  others: string[] = [],
): string[] {
  const layout = layoutOf(lines);
  const { pages, opening, whole } = layout;
  if (opening < 0 || !whole) return [];
  if (!pages.some((page) => page.rows.size > 0)) return [];
  const header = headerOf(layout);
  const known = [...header, ...others];
  const mask = masker(known, owner);
  const repeats = repeatOf(header);
  const money = moneySpans(layout);
  const broken = wrappedMasker(known, owner);
  const sent = pages
    .flatMap((page, number) =>
      tableOf(
        page,
        withoutBroken(page, broken, money),
        (i) => number > opening || (number === opening && i >= page.start),
        repeats,
      ),
    )
    .map((text) => hidden(text, mask, money));
  return sent.every((line) => line !== null) ? sent : [];
}
