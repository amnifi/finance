/** What a bank or card statement says, once read. Amounts are minor units. */

export type StatementLine = {
  /** Its place on the statement, from 0. */
  position: number;
  /** `YYYY-MM-DD`. */
  day: string;
  description: string;
  reference: string | null;
  direction: "debit" | "credit";
  amount: number;
  balanceAfter: number | null;
};

/** Balances are signed; for a card they are what is owed. */
export type Statement = {
  periodStart: string;
  periodEnd: string;
  opening: number;
  closing: number;
  lines: StatementLine[];
  /** A five-column card summary with a whole-rupee payable amount. */
  roundedCardSummary?: { credits: number; purchases: number; charges: number };
};

/**
 * What the last read of a refused statement found, kept so the owner can see
 * why. For viewing only: none of it is proven, and nothing is booked from it.
 * Text is the redacted text the AI was shown.
 */
export type StatementReading = {
  /** ISO time of the read. */
  readAt: string;
  lines: StatementReadingLine[];
  /** Every opening or closing figure taken from the print, in printed order. */
  balances: StatementReadingBalance[];
};

export type StatementReadingLine = {
  day: string | null;
  description: string;
  direction: "debit" | "credit" | null;
  amount: number | null;
  /** The balance printed on the line. */
  balanceAfter: number | null;
  /** What it should be after the line before; null when that can't be told. */
  expected: number | null;
  /** In words for the owner; null when nothing is wrong with the line. */
  problem: string | null;
};

export type StatementReadingBalance = {
  /** The words printed beside it. */
  label: string;
  side: "opening" | "closing";
  amount: number;
  /** In words for the owner; null when it fits the lines. */
  problem: string | null;
};
