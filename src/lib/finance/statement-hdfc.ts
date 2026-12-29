/** HDFC's Date & Time / PI layout. The PDF font maps the rupee glyph
 * to C on BOTH sides. Only a plus in the amount cell denotes a credit.
 * Read before the generic table filter drops the split summary headings.
 */
import { parseAmount } from "./model";
import { LATE_DAYS, verifyStatement } from "./statement-extract";
import { daysIn, firstDay, isDated, oneLine } from "./statement-figures";
import { masker } from "./statement-mask";
import type { PdfLine } from "./statement-pdf";
import type { Failure } from "./statement-rows";
import type {
  Statement,
  StatementLine,
  StatementReading,
} from "./statement-types";

const HEADING =
  /DATE\s*&\s*TIME\s+TRANSACTION DESCRIPTION\s+(?:REWARDS\s+)?AMOUNT\s+PI\s*$/i;
const digits = String.raw`(?:\d+|\d{1,3}(?:,\d{2})*,\d{3}|\d{1,3}(?:,\d{3})+)\.\d{2}`;
const cell = String.raw`[C₹]\s*(${digits})`;
const equation = new RegExp(
  String.raw`^\s*${cell}\s+(?:[-−_]\s*)?${cell}\s*\+\s*${cell}\s*\+\s*${cell}\s*=\s*${cell}\s*$`,
);
// Keep the amount for review even if the currency glyph was lost.
const CHARGE = new RegExp(
  String.raw`(?:^|\s)(\+\s*)?(?:([C₹])\s*)?(${digits})(?:\s+l)?\s*$`,
);
const STAMP = /^\s*\d{1,2}\/\d{1,2}\/\d{4}\s*\|\s*\d{2}:\d{2}/;
const compact = (line: PdfLine) => oneLine(line.text).trim();

function summary(lines: PdfLine[]) {
  const anchors = lines.flatMap((line, i) =>
    /^PREVIOUS STATEMENT DUES FINANCE CHARGES TOTAL AMOUNT DUE$/i.test(
      compact(line),
    )
      ? [i]
      : [],
  );
  const [at] = anchors;
  if (
    anchors.length !== 1 ||
    at < 1 ||
    !/^PAYMENTS\/CREDITS PURCHASES\/DEBITS?$/i.test(compact(lines[at - 1]))
  )
    return null;
  const candidates = lines
    .slice(at + 1, at + 5)
    .filter((l) => l.page === lines[at].page && equation.test(l.text));
  if (candidates.length !== 1) return null;
  const values = candidates[0].text.match(equation)?.slice(1).map(parseAmount);
  if (!values?.every((n) => n !== null)) return null;
  const [opening, credits, purchases, charges, closing] = values;
  return {
    opening,
    closing,
    roundedCardSummary: { credits, purchases, charges },
  };
}

/** A centred description may straddle the dated line. The line before
 * another empty body belongs to that next transaction, never to both. */
