/**
 * A PDF all the way to checked lines: the real reader, account finder, table
 * cutter and checker, with only the AI's answer stubbed.
 */

import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { chat } from "@/lib/ai/chat";
import { extractStatement, verifyStatement } from "./statement-extract";
import { readHdfcCard } from "./statement-hdfc";
import { readIciciCard } from "./statement-icici";
import { readPdf } from "./statement-pdf";
import { findStatementAccount, statementTable } from "./statement-text";

vi.mock("@/lib/ai/chat", async (original) => ({
  ...(await original<typeof import("@/lib/ai/chat")>()),
  chat: vi.fn(),
}));
vi.mock("./ai-limit", () => ({ aiLimitReached: vi.fn() }));

type Kind = "bank" | "card";
type Direction = "debit" | "credit";
/** A printed transaction: `key` is the word of its narration a reader knows. */
type Txn = { day: string; key: string; amount: number; direction: Direction };
type Expected = { opening: number; closing: number; lines: Txn[] };

const owner = { name: "Asha Sample", emails: ["asha@example.com"] };
const ACCOUNT = "50100012341234";
const CARD = "XXXXXXXXXXXX4321";
const accounts = [
  { id: "bank", last4: "1234" },
  { id: "card", last4: "4321" },
  { id: "other", last4: "9999" },
];
const PERSONAL = [
  /asha/i,
  /\bsample\b/i,
  /lotus/i,
  /example\.com/i,
  /98765[\s-]*43210/,
  /ABCDE1234F/,
  /5010[\s-]*0012[\s-]*3412[\s-]*34/,
  /4111[\s-]*1111[\s-]*1111/,
];

/* ---------------------------------------------------------------- the AI */

const AMOUNT = /\d[\d,]*\.\d{2}(?: ?Cr)?/g;
const DATED = /^\s*(\d{2})\/(\d{2})\/(\d{2})\b/;

/**
 * Answers as a model would, from the lines it is sent: a row for each dated
 * line it recognises, with that line's own number and figures. `directions`
 * is its understanding of the wording; a line it does not know is skipped,
 * unless it is `credulous` and takes every dated figure for a payment.
 */
function model(kind: Kind, truth: Txn[], credulous = false) {
  return async (messages: { role: string; content: unknown }[]) => {
    const sent = String(messages.at(-1)?.content)
      .split("\n")
      .map((line) => {
        const [, number = "", text = ""] = line.match(/^(\d+)\| (.*)$/) ?? [];
        return { number: Number(number), text };
      });
    const rows = sent.flatMap(({ number, text }) => {
      const date = text.match(DATED);
      const found = text.match(AMOUNT) ?? [];
      const known = truth.find((t) => text.includes(t.key));
      if (!date || found.length === 0 || (!known && !credulous)) return [];
      const balance = kind === "bank" ? found.at(-1) : null;
      const amount = kind === "bank" ? found.at(-2) : found.at(-1);
      const direction = known?.direction ?? "debit";
      return [
        {
          line: number,
          date: `20${date[3]}-${date[2]}-${date[1]}`,
          description: known?.key ?? "Payment",
          reference: null,
          debit: direction === "debit" ? (amount ?? null) : null,
          credit: direction === "credit" ? (amount ?? null) : null,
          balance,
        },
      ];
    });
    const said = (name: RegExp) => {
      for (const { text } of sent) {
        const found = text.match(
          new RegExp(`(?:${name.source})\\D{0,40}?([\\d,]+\\.\\d{2})`, "i"),
        );
        if (found) return found[1];
      }
      return null;
    };
    return JSON.stringify({
      rows,
      opening: said(/opening balance|previous (?:balance|dues)/),
      closing: said(/closing balance|total amount due/),
      period_start: null,
      period_end: null,
    });
  };
}

/* --------------------------------------------------------------- the PDF */

