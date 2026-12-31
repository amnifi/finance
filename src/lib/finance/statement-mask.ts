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
/**
 * How far apart, in characters, the last short group of a number may stand, or
 * the parts of one with no card's shape. Money columns are wider apart.
 */
const NEAR = 12;
/** What may stand between the parts of a number: any space or dash, `.`, `/`. */
const SEP = "[\\s./\\p{Pd}\\u2212]";
/** Digits in a number recognised by its short groups alone. */
const MIN_SHORT = 9;
const MAX_SHORT = 18;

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

/**
 * Runs of digits and mask characters, joined by single spaces, dashes or
 * slashes. A label may be printed hard against its number.
 */
const CANDIDATE =
  /(?:(?<![0-9A-Za-z])|(?<=\b(?:a\/c|acc?t|account|card)(?: ?(?:no|number)\.?)?))[0-9Xx*\u2022]+(?:[\s/\p{Pd}\u2212][0-9Xx*\u2022]+)*/giu;
/** Groups however far apart: a PDF's own spacing says nothing of where one ends. */
const CHAIN = new RegExp(`[0-9Xx*\\u2022]+(?:${SEP}+[0-9Xx*\\u2022]+)*`, "gu");
const GROUP = /[0-9Xx*\u2022]+/g;
const MASK = /[Xx*\u2022]/;
const MASKED_GROUP = /[Xx*\u2022]{2}/;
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

/** The words just before a position, as one line. */
const wordsBefore = (line: string, at: number) =>
  line
    .slice(Math.max(0, at - 200), at)
    .replace(/\s+/g, " ")
    .slice(-60);

export type Span = { start: number; end: number };

/**
 * The last group of a run of short, near-equal groups close together, long
 * enough to be an account number: `501 001 234 123 4`. `i` when there is none.
 */
function shortRunEnd(
  groups: RegExpExecArray[],
  i: number,
  near: (at: number) => boolean,
): number {
  const length = (at: number) => groups[at]?.[0].length ?? 0;
  let [end, size, least, most] = [i, length(i), length(i), length(i)];
  if (least < 2 || most > 5) return i;
  while (near(end + 1) && size < MAX_SHORT) {
    const next = length(end + 1);
    if (next > most + 1 || next < most - 1 || next < least - 1) break;
    if (next < 2 || next > 5) break;
    [least, most] = [Math.min(least, next), Math.max(most, next)];
    size += length(++end);
  }
  // The last group may be what is left over.
  if (near(end + 1) && length(end + 1) < least) size += length(++end);
  const enough = end - i >= 2 && size >= MIN_SHORT && size <= MAX_SHORT;
  return enough ? end : i;
}

/**
 * The last group of the number starting at group `i`, or `i` when none does.
 * Cards and accounts print as fours, or 4-6-5 and 4-6-4; a column of figures
 * beside them does not make that shape.
 */
function lastGroup(line: string, groups: RegExpExecArray[], i: number): number {
  const length = (at: number) => groups[at]?.[0].length ?? 0;
  const near = (at: number) =>
    !!groups[at] &&
    groups[at].index - (groups[at - 1].index + length(at - 1)) <= NEAR;

  let last = i;
  if (length(i) === 4 && length(i + 1) === 6) {
    if (length(i + 2) === 4 || length(i + 2) === 5) last = i + 2;
  } else if (length(i) === 4 && length(i + 1) === 4) {
    if (length(i + 2) === 4) {
      // Twelve digits are a number; a fourth group of four completes a card.
      last = i + (length(i + 3) === 4 ? 3 : 2);
      let size = (last - i + 1) * 4;
      while (near(last + 1) && length(last + 1) <= 4 && size < MAX_NUMBER) {
        size += length(++last);
        if (length(last) < 4) break;
      }
    } else if (length(i + 2) < 4 && near(i + 2)) {
      last = i + 2;
    }
  }

  last = Math.max(last, shortRunEnd(groups, i, near));

  // Only the first group in a CHAIN can follow a label. Later groups
  // follow digits or masks and separators, so skip rescanning their prefix.
  if (
    MASKED_GROUP.test(groups[i][0]) ||
    (i === 0 && ACCOUNT_LABEL.test(wordsBefore(line, groups[i].index)))
  ) {
    let end = i;
    let size = length(i);
    while (near(end + 1) && size + length(end + 1) <= MAX_NUMBER) {
      size += length(++end);
    }
    if (size > MIN_PLAIN) last = Math.max(last, end);
  }
  return last;
}

