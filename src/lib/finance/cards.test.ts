import { describe, expect, it } from "vitest";
import {
  billCards,
  billCheck,
  billCycles,
  billMembers,
  cardDue,
  currentBill,
  dayInMonth,
  nextOnDay,
  owedOnBills,
  plannedCardPayments,
  plannedFor,
  previousOnDay,
  startingBillAmounts,
} from "./cards";

describe("card dates", () => {
  it("holds a day to the month's end", () => {
    expect(dayInMonth("2026-02", 31)).toBe("2026-02-28");
    expect(nextOnDay("2026-09-20", 5)).toBe("2026-10-05");
    expect(nextOnDay("2026-09-05", 5)).toBe("2026-09-05");
    expect(previousOnDay("2026-09-03", 15)).toBe("2026-08-15");
  });
});

describe("currentBill", () => {
  const card = { statementDay: 15, dueDay: 5 };

  it("is the latest printed statement's bill, due ahead", () => {
    expect(currentBill(card, "2026-09-28")).toEqual({
      statementDay: "2026-09-15",
      dueDay: "2026-10-05",
      knownStatement: true,
    });
  });

  it("stays on a bill once its due date has passed", () => {
    // 10 Sep: the 15 Aug statement's bill was due 5 Sep, and no newer
    // statement has replaced it yet.
    expect(currentBill(card, "2026-09-10")).toMatchObject({
      statementDay: "2026-08-15",
      dueDay: "2026-09-05",
    });
  });

  it("guesses the statement 20 days before the due date without one", () => {
    expect(
      currentBill({ statementDay: null, dueDay: 5 }, "2026-09-28"),
    ).toEqual({
      statementDay: "2026-09-15",
      dueDay: "2026-10-05",
      knownStatement: false,
    });
  });

  it("is nothing without a due day", () => {
    expect(
      currentBill({ statementDay: 15, dueDay: null }, "2026-09-28"),
    ).toBeNull();
  });
});

describe("cardDue", () => {
  const bill = {
    statementDay: "2026-08-15",
    dueDay: "2026-09-05",
    knownStatement: true,
  };

  it("reports an unpaid bill as overdue rather than next month's", () => {
    const due = cardDue(bill, "2026-09-10", {
      owedNow: 30_000,
      changeSince: 5_000,
      paidSince: 0,
    });
    expect(due).toMatchObject({
      dueDay: "2026-09-05",
      daysLeft: -5,
      billed: 25_000,
      remaining: 25_000,
      paid: false,
      overdue: true,
    });
  });

  it("keeps the rest of a part payment due", () => {
    // Billed 25,000; 10,000 paid since, which took the balance down.
    const due = cardDue(bill, "2026-09-01", {
      owedNow: 15_000,
      changeSince: -10_000,
      paidSince: 10_000,
    });
    expect(due).toMatchObject({
      billed: 25_000,
      remaining: 15_000,
      paid: false,
      overdue: false,
    });
  });

  it("is paid once the statement is covered, new spending aside", () => {
    // Billed 25,000, paid in full, then 4,000 spent on the next statement.
    const due = cardDue(bill, "2026-09-10", {
      owedNow: 4_000,
      changeSince: -21_000,
      paidSince: 25_000,
    });
    expect(due).toMatchObject({
      remaining: 0,
      paid: true,
      overdue: false,
      markedPaid: false,
    });
  });

  // Billed 52,979 and paid 52,086 since, leaving 893.
  const short = { owedNow: 893, changeSince: -52_086, paidSince: 52_086 };

  it("reads a bill marked paid as paid, keeping what was billed", () => {
    const due = cardDue(bill, "2026-09-10", short, "2026-08-15");
    expect(due).toMatchObject({
      billed: 52_979,
      remaining: 0,
      paid: true,
      overdue: false,
      markedPaid: true,
    });
  });

  it("ignores a mark left on an earlier statement", () => {
    const due = cardDue(bill, "2026-09-10", short, "2026-07-15");
    expect(due).toMatchObject({
      remaining: 893,
      overdue: true,
      markedPaid: false,
    });
  });

  it("does not call a bill marked when payments already cover it", () => {
    const due = cardDue(
      bill,
      "2026-09-10",
      { owedNow: 0, changeSince: -25_000, paidSince: 25_000 },
      "2026-08-15",
    );
    expect(due).toMatchObject({ paid: true, markedPaid: false });
  });
});

