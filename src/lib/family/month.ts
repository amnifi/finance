import { monthLabel } from "@/lib/finance/cycle";
import { financeDayKey, nextMonth, parseMonth } from "@/lib/finance/model";

/** The month a Family page shows: the one asked for, else this one. */
export function pageMonth(requested: string | undefined): string {
  return parseMonth(requested) ?? financeDayKey(new Date()).slice(0, 7);
}

export function previousMonth(month: string): string {
  const [year, m] = month.split("-").map(Number);
  return m === 1
    ? `${year - 1}-12`
    : `${year}-${String(m - 1).padStart(2, "0")}`;
}

export { monthLabel, nextMonth };
