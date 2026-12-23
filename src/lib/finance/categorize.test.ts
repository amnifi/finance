import { describe, expect, it } from "vitest";
import {
  feeCategory,
  historyIndex,
  isFee,
  merchantKey,
  suggestCategory,
  transactionKey,
} from "./categorize";

const categories = [
  { id: "food", name: "Food delivery", kind: "expense" as const },
  { id: "cc", name: "Credit card charges", kind: "expense" as const },
  { id: "bank", name: "Bank charges", kind: "expense" as const },
  { id: "salary", name: "Base pay", kind: "income" as const },
];

describe("merchantKey", () => {
  it("reduces the same merchant's payments to one key", () => {
    expect(merchantKey("UPI/SWIGGY@ICICI/Ref 552100991")).toBe("swiggy");
    expect(merchantKey("swiggy@axisbank")).toBe("swiggy");
    expect(merchantKey("POS 4402XXXX1234 AMAZON PAY INDIA PVT LTD")).toBe(
      "amazon",
    );
    expect(merchantKey("Netflix Entertainment Services")).toBe(
      "netflix entertainment",
    );
  });

  it("is null when only noise is left", () => {
    expect(merchantKey("UPI 1234567")).toBeNull();
    expect(merchantKey("")).toBeNull();
    expect(merchantKey(null)).toBeNull();
  });

  it("prefers the payee over the description", () => {
    expect(
      transactionKey({ counterparty: "zomato@hdfc", description: "Dinner" }),
    ).toBe("zomato");
    expect(transactionKey({ counterparty: null, description: "Dinner" })).toBe(
      "dinner",
    );
  });
});

describe("fees", () => {
  it("recognises card and bank charges", () => {
    expect(isFee("LATE PAYMENT FEE")).toBe(true);
    expect(isFee("GST on Annual Fee")).toBe(true);
    expect(isFee("Finance charges")).toBe(true);
    expect(isFee("Non-maintenance charges Q2")).toBe(true);
    expect(isFee("Swiggy order")).toBe(false);
  });

  it("files a card's fee and a bank's fee apart", () => {
    expect(feeCategory(categories, "credit_card")).toBe("cc");
    expect(feeCategory(categories, "savings")).toBe("bank");
    expect(feeCategory([], "savings")).toBeNull();
  });
});

describe("historyIndex", () => {
  it("learns a merchant's usual category when one clearly leads", () => {
    const index = historyIndex([
      { counterparty: "swiggy@icici", description: "x", categoryId: "food" },
      { counterparty: "swiggy@axis", description: "y", categoryId: "food" },
      { counterparty: "swiggy@axis", description: "z", categoryId: "fun" },
      { counterparty: "uber", description: "a", categoryId: "travel" },
    ]);
    expect(index.get("swiggy")).toBe("food");
    // One transaction is not a pattern.
    expect(index.has("uber")).toBe(false);
  });
});

describe("suggestCategory", () => {
  const context = {
    rules: new Map([
      ["swiggy", "food"],
      ["acme", "salary"],
    ]),
    history: new Map([["zomato", "food"]]),
    categories,
  };
  const row = (
    counterparty: string | null,
    description: string,
    direction: "debit" | "credit" = "debit",
  ) => ({
    counterparty,
    description,
    direction,
    accountType: "savings" as const,
  });

  it("uses a rule, then a fee, then history", () => {
    expect(suggestCategory(row("swiggy@icici", "Order"), context)).toEqual({
      categoryId: "food",
      source: "rule",
    });
    expect(suggestCategory(row(null, "Late payment fee"), context)).toEqual({
      categoryId: "bank",
      source: "fee",
    });
    expect(suggestCategory(row("zomato@hdfc", "Order"), context)).toEqual({
      categoryId: "food",
      source: "history",
    });
    expect(suggestCategory(row("unknown shop", "x"), context)).toBeNull();
  });

  it("files a refund under the merchant's expense category", () => {
    expect(
      suggestCategory(row("swiggy@icici", "Refund", "credit"), context)
        ?.categoryId,
    ).toBe("food");
  });

  it("never files money out as income", () => {
    expect(suggestCategory(row("acme", "Payroll"), context)).toBeNull();
    expect(
      suggestCategory(row("acme", "Payroll", "credit"), context)?.categoryId,
    ).toBe("salary");
  });
});