describe("billCheck", () => {
  const bill = {
    statementDay: "2026-10-15",
    dueDay: "2026-11-07",
    knownStatement: true,
  };
  const owing = (paidSince: number, markedPaid: string | null = null) =>
    cardDue(
      bill,
      "2026-10-30",
      {
        owedNow: 20_000 - paidSince,
        changeSince: -paidSince,
        paidSince,
      },
      markedPaid,
    );

  it("has no figure to compare without a plan or payment", () => {
    expect(billCheck(owing(0), 0)).toMatchObject({
      source: null,
      actual: null,
      gap: 0,
      paidShare: 0,
      plannedShare: 0,
    });
  });

  it("sets a short plan against what is still owed", () => {
    // Billed 20,000, 5,000 paid, 10,000 planned: 5,000 short.
    expect(billCheck(owing(5_000), 10_000)).toEqual({
      source: "planned",
      actual: 10_000,
      gap: -5_000,
      paidShare: 25,
      plannedShare: 50,
    });
  });

  it("compares a payment to one card of a pool against the pool's whole bill", () => {
    // The pool bills 20,000 between two cards; the owner plans 20,000 to the
    // one carrying the due day, and nothing to its partner.
    const plans = new Map([["mastercard", 20_000]]);
    const planned = plannedFor(plans, ["mastercard", "rupay"]);
    expect(planned).toBe(20_000);
    expect(billCheck(owing(0), planned)).toMatchObject({
      source: "planned",
      gap: 0,
    });
    // Planned on the partner instead: the same bill, the same gap.
    expect(
      plannedFor(new Map([["rupay", 20_000]]), ["mastercard", "rupay"]),
    ).toBe(planned);
  });

  it("caps an over plan at the rest of the bar", () => {
    expect(billCheck(owing(5_000), 30_000)).toMatchObject({
      gap: 15_000,
      paidShare: 25,
      plannedShare: 75,
    });
  });

  it("reports what payments came to once paid, over or not", () => {
    expect(billCheck(owing(20_500), 0)).toMatchObject({
      source: "paid",
      actual: 20_500,
      gap: 500,
      paidShare: 100,
    });
  });

  it("ignores a plan left on a paid bill", () => {
    expect(billCheck(owing(20_000), 5_000)).toMatchObject({
      source: "paid",
      actual: 20_000,
      gap: 0,
      plannedShare: 0,
    });
  });

  it("has no figure for a bill marked paid", () => {
    expect(billCheck(owing(0, "2026-10-15"), 0)).toMatchObject({
      source: null,
      actual: null,
      paidShare: 100,
    });
  });
});

describe("plannedCardPayments", () => {
  const line = {
    section: "bills" as const,
    type: "bill_settlement",
    targetAccountId: "card-a",
    amount: 1_000,
    paid: false,
  };

  it("adds up unpaid card payments by card", () => {
    const plans = plannedCardPayments([
      line,
      { ...line, amount: 500 },
      { ...line, targetAccountId: "card-b" },
    ]);
    expect([...plans]).toEqual([
      ["card-a", 1_500],
      ["card-b", 1_000],
    ]);
  });

  it("leaves out paid, blank, budget and non-card lines", () => {
    const plans = plannedCardPayments([
      { ...line, paid: true },
      { ...line, amount: null },
      { ...line, targetAccountId: null },
      { ...line, section: "budget" },
      { ...line, type: "transfer" },
    ]);
    expect(plans.size).toBe(0);
  });
});

describe("billCards", () => {
  const card = (
    id: string,
    limitGroupId: string | null,
    dueDay: number | null,
  ) => ({ id, type: "credit_card", limitGroupId, dueDay });

  it("bills a pooled card with no due day with the partner that has one", () => {
    const bills = billCards([
      card("mastercard", "pool", 7),
      card("rupay", "pool", null),
      card("solo", null, 5),
    ]);
    expect(bills.get("rupay")).toBe("mastercard");
    expect(bills.get("mastercard")).toBe("mastercard");
    expect(bills.get("solo")).toBe("solo");
    expect(billMembers(bills, "mastercard")).toEqual(["mastercard", "rupay"]);
  });

  it("keeps a bill per card when pool members carry their own due days", () => {
    const bills = billCards([
      card("a", "pool", 7),
      card("b", "pool", 12),
      card("c", "pool", null),
    ]);
    expect(bills.get("a")).toBe("a");
    expect(bills.get("b")).toBe("b");
    // Two statements to choose from: it can't be placed on either.
    expect(bills.get("c")).toBe("c");
  });

  it("leaves a pool with no due day unbilled", () => {
    const bills = billCards([card("a", "pool", null), card("b", "pool", null)]);
    expect(bills.get("a")).toBe("a");
    expect(bills.get("b")).toBe("b");
  });

  it("ignores accounts that aren't cards", () => {
    expect(
      billCards([
        { id: "bank", type: "savings", limitGroupId: null, dueDay: 5 },
      ]).size,
    ).toBe(0);
  });
});

