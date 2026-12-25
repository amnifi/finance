import { describe, expect, it } from "vitest";
import { addDays } from "./cycle";
import {
  type BookRow,
  type LineMatch,
  matchStatement,
} from "./statement-match";
import type { StatementLine } from "./statement-types";

const PERIOD = { start: "2026-11-01", end: "2026-11-30" };

const line = (extra: Partial<StatementLine> = {}): StatementLine => ({
  position: 0,
  day: "2026-11-10",
  description: "UPI payment",
  reference: null,
  direction: "debit",
  amount: 25000,
  balanceAfter: null,
  ...extra,
});

const row = (extra: Partial<BookRow> = {}): BookRow => ({
  id: "r1",
  accountId: "bank",
  settledAccountId: null,
  direction: "debit",
  amount: 25000,
  currency: "INR",
  originalCurrency: null,
  day: "2026-11-10",
  reference: null,
  status: "confirmed",
  balanceCheck: false,
  mergedInto: null,
  ...extra,
});

const run = (
  lines: StatementLine[],
  rows: BookRow[],
  extra: { accountIds?: string[]; trackedSince?: string } = {},
) =>
  matchStatement({
    lines,
    rows,
    accountIds: ["bank"],
    trackedSince: "2026-01-01",
    period: PERIOD,
    ...extra,
  });

const matched = (position: number, id: string): LineMatch => ({
  position,
  outcome: "matched",
  transactionId: id,
  candidates: [],
});
const missing = (position: number): LineMatch => ({
  position,
  outcome: "missing",
  transactionId: null,
  candidates: [],
});
const early = (position: number): LineMatch => ({
  position,
  outcome: "before_tracking",
  transactionId: null,
  candidates: [],
});
const unclear = (position: number, ...candidates: string[]): LineMatch => ({
  position,
  outcome: "unclear",
  transactionId: null,
  candidates,
});

describe("reference", () => {
  it("matches by reference even when days differ by more than 3", () => {
    const out = run(
      [line({ reference: "6123 4567 8901" })],
      [row({ day: "2026-11-02", reference: "612345678901" })],
    );
    expect(out.lines).toEqual([matched(0, "r1")]);
  });

  it("ignores case", () => {
    const out = run(
      [line({ reference: "hdfcn123456" })],
      [row({ day: "2026-11-01", reference: "HDFCN123456" })],
    );
    expect(out.lines).toEqual([matched(0, "r1")]);
  });

  it("does not match across a different amount or side", () => {
    const reference = "612345678901";
    const rows = [
      row({ id: "amount", day: "2026-11-02", reference, amount: 25001 }),
      row({ id: "side", day: "2026-11-02", reference, direction: "credit" }),
    ];
    expect(run([line({ reference })], rows).lines).toEqual([
      unclear(0, "amount"),
    ]);
  });

  it("does not pair differing references on the same day and amount", () => {
    const out = run(
      [line({ reference: "612345678901" })],
      [row({ reference: "999999000111" })],
    );
    expect(out.lines).toEqual([unclear(0, "r1")]);
    expect(out.booksOnly).toEqual([]);
  });

  it("takes a reference that contains the other as equal", () => {
    const wrapped = "UPI/612345678901/PAY";
    expect(
      run(
        [line({ reference: wrapped })],
        [row({ day: "2026-11-02", reference: "612345678901" })],
      ).lines,
    ).toEqual([matched(0, "r1")]);
    expect(
      run([line({ reference: "612345678901" })], [row({ reference: wrapped })])
        .lines,
    ).toEqual([matched(0, "r1")]);
  });

  it.each([
    ["short", "12345"],
    ["one digit repeated", "000000000000"],
    ["hidden", "[hidden] 1234"],
    ["masked by the bank", "XXXXXXXX1234"],
    ["two x before digits", "XX1234"],
    ["two x after digits", "1234XX"],
    ["no digit", "autopay"],
  ])("ignores a %s reference", (_name, reference) => {
    // Not matched across days by it...
    expect(
      run([line({ reference })], [row({ day: "2026-11-02", reference })]).lines,
    ).toEqual([missing(0)]);
    // ...and not a reason to tell two payments apart.
    expect(
      run([line({ reference })], [row({ reference: "612345678901" })]).lines,
    ).toEqual([matched(0, "r1")]);
  });

  it("leaves a reference on several rows to the day passes", () => {
    const reference = "612345678901";
    const out = run(
      [line({ reference })],
      [
        row({ id: "a", reference }),
        row({ id: "b", reference, day: "2026-11-02" }),
      ],
    );
    expect(out.lines).toEqual([matched(0, "a")]);
    expect(out.booksOnly).toEqual([{ id: "b", mayBeNext: false }]);
  });

  it("is unclear, not missing, when a repeated reference is out of reach", () => {
    const reference = "612345678901";
    const out = run(
      [line({ reference })],
      [
        row({ id: "b", reference, day: "2026-11-02" }),
        row({ id: "a", reference, day: "2026-11-20" }),
      ],
    );
    expect(out.lines).toEqual([unclear(0, "b", "a")]);
    expect(out.booksOnly).toEqual([]);
  });
});

