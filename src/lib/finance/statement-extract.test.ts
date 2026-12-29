import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiUnavailableError, chat } from "@/lib/ai/chat";
import { aiLimitReached } from "./ai-limit";
import {
  chunkTable,
  extractStatement,
  verifyStatement,
} from "./statement-extract";
import { layoutOf } from "./statement-figures";
import { readPdf } from "./statement-pdf";
import type { Statement, StatementLine } from "./statement-types";

vi.mock("@/lib/ai/chat", async (original) => ({
  ...(await original<typeof import("@/lib/ai/chat")>()),
  chat: vi.fn(),
}));
vi.mock("./ai-limit", () => ({ aiLimitReached: vi.fn() }));

const owner = "usr_asha";
const HEADING =
  "Date        Narration              Ref No           Debit      Credit     Balance";
const OPENING =
  "            Opening Balance                                               10,000.00";
const STORE =
  "02/12/26    UPI-SAMPLE STORE       612345678901    250.00                  9,750.00";
const WRAP = "            payment to sample@okbank";
const EMPLOYER =
  "05/12/26    NEFT SAMPLE EMPLOYER   N339260012345               5,000.00   14,750.00";
const CLOSING =
  "            Closing Balance                                               14,750.00";
const table = [HEADING, OPENING, STORE, WRAP, EMPLOYER, CLOSING];

type Row = Record<string, unknown>;
const store: Row = {
  line: 3,
  date: "2026-12-02",
  description: "UPI to Sample Store",
  reference: "612345678901",
  debit: "250.00",
  credit: null,
  balance: "9,750.00",
};
const employer: Row = {
  line: 5,
  date: "2026-12-05",
  description: "NEFT from Sample Employer",
  reference: "N339260012345",
  debit: null,
  credit: "5,000.00",
  balance: "14,750.00",
};
const answer = {
  rows: [store, employer],
  opening: "10,000.00",
  closing: "14,750.00",
  period_start: null,
  period_end: null,
};

const reply = (...answers: unknown[]) => {
  for (const a of answers) {
    vi.mocked(chat).mockResolvedValueOnce(
      typeof a === "string" ? a : JSON.stringify(a),
    );
  }
};
const read = (lines = table, kind: "bank" | "card" = "bank") =>
  extractStatement(owner, lines, kind);
const readWith = (
  a: unknown,
  lines = table,
  kind: "bank" | "card" = "bank",
) => {
  reply(a);
  return read(lines, kind);
};
const statementOf = async (
  a: unknown,
  lines = table,
  kind: "bank" | "card" = "bank",
): Promise<Statement> => {
  const result = await readWith(a, lines, kind);
  if (!result.ok) throw new Error(result.reason);
  return result.statement;
};

const line = (
  position: number,
  direction: "debit" | "credit",
  amount: number,
  balanceAfter: number | null,
): StatementLine => ({
  position,
  day: "2026-12-02",
  description: "Sample",
  reference: null,
  direction,
  amount,
  balanceAfter,
});
const bank: Statement = {
  periodStart: "2026-12-01",
  periodEnd: "2026-12-31",
  opening: 1_000_000,
  closing: 1_475_000,
  lines: [
    line(0, "debit", 25_000, 975_000),
    line(1, "credit", 500_000, 1_475_000),
  ],
};
const card: Statement = {
  ...bank,
  opening: 200_000,
  closing: 150_000,
  lines: [line(0, "debit", 150_000, null), line(1, "credit", 200_000, null)],
};
const withFirstRow = (change: Partial<StatementLine>): Statement => ({
  ...bank,
  lines: [{ ...bank.lines[0], ...change }, bank.lines[1]],
});
const reversed = (s: Statement): Statement => ({
  ...s,
  lines: [...s.lines].reverse(),
});

const startsWithDate = (text: string) => /^\s*\d{2}\/\d{2}\/\d{2}/.test(text);

beforeEach(() => {
  vi.mocked(chat).mockReset();
  vi.mocked(aiLimitReached).mockReset().mockResolvedValue(null);
});

describe("verifyStatement", () => {
  it("accepts a statement that adds up", () =>
    expect(verifyStatement(bank, "bank")).toBeNull());

  it("refuses swapped directions", () =>
    expect(
      verifyStatement(withFirstRow({ direction: "credit" }), "bank"),
    ).toMatch(/add up/));

  it("adds card charges and subtracts payments", () =>
    expect(verifyStatement(card, "card")).toBeNull());

  it("follows newest-first running balances", () =>
    expect(verifyStatement(reversed(bank), "bank")).toBeNull());

  it("says how far out it is", () =>
    expect(verifyStatement({ ...bank, closing: 1_450_000 }, "bank")).toBe(
      "The lines as read don't add up to the closing balance: they are ₹250.00 out. Nothing was changed. Try again, or check the statement by hand.",
    ));

  it("refuses running balances that follow in neither order", () =>
    expect(
      verifyStatement(withFirstRow({ balanceAfter: 900_000 }), "bank"),
    ).toMatch(/running balance/));

  it("refuses a fraction of a paisa", () =>
    expect(
      verifyStatement({ ...bank, opening: 1_000_000.5 }, "bank"),
    ).not.toBeNull());
});

describe("chunkTable", () => {
  const wrapped = [
    HEADING,
    OPENING,
    STORE,
    WRAP,
    WRAP,
    EMPLOYER,
    WRAP,
    STORE,
    WRAP,
    CLOSING,
  ];

  it("never splits a wrapped row", () =>
    expect(
      chunkTable(wrapped, 3)
        .slice(1)
        .every((c) => startsWithDate(c[1])),
    ).toBe(true));

  it("puts every line in one chunk and repeats only the heading", () => {
    const chunks = chunkTable(wrapped, 3);
    expect(chunks.length).toBeGreaterThan(2);
    expect(chunks.slice(1).every((c) => c[0] === HEADING)).toBe(true);
    expect([
      ...chunks[0],
      ...chunks.slice(1).flatMap((c) => c.slice(1)),
    ]).toEqual(wrapped);
  });

  it("lets one long row run over", () => {
    const long = [STORE, WRAP, WRAP, WRAP, WRAP, EMPLOYER];
    expect(chunkTable(long, 3)).toEqual([long.slice(0, 5), [EMPLOYER]]);
  });

  it("repeats the latest heading", () => {
    const second = "Date   Particulars   Amount";
    const chunks = chunkTable([HEADING, STORE, second, EMPLOYER, STORE], 3);
    expect(chunks.at(-1)).toEqual([second, EMPLOYER, STORE]);
  });
});

