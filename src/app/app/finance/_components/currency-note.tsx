"use client";

import { ArrowRightLeft, Globe, LoaderCircle } from "lucide-react";
import { useState, useTransition } from "react";
import { BASE_CURRENCY, parseCurrency } from "@/lib/finance/currencies";
import {
  amountInputValue,
  formatMoney,
  parseAmount,
} from "@/lib/finance/model";
import { cn } from "@/lib/utils";
import { type InrPreview, previewInr } from "../fx-actions";

/** A conversion already saved on the line, in rupees. */
export type SavedConversion = {
  amount: number;
  originalAmount: number | null;
  originalCurrency: string | null;
  exchangeRate: number | null;
  exchangeRateDate: string | null;
};

const dayFormat = new Intl.DateTimeFormat("en-IN", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

function rateText(currency: string, conversion: InrPreview): string {
  const rate = conversion.rate.toLocaleString("en-IN", {
    maximumFractionDigits: 4,
  });
  const day = dayFormat.format(new Date(`${conversion.date}T00:00:00Z`));
  return `₹${rate} per ${currency}, ${day} rate`;
}

/**
 * Under a line typed in another currency: what it comes to in rupees. A
 * saved line shows the rate it was saved at; an edited or new one offers
 * "Convert" to fetch the rate for its day, and then "Use ₹…" to turn the
 * line itself into rupees. Saving converts either way, so the ledger never
 * holds anything but rupees.
 */
export function CurrencyNote({
  currency: rawCurrency,
  amount: rawAmount,
  day,
  saved,
  onApply,
  className,
}: {
  currency: string;
  amount: string;
  /** `YYYY-MM-DD` the rate is for; today when absent. */
  day?: string | null;
  /** The line's saved conversion, shown while the cells still match it. */
  saved?: SavedConversion | null;
  /** Sets the line to the rupee amount, in INR. */
  onApply?: (amount: string) => void;
  className?: string;
}) {
  const currency = parseCurrency(rawCurrency);
  const amount = parseAmount(rawAmount);
  const signature = `${currency}:${amount}:${day ?? ""}`;
  const [preview, setPreview] = useState<{
    signature: string;
    result: InrPreview;
  } | null>(null);
  const [error, setError] = useState<{ signature: string; text: string }>();
  const [pending, startTransition] = useTransition();

  if (!currency || currency === BASE_CURRENCY) return null;

  const matchesSaved =
    saved?.originalCurrency === currency &&
    saved.originalAmount === amount &&
    saved.exchangeRate != null &&
    saved.exchangeRateDate != null;
  const shown: InrPreview | null = matchesSaved
    ? {
        amount: saved.amount,
        rate: saved.exchangeRate as number,
        date: saved.exchangeRateDate as string,
      }
    : preview?.signature === signature
      ? preview.result
      : null;
  const failed = error?.signature === signature ? error.text : null;

  function convert() {
    setError(undefined);
    startTransition(async () => {
      const result = await previewInr({
        currency: currency as string,
        amount: rawAmount,
        day: day ?? undefined,
      });
      if (result.ok) setPreview({ signature, result: result.data });
      else setError({ signature, text: result.error });
    });
  }

  return (
    <div
      aria-live="polite"
      className={cn(
        "flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground",
        className,
      )}
    >
      <Globe aria-hidden="true" className="size-3.5 shrink-0" />
      {shown ? (
        <>
          <span>
            <span className="font-semibold text-foreground tabular-nums">
              = {formatMoney(shown.amount)}
            </span>{" "}
            · {rateText(currency, shown)}
          </span>
          {onApply && !matchesSaved ? (
            <button
              type="button"
              onClick={() => onApply(amountInputValue(shown.amount))}
              className="inline-flex min-h-11 items-center rounded-md px-2 font-medium text-primary hover:bg-primary/10 lg:min-h-7"
            >
              Use {formatMoney(shown.amount)} in INR
            </button>
          ) : null}
        </>
      ) : (
        <>
          <span>
            {amount
              ? `Saved in rupees at the ${currency} rate for its date.`
              : `Amount in ${currency}; saved in rupees.`}
          </span>
          {amount ? (
            <button
              type="button"
              onClick={convert}
              disabled={pending}
              className="inline-flex min-h-11 items-center gap-1 rounded-md px-2 font-medium text-primary hover:bg-primary/10 disabled:opacity-60 lg:min-h-7"
            >
              {pending ? (
                <LoaderCircle className="size-3.5 animate-spin" />
              ) : (
                <ArrowRightLeft className="size-3.5" />
              )}
              {pending ? "Fetching rate…" : "Convert to INR"}
            </button>
          ) : null}
        </>
      )}
      {failed ? <span className="text-destructive">{failed}</span> : null}
    </div>
  );
}
