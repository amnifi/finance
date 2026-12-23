/**
 * An owner's alert thresholds, with the defaults a missing row stands for.
 * Amounts are minor units (paise).
 */

export type FinancePrefs = {
  largeSpendThreshold: number;
  budgetAlertPercent: number;
  smallSpendThreshold: number;
  /** Whether the daily summary email is sent at all. */
  summaryEnabled: boolean;
  /** `HH:MM` in the finance time zone the summary goes out at. */
  summaryTime: string;
};

export const DEFAULT_FINANCE_PREFS: FinancePrefs = {
  largeSpendThreshold: 5_000_00,
  budgetAlertPercent: 80,
  smallSpendThreshold: 300_00,
  summaryEnabled: true,
  summaryTime: "20:00",
};

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

export function prefsOrDefault(
  row: Partial<FinancePrefs> | null | undefined,
): FinancePrefs {
  return {
    largeSpendThreshold:
      row?.largeSpendThreshold ?? DEFAULT_FINANCE_PREFS.largeSpendThreshold,
    budgetAlertPercent:
      row?.budgetAlertPercent ?? DEFAULT_FINANCE_PREFS.budgetAlertPercent,
    smallSpendThreshold:
      row?.smallSpendThreshold ?? DEFAULT_FINANCE_PREFS.smallSpendThreshold,
    summaryEnabled: row?.summaryEnabled ?? DEFAULT_FINANCE_PREFS.summaryEnabled,
    summaryTime: row?.summaryTime ?? DEFAULT_FINANCE_PREFS.summaryTime,
  };
}

/** Returns the message to show, or null when the values are valid. */
export function validatePrefs(prefs: FinancePrefs): string | null {
  if (prefs.largeSpendThreshold <= 0) {
    return "The large spend amount must be more than zero.";
  }
  if (prefs.smallSpendThreshold <= 0) {
    return "The small spend amount must be more than zero.";
  }
  if (
    !Number.isInteger(prefs.budgetAlertPercent) ||
    prefs.budgetAlertPercent < 1 ||
    prefs.budgetAlertPercent > 100
  ) {
    return "Warn at a share between 1% and 100%.";
  }
  if (!TIME.test(prefs.summaryTime)) {
    return "Choose a summary time, such as 20:00.";
  }
  return null;
}
