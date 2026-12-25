/**
 * The accounts one PDF holds. A bank may send every account in one file, each
 * with its own pages, number and balances; each is a statement of its own.
 * Read together, one account's balances look like errors in another's.
 */

import { balanceFigures, daysIn } from "./statement-figures";
import { numbersIn } from "./statement-mask";
import type { PdfLine } from "./statement-pdf";
import { boxedFacts, factIn, headingsIn, rowIn } from "./statement-text";
import type { Statement } from "./statement-types";

export type StatementSection = {
  lines: PdfLine[];
  /** The end of the account number it prints; null when the PDF is whole. */
  last4: string | null;
  /** `Current account ··1234`, for an account the app may not know. */
  label: string | null;
  /** What the file says elsewhere of its accounts, to be hidden in this one. */
  others: string[];
};

/** Opens a column, so `Loan Account No` and `linked to account` don't count. */
const OWN_NUMBER =
  /(?:^|\s{2})\s*(?:account|a\/c)\s*(?:number|num|no)\b\.?\s*[:#-]?\s*[\dXx*\u2022]/i;
const ACCOUNT_TYPE = /\baccount type\s*[:-]?\s*(savings?|current)\b/i;
const MONEY = /(?<![\d,])(?:\d{1,3}(?:,\d{2,3})+|\d+)\.\d{2}(?!\d)/g;

type Page = { lines: PdfLine[]; texts: string[] };

function pagesOf(lines: PdfLine[]): Page[] {
  const pages = new Map<number, PdfLine[]>();
  for (const line of lines) {
    const page = pages.get(line.page);
    if (page) page.push(line);
    else pages.set(line.page, [line]);
  }
  return [...pages.values()].map((page) => ({
    lines: page,
    texts: page.map((line) => line.text),
  }));
}

/** The opening and closing balances some lines print, in a box or beside. */
function balancesIn(texts: string[]) {
  const facts = texts.flatMap((text, i) => {
    const fact =
      boxedFacts(texts[i - 1] ?? "", text, texts[i + 1] ?? "") ??
      factIn(text)?.text;
    return fact ? [fact] : [];
  });
  return balanceFigures(facts, false, "bank");
}

/** A page's lines above its table, where it says whose it is. */
function aboveTable({ texts }: Page): string[] {
  const heading = headingsIn(texts).opening?.[0] ?? texts.length;
  const row = texts.findIndex((text) => rowIn(text) !== null);
  return texts.slice(0, row < 0 ? heading : Math.min(heading, row));
}

/** The ends of the account numbers a page is headed with. */
function accountsOf(page: Page): string[] {
  const above = aboveTable(page);
  // A letter or a notice may name an account too, but states no balance.
  if (balancesIn(above).length === 0) return [];
  const tails = above
    .filter((text) => OWN_NUMBER.test(text))
    .flatMap(numbersIn)
    .filter((number) => number.kind === "account")
    .map((number) => number.value.slice(-4));
  return [...new Set(tails)];
}

function labelOf(texts: string[], last4: string): string {
  const type = texts.map((text) => ACCOUNT_TYPE.exec(text)?.[1]).find(Boolean);
  const name = !type
    ? "Account"
    : /^s/i.test(type)
      ? "Savings account"
      : "Current account";
  return `${name} ··${last4}`;
}

/**
 * The PDF's accounts, in printed order; one section holding every line when it
 * has a single account or its pages can't be told apart. No line of a page
 * that belongs to an account is ever left out.
 */
export function statementSections(lines: PdfLine[]): StatementSection[] {
  const whole = [{ lines, last4: null, label: null, others: [] }];
  const cover: Page[] = [];
  const found = new Map<string, Page[]>();
  let current: Page[] = cover;
  for (const page of pagesOf(lines)) {
    const [last4, ...more] = accountsOf(page);
    if (more.length > 0) return whole;
    if (last4 !== undefined) {
      current = found.get(last4) ?? [];
      found.set(last4, current);
    }
    current.push(page);
  }
  if (found.size < 2) return whole;
  // Rows no account is named for would be lost.
  if (cover.some(({ texts }) => texts.some((text) => rowIn(text) !== null))) {
    return whole;
  }

  const about = cover.flatMap((page) => page.texts);
  return [...found].map(([last4, pages]) => ({
    lines: pages.flatMap((page) => page.lines),
    last4,
    label: labelOf(
      pages.flatMap((page) => page.texts),
      last4,
    ),
    others: [
      ...[...found]
        .filter(([other]) => other !== last4)
        .flatMap(([, others]) => others.flatMap(aboveTable)),
      ...about,
    ],
  }));
}

/**
 * A bank account's section with no transactions, or null. It must print its
 * period and one balance at both ends, and no amount but that balance and
 * zero: anything else may be a transaction that wasn't understood.
 */
export function quietStatement(lines: PdfLine[]): Statement | null {
  const texts = lines.map((line) => line.text);
  if (texts.some((text) => rowIn(text) !== null)) return null;
  const balances = balancesIn(texts);
  const amounts = new Set(balances.map((b) => b.amount));
  const [balance] = amounts;
  const sides = new Set(balances.map((b) => b.side));
  if (balance === undefined || amounts.size > 1 || sides.size < 2) return null;
  const printed = texts
    .flatMap((text) => text.match(MONEY) ?? [])
    .map((text) => Math.round(Number(text.replaceAll(",", "")) * 100));
  if (printed.some((n) => n !== 0 && n !== Math.abs(balance))) return null;

  const periods = texts
    .filter((text) => /\b(?:from|period)\b/i.test(text))
    .map(daysIn)
    .filter((days) => days.length === 2 && days[0] <= days[1]);
  const [period] = periods;
  if (!period || periods.some((days) => days.join() !== period.join())) {
    return null;
  }
  return {
    periodStart: period[0],
    periodEnd: period[1],
    opening: balance,
    closing: balance,
    lines: [],
  };
}
