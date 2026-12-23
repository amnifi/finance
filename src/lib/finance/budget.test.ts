import { describe, expect, it } from "vitest";
import {
  budgetPace,
  type CategoryNodeLike,
  compare,
  cycleTotals,
  dailySpend,
  directSpend,
  isEssential,
  type SpendRow,
  subtreeSpend,
  summarizeBudget,
  topLevelSpend,
} from "./budget";

const categories: CategoryNodeLike[] = [
  { id: "food", parentId: null, kind: "expense", essential: null },
  { id: "groceries", parentId: "food", kind: "expense", essential: true },
  { id: "delivery", parentId: "food", kind: "expense", essential: null },
  { id: "housing", parentId: null, kind: "expense", essential: true },
  { id: "rent", parentId: "housing", kind: "expense", essential: null },
  { id: "fun", parentId: null, kind: "expense", essential: null },
  { id: "salary", parentId: null, kind: "income", essential: null },
];

const out = (
  categoryId: string | null,
  amount: number,
  extra = {},
): SpendRow => ({
  categoryId,
  direction: "debit",
  amount,
  ...extra,
});
const inn = (categoryId: string | null, amount: number): SpendRow => ({
  categoryId,
  direction: "credit",
  amount,
});

describe("isEssential", () => {
  it("takes the nearest answer up the tree", () => {
    expect(isEssential(categories, "groceries")).toBe(true);
    expect(isEssential(categories, "rent")).toBe(true);
  });

  it("treats an unmarked tree and no category as a want", () => {
    expect(isEssential(categories, "delivery")).toBe(false);
    expect(isEssential(categories, "fun")).toBe(false);
    expect(isEssential(categories, null)).toBe(false);
  });
});

describe("cycleTotals", () => {
  it("nets refunds and splits needs from wants", () => {
    const totals = cycleTotals(
      [
        inn("salary", 100_000),
        out("rent", 30_000),
        out("groceries", 8_000),
        out("delivery", 5_000),
        inn("delivery", 1_000),
        out(null, 2_000),
      ],
      categories,
    );
    expect(totals).toEqual({
      income: 100_000,
      spending: 44_000,
      saved: 56_000,
      savingsRate: 0.56,
      needs: 38_000,
      wants: 6_000,
    });
  });

  it("counts uncategorised money in as income and has no rate without it", () => {
    expect(cycleTotals([inn(null, 500)], categories).income).toBe(500);
    expect(cycleTotals([out("fun", 10)], categories).savingsRate).toBeNull();
  });
});

describe("category spending", () => {
  const rows = [
    out("groceries", 800),
    out("delivery", 300),
    out("food", 100),
    out(null, 50),
  ];

  it("rolls subcategories into their parent", () => {
    const direct = directSpend(rows, categories);
    expect(subtreeSpend(direct, categories, "food")).toBe(1_200);
    expect(subtreeSpend(direct, categories, "delivery")).toBe(300);
  });

  it("totals by top-level category, uncategorised as null", () => {
    expect(topLevelSpend(directSpend(rows, categories), categories)).toEqual([
      { categoryId: "food", amount: 1_200 },
      { categoryId: null, amount: 50 },
    ]);
  });
});

describe("budgetPace", () => {
  it("flags spending that runs ahead of the cycle", () => {
    expect(budgetPace(1_000, 500, 0.5)).toBe("ok");
    expect(budgetPace(1_000, 650, 0.5)).toBe("ahead");
    expect(budgetPace(1_000, 1_001, 0.9)).toBe("over");
    expect(budgetPace(0, 10, 0.5)).toBe("unplanned");
  });
});

describe("summarizeBudget", () => {
  const progress = { elapsed: 0.5, daysLeft: 10 };

  it("counts a nested line inside its parent's plan once", () => {
    const summary = summarizeBudget(
      [
        { id: "a", categoryId: "food", amount: 10_000 },
        { id: "b", categoryId: "delivery", amount: 2_000 },
      ],
      [out("groceries", 3_000), out("delivery", 2_500)],
      categories,
      progress,
    );
    expect(summary.planned).toBe(10_000);
    expect(summary.spentInBudget).toBe(5_500);
    expect(summary.lines.find((l) => l.id === "b")).toMatchObject({
      spent: 2_500,
      left: -500,
      pace: "over",
    });
    expect(summary.left).toBe(4_500);
    expect(summary.perDay).toBe(450);
  });

  it("takes unplanned day-to-day spending off what is left, but not bills", () => {
    const summary = summarizeBudget(
      [{ id: "a", categoryId: "food", amount: 10_000 }],
      [
        out("fun", 1_000),
        out(null, 500),
        out("rent", 30_000, { settlement: true }),
      ],
      categories,
      progress,
    );
    expect(summary.unbudgeted).toBe(1_500);
    expect(summary.left).toBe(8_500);
  });

  it("never goes below zero", () => {
    const summary = summarizeBudget(
      [{ id: "a", categoryId: "fun", amount: 100 }],
      [out("fun", 500)],
      categories,
      progress,
    );
    expect(summary.left).toBe(0);
    expect(summary.perDay).toBe(0);
  });
});

describe("compare", () => {
  it("compares with the last cycle and the last three's average", () => {
    expect(compare(120, [80, 90, 100, 100])).toEqual({
      current: 120,
      previous: 100,
      average: 97,
      change: 0.19999999999999996,
    });
    expect(compare(5, [])).toEqual({
      current: 5,
      previous: null,
      average: null,
      change: null,
    });
  });
});

describe("dailySpend", () => {
  it("totals each day's spending, refunds off, bills and income left out", () => {
    const rows = [
      { ...out("groceries", 300), day: "2026-09-01" },
      { ...out("fun", 200), day: "2026-09-01" },
      { ...inn("delivery", 50), day: "2026-09-02" },
      { ...out("delivery", 150), day: "2026-09-02" },
      { ...inn("salary", 9000), day: "2026-09-02" },
      { ...out("rent", 5000, { settlement: true }), day: "2026-09-03" },
      { ...out("fun", 99), day: "2026-08-31" },
    ];
    expect(
      dailySpend(rows, categories, ["2026-09-01", "2026-09-02", "2026-09-03"]),
    ).toEqual([500, 100, 0]);
  });
});
