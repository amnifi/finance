import { beforeEach, describe, expect, it, vi } from "vitest";
import { AiUnavailableError, chat } from "@/lib/ai/chat";
import { aiLimitReached } from "./ai-limit";
import {
  chunkTable,
  extractStatement,
  verifyStatement,
} from "./statement-extract";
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
  "02/12/26    UPI-SAMPLE STORE       612345678901     250.00                 9,750.00";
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
      "The lines don't add up to the closing balance: they are ₹250.00 out.",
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
    const noClosing = table.slice(0, -1);
    reply({ ...answer, closing: null });
    expect(await extractStatement(owner, noClosing, "bank")).toMatchObject({
      ok: false,
    });
  });

  it("refuses a balance that no balance line prints", async () => {
    const lines = table.slice(0, -1);
    expect(await readWith(answer, lines)).toMatchObject({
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

  it("refuses closing balances that disagree", async () => {
    const rows = Array.from({ length: 45 }, () => STORE);
    const cited = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, i) => ({
        ...store,
        line: from + i,
      }));
    reply(
      { rows: cited(2, 40), closing: "14,750.00" },
      { rows: cited(41, 46), closing: "9,750.00" },
    );
    const lines = [HEADING, ...rows, CLOSING, "Total 9,750.00"];
    expect(await read(lines)).toMatchObject({
      reason: expect.stringMatching(/two different/),
    });
    expect(chat).toHaveBeenCalledTimes(2);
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
      });
    },
  );
});
