import { describe, expect, it } from "vitest";
import {
  amountInputValue,
  balanceDelta,
  billBalance,
  type CardLike,
  canFund,
  cardUsage,
  financeDayKey,
  financeTotals,
  formatDayWithYear,
  groupUsage,
  isDeposit,
  liabilitiesOwed,
  loanRepayment,
  loanSchedule,
  matchByName,
  monthlyLoanInterest,
  nextMonth,
  type PostingRow,
  parseAmount,
  parseDateInput,
  parseDirection,
  parseMonth,
  parseRate,
  postings,
  projectMaturity,
  projectSettlement,
  settlementPart,
  validateAccount,
  validateSettlement,
  validateTransfer,
} from "./model";

const card = (
  id: string,
  balance: number,
  extra: Partial<CardLike> = {},
): CardLike => ({
  id,
  type: "credit_card",
  balance,
  creditLimit: null,
  limitGroupId: null,
  ...extra,
});

describe("parseAmount", () => {
  it("reads Indian and Western grouping into paise", () => {
    expect(parseAmount("1,50,000.5")).toBe(15_000_050);
    expect(parseAmount("150,000.50")).toBe(15_000_050);
    expect(parseAmount("₹ 42")).toBe(4200);
    expect(parseAmount("-10.05")).toBe(-1005);
  });

  it("rejects anything that is not an amount", () => {
    expect(parseAmount("")).toBeNull();
    expect(parseAmount("1.234")).toBeNull();
    expect(parseAmount("abc")).toBeNull();
  });

  it("round-trips through the input value", () => {
    for (const minor of [0, 5, 4200, 15_000_050, -1005]) {
      expect(parseAmount(amountInputValue(minor))).toBe(minor);
    }
  });
});

describe("canFund", () => {
  it("lets UPI sit on a credit card but not a debit card", () => {
    expect(canFund("upi", "credit_card")).toBe(true);
    expect(canFund("debit_card", "credit_card")).toBe(false);
    expect(canFund("debit_card", "savings")).toBe(true);
    expect(canFund("upi", "cash")).toBe(false);
  });
});

describe("validateAccount", () => {
  const base = { institutionId: "bank", creditLimit: null, limitGroupId: null };

  it("keeps cash out of banks and banks on everything else", () => {
    expect(validateAccount({ ...base, type: "cash" }, null)).not.toBeNull();
    expect(
      validateAccount({ ...base, type: "cash", institutionId: null }, null),
    ).toBeNull();
    expect(
      validateAccount({ ...base, type: "savings", institutionId: null }, null),
    ).not.toBeNull();
  });

  it("needs a limit or a pool for a credit card", () => {
    expect(validateAccount({ ...base, type: "credit_card" }, null)).toMatch(
      /credit limit/,
    );
    expect(
      validateAccount({ ...base, type: "credit_card", creditLimit: 100 }, null),
    ).toBeNull();
  });

  it("refuses a pool from another bank", () => {
    expect(
      validateAccount(
        { ...base, type: "credit_card", limitGroupId: "g" },
        { id: "g", institutionId: "other" },
      ),
    ).toMatch(/same bank/);
  });
});

describe("shared limits", () => {
  const group = { id: "g", creditLimit: 100_000 };
  const accounts = [
    card("a", 30_000, { limitGroupId: "g" }),
    card("b", 20_000, { limitGroupId: "g", creditLimit: 40_000 }),
    card("c", 5_000, { creditLimit: 50_000 }),
  ];

  it("counts every member card against the pool", () => {
    expect(groupUsage(group, accounts)).toMatchObject({
      used: 50_000,
      available: 50_000,
      percent: 50,
    });
  });

  it("caps a card by the pool and by its own sub-limit", () => {
    expect(cardUsage(accounts[0], [group], accounts)?.available).toBe(50_000);
    expect(cardUsage(accounts[1], [group], accounts)?.available).toBe(20_000);
  });

  it("counts a shared limit once in the totals", () => {
    expect(financeTotals(accounts, [group])).toEqual({
      held: 0,
      outstanding: 55_000,
      loans: 0,
      totalCredit: 150_000,
      availableCredit: 95_000,
    });
  });

  it("nets a payment on one card against its partner on one statement", () => {
    const pool = [
      card("a", -5_100_000, { limitGroupId: "g", dueDay: 7 }),
      card("b", 5_153_400, { limitGroupId: "g" }),
    ];
    expect(groupUsage(group, pool)).toMatchObject({
      used: 53_400,
      available: 46_600,
    });
    expect(financeTotals(pool, [group]).outstanding).toBe(53_400);
    expect(liabilitiesOwed(pool)).toBe(53_400);
    expect(billBalance(pool[0], pool)).toBe(53_400);
    expect(billBalance(pool[1], pool)).toBe(53_400);
    expect(cardUsage(pool[1], [group], pool)?.available).toBe(46_600);
  });

  it("keeps a credit on one bill off another bill in the pool", () => {
    const pool = [
      card("a", -500, { limitGroupId: "g", dueDay: 7 }),
      card("b", 30_000, { limitGroupId: "g", dueDay: 7 }),
    ];
    expect(groupUsage(group, pool).used).toBe(30_000);
    expect(billBalance(pool[0], pool)).toBe(-500);
  });

  it("never reports negative credit when over the limit", () => {
    const over = [card("x", 120_000, { limitGroupId: "g" })];
    expect(groupUsage(group, over)).toMatchObject({
      available: 0,
      percent: 100,
    });
  });
});

