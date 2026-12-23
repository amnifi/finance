import { describe, expect, it } from "vitest";
import {
  accountChoices,
  applyPaste,
  type BatchCells,
  carryOver,
  cellsFromTransaction,
  editedScopeShape,
  emptyCells,
  headerTargets,
  isBlankRow,
  parseClipboard,
  resolveRow,
  sameCells,
  sameCharge,
  savedRupees,
} from "./batch";
import { effectiveScope } from "./scope";

const accounts = [
  { id: "hdfc", name: "HDFC Savings", last4: "1234", type: "savings" as const },
  { id: "sbi", name: "SBI Savings", last4: null, type: "savings" as const },
  {
    id: "icici",
    name: "ICICI Card",
    last4: "4321",
    type: "credit_card" as const,
  },
];
const categories = [
  { id: "food", parentId: null, kind: "expense" as const, name: "Food" },
  { id: "groc", parentId: "food", kind: "expense" as const, name: "Groceries" },
  { id: "home", parentId: null, kind: "expense" as const, name: "Home" },
  {
    id: "home-other",
    parentId: "home",
    kind: "expense" as const,
    name: "Other",
  },
  {
    id: "food-other",
    parentId: "food",
    kind: "expense" as const,
    name: "Other",
  },
];

describe("parseClipboard", () => {
  it("splits a spreadsheet copy into rows and cells", () => {
    expect(parseClipboard("a\tb\r\nc\td\r\n")).toEqual([
      ["a", "b"],
      ["c", "d"],
    ]);
  });

  it("keeps a quoted cell's tabs, newlines and quotes", () => {
    expect(parseClipboard('"x\ty"\t"say ""hi"""\n"two\nlines"\tz')).toEqual([
      ["x\ty", 'say "hi"'],
      ["two\nlines", "z"],
    ]);
  });
});

describe("headerTargets", () => {
  it("reads a bank statement's headings", () => {
    expect(
      headerTargets(["Date", "Narration", "Withdrawal Amt.", "Deposit Amt."]),
    ).toEqual(["date", "description", "debitAmount", "creditAmount"]);
  });

  it("is null for a row of data", () => {
    expect(headerTargets(["15/09/2026", "Milk", "60"])).toBeNull();
  });
});

