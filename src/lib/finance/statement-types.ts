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
};