describe("weak references", () => {
  const far = (mine: string, theirs: string) =>
    run(
      [line({ reference: mine })],
      [row({ day: "2026-11-02", reference: theirs })],
    ).lines;

  it.each([
    ["digits inside a longer number", "000456", "612300045699"],
    ["a word without digits", "autopay", "UPI/512345000111/AUTOPAY"],
    ["digits that only end a number", "123456", "99123456"],
    ["a bounded one with 5 digits", "AB12345", "X/AB12345"],
  ])("does not take %s as the same", (_name, mine, theirs) => {
    expect(far(mine, theirs)).toEqual([missing(0)]);
    expect(far(theirs, mine)).toEqual([missing(0)]);
  });

  it.each([
    ["6 equal characters", "A12345", "a12345"],
    ["6 digits between marks", "123456", "CHQ/123456/PAY"],
    ["6 digits after leading zeros", "123456", "CHQ/000123456"],
    ["10 characters anywhere", "1234567890", "AB1234567890CD"],
  ])("takes %s as the same", (_name, mine, theirs) => {
    expect(far(mine, theirs)).toEqual([matched(0, "r1")]);
    expect(far(theirs, mine)).toEqual([matched(0, "r1")]);
  });
});

describe("a payment that may be recorded", () => {
  const upi = "612345678901";
  const bank = "S98765432";

  it("asks when the bank printed its own reference", () => {
    const out = run([line({ reference: bank })], [row({ reference: upi })]);
    expect(out.lines).toEqual([unclear(0, "r1")]);
    expect(out.booksOnly).toEqual([]);
  });

  it.each([`UPI/${upi}/PAY`, "UPI 6123 4567 8901 PAY"])(
    "matches on any day by the row's reference in %s",
    (description) => {
      const out = run(
        [line({ reference: bank, description })],
        [row({ day: "2026-11-02", reference: upi })],
      );
      expect(out.lines).toEqual([matched(0, "r1")]);
    },
  );

  it("pairs by day when the description names the row's reference", () => {
    const description = `UPI/${upi}/PAY`;
    const out = run(
      [line({ reference: bank, description })],
      [row({ id: "a", reference: upi }), row({ id: "b", reference: upi })],
    );
    expect(out.lines).toEqual([unclear(0, "a", "b")]);
  });

  it("does not read a reference under 10 characters from the description", () => {
    const out = run(
      [line({ reference: bank, description: "UPI/123456789/PAY" })],
      [row({ day: "2026-11-02", reference: "123456789" })],
    );
    expect(out.lines).toEqual([missing(0)]);
  });

  it("is missing only with no such row within 3 days", () => {
    const out = run(
      [line({ reference: bank })],
      [row({ day: "2026-11-14", reference: upi })],
    );
    expect(out.lines).toEqual([missing(0)]);
  });

  it("finds one of two missing when the other has the line's reference", () => {
    const out = run(
      [
        line({ position: 0, reference: bank }),
        line({ position: 1, reference: upi }),
      ],
      [row({ reference: upi })],
    );
    expect(out.lines).toEqual([missing(0), matched(1, "r1")]);
  });

  it("looks at leftover lines and rows together", () => {
    const lines = [
      line({ position: 0, reference: bank }),
      line({ position: 1, reference: "S11112222", day: "2026-11-12" }),
    ];
    const rows = [
      row({ id: "a", reference: upi }),
      row({ id: "b", reference: "512345000111", status: "ignored" }),
    ];
    const expected = [unclear(0, "a", "b"), unclear(1, "a", "b")];
    expect(run(lines, rows).lines).toEqual(expected);
    expect(run([...lines].reverse(), [...rows].reverse()).lines).toEqual(
      expected,
    );
  });

  it("asks when a long reference fits a row with another amount", () => {
    const out = run(
      [line({ reference: upi })],
      [row({ day: "2026-11-02", reference: upi, amount: 26000 })],
    );
    expect(out.lines).toEqual([unclear(0, "r1")]);
    expect(out.booksOnly).toEqual([]);
  });

  it("asks the same when the long reference is in the description", () => {
    const out = run(
      [line({ description: `UPI/${upi}/PAY` })],
      [row({ day: "2026-11-02", reference: upi, amount: 26000 })],
    );
    expect(out.lines).toEqual([unclear(0, "r1")]);
  });

  it("does not ask for a short reference with another amount", () => {
    const out = run(
      [line({ reference: "123456" })],
      [row({ day: "2026-11-02", reference: "123456", amount: 26000 })],
    );
    expect(out.lines).toEqual([missing(0)]);
  });

  it("does not offer a matched row for its reference", () => {
    const out = run(
      [
        line({ position: 0, reference: upi }),
        line({ position: 1, reference: upi, amount: 26000 }),
      ],
      [row({ reference: upi })],
    );
    expect(out.lines).toEqual([matched(0, "r1"), missing(1)]);
  });
});