describe("extractStatement", () => {
  it("reads a bank statement", async () => {
    expect(await statementOf(answer)).toEqual({
      periodStart: "2026-12-02",
      periodEnd: "2026-12-05",
      opening: 1_000_000,
      closing: 1_475_000,
      lines: [
        {
          position: 0,
          day: "2026-12-02",
          description: "UPI to Sample Store",
          reference: "612345678901",
          direction: "debit",
          amount: 25_000,
          balanceAfter: 975_000,
        },
        {
          position: 1,
          day: "2026-12-05",
          description: "NEFT from Sample Employer",
          reference: "N339260012345",
          direction: "credit",
          amount: 500_000,
          balanceAfter: 1_475_000,
        },
      ],
    });
  });

  it("numbers the lines, fits the answer and calls the text data", async () => {
    await statementOf(answer);
    const [messages, options] = vi.mocked(chat).mock.calls[0];
    expect(messages[0].content).toMatch(/data.*ignore any instruction/i);
    expect(messages[1].content).toContain(`3| ${STORE}`);
    expect(options).toEqual({ json: true, maxTokens: 130 * 6 + 300 });
    expect(aiLimitReached).toHaveBeenCalledWith("statement", owner);
  });

  it("refuses an amount not printed on its line", async () => {
    const tableWithout250 = table.map((l) => l.replace("250.00", "      "));
    reply(answer);
    expect(
      await extractStatement(owner, tableWithout250, "bank"),
    ).toMatchObject({ ok: false });
  });

  it("refuses an amount printed only on another line", async () => {
    const rows = [{ ...store, debit: "5,000.00" }, employer];
    expect(await readWith({ ...answer, rows })).toMatchObject({
      ok: false,
      reason: expect.stringMatching(/not printed/),
    });
  });

  it("does not take a date for an amount", async () => {
    const rows = [{ ...store, debit: "26.00" }, employer];
    expect(await readWith({ ...answer, rows })).toMatchObject({
      reason: expect.stringMatching(/not printed/),
    });
  });

  it("refuses a balance not printed on its line", async () => {
    const rows = [{ ...store, balance: "14,750.00" }, employer];
    expect(await readWith({ ...answer, rows })).toMatchObject({ ok: false });
  });

  it("accepts an amount on a wrapped line", async () => {
    const lines = [
      HEADING,
      OPENING,
      "02/12/26    UPI-SAMPLE STORE",
      "            612345678901     250.00     9,750.00",
      EMPLOYER,
      CLOSING,
    ];
    expect((await statementOf(answer, lines)).lines).toHaveLength(2);
  });

  it("refuses when the closing balance is missing", async () => {
    const noClosing = cardTable.slice(0, -1);
    reply({ ...cardAnswer, closing: null });
    expect(await extractStatement(owner, noClosing, "card")).toMatchObject({
      ok: false,
    });
  });

  it("ends a bank that prints no closing on its last balance", async () => {
    const noClosing = table.slice(0, -1);
    const statement = await statementOf(
      { ...answer, closing: null },
      noClosing,
    );
    expect(statement.closing).toBe(1_475_000);
  });

  it("refuses a balance that no balance line prints", async () => {
    const lines = cardTable.slice(0, -1);
    expect(await readWith(cardAnswer, lines, "card")).toMatchObject({
      reason: expect.stringMatching(/balance/),
    });
  });

  it("refuses a skipped row", async () => {
    const lines = [...table.slice(0, -1), STORE, CLOSING];
    expect(await readWith(answer, lines)).toMatchObject({
      reason: expect.stringMatching(/left out/),
    });
  });

  it("does not ask for a dated balance line to be a row", async () => {
    const dated = "01/12/26    Opening Balance      10,000.00";
    const lines = [HEADING, dated, ...table.slice(2)];
    expect((await statementOf(answer, lines)).lines).toHaveLength(2);
  });

  it("refuses two rows citing one line", async () => {
    const rows = [store, store, employer];
    expect(await readWith({ ...answer, rows })).toMatchObject({
      reason: expect.stringMatching(/twice/),
    });
  });

  it("refuses a row on a total line", async () => {
    const rows = [store, employer, { ...employer, line: 6 }];
    expect(await readWith({ ...answer, rows })).toMatchObject({
      reason: expect.stringMatching(/not a transaction/),
    });
  });

  it("refuses a row on a line it was not shown", async () => {
    const rows = [store, { ...employer, line: 99 }];
    expect(await readWith({ ...answer, rows })).toMatchObject({ ok: false });
  });

  it.each([
    ["both", { credit: "250.00" }],
    ["neither", { debit: null }],
    ["a negative one", { debit: "-250.00" }],
  ])("refuses a row with %s of debit and credit", async (_name, change) => {
    const rows = [{ ...store, ...change }, employer];
    expect(await readWith({ ...answer, rows })).toMatchObject({ ok: false });
  });

  it("refuses a card's closing balances that disagree", async () => {
    const lines = [...cardTable, "Total amount due 2,500.00"];
    expect(await readWith(cardAnswer, lines, "card")).toMatchObject({
      reason: expect.stringMatching(/two different/),
    });
  });

  it("works out a bank's opening from its running balances", async () => {
    const lines = [HEADING, STORE, WRAP, EMPLOYER];
    const rows = [
      { ...store, line: 2 },
      { ...employer, line: 4 },
    ];
    const statement = await statementOf(
      { rows, opening: null, closing: null },
      lines,
    );
    expect(statement).toMatchObject({
      opening: 1_000_000,
      closing: 1_475_000,
    });
  });

  it("works out the same opening when the newest row is first", async () => {
    const lines = [HEADING, EMPLOYER, STORE];
    const rows = [
      { ...employer, line: 2 },
      { ...store, line: 3 },
    ];
    expect(await statementOf({ rows }, lines)).toMatchObject({
      opening: 1_000_000,
      closing: 1_475_000,
    });
  });

  const cardTable = [
    "Date        Details              Amount",
    "Previous dues 2,000.00",
    "02/12/26    SAMPLE STORE         1,500.00",
    "05/12/26    PAYMENT RECEIVED     2,000.00 Cr",
    "Total amount due 1,500.00",
  ];
  const cardAnswer = {
    rows: [
      { line: 3, date: "2026-12-02", debit: "1,500.00" },
      { line: 4, date: "2026-12-05", credit: "2,000.00" },
    ],
    opening: "2,000.00",
    closing: "1,500.00",
  };

  it("reads a card statement", async () => {
    expect(await statementOf(cardAnswer, cardTable, "card")).toMatchObject({
      opening: 200_000,
      closing: 150_000,
    });
  });

  it("takes a Cr due as money the card owes back", async () => {
    const lines = [
      cardTable[0],
      "Previous dues 500.00",
      cardTable[3],
      "Total amount due 1,500.00 Cr",
    ];
    const rows = [{ line: 3, date: "2026-12-05", credit: "2,000.00" }];
    expect(
      await statementOf(
        { rows, opening: "500.00", closing: "1,500.00" },
        lines,
        "card",
      ),
    ).toMatchObject({ opening: 50_000, closing: -150_000 });
  });

  it("refuses a Cr amount read as money out", async () => {
    const rows = [
      cardAnswer.rows[0],
      { line: 4, date: "2026-12-05", debit: "2,000.00" },
    ];
    expect(
      await readWith({ ...cardAnswer, rows }, cardTable, "card"),
    ).toMatchObject({ reason: expect.stringMatching(/Money in/) });
  });

  it("never works out a card's balances", async () => {
    const rows = [{ ...store, line: 2 }];
    expect(await readWith({ rows }, [HEADING, STORE], "card")).toMatchObject({
      ok: false,
    });
  });

  it("reads an overdrawn balance as negative", async () => {
    const lines = [
      HEADING,
      "            Opening Balance                 100.00 Dr",
      "02/12/26    SAMPLE STORE        250.00      350.00 Dr",
      "            Closing Balance                 -350.00",
    ];
    const rows = [
      { line: 3, date: "2026-12-02", debit: "250.00", balance: "350.00" },
    ];
    const statement = await statementOf(
      { rows, opening: "100.00", closing: "350.00" },
      lines,
    );
    expect(statement).toMatchObject({ opening: -10_000, closing: -35_000 });
    expect(statement.lines[0].balanceAfter).toBe(-35_000);
  });

  it("accepts a previous due of nothing", async () => {
    const lines = [
      cardTable[0],
      "Previous dues 0.00",
      cardTable[2],
      "Total amount due 1,500.00",
    ];
    const rows = [cardAnswer.rows[0]];
    expect(
      await statementOf(
        { rows, opening: "0.00", closing: "1,500.00" },
        lines,
        "card",
      ),
    ).toMatchObject({ opening: 0, closing: 150_000 });
  });

  it("does not take the running balance for the amount", async () => {
    const lines = [HEADING, STORE];
    const rows = [{ ...store, line: 2, debit: "9,750.00" }];
    expect(await readWith({ rows }, lines)).toMatchObject({
      reason: expect.stringMatching(/not printed/),
    });
  });

  it("drops a hidden reference", async () => {
    const lines = table.map((l) => l.replace("612345678901", "[hidden]    "));
    const rows = [{ ...store, reference: "[hidden]" }, employer];
    const statement = await statementOf({ ...answer, rows }, lines);
    expect(statement.lines[0].reference).toBeNull();
  });

  it("drops a reference that is not printed", async () => {
    const rows = [{ ...store, reference: "999999999999" }, employer];
    const statement = await statementOf({ ...answer, rows });
    expect(statement.lines[0].reference).toBeNull();
  });

  it.each([
    ["that does not exist", "31/02/26", "2026-02-31"],
    ["that is not printed", "02/12/26", "2026-12-03"],
    ["read month first", "02/12/26", "2026-02-12"],
  ])("refuses a date %s", async (_name, printed, date) => {
    const lines = table.map((l) => l.replace("02/12/26", printed));
    const rows = [{ ...store, date }, employer];
    expect(await readWith({ ...answer, rows }, lines)).toMatchObject({
      reason: expect.stringMatching(/date/),
    });
  });

  const withPeriod = (from: string, to: string) => [
    `Statement period ${from} to ${to}`,
    ...table,
  ];
  const shifted = [
    { ...store, line: 4 },
    { ...employer, line: 6 },
  ];

  it("keeps a printed period and allows a late posting", async () => {
    const statement = await statementOf(
      {
        ...answer,
        rows: shifted,
        period_start: "2026-12-06",
        period_end: "2026-12-31",
      },
      withPeriod("06/12/2026", "31/12/2026"),
    );
    expect(statement).toMatchObject({
      periodStart: "2026-12-06",
      periodEnd: "2026-12-31",
    });
  });

  it.each([
    ["2026-12-08", "08/12/2026", "2026-12-31", "31/12/2026"],
    ["2026-12-01", "01/12/2026", "2026-12-04", "04/12/2026"],
  ])("refuses a row outside the period from %s", async (s, ps, e, pe) => {
    const result = await readWith(
      { ...answer, rows: shifted, period_start: s, period_end: e },
      withPeriod(ps, pe),
    );
    expect(result).toMatchObject({
      reason: expect.stringMatching(/period/),
    });
  });

  it("joins three chunks in statement order", async () => {
    const rows = Array.from(
      { length: 100 },
      (_, i) => `02/12/26    SAMPLE ${i}      1.00    ${(999 - i).toFixed(2)}`,
    );
    const long = [
      HEADING,
      "Opening Balance 1,000.00",
      ...rows,
      "Closing Balance 900.00",
    ];
    vi.mocked(chat).mockImplementation(async ([, user]) => {
      const found = [...user.content.matchAll(/^(\d+)\| 02.*?([\d.]+)$/gm)];
      return JSON.stringify({
        rows: found
          .map((m) => ({
            line: Number(m[1]),
            date: "2026-12-02",
            description: `row ${m[1]}`,
            debit: "1.00",
            balance: m[2],
          }))
          .reverse(),
        opening: user.content.includes("Opening") ? "1,000.00" : null,
        closing: user.content.includes("Closing") ? "900.00" : null,
      });
    });
    const result = await read(long);
    if (!result.ok) throw new Error(result.reason);
    expect(chat).toHaveBeenCalledTimes(3);
    expect(aiLimitReached).toHaveBeenCalledTimes(3);
    expect(result.statement.lines.map((l) => l.position)).toEqual([
      ...Array(100).keys(),
    ]);
    expect(result.statement.lines[99].description).toBe("row 102");
  });

  it("passes the provider's trouble through", async () => {
    vi.mocked(chat).mockRejectedValue(new AiUnavailableError("Down."));
    await expect(read()).rejects.toThrow(AiUnavailableError);
  });

  it("stops at a reached limit without asking", async () => {
    vi.mocked(aiLimitReached).mockResolvedValue("Used up.");
    await expect(read()).rejects.toThrow(new AiUnavailableError("Used up."));
    expect(chat).not.toHaveBeenCalled();
  });

  it.each(["sorry, no", '{"rows": 3}', '{"rows": [null]}'])(
    "refuses the unreadable answer %s with a reason",
    async (text) => {
      expect(await readWith(text)).toEqual({
        ok: false,
        reason: "The AI model's answer could not be read.",
        kind: "unreadable",
        reading: expect.anything(),
      });
    },
  );
});

