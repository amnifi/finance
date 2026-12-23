import { describe, expect, it } from "vitest";
import {
  linesToAdd,
  type TemplateLine,
  templateAmount,
} from "./settlement-templates";

const line = (over: Partial<TemplateLine>): TemplateLine => ({
  recurringBillId: null,
  section: "bills",
  name: "Rent",
  type: "transaction",
  accountId: "a1",
  targetAccountId: null,
  categoryId: null,
  amount: 100,
  notes: null,
  recordTransaction: true,
  countInTotal: true,
  sendLater: false,
  ...over,
});

describe("templateAmount", () => {
  const usual = new Map<string, number | null>([
    ["fixed", 500],
    ["varies", null],
  ]);

  it("keeps what a plain bill was planned at", () => {
    expect(templateAmount(line({ amount: 700 }), usual)).toBe(700);
    expect(
      templateAmount(line({ recurringBillId: "fixed", amount: 700 }), usual),
    ).toBe(700);
  });

  it("blanks a bill that varies", () => {
    expect(
      templateAmount(line({ recurringBillId: "varies", amount: 700 }), usual),
    ).toBeNull();
  });

  it("keeps only a card bill's usual amount", () => {
    const card = { type: "bill_settlement" as const, amount: 42000 };
    expect(templateAmount(line(card), usual)).toBeNull();
    expect(
      templateAmount(line({ ...card, recurringBillId: "fixed" }), usual),
    ).toBe(500);
  });
});

describe("linesToAdd", () => {
  it("skips a bill already on the cycle, by link or by what it is", () => {
    const linked = line({ recurringBillId: "r1", name: "Renamed" });
    const lookalike = line({ name: "Gym" });
    const fresh = line({ name: "Gym", accountId: "a2" });
    const existing = [
      line({ recurringBillId: "r1" }),
      line({ name: "Gym", amount: 999 }),
    ];
    expect(linesToAdd([linked, lookalike, fresh], existing)).toEqual([fresh]);
  });

  it("treats a card bill to either card on a shared limit as one", () => {
    const pool = new Map([
      ["mc", "mc"],
      ["rupay", "mc"],
    ]);
    const card = (target: string) =>
      line({ type: "bill_settlement", name: target, targetAccountId: target });
    const template = [card("mc"), card("rupay")];
    expect(linesToAdd(template, [card("rupay")], pool)).toEqual([]);
    expect(linesToAdd(template, [card("rupay")])).toHaveLength(1);
  });

  it("keeps one budget line per category and drops one without", () => {
    const budget = { section: "budget" as const };
    const food = line({ ...budget, categoryId: "food" });
    const fuel = line({ ...budget, categoryId: "fuel" });
    const gone = line({ ...budget, categoryId: null });
    const existing = [line({ ...budget, categoryId: "food", amount: 1 })];
    expect(linesToAdd([food, fuel, gone], existing)).toEqual([fuel]);
  });

  it("doesn't treat a bill and a budget line as the same", () => {
    const budget = line({ section: "budget", categoryId: "food" });
    expect(linesToAdd([budget], [line({ categoryId: "food" })])).toEqual([
      budget,
    ]);
  });
});