describe("day passes", () => {
  it("finds one of two equal same-day lines missing when one is recorded", () => {
    const lines = [
      line({ position: 0, reference: "111111222222" }),
      line({ position: 1, reference: "333333444444" }),
    ];
    const told = run(lines, [row({ reference: "333333444444" })]);
    expect(told.lines).toEqual([missing(0), matched(1, "r1")]);
    // Without a reference on the row, nothing says which of the two it is.
    const untold = run(lines, [row()]);
    expect(untold.lines).toEqual([unclear(0, "r1"), unclear(1, "r1")]);
    expect(untold.booksOnly).toEqual([]);
  });

  it("pairs two equal lines with two equal rows", () => {
    const out = run(
      [line({ position: 1 }), line({ position: 0 })],
      [row({ id: "b" }), row({ id: "a" })],
    );
    expect(out.lines).toEqual([matched(0, "a"), matched(1, "b")]);
  });

  it("offers every row when there are more rows than lines", () => {
    const out = run([line()], [row({ id: "b" }), row({ id: "a" })]);
    expect(out.lines).toEqual([unclear(0, "a", "b")]);
    expect(out.booksOnly).toEqual([]);
  });

  it("prefers the same day over a near one", () => {
    const out = run(
      [line()],
      [row({ id: "near", day: "2026-11-09" }), row({ id: "same" })],
    );
    expect(out.lines).toEqual([matched(0, "same")]);
    expect(out.booksOnly).toEqual([{ id: "near", mayBeNext: false }]);
  });

  it.each(["2026-11-07", "2026-11-13"])("matches 3 days away (%s)", (day) => {
    expect(run([line()], [row({ day })]).lines).toEqual([matched(0, "r1")]);
  });

  it.each(["2026-11-06", "2026-11-14"])("not 4 days away (%s)", (day) => {
    expect(run([line()], [row({ day })]).lines).toEqual([missing(0)]);
  });

  it("pairs a chain of near dates in date order", () => {
    const out = run(
      [
        line({ position: 0, day: "2026-11-05" }),
        line({ position: 1, day: "2026-11-09" }),
      ],
      [
        row({ id: "late", day: "2026-11-11" }),
        row({ id: "early", day: "2026-11-07" }),
      ],
    );
    expect(out.lines).toEqual([matched(0, "early"), matched(1, "late")]);
  });

  it("is unclear when date order would pair a chain further than 3 days", () => {
    // Three and three, all connected, but the lines on the 1st and 2nd can
    // only both be the row on the 4th: date order gives the 2nd the 9th.
    const out = run(
      [
        line({ position: 0, day: "2026-11-01" }),
        line({ position: 1, day: "2026-11-02" }),
        line({ position: 2, day: "2026-11-07" }),
      ],
      [
        row({ id: "a", day: "2026-11-04" }),
        row({ id: "b", day: "2026-11-09" }),
        row({ id: "c", day: "2026-11-10" }),
      ],
    );
    expect(out.lines).toEqual([
      unclear(0, "a"),
      unclear(1, "a"),
      unclear(2, "a", "b", "c"),
    ]);
  });

  it("treats a chain with unequal counts as one group", () => {
    const out = run(
      [
        line({ position: 0, day: "2026-11-04" }),
        line({ position: 1, day: "2026-11-10" }),
      ],
      [
        row({ id: "a", day: "2026-11-01" }),
        row({ id: "b", day: "2026-11-07" }),
        row({ id: "c", day: "2026-11-13" }),
      ],
    );
    expect(out.lines).toEqual([unclear(0, "a", "b"), unclear(1, "b", "c")]);
  });

  it("offers a line only rows it could be itself, not its neighbours'", () => {
    const out = run(
      [
        line({ position: 0, day: "2026-11-10" }),
        line({ position: 1, day: "2026-11-14" }),
      ],
      [
        row({ id: "a", day: "2026-11-11" }),
        row({ id: "b", day: "2026-11-12" }),
        row({ id: "c", day: "2026-11-16" }),
      ],
    );
    expect(out.lines).toEqual([
      unclear(0, "a", "b"),
      unclear(1, "a", "b", "c"),
    ]);
    expect(out.booksOnly).toEqual([]);
  });

  it("is unclear when date order would pair differing references", () => {
    const out = run(
      [line({ position: 0, reference: "111111222222" }), line({ position: 1 })],
      [row({ id: "a", reference: "333333444444" }), row({ id: "b" })],
    );
    expect(out.lines).toEqual([unclear(0, "a", "b"), unclear(1, "a", "b")]);
  });

  describe("a line that could be a held payment", () => {
    const held = [row({ id: "a" }), row({ id: "b" })];
    const on = (day: string, reference: string | null = null) =>
      line({ position: 1, day, reference });

    it("is unclear with the rows an unclear line holds", () => {
      const out = run([line(), on("2026-11-12")], held);
      expect(out.lines).toEqual([unclear(0, "a", "b"), unclear(1, "a", "b")]);
      expect(out.booksOnly).toEqual([]);
    });

    it("is missing when those rows are 4 days away", () => {
      const out = run([line(), on("2026-11-14")], held);
      expect(out.lines).toEqual([unclear(0, "a", "b"), missing(1)]);
    });

    it("is unclear even when the references differ", () => {
      const rows = held.map((r) => ({ ...r, reference: "333333444444" }));
      const out = run([line(), on("2026-11-12", "111111222222")], rows);
      expect(out.lines).toEqual([unclear(0, "a", "b"), unclear(1, "a", "b")]);
    });

    it("is unclear when the held rows are ignored ones", () => {
      const rows = held.map((r) => ({ ...r, status: "ignored" }));
      const out = run([line(), on("2026-11-12")], rows);
      expect(out.lines).toEqual([unclear(0, "a", "b"), unclear(1, "a", "b")]);
    });

    it("is never offered a row a line has matched", () => {
      const out = run([line(), on("2026-11-12")], [row()]);
      expect(out.lines).toEqual([matched(0, "r1"), missing(1)]);
    });
  });
});

