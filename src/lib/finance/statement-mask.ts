/**
 * What on a statement line is a figure and what is personal: dates and amounts
 * stay; account numbers, phones, emails, PAN and the owner's name are hidden.
 * Every pattern here runs on text a stranger wrote, so none may backtrack
 * badly: a repeated part always starts with something the one before cannot.
 */

const HIDDEN = "[hidden]";
/** Shortest unlabelled number taken for an account or customer number. */
const MIN_PLAIN = 8;
/** A masked number (`XX1234`) or a labelled one may be shorter. */
const MIN_MASKED = 5;
const MIN_LABELLED = 4;
const MAX_NUMBER = 24;
/** A header names a handful of numbers; more is noise that would cost time. */
const MAX_HEADER_NUMBERS = 50;

const MONTH = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]{0,6}";
const YEAR = "(?:\\d{4}|\\d{2})";
/** A date in any of the forms banks print. */
export const DATE_SOURCE = [
  `\\d{1,2}[/.-]\\d{1,2}[/.-]${YEAR}`,
  `\\d{1,2}[ /-]${MONTH}[ /,-]{1,2}${YEAR}`,
  `${MONTH}[ -]\\d{1,2}(?:, ?| )${YEAR}`,
  "\\d{4}-\\d{2}-\\d{2}",
]
  .map((form) => `(?<![\\w./-])(?:${form})(?![\\w]|[./-]\\d)`)
  // No capturing groups, so it can be put inside a larger pattern.
  .join("|");

const DIGITS = "(?:\\d{1,3}(?:,\\d{2,3})+|\\d+)";
/** `250.00`, `Rs.1,250.00`, `₹250.00 Cr`; not part of a date or longer number. */
export const MONEY_SOURCE =
  "(?:(?:(?<![a-z])(?:rs\\.?|inr)|₹) ?[+-]?|(?<![\\d./,]))" +
  `${DIGITS}\\.\\d{2}` +
  "(?:-| ?(?:\\((?:cr|dr)\\)|(?:cr|dr)(?![a-z])\\.?))?(?![\\w/]|[.,]\\d)";

const DATES = new RegExp(DATE_SOURCE, "gi");
const MONEY = new RegExp(MONEY_SOURCE, "gi");
const GROUPED = /(?<![\d./,])\d{1,3}(?:,\d{2,3})+(?![\d,])/g;

const bars = (found: string) => "|".repeat(found.length);

/**
 * The line with its dates and amounts blocked out, at the same length, so that
 * no search for a number can eat one or run across it.
 */
export function withoutFigures(line: string): string {
  return line.replace(DATES, bars).replace(MONEY, bars).replace(GROUPED, bars);
}

/** Runs of digits and mask characters, grouped by single spaces or hyphens. */
const CANDIDATE = /(?<![0-9A-Za-z])[0-9Xx*\u2022]+(?:[ -][0-9Xx*\u2022]+)*/g;
const MASK = /[Xx*\u2022]/;
/** A mobile or toll-free number written as one run. */
const PHONE_SHAPE = /^(?:(?:91|0)?[6-9]\d{9}|1(?:800|860)\d{6,7})$/;