describe("balanceDelta", () => {
  it("lowers a bank balance on a debit and raises it on a credit", () => {
    expect(balanceDelta("savings", "debit", 500)).toBe(-500);
    expect(balanceDelta("current", "credit", 500)).toBe(500);
    expect(balanceDelta("cash", "debit", 500)).toBe(-500);
  });

  it("raises what is owed on a card purchase and lowers it on a payment", () => {
    expect(balanceDelta("credit_card", "debit", 500)).toBe(500);
    expect(balanceDelta("credit_card", "credit", 500)).toBe(-500);
  });

  it("treats a loan as owed and a deposit as held", () => {
    expect(balanceDelta("loan", "debit", 500)).toBe(500);
    expect(balanceDelta("loan", "credit", 500)).toBe(-500);
    expect(balanceDelta("fixed_deposit", "credit", 500)).toBe(500);
    expect(balanceDelta("recurring_deposit", "debit", 500)).toBe(-500);
  });

  it("keeps loans out of money held and deposits in it", () => {
    const account = (type: CardLike["type"], balance: number): CardLike => ({
      id: type,
      type,
      balance,
      creditLimit: null,
      limitGroupId: null,
    });
    expect(
      financeTotals(
        [
          account("savings", 10_000),
          account("fixed_deposit", 50_000),
          account("recurring_deposit", 6_000),
          account("loan", 200_000),
        ],
        [],
      ),
    ).toMatchObject({ held: 66_000, outstanding: 0, loans: 200_000 });
  });
});

describe("financeDayKey", () => {
  it("reads the day in India, not UTC", () => {
    // 20:00 UTC is already the next morning in India.
    expect(financeDayKey(new Date("2026-10-01T20:00:00Z"))).toBe("2026-10-02");
    expect(financeDayKey(new Date("2026-10-01T18:00:00Z"))).toBe("2026-10-01");
  });
});

describe("parseMonth / nextMonth", () => {
  it("accepts only YYYY-MM", () => {
    expect(parseMonth("2026-10")).toBe("2026-10");
    expect(parseMonth("2026-13")).toBeNull();
    expect(parseMonth("2026-1")).toBeNull();
    expect(parseMonth(undefined)).toBeNull();
  });

  it("rolls December into the next year", () => {
    expect(nextMonth("2026-10")).toBe("2026-11");
    expect(nextMonth("2026-12")).toBe("2027-01");
  });
});

describe("postings", () => {
  const types = { sav: "savings", cc: "credit_card" } as const;
  const typeOf = (id: string) => types[id as keyof typeof types];
  const row = (extra: Partial<PostingRow> = {}): PostingRow => ({
    type: "transaction",
    status: "confirmed",
    direction: "debit",
    amount: 5000,
    accountId: "sav",
    settledAccountId: null,
    ...extra,
  });

  it("posts one leg for an ordinary transaction", () => {
    expect(postings(row(), typeOf)).toEqual([
      { accountId: "sav", delta: -5000 },
    ]);
  });

  it("takes a bill settlement off both the bank and the card's dues", () => {
    expect(
      postings(
        row({ type: "bill_settlement", settledAccountId: "cc" }),
        typeOf,
      ),
    ).toEqual([
      { accountId: "sav", delta: -5000 },
      { accountId: "cc", delta: -5000 },
    ]);
  });

  it("moves a transfer out of one account and into the other", () => {
    const withSecond = (id: string) =>
      id === "sav2" ? ("savings" as const) : typeOf(id);
    expect(
      postings(row({ type: "transfer", settledAccountId: "sav2" }), withSecond),
    ).toEqual([
      { accountId: "sav", delta: -5000 },
      { accountId: "sav2", delta: 5000 },
    ]);
  });

  it("posts nothing until confirmed", () => {
    expect(postings(row({ status: "needs_review" }), typeOf)).toEqual([]);
    expect(postings(row({ status: "ignored" }), typeOf)).toEqual([]);
  });

  it("skips a leg with no account", () => {
    expect(
      postings(
        row({
          type: "bill_settlement",
          accountId: null,
          settledAccountId: "cc",
        }),
        typeOf,
      ),
    ).toEqual([{ accountId: "cc", delta: -5000 }]);
  });
});

