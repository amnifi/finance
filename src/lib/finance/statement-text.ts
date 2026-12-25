/**
 * Which of the owner's accounts a statement is for, and the statement's table
 * with the owner's personal details hidden before the AI sees it. This is the
 * privacy boundary of statement checking: when a personal detail and a useful
 * word conflict, the detail is hidden. Amounts, dates and 12-digit UPI
 * references stay, because the balance check needs them.
 */

import type { PdfLine } from "./statement-pdf";

const HIDDEN = "[hidden]";
const MIN_NUMBER = 8;
/** Longest run that can be an account, card or customer number. */
const MAX_NUMBER = 24;

/** A date in any of the forms banks print. */
const DATE =
  /\b\d{2}([/.-])\d{2}\1(?:\d{2}|\d{4})\b|\b\d{2}[ -][a-z]{3}[ -](?:\d{2}|\d{4})\b|\b\d{4}-\d{2}-\d{2}\b/i;
/** `1,23,456.00`, `250.00`, `2,000.00 Cr`; not part of a date or longer number. */
const AMOUNT =
  /(?<![\d./,])(?:\d{1,3}(?:,\d{2,3})+|\d+)\.\d{2}(?:\s?(?:Cr|Dr))?(?![\w/]|[.,]\d)/i;

/** Runs of digits and mask characters, grouped by single spaces or hyphens. */
const CANDIDATE = /(?<![0-9A-Za-z])[0-9Xx*\u2022]+(?:[ -][0-9Xx*\u2022]+)*/g;
const DATE_SHAPE = /^(?:\d{2}[-.]\d{2}[-.](?:\d{2}|\d{4})|\d{4}-\d{2}-\d{2})$/;
/** An Indian mobile number, with its optional +91 or 0. */
const PHONE_SHAPE = /^(?:91|0)?[6-9]\d{9}$/;