describe("applyPaste", () => {
  const start = [emptyCells({ date: "01/09/2026", account: "HDFC" })];

  it("lands a block at the focused cell and adds rows below", () => {
    const rows = applyPaste(start, 0, "description", [
      ["Milk", "SBI", "out", "", "60"],
      ["Salary", "SBI", "in", "", "50,000"],
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({
      date: "01/09/2026",
      description: "Milk",
      account: "SBI",
      kind: "out",
      amount: "60",
    });
    // The added row carries the date over from the row above.
    expect(rows[1]).toMatchObject({
      date: "01/09/2026",
      description: "Salary",
      kind: "in",
      amount: "50,000",
    });
  });

  it("maps columns by heading and splits debit and credit columns", () => {
    const rows = applyPaste([emptyCells()], 0, "date", [
      ["Date", "Narration", "Debit", "Credit"],
      ["02/09/2026", "UPI rent", "20000", ""],
      ["03/09/2026", "Refund", "", "450.50"],
    ]);
    expect(rows[0]).toMatchObject({
      date: "02/09/2026",
      description: "UPI rent",
      amount: "20000",
      kind: "out",
    });
    expect(rows[1]).toMatchObject({ amount: "450.50", kind: "in" });
  });

  it("reads a minus sign as money out", () => {
    const rows = applyPaste([emptyCells({ kind: "in" })], 0, "amount", [
      ["-1,200"],
    ]);
    expect(rows[0]).toMatchObject({ amount: "1,200", kind: "out" });
  });

  it("drops cells past the last column", () => {
    const rows = applyPaste([emptyCells()], 0, "notes", [["note", "extra"]]);
    expect(rows[0].notes).toBe("note");
  });
});

describe("resolveRow", () => {
  const row = (extra: Partial<BatchCells>): BatchCells =>
    emptyCells({
      date: "15/09/2026",
      description: "Milk",
      account: "hdfc",
      amount: "60.5",
      ...extra,
    });

  it("reads names into ids and text into values", () => {
    expect(
      resolveRow(row({ category: "groc" }), accounts, categories, 2026),
    ).toEqual({
      ok: true,
      row: {
        date: "2026-09-15",
        type: "transaction",
        description: "Milk",
        accountId: "hdfc",
        settledAccountId: null,
        direction: "debit",
        amount: 6050,
        currency: "INR",
        categoryId: "groc",
        counterparty: null,
        notes: null,
      },
    });
  });

  it("reads a currency code or symbol, and rejects anything else", () => {
    const usd = resolveRow(row({ currency: "$" }), accounts, categories, 2026);
    expect(usd.ok && usd.row.currency).toBe("USD");
    const blank = resolveRow(
      row({ currency: " " }),
      accounts,
      categories,
      2026,
    );
    expect(blank.ok && blank.row.currency).toBe("INR");
    const bad = resolveRow(
      row({ currency: "dollars" }),
      accounts,
      categories,
      2026,
    );
    expect(!bad.ok && bad.errors.currency).toBe("Not a currency");
  });

  it("tells same-named categories apart by their path", () => {
    const result = resolveRow(
      row({ category: "Home / Other" }),
      accounts,
      categories,
      2026,
    );
    expect(result.ok && result.row.categoryId).toBe("home-other");
    const ambiguous = resolveRow(
      row({ category: "Other" }),
      accounts,
      categories,
      2026,
    );
    expect(ambiguous).toEqual({
      ok: false,
      errors: { category: "No such category" },
    });
  });

  it("reads a card bill and a transfer with their second account", () => {
    const bill = resolveRow(
      row({ description: "", kind: "Card bill", to: "4321" }),
      accounts,
      categories,
      2026,
    );
    expect(bill.ok && bill.row).toMatchObject({
      type: "bill_settlement",
      description: "Credit card bill",
      accountId: "hdfc",
      settledAccountId: "icici",
      direction: "debit",
    });
    const transfer = resolveRow(
      row({ kind: "transfer", to: "sbi" }),
      accounts,
      categories,
      2026,
    );
    expect(transfer.ok && transfer.row).toMatchObject({
      type: "transfer",
      settledAccountId: "sbi",
    });
    const filed = resolveRow(
      row({ kind: "transfer", to: "sbi", category: "groc" }),
      accounts,
      categories,
      2026,
    );
    expect(filed.ok && filed.row.categoryId).toBe("groc");
  });

  it("refuses a bill to a bank, a transfer to a card, or a missing target", () => {
    const errorsOf = (extra: Partial<BatchCells>) => {
      const result = resolveRow(row(extra), accounts, categories, 2026);
      return result.ok ? null : result.errors;
    };
    expect(errorsOf({ kind: "bill", to: "sbi" })?.to).toMatch(/credit card/);
    expect(errorsOf({ kind: "transfer", to: "icici" })?.to).toMatch(
      /bill settlement/,
    );
    expect(errorsOf({ kind: "transfer" })?.to).toBe("Choose where to");
    expect(errorsOf({ kind: "bill", to: "icici", category: "groc" })).toEqual({
      category: "Not for a card bill",
    });
  });

  it("names every cell it can't read", () => {
    const result = resolveRow(
      emptyCells({ date: "31/09/2026", account: "axis", amount: "abc" }),
      accounts,
      categories,
      2026,
    );
    expect(result.ok).toBe(false);
    expect(!result.ok && Object.keys(result.errors).sort()).toEqual([
      "account",
      "amount",
      "date",
      "description",
    ]);
  });
});

describe("isBlankRow", () => {
  it("ignores the carried-over cells", () => {
    expect(isBlankRow(carryOver(row()))).toBe(true);
    expect(isBlankRow(emptyCells({ amount: "5" }))).toBe(false);
  });

  function row() {
    return emptyCells({ date: "1/9", account: "hdfc", description: "x" });
  }
});

describe("cellsFromTransaction", () => {
  const saved = {
    type: "transaction" as const,
    direction: "debit" as const,
    // 18:30 UTC is midnight on the 13th in India.
    occurredAt: new Date("2026-03-12T18:30:00Z"),
    description: "Big Bazaar",
    accountId: "hdfc",
    settledAccountId: null,
    amount: 123450,
    currency: "INR",
    originalAmount: null,
    originalCurrency: null,
    categoryId: "groc",
    counterparty: "BIGBAZAAR@upi",
    notes: null,
  };

  it("shows a saved row as the text a person would type", () => {
    expect(cellsFromTransaction(saved, accounts, categories)).toEqual({
      date: "13/03/2026",
      description: "Big Bazaar",
      account: "HDFC Savings ··1234",
      kind: "out",
      to: "",
      amount: "1234.50",
      currency: "INR",
      category: "Food / Groceries",
      counterparty: "BIGBAZAAR@upi",
      notes: "",
    });
  });

  it("reads back to the values it came from", () => {
    const cells = cellsFromTransaction(saved, accounts, categories);
    const result = resolveRow(cells, accounts, categories, 2026);
    expect(result).toEqual({
      ok: true,
      row: {
        date: "2026-03-13",
        type: "transaction",
        description: "Big Bazaar",
        accountId: "hdfc",
        settledAccountId: null,
        direction: "debit",
        amount: 123450,
        currency: "INR",
        categoryId: "groc",
        counterparty: "BIGBAZAAR@upi",
        notes: null,
      },
    });
  });

  it("shows a converted row in the currency it was typed in", () => {
    const cells = cellsFromTransaction(
      { ...saved, originalAmount: 1299, originalCurrency: "USD" },
      accounts,
      categories,
    );
    expect(cells).toMatchObject({ amount: "12.99", currency: "USD" });
  });

  it("names the card a bill paid, and drops a category it can't have", () => {
    const cells = cellsFromTransaction(
      {
        ...saved,
        type: "bill_settlement",
        description: "Credit card bill",
        settledAccountId: "icici",
      },
      accounts,
      categories,
    );
    expect(cells.kind).toBe("bill");
    expect(cells.to).toBe("ICICI Card ··4321");
    expect(cells.category).toBe("");
    expect(resolveRow(cells, accounts, categories, 2026).ok).toBe(true);
  });

  it("keeps the category a transfer was filed under", () => {
    const cells = cellsFromTransaction(
      {
        ...saved,
        type: "transfer",
        description: "Loan",
        settledAccountId: "icici",
      },
      accounts,
      categories,
    );
    expect(cells.kind).toBe("transfer");
    expect(cells.category).not.toBe("");
    expect(cells.category).toBe(
      cellsFromTransaction(saved, accounts, categories).category,
    );
  });

  it("leaves a missing account blank rather than guessing", () => {
    const cells = cellsFromTransaction(
      { ...saved, accountId: null },
      accounts,
      categories,
    );
    expect(cells.account).toBe("");
  });

  it("compares rows cell by cell", () => {
    const cells = cellsFromTransaction(saved, accounts, categories);
    expect(sameCells(cells, { ...cells })).toBe(true);
    expect(sameCells(cells, { ...cells, notes: "x" })).toBe(false);
  });
});

describe("sameCharge", () => {
  const rupees = {
    amount: 124964,
    currency: "INR",
    originalAmount: null,
    originalCurrency: null,
  };
  const usd = { amount: 1299, currency: "USD" };

  it("matches the same rupees", () => {
    expect(
      sameCharge(rupees, 124964, { amount: 124964, currency: "INR" }),
    ).toBe(true);
  });

  it("matches an email import still in its own currency", () => {
    const imported = { ...rupees, amount: 1299, currency: "USD" };
    expect(sameCharge(imported, 124964, usd)).toBe(true);
  });

  it("matches a row converted at another rate by what was typed", () => {
    const converted = {
      amount: 125000,
      currency: "INR",
      originalAmount: 1299,
      originalCurrency: "USD",
    };
    expect(sameCharge(converted, 124964, usd)).toBe(true);
  });

  it("does not take dollars for rupees", () => {
    const imported = { ...rupees, amount: 1299, currency: "USD" };
    expect(sameCharge(imported, 1299, { amount: 1299, currency: "INR" })).toBe(
      false,
    );
  });
});

describe("accountChoices", () => {
  const account = {
    last4: null,
    institutionId: null,
    currency: "INR",
    creditLimit: null,
    limitGroupId: null,
    dueDay: null,
  };

  it("offers cards on one statement with what the bill owes", () => {
    const choices = accountChoices(
      [
        {
          ...account,
          id: "a",
          name: "A",
          type: "credit_card",
          balance: -5_145_893,
          limitGroupId: "g",
          dueDay: 7,
        },
        {
          ...account,
          id: "b",
          name: "B",
          type: "credit_card",
          balance: 5_275_493,
          limitGroupId: "g",
        },
        { ...account, id: "c", name: "C", type: "savings", balance: 500 },
      ],
      [],
    );
    expect(choices.map((c) => c.balance)).toEqual([129_600, 129_600, 500]);
  });
});

describe("savedRupees", () => {
  const cells = emptyCells({
    date: "04/11/2026",
    description: "Claude",
    amount: "118",
    currency: "USD",
  });
  const converted = {
    amount: 1116752,
    currency: "INR",
    originalAmount: 11800,
    originalCurrency: "USD",
  };

  it("is what a converted row is recorded as", () => {
    expect(savedRupees(cells, cells, converted)).toBe(1116752);
  });

  it("stays while something other than the charge is edited", () => {
    expect(savedRupees({ ...cells, notes: "Plan" }, cells, converted)).toBe(
      1116752,
    );
  });

  it("goes once the amount, currency or day changes", () => {
    for (const change of [
      { amount: "120" },
      { currency: "EUR" },
      { date: "05/11/2026" },
    ]) {
      expect(savedRupees({ ...cells, ...change }, cells, converted)).toBeNull();
    }
  });

  it("is nothing for a rupee row or one not converted yet", () => {
    const plain = { originalAmount: null, originalCurrency: null };
    expect(
      savedRupees(cells, cells, { ...plain, amount: 11800, currency: "INR" }),
    ).toBeNull();
    expect(
      savedRupees(cells, cells, { ...plain, amount: 11800, currency: "USD" }),
    ).toBeNull();
  });
});

describe("editedScopeShape", () => {
  const cells = (over: Partial<BatchCells>) => emptyCells(over);
  const family = { familyId: "fam", familyDefault: "ask" as const };

  it("reads the account and kind as edited", () => {
    expect(
      editedScopeShape(
        cells({ account: "SBI Savings", kind: "out" }),
        accounts,
      ),
    ).toEqual({ accountId: "sbi", type: "transaction", direction: "debit" });
    expect(
      editedScopeShape(cells({ account: "HDFC", kind: "in" }), accounts),
    ).toMatchObject({ type: "transaction", direction: "credit" });
    expect(
      editedScopeShape(cells({ account: "HDFC", kind: "bill" }), accounts),
    ).toMatchObject({ type: "bill_settlement" });
    expect(editedScopeShape(cells({ kind: "nonsense" }), accounts)).toBeNull();
  });

  it("decides the prompt from the edited account, not the saved one", () => {
    const asked = (accountId: string | null, accountDefault: "family" | null) =>
      effectiveScope({
        ...family,
        accountDefault,
        row: { accountId, type: "transaction", direction: "debit" } as never,
      }).kind;
    // Saved on HDFC (no default: asks); edited to SBI, which defaults to
    // Family, so nothing is asked and no stale choice is needed.
    const edited = editedScopeShape(
      cells({ account: "SBI Savings", kind: "out" }),
      accounts,
    );
    expect(asked("hdfc", null)).toBe("needs_choice");
    expect(asked(edited?.accountId ?? null, "family")).toBe("family");
    // And the reverse: saved on an account with a default, edited to one
    // without, so the picker must show.
    expect(asked(edited?.accountId ?? null, null)).toBe("needs_choice");
    // A row edited to money in never asks.
    const income = editedScopeShape(
      cells({ account: "HDFC", kind: "in" }),
      accounts,
    );
    expect(
      effectiveScope({
        ...family,
        accountDefault: null,
        row: { type: "transaction", direction: income?.direction ?? "debit" },
      }).kind,
    ).toBe("personal");
  });
});
