import type { LineKind, LineState } from "@/lib/finance/settlement-sheet";

/** One payable line of the sheet, as the screen draws it. All plain data. */
export type LineView = {
  id: string;
  kind: LineKind;
  name: string;
  type: "transaction" | "bill_settlement" | "transfer";
  accountId: string;
  accountName: string;
  targetAccountId: string;
  targetName: string;
  categoryId: string;
  categoryName: string;
  /** Paise: what is planned, or what was paid once it is. */
  amount: number | null;
  /** What the amount box shows, in the line's own currency. */
  amountInput: string;
  currency: string;
  notes: string;
  repeats: boolean;
  countInTotal: boolean;
  recordTransaction: boolean;
  /** `YYYY-MM-DDTHH:mm` the payment is dated for or was made at, or "". */
  paidAtInput: string;
  state: LineState;
  /** "30 Nov, 2:36 pm" the line was settled, when it was. */
  settledLabel: string | null;
  /** The bank's wording for a matched payment: payee, time, reference. */
  matchedPayee: string | null;
  matchedAtLabel: string | null;
  matchedReference: string | null;
  /** The card's own "payment received" credit was paired with it. */
  creditPaired: boolean;
  suggestion: {
    transactionId: string;
    near: boolean;
    amount: number;
    /** Bank's figure less the plan, paise. */
    difference: number;
    payee: string;
    atLabel: string;
    reference: string | null;
  } | null;
  card: {
    /** The other cards on the same statement, by name. */
    alsoCovers: string[];
    /** What the statement is billed at, paise. */
    billed: number;
    remaining: number;
    dueLabel: string;
    daysLeft: number;
    overdue: boolean;
    /** "Nov bill · Settled in Dec". */
    settlesLabel: string;
  } | null;
  send: {
    sent: boolean;
    sentLabel: string | null;
    /** The set-aside's route, "Salary → Savings". */
    route: string;
    candidates: {
      id: string;
      label: string;
      amount: number;
      atLabel: string;
    }[];
    linked: number;
  } | null;
};

/** A budget line of the plan-next-month step. */
export type BudgetView = {
  id: string;
  categoryId: string;
  name: string;
  accountId: string;
  amount: number | null;
  amountInput: string;
  notes: string;
  planned: number;
  spent: number;
  elapsed: number;
  pace: string | null;
};

/** A card on the cycle that has no line yet, or nothing to pay. */
export type CardPrompt = {
  cardId: string;
  name: string;
  alsoCovers: string[];
  remaining: number;
  dueLabel: string;
};