describe("which rows count", () => {
  it("matches a card credit to a payment made to a pooled card", () => {
    const out = run(
      [line({ direction: "credit" })],
      [row({ accountId: "bank", settledAccountId: "card-b" })],
      { accountIds: ["card-a", "card-b"] },
    );
    expect(out.lines).toEqual([matched(0, "r1")]);
  });

  it("does not match that payment as a debit on the card", () => {
    const out = run([line()], [row({ settledAccountId: "card" })], {
      accountIds: ["card"],
    });
    expect(out.lines).toEqual([missing(0)]);
  });

  it("matches a transfer between pooled cards to both its lines, once each", () => {
    const transfer = row({ accountId: "card-a", settledAccountId: "card-b" });
    const out = run(
      [
        line({ position: 0, direction: "debit" }),
        line({ position: 1, direction: "credit" }),
        line({ position: 2, direction: "credit", day: "2026-11-11" }),
      ],
      [transfer],
      { accountIds: ["card-a", "card-b"] },
    );
    expect(out.lines).toEqual([matched(0, "r1"), matched(1, "r1"), missing(2)]);
    expect(out.booksOnly).toEqual([]);
  });

  it("leaves another account and a merged row, and takes one awaiting approval", () => {
    expect(run([line()], [row({ accountId: "other" })]).lines).toEqual([
      missing(0),
    ]);
    expect(run([line()], [row({ mergedInto: "x" })]).lines).toEqual([
      missing(0),
    ]);
    const waiting = run([line()], [row({ status: "awaiting_approval" })]);
    expect(waiting.lines).toEqual([matched(0, "r1")]);
  });

  it("never matches a balance-check row, and reports it", () => {
    const out = run([line()], [row({ balanceCheck: true })]);
    expect(out.lines).toEqual([missing(0)]);
    expect(out.booksOnly).toEqual([]);
    expect(out.balanceCheckInPeriod).toBe(true);
  });

  it.each([
    ["ignored", { status: "ignored" }],
    ["before the period", { day: "2026-10-31" }],
    ["after the period", { day: "2026-12-01" }],
    ["on another account", { accountId: "other" }],
  ])("does not report a balance check that is %s", (_name, extra) => {
    const out = run([], [row({ balanceCheck: true, ...extra })]);
    expect(out.balanceCheckInPeriod).toBe(false);
  });

  it("matches an ignored row rather than calling the line missing", () => {
    const out = run([line()], [row({ status: "ignored" })]);
    expect(out.lines).toEqual([matched(0, "r1")]);
  });

  it("uses an ignored row only when no live row fits", () => {
    const reference = "612345678901";
    const out = run(
      [line({ reference })],
      [
        row({ id: "ignored", status: "ignored", reference }),
        row({ id: "live", day: "2026-11-12" }),
      ],
    );
    expect(out.lines).toEqual([matched(0, "live")]);
  });
});