describe("validateSettlement", () => {
  it("pays a card from a bank account or cash", () => {
    expect(
      validateSettlement(
        { id: "a", type: "savings" },
        { id: "c", type: "credit_card" },
      ),
    ).toBeNull();
    expect(
      validateSettlement(
        { id: "a", type: "cash" },
        { id: "c", type: "credit_card" },
      ),
    ).toBeNull();
  });

  it("refuses a non-card target and a card paying a card", () => {
    expect(
      validateSettlement(
        { id: "a", type: "savings" },
        { id: "b", type: "current" },
      ),
    ).toMatch(/credit card/);
    expect(
      validateSettlement(
        { id: "a", type: "credit_card" },
        { id: "c", type: "credit_card" },
      ),
    ).toMatch(/not a card or a loan/);
    expect(
      validateSettlement(
        { id: "a", type: "loan" },
        { id: "c", type: "credit_card" },
      ),
    ).toMatch(/not a card or a loan/);
  });
});

describe("validateTransfer", () => {
  const sav = { id: "a", type: "savings" as const };
  const sav2 = { id: "b", type: "savings" as const };
  const cc = { id: "c", type: "credit_card" as const };

  it("accepts two accounts that hold money", () => {
    expect(validateTransfer(sav, sav2)).toBeNull();
  });

  it("refuses the same account, a card target or a card source", () => {
    expect(validateTransfer(sav, sav)).toMatch(/different/);
    expect(validateTransfer(sav, cc)).toMatch(/bill settlement/);
    expect(validateTransfer(cc, sav)).toMatch(/not a card/);
  });

  it("pays a loan down and takes a disbursement, but not loan to loan", () => {
    const loan = { id: "l", type: "loan" as const };
    expect(validateTransfer(sav, loan)).toBeNull();
    expect(validateTransfer(loan, sav)).toBeNull();
    expect(validateTransfer(loan, { id: "m", type: "loan" })).toMatch(/loan/);
  });
});

describe("parseDateInput", () => {
  it("reads day-first dates in the forms a spreadsheet copies", () => {
    expect(parseDateInput("15/09/2026", 2026)).toBe("2026-09-15");
    expect(parseDateInput("5-9-26", 2026)).toBe("2026-09-05");
    expect(parseDateInput("15.09.2026", 2026)).toBe("2026-09-15");
    expect(parseDateInput("15-Sep-2026", 2026)).toBe("2026-09-15");
    expect(parseDateInput("15 September 26", 2026)).toBe("2026-09-15");
    expect(parseDateInput("2026-09-15", 2026)).toBe("2026-09-15");
  });

  it("fills a missing year", () => {
    expect(parseDateInput("15/09", 2025)).toBe("2025-09-15");
    expect(parseDateInput("3 Oct", 2026)).toBe("2026-10-03");
  });

  it("refuses dates that do not exist", () => {
    expect(parseDateInput("31/09/2026", 2026)).toBeNull();
    expect(parseDateInput("29/02/2026", 2026)).toBeNull();
    expect(parseDateInput("29/02/2028", 2026)).toBe("2028-02-29");
    expect(parseDateInput("13/13/2026", 2026)).toBeNull();
    expect(parseDateInput("yesterday", 2026)).toBeNull();
  });
});

describe("parseDirection", () => {
  it("treats blank as money out and reads the usual words", () => {
    expect(parseDirection("")).toBe("debit");
    expect(parseDirection(" Dr ")).toBe("debit");
    expect(parseDirection("Credit")).toBe("credit");
    expect(parseDirection("in")).toBe("credit");
    expect(parseDirection("sideways")).toBeNull();
  });
});