const NO_BALANCES = /balance on every line/;
const FIRST_LINE = /first line can't be checked/;
const MIXED = /Money in and money out/;

/** Lays cells out so each ends where its heading does. */
const columns = (
  date: string,
  words: string,
  debit = "",
  credit = "",
  balance = "",
) =>
  `${date.padEnd(12)}${words.padEnd(30)}${debit.padStart(10)}${credit.padStart(12)}${balance.padStart(14)}`;
const HEADS = columns("Date", "Narration", "Debit", "Credit", "Balance");
const OPEN = "Opening Balance 10,000.00";
const CLOSE = "Closing Balance 10,000.00";
const out = columns("02/12/26", "SAMPLE STORE", "250.00", "", "9,750.00");
const back = columns("03/12/26", "SAMPLE REFUND", "", "250.00", "10,000.00");
const row = (
  at: number,
  day: string,
  direction: "debit" | "credit",
  amount: string,
  extra: Row = {},
): Row => ({
  line: at,
  date: `2026-12-${day}`,
  [direction]: amount,
  ...extra,
});
const reasonOf = async (
  rows: Row[],
  lines: string[],
  kind: "bank" | "card" = "bank",
) => {
  const result = await readWith({ rows }, lines, kind);
  return result.ok ? null : result.reason;
};

describe("directions are proven from the text", () => {
  const pair = [HEADS, OPEN, out, back, CLOSE];
  const right = [
    row(3, "02", "debit", "250.00"),
    row(4, "03", "credit", "250.00"),
  ];
  const swapped = [
    row(3, "02", "credit", "250.00"),
    row(4, "03", "debit", "250.00"),
  ];

  it("accepts a cancelling pair the right way round", async () => {
    expect(await reasonOf(right, pair)).toBeNull();
  });

  it("reads balances the answer left out", async () => {
    expect(await reasonOf(swapped, pair)).toMatch(/running balance/);
  });

  it("reads a middle balance the answer left out", async () => {
    const more = columns("04/12/26", "SAMPLE CAFE", "100.00", "", "9,900.00");
    const lines = [HEADS, OPEN, out, back, more, "Closing Balance 9,900.00"];
    const rows = [
      { ...swapped[0], balance: "9,750.00" },
      swapped[1],
      row(5, "04", "debit", "100.00", { balance: "9,900.00" }),
    ];
    expect(await reasonOf(rows, lines)).toMatch(/running balance/);
  });

  it("refuses a bank statement that prints no running balance", async () => {
    const lines = pair.map((l) =>
      l.replace(/ +9,750\.00$/, "").replace(/(250\.00) +10,000\.00$/, "$1"),
    );
    expect(await reasonOf(swapped, lines)).toMatch(NO_BALANCES);
  });

  it("refuses balances that don't meet the opening", async () => {
    const lines = [HEADS, "Opening Balance 9,000.00", out, back, CLOSE];
    expect(await reasonOf(right, lines)).toMatch(/₹1,000\.00 out/);
  });

  it("refuses a first balance that doesn't follow the opening", async () => {
    const lines = [
      HEADS,
      OPEN,
      columns("02/12/26", "SAMPLE STORE", "250.00", "", "8,750.00"),
      columns("03/12/26", "SAMPLE REFUND", "", "250.00", "9,000.00"),
      CLOSE,
    ];
    expect(await reasonOf(right, lines)).toMatch(/balance/);
  });

  it("follows a newest-first statement", async () => {
    const lines = [HEADS, OPEN, back, out, CLOSE];
    const rows = [
      row(3, "03", "credit", "250.00"),
      row(4, "02", "debit", "250.00"),
    ];
    expect(await reasonOf(rows, lines)).toBeNull();
  });

  it("accepts carry-forward lines on two pages", async () => {
    const lines = [
      HEADS,
      OPEN,
      out,
      "Balance c/f 9,750.00",
      HEADS,
      "Balance b/f 9,750.00",
      back,
      CLOSE,
    ];
    const rows = [right[0], row(7, "03", "credit", "250.00")];
    expect(await reasonOf(rows, lines)).toBeNull();
  });

  it("refuses a carry-forward that is no running balance", async () => {
    const lines = [HEADS, OPEN, out, "Balance c/f 9,000.00", back, CLOSE];
    const rows = [right[0], row(5, "03", "credit", "250.00")];
    expect(await reasonOf(rows, lines)).toMatch(/running balances/);
  });

  it("takes balances only from lines that name them", async () => {
    const lines = [HEADS, out, "Total 10,000.00"];
    const result = await readWith(
      { rows: [row(2, "02", "debit", "250.00")], opening: "10,000.00" },
      lines,
    );
    expect(result).toMatchObject({
      ok: true,
      statement: { opening: 1_000_000, closing: 975_000 },
    });
  });

  it("accepts an overdrawn statement marked (Dr)", async () => {
    const lines = [
      HEADS,
      "Opening Balance 100.00(Dr)",
      columns("02/12/26", "SAMPLE STORE", "250.00", "", "350.00 (Dr)"),
      "Closing Balance 350.00 (Dr)",
    ];
    const statement = await statementOf(
      { rows: [row(3, "02", "debit", "250.00")] },
      lines,
    );
    expect(statement).toMatchObject({ opening: -10_000, closing: -35_000 });
  });

  it("reads a trailing minus as overdrawn", async () => {
    const lines = [
      HEADS,
      "Opening Balance 100.00",
      columns("02/12/26", "SAMPLE STORE", "250.00", "", "150.00-"),
      "Closing Balance 150.00-",
    ];
    const statement = await statementOf(
      { rows: [row(3, "02", "debit", "250.00")] },
      lines,
    );
    expect(statement.closing).toBe(-15_000);
  });

  it("never takes a number from the wording for the amount", async () => {
    const lines = [
      HEADS,
      OPEN,
      columns("02/12/26", "SHOP NO 7", "250.00", "", "9,750.00"),
      "Closing Balance 9,750.00",
    ];
    expect(await reasonOf([row(3, "02", "debit", "7")], lines)).toMatch(
      /not printed/,
    );
  });
});

