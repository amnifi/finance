import { BASE_CURRENCY } from "./currencies";
import { financeDayKey, NO_CONVERSION } from "./model";

/**
 * Converting a charge made in another currency into rupees, at the rate
 * published for the day it was made. Rates come from Frankfurter
 * (https://frankfurter.dev), which is free and needs no key.
 *
 * Rates are daily; there is no intraday rate to be had. The day is the
 * transaction's day in IST, the same day the ledger files it under. A day
 * with no rate of its own — a holiday, or today before the day's rate is
 * out — takes the latest rate before it.
 */

const API = "https://api.frankfurter.dev";
/** v2 can take most of half a minute to answer; v1 is the quick fallback. */
const TIMEOUT_MS = 30_000;
/** How far back a day with no rate looks for the last one published. */
const LOOKBACK_DAYS = 7;
const DAY_MS = 86_400_000;

export type InrRate = {
  /** Rupees for one unit of the currency. */
  rate: number;
  /** `YYYY-MM-DD`: the day the rate was published for. */
  date: string;
};

export type Conversion = InrRate & {
  /** The rupee amount, in paise. */
  amount: number;
};

/** `amount` in hundredths of `rate`'s currency, in paise. */
export function toInr(amount: number, rate: number): number {
  return Math.round(amount * rate);
}

/**
 * The latest rate on or before `day` from a list of daily rates, or null
 * when none qualifies.
 */
export function rateOn(
  rows: readonly { date: string; rate: number }[],
  day: string,
): InrRate | null {
  let best: InrRate | null = null;
  for (const row of rows) {
    if (
      typeof row.date !== "string" ||
      typeof row.rate !== "number" ||
      !(row.rate > 0) ||
      row.date > day
    ) {
      continue;
    }
    if (!best || row.date > best.date)
      best = { rate: row.rate, date: row.date };
  }
  return best;
}

async function getJson(url: string): Promise<unknown> {
  const response = await fetch(url, {
    headers: { accept: "application/json" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
  });
  if (!response.ok) throw new Error(`Frankfurter answered ${response.status}`);
  return response.json();
}

/** v2 carries more currencies and weekend rates, through several providers. */
async function fromV2(currency: string, day: string): Promise<InrRate | null> {
  const from = new Date(Date.parse(`${day}T00:00:00Z`) - LOOKBACK_DAYS * DAY_MS)
    .toISOString()
    .slice(0, 10);
  const params = new URLSearchParams({
    from,
    to: day,
    base: currency,
    quotes: "INR",
  });
  const rows = await getJson(`${API}/v2/rates?${params}`);
  if (!Array.isArray(rows)) return null;
  return rateOn(
    rows.filter((r) => r?.quote === "INR"),
    day,
  );
}

/** v1 is the European Central Bank's rates alone, and already falls back to the last working day. */
async function fromV1(currency: string, day: string): Promise<InrRate | null> {
  const params = new URLSearchParams({ base: currency, symbols: "INR" });
  const body = (await getJson(`${API}/v1/${day}?${params}`)) as {
    date?: unknown;
    rates?: { INR?: unknown };
  } | null;
  const rate = body?.rates?.INR;
  const date = body?.date;
  return typeof rate === "number" && typeof date === "string"
    ? rateOn([{ rate, date }], day)
    : null;
}

/**
 * Rupees per unit of `currency` on `day` (`YYYY-MM-DD`, IST). Null when
 * neither API version has a rate for it; throws only when both could not be
 * reached.
 */
export async function inrRateOn(
  currency: string,
  day: string,
): Promise<InrRate | null> {
  if (currency === BASE_CURRENCY) return { rate: 1, date: day };
  let failure: unknown = null;
  for (const source of [fromV2, fromV1]) {
    try {
      const found = await source(currency, day);
      if (found) return found;
    } catch (error) {
      failure = error;
    }
  }
  if (failure) throw failure;
  return null;
}

/** Rupees per unit of `currency` on the IST day of `at`. */
export function inrRate(currency: string, at: Date): Promise<InrRate | null> {
  return inrRateOn(currency, financeDayKey(at));
}

/** What the ledger stores for an amount: rupees, and what was typed if not. */
export type LedgerAmount = {
  /** Paise. */
  amount: number;
  originalAmount: number | null;
  originalCurrency: string | null;
  exchangeRate: number | null;
  exchangeRateDate: string | null;
};

/**
 * Turns amounts typed in any currency into what the ledger stores, at the
 * rate for each one's day, asking once per currency and day. Resolves to a
 * sentence for the person when there is no rate to be had.
 */
export function ledgerConverter(): (
  currency: string,
  amount: number,
  day: string,
) => Promise<LedgerAmount | string> {
  const rates = new Map<string, Promise<InrRate | null>>();
  return async (currency, amount, day) => {
    if (currency === BASE_CURRENCY) return { amount, ...NO_CONVERSION };
    const key = `${currency}:${day}`;
    let pending = rates.get(key);
    if (!pending) {
      pending = inrRateOn(currency, day);
      rates.set(key, pending);
      pending.catch(() => rates.delete(key));
    }
    let found: InrRate | null;
    try {
      found = await pending;
    } catch {
      return `Could not fetch the ${currency} to INR rate. Try again in a minute.`;
    }
    if (!found) return `No ${currency} to INR rate was found for ${day}.`;
    const inr = toInr(amount, found.rate);
    if (inr <= 0) return "Too small to convert to rupees.";
    return {
      amount: inr,
      originalAmount: amount,
      originalCurrency: currency,
      exchangeRate: found.rate,
      exchangeRateDate: found.date,
    };
  };
}
