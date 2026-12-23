import { afterEach, describe, expect, it, vi } from "vitest";
import { parseCurrency } from "./currencies";
import { inrRate, ledgerConverter, rateOn, toInr } from "./fx";
import { conversionLabel } from "./model";

afterEach(() => {
  vi.unstubAllGlobals();
});

function answer(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status });
}

describe("parseCurrency", () => {
  it("reads codes and symbols", () => {
    expect(parseCurrency(" usd ")).toBe("USD");
    expect(parseCurrency("US$")).toBe("USD");
    expect(parseCurrency("₹")).toBe("INR");
    expect(parseCurrency("dollars")).toBeNull();
    expect(parseCurrency(null)).toBeNull();
  });
});

describe("rateOn", () => {
  const rows = [
    { date: "2026-10-01", rate: 95.98 },
    { date: "2026-10-02", rate: 96.15 },
    { date: "2026-10-06", rate: 96.28 },
  ];

  it("takes the day's own rate", () => {
    expect(rateOn(rows, "2026-10-02")).toEqual({
      date: "2026-10-02",
      rate: 96.15,
    });
  });

  it("falls back to the last rate before a day with none", () => {
    expect(rateOn(rows, "2026-10-04")?.date).toBe("2026-10-02");
  });

  it("never uses a rate from after the day", () => {
    expect(rateOn(rows.slice(2), "2026-10-04")).toBeNull();
  });
});

describe("toInr", () => {
  it("converts hundredths into paise", () => {
    expect(toInr(1299, 96.19)).toBe(124951);
  });
});

describe("inrRate", () => {
  // 01:30 IST on 5 October is still 4 October in UTC: the IST day counts.
  const at = new Date("2026-10-04T20:00:00Z");

  it("asks v2 for the IST day and the week before it", async () => {
    const fetch = vi.fn(async () =>
      answer([
        { date: "2026-10-04", base: "USD", quote: "INR", rate: 96.19 },
        { date: "2026-10-05", base: "USD", quote: "INR", rate: 96.2 },
      ]),
    );
    vi.stubGlobal("fetch", fetch);
    expect(await inrRate("USD", at)).toEqual({
      date: "2026-10-05",
      rate: 96.2,
    });
    const url = new URL(String((fetch.mock.calls[0] as unknown[])[0]));
    expect(url.pathname).toBe("/v2/rates");
    expect(url.searchParams.get("from")).toBe("2026-09-28");
    expect(url.searchParams.get("to")).toBe("2026-10-05");
    expect(url.searchParams.get("base")).toBe("USD");
  });

  it("falls back to v1 when v2 fails", async () => {
    const fetch = vi
      .fn()
      .mockResolvedValueOnce(answer("error", 520))
      .mockResolvedValueOnce(
        answer({ base: "USD", date: "2026-10-02", rates: { INR: 96.32 } }),
      );
    vi.stubGlobal("fetch", fetch);
    expect(await inrRate("USD", at)).toEqual({
      date: "2026-10-02",
      rate: 96.32,
    });
  });

  it("throws when neither version answers", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer("error", 522)),
    );
    await expect(inrRate("USD", at)).rejects.toThrow();
  });

  it("is null for a currency with no rate", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer([])),
    );
    expect(await inrRate("QQQ", at)).toBeNull();
  });
});

describe("ledgerConverter, many rows", () => {
  it("asks once per currency and day", async () => {
    const fetch = vi.fn(async () =>
      answer([{ date: "2026-10-05", base: "USD", quote: "INR", rate: 96.2 }]),
    );
    vi.stubGlobal("fetch", fetch);
    const convert = ledgerConverter();
    const [a, b] = await Promise.all([
      convert("USD", 1000, "2026-10-05"),
      convert("USD", 250, "2026-10-05"),
    ]);
    expect(typeof a !== "string" && a.amount).toBe(96200);
    expect(typeof b !== "string" && b.amount).toBe(24050);
    expect(fetch).toHaveBeenCalledTimes(1);
  });
});

describe("conversionLabel", () => {
  it("names the charge, the rate and its day", () => {
    expect(
      conversionLabel({
        originalAmount: 1299,
        originalCurrency: "USD",
        exchangeRate: 96.19,
        exchangeRateDate: "2026-10-04",
      }),
    ).toBe("USD 12.99 at ₹96.19 per USD (4 Oct 2026 rate)");
  });

  it("is null for a rupee row", () => {
    expect(
      conversionLabel({
        originalAmount: null,
        originalCurrency: null,
        exchangeRate: null,
        exchangeRateDate: null,
      }),
    ).toBeNull();
  });
});

describe("ledgerConverter", () => {
  it("keeps rupees as they are, without asking", async () => {
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    expect(await ledgerConverter()("INR", 5000, "2026-10-05")).toEqual({
      amount: 5000,
      originalAmount: null,
      originalCurrency: null,
      exchangeRate: null,
      exchangeRateDate: null,
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("books another currency in rupees and keeps what was typed", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () =>
        answer([{ date: "2026-10-05", base: "USD", quote: "INR", rate: 96.2 }]),
      ),
    );
    expect(await ledgerConverter()("USD", 1299, "2026-10-05")).toEqual({
      amount: 124964,
      originalAmount: 1299,
      originalCurrency: "USD",
      exchangeRate: 96.2,
      exchangeRateDate: "2026-10-05",
    });
  });

  it("says so when no rate can be had", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => answer("error", 522)),
    );
    expect(await ledgerConverter()("USD", 1299, "2026-10-05")).toMatch(
      /Could not fetch/,
    );
  });
});
