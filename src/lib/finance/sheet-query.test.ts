import { describe, expect, it } from "vitest";
import {
  amountBounds,
  amountFilterText,
  DEFAULT_SORT,
  kindFilter,
  kindOf,
  nextSort,
  pageWindow,
  parseAmountFilter,
  parseSort,
  sheetHref,
} from "./sheet-query";

describe("parseSort", () => {
  it("defaults to date, newest first", () => {
    expect(parseSort(undefined, undefined)).toEqual(DEFAULT_SORT);
    expect(parseSort("nonsense", "asc")).toEqual(DEFAULT_SORT);
  });

  it("reads a known column and direction", () => {
    expect(parseSort("amount", "asc")).toEqual({ sort: "amount", dir: "asc" });
    expect(parseSort("payee", "asc")).toEqual(DEFAULT_SORT);
    expect(parseSort("counterparty", "sideways")).toEqual({
      sort: "counterparty",
      dir: "desc",
    });
  });
});

describe("nextSort", () => {
  it("flips the column already sorted", () => {
    expect(nextSort(DEFAULT_SORT, "date")).toEqual({
      sort: "date",
      dir: "asc",
    });
  });

  it("starts text A to Z, and amounts largest first", () => {
    expect(nextSort(DEFAULT_SORT, "description")).toEqual({
      sort: "description",
      dir: "asc",
    });
    expect(nextSort(DEFAULT_SORT, "amount")).toEqual({
      sort: "amount",
      dir: "desc",
    });
  });
});

describe("parseAmountFilter", () => {
  it("reads an exact amount", () => {
    expect(parseAmountFilter("500")).toEqual({ min: 50000, max: 50000 });
    expect(parseAmountFilter("₹1,200.50")).toEqual({
      min: 120050,
      max: 120050,
    });
  });

  it("reads comparisons", () => {
    expect(parseAmountFilter(">500")).toEqual({ min: 50001 });
    expect(parseAmountFilter(">= 500")).toEqual({ min: 50000 });
    expect(parseAmountFilter("<500")).toEqual({ max: 49999 });
    expect(parseAmountFilter("<=500")).toEqual({ max: 50000 });
  });

  it("reads a range either way round", () => {
    expect(parseAmountFilter("100-500")).toEqual({ min: 10000, max: 50000 });
    expect(parseAmountFilter("500..100")).toEqual({ min: 10000, max: 50000 });
  });

  it("ignores what it can't read", () => {
    expect(parseAmountFilter("")).toBeNull();
    expect(parseAmountFilter(undefined)).toBeNull();
    expect(parseAmountFilter("lots")).toBeNull();
    expect(parseAmountFilter("-5")).toBeNull();
    expect(parseAmountFilter(">100-500")).toBeNull();
    expect(parseAmountFilter("<0")).toBeNull();
  });
});

describe("kind filters", () => {
  it("round-trips each kind", () => {
    for (const kind of ["out", "in", "transfer", "bill"] as const) {
      const { type, direction } = kindFilter(kind);
      expect(kindOf(type, direction)).toBe(kind);
    }
  });

  it("reads a lone direction or bare type as no kind", () => {
    expect(kindOf(undefined, "debit")).toBeUndefined();
    expect(kindOf("transaction", undefined)).toBeUndefined();
  });
});

describe("sheetHref", () => {
  it("is the bare path for the default view", () => {
    expect(sheetHref("/t", {}, DEFAULT_SORT)).toBe("/t");
    expect(sheetHref("/t", { q: undefined }, DEFAULT_SORT, 1)).toBe("/t");
  });

  it("carries filters, a non-default order and a later page", () => {
    expect(
      sheetHref(
        "/t",
        { q: "rent", account: "" },
        { sort: "amount", dir: "asc" },
        3,
      ),
    ).toBe("/t?q=rent&sort=amount&dir=asc&page=3");
  });
});

describe("pageWindow", () => {
  it("lists every page when there are few", () => {
    expect(pageWindow(1, 1)).toEqual([1]);
    expect(pageWindow(2, 5)).toEqual([1, 2, 3, 4, 5]);
  });

  it("puts a gap where pages are left out", () => {
    expect(pageWindow(1, 10)).toEqual([1, 2, null, 10]);
    expect(pageWindow(6, 12)).toEqual([1, null, 5, 6, 7, null, 12]);
    expect(pageWindow(12, 12)).toEqual([1, null, 11, 12]);
  });

  it("shows a single missing page rather than a gap", () => {
    expect(pageWindow(4, 10)).toEqual([1, 2, 3, 4, 5, null, 10]);
  });
});

describe("amountFilterText", () => {
  it("writes a range, either end open, or nothing", () => {
    expect(amountFilterText("100", "500")).toBe("100-500");
    expect(amountFilterText("500", "100")).toBe("100-500");
    expect(amountFilterText("250", "250")).toBe("250");
    expect(amountFilterText("1,000", "")).toBe(">=1000");
    expect(amountFilterText("", "99.5")).toBe("<=99.50");
    expect(amountFilterText("", "")).toBeUndefined();
    expect(amountFilterText("abc", "-5")).toBeUndefined();
  });

  it("reads back as the bounds it was written from", () => {
    expect(amountBounds(amountFilterText("100", "500"))).toEqual({
      min: "100",
      max: "500",
    });
    expect(amountBounds(">=1000")).toEqual({ min: "1000", max: "" });
    expect(amountBounds("<=500")).toEqual({ min: "", max: "500" });
    expect(amountBounds("nonsense")).toEqual({ min: "", max: "" });
  });
});