/** The words a number is introduced by, read from just before it. */
const NOT_ACCOUNT =
  /(?:\b(?:phone|mobile|mob|tel|contact|helpline|toll[ -]?free|call(?: us)?(?: at| on)?|ifsc|micr|pin(?: ?code)?|gstin?|period|dated?|to|from)(?: ?(?:no\.?|number|code|#))?|\b(?:reward|loyalty|points)\b[^0-9]{0,20}) ?[:#.-]? ?$/i;
const ACCOUNT_LABEL =
  /(?:\ba\/c|\bacc?t?|\baccount|\bcard)(?: ?(?:no\.?|number|num\.?|#))?(?: ?ending(?: in| with)?)? ?[:#.-]? ?$/i;
const CUSTOMER_LABEL =
  /\b(?:crn|ucic|cif|cust|customer|relationship)(?: relationship)?(?: ?(?:id|no\.?|number|#))? ?[:#.-]? ?$/i;

export type Kind = "account" | "customer" | "plain" | "other";
export type FoundNumber = {
  value: string;
  kind: Kind;
  start: number;
  end: number;
};

/** The numbers in a line that may identify an account or a person. */
export function numbersIn(line: string): FoundNumber[] {
  const scratch = withoutFigures(line);
  const found: FoundNumber[] = [];
  for (const match of scratch.matchAll(CANDIDATE)) {
    const raw = match[0];
    const start = match.index;
    const end = start + raw.length;
    if (/[0-9A-Za-z]/.test(scratch[end] ?? "")) continue;
    const value = raw.replace(/[ -]/g, "");
    if (value.length < MIN_LABELLED || value.length > MAX_NUMBER) continue;
    if (!/\d{4}$/.test(value)) continue;
    const before = scratch
      .slice(Math.max(0, start - 200), start)
      .replace(/\s+/g, " ")
      .slice(-60);
    const kind: Kind = NOT_ACCOUNT.test(before)
      ? "other"
      : ACCOUNT_LABEL.test(before)
        ? "account"
        : CUSTOMER_LABEL.test(before)
          ? "customer"
          : PHONE_SHAPE.test(value)
            ? "other"
            : "plain";
    const least =
      kind === "account" || kind === "customer"
        ? MIN_LABELLED
        : MASK.test(value)
          ? MIN_MASKED
          : MIN_PLAIN;
    if (value.length >= least) found.push({ value, kind, start, end });
  }
  return found;
}

/**
 * A number as a bank may print it again: each digit may be a mask, and spaces
 * or hyphens may fall between digits.
 */
function numberPattern(value: string): RegExp {
  const body = [...value]
    .map((ch) => (/\d/.test(ch) ? `[${ch}Xx*\\u2022]` : "[Xx*\\u2022\\d]"))
    .join("[ -]?");
  return new RegExp(`(?<![0-9A-Za-z])${body}(?![0-9A-Za-z])`, "g");
}

/** The header's numbers worth looking for again, labelled ones first. */
function headerPatterns(header: string[]): RegExp[] {
  const all = header.flatMap(numbersIn);
  const labelled = all.filter(
    (n) => n.kind === "account" || n.kind === "customer",
  );
  // A short one could be an amount; the masked forms are caught by shape.
  const values = [
    ...labelled.filter((n) => n.value.length >= 6),
    ...all.filter((n) => n.value.length >= MIN_PLAIN),
  ].map((n) => n.value);
  return [...new Set(values)].slice(0, MAX_HEADER_NUMBERS).map(numberPattern);
}

const SHAPES = [
  // Email addresses.
  /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g,
  // Indian mobiles, together or as 5 and 5.
  /(?<!\d)(?:\+91[ -]?|0)?[6-9]\d{4}[ -]?\d{5}(?!\d)/g,
  // Mobiles grouped 4, 3 and 3.
  /(?<!\d)[6-9]\d{3}[ -]\d{3}[ -]\d{3}(?!\d)/g,
  // A landline after +91, or with its area code in brackets or in two halves.
  /\+91[ -]?\(?\d{2,4}\)?[ -]?\d{3,4}[ -]?\d{4}(?!\d)/g,
  /(?<!\d)0\d{2,4}[ -]\d{3,4}[ -]\d{4}(?!\d)/g,
  /\(0\d{2,4}\)[ -]?\d{3,4}[ -]?\d{3,4}(?!\d)/g,
  // Landlines with their area code, and toll-free numbers.
  /(?<!\d)0\d{2,4}[ -]\d{6,8}(?!\d)/g,
  /(?<!\d)1[ -]?8(?:00|60)[ -]?\d{3}[ -]?\d{3,4}(?!\d)/g,
  // PAN.
  /(?<![A-Za-z0-9])[A-Z]{5}[0-9]{4}[A-Z](?![A-Za-z0-9])/g,
];

const escapeRe = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/** `sample`, or its start down to `least` letters, as a cut column prints it. */
function cutShort(part: string, least: number): string {
  const rest = [...part.slice(least)].reduceRight(
    (tail, ch) => `(?:${escapeRe(ch)}${tail})?`,
    "",
  );
  return escapeRe(part.slice(0, least)) + rest;
}

const word = (body: string) =>
  new RegExp(`(?<!\\p{L})(?:${body})(?!\\p{L})`, "giu");

/** The owner's name: whole, joined, reversed, by part and cut short. */
function namePatterns(name: string): RegExp[] {
  const all = name.trim().split(/\s+/).filter(Boolean);
  if (all.length === 0) return [];
  const parts = all
    .flatMap((part) => part.split("."))
    .filter((part) => part.length >= 3)
    .slice(0, 6);
  const patterns = [word(all.map(escapeRe).join("\\s*"))];
  for (const first of parts) {
    patterns.push(word(cutShort(first, Math.min(4, first.length))));
    for (const second of parts) {
      if (first === second) continue;
      const join = `${escapeRe(first)}[\\s._-]*`;
      // Both whole: found even inside a longer run, as in a UPI ID.
      patterns.push(new RegExp(join + escapeRe(second), "giu"));
      patterns.push(word(join + cutShort(second, 2)));
    }
  }
  return patterns;
}

type Span = { start: number; end: number };

/**
 * A short run of digits alone in its column is a whole-rupee amount, even when
 * the text before it ends in a word like `card`.
 */
function isColumnFigure(line: string, { start, end }: Span): boolean {
  return (
    /^\d{1,7}$/.test(line.slice(start, end)) &&
    line.slice(Math.max(0, start - 2), start) === "  " &&
    /^(?: ?(?:cr|dr))?(?: {2}|$)/i.test(line.slice(end, end + 5))
  );
}

function matches(text: string, patterns: RegExp[]): Span[] {
  return patterns.flatMap((pattern) =>
    [...text.matchAll(pattern)].map((m) => ({
      start: m.index,
      end: m.index + m[0].length,
    })),
  );
}

/**
 * Replaces each span with `[hidden]`, keeping what follows in its column: a
 * difference in length is made up at the next spaces.
 */
function hide(text: string, spans: Span[]): string {
  const merged: Span[] = [];
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
    else merged.push({ ...span });
  }

  let out = "";
  let at = 0;
  // How many characters longer the output is than the text it came from.
  let shift = 0;
  const copy = (end: number) => {
    for (; at < end; at++) {
      const ch = text[at];
      if (ch === " " && shift < 0) {
        out += " ".repeat(-shift);
        shift = 0;
      }
      // A single space between words stays: only one of a run of spaces goes.
      if (ch === " " && shift > 0 && text[at + 1] === " ") shift--;
      else out += ch;
    }
  };
  for (const { start, end } of merged) {
    copy(start);
    out += HIDDEN;
    shift += HIDDEN.length - (end - start);
    at = end;
  }
  copy(text.length);
  return out.trimEnd();
}

/**
 * A function that hides personal details in a line, given the statement's
 * header and its owner.
 */
export function masker(
  header: string[],
  owner: { name: string; emails: string[] },
): (line: string) => string {
  const emails = owner.emails
    .map((email) => email.trim())
    .filter(Boolean)
    .map((email) => new RegExp(escapeRe(email), "gi"));
  const known = headerPatterns(header);
  const names = namePatterns(owner.name);

  return (line) => {
    const scratch = withoutFigures(line);
    const own = numbersIn(line).filter(
      (n) =>
        MASK.test(n.value) ||
        ((n.kind === "account" || n.kind === "customer") &&
          !isColumnFigure(line, n)),
    );
    return hide(line, [
      ...own,
      ...matches(scratch, [...SHAPES, ...known]),
      ...matches(line, [...emails, ...names]),
    ]);
  };
}