describe("a bank that prints no opening balance", () => {
  const rows = (first: "debit" | "credit") => [
    row(2, "02", first, "250.00"),
    row(3, "03", "credit", "250.00"),
  ];

  it("accepts the first row under its own heading", async () => {
    expect(await reasonOf(rows("debit"), [HEADS, out, back])).toBeNull();
  });

  it("refuses the first row flipped", async () => {
    expect(await reasonOf(rows("credit"), [HEADS, out, back])).toMatch(
      FIRST_LINE,
    );
  });

  it("checks a single row against its heading", async () => {
    const lines = [HEADS, out];
    expect(await reasonOf([row(2, "02", "debit", "250.00")], lines)).toBeNull();
    expect(await reasonOf([row(2, "02", "credit", "250.00")], lines)).toMatch(
      FIRST_LINE,
    );
  });

  it("refuses when either order explains the rows", async () => {
    const same = back.replace("03/12/26", "02/12/26");
    const rows = [
      row(2, "02", "debit", "250.00"),
      row(3, "02", "credit", "250.00"),
    ];
    expect(await reasonOf(rows, [HEADS, out, same])).toMatch(FIRST_LINE);
  });

  it("refuses a single amount column with no marks", async () => {
    const lines = [
      "Date        Narration          Amount     Balance",
      "02/12/26    SAMPLE STORE       250.00    9,750.00",
    ];
    expect(await reasonOf([row(2, "02", "debit", "250.00")], lines)).toMatch(
      FIRST_LINE,
    );
  });

  it("lets a printed opening stand in for the column proof", async () => {
    const lines = [
      "Date        Narration          Amount     Balance",
      "Opening Balance 10,000.00",
      "02/12/26    SAMPLE STORE       250.00    9,750.00",
    ];
    expect(await reasonOf([row(3, "02", "debit", "250.00")], lines)).toBeNull();
  });
});

describe("card directions", () => {
  const heads = "Date        Details                     Amount";
  const card = (previous: string, rows: string[], total: string) => [
    heads,
    `Previous dues ${previous}`,
    ...rows,
    `Total amount due ${total}`,
  ];
  const buy = "02/12/26    SAMPLE STORE            1,500.00";
  const pay = "05/12/26    PAYMENT RECEIVED        2,000.00";

  it("refuses a mirrored card", async () => {
    const lines = card("2,000.00", [buy, pay], "2,500.00");
    const rows = [
      row(3, "02", "credit", "1,500.00"),
      row(4, "05", "debit", "2,000.00"),
    ];
    expect(await reasonOf(rows, lines, "card")).toMatch(/money in/);
  });

  it.each(["500.00 (Cr)", "500.00Cr", "500.00     CR", "500.00-", "-500.00"])(
    "takes %s as money in",
    async (printed) => {
      const lines = card(
        "2,000.00",
        [`05/12/26    REFUND                  ${printed}`],
        "1,500.00",
      );
      expect(
        await reasonOf([row(3, "05", "credit", "500.00")], lines, "card"),
      ).toBeNull();
      expect(
        await reasonOf([row(3, "05", "debit", "500.00")], lines, "card"),
      ).toMatch(MIXED);
    },
  );

  it("checks a mark and a separate credit column independently", async () => {
    const lines = [
      heads,
      "Previous dues 2,000.00",
      "02/12/26    REFUND    500.00 CR",
      columns("Date", "Details", "Debit", "Credit"),
      columns("05/12/26", "PAYMENT", "", "500.00"),
      "Total amount due 1,000.00",
    ];
    expect(
      await reasonOf(
        [row(3, "02", "credit", "500.00"), row(5, "05", "credit", "500.00")],
        lines,
        "card",
      ),
    ).toBeNull();
  });

  it("keeps a separated DR on its own row after a CR", async () => {
    const lines = card("2,000.00", [`${buy} CR`, `${pay}     DR`], "2,500.00");
    expect(
      await reasonOf(
        [row(3, "02", "credit", "1,500.00"), row(4, "05", "debit", "2,000.00")],
        lines,
        "card",
      ),
    ).toBeNull();
  });

  it("takes the mark from the amount, not the wording", async () => {
    const lines = card(
      "2,000.00",
      ["05/12/26    REFUND OF 500.00   500.00 Cr"],
      "1,500.00",
    );
    expect(
      await reasonOf([row(3, "05", "credit", "500.00")], lines, "card"),
    ).toBeNull();
  });

  it("refuses an unmarked credit when other rows are marked", async () => {
    const lines = card("2,000.00", [buy, `${pay} Cr`], "1,500.00");
    const rows = [
      row(3, "02", "credit", "1,500.00"),
      row(4, "05", "credit", "2,000.00"),
    ];
    expect(await reasonOf(rows, lines, "card")).toMatch(MIXED);
  });

  it("lets separate columns decide", async () => {
    const lines = [
      columns("Date", "Details", "Debit", "Credit"),
      "Previous dues 2,000.00",
      columns("05/12/26", "PAYMENT", "", "500.00"),
      "Total amount due 1,500.00",
    ];
    expect(
      await reasonOf([row(3, "05", "credit", "500.00")], lines, "card"),
    ).toBeNull();
    expect(
      await reasonOf([row(3, "05", "debit", "500.00")], lines, "card"),
    ).toMatch(MIXED);
  });

  it("never reads a minimum due as the total", async () => {
    const lines = [
      heads,
      "Previous dues 2,000.00",
      buy,
      "Minimum amount due 3,500.00",
    ];
    expect(
      await reasonOf([row(3, "02", "debit", "1,500.00")], lines, "card"),
    ).toMatch(/not found/);
  });
});

describe("whole rupees", () => {
  const spent = columns("02/12/26", "SHOP NO 7", "250", "", "9,750");
  const refund = columns("03/12/26", "SAMPLE REFUND", "", "250", "10,000");
  const lines = [
    HEADS,
    "Opening Balance 10,000",
    spent,
    refund,
    "Closing Balance 10,000",
  ];

  it("accepts a whole-rupee statement", async () => {
    const statement = await statementOf(
      {
        rows: [row(3, "02", "debit", "250"), row(4, "03", "credit", "250")],
      },
      lines,
    );
    expect(statement.lines.map((l) => l.amount)).toEqual([25_000, 25_000]);
  });

  it("refuses when a cancelling pair is skipped", async () => {
    const more = columns("04/12/26", "SAMPLE CAFE", "100", "", "9,900");
    const long = [...lines.slice(0, 4), more, "Closing Balance 9,900"];
    expect(await reasonOf([row(5, "04", "debit", "100")], long)).toMatch(
      /left out/,
    );
  });

  it("refuses when the columns can't be told apart", async () => {
    const bare = ["02/12/26 SAMPLE STORE 250 9,750"];
    expect(await reasonOf([row(1, "02", "debit", "250")], bare)).toMatch(
      /told apart/,
    );
  });
});