/** A bare PDF, one content stream a page, landscape A4 in Courier. */
function makePdf(contents: string[], fonts = ""): Uint8Array {
  const kids = contents.map((_, i) => `${4 + i * 2} 0 R`);
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    `<< /Type /Pages /Kids [${kids.join(" ")}] /Count ${kids.length} >>`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Courier >>",
    ...contents.flatMap((content, i) => [
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 842 595] /Resources << /Font << /F0 3 0 R ${fonts} >> >> /Contents ${5 + i * 2} 0 R >>`,
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ]),
  ];
  let pdf = "%PDF-1.7\n";
  const offsets = objects.map((body, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return String(offset).padStart(10, "0");
  });
  const xref = pdf.length;
  const size = objects.length + 1;
  pdf += `xref\n0 ${size}\n0000000000 65535 f \n`;
  pdf += offsets.map((offset) => `${offset} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new TextEncoder().encode(pdf);
}

/** Text starting at `x`, or, for `[edge]`, ending there. */
type Cell = [x: number | [edge: number], text: string];
/** One printed line. */
type Printed = Cell[];

const draw = (pages: Printed[][]) =>
  makePdf(
    pages.map((lines) =>
      lines
        .flatMap((cells, i) =>
          cells
            .filter(([, text]) => text)
            .map(([x, text]) => {
              // Every Courier glyph at 9pt is 5.4pt wide.
              const left = Array.isArray(x) ? x[0] - text.length * 5.4 : x;
              return `BT /F0 9 Tf ${left} ${560 - i * 16} Td (${text}) Tj ET`;
            }),
        )
        .join("\n"),
    ),
  );

const text = (value: string, x = 30): Printed => [[x, value]];
const rupees = (minor: number) =>
  (minor / 100).toLocaleString("en-IN", { minimumFractionDigits: 2 });
const printedDate = (day: string) =>
  `${day.slice(8)}/${day.slice(5, 7)}/${day.slice(2, 4)}`;

/* --------------------------------------------------------- bank layouts */

const txn = (
  day: number,
  key: string,
  direction: Direction,
  amount: number,
): Txn => ({
  day: `2026-12-${String(day).padStart(2, "0")}`,
  key,
  direction,
  amount,
});

const OPENING = 10_00_000;
const TXNS = [
  txn(2, "GROCER", "debit", 25_000),
  txn(3, "SALARY", "credit", 50_00_000),
  txn(5, "POWER", "debit", 1_20_050),
  txn(8, "RENT", "debit", 18_00_000),
  txn(11, "REFUND", "credit", 49_900),
  txn(15, "PHARMACY", "debit", 86_025),
  txn(19, "FUEL", "debit", 2_00_000),
  txn(23, "INTEREST", "credit", 12_300),
];

const signedAmount = (t: Txn) =>
  t.direction === "credit" ? t.amount : -t.amount;
const CLOSING = TXNS.reduce((sum, t) => sum + signedAmount(t), OPENING);
const BALANCES = TXNS.map((_, i) =>
  TXNS.slice(0, i + 1).reduce((sum, t) => sum + signedAmount(t), OPENING),
);

const letterhead: Printed[] = [
  text("SAMPLE BANK LIMITED"),
  text("Asha Sample"),
  text("12 Lotus Towers, Chennai 600001"),
  [
    [30, "asha@example.com"],
    [200, "Phone 9876543210"],
    [350, "PAN ABCDE1234F"],
  ],
  text(`Account No: ${ACCOUNT}`),
  text("Statement period 01/12/26 to 31/12/26"),
];

const DEBIT = 560;
const CREDIT = 660;
const BALANCE = 780;

const heading = (out: string, into: string): Printed[] => [
  [
    [30, "Date"],
    [100, "Narration"],
    [330, "Ref No"],
    [[DEBIT], out],
    [[CREDIT], into],
    [[BALANCE], "Balance"],
  ],
];
const HEAD = heading("Debit", "Credit");
const TWO_LINE_HEAD: Printed[] = [
  [
    [30, "Transaction"],
    [100, "Narration"],
    [[DEBIT], "Withdrawal"],
    [[CREDIT], "Deposit"],
    [[BALANCE], "Closing"],
  ],
  [
    [30, "Date"],
    [[DEBIT], "Amt."],
    [[CREDIT], "Amt."],
    [[BALANCE], "Balance"],
  ],
];

const bankRow = (t: Txn, balance: number): Printed => [
  [30, printedDate(t.day)],
  [100, `UPI-${t.key} STORES`],
  [330, "612345678901"],
  [[t.direction === "debit" ? DEBIT : CREDIT], rupees(t.amount)],
  [[BALANCE], rupees(balance)],
];
const bankRows = (change: { row?: number; amount?: number } = {}) =>
  TXNS.map((t, i) =>
    bankRow(
      i === change.row ? { ...t, amount: change.amount ?? t.amount } : t,
      BALANCES[i],
    ),
  );

const balanceLine = (name: string, value: number): Printed => [
  [100, name],
  [[BALANCE], rupees(value)],
];
const summaryBox: Printed[] = [
  text("Statement Summary"),
  [
    [30, "Opening Balance"],
    [200, "Total Debits"],
    [350, "Total Credits"],
    [500, "Closing Balance"],
  ],
  [
    [30, rupees(OPENING)],
    [200, rupees(23_31_075)],
    [350, rupees(50_62_200)],
    [500, rupees(CLOSING)],
  ],
];
const footer = (page: number, of: number): Printed =>
  text(`Page ${page} of ${of}. Queries: help@samplebank.example.com`);

/**
 * A statement on one page: either with balance lines around the rows, or with
 * only the summary box under them, as several banks print.
 */
const onePage = (
  head: Printed[],
  balances: "lines" | "box",
  rows = bankRows(),
) =>
  draw([
    [
      ...letterhead,
      ...head,
      ...(balances === "lines"
        ? [balanceLine("Opening Balance", OPENING)]
        : []),
      ...rows,
      ...(balances === "lines"
        ? [balanceLine("Closing Balance", CLOSING)]
        : summaryBox),
    ],
  ]);

const threePages = (repeat: boolean, rows = bankRows()) =>
  draw(
    [rows.slice(0, 3), rows.slice(3, 6), rows.slice(6)].map((part, page) => [
      ...(repeat || page === 0 ? [...letterhead, ...HEAD] : []),
      ...(page === 0 ? [balanceLine("Opening Balance", OPENING)] : []),
      ...part,
      ...(page === 2 ? summaryBox : []),
      footer(page + 1, 3),
    ]),
  );

const bankTruth: Expected = { opening: OPENING, closing: CLOSING, lines: TXNS };
const newestFirst: Expected = { ...bankTruth, lines: [...TXNS].reverse() };

/* --------------------------------------------------------- card layouts */

const DUE = 2_00_000;
const CARD_TXNS = [
  txn(3, "RECEIVED", "credit", 2_00_000),
  txn(4, "GROCER", "debit", 1_20_050),
  txn(9, "FUEL", "debit", 79_950),
  txn(14, "BOOKS", "debit", 45_000),
  txn(21, "REVERSAL", "credit", 45_000),
];
const PURCHASES = 2_45_000;
const PAYMENTS = 2_45_000;
const TOTAL_DUE = DUE + PURCHASES - PAYMENTS;
const cardTruth: Expected = {
  opening: DUE,
  closing: TOTAL_DUE,
  lines: CARD_TXNS,
};

const cardHeader = (number = CARD): Printed[] => [
  text("SAMPLE BANK CREDIT CARD STATEMENT"),
  text("Asha Sample"),
  text("12 Lotus Towers, Chennai 600001"),
  text("Email: asha@example.com  Mobile: 9876543210"),
  text(`Card No: ${number}`),
  text("Statement period 01/12/26 to 31/12/26"),
];
const boxAcross: Printed[] = [
  text("Account Summary"),
  [
    [30, "Previous Balance"],
    [200, "Purchases"],
    [350, "Payments"],
    [500, "Total Amount Due"],
  ],
  [
    [30, rupees(DUE)],
    [200, rupees(PURCHASES)],
    [350, rupees(PAYMENTS)],
    [500, rupees(TOTAL_DUE)],
  ],
];
const boxDown: Printed[] = [
  text("Account Summary"),
  ...[
    ["Previous Balance", DUE],
    ["Purchases", PURCHASES],
    ["Payments", PAYMENTS],
    ["Total Amount Due", TOTAL_DUE],
  ].map(
    ([name, value]): Printed => [
      [30, String(name)],
      [[300], rupees(Number(value))],
    ],
  ),
];

/** One Amount column, money in marked Cr. */
const markedCard = (
  box: Printed[],
  rows = CARD_TXNS,
  number = CARD,
  title?: string,
) =>
  draw([
    [
      ...cardHeader(number).map((line, i) =>
        i === 0 && title ? text(title) : line,
      ),
      ...box,
      [
        [30, "Date"],
        [100, "Transaction Description"],
        [[BALANCE], "Amount"],
      ],
      ...rows.map(
        (t): Printed => [
          [30, printedDate(t.day)],
          [100, `POS ${t.key} CHENNAI`],
          [
            [BALANCE],
            `${rupees(t.amount)}${t.direction === "credit" ? " Cr" : ""}`,
          ],
        ],
      ),
    ],
  ]);

/** Money out and in in columns of their own, with no marks. */
const columnCard = draw([
  [
    ...cardHeader(),
    ...boxDown,
    [
      [30, "Date"],
      [100, "Description"],
      [[DEBIT], "Purchases"],
      [[CREDIT], "Payments"],
    ],
    ...CARD_TXNS.map(
      (t): Printed => [
        [30, printedDate(t.day)],
        [100, `POS ${t.key} CHENNAI`],
        [[t.direction === "debit" ? DEBIT : CREDIT], rupees(t.amount)],
      ],
    ),
  ],
]);

/* ------------------------------------------------------------- pipeline */

async function pipeline(
  bytes: Uint8Array,
  kind: Kind,
  truth: Txn[],
  { password = null as string | null, credulous = false } = {},
) {
  vi.mocked(chat).mockImplementation(model(kind, truth, credulous));
  const read = await readPdf(bytes, password);
  if (!read.ok) throw new Error(read.reason);
  const account = findStatementAccount(read.lines, accounts);
  const table = statementTable(read.lines, owner);
  // An empty table refuses the statement: the AI is not asked.
  const result =
    table.length > 0
      ? await extractStatement("usr_asha", table, kind)
      : ({ ok: false, reason: "no table", kind: "unreadable" } as const);
  const sent = vi
    .mocked(chat)
    .mock.calls.map(([messages]) => String(messages.at(-1)?.content))
    .join("\n");
  return { lines: read.lines, account, table, result, sent };
}

type Run = Awaited<ReturnType<typeof pipeline>>;

function expectPrivate({ sent }: Run) {
  for (const personal of PERSONAL) expect(sent).not.toMatch(personal);
}

function expectAccepted(run: Run, kind: Kind, expected: Expected) {
  expect(run.account).toBe(kind);
  if (!run.result.ok) {
    throw new Error(`${run.result.reason}\n${run.table.join("\n")}`);
  }
  const { statement } = run.result;
  expect({
    opening: statement.opening,
    closing: statement.closing,
    lines: statement.lines.map(({ day, amount, direction }) => ({
      day,
      amount,
      direction,
    })),
  }).toEqual({
    opening: expected.opening,
    closing: expected.closing,
    lines: expected.lines.map(({ day, amount, direction }) => ({
      day,
      amount,
      direction,
    })),
  });
  expect(verifyStatement(statement, kind)).toBeNull();
}

/**
 * A layout's two tests. Privacy is apart, so that a known failure to read
 * cannot also hide a leak.
 */
function layout(
  name: string,
  bytes: () => Uint8Array,
  kind: Kind,
  expected: Expected,
  { password = null as string | null } = {},
) {
  const run = () => pipeline(bytes(), kind, expected.lines, { password });
  describe(name, () => {
    it("sends the AI no personal details", async () => {
      const done = await run();
      expectPrivate(done);
    });
    it("reads every line", async () =>
      expectAccepted(await run(), kind, expected));
  });
}

const fixture = (name: string) => () =>
  new Uint8Array(
    readFileSync(
      new URL(`../../../test/fixtures/statements/${name}.pdf`, import.meta.url),
    ),
  );

beforeEach(() => {
  vi.mocked(chat).mockReset();
});

describe("fixtures", () => {
  const bank: Expected = {
    opening: 10_00_000,
    closing: 14_75_000,
    lines: [
      txn(2, "STORE", "debit", 25_000),
      txn(5, "EMPLOYER", "credit", 5_00_000),
    ],
  };
  const card: Expected = {
    opening: 2_00_000,
    closing: 2_00_000,
    lines: [
      txn(3, "RECEIVED", "credit", 2_00_000),
      txn(4, "MART", "debit", 1_20_050),
      txn(9, "FUEL", "debit", 79_950),
    ],
  };
  const password = "SAMP0101";
  layout("bank, AES-256", fixture("bank-aes256"), "bank", bank, { password });
  layout("bank, RC4", fixture("bank-rc4"), "bank", bank, { password });
  layout("card", fixture("card-aes128"), "card", card, { password });
});

describe("bank layouts", () => {
  layout(
    "three pages, heading repeated, summary box",
    () => threePages(true),
    "bank",
    bankTruth,
  );
  layout(
    "three pages, heading on page 1 only",
    () => threePages(false),
    "bank",
    bankTruth,
  );

  const heads = [
    ["Debit/Credit", HEAD],
    [
      "Withdrawal Amt./Deposit Amt.",
      heading("Withdrawal Amt.", "Deposit Amt."),
    ],
    ["Debits/Credits", heading("Debits", "Credits")],
    ["two-line heading", TWO_LINE_HEAD],
  ] as const;
  for (const [name, head] of heads) {
    layout(
      `${name}, with balance lines`,
      () => onePage(head, "lines"),
      "bank",
      bankTruth,
    );
    layout(
      `${name}, balances in a summary box only`,
      () => onePage(head, "box"),
      "bank",
      bankTruth,
    );
  }

  layout(
    "newest first, with balance lines",
    () => onePage(HEAD, "lines", bankRows().reverse()),
    "bank",
    newestFirst,
  );
  layout(
    "newest first, balances in a summary box only",
    () => onePage(HEAD, "box", bankRows().reverse()),
    "bank",
    newestFirst,
  );

  layout(
    "the owner's name and number inside a narration",
    () =>
      onePage(HEAD, "lines", [
        ...bankRows(),
        text(`TRF ASHA SAMPLE ${ACCOUNT}`, 100),
      ]),
    "bank",
    bankTruth,
  );
});

/** No opening balance anywhere: the first row is proven by its column alone. */
describe("a two-line heading with no opening balance", () => {
  const statement = (rows: Printed[]) =>
    draw([[...letterhead, ...TWO_LINE_HEAD, ...rows]]);
  const orders = {
    "oldest first": bankTruth,
    "newest first": newestFirst,
  };

  describe.each(Object.entries(orders))("%s", (name, truth) => {
    const rows = () =>
      name === "oldest first" ? bankRows() : bankRows().reverse();

    layout("as printed", () => statement(rows()), "bank", truth);

    // The model says the other direction: of one row, or of all of them.
    const flips: [string, string[]][] = [
      ...TXNS.map((t): [string, string[]] => [t.key, [t.key]]),
      ["every row", TXNS.map((t) => t.key)],
    ];
    it.each(flips)("is not accepted with %s flipped", async (_, keys) => {
      const said = truth.lines.map(
        (t): Txn =>
          keys.includes(t.key)
            ? {
                ...t,
                direction: t.direction === "debit" ? "credit" : "debit",
              }
            : t,
      );
      const run = await pipeline(statement(rows()), "bank", said);
      expect(run.result.ok).toBe(false);
    });
  });
});

const other = (d: Direction): Direction => (d === "debit" ? "credit" : "debit");
const flip = (lines: Txn[], keys: string[]) =>
  lines.map((t) =>
    keys.includes(t.key) ? { ...t, direction: other(t.direction) } : t,
  );

describe("box labels above a one-line heading are no part of it", () => {
  const labels = (...names: string[]): Printed =>
    names.map((name, i): Cell => [30 + i * 130, name]);
  const boxes: Record<string, Printed[]> = {
    "a count mismatch": [
      labels("Total Debits", "Total Credits", "Closing Balance"),
      labels("1,000.00", "2,000.00"),
    ],
    "an extra count cell": [
      labels("Total Debits", "Total Credits", "Closing Balance"),
      labels("1", "1,000.00", "2,000.00", "3,000.00"),
    ],
    "a bare label line": [labels("Total Debits", "Total Credits")],
    "bare column words": [labels("Debits", "Credits")],
  };
  // One debit first, then only money in.
  const single = [
    txn(2, "GROCER", "debit", 25_025),
    txn(3, "SALARY", "credit", 50_00_000),
    txn(5, "REFUND", "credit", 49_900),
  ];
  const statement = (box: Printed[]) => {
    let balance = OPENING;
    return draw([
      [
        ...letterhead,
        ...box,
        [
          [30, "Date"],
          [100, "Narration"],
          [[DEBIT], "Amount"],
          [[BALANCE], "Balance"],
        ],
        ...single.map((t): Printed => {
          balance += signedAmount(t);
          return [
            [30, printedDate(t.day)],
            [100, `UPI-${t.key} STORES`],
            [[DEBIT], rupees(t.amount)],
            [[BALANCE], rupees(balance)],
          ];
        }),
      ],
    ]);
  };

  it.each(Object.entries(boxes))(
    "refuses the first row flipped under %s",
    async (_, box) => {
      const said = flip(single, ["GROCER"]);
      const run = await pipeline(statement(box), "bank", said);
      expect(run.result.ok).toBe(false);
    },
  );

  // The box says what would follow if the one purchase were a payment.
  it("refuses a card purchase read as a payment under Purchases and Payments", async () => {
    const rows = [txn(4, "GROCER", "debit", 1_20_050)];
    const bytes = draw([
      [
        ...cardHeader(),
        [
          [30, "Previous Balance"],
          [[300], rupees(DUE)],
        ],
        [
          [30, "Total Amount Due"],
          [[300], rupees(DUE - 1_20_050)],
        ],
        labels("Purchases", "Payments"),
        [
          [30, "Date"],
          [100, "Transaction Description"],
          [[BALANCE], "Amount"],
        ],
        [
          [30, printedDate(rows[0].day)],
          [100, "POS GROCER CHENNAI"],
          [[BALANCE], rupees(rows[0].amount)],
        ],
      ],
    ]);
    const run = await pipeline(bytes, "card", flip(rows, ["GROCER"]));
    expect(run.result).toMatchObject({ ok: false, kind: "unreadable" });
  });
});

describe("Debit, Credit and Balance over a line of Date", () => {
  type Align = (edge: number, value: string) => Cell[0];
  const alignments: Record<string, Align> = {
    right: (edge) => [edge],
    left: (edge) => edge - 60,
    centre: (edge, value) => edge - 30 - value.length * 2.7,
  };
  const statement = (at: Align) => {
    const cell = (edge: number, value: string): Cell => [
      at(edge, value),
      value,
    ];
    return draw([
      [
        ...letterhead,
        [
          [30, "Txn"],
          [100, "Value"],
          [220, "Description"],
          cell(DEBIT, "Debit"),
          cell(CREDIT, "Credit"),
          cell(BALANCE, "Balance"),
        ],
        [
          [30, "Date"],
          [100, "Date"],
        ],
        ...TXNS.map((t, i): Printed => {
          const edge = t.direction === "debit" ? DEBIT : CREDIT;
          return [
            [30, printedDate(t.day)],
            [220, `UPI-${t.key} STORES`],
            cell(edge, rupees(t.amount)),
            cell(BALANCE, rupees(BALANCES[i])),
          ];
        }),
      ],
    ]);
  };

  layout("right-aligned", () => statement(alignments.right), "bank", bankTruth);

  describe.each(Object.entries(alignments))("%s-aligned", (_, at) => {
    const flips: [string, string[]][] = [
      ...TXNS.map((t): [string, string[]] => [t.key, [t.key]]),
      ["every row", TXNS.map((t) => t.key)],
    ];
    it.each(flips)("is not accepted with %s flipped", async (_, keys) => {
      const run = await pipeline(statement(at), "bank", flip(TXNS, keys));
      expect(run.result.ok).toBe(false);
    });
  });
});

describe("card layouts", () => {
  layout(
    "summary box across, Purchases and Payments, Cr marks",
    () => markedCard(boxAcross),
    "card",
    cardTruth,
  );
  layout(
    "summary box down, Cr marks",
    () => markedCard(boxDown),
    "card",
    cardTruth,
  );
  // A right-aligned amount stands well past where "Purchases" starts, and a
  // card has no running balance to prove which column is which.
  it("refuses Purchases and Payments columns with no Cr marks", async () => {
    const run = await pipeline(columnCard, "card", CARD_TXNS);
    expectPrivate(run);
    expect(run.result).toEqual({
      ok: false,
      kind: "unreadable",
      reading: expect.anything(),
      reason:
        "This statement doesn't show which lines are money in, so it can't be checked.",
    });
  });
});

describe("card summary boxes as cards print them", () => {
  const cell = (x: number, value: string): Cell => [x, value];
  const across = (...rows: string[][]): Printed[] => [
    text("Account Summary"),
    ...rows.map((values) => values.map((v, i) => cell(30 + i * 170, v))),
  ];
  const due = rupees(DUE);
  const total = rupees(TOTAL_DUE);
  const boxes: [string, (closing: string) => Printed[]][] = [
    [
      "a due date and a card number",
      (closing) =>
        across(
          [
            "Card Number",
            "Payment Due Date",
            "Previous Balance",
            "Total Amount Due",
          ],
          [CARD, "05/01/2027", due, closing],
        ),
    ],
    [
      "a due date first",
      (closing) =>
        across(
          ["Payment Due Date", "Previous Balance", "Total Amount Due"],
          ["05/01/2027", due, closing],
        ),
    ],
    [
      "the currency before each figure",
      (closing) =>
        across(
          ["Previous Balance", "Total Amount Due"],
          [`Rs. ${due}`, `Rs. ${closing}`],
        ),
    ],
    [
      "labels over two lines",
      (closing) =>
        across(
          ["Previous", "Total Amount", "Minimum"],
          ["Balance", "Due", "Amount Due"],
          [due, closing, "200.00"],
        ),
    ],
  ];

  describe.each(boxes)("with %s", (_, box) => {
    layout("as printed", () => markedCard(box(total)), "card", cardTruth);

    it("refuses a wrong total", async () => {
      const wrong = markedCard(box(rupees(TOTAL_DUE + 100)));
      const run = await pipeline(wrong, "card", CARD_TXNS);
      expectPrivate(run);
      expect(run.result).toMatchObject({ ok: false, kind: "not_balanced" });
    });
  });
});

describe("a title above a one-line summary box", () => {
  const box = (title: string, unit = ""): Printed[] => [
    text(title),
    ...["Previous Balance", "Total Amount Due"].reduce<[Printed, Printed]>(
      ([names, figures], name, i) => [
        [...names, [30 + i * 170, name]],
        [...figures, [30 + i * 170, unit + rupees([DUE, TOTAL_DUE][i])]],
      ],
      [[], []],
    ),
  ];

  layout(
    "Card Summary",
    () => markedCard(box("Card Summary")),
    "card",
    cardTruth,
  );

  describe.each([
    "Credit Card Summary",
    "Your Card Summary",
    "Payment Summary",
    "Dues Summary",
    "Summary of Charges",
    "Credit Card Statement",
    "Current Statement",
    "Credit Card",
    "Current Dues",
    "Card Dues",
    "Payment Due",
    "Total Outstanding",
  ])("%s", (title) => {
    it.each(["", "Rs. "])(
      "is no part of a label (figures %j)",
      async (unit) => {
        const run = await pipeline(
          markedCard(box(title, unit)),
          "card",
          CARD_TXNS,
        );
        expectAccepted(run, "card", cardTruth);
      },
    );
  });
});

describe("three layouts around a one-line box", () => {
  const line = (...cells: string[]): Printed =>
    cells.map((value, i): Cell => [30 + i * 170, value]);
  const due = rupees(DUE);
  const total = rupees(TOTAL_DUE);
  const accepted = async (box: Printed[]) =>
    expectAccepted(
      await pipeline(markedCard(box), "card", CARD_TXNS),
      "card",
      cardTruth,
    );

  it.each([
    "Minimum Payment",
    "Minimum Amount",
    "Minimum Amt.",
    "Minimum Payable",
    "Minimum Payment (5%)",
    "Min. Payment",
  ])("reads the total under a line of its own saying %s", async (name) => {
    for (const figure of ["200.00", "200"]) {
      await accepted([
        line("Previous Balance", due),
        line(name, figure),
        line("Total Amount Due", total),
      ]);
    }
  });

  it.each([
    "Previous Statement",
    "Previous Balance Details",
    "Opening Summary",
    "Last Statement",
  ])("keeps Previous Balance under the title %s", async (title) => {
    await accepted([
      text(title),
      line("Previous Balance", "Total Amount Due"),
      line(due, total),
    ]);
  });

  it.each([
    ["Last", "Total Dues"],
    ["Past", "Amount Due"],
  ])("never sends %s over %s as the total", async (upper, lower) => {
    const run = await pipeline(
      markedCard([
        line("Previous Balance", upper),
        line("", lower),
        line(due, total),
      ]),
      "card",
      CARD_TXNS,
    );
    expect(run.sent).not.toContain(`${lower} ${total}`);
    expect(run.result.ok).toBe(false);
  });
});

/**
 * pdf.js hands over digit groups set in Courier one by one, and `readPdf`
 * leaves wide gaps between them.
 */
describe("a number printed in groups", () => {
  const spaced = "4111 1111 1111 4321";

  it("still names the card account", async () => {
    const bytes = markedCard(boxDown, CARD_TXNS, spaced);
    const run = await pipeline(bytes, "card", CARD_TXNS);
    expectPrivate(run);
    expectAccepted(run, "card", cardTruth);
  });

  it.each([
    ["a card number", spaced],
    ["an account number", "5010 0012 3412 34"],
    ["a part-starred card number", "5234 XXXX XXXX 4321"],
  ])("hides %s in a narration", async (_, number) => {
    const bytes = onePage(HEAD, "lines", [
      ...bankRows(),
      text(`TRF TO ${number}`, 100),
    ]);
    const run = await pipeline(bytes, "bank", TXNS);
    expectPrivate(run);
    expect(run.sent).not.toMatch(/4321|XXXX|3412/);
    expectAccepted(run, "bank", bankTruth);
  });
});

describe("a fixed-deposit table after the transactions", () => {
  const deposits = (title: string, head: Printed): Printed[] => [
    text(title),
    head,
    ...["01/04/26", "15/06/26", "20/09/26"].map(
      (date, i): Printed => [
        [30, date],
        [100, `FD00012${i}`],
        [[DEBIT], rupees(50_00_000 + i)],
        [[BALANCE], rupees(53_50_000 + i)],
      ],
    ),
  ];
  const tables = {
    "under its own heading": deposits("Fixed Deposits", [
      [30, "Open Date"],
      [100, "Deposit No"],
      [[DEBIT], "Principal Amount"],
      [[BALANCE], "Maturity Amount"],
    ]),
    "with a heading that names no date": deposits("Fixed Deposits", [
      [100, "Deposit No"],
      [[DEBIT], "Principal"],
      [[BALANCE], "Maturity Value"],
    ]),
  };
  const pages = (table: Printed[], where: "same page" | "next page") => {
    const statement = [
      ...letterhead,
      ...HEAD,
      balanceLine("Opening Balance", OPENING),
      ...bankRows(),
      balanceLine("Closing Balance", CLOSING),
    ];
    return draw(
      where === "same page"
        ? [[...statement, ...table]]
        : [statement, [...letterhead, ...table]],
    );
  };

  describe.each(Object.entries(tables))("%s", (_, table) => {
    describe.each(["same page", "next page"] as const)("on the %s", (where) => {
      it.each([
        ["skips what it does not know", false],
        ["takes every dated figure for a payment", true],
      ])("is never taken as payments by a model that %s", async (_, c) => {
        const run = await pipeline(pages(table, where), "bank", TXNS, {
          credulous: c,
        });
        expectPrivate(run);
        // Refusing is safe; accepting must give the transactions and no more.
        if (run.result.ok) expectAccepted(run, "bank", bankTruth);
        else expect(run.result.kind).toMatch(/unreadable|not_balanced/);
      });
    });
  });
});

describe("a dated fixed-deposit table", () => {
  it("is refused, not checked without its deposits", async () => {
    const bytes = draw([
      [
        ...letterhead,
        ...HEAD,
        balanceLine("Opening Balance", OPENING),
        ...bankRows(),
        balanceLine("Closing Balance", CLOSING),
        text("Fixed Deposits"),
        [
          [30, "Open Date"],
          [100, "Deposit No"],
          [[DEBIT], "Principal Amount"],
          [[BALANCE], "Maturity Amount"],
        ],
        [
          [30, "01/04/26"],
          [100, "FD000120"],
          [[DEBIT], rupees(50_00_000)],
          [[BALANCE], rupees(53_50_000)],
        ],
      ],
    ]);
    const run = await pipeline(bytes, "bank", TXNS);
    expect(run.result).toEqual({
      ok: false,
      kind: "unreadable",
      reading: expect.anything(),
      reason: "A transaction line was left out when reading.",
    });
  });
});

describe("one row changed so the balances don't follow", () => {
  it.each([
    ["a one-page statement", () => onePage(HEAD, "lines", changed())],
    ["a three-page statement", () => threePages(true, changed())],
    ["a newest-first one", () => onePage(HEAD, "lines", changed().reverse())],
  ])("is not_balanced on %s", async (_, bytes) => {
    const run = await pipeline(bytes(), "bank", TXNS);
    expectPrivate(run);
    expect(run.account).toBe("bank");
    expect(run.result).toMatchObject({ ok: false, kind: "not_balanced" });
  });

  it("is not_balanced on a card", async () => {
    const rows = CARD_TXNS.map((t, i) =>
      i === 2 ? { ...t, amount: t.amount + 100 } : t,
    );
    const run = await pipeline(markedCard(boxDown, rows), "card", CARD_TXNS);
    expectPrivate(run);
    expect(run.account).toBe("card");
    expect(run.result).toMatchObject({ ok: false, kind: "not_balanced" });
  });

  function changed() {
    return bankRows({ row: 3, amount: TXNS[3].amount + 100 });
  }
});

describe("HDFC Date & Time card statements", () => {
  const title = (rewards: boolean, left = 90): Printed => [
    [left, "DATE & TIME"],
    [210, "TRANSACTION DESCRIPTION"],
    ...(rewards ? [[390, "REWARDS"] as Cell] : []),
    [480, "AMOUNT"],
    [540, "PI"],
  ];
  const entry = (details: string, value: string, left = 90): Printed => [
    [left, "02/12/2026| 12:30"],
    [210, details],
    [[513], value],
    [540, "l"],
  ];
  const card = async (
    totals: string,
    rows: Printed[],
    second: Printed[] = [],
    rewards = false,
  ) => {
    const pages = [
      [
        text("HDFC Bank Credit Card Statement"),
        text("Billing Period 01 Dec, 2026 - 31 Dec, 2026"),
        text("PAYMENTS/CREDITS   PURCHASES/DEBIT"),
        text("PREVIOUS STATEMENT DUES   FINANCE CHARGES   TOTAL AMOUNT DUE"),
        text("RECEIVED    Current Billing Cycle"),
        text("_"),
        text(totals),
        text("MINIMUM DUE   C 100.00"),
        text("Opening Balance   Reward Points   9,000.00"),
        title(rewards),
        ...rows,
        text("Page 1 of 2"),
      ],
      [
        text("Offers on your card"),
        ...second,
        text("Eligible for EMI   TOTAL AMOUNT    C 999.00"),
      ],
    ];
    const pdf = await readPdf(draw(pages), null);
    if (!pdf.ok) throw new Error(pdf.reason);
    return readHdfcCard(pdf.lines, owner);
  };
  const totals = "C 500.00   C 500.00 + C 125.32 + C 0.00 = C 125.00";
  const payment = entry("PAYMENT", "+ C 500.00");
  const purchase = entry("UPI SHOP", "C 125.32");
  it("keeps a wrapped payment and subsequent UPI purchases under Rewards", async () => {
    const result = await card(
      totals,
      [
        text("CARD PAYMENT Ref#", 210),
        entry("", "+ C 500.00"),
        text("123456789012345", 210),
        entry("UPI SHOP", "C 25.32"),
        entry("UPI SHOP", "C 100.00"),
      ],
      [],
      true,
    );
    expect(result).toMatchObject({
      ok: true,
      statement: {
        opening: 50000,
        closing: 12500,
        lines: [
          {
            description: "CARD PAYMENT",
            reference: "123456789012345",
            direction: "credit",
            amount: 50000,
          },
          { direction: "debit", amount: 2532 },
          { direction: "debit", amount: 10000 },
        ],
      },
    });
  });
  it("repositions the columns on page two and checks charges and waivers", async () => {
    const run = () =>
      card(
        "C 500.00   C 513.20 + C 600.00 + C 5.00 = C 592.00",
        [
          entry("EMI PURCHASE", "C 600.00"),
          payment,
          entry("PETRO SURCHARGE WAIVER", "+ C 3.20"),
        ],
        [
          title(false, 30),
          entry("REFUND", "+ C 10.00", 30),
          entry("INTEREST", "C 5.00", 30),
        ],
      );
    const result = await run();
    expect(result).toMatchObject({
      ok: true,
      statement: {
        closing: 59200,
        lines: [
          { direction: "debit", amount: 60000 },
          { direction: "credit", amount: 50000 },
          { direction: "credit", amount: 320 },
          { direction: "credit", amount: 1000 },
          { direction: "debit", amount: 500 },
        ],
      },
    });
    expect(await run()).toEqual(result);
  });
  it("allows only debits or only credits when both totals prove them", async () => {
    expect(
      await card("C 0.00   C 0.00 + C 125.32 + C 0.00 = C 125.00", [purchase]),
    ).toMatchObject({ ok: true });
    expect(
      await card("C 500.00   C 500.00 + C 0.00 + C 0.00 = C 0.00", [payment]),
    ).toMatchObject({ ok: true });
  });
  it("refuses a missing or contradictory marker with the exact row for review", async () => {
    for (const printed of ["- C 125.32", "125.32"]) {
      expect(
        await card(totals, [payment, entry("UPI SHOP", printed)]),
      ).toMatchObject({
        ok: false,
        kind: "unreadable",
        reading: {
          lines: [
            { problem: null },
            {
              direction: null,
              amount: 12532,
              description: expect.stringMatching(/^UPI SHOP/),
              problem: expect.stringMatching(/direction marker/),
            },
          ],
        },
      });
    }
  });
  it("distinguishes a damaged amount from a missing direction", async () => {
    expect(
      await card(totals, [payment, entry("UPI SHOP", "C 12?.32")]),
    ).toMatchObject({
      ok: false,
      kind: "unreadable",
      reason: expect.stringMatching(/Transaction 2.*amount/),
    });
  });
  it("rejects missing, doubled or offsetting rows, wrong rounding and even a paise off", async () => {
    for (const rows of [
      [payment],
      [payment, purchase, purchase],
      [payment, entry("UPI SHOP", "C 125.31")],
      [payment, purchase, entry("X", "C 10.00"), entry("Y", "+ C 10.00")],
    ]) {
      expect(await card(totals, rows)).toMatchObject({
        ok: false,
        kind: "not_balanced",
      });
    }
    expect(
      await card(totals.replace("125.00", "126.00"), [payment, purchase]),
    ).toMatchObject({ ok: false, kind: "not_balanced" });
    expect(await card("C 125.00", [payment, purchase])).toMatchObject({
      ok: false,
      kind: "unreadable",
    });
  });
});

it("keeps SBI cards with plain marked amounts on the generic path", async () => {
  const run = await pipeline(
    markedCard(boxAcross, CARD_TXNS, CARD, "SBI Card Credit Card Statement"),
    "card",
    CARD_TXNS,
  );
  expect(readIciciCard(run.lines, owner)).toBeNull();
  expectAccepted(run, "card", cardTruth);
});

describe("ICICI Rubyx overlapping PDF layers", () => {
  // Synthetic stream with the original column order and glyph strings.
  // No card number, customer details, serial numbers or embedded bank fonts.
  const at = (x: number, y: number, value: string, font = "F0") =>
    `BT /${font} 9 Tf ${x} ${y} Td (${value}) Tj ET`;
  const printed = (x: number, y: number, value: string) =>
    at(x, y, value, "F1");
  const source = [
    at(30, 560, "ICICI Bank Credit Card Statement"),
    at(30, 540, "Statement Summary"),
    at(30, 520, "Total Amount due"),
    at(180, 520, "Previous Balance"),
    at(330, 520, "Purchases / Charges"),
    at(480, 520, "Cash Advances"),
    at(630, 520, "Payments / Credits"),
    printed(48, 505, "TX,TTW.UA"),
    printed(200, 501, "R,AYX.AA"),
    printed(350, 501, "TX,TTW.UA"),
    printed(500, 501, "A.AA"),
    printed(650, 501, "R,AYX.AA"),
    at(30, 480, "Minimum Amount due"),
    at(180, 480, "Credit Summary"),
    printed(48, 460, "U,RRA.AA"),
    at(180, 460, "Credit Limit"),
    at(340, 460, "Available Credit"),
    at(30, 440, "Total amount due is not paid"),
    printed(200, 440, "Y,YA,AAA.AA"),
    at(30, 420, "Date"),
    at(110, 420, "SerNo."),
    at(210, 420, "Transaction Details"),
    at(490, 420, "Reward"),
    at(580, 420, "Intl."),
    at(680, 420, "Amount (in Rs)"),
    ...[
      ["30/11/2026", "Payment", "905.83 CR", "R,AYX.AA"],
      ["03/12/2026", "Merchant", "28240.83", "TT,YYZ.AA"],
      ["11/12/2026", "Netflix", "540.83", "WUZ.AA"],
      ["18/12/2026", "Annual Fee", "1666.67", "S,AAA.AA"],
      ["18/12/2026", "IGST-CI@18%", "300.00", "TWA.AA"],
      ["26/12/2026", "Entertainment", "365.33", "UTY.UA"],
    ].flatMap(([date, description, hidden, visible], i) => {
      const y = 390 - i * 25;
      return [
        at(30, y, date),
        at(210, y, description),
        at(490, y, "6"),
        at(688, y, hidden),
        printed(688, y, visible),
        i === 0 ? at(735, y, "CR") : "",
      ];
    }),
    at(210, 329, "Mumbai"),
    at(30, 245, "# International Spends"),
    at(30, 220, "Statement period : November 29, 2026 to December 28, 2026"),
    at(30, 200, "Offer Total Amount Due 24000.00"),
  ].join("\n");
  async function read(stream = source) {
    const pdf = await readPdf(
      makePdf(
        [stream],
        "/F1 << /Type /Font /Subtype /Type1 /BaseFont /VartaSet3 >>",
      ),
      null,
    );
    if (!pdf.ok) throw new Error(pdf.reason);
    return readIciciCard(pdf.lines, owner);
  }
  it("uses the printed amounts on all six rows and reconciles exactly on retry", async () => {
    const result = await read();
    expect(result).toMatchObject({
      ok: true,
      statement: {
        opening: 108700,
        closing: 3733640,
        lines: [
          { amount: 108700, direction: "credit" },
          { amount: 3388900 },
          { description: "Netflix Mumbai", amount: 64900 },
          { amount: 200000 },
          { description: "IGST-CI@18%", amount: 36000 },
          { amount: 43840 },
        ],
      },
    });
    expect(await read()).toEqual(result);
    expect(await read(source.replace("TWA.AA", "TWA"))).toEqual(result);
  });
  it.each([
    ["missing visible credit marker", source.replace(at(735, 390, "CR"), "")],
    ["missing", source.replace(printed(688, 340, "WUZ.AA"), "")],
    [
      "wrong column",
      source.replace(printed(688, 340, "WUZ.AA"), printed(580, 340, "WUZ.AA")),
    ],
    [
      "wrong row",
      source.replace(printed(688, 340, "WUZ.AA"), printed(688, 315, "WUZ.AA")),
    ],
    ["ambiguous", `${source}\n${printed(700, 340, "WUZ.AA")}`],
    ["unknown font", source.replaceAll("/F1", "/F0")],
    ["ambiguous closing", `${source}\n${printed(40, 496, "S,AAA.AA")}`],
  ])("rejects %s source evidence", async (_, stream) => {
    expect(await read(stream)).toMatchObject({ ok: false, kind: "unreadable" });
  });
  it.each([
    [
      "a one-paisa closing discrepancy",
      source.replace("TX,TTW.UA", "TX,TTW.UR"),
    ],
    [
      "a duplicated transaction",
      [
        source,
        at(30, 250, "26/12/2026"),
        at(210, 250, "Entertainment"),
        printed(688, 250, "UTY.UA"),
      ].join("\n"),
    ],
    [
      "a missing transaction",
      source
        .split("\n")
        .filter((line) => !line.includes(" 265 Td "))
        .join("\n"),
    ],
  ])("refuses reconciliation for %s", async (_, stream) => {
    expect(await read(stream)).toMatchObject({
      ok: false,
      kind: "not_balanced",
    });
  });
  it("checks subtotals even if net movement matches", async () => {
    expect(
      await read(
        source
          .replace("WUZ.AA", "WUZ.AR")
          .replace(
            printed(688, 390, "R,AYX.AA"),
            printed(688, 390, "R,AYX.AR"),
          ),
      ),
    ).toMatchObject({ ok: false, kind: "not_balanced" });
  });
});
