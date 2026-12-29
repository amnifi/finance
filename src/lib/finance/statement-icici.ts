/** ICICI Rubyx. The searchable numbers underneath the visible type can
 * disagree with it. Never use those numbers, even to fill a missing cell. */
import { parseAmount } from "./model";
import { LATE_DAYS, verifyStatement } from "./statement-extract";
import { daysIn, firstDay, oneLine } from "./statement-figures";
import { masker } from "./statement-mask";
import type { PdfItem, PdfLine } from "./statement-pdf";
import type { Failure } from "./statement-rows";
import type {
  Statement,
  StatementLine,
  StatementReading,
} from "./statement-types";

const header = /\bDate\s+SerNo\.?\s+Transaction Details\s+Reward\b.*Amount/i;
const centre = (item: PdfItem) => item.x + item.width / 2;
const itemsOf = (line: PdfLine) =>
  (line.items ?? []).filter((i) => i.str.trim()).sort((a, b) => a.x - b.x);
const varta = (item: PdfItem) =>
  /^VartaSet3(?:_SemiBold|_Bold,Bold)?$/.test(item.font);

// VartaSet3's glyph order, verified against the rendered statement. Other
// fonts (including the hidden numeric run) are never decoded with this map.
function amountOf(items: PdfItem[]) {
  const values = items.filter(varta);
  if (values.length !== 1) return null;
  const raw = values[0].str.trim().replace(/^[₹`]?\s*/, "");
  if (
    !/^(?:[AR-Z]+|[AR-Z]{1,3}(?:,[AR-Z]{2})*,[AR-Z]{3}|[AR-Z]{1,3}(?:,[AR-Z]{3})+)(?:\.[AR-Z]{2})?$/.test(
      raw,
    )
  )
    return null;
  return parseAmount(
    raw.replace(/[AR-Z]/g, (c) => String("ARSTUVWXYZ".indexOf(c))),
  );
}

// PDF.js can return a label word by word, or draw it twice at the
// same position. Merge adjacent words only within the same baseline.
function labelsOf(line: PdfLine) {
  const cells: PdfItem[] = [];
  for (const item of itemsOf(line)) {
    const last = cells.at(-1);
    if (last && last.str === item.str && Math.abs(last.x - item.x) < 1)
      continue;
    const gap = last && item.x - last.x - last.width;
    if (last && gap !== undefined && gap >= -0.5 && gap < item.height * 0.7) {
      last.str += ` ${item.str}`;
      last.width = item.x + item.width - last.x;
    } else cells.push({ ...item });
  }
  return cells;
}

function summary(lines: PdfLine[]) {
  const anchors = lines.flatMap((l, i) =>
    /statement summary/i.test(l.text) ? [i] : [],
  );
  if (anchors.length !== 1) return null;
  const start = anchors[0];
  const end = lines.findIndex(
    (l, i) => i > start && /credit summary|minimum amount due/i.test(l.text),
  );
  if (end < 0 || lines[end].page !== lines[start].page) return null;
  const box = lines.slice(start + 1, end).flatMap(itemsOf);
  // Only the five operands inside Statement Summary. Minimum due, credit
  // limits, rewards and the payment instructions are outside this box.
  const labels = [
    /^total amount due$/i,
    /^previous balance$/i,
    /^purchases\s*\/\s*charges$/i,
    /^cash advances$/i,
    /^payments\s*\/\s*credits$/i,
  ];
  const cells = lines.slice(start + 1, end).flatMap(labelsOf);
  const headings = labels.map((re) => {
    const matches = cells.filter((i) => re.test(i.str.trim()));
    return matches.length === 1 ? matches[0] : null;
  });
  const amounts = headings.map((label, j) => {
    if (!label) return null;
    const previous = headings[j - 1],
      next = headings[j + 1];
    const left = previous ? (centre(previous) + centre(label)) / 2 : label.x;
    const right = next
      ? (centre(next) + centre(label)) / 2
      : label.x + label.width;
    return amountOf(
      box.filter((i) => i.y > label.y && centre(i) > left && centre(i) < right),
    );
  });
  if (!amounts.every((n) => n !== null)) return null;
  const [closing, opening, purchases, cash, credits] = amounts;
  return { opening, closing, purchases, cash, credits };
}

function columns(line: PdfLine) {
  const items = itemsOf(line);
  const date = items.find((i) => /^date$/i.test(i.str));
  const serial = items.find((i) => /^serno/i.test(i.str));
  const details = items.find((i) => /^transaction details$/i.test(i.str));
  const reward = items.find((i) => /^reward$/i.test(i.str));
  const intl = items.find((i) => /^intl/i.test(i.str));
  const amount = items.findLast((i) => /^amount\b/i.test(i.str));
  if (!date || !serial || !details || !reward || !intl || !amount) return null;
  return {
    date: date.x,
    serial: serial.x,
    details: details.x,
    reward: reward.x,
    left: (centre(intl) + centre(amount)) / 2,
    right: amount.x + amount.width + 2,
  };
}

type Result =
  | { ok: true; statement: Statement }
  | { ok: false; reason: string; kind: Failure; reading: StatementReading };

export function readIciciCard(
  lines: PdfLine[],
  owner: { name: string; emails: string[] },
  others: string[] = [],
): Result | null {
  const start = lines.findIndex((l) => header.test(l.text));
  if (start < 0 || !lines.some((l) => /ICICI Bank/i.test(l.text))) return null;
  const reading: StatementReading = {
    readAt: new Date().toISOString(),
    lines: [],
    balances: [],
  };
  const fail = (reason: string, kind: Failure = "unreadable"): Result => ({
    ok: false,
    reason,
    kind,
    reading,
  });
  const totals = summary(lines.slice(0, start));
  if (totals)
    reading.balances = [
      {
        side: "opening",
        label: "Previous Balance",
        amount: totals.opening,
        problem: null,
      },
      {
        side: "closing",
        label: "Total Amount due",
        amount: totals.closing,
        problem: null,
      },
    ];
  const periods = lines
    .filter((l) => /statement period\s*:/i.test(l.text))
    .map((l) => daysIn(oneLine(l.text)));
  const [periodStart, periodEnd] = periods[0] ?? [];
  if (
    !periodStart ||
    !periodEnd ||
    periodStart > periodEnd ||
    periods.some(
      (p) => p.length !== 2 || p[0] !== periodStart || p[1] !== periodEnd,
    )
  )
    return fail("The card statement period could not be verified.");
  const earliest = Date.parse(periodStart) - LATE_DAYS * 86400000;
  const mask = masker(
    [...lines.slice(0, start).map((l) => l.text), ...others],
    owner,
  );
  const rows: StatementLine[] = [];
  let cols: ReturnType<typeof columns> = null;
  let page = 0;
  for (let i = start; i < lines.length; i++) {
    const line = lines[i];
    if (header.test(line.text)) {
      cols = columns(line);
      if (!cols)
        return fail("The ICICI transaction columns could not be verified.");
      page = line.page;
      continue;
    }
    if (
      line.page !== page ||
      /International Spends|Bank Rewards|Statement period\s*:/i.test(line.text)
    )
      cols = null;
    if (!cols) continue;
    const { date, serial, details, reward, left, right } = cols;
    const items = itemsOf(line);
    const dates = new Set(
      items
        .filter(
          (t) =>
            Math.abs(t.x - date) <= 2 &&
            t.x + t.width < serial &&
            /^\d{2}\/\d{2}\/\d{4}$/.test(t.str),
        )
        .map((t) => t.str),
    );
    const cell = items.filter((t) => t.x >= left && t.x + t.width <= right);
    if (!dates.size && !items.some(varta)) continue;
    const day = dates.size === 1 ? firstDay([...dates][0]) : null;
    const amount = amountOf(cell);
    // The hidden amount may itself end in CR. Only the separate printed
    // marker following the visible amount can establish a credit.
    const printed = cell.find(varta);
    const marks = new Set(
      cell
        .filter(
          (t) =>
            printed &&
            t.x >= printed.x + printed.width - 1 &&
            /^(?:cr|dr)$/i.test(t.str.trim()),
        )
        .map((t) => t.str.trim().toUpperCase()),
    );
    const conflicting = cell.some(
      (t) =>
        (/\bCR\b/i.test(t.str) && !marks.has("CR")) ||
        (/\bDR\b/i.test(t.str) && marks.has("CR")),
    );
    const direction = marks.has("CR") ? "credit" : "debit";
    const narration = (parts: PdfItem[]) =>
      [
        ...new Set(
          parts
            .filter((t) => t.x >= details - 2 && t.x + t.width <= reward)
            .map((t) => t.str.trim()),
        ),
      ].join(" ");
    const body = [narration(items)];
    // A continuation must occupy only the description column. A new
    // date or an orphan amount is always validated on its own baseline.
    while (lines[i + 1]?.page === page) {
      const parts = itemsOf(lines[i + 1]);
      if (
        !parts.length ||
        parts.some(
          (t) => t.x < details - 2 || t.x + t.width > reward || varta(t),
        )
      )
        break;
      body.push(narration(parts));
      i++;
    }
    const description = oneLine(mask(body.join(" ")))
      .trim()
      .slice(0, 140);
    const problem =
      !day || Date.parse(day) < earliest || day > periodEnd
        ? "The date in the transaction column could not be verified."
        : !amount || items.filter(varta).length !== 1
          ? "The printed transaction amount is missing, ambiguous or outside its column."
          : conflicting || marks.size > 1
            ? "Conflicting transaction directions were printed."
            : !description
              ? "The transaction description is missing."
              : null;
    reading.lines.push({
      day,
      description,
      direction,
      amount,
      balanceAfter: null,
      expected: null,
      problem,
    });
    if (!problem && day && amount)
      rows.push({
        position: rows.length,
        day,
        description,
        direction,
        amount,
        balanceAfter: null,
        reference: null,
      });
  }
  const bad = reading.lines.findIndex((l) => l.problem);
  if (bad >= 0)
    return fail(`Transaction ${bad + 1}. ${reading.lines[bad].problem}`);
  if (!rows.length)
    return fail("No ICICI card transactions could be verified.");
  if (!totals)
    return fail(
      "The five printed ICICI statement summary amounts could not be verified.",
    );
  const { opening, closing, purchases, cash, credits } = totals;
  const statement = { periodStart, periodEnd, opening, closing, lines: rows };
  const sum = (side: StatementLine["direction"]) =>
    rows.reduce((n, r) => (r.direction === side ? n + r.amount : n), 0);
  const debits = sum("debit");
  const reason =
    !Number.isSafeInteger(debits) ||
    !Number.isSafeInteger(opening - credits + debits) ||
    debits !== purchases + cash ||
    sum("credit") !== credits
      ? "The transaction debits or credits do not match the ICICI statement summary."
      : verifyStatement(statement, "card");
  if (reason) {
    reading.balances[1].problem = reason;
    return fail(reason, "not_balanced");
  }
  return { ok: true, statement };
}