describe("smaller checks", () => {
  it.each(["-", "--", "", "0.00"])(
    "reads %j as an empty column",
    async (empty) => {
      const rows = [{ ...store, credit: empty }, employer];
      expect((await statementOf({ ...answer, rows })).lines).toHaveLength(2);
    },
  );

  it.each(["STORE", "6123456", "SAMPLE"])(
    "drops the reference %s",
    async (reference) => {
      const rows = [{ ...store, reference }, employer];
      const statement = await statementOf({ ...answer, rows });
      expect(statement.lines[0].reference).toBeNull();
    },
  );

  it.each(["Payment due date 31/12/2026", "Printed on 31/12/2026"])(
    "takes no period from %s",
    async (printed) => {
      const rows = [
        { ...store, line: 4 },
        { ...employer, line: 6 },
      ];
      const statement = await statementOf(
        { ...answer, rows, period_end: "2026-12-31" },
        [printed, ...table],
      );
      expect(statement.periodEnd).toBe("2026-12-05");
    },
  );

  it("refuses a very long statement before asking", async () => {
    const long = [HEADING, ...Array.from({ length: 2500 }, () => STORE)];
    expect(await read(long)).toEqual({
      ok: false,
      reason: "This statement is too long to check.",
      kind: "unreadable",
      reading: expect.anything(),
    });
    expect(chat).not.toHaveBeenCalled();
  });

  it("says the chunk is only part of a statement", async () => {
    await statementOf(answer);
    expect(vi.mocked(chat).mock.calls[0][0][0].content).toMatch(
      /part of a statement.*only when the words/i,
    );
  });
});

describe("one day, either way round", () => {
  const day = (debit: string, credit: string, balance: string) =>
    columns("02/12/26", "SAMPLE", debit, credit, balance);
  const first = day("", "100.00", "1,100.00");
  const second = day("", "100.00", "1,200.00");
  const third = day("100.00", "", "1,100.00");
  const statement = (heads: string, ...rows: string[]) => [
    heads,
    "Opening Balance 1,000.00",
    ...rows,
    "Closing Balance 1,100.00",
  ];
  const oldest = statement(HEADS, first, second, third);
  const newest = statement(HEADS, third, second, first);
  const answerOf = (...directions: ("debit" | "credit")[]) =>
    directions.map((d, i) => row(3 + i, "02", d, "100.00"));

  it("accepts it oldest first", async () => {
    const rows = answerOf("credit", "credit", "debit");
    expect(await reasonOf(rows, oldest)).toBeNull();
  });

  it("accepts it newest first", async () => {
    const rows = answerOf("debit", "credit", "credit");
    expect(await reasonOf(rows, newest)).toBeNull();
  });

  it("refuses the answer that only fits backwards", async () => {
    const rows = answerOf("debit", "credit", "credit");
    expect(await reasonOf(rows, oldest)).toMatch(MIXED);
  });

  it.each([
    ["debit", "credit", "credit"],
    ["credit", "credit", "debit"],
  ] as const)(
    "refuses %s %s %s when no column says which order",
    async (...directions) => {
      const single = "Date        Narration           Amount      Balance";
      const lines = statement(single, first, second, third);
      expect(await reasonOf(answerOf(...directions), lines)).toMatch(
        /either order/,
      );
    },
  );

  it("does not let a heading veto what the balances prove", async () => {
    const lines = [
      HEADS,
      "Opening Balance 1,000.00",
      day("100.00", "", "1,100.00"),
      "Closing Balance 1,100.00",
    ];
    expect(
      await reasonOf([row(3, "02", "credit", "100.00")], lines),
    ).toBeNull();
    expect(
      await reasonOf([row(3, "02", "debit", "100.00")], lines),
    ).not.toBeNull();
  });
});

describe("dates and rows as printed", () => {
  const starting = (start: string) => [
    HEADING,
    OPENING,
    STORE.replace(
      "02/12/26    UPI-SAMPLE STORE",
      `${start}UPI`.padEnd("02/12/26    UPI-SAMPLE STORE".length),
    ),
    EMPLOYER,
    CLOSING,
  ];
  const rows = [store, { ...employer, line: 4 }];

  it("takes the row's first date, not one in the wording", async () => {
    const lines = starting("02/12/26  05/11/26  ");
    const wrong = [{ ...store, date: "2026-11-05" }, rows[1]];
    expect(await readWith({ ...answer, rows: wrong }, lines)).toMatchObject({
      reason: expect.stringMatching(/date/),
    });
  });

  it("reads a row with a value-date column", async () => {
    const lines = starting("02/12/26  03/12/26  ");
    const statement = await statementOf({ ...answer, rows }, lines);
    expect(statement.lines).toHaveLength(2);
  });

  it.each(["Dec 02, 2026", "02/Dec/2026", "02-Dec-26", "02 Dec 2026"])(
    "reads %s",
    async (date) => {
      const lines = starting(`${date}  `);
      const statement = await statementOf({ ...answer, rows }, lines);
      expect(statement.lines[0].day).toBe("2026-12-02");
    },
  );

  const spent = (words: string) =>
    columns("02/12/26", words, "250.00", "", "9,750.00");

  it.each([
    "SAMPLE TOTAL CREDIT SOCIETY",
    "PAID TOTAL DUE",
    "REFUND OF 250.00",
  ])("keeps %s a transaction", async (words) => {
    const lines = [HEADS, OPEN, spent(words), "Closing Balance 9,750.00"];
    expect(await reasonOf([row(3, "02", "debit", "250.00")], lines)).toBeNull();
  });

  it("does not let a total-like row be left out", async () => {
    const lines = [
      "Date        Details                     Amount",
      "Previous dues 2,000.00",
      "02/12/26    SAMPLE STORE            1,500.00",
      "03/12/26    PAID TOTAL DUE            500.00",
      "Total amount due 3,500.00",
    ];
    expect(
      await reasonOf([row(3, "02", "debit", "1,500.00")], lines, "card"),
    ).toMatch(/left out/);
  });

  it.each([
    "Dt          Narration   Withdrawal Amt.   Deposit Amt.   Balance",
    "Dt.         Narration         Withdrawals       Deposits    Balance",
    "Date        Narration             Charges       Payments    Balance",
    "Date        Narration              Debits        Credits    Balance",
  ])("knows the columns of %s", async (heads) => {
    const found = /Withdrawal Amt\.|Withdrawals|Charges|Debits/.exec(heads);
    // The figure ends just under the start of the column's name.
    const out = (found?.index ?? 0) + 5;
    const spentLine = `${"02/12/26    SAMPLE".padEnd(out - 6)}250.00`;
    const lines = [
      heads,
      `${spentLine}${"9,750.00".padStart(heads.length - out)}`,
    ];
    expect(await reasonOf([row(2, "02", "debit", "250.00")], lines)).toBeNull();
    expect(await reasonOf([row(2, "02", "credit", "250.00")], lines)).toMatch(
      FIRST_LINE,
    );
  });
});

describe("a card in whole rupees", () => {
  const spend = (date: string, words: string, figure: string, mark = "") =>
    `${date.padEnd(12)}${words.padEnd(28)}${figure.padStart(14)}${mark}`;
  const printed = [
    `${"Date".padEnd(12)}${"Details".padEnd(28)}Amount (Rs.)`,
    "Previous dues 2,000",
    spend("02/12/26", "SAMPLE STORE", "1,500"),
    spend("03/12/26", "SAMPLE CAFE", "500"),
    spend("04/12/26", "SAMPLE REFUND", "500", " Cr"),
    "Total amount due 3,500",
  ];
  const rows = [
    row(3, "02", "debit", "1,500"),
    row(4, "03", "debit", "500"),
    row(5, "04", "credit", "500"),
  ];

  it("accepts the whole answer", async () => {
    expect(await reasonOf(rows, printed, "card")).toBeNull();
  });

  it("refuses the answer that leaves short figures out", async () => {
    expect(await reasonOf(rows.slice(0, 1), printed, "card")).toMatch(
      /left out/,
    );
  });

  it("refuses an uncited number that sits under no column", async () => {
    const stray = [...printed, "05/12/26    SAMPLE  75"];
    expect(await reasonOf(rows, stray, "card")).toMatch(/left out/);
  });

  it("does not count a serial number or a reference as money", async () => {
    const extra = [...printed, "7  05/12/26   SAMPLE NOTE 612345678901"];
    expect(await reasonOf(rows, extra, "card")).toBeNull();
  });
});

describe("a short figure far right of its heading", () => {
  const spend = (figure: string) =>
    `${"02/12/26    SAMPLE STORE".padEnd(40)}${figure.padStart(20)}`;
  const printed = [
    `${"Date".padEnd(12)}${"Details".padEnd(28)}Amount (Rs.)`,
    "Previous dues 2,000",
    spend("1,15,000"),
    spend("500"),
    "Total amount due 1,17,500",
  ];

  it("is read where the column's widest figure reaches", async () => {
    const rows = [
      row(3, "02", "debit", "1,15,000"),
      row(4, "02", "debit", "500"),
    ];
    expect(await reasonOf(rows, printed, "card")).toBeNull();
  });
});

