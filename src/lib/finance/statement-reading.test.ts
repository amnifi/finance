import { beforeEach, describe, expect, it, vi } from "vitest";
import { chat } from "@/lib/ai/chat";
import { extractStatement } from "./statement-extract";
import type { StatementReading } from "./statement-types";

vi.mock("@/lib/ai/chat", async (original) => ({
  ...(await original<typeof import("@/lib/ai/chat")>()),
  chat: vi.fn(),
}));
vi.mock("./ai-limit", () => ({ aiLimitReached: async () => null }));

type Row = Record<string, unknown>;
const columns = (
  date: string,
  words: string,
  debit: string,
  credit: string,
  balance: string,
) =>
  `${date.padEnd(12)}${words.padEnd(30)}${debit.padStart(10)}${credit.padStart(12)}${balance.padStart(14)}`;
const HEADS = columns("Date", "Narration", "Debit", "Credit", "Balance");
const OPEN = "Opening Balance 10,000.00";
const CLOSE = "Closing Balance 14,750.00";
const STORE = columns("02/12/26", "SAMPLE STORE", "250.00", "", "9,750.00");
const PAY = columns("05/12/26", "SAMPLE PAY", "", "5,000.00", "14,750.00");
const row = (
  line: number,
  day: string,
  direction: "debit" | "credit",
  amount: string,
  extra: Row = {},
): Row => ({
  line,
  date: `2026-12-${day}`,
  description: `Row ${line}`,
  [direction]: amount,
  ...extra,
});
const store = row(3, "02", "debit", "250.00");
const pay = row(4, "05", "credit", "5,000.00");

beforeEach(() => {
  vi.mocked(chat).mockReset();
});

/** What is kept of a statement that must be refused. */
async function refused(
  answers: unknown[],
  table: string[],
  kind: "bank" | "card" = "bank",
): Promise<StatementReading> {
  for (const a of answers) {
    vi.mocked(chat).mockResolvedValueOnce(
      typeof a === "string" ? a : JSON.stringify(a),
    );
  }
  const result = await extractStatement("usr_asha", table, kind);
  if (result.ok) throw new Error("accepted");
  if (!result.reading) throw new Error("no reading");
  return result.reading;
}
const problems = ({ lines }: StatementReading) => lines.map((l) => l.problem);

