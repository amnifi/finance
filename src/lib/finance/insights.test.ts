import { describe, expect, it } from "vitest";
import {
  chargedSince,
  detectRecurring,
  type MerchantRow,
  smallSpendLeaks,
  spendingPace,
  topMerchants,
} from "./insights";

let id = 0;
const row = (
  day: string,
  amount: number,
  counterparty: string | null,
  description = "x",
): MerchantRow => ({
  id: `t${id++}`,
  day,
  amount,
  counterparty,
  description,
  categoryId: null,
});

describe("detectRecurring", () => {
  const netflix = ["2026-06-05", "2026-07-05", "2026-08-05", "2026-09-05"].map(
    (day) => row(day, 649_00, "NETFLIX@HDFC"),
  );

  it("finds a monthly payment and its yearly cost", () => {
    const [found] = detectRecurring(netflix, "2026-09-20");
    expect(found).toMatchObject({
      key: "netflix",
      cadence: "monthly",
      amount: 649_00,
      yearlyCost: 7_788_00,
      count: 4,
      nextDay: "2026-10-05",
    });
  });

  it("ignores a stopped payment, a one-off and an irregular amount", () => {
    expect(detectRecurring(netflix, "2027-01-01")).toEqual([]);
    expect(detectRecurring(netflix.slice(0, 2), "2026-07-10")).toEqual([]);
    const shop = [
      row("2026-06-01", 100_00, "shop"),
      row("2026-07-01", 900_00, "shop"),
      row("2026-08-01", 2_500_00, "shop"),
    ];
    expect(detectRecurring(shop, "2026-08-10")).toEqual([]);
  });

  it("allows a yearly renewal with two payments", () => {
    const yearly = [
      row("2025-09-01", 1_499_00, "Amazon Prime"),
      row("2026-09-01", 1_499_00, "Amazon Prime"),
    ];
    expect(detectRecurring(yearly, "2026-09-10")[0]).toMatchObject({
      cadence: "yearly",
      yearlyCost: 1_499_00,
    });
  });
});

describe("smallSpendLeaks", () => {
  it("adds up small spends and names the repeat merchants", () => {
    const rows = [
      row("2026-09-01", 120_00, "swiggy"),
      row("2026-09-02", 180_00, "swiggy"),
      row("2026-09-03", 90_00, "swiggy"),
      row("2026-09-03", 50_00, "chai stall"),
      row("2026-09-04", 5_000_00, "swiggy"),
    ];
    const leaks = smallSpendLeaks(rows, 300_00);
    expect(leaks.total).toBe(440_00);
    expect(leaks.count).toBe(4);
    expect(leaks.merchants).toEqual([
      expect.objectContaining({ key: "swiggy", count: 3, total: 390_00 }),
    ]);
  });
});

describe("merchants", () => {
  it("ranks merchants by total and finds a charge after cancelling", () => {
    const rows = [
      row("2026-09-01", 100, "alpha"),
      row("2026-09-02", 300, "beta"),
      row("2026-09-10", 50, "alpha"),
    ];
    expect(topMerchants(rows).map((m) => m.key)).toEqual(["beta", "alpha"]);
    expect(chargedSince(rows, "alpha", "2026-09-05")?.day).toBe("2026-09-10");
    expect(chargedSince(rows, "alpha", "2026-09-11")).toBeNull();
  });
});

it("tracks running net spending through quiet days, income and refunds", () => {
  const day = 86400000;
  expect(
    spendingPace(
      [
        { at: 1, categoryId: "food", direction: "debit", amount: 800 },
        { at: day, categoryId: null, direction: "credit", amount: 9000 },
        { at: 2 * day, categoryId: "food", direction: "credit", amount: 200 },
      ],
      [{ id: "food", kind: "expense", parentId: null }],
      new Date(0),
      4,
    ),
  ).toEqual([800, 800, 600, 600]);
});