describe("matchByName", () => {
  const accounts = [
    { name: "HDFC Savings", last4: "1234" },
    { name: "HDFC Primary", last4: "9876" },
    { name: "SBI Savings", last4: null },
  ];
  const names = (a: (typeof accounts)[number]) => [a.name, a.last4];

  it("prefers an exact name, then a unique prefix or substring", () => {
    expect(matchByName("sbi savings", accounts, names)).toBe(accounts[2]);
    expect(matchByName("SBI", accounts, names)).toBe(accounts[2]);
    expect(matchByName("primary", accounts, names)).toBe(accounts[1]);
    expect(matchByName("1234", accounts, names)).toBe(accounts[0]);
  });

  it("refuses an ambiguous or unknown name rather than guessing", () => {
    expect(matchByName("hdfc", accounts, names)).toBeNull();
    expect(matchByName("icici", accounts, names)).toBeNull();
    expect(matchByName("  ", accounts, names)).toBeNull();
  });
});

describe("projectSettlement", () => {
  const accounts = [
    { id: "hdfc", type: "savings" as const, balance: 100_000 },
    { id: "sbi", type: "savings" as const, balance: 50_000 },
    { id: "cc", type: "credit_card" as const, balance: 20_000 },
  ];

  it("takes pending items off their accounts and leaves paid ones alone", () => {
    const result = projectSettlement(accounts, [
      {
        type: "bill_settlement",
        section: "bills",
        accountId: "hdfc",
        targetAccountId: "cc",
        amount: 20_000,
        done: false,
      },
      {
        type: "transaction",
        section: "bills",
        accountId: "hdfc",
        targetAccountId: null,
        amount: 10_000,
        done: true,
      },
      {
        type: "transfer",
        section: "bills",
        accountId: "hdfc",
        targetAccountId: "sbi",
        amount: 15_000,
        done: false,
      },
      {
        type: "transaction",
        section: "budget",
        accountId: "sbi",
        targetAccountId: null,
        amount: 5_000,
        done: false,
      },
      {
        type: "transaction",
        section: "bills",
        accountId: "hdfc",
        targetAccountId: null,
        amount: null,
        done: false,
      },
    ]);
    expect(result).toEqual([
      {
        accountId: "hdfc",
        current: 100_000,
        bills: -20_000,
        transfers: -15_000,
        afterSettlement: 65_000,
        budget: 0,
        afterBudget: 65_000,
      },
      {
        accountId: "sbi",
        current: 50_000,
        bills: 0,
        transfers: 15_000,
        afterSettlement: 65_000,
        budget: -5_000,
        afterBudget: 60_000,
      },
      {
        accountId: "cc",
        current: 20_000,
        bills: -20_000,
        transfers: 0,
        afterSettlement: 0,
        budget: 0,
        afterBudget: 0,
      },
    ]);
  });

  it("forecasts budget lines even when one was marked paid before", () => {
    // Budget lines are plans: an old paid flag must not drop them from the
    // forecast, and they never count as bills.
    const [hdfc] = projectSettlement(accounts.slice(0, 1), [
      {
        type: "transaction",
        section: "budget",
        accountId: "hdfc",
        targetAccountId: null,
        amount: 7_000,
        done: true,
      },
    ]);
    expect(hdfc).toMatchObject({
      afterSettlement: 100_000,
      budget: -7_000,
      afterBudget: 93_000,
    });
  });
});

describe("settlementPart", () => {
  it("shows a transfer bill as its own step and keeps the budget apart", () => {
    expect(settlementPart({ section: "bills", type: "transfer" })).toBe(
      "transfer",
    );
    expect(settlementPart({ section: "bills", type: "bill_settlement" })).toBe(
      "bills",
    );
    expect(settlementPart({ section: "budget", type: "transfer" })).toBe(
      "budget",
    );
  });
});

describe("deposits", () => {
  it("knows which accounts mature", () => {
    expect(isDeposit("fixed_deposit")).toBe(true);
    expect(isDeposit("recurring_deposit")).toBe(true);
    expect(isDeposit("savings")).toBe(false);
    expect(isDeposit("loan")).toBe(false);
  });

  it("writes a maturity date with its year", () => {
    expect(formatDayWithYear("2027-03-15")).toBe("15 Mar 2027");
  });
});

describe("parseRate", () => {
  it("reads a yearly percentage into basis points", () => {
    expect(parseRate("7.25")).toBe(725);
    expect(parseRate("7%")).toBe(700);
    expect(parseRate(" 6.5 % ")).toBe(650);
  });

  it("refuses zero, junk and implausible rates", () => {
    expect(parseRate("0")).toBeNull();
    expect(parseRate("abc")).toBeNull();
    expect(parseRate("7.255")).toBeNull();
    expect(parseRate("51")).toBeNull();
  });
});