describe("what a refused statement read", () => {
  it("keeps nothing of an accepted statement", async () => {
    vi.mocked(chat).mockResolvedValueOnce(
      JSON.stringify({ rows: [store, pay] }),
    );
    expect(
      await extractStatement(
        "usr_asha",
        [HEADS, OPEN, STORE, PAY, CLOSE],
        "bank",
      ),
    ).not.toHaveProperty("reading");
  });

  it("points at the printed balance that fits nothing", async () => {
    const reading = await refused(
      [{ rows: [store, pay] }],
      [HEADS, OPEN, STORE, PAY, CLOSE, "Total Closing Balance : Rs. 90,000.00"],
    );
    expect(reading.balances).toEqual([
      {
        label: "Opening Balance",
        side: "opening",
        amount: 1_000_000,
        problem: null,
      },
      {
        label: "Closing Balance",
        side: "closing",
        amount: 1_475_000,
        problem: null,
      },
      {
        label: "Total Closing Balance",
        side: "closing",
        amount: 9_000_000,
        problem:
          "The lines as read end at ₹14,750, and no line has this balance.",
      },
    ]);
    expect(reading.lines).toEqual([
      {
        day: "2026-12-02",
        description: "Row 3",
        direction: "debit",
        amount: 25_000,
        balanceAfter: 975_000,
        expected: null,
        problem: null,
      },
      {
        day: "2026-12-05",
        description: "Row 4",
        direction: "credit",
        amount: 500_000,
        balanceAfter: 1_475_000,
        expected: 1_475_000,
        problem: null,
      },
    ]);
    expect(Date.parse(reading.readAt)).not.toBeNaN();
  });

  it("names each figure of one line by its own words", async () => {
    const { balances } = await refused(
      [
        {
          rows: [
            { ...store, line: 2 },
            { ...pay, line: 3 },
          ],
        },
      ],
      [
        HEADS,
        STORE,
        PAY,
        "Opening Balance 9,000.00  Debits 250.00  Closing Balance 14,750.00",
      ],
    );
    expect(balances).toMatchObject([
      {
        label: "Opening Balance",
        problem:
          "The lines as read start from ₹10,000, and no line has this balance.",
      },
      { label: "Closing Balance", problem: null },
    ]);
  });

  it("flags an opening that is only a later line's balance", async () => {
    const { balances } = await refused(
      [{ rows: [store, pay] }],
      [HEADS, "Opening Balance 9,750.00", STORE, PAY, CLOSE],
    );
    expect(balances[0].problem).toBe(
      "The lines as read start from ₹10,000, not from this.",
    );
  });

  it("points at the line whose balance doesn't follow", async () => {
    const wrong = PAY.replace("14,750.00", "14,850.00");
    const reading = await refused(
      [{ rows: [store, pay] }],
      [HEADS, OPEN, STORE, wrong],
    );
    expect(reading.lines[1]).toMatchObject({
      balanceAfter: 1_485_000,
      expected: 1_475_000,
      problem:
        "The balance printed here is ₹14,850, but ₹14,750 follows from the line before.",
    });
    expect(reading.lines[0].problem).toBeNull();
  });

  it("follows a newest-first statement from its last line", async () => {
    const reading = await refused(
      [
        {
          rows: [
            row(3, "05", "credit", "5,000.00"),
            row(4, "02", "debit", "250.00"),
          ],
        },
      ],
      [HEADS, OPEN, PAY, STORE, CLOSE, "Closing Balance 1.00"],
    );
    expect(reading.lines.map((l) => l.expected)).toEqual([1_475_000, null]);
    expect(problems(reading)).toEqual([null, null]);
  });

  it("keeps a bad row and the good ones after it", async () => {
    const reading = await refused(
      [{ rows: [{ ...store, debit: "999.00" }, pay] }],
      [HEADS, OPEN, STORE, PAY, CLOSE],
    );
    expect(reading.lines).toMatchObject([
      {
        amount: 99_900,
        problem: "An amount that was read is not printed on its line.",
      },
      { amount: 500_000, problem: null },
    ]);
  });

  it("lists a money line the AI left out, in its place", async () => {
    const reading = await refused(
      [{ rows: [pay] }],
      [HEADS, OPEN, STORE, PAY, CLOSE],
    );
    expect(reading.lines).toMatchObject([
      {
        day: "2026-12-02",
        description: "02/12/26 SAMPLE STORE 250.00 9,750.00",
        direction: null,
        amount: 25_000,
        balanceAfter: 975_000,
        expected: null,
        problem: "The AI left this line out.",
      },
      { expected: 1_475_000, problem: null },
    ]);
  });

  it("says a line was read twice", async () => {
    const reading = await refused(
      [{ rows: [store, store, pay] }],
      [HEADS, OPEN, STORE, PAY, CLOSE],
    );
    expect(problems(reading)).toEqual([
      null,
      "This line was read twice.",
      null,
    ]);
  });

  it("survives rows of any shape", async () => {
    const reading = await refused(
      [{ rows: [null, 7, "x", {}, { line: "9", debit: {} }, pay] }],
      [HEADS, OPEN, STORE, PAY, CLOSE],
    );
    // Five bad rows, the line they left out, and the good one.
    expect(reading.lines).toHaveLength(7);
    expect(reading.lines.filter((l) => l.problem === null)).toHaveLength(1);
  });

  it("claims nothing about lines the AI was never shown", async () => {
    const many = Array.from({ length: 60 }, () => STORE);
    const { lines, balances } = await refused(
      [{ rows: [{ ...store, debit: "999.00" }] }],
      [HEADS, OPEN, ...many, "Closing Balance 5.00"],
    );
    // One bad row and the rest of the first 40 lines.
    expect(lines).toHaveLength(38);
    expect(balances[1].problem).toBe("Not checked: not every line was read.");
  });

  it("keeps the balances when the answer can't be read", async () => {
    const reading = await refused(["no"], [HEADS, OPEN, STORE, PAY, CLOSE]);
    expect(reading.lines).toEqual([]);
    expect(reading.balances).toHaveLength(2);
  });

  it("marks a card row read the wrong way round", async () => {
    const reading = await refused(
      [
        {
          rows: [
            row(3, "02", "debit", "1,500.00"),
            row(4, "05", "debit", "2,000.00"),
          ],
        },
      ],
      [
        "Date        Details                     Amount",
        "Previous dues 2,000.00",
        "02/12/26    SAMPLE STORE            1,500.00",
        "05/12/26    PAYMENT RECEIVED        2,000.00 Cr",
        "Total amount due 1,500.00",
      ],
      "card",
    );
    expect(problems(reading)).toEqual([
      null,
      "Money in and money out were mixed up on a line.",
    ]);
  });

  it("says what a card's lines lead to", async () => {
    const { balances, lines } = await refused(
      [{ rows: [row(3, "02", "debit", "1,500.00")] }],
      [
        "Date        Details                     Amount",
        "Previous dues 2,000.00",
        "02/12/26    SAMPLE STORE            1,500.00",
        "Total amount due 3,600.00",
      ],
      "card",
    );
    expect(lines).toMatchObject([
      { balanceAfter: null, expected: null, problem: null },
    ]);
    expect(balances).toMatchObject([
      { side: "opening", problem: null },
      {
        side: "closing",
        problem:
          "The lines as read lead from the opening balance to ₹3,500, not to this.",
      },
    ]);
  });

  it("flags a card's second, different total", async () => {
    const { balances } = await refused(
      [{ rows: [row(3, "02", "debit", "1,500.00")] }],
      [
        "Date        Details                     Amount",
        "Previous dues 2,000.00",
        "02/12/26    SAMPLE STORE            1,500.00",
        "Total amount due 3,500.00",
        "Total amount due 9,000.00",
      ],
      "card",
    );
    expect(balances.map((b) => b.problem)).toEqual([
      null,
      null,
      "The lines as read lead from the opening balance to ₹3,500, not to this.",
    ]);
  });

  it("drops text a database can't store", async () => {
    const reading = await refused(
      [
        {
          rows: [
            { ...store, description: `A\u0000B${"x".repeat(136)}\u{1F600}` },
            pay,
          ],
        },
      ],
      [HEADS, "Opening\u0000 Balance 1.00", STORE, PAY, CLOSE],
    );
    const text = JSON.stringify(reading);
    expect(text).not.toMatch(/\\u0000|\\ud83d/i);
  });
});