describe("before tracking", () => {
  it("marks an unmatched line before trackedSince as before_tracking", () => {
    const out = run([line({ day: "2026-11-09" })], [], {
      trackedSince: "2026-11-10",
    });
    expect(out.lines).toEqual([early(0)]);
  });

  it("still matches a line before trackedSince to a backfilled row", () => {
    const out = run([line()], [row()], { trackedSince: "2026-11-20" });
    expect(out.lines).toEqual([matched(0, "r1")]);
  });

  it("calls a line on trackedSince itself missing", () => {
    const out = run([line()], [], { trackedSince: "2026-11-10" });
    expect(out.lines).toEqual([missing(0)]);
  });
});

describe("foreign currency", () => {
  const usd = (extra: Partial<BookRow> = {}) =>
    row({ originalCurrency: "USD", amount: 26000, ...extra });

  it("treats a USD row within 5% and 3 days as unclear", () => {
    const out = run([line()], [usd({ day: "2026-11-13" })]);
    expect(out.lines).toEqual([unclear(0, "r1")]);
    expect(out.booksOnly).toEqual([]);
  });

  it("takes 5% of the line and no more", () => {
    expect(run([line()], [usd({ amount: 26250 })]).lines).toEqual([
      unclear(0, "r1"),
    ]);
    expect(run([line()], [usd({ amount: 23750 })]).lines).toEqual([
      unclear(0, "r1"),
    ]);
    expect(run([line()], [usd({ amount: 26251 })]).lines).toEqual([missing(0)]);
  });

  it("leaves one 4 days away or on the other side", () => {
    expect(run([line()], [usd({ day: "2026-11-14" })]).lines).toEqual([
      missing(0),
    ]);
    expect(run([line()], [usd({ direction: "credit" })]).lines).toEqual([
      missing(0),
    ]);
  });

  it("does not compare an amount that is not in rupees", () => {
    const out = run([line()], [row({ currency: "USD", amount: 300 })]);
    expect(out.lines).toEqual([unclear(0, "r1")]);
    // Even when the figures happen to be equal.
    expect(run([line()], [row({ currency: "USD" })]).lines).toEqual([
      unclear(0, "r1"),
    ]);
  });

  it("offers two foreign rows to every line that could be either", () => {
    const out = run(
      [line({ position: 0 }), line({ position: 1 })],
      [usd({ id: "b" }), usd({ id: "a", day: "2026-11-09" })],
    );
    expect(out.lines).toEqual([unclear(0, "a", "b"), unclear(1, "a", "b")]);
  });

  it("is unclear even when the references differ", () => {
    const out = run(
      [line({ reference: "111111222222" })],
      [usd({ reference: "333333444444" })],
    );
    expect(out.lines).toEqual([unclear(0, "r1")]);
  });

  it("matches a converted charge to the paisa like any other", () => {
    const out = run([line()], [usd({ amount: 25000 })]);
    expect(out.lines).toEqual([matched(0, "r1")]);
  });
});