function narration(
  lines: PdfLine[],
  i: number,
  body: string,
  column: number,
  mask: (s: string) => string,
) {
  function wrapped(at: number) {
    const part = lines[at];
    if (
      !part ||
      part.page !== lines[i].page ||
      Math.abs(part.text.search(/\S/) - column) > 2 ||
      /CKYC|\d+\.\d{2}|\bpage\b|\btotal\b/i.test(part.text) ||
      isDated(part.text)
    )
      return "";
    return part.text.trim();
  }
  const first = body || wrapped(i - 1);
  if (!first) return { description: "", reference: null };
  const next = lines[i + 2]?.text;
  const belongsToNext =
    next &&
    STAMP.test(next) &&
    !next.replace(STAMP, "").replace(CHARGE, "").trim();
  const rest = belongsToNext ? "" : wrapped(i + 1);
  const value = oneLine(mask([first, rest].join(" "))).trim();
  const ref = /\s+\(?ref\s*#\s*(\d{6,60})\)?$/i.exec(value);
  return {
    description: value.slice(0, ref?.index).trim().slice(0, 140),
    reference: ref?.[1] ?? null,
  };
}

type Result =
  | { ok: true; statement: Statement }
  | { ok: false; reason: string; kind: Failure; reading: StatementReading };

/** Null means another layout. Once recognised, a broken row or summary must
 * stop the import, even if a model could supply a plausible interpretation. */
export function readHdfcCard(
  lines: PdfLine[],
  owner: { name: string; emails: string[] },
  others: string[] = [],
): Result | null {
  const start = lines.findIndex((l) => HEADING.test(l.text));
  if (start < 0 || !lines.some((l) => /\bHDFC Bank\b/i.test(l.text)))
    return null;

  const totals = summary(lines);
  const reading: StatementReading = {
    readAt: new Date().toISOString(),
    lines: [],
    balances: totals
      ? [
          {
            side: "opening",
            label: "Previous statement dues",
            amount: totals.opening,
            problem: null,
          },
          {
            side: "closing",
            label: "Total amount due",
            amount: totals.closing,
            problem: null,
          },
        ]
      : [],
  };
  const fail = (reason: string, kind: Failure = "unreadable"): Result => ({
    ok: false,
    reason,
    kind,
    reading,
  });
  const periods = lines
    .filter((l) => /\bbilling period\b/i.test(l.text))
    .map((l) => daysIn(compact(l)));
  const [periodStart, periodEnd] = periods[0] ?? [];
  if (
    !periodStart ||
    !periodEnd ||
    periodStart > periodEnd ||
    periods.some(
      (p) => p.length !== 2 || p[0] !== periodStart || p[1] !== periodEnd,
    )
  )
    return fail("The card billing period could not be read.");
  const earliest = new Date(Date.parse(periodStart) - LATE_DAYS * 86400000)
    .toISOString()
    .slice(0, 10);
  const mask = masker(
    [...lines.slice(0, start).map((l) => l.text), ...others],
    owner,
  );
  const rows: StatementLine[] = [];
  let columns:
    | { date: number; description: number; amount: number; pi: number }
    | undefined;
  for (let i = start; i < lines.length; i++) {
    const { text } = lines[i];
    if (HEADING.test(text)) {
      columns = {
        date: text.search(/DATE/i),
        description: text.search(/TRANSACTION DESCRIPTION/i),
        amount: text.search(/AMOUNT/i),
        pi: text.search(/\bPI\b/i),
      };
      continue;
    }
    if (!columns) continue;
    // Ignore prose and dated offers outside the transaction table. A row
    // with an amount in the table but a damaged date still needs review.
    const inDateColumn = Math.abs(text.search(/\S/) - columns.date) <= 2;
    const date = STAMP.exec(text);

    const match = CHARGE.exec(text);
    const amount = match ? parseAmount(match[3]) : null;
    // The right edge must be under Amount, before the PI column. A reward
    // figure or a sign separated from the currency cell is not evidence.
    const edge = match && text.indexOf(match[3], match.index) + match[3].length;
    const aligned =
      edge !== null && edge >= columns.amount && edge < columns.pi;
    if (!date && !(inDateColumn && (aligned || /\|\s*\d{2}:\d{2}/.test(text))))
      continue;
    const day = firstDay(text);
    const body = date ? text.slice(date[0].length, match?.index).trim() : "";
    const misplaced = /[+−-]$|(?:^|\s)(?:CR|DR|[C₹])$/i.test(body);
    const direction =
      match?.[2] && aligned && !misplaced
        ? match[1]
          ? "credit"
          : "debit"
        : null;
    const { description, reference } = narration(
      lines,
      i,
      body,
      columns.description,
      mask,
    );
    const problem =
      !date || !day || !inDateColumn || day < earliest || day > periodEnd
        ? "The transaction date or position could not be verified."
        : !amount
          ? "The transaction amount could not be extracted."
          : !direction
            ? "The direction marker in the amount column is unclear."
            : !description
              ? "The transaction description could not be extracted."
              : null;

    reading.lines.push({
      day,
      description: description || "Statement line",
      direction,
      amount,
      balanceAfter: null,
      expected: null,
      problem,
    });
    if (!problem && day && amount && direction)
      rows.push({
        position: rows.length,
        day,
        description,
        direction,
        amount,
        balanceAfter: null,
        reference,
      });
  }
  const bad = reading.lines.findIndex((l) => l.problem);
  if (bad >= 0)
    return fail(`Transaction ${bad + 1}. ${reading.lines[bad].problem}`);
  if (!rows.length) return fail("No card transactions were found.");
  if (!totals)
    return fail("The five figures in the card summary could not be extracted.");
  const statement = { periodStart, periodEnd, ...totals, lines: rows };
  const reason = verifyStatement(statement, "card");
  if (reason) {
    reading.balances[1].problem = reason;
    return fail(reason, "not_balanced");
  }
  return { ok: true, statement };
}
