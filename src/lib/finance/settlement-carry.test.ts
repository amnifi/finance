import { describe, expect, it } from "vitest";
import type { FinanceSettlementItem } from "@/lib/db/schema/finance";
import { carriedBills } from "./settlement-carry";

const item = (extra: Partial<FinanceSettlementItem>): FinanceSettlementItem =>
  ({
    id: "i",
    section: "bills",
    name: "House rent",
    type: "transaction",
    accountId: "bank",
    targetAccountId: null,
    categoryId: "rent",
    amount: 2360000,
    notes: null,
    recurringBillId: null,
    recordTransaction: true,
    countInTotal: true,
    repeats: true,
    ...extra,
  }) as FinanceSettlementItem;

describe("carriedBills", () => {
  it("carries a fixed payment with its amount and category", () => {
    expect(carriedBills([item({})], [])).toMatchObject([
      { name: "House rent", amount: 2360000, categoryId: "rent" },
    ]);
  });

  it("carries a card bill without its amount, so it starts at what the card owes", () => {
    const [line] = carriedBills(
      [
        item({
          name: "Card",
          type: "bill_settlement",
          targetAccountId: "card",
          categoryId: null,
          amount: 4073379,
        }),
      ],
      [],
    );
    expect(line.amount).toBeNull();
    expect(line.targetAccountId).toBe("card");
  });

  it("leaves budget lines to the budget and lines a recurring bill covers", () => {
    const lines = [
      item({ id: "b", section: "budget", name: "Food" }),
      item({ id: "r", recurringBillId: "rb1" }),
      item({ id: "s", name: "house rent " }),
    ];
    const recurring = [
      {
        id: "rb1",
        name: "Other",
        type: "transaction",
        accountId: "x",
        targetAccountId: null,
      },
    ];
    expect(carriedBills(lines, recurring)).toMatchObject([
      { name: "house rent " },
    ]);
    expect(
      carriedBills(lines, [
        {
          id: "rb2",
          name: "House Rent",
          type: "transaction",
          accountId: "bank",
          targetAccountId: null,
        },
      ]),
    ).toEqual([]);
  });

  it("leaves behind a line switched off from repeating, and keeps the rest", () => {
    const lines = [
      item({ id: "a", name: "Gift", repeats: false }),
      item({ id: "b", name: "House rent" }),
    ];
    expect(carriedBills(lines, []).map((l) => l.name)).toEqual(["House rent"]);
  });

  it("carries a duplicate line once", () => {
    expect(
      carriedBills([item({ id: "1" }), item({ id: "2" })], []),
    ).toHaveLength(1);
  });
});