describe("books only", () => {
  it("flags books-only rows in the last 3 days as mayBeNext", () => {
    const out = run(
      [],
      [
        row({ id: "d", day: "2026-11-30" }),
        row({ id: "c", day: "2026-11-28" }),
        row({ id: "b", day: "2026-11-27" }),
        row({ id: "a", day: "2026-11-01" }),
      ],
    );
    expect(out.booksOnly).toEqual([
      { id: "a", mayBeNext: false },
      { id: "b", mayBeNext: false },
      { id: "c", mayBeNext: true },
      { id: "d", mayBeNext: true },
    ]);
  });

  it("lists only confirmed rows inside the period", () => {
    const out = run(
      [],
      [
        row({ id: "a", day: "2026-10-31" }),
        row({ id: "b", day: "2026-12-01" }),
        row({ id: "c", status: "needs_review" }),
        row({ id: "d", status: "ignored" }),
        row({ id: "e", status: "awaiting_approval" }),
      ],
    );
    expect(out.booksOnly).toEqual([]);
  });
});

describe("whole statements", () => {
  it("handles no lines and no rows", () => {
    expect(run([], [])).toEqual({
      lines: [],
      booksOnly: [],
      balanceCheckInPeriod: false,
    });
    expect(run([line()], []).lines).toEqual([missing(0)]);
  });

  // Eight kinds of case, five times over, each with its own amount.
  const lines: StatementLine[] = [];
  const rows: BookRow[] = [];
  for (let i = 0; i < 40; i++) {
    const amount = 100_000 + 10_000 * i;
    const day = addDays("2026-11-03", i % 20);
    const id = `r${String(i).padStart(2, "0")}`;
    const kind = i % 8;
    lines.push(line({ position: i, amount, day }));
    const same = { id, amount, day };
    if (kind === 0) rows.push(row(same));
    if (kind === 1) rows.push(row(same), row({ ...same, id: `${id}x` }));
    if (kind === 2) rows.push(row({ ...same, status: "ignored" }));
    if (kind === 3) rows.push(row({ ...same, originalCurrency: "USD" }));
    if (kind === 4) rows.push(row({ ...same, day: addDays(day, 2) }));
    if (kind === 5) {
      lines.push(line({ position: 100 + i, amount, day }));
      rows.push(row(same), row({ ...same, id: `${id}x` }));
    }
    if (kind === 6) {
      rows.push(row({ ...same, accountId: "bank", settledAccountId: "two" }));
      lines.push(line({ position: 100 + i, amount, day, direction: "credit" }));
    }
  }
  // Two rows held by an unclear line, and a second line that could be either.
  const amount = 900_000;
  lines.push(
    line({ position: 200, amount }),
    line({ position: 201, amount, day: "2026-11-12" }),
  );
  rows.push(row({ id: "held-a", amount }), row({ id: "held-b", amount }));
  // Differing, repeated and contained references, and ignored rows.
  const extra = (position: number, more: Partial<StatementLine>) =>
    lines.push(line({ position, amount: 900_000 + position * 100, ...more }));
  const recorded = (id: string, position: number, more: Partial<BookRow>) =>
    rows.push(row({ id, amount: 900_000 + position * 100, ...more }));
  extra(202, { reference: "S98765432" });
  recorded("differs", 202, { reference: "612345678901" });
  extra(203, { reference: "512345000111" });
  recorded("twice-a", 203, { reference: "512345000111", day: "2026-11-02" });
  recorded("twice-b", 203, { reference: "512345000111", day: "2026-11-20" });
  extra(204, { reference: "UPI/712345678901/PAY" });
  recorded("inside", 204, { reference: "712345678901", day: "2026-11-02" });
  extra(205, {});
  lines.push(line({ position: 206, amount: 920_500, day: "2026-11-12" }));
  recorded("ignored-a", 205, { status: "ignored" });
  recorded("ignored-b", 205, { status: "ignored" });
  const mixed = (l: StatementLine[], r: BookRow[]) =>
    run(l, r, { accountIds: ["bank", "two"], trackedSince: "2026-11-10" });

  /** Fisher-Yates with a fixed seed. */
  function shuffle<T>(items: T[], seed: number): T[] {
    const out = [...items];
    let state = seed;
    for (let i = out.length - 1; i > 0; i--) {
      state = (state * 48271) % 2147483647;
      const j = state % (i + 1);
      [out[i], out[j]] = [out[j] as T, out[i] as T];
    }
    return out;
  }

  it("gives the same result whatever the input order", () => {
    const expected = mixed(lines, rows);
    expect(lines.length).toBeGreaterThanOrEqual(30);
    expect(new Set(expected.lines.map((l) => l.outcome)).size).toBe(4);
    expect(expected.lines.slice(-7)).toEqual([
      unclear(200, "held-a", "held-b"),
      unclear(201, "held-a", "held-b"),
      unclear(202, "differs"),
      unclear(203, "twice-a", "twice-b"),
      matched(204, "inside"),
      unclear(205, "ignored-a", "ignored-b"),
      unclear(206, "ignored-a", "ignored-b"),
    ]);
    for (const seed of [1, 7, 2026]) {
      expect(mixed(shuffle(lines, seed), shuffle(rows, seed))).toEqual(
        expected,
      );
    }
  });

  it("uses no leg of a transaction twice", () => {
    const sides = new Map(lines.map((l) => [l.position, l.direction]));
    const used = mixed(lines, rows)
      .lines.filter((l) => l.transactionId)
      .map((l) => `${l.transactionId} ${sides.get(l.position)}`);
    expect(used.length).toBeGreaterThan(20);
    expect(new Set(used).size).toBe(used.length);
  });

  it("finishes 500 equal lines against 500 equal rows in under 2 seconds", () => {
    const many = Array.from({ length: 500 }, (_, i) => i);
    const started = performance.now();
    const out = run(
      many.map((i) => line({ position: i })),
      many.map((i) => row({ id: `r${i}` })),
    );
    expect(performance.now() - started).toBeLessThan(2000);
    expect(out.lines.every((l) => l.outcome === "matched")).toBe(true);
    expect(new Set(out.lines.map((l) => l.transactionId)).size).toBe(500);
  });
});