describe("projectMaturity", () => {
  const fd = {
    type: "fixed_deposit" as const,
    balance: 10_000_000,
    interestRate: 700,
    installment: null,
    startDate: "2025-01-01",
    maturityDate: "2026-01-01",
  };

  it("compounds a fixed deposit quarterly from its start date", () => {
    // ₹1,00,000 at 7% for a year: 1,00,000 × 1.0175⁴.
    expect(projectMaturity(fd, "2025-06-01")).toEqual({
      amount: 10_718_590,
      invested: 10_000_000,
      interest: 718_590,
      installments: null,
    });
  });

  it("grows a fixed deposit from today without a start date", () => {
    expect(
      projectMaturity(
        { ...fd, startDate: null, maturityDate: "2027-01-01" },
        "2026-01-01",
      )?.amount,
    ).toBe(10_718_590);
  });

  it("adds up every installment of a recurring deposit", () => {
    // ₹10,000 a month at 7% for two years, as a bank's RD calculator has it.
    const rd = {
      type: "recurring_deposit" as const,
      balance: 23_393_469,
      interestRate: 700,
      installment: 1_000_000,
      startDate: "2025-01-03",
      maturityDate: "2027-01-03",
    };
    expect(projectMaturity(rd, "2026-10-03")).toEqual({
      amount: 25_819_781,
      invested: 24_000_000,
      interest: 1_819_781,
      installments: { total: 24, paid: 22 },
    });
  });

  it("needs a recurring deposit's start date and installment", () => {
    const rd = {
      ...fd,
      type: "recurring_deposit" as const,
      installment: 1_000_000,
    };
    expect(
      projectMaturity({ ...rd, startDate: null }, "2025-06-01"),
    ).toBeNull();
    expect(
      projectMaturity({ ...rd, installment: null }, "2025-06-01"),
    ).toBeNull();
  });

  it("needs a rate and a date still ahead", () => {
    expect(
      projectMaturity({ ...fd, interestRate: null }, "2025-06-01"),
    ).toBeNull();
    expect(projectMaturity(fd, "2026-01-01")).toBeNull();
    expect(
      projectMaturity({ ...fd, type: "savings" }, "2025-06-01"),
    ).toBeNull();
  });
});

describe("loanRepayment", () => {
  it("measures what is repaid against the initial amount", () => {
    expect(loanRepayment({ balance: 750, loanAmount: 1000 })).toEqual({
      repaid: 250,
      percent: 25,
    });
    expect(loanRepayment({ balance: 1200, loanAmount: 1000 })?.repaid).toBe(0);
    expect(loanRepayment({ balance: 500, loanAmount: null })).toBeNull();
  });
});

describe("monthlyLoanInterest", () => {
  it("charges a twelfth of the yearly rate on what is owed", () => {
    // ₹25,00,000 at 8.5%: ₹17,708.33 a month.
    expect(
      monthlyLoanInterest({ balance: 250_000_000, interestRate: 850 }),
    ).toBe(1_770_833);
  });

  it("is nothing without a rate or a balance", () => {
    expect(
      monthlyLoanInterest({ balance: 1000, interestRate: null }),
    ).toBeNull();
    expect(monthlyLoanInterest({ balance: 0, interestRate: 850 })).toBeNull();
  });
});

describe("loanSchedule", () => {
  // ₹25,00,000 at 8.5% over 20 years: an EMI of ₹21,696.
  const loan = {
    balance: 250_000_000,
    interestRate: 850,
    installment: 2_169_600,
    dueDay: 5,
  };

  it("counts the EMIs left and splits the next one", () => {
    expect(loanSchedule(loan, "2026-10-03")).toEqual({
      endless: false,
      emisLeft: 240,
      nextEmi: "2026-10-05",
      lastEmiMonth: "2046-09",
      nextInterest: 1_770_833,
      nextPrincipal: 398_767,
      interestLeft: 270_677_716,
    });
  });

  it("moves to next month once this month's EMI day has passed", () => {
    expect(loanSchedule(loan, "2026-10-06")).toMatchObject({
      nextEmi: "2026-11-05",
      lastEmiMonth: "2046-10",
    });
    expect(loanSchedule({ ...loan, dueDay: 31 }, "2026-11-01")).toMatchObject({
      nextEmi: "2026-11-30",
    });
  });

  it("flags an EMI that never covers the interest", () => {
    expect(
      loanSchedule({ ...loan, installment: 1_000_000 }, "2026-10-03"),
    ).toEqual({ endless: true });
  });

  it("needs an EMI and something owed", () => {
    expect(
      loanSchedule({ ...loan, installment: null }, "2026-10-03"),
    ).toBeNull();
    expect(loanSchedule({ ...loan, balance: 0 }, "2026-10-03")).toBeNull();
  });
});
