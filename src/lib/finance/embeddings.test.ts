import { describe, expect, it } from "vitest";
import {
  categoryText,
  contentHash,
  type Neighbour,
  pairKey,
  searchHits,
  settlementItemText,
  subscriptionText,
  transactionText,
  voteCategory,
} from "./embeddings";

const categories = [
  { id: "food", kind: "expense" as const },
  { id: "travel", kind: "expense" as const },
  { id: "salary", kind: "income" as const },
];

const near = (
  categoryId: string,
  similarity: number,
  source: Neighbour["source"] = "transaction",
): Neighbour => ({ categoryId, similarity, source });

describe("transactionText", () => {
  it("drops reference numbers and says which way the money went", () => {
    expect(
      transactionText({
        direction: "debit",
        counterparty: "swiggy@icici",
        description: "UPI/SWIGGY/Ref 552190331",
        notes: null,
      }),
    ).toBe("Money out\nPayee: swiggy@icici\nDescription: UPI/SWIGGY/Ref");
  });

  it("leaves out empty parts", () => {
    expect(
      transactionText({
        direction: "credit",
        counterparty: "  ",
        description: "Salary",
        notes: "October",
      }),
    ).toBe("Money in\nDescription: Salary\nNotes: October");
  });
});

describe("other sources", () => {
  it("names a category by its path and kind", () => {
    expect(categoryText(["Food", "Groceries"], "expense")).toBe(
      "Expense category: Food > Groceries",
    );
  });

  it("tells a budget line from a bill", () => {
    expect(
      settlementItemText({ section: "budget", name: "Groceries", notes: null }),
    ).toBe("Budget: Groceries");
    expect(
      settlementItemText({ section: "bills", name: "Rent", notes: "Flat 4B" }),
    ).toBe("Monthly bill: Rent\nNotes: Flat 4B");
  });

  it("adds the merchant key only when it says something new", () => {
    expect(subscriptionText("Netflix", "netflix")).toBe("Payee: Netflix");
    expect(subscriptionText("NETFLIX.COM", "netflix")).toBe(
      "Payee: NETFLIX.COM (netflix)",
    );
  });

  it("hashes the same text the same way", () => {
    expect(contentHash("a")).toBe(contentHash("a"));
    expect(contentHash("a")).not.toBe(contentHash("b"));
  });
});

describe("voteCategory", () => {
  it("files by close neighbours that agree", () => {
    expect(
      voteCategory(
        [near("food", 0.93), near("food", 0.88), near("travel", 0.81)],
        "debit",
        categories,
      ),
    ).toBe("food");
  });

  it("wants more than one voice", () => {
    expect(voteCategory([near("food", 0.97)], "debit", categories)).toBeNull();
  });

  it("lets a near-identical rule speak alone", () => {
    expect(
      voteCategory([near("food", 0.95, "category_rule")], "debit", categories),
    ).toBe("food");
    expect(
      voteCategory([near("food", 0.85, "category_rule")], "debit", categories),
    ).toBeNull();
  });

  it("ignores distant neighbours", () => {
    expect(
      voteCategory([near("food", 0.6), near("food", 0.7)], "debit", categories),
    ).toBeNull();
  });

  it("gives up when neighbours split", () => {
    expect(
      voteCategory(
        [
          near("food", 0.9),
          near("food", 0.9),
          near("travel", 0.9),
          near("travel", 0.9),
        ],
        "debit",
        categories,
      ),
    ).toBeNull();
  });

  it("never files money out as income", () => {
    expect(
      voteCategory(
        [near("salary", 0.95), near("salary", 0.95)],
        "debit",
        categories,
      ),
    ).toBeNull();
    expect(
      voteCategory(
        [near("salary", 0.95), near("salary", 0.95)],
        "credit",
        categories,
      ),
    ).toBe("salary");
  });

  it("skips categories that no longer exist", () => {
    expect(
      voteCategory(
        [near("gone", 0.95), near("gone", 0.95)],
        "debit",
        categories,
      ),
    ).toBeNull();
  });
});

describe("searchHits", () => {
  it("keeps matches near the best one", () => {
    const rows = [
      { id: "a", similarity: 0.62 },
      { id: "b", similarity: 0.58 },
      { id: "c", similarity: 0.5 },
    ];
    expect(searchHits(rows).map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("keeps nothing when even the best is far", () => {
    expect(searchHits([{ id: "a", similarity: 0.2 }])).toEqual([]);
  });
});

it("keys a pair the same either way round", () => {
  expect(pairKey("b", "a")).toBe(pairKey("a", "b"));
});
