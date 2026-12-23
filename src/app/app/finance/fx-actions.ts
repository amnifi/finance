"use server";

import type { ActionResult } from "@/lib/actions";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { authorize } from "@/lib/finance/action-context";
import { parseCurrency } from "@/lib/finance/currencies";
import { ledgerConverter } from "@/lib/finance/fx";
import { financeDayKey, parseAmount } from "@/lib/finance/model";

export type InrPreview = {
  /** Paise. */
  amount: number;
  /** Rupees per unit. */
  rate: number;
  /** `YYYY-MM-DD`: the day the rate is for. */
  date: string;
};

/**
 * What an amount typed in another currency comes to in rupees, at the rate
 * for `day` (today when blank). Saving converts the same way; this only
 * shows the figure first.
 */
export async function previewInr(input: {
  currency: string;
  amount: string;
  day?: string;
}): Promise<ActionResult<InrPreview>> {
  const ctx = await authorize("finance.fx.preview");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };

  const currency = parseCurrency(input.currency);
  if (!currency) return { ok: false, error: "Choose a currency." };
  const amount = parseAmount(input.amount);
  if (amount == null || amount <= 0) {
    return { ok: false, error: "Enter an amount first." };
  }
  const day =
    input.day && /^\d{4}-\d{2}-\d{2}$/.test(input.day)
      ? input.day
      : financeDayKey(new Date());
  const result = await ledgerConverter()(currency, amount, day);
  if (typeof result === "string") return { ok: false, error: result };
  return {
    ok: true,
    data: {
      amount: result.amount,
      rate: result.exchangeRate ?? 1,
      date: result.exchangeRateDate ?? day,
    },
  };
}