/** Card and account numbers printed in groups, however they are spaced. */
function groupedNumbers(scratch: string): (Span & { value: string })[] {
  return [...scratch.matchAll(CHAIN)].flatMap((chain) => {
    const groups = [...chain[0].matchAll(GROUP)];
    for (const group of groups) group.index += chain.index;
    const found: (Span & { value: string })[] = [];
    for (let i = 0; i < groups.length; i++) {
      const last = lastGroup(scratch, groups, i);
      if (last === i) continue;
      const parts = groups.slice(i, last + 1);
      const value = parts.map((g) => g[0]).join("");
      // Words such as `x x x` make no number.
      if (/\d{2}/.test(value)) {
        const end = groups[last].index + groups[last][0].length;
        found.push({ value, start: groups[i].index, end });
      }
      i = last;
    }
    return found;
  });
}

function kindOf(value: string, before: string): Kind {
  if (NOT_ACCOUNT.test(before)) return "other";
  if (ACCOUNT_LABEL.test(before)) return "account";
  if (CUSTOMER_LABEL.test(before)) return "customer";
  return PHONE_SHAPE.test(value) ? "other" : "plain";
}

/** The numbers in a line that may identify an account or a person. */
export function numbersIn(line: string): FoundNumber[] {
  const scratch = withoutFigures(line);
  const grouped = groupedNumbers(scratch);
  const single = [...scratch.matchAll(CANDIDATE)].flatMap((match) => {
    const start = match.index;
    const end = start + match[0].length;
    if (/[0-9A-Za-z]/.test(scratch[end] ?? "")) return [];
    if (grouped.some((g) => start < g.end && end > g.start)) return [];
    const value = match[0].replace(/[^0-9Xx*\u2022]/g, "");
    return [{ value, start, end }];
  });
  return [...grouped, ...single]
    .sort((a, b) => a.start - b.start)
    .flatMap((number) => {
      const { value, start } = number;
      if (value.length < MIN_LABELLED || value.length > MAX_NUMBER) return [];
      if (!/\d{4}$/.test(value)) return [];
      const kind = kindOf(value, wordsBefore(scratch, start));
      const least =
        kind === "account" || kind === "customer"
          ? MIN_LABELLED
          : MASK.test(value)
            ? MIN_MASKED
            : MIN_PLAIN;
      return value.length >= least ? [{ ...number, kind }] : [];
    });
}

/**
 * A number as a bank may print it again: each digit may be a mask, and any
 * separator may fall between digits.
 */