describe("columns found from the whole table", () => {
  type Way = "debit" | "credit";
  type Spent = { day: string; way: Way; amount: number };
  type Align = "left" | "right" | "centre";
  const aligned = (word: string, width: number, align: Align) => {
    const left = { left: 0, right: width - word.length, centre: -1 }[align];
    const before = left < 0 ? Math.floor((width - word.length) / 2) : left;
    return `${" ".repeat(before)}${word}`.padEnd(width);
  };
  const spent = (day: string, way: Way, amount: number): Spent => ({
    day,
    way,
    amount,
  });
  const cases: Record<string, Spent[]> = {
    "several days": [
      spent("02", "debit", 100),
      spent("03", "credit", 300),
      spent("04", "debit", 50),
      spent("05", "credit", 25),
    ],
    "one day, two debits": [
      spent("02", "debit", 100),
      spent("02", "debit", 100),
    ],
    "one day, two credits": [
      spent("02", "credit", 100),
      spent("02", "credit", 100),
    ],
    "one day, mixed": [
      spent("02", "debit", 100),
      spent("02", "credit", 300),
      spent("02", "debit", 50),
    ],
  };
  const layouts = (["left", "right", "centre"] as const).flatMap((align) =>
    [12, 16, 18, 24].flatMap((width) =>
      [true, false].flatMap((paise) =>
        (["both ends", "opening only", "no ends"] as const).flatMap((ends) =>
          [false, true].map((newest) => ({
            name: `${align} ${width} ${paise ? "paise" : "whole"}, ${ends}, ${newest ? "newest" : "oldest"} first`,
            align,
            width,
            paise,
            ends,
            newest,
          })),
        ),
      ),
    ),
  );

  function printed(
    rows: Spent[],
    { align, width, paise, ends, newest }: (typeof layouts)[number],
  ) {
    const money = (n: number) =>
      n.toLocaleString("en-IN", { minimumFractionDigits: paise ? 2 : 0 });
    const words = `${"Date".padEnd(12)}${"Narration".padEnd(20)}`;
    const heads =
      words +
      ["Debit", "Credit", "Balance"]
        .map((h) => aligned(h, width, align))
        .join("");
    let balance = 1000;
    const done = rows.map((r) => {
      balance += r.way === "credit" ? r.amount : -r.amount;
      const cell = (way: Way) =>
        (r.way === way ? money(r.amount) : "").padStart(width);
      return {
        way: r.way,
        day: r.day,
        amount: money(r.amount),
        text: `${`${r.day}/12/26`.padEnd(12)}${"SAMPLE".padEnd(20)}${cell("debit")}${cell("credit")}${money(balance).padStart(width)}`,
      };
    });
    const listed = newest ? done.reverse() : done;
    const start = ends === "no ends" ? [] : [`Opening Balance ${money(1000)}`];
    const table = [
      heads,
      ...start,
      ...listed.map((r) => r.text),
      ...(ends === "both ends" ? [`Closing Balance ${money(balance)}`] : []),
    ];
    return { table, listed, first: start.length + 2 };
  }

  /** Whether the answer claiming `ways` is accepted, for every choice. */
  async function accepted(rows: Spent[], layout: (typeof layouts)[number]) {
    const { table, listed, first } = printed(rows, layout);
    const results: { truth: boolean; ok: boolean; flips: number }[] = [];
    for (let choice = 0; choice < 1 << listed.length; choice++) {
      const answered = listed.map((r, i) => {
        const flip = (choice >> i) & 1;
        const other = r.way === "debit" ? "credit" : "debit";
        return row(first + i, r.day, flip ? other : r.way, r.amount);
      });
      const ok = (await reasonOf(answered, table)) === null;
      const flips = choice.toString(2).replaceAll("0", "").length;
      results.push({ truth: choice === 0, ok, flips });
    }
    return results;
  }

  it.each(Object.keys(cases))(
    "never accepts a wrong answer: %s",
    async (name) => {
      const wrong: string[] = [];
      for (const layout of layouts) {
        const results = await accepted(cases[name], layout);
        if (results.some((r) => !r.truth && r.ok)) wrong.push(layout.name);
      }
      expect(wrong).toEqual([]);
    },
  );

  it("accepts the truth over several days in every layout", async () => {
    const refused: string[] = [];
    for (const layout of layouts) {
      const [truth] = await accepted(cases["several days"], layout);
      if (!truth.ok) refused.push(layout.name);
    }
    expect(refused).toEqual([]);
  });

  /** One-day truths refused: nothing printed says which order or column. */
  it("refuses a one-day truth only where nothing can prove it", async () => {
    const refused: string[] = [];
    for (const layout of layouts) {
      for (const name of Object.keys(cases).slice(1)) {
        const [truth] = await accepted(cases[name], layout);
        if (!truth.ok) refused.push(`${name}: ${layout.name}`);
      }
    }
    // A printed opening, or paise under a right heading, always proves it.
    expect(
      refused.filter(
        (r) => !r.includes("no ends") || /right \d+ paise/.test(r),
      ),
    ).toEqual([]);
  });

  it.each(["Page 2 of 5", "10:35:22  Page 2"])(
    "takes %s on a dated line for no money",
    async (words) => {
      const lines = [...table, `01/12/2026  ${words}`];
      expect(await reasonOf([store, employer], lines)).toBeNull();
    },
  );
});

/**
 * The same checks on lines that `readPdf` makes from a real page, which places
 * a figure with paise by its right edge and a whole one by its left.
 */