/** The words a number is introduced by, read from just before it. */
const ACCOUNT_LABEL =
  /(?:\ba\/c|\bacc?t?|\baccount|\bcard)(?:\s*(?:no\.?|number|num\.?|#))?\s*[:#.-]?\s*$/i;
const CUSTOMER_LABEL =
  /(?:\bcustomer|\bcust|\bcif)(?:\s*(?:id|no\.?|number|#))?\s*[:#.-]?\s*$/i;
/** Numbers that are never an account: phone, codes, periods. */
const OTHER_LABEL =
  /\b(?:phone|mobile|mob|tel|contact|ifsc|micr|period|dated?|to|from)(?:\s*(?:no\.?|number|#))?\s*[:#.-]?\s*$/i;

/** Mobile numbers; not part of a longer run, an amount or a 12-digit reference. */
const MOBILE = /(?<!\d)(?:\+91[ -]?|0)?[6-9]\d{9}(?!\d|[.,]\d)/g;
const PAN = /(?<![A-Za-z0-9])[A-Z]{5}[0-9]{4}[A-Z](?![A-Za-z0-9])/g;
const EMAIL = /(?<![\w.+-])[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;

/** Lines that name a period or a balance: the rest outside the rows is dropped. */
const NAMED =
  /\b(?:period|(?:opening|closing|previous) balance|total|amount due)\b/i;
const HEADING = /\bdate\b/i;
const HEADING_WORDS = /\b(?:debit|credit|withdrawal|deposit|amount|balance)\b/i;

type Kind = "account" | "customer" | "none";
type Number_ = { value: string; kind: Kind };
type Span = { start: number; end: number };

const escapeRe = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
const normalise = (text: string) =>
  text.replace(/\s+/g, " ").trim().toLowerCase();

const hasDate = (text: string) => DATE.test(text);
const hasAmount = (text: string) => AMOUNT.test(text);
const isRow = (line: PdfLine) => hasDate(line.text) && hasAmount(line.text);
const isHeading = (text: string) =>
  HEADING.test(text) && HEADING_WORDS.test(text);

/** Page 1 up to its first row: where the account and the owner are named. */
function headerOf(lines: PdfLine[]): string[] {
  const header: string[] = [];
  for (const line of lines) {
    if (line.page !== 1 || isRow(line)) break;
    header.push(line.text);
  }
  return header;
}

/** The numbers in a line that may be an account, card or customer number. */
function numbersIn(line: string): Number_[] {
  const found: Number_[] = [];
  for (const match of line.matchAll(CANDIDATE)) {
    const raw = match[0];
    const at = match.index;
    const after = line[at + raw.length];
    if (after !== undefined && /[0-9A-Za-z]/.test(after)) continue;
    const value = raw.replace(/[ -]/g, "");
    if (value.length < MIN_NUMBER || value.length > MAX_NUMBER) continue;
    if (!/^\d{4}$/.test(value.slice(-4))) continue;
    if (DATE_SHAPE.test(raw) || PHONE_SHAPE.test(value)) continue;
    const before = line.slice(Math.max(0, at - 40), at);
    if (OTHER_LABEL.test(before)) continue;
    const kind: Kind = ACCOUNT_LABEL.test(before)
      ? "account"
      : CUSTOMER_LABEL.test(before)
        ? "customer"
        : "none";
    found.push({ value, kind });
  }
  return found;
}

/**
 * The one account the statement is for, from the last four digits of a
 * number in the header. A labelled number decides when one matches; null when
 * no account, or more than one, matches.
 */
export function findStatementAccount(
  lines: PdfLine[],
  accounts: { id: string; last4: string | null }[],
): string | null {
  const labelled = new Set<string>();
  const plain = new Set<string>();
  for (const line of headerOf(lines)) {
    for (const { value, kind } of numbersIn(line)) {
      if (kind === "customer") continue;
      const tail = value.slice(-4);
      for (const account of accounts) {
        if (!account.last4 || account.last4 !== tail) continue;
        (kind === "account" ? labelled : plain).add(account.id);
      }
    }
  }
  const found = labelled.size > 0 ? labelled : plain;
  return found.size === 1 ? ([...found][0] ?? null) : null;
}

/**
 * A number as a bank may print it: each digit may be a mask, and spaces or
 * hyphens may fall between digits.
 */
function numberPattern(value: string): RegExp {
  const body = [...value]
    .map((ch) => (/\d/.test(ch) ? `[${ch}Xx*\\u2022]` : "[Xx*\\u2022\\d]"))
    .join("[ -]?");
  return new RegExp(`(?<![0-9A-Za-z])${body}(?![0-9A-Za-z])`, "g");
}

/** The owner's own details, as patterns. An empty name or email matches nothing. */
function personalPatterns(owner: { name: string; emails: string[] }): {
  emails: RegExp[];
  names: RegExp[];
} {
  const emails = owner.emails
    .map((email) => email.trim())
    .filter(Boolean)
    .map((email) => new RegExp(escapeRe(email), "gi"));
  const parts = owner.name.trim().split(/\s+/).filter(Boolean);
  const names: RegExp[] = [];
  if (parts.length > 0) {
    // The whole name, then each part of 3 or more letters as a word of its own.
    const alternatives = [
      parts.map(escapeRe).join("\\s+"),
      ...parts.filter((part) => part.length >= 3).map(escapeRe),
    ];
    names.push(
      new RegExp(`(?<!\\p{L})(?:${alternatives.join("|")})(?!\\p{L})`, "giu"),
    );
  }
  return { emails, names };
}

/**
 * Replaces each span with `[hidden]`. A longer span is padded to its width. A
 * shorter one is paid back from spaces later in the line, so columns after it
 * stay where they were. Spans that overlap an earlier one are left as they are.
 */
function hideSpans(text: string, patterns: RegExp[]): string {
  const spans: Span[] = patterns
    .flatMap((pattern) =>
      [...text.matchAll(pattern)].map((m) => ({
        start: m.index,
        end: m.index + m[0].length,
      })),
    )
    .sort((a, b) => a.start - b.start || b.end - a.end);

  let out = "";
  let at = 0;
  let debt = 0;
  // Copies text, letting it give up spaces to pay back any shift already made.
  // A single space between words stays: only one of a run of spaces goes.
  const copy = (segment: string) => {
    for (let i = 0; i < segment.length; i++) {
      const ch = segment[i];
      if (debt > 0 && ch === " " && segment[i + 1] === " ") debt--;
      else out += ch;
    }
  };
  for (const { start, end } of spans) {
    if (start < at) continue;
    copy(text.slice(at, start));
    out += HIDDEN;
    const width = end - start;
    if (width >= HIDDEN.length) out += " ".repeat(width - HIDDEN.length);
    else debt += HIDDEN.length - width;
    at = end;
  }
  copy(text.slice(at));
  return out;
}

/**
 * The statement's rows and the lines that explain them, with the owner's
 * details hidden. Empty when no row has both a date and an amount.
 */
export function statementTable(
  lines: PdfLine[],
  owner: { name: string; emails: string[] },
): string[] {
  const first = lines.findIndex(isRow);
  if (first < 0) return [];
  let last = lines.length - 1;
  while (!isRow(lines[last])) last--;

  const header = headerOf(lines);
  const headerKeys = new Set(header.map(normalise));
  const headerNumbers = header.flatMap(numbersIn).map((n) => n.value);
  const personal = personalPatterns(owner);

  const kept: string[] = [];
  lines.forEach((line, i) => {
    const inSpan = i >= first && i <= last;
    const keep =
      isHeading(line.text) ||
      (inSpan
        ? !headerKeys.has(normalise(line.text))
        : NAMED.test(line.text) && /\d/.test(line.text));
    if (!keep) return;
    const own = numbersIn(line.text)
      .filter((n) => n.kind !== "none")
      .map((n) => n.value);
    const numbers = [...headerNumbers, ...own].map(numberPattern);
    kept.push(
      hideSpans(line.text, [
        ...personal.emails,
        EMAIL,
        ...numbers,
        MOBILE,
        PAN,
        ...personal.names,
      ]),
    );
  });
  return kept;
}