function numberPattern(value: string): RegExp {
  const body = [...value]
    .map((ch) => (/\d/.test(ch) ? `[${ch}Xx*\\u2022]` : "[Xx*\\u2022\\d]"))
    .join(`${SEP}*`);
  return new RegExp(`(?<![0-9A-Za-z])${body}(?![0-9A-Za-z])`, "gu");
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

/** A number's parts may stand as far apart as Courier sets them: `NEAR`. */
const SHAPES = [
  // Email addresses.
  /(?<![\w.+-])[\w.+-]+ {0,12}@ {0,12}[\w-]+(?: {0,12}\. {0,12}[\w-]+)+/g,
  ...[
    // Indian mobiles: together, 5 and 5, or 4 and 6, the 91 with or without
    // its plus. Some 12-digit references look the same, and are hidden too.
    "(?<!\\d)(?:\\+?91~*|0)?\\(?[6-9]\\d{4}\\)?~*\\d{5}(?!\\d)",
    "(?<!\\d)(?:\\+?91~*|0)?[6-9]\\d{3}~+\\d{6}(?!\\d)",
    // Mobiles grouped 4, 3 and 3, or 3, 3 and 4.
    "(?<!\\d)[6-9]\\d{3}~+\\d{3}~+\\d{3}(?!\\d)",
    "(?<!\\d)[6-9]\\d{2}~+\\d{3}~+\\d{4}(?!\\d)",
    // A landline after +91, or with its area code in brackets or in two halves.
    "\\+91~*\\(?\\d{2,4}\\)?~*\\d{3,4}~*\\d{4}(?!\\d)",
    "(?<!\\d)0\\d{2,4}~+\\d{3,4}~+\\d{4}(?!\\d)",
    "\\(0\\d{2,4}\\)~*\\d{3,4}~*\\d{3,4}(?!\\d)",
    // Landlines with their area code, and toll-free numbers.
    "(?<!\\d)0\\d{2,4}~+\\d{6,8}(?!\\d)",
    "(?<!\\d)1~*8(?:00|60)~*\\d{3}~*\\d{3,4}(?!\\d)",
    // PAN, however its letters and digits are split.
    "(?<![A-Za-z0-9])[A-Z](?:~*[A-Z]){4}~*\\d(?:~*\\d){3}~*[A-Z](?![A-Za-z0-9])",
    // `~` stands for one separator, at most `NEAR` of them together.
  ].map((shape) => {
    const source = shape
      .replace(/~\*/g, `${SEP}{0,${NEAR}}`)
      .replace(/~\+/g, `${SEP}{1,${NEAR}}`);
    return new RegExp(source, "gu");
  }),
  // PAN in small letters, or hard against its label.
  /(?:(?<![a-z0-9])|(?<=pan(?: ?no)?[ :.-]?))[a-z]{5}\d{4}[a-z](?![a-z0-9])/gi,
];

/** Numbers written whole: any this long may be an account or a card. */
const UNBROKEN = /(?<!\d)\d{9,18}(?!\d)/g;

/** The check digit every card number carries. */
function passesLuhn(digits: string): boolean {
  const sum = [...digits].reverse().reduce((total, ch, i) => {
    const value = Number(ch) * (i % 2 ? 2 : 1);
    return total + (value > 9 ? value - 9 : value);
  }, 0);
  return sum % 10 === 0;
}

const isCardNumber = (digits: string) =>
  /^[3-6]\d{14,15}$/.test(digits) && passesLuhn(digits);

/** The last four digits the header prints for the account or card. */
const headerTails = (header: string[]) =>
  new Set(
    header
      .flatMap(numbersIn)
      .filter((n) => n.kind === "account" || MASK.test(n.value))
      .map((n) => n.value.slice(-4)),
  );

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

/** An address, whole or cut off anywhere after its `@`. */
function emailPattern(email: string): RegExp {
  const [local, domain] = email.split("@");
  const body = domain
    ? `${escapeRe(local)}@${cutShort(domain, 0)}`
    : escapeRe(email);
  return new RegExp(body, "gi");
}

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
export function hide(text: string, spans: Span[]): string {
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
 * A function that finds the personal details in a line, given the statement's
 * header and its owner. `figures` are the parts of the line that stand in its
 * money columns, which no number runs into.
 */
function finder(
  header: string[],
  owner: { name: string; emails: string[] },
): (line: string, figures?: Span[]) => Span[] {
  const emails = owner.emails
    .map((email) => email.trim())
    .filter(Boolean)
    .map(emailPattern);
  const known = headerPatterns(header);
  const names = namePatterns(owner.name);
  const tails = headerTails(header);

  return (line, figures = []) => {
    const scratch = figures.reduce(
      (text, { start, end }) =>
        text.slice(0, start) + bars(text.slice(start, end)) + text.slice(end),
      withoutFigures(line),
    );
    const unbroken = [...scratch.matchAll(UNBROKEN)]
      .filter(([n]) => isCardNumber(n) || tails.has(n.slice(-4)))
      .map((m) => ({ start: m.index, end: m.index + m[0].length }));
    const own = numbersIn(line).filter(
      (n) =>
        MASK.test(n.value) ||
        ((n.kind === "account" || n.kind === "customer") &&
          !isColumnFigure(line, n)),
    );
    return [
      ...groupedNumbers(scratch),
      ...unbroken,
      ...own,
      ...matches(scratch, [...SHAPES, ...known]),
      ...matches(line, [...emails, ...names]),
    ];
  };
}

/** A function that hides personal details in a line: see `finder`. */
export function masker(
  header: string[],
  owner: { name: string; emails: string[] },
): (line: string, figures?: Span[]) => string {
  const find = finder(header, owner);
  return (line, figures) => hide(line, find(line, figures));
}

/** The part of a line that is narration: from where it starts to where it ends. */
export type Part = { line: number; start: number; end: number };

/**
 * A function that hides what is left of a number broken over lines. `parts` are
 * one row's narration, line by line; they are read as one, with and without a
 * space at each break, and whatever crosses a break is hidden on every line it
 * touches. Returns the spans to hide, by line.
 */
export function wrappedMasker(
  header: string[],
  owner: { name: string; emails: string[] },
): (lines: string[], parts: Part[]) => Map<number, Span[]> {
  const find = finder(header, owner);
  return (lines, parts) => {
    const found = new Map<number, Span[]>();
    for (const gap of ["", " "]) {
      let joined = "";
      const placed = parts.map((part) => {
        if (joined) joined += gap;
        const from = joined.length;
        joined += lines[part.line].slice(part.start, part.end);
        return { ...part, from, to: joined.length };
      });
      for (const span of find(joined)) {
        const touched = placed.filter(
          (p) => span.start < p.to && span.end > p.from,
        );
        if (touched.length < 2) continue;
        if (!/\d/.test(joined.slice(span.start, span.end))) continue;
        for (const p of touched) {
          const spans = found.get(p.line) ?? [];
          spans.push({
            start: p.start + Math.max(0, span.start - p.from),
            end: p.start + Math.min(p.to, span.end) - p.from,
          });
          found.set(p.line, spans);
        }
      }
    }
    return found;
  };
}