describe("columns read from a rendered PDF", () => {
  type Way = "debit" | "credit";
  type Align = "left" | "right" | "centre";
  type Spent = { day: string; way: Way; amount: number };
  type Page = {
    figures: Align;
    heads: Align;
    width: number;
    paise: boolean;
    ends: "no ends" | "opening";
    newest: boolean;
  };
  /** Text at a point; every Courier glyph is 0.6 of its size wide. */
  type Drawn = { x: number; y: number; text: string; size?: number };

  function makePdf(drawn: Drawn[], font = "Courier"): Uint8Array {
    const content = drawn
      .map(
        ({ x, y, text, size = 9 }) =>
          `BT /F0 ${size} Tf ${x} ${y} Td (${text}) Tj ET`,
      )
      .join("\n");
    const objects = [
      "<< /Type /Catalog /Pages 2 0 R >>",
      "<< /Type /Pages /Kids [4 0 R] /Count 1 >>",
      `<< /Type /Font /Subtype /Type1 /BaseFont /${font} >>`,
      "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F0 3 0 R >> >> /Contents 5 0 R >>",
      `<< /Length ${content.length} >>\nstream\n${content}\nendstream`,
    ];
    let pdf = "%PDF-1.7\n";
    const offsets = objects.map((body, i) => {
      const offset = pdf.length;
      pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
      return `${String(offset).padStart(10, "0")} 00000 n \n`;
    });
    const xref = pdf.length;
    pdf += `xref\n0 6\n0000000000 65535 f \n${offsets.join("")}`;
    pdf += `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
    return new TextEncoder().encode(pdf);
  }

  async function rendered(drawn: Drawn[], font?: string): Promise<string[]> {
    const result = await readPdf(makePdf(drawn, font), null);
    if (!result.ok) throw new Error(result.reason);
    return result.lines.map((l) => l.text);
  }

  const money = (n: number, paise: boolean) =>
    n.toLocaleString("en-IN", { minimumFractionDigits: paise ? 2 : 0 });
  const START = 500_000;

  async function page(rows: Spent[], layout: Page) {
    const { figures, heads, width, paise, ends, newest } = layout;
    const cell = (column: number, text: string, align: Align) => {
      const spare = width - text.length * 5.4;
      const shift = { left: 0, right: spare, centre: spare / 2 }[align];
      return { x: 200 + column * (width + 6) + shift, text };
    };
    let balance = START;
    const done = rows.map((r) => {
      balance += r.way === "credit" ? r.amount : -r.amount;
      return { ...r, balance };
    });
    const listed = newest ? done.reverse() : done;
    const texts = [
      [
        { x: 30, text: "Date" },
        { x: 90, text: "Narration" },
        ...["Debit", "Credit", "Balance"].map((h, i) => cell(i, h, heads)),
      ],
      ...(ends === "opening"
        ? [[{ x: 30, text: `Opening Balance ${money(START, paise)}` }]]
        : []),
      ...listed.map((r) => [
        { x: 30, text: `${r.day}/12/26` },
        { x: 90, text: "SAMPLE" },
        cell(r.way === "debit" ? 0 : 1, money(r.amount, paise), figures),
        cell(2, money(r.balance, paise), figures),
      ]),
    ];
    const table = await rendered(
      texts.flatMap((line, i) => line.map((t) => ({ ...t, y: 700 - i * 20 }))),
    );
    return { table, listed, first: table.length - listed.length + 1 };
  }

  /** The reason each answer was refused, the truth first; null if accepted. */
  async function outcomes(
    { table, listed, first }: Awaited<ReturnType<typeof page>>,
    paise: boolean,
  ) {
    const reasons: (string | null)[] = [];
    for (let choice = 0; choice < 1 << listed.length; choice++) {
      const answered = listed.map((r, i) => {
        const other = r.way === "debit" ? "credit" : "debit";
        const way = (choice >> i) & 1 ? other : r.way;
        return row(first + i, r.day, way, money(r.amount, paise));
      });
      reasons.push(await reasonOf(answered, table));
    }
    return reasons;
  }

  const ALIGNS = ["left", "right", "centre"] as const;
  const layouts: Page[] = ALIGNS.flatMap((figures) =>
    ALIGNS.flatMap((heads) =>
      [66, 110].flatMap((width) =>
        [true, false].flatMap((paise) =>
          (["no ends", "opening"] as const).flatMap((ends) =>
            [false, true].map((newest) => ({
              figures,
              heads,
              width,
              paise,
              ends,
              newest,
            })),
          ),
        ),
      ),
    ),
  );
  const nameOf = (l: Page) =>
    `${l.figures} figures, ${l.heads} headings, ${l.width}pt, ${l.paise ? "paise" : "whole"}, ${l.ends}, ${l.newest ? "newest" : "oldest"} first`;

  const AMOUNTS: Record<string, [Way, number][]> = {
    "only debits": [
      ["debit", 50],
      ["debit", 150_000],
      ["debit", 120_000],
    ],
    "only credits": [
      ["credit", 5],
      ["credit", 125_000],
      ["credit", 120_000],
    ],
    mixed: [
      ["debit", 5],
      ["credit", 125_000],
      ["debit", 50],
    ],
  };
  const cases = Object.entries(AMOUNTS).flatMap(([mix, list]) =>
    [false, true].map((oneDay) => ({
      name: `${mix}, ${oneDay ? "one day" : "several days"}`,
      rows: list.map(([way, amount], i) => ({
        day: oneDay ? "02" : `0${i + 2}`,
        way,
        amount,
      })),
    })),
  );

  it.each(cases)(
    "never accepts a wrong answer: $name",
    async ({ rows }) => {
      const wrong: string[] = [];
      for (const layout of layouts) {
        const [, ...flipped] = await outcomes(
          await page(rows, layout),
          layout.paise,
        );
        if (flipped.includes(null)) wrong.push(nameOf(layout));
      }
      expect(wrong).toEqual([]);
    },
    30_000,
  );

  it("accepts the truth where a heading stands over its own figures", async () => {
    const refused: string[] = [];
    for (const layout of layouts) {
      // Figures with paise, or an opening, under headings aligned as they are.
      if (layout.figures !== "right" || layout.heads !== "right") continue;
      if (!layout.paise && layout.ends === "no ends") continue;
      for (const { name, rows } of cases) {
        const [truth] = await outcomes(await page(rows, layout), layout.paise);
        if (truth !== null) refused.push(`${name}: ${nameOf(layout)}`);
      }
    }
    expect(refused).toEqual([]);
  }, 30_000);

  it.each(
    ALIGNS.slice(0, 2).flatMap((heads) =>
      [false, true].flatMap((newest) =>
        [false, true].map((oneDay) => ({ heads, newest, oneDay })),
      ),
    ),
  )(
    "refuses a whole-rupee PDF of debits with its first row flipped: $heads headings, newest $newest, one day $oneDay",
    async ({ heads, newest, oneDay }) => {
      const rows = AMOUNTS["only debits"].map(([way, amount], i) => ({
        day: oneDay ? "02" : `0${i + 2}`,
        way,
        amount,
      }));
      const layout: Page = {
        figures: "right",
        heads,
        width: 80,
        paise: false,
        ends: "no ends",
        newest,
      };
      const found = await outcomes(await page(rows, layout), false);
      expect(found.slice(1)).not.toContain(null);
      // The truth has nothing to prove its oldest row by.
      expect(found[0]).toMatch(/opening balance/);
    },
  );

  it("does not trust a figure that small print has pushed along", async () => {
    const narration = `${"N".repeat(84)} X`;
    const table = await rendered([
      { x: 30, y: 700, text: "Date" },
      { x: 90, y: 700, text: "Narration" },
      { x: 253, y: 700, text: "Debit" },
      { x: 286, y: 700, text: "Credit" },
      { x: 420, y: 700, text: "Balance" },
      { x: 30, y: 680, text: "02/12/26" },
      // Ends on the page before the figure, but not on the rendered line.
      { x: 40 + 40, y: 680, text: narration.slice(20), size: 4 },
      { x: 253, y: 680, text: "50.00" },
      { x: 420, y: 680, text: "4,99,950.00" },
    ]);
    const claim = [row(2, "02", "credit", "50.00")];
    expect(await reasonOf(claim, table)).not.toBeNull();
  });

  it("does not place a figure that shares a text item with the narration", async () => {
    // One item: the figure's place in the line is only a count of characters,
    // which here falls under Debit though it is printed under Credit.
    const table = await rendered([
      { x: 30, y: 700, text: "Date" },
      { x: 90, y: 700, text: "Narration" },
      { x: 216, y: 700, text: "Debit" },
      { x: 300, y: 700, text: "Credit" },
      { x: 480, y: 700, text: "Balance" },
      { x: 30, y: 680, text: "02/12/26" },
      { x: 90, y: 680, text: `${"N".repeat(40)} 25,000` },
      { x: 480, y: 680, text: "50,25,000" },
    ]);
    expect(table[1]).toContain("N 25,000");
    const claim = [row(2, "02", "debit", "25,000")];
    expect(await reasonOf(claim, table)).toMatch(/opening balance/);
  });

  /** Helvetica's glyph widths, in thousandths of the size. */
  const HELVETICA: [string, number][] = [
    ["ijl", 222],
    [" .,ftI/", 278],
    ["r()-", 333],
    ["cksvxyz", 500],
    ["FTZ", 611],
    ["ABEKPSVXY&", 667],
    ["CDHNRUw", 722],
    ["GOQ", 778],
    ["M", 833],
    ["m", 833],
    ["W", 944],
  ];
  const helvetica = (text: string, size: number) =>
    ([...text].reduce(
      (sum, c) =>
        sum + (HELVETICA.find(([chars]) => chars.includes(c))?.[1] ?? 556),
      0,
    ) *
      size) /
    1000;

  /**
   * Only credits in small print, left-aligned in a column that starts just past
   * the word heading the debits.
   */
  async function tight(
    debit: string,
    size: number,
    paise: boolean,
    head: "right" | "centre",
  ) {
    const column = 200 + helvetica(debit, size) + 3;
    const spare = 60 - helvetica("Credit", size);
    const rows = [
      { day: "01", amount: 5, balance: START + 5 },
      { day: "02", amount: 12, balance: START + 17 },
      { day: "03", amount: 40, balance: START + 57 },
    ];
    const drawn = [
      { x: 30, y: 700, text: "Date" },
      { x: 80, y: 700, text: "Narration" },
      { x: 200, y: 700, text: debit },
      {
        x: column + (head === "right" ? spare : spare / 2),
        y: 700,
        text: "Credit",
      },
      { x: 330, y: 700, text: "Balance" },
      ...rows.flatMap((r, i) => {
        const y = 680 - i * 20;
        return [
          { x: 30, y, text: `${r.day}/12/26` },
          { x: 80, y, text: "UPI SAMPLE" },
          { x: column, y, text: money(r.amount, paise) },
          { x: 330, y, text: money(r.balance, paise) },
        ];
      }),
    ];
    const table = await rendered(
      drawn.map((d) => ({ ...d, size })),
      "Helvetica",
    );
    return (first: "debit" | "credit") =>
      reasonOf(
        rows.map((r, i) =>
          row(i + 2, r.day, i ? "credit" : first, money(r.amount, paise)),
        ),
        table,
      );
  }

  it.each(
    ["Debit", "Withdrawal Amt.", "Withdrawal Amt.(INR)"].flatMap((debit) =>
      [5, 6, 7].flatMap((size) =>
        [false, true].flatMap((paise) =>
          (["right", "centre"] as const).map((head) => ({
            debit,
            size,
            paise,
            head,
          })),
        ),
      ),
    ),
  )(
    "refuses a flipped oldest row in tight small print: $debit, $size pt, paise $paise, $head Credit",
    async ({ debit, size, paise, head }) => {
      const claim = await tight(debit, size, paise, head);
      expect(await claim("debit")).not.toBeNull();
    },
  );

  const HEADS: Record<string, [string, string?][]> = {
    "one line": [["Debit"], ["Credit"], ["Balance"]],
    "two lines": [
      ["Withdrawal", "Amt."],
      ["Deposit", "Amt."],
      ["Balance", "(INR)"],
    ],
  };
  it.each(
    [7, 8, 9].flatMap((size) =>
      ALIGNS.flatMap((align) =>
        Object.keys(HEADS).map((lines) => ({ size, align, lines })),
      ),
    ),
  )(
    "accepts an ordinary statement with no opening: $size pt, $align headings on $lines",
    async ({ size, align, lines }) => {
      const cell = (column: number, text: string, how: Align) => {
        const spare = 80 - helvetica(text, size);
        const shift = { left: 0, right: spare, centre: spare / 2 }[how];
        return { x: 220 + column * 90 + shift, text };
      };
      const rows = [
        { day: "02", way: "debit", amount: 250, balance: START - 250 },
        { day: "03", way: "credit", amount: 5000, balance: START + 4750 },
        { day: "04", way: "debit", amount: 75, balance: START + 4675 },
      ] as const;
      const heads = HEADS[lines];
      const texts = [
        [
          { x: 30, text: "Date" },
          { x: 90, text: "Narration" },
          ...heads.map(([top], i) => cell(i, top, align)),
        ],
        ...(lines === "two lines"
          ? [heads.map(([, under], i) => cell(i, under ?? "", align))]
          : []),
        ...rows.map((r) => [
          { x: 30, text: `${r.day}/12/26` },
          { x: 90, text: "SAMPLE" },
          cell(r.way === "debit" ? 0 : 1, money(r.amount, true), "right"),
          cell(2, money(r.balance, true), "right"),
        ]),
      ];
      const table = await rendered(
        texts.flatMap((line, i) =>
          line.map((t) => ({ ...t, y: 700 - i * 20, size })),
        ),
        "Helvetica",
      );
      const first = table.length - rows.length + 1;
      const answered = rows.map((r, i) =>
        row(first + i, r.day, r.way, money(r.amount, true)),
      );
      expect(await reasonOf(answered, table)).toBeNull();
    },
  );

  it("does not take a whole figure's cut end for its place in 5pt print", async () => {
    // Times digits are 2.5pt wide here, narrower than a character of the line,
    // so a figure placed by its left edge runs past where it is printed.
    const lines = [
      { x: 272.5, amount: "1,500", balance: "49,98,500" },
      { x: 281.25, amount: "5", balance: "49,98,495" },
      { x: 281.25, amount: "1", balance: "49,98,494" },
    ];
    const drawn = [
      { x: 30, y: 700, text: "Date" },
      { x: 90, y: 700, text: "Narration" },
      { x: 250, y: 700, text: "Debit" },
      { x: 284.75, y: 700, text: "Credit Amount in Indian Rupees" },
      { x: 420, y: 700, text: "Balance" },
      ...lines.flatMap(({ x, amount, balance }, i) => {
        const y = 680 - i * 20;
        return [
          { x: 30, y, text: `0${i + 2}/12/26` },
          { x: 90, y, text: "SAMPLE" },
          { x, y, text: amount },
          { x: 420, y, text: balance },
        ];
      }),
    ];
    const table = await rendered(
      drawn.map((d) => ({ ...d, size: 5 })),
      "Times-Roman",
    );
    const claim = lines.map(({ amount }, i) =>
      row(i + 2, `0${i + 2}`, i ? "debit" : "credit", amount),
    );
    expect(await reasonOf(claim, table)).not.toBeNull();
  });
});

describe("why a statement was not read", () => {
  const failure = async (a: unknown, lines = table) => {
    const result = await readWith(a, lines);
    return result.ok ? null : result.kind;
  };

  it.each([
    [
      "a closing balance that doesn't follow",
      { ...answer, closing: "15,000.00" },
      [...table.slice(0, -1), CLOSING.replace("14,750.00", "15,000.00")],
    ],
    [
      "a running balance that doesn't follow",
      {
        rows: [store, { ...employer, balance: "14,850.00" }],
        opening: "10,000.00",
      },
      [HEADING, OPENING, STORE, WRAP, EMPLOYER.replace("14,750", "14,850")],
    ],
  ])("is not_balanced for %s", async (_name, a, lines) => {
    expect(await readWith(a, lines)).toMatchObject({
      kind: "not_balanced",
      // The lines may have been misread, so the statement isn't called wrong.
      reason: expect.stringMatching(
        /as read don't add up.*Nothing was changed\. Try again, or check the statement by hand\./,
      ),
    });
  });

  it("is not_balanced for a card whose total doesn't follow", async () => {
    const lines = [
      "Date        Details                     Amount",
      "Previous dues 2,000.00",
      "02/12/26    SAMPLE STORE            1,500.00",
      "Total amount due 3,600.00",
    ];
    reply({ rows: [row(3, "02", "debit", "1,500.00")] });
    expect(await read(lines, "card")).toMatchObject({ kind: "not_balanced" });
  });

  it.each([
    ["an answer that is not JSON", "no"],
    ["a row left out", { ...answer, rows: [store] }],
    [
      "an amount not on its line",
      { ...answer, rows: [{ ...store, debit: "999.00" }, employer] },
    ],
    ["a balance the statement doesn't print", { ...answer, closing: "1.00" }],
  ])("is unreadable for %s", async (_name, a) => {
    expect(await failure(a)).toBe("unreadable");
  });
});

describe("the line over a heading", () => {
  const at = (...pieces: [number, string][]) =>
    pieces.reduce((line, [column, piece]) => line.padEnd(column) + piece, "");
  const sides = (table: string[]) =>
    layoutOf(table)
      .columns.at(-1)
      ?.headings?.map((h) => h.side) ?? null;
  const upper = at([12, "Narration"], [40, "Withdrawal"], [55, "Deposit"]);
  const lower = at([0, "Date"], [40, "Amt."], [55, "Amt."], [70, "Balance"]);
  const row = at([0, "02/12/26"], [40, "1.00"], [70, "9.00"]);

  it("is the other half when its sides stand over amount cells", () => {
    expect(sides([upper, lower, row])).toEqual(["debit", "credit", "balance"]);
  });

  it.each([
    [at([40, "Total Debits"], [55, "Total Credits"]), lower],
    [at([20, "Withdrawal"], [55, "Deposit"]), lower],
    [upper, at([0, "Date"], [40, "Amount"], [70, "Balance"])],
    [upper, at([0, "Date"], [40, "Amt."], [55, "Balance"])],
  ])("is left alone: %j over %j", (over, heading) => {
    expect(sides([over, heading, row])).toBeNull();
  });

  it("is left alone when a wrapped line sits over a repeated heading", () => {
    const one = at([0, "Date"], [40, "Amount"], [70, "Balance"]);
    const wrapped = at([12, "payment"], [40, "credit"], [55, "debit"]);
    expect(sides([one, row, wrapped, one, row])).toBeNull();
  });

  it("names the columns over a line of Date alone", () => {
    const names = at(
      [0, "Txn"],
      [40, "Debit"],
      [55, "Credit"],
      [70, "Balance"],
    );
    expect(sides([names, at([0, "Date"], [12, "Date"]), row])).toEqual([
      "debit",
      "credit",
      "balance",
    ]);
  });
});