describe("plannedFor", () => {
  it("adds the plan for every card on the bill", () => {
    const plans = new Map([
      ["mastercard", 10_000],
      ["rupay", 5_000],
      ["other", 99],
    ]);
    expect(plannedFor(plans, ["mastercard", "rupay"])).toBe(15_000);
    expect(plannedFor(plans, ["none"])).toBe(0);
  });
});

describe("owedOnBills", () => {
  it("nets cards on one statement", () => {
    const bills = new Map([
      ["mastercard", "mastercard"],
      ["rupay", "mastercard"],
    ]);
    const cards = [
      { id: "mastercard", balance: -5_000 },
      { id: "rupay", balance: 10_000 },
    ];
    expect(owedOnBills(cards, bills)).toBe(5_000);
  });

  it("never lets a credit on one statement pay another", () => {
    const bills = new Map([
      ["a", "a"],
      ["b", "b"],
    ]);
    const cards = [
      { id: "a", balance: 10_000 },
      { id: "b", balance: -5_000 },
    ];
    expect(owedOnBills(cards, bills)).toBe(10_000);
  });
});

describe("startingBillAmounts", () => {
  const bills = new Map([
    ["mastercard", "mastercard"],
    ["rupay", "mastercard"],
  ]);
  const cards = [
    { id: "mastercard", balance: 5_000 },
    { id: "rupay", balance: 10_000 },
  ];
  const line = (targetAccountId: string, amount: number | null = null) => ({
    type: "bill_settlement",
    targetAccountId,
    amount,
  });

  it("starts a shared statement once, not once per card's line", () => {
    expect(
      startingBillAmounts([line("mastercard"), line("rupay")], cards, bills),
    ).toEqual([15_000, null]);
  });

  it("leaves out what the statement's fixed lines already pay", () => {
    expect(
      startingBillAmounts(
        [line("rupay", 4_000), line("mastercard")],
        cards,
        bills,
      ),
    ).toEqual([4_000, 11_000]);
  });

  it("starts blank when nothing is owed", () => {
    expect(
      startingBillAmounts(
        [line("mastercard")],
        [{ id: "mastercard", balance: -100 }],
        new Map([["mastercard", "mastercard"]]),
      ),
    ).toEqual([null]);
  });

  it("leaves other lines alone", () => {
    expect(
      startingBillAmounts(
        [{ type: "expense", targetAccountId: null, amount: null }],
        cards,
        bills,
      ),
    ).toEqual([null]);
  });
});

describe("billCycles", () => {
  const at = (iso: string) => new Date(iso);
  const cycles = new Map([
    [
      "sep",
      { start: at("2026-08-30T03:30:00Z"), end: at("2026-09-29T03:30:00Z") },
    ],
    [
      "nov",
      { start: at("2026-10-30T03:31:00Z"), end: at("2026-11-30T08:00:00Z") },
    ],
    ["dec", { start: at("2026-11-30T08:00:00Z"), end: null }],
  ]);
  // The 29 Nov statement, shared by two cards on one limit.
  const bill = {
    key: "mastercard",
    cardIds: ["mastercard", "rupay"],
    since: at("2026-11-29T18:30:00Z"),
  };

  it("keeps a bill on the sheet that paid it once the next cycle runs", () => {
    const owners = billCycles(
      [bill],
      [
        {
          cycleId: "nov",
          targetAccountId: "mastercard",
          paidAt: at("2026-11-30T09:06:00Z"),
        },
      ],
      cycles,
    );
    expect(owners.get("mastercard")).toBe("nov");
  });

  it("counts a payment to the other card on the same bill", () => {
    const owners = billCycles(
      [bill],
      [{ cycleId: "nov", targetAccountId: "rupay", paidAt: null }],
      cycles,
    );
    expect(owners.get("mastercard")).toBe("nov");
  });

  it("ignores payments of the statement before and stale planned lines", () => {
    const owners = billCycles(
      [bill],
      [
        // Paid the October statement.
        {
          cycleId: "nov",
          targetAccountId: "mastercard",
          paidAt: at("2026-11-02T05:00:00Z"),
        },
        // Never paid, on a sheet long over.
        { cycleId: "sep", targetAccountId: "mastercard", paidAt: null },
      ],
      cycles,
    );
    expect(owners.has("mastercard")).toBe(false);
  });

  it("gives a bill planned on two sheets to the later one", () => {
    const owners = billCycles(
      [bill],
      [
        { cycleId: "nov", targetAccountId: "mastercard", paidAt: null },
        { cycleId: "dec", targetAccountId: "rupay", paidAt: null },
      ],
      cycles,
    );
    expect(owners.get("mastercard")).toBe("dec");
  });
});
