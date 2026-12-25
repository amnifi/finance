/**
 * Deciding that a settlement line and a transaction are the same payment.
 *
 * A payment reaches the books twice on salary day: the owner ticks the line,
 * and the bank's alert is imported from mail. Whichever comes second must
 * find the first rather than add a second row. These rules are pure; the
 * database side is `settlement-link.ts`.
 *
 * The match is deliberately strict: same owner, same paying account, money
 * out, the amount to the paisa, and within three days. There is no amount
 * tolerance: bank alerts print the exact figure, and a near amount is far
 * more likely another payment (rent and rent plus a fee) than the same one.
 * More than one candidate is never guessed between.
 */

export const DAY_MS = 86_400_000;
/**
 * A tick, an import or the background sweep links a payment on its own only
 * when the amount is exactly the plan's, to the paisa. Anything else is a
 * suggestion for the owner to confirm.
 */
export const AUTO_TOLERANCE = 0;

/**
 * How far an amount may differ and still be offered as a suggested match
 * (never linked on a tick): ₹500 or 2% of the plan, whichever is smaller.
 */
export function suggestTolerance(amount: number): number {
  return Math.min(50_000, Math.round(amount * 0.02));
}
/** How far apart a tick and an alert can be and still be one payment. */
export const MATCH_WINDOW_MS = 3 * DAY_MS;

/** A transaction that might be the payment a line describes. */
export type PaymentRow = {
  id: string;
  accountId: string | null;
  settledAccountId: string | null;
  type: "transaction" | "bill_settlement" | "transfer";
  direction: "debit" | "credit";
  /** Minor units. */
  amount: number;
  currency: string;
  occurredAt: Date;
  status: string;
  /** Already the transaction of some settlement line. */
  linked: boolean;
};

/** What the line plans to pay. */
export type PaymentPlan = {
  accountId: string;
  type: "transaction" | "bill_settlement" | "transfer";
  /**
   * Where it goes: for a card bill, every card on the bill's statement (cards
   * on one shared limit are paid by paying any one of them), else the one
   * target, or none.
   */
  targetAccountIds: readonly string[];
  amount: number;
  at: Date;
};

export function withinWindow(a: Date, b: Date): boolean {
  return Math.abs(a.getTime() - b.getTime()) <= MATCH_WINDOW_MS;
}

/**
 * How `row` fits the payment `plan` describes: `exact` (the same to the paisa, linked by
 * a tick), `near` (within the suggestion tolerance, only offered), or null.
 */
export function matchKind(
  plan: PaymentPlan,
  row: PaymentRow,
): "exact" | "near" | null {
  if (row.linked) return null;
  if (row.status !== "needs_review" && row.status !== "confirmed") return null;
  if (row.direction !== "debit" || row.accountId !== plan.accountId) {
    return null;
  }
  if (row.currency !== "INR") return null;
  if (!withinWindow(row.occurredAt, plan.at)) return null;
  // An ordinary payment (what the importer files an alert as) can become any
  // plan. One already settled as a bill payment or transfer is only the same
  // payment when it is the same kind going to the same place (any card on the
  // bill's statement), or not yet told where.
  if (row.type !== "transaction") {
    const same =
      row.type === plan.type &&
      (row.settledAccountId === null ||
        plan.targetAccountIds.includes(row.settledAccountId));
    if (!same) return null;
  }
  const gap = Math.abs(row.amount - plan.amount);
  if (gap <= AUTO_TOLERANCE) return "exact";
  return gap <= suggestTolerance(plan.amount) ? "near" : null;
}

/** Whether `row` is the payment `plan` describes, to the paisa. */
export function isSamePayment(plan: PaymentPlan, row: PaymentRow): boolean {
  return matchKind(plan, row) === "exact";
}

const byCloseness = (plan: PaymentPlan) => (a: PaymentRow, b: PaymentRow) =>
  Math.abs(a.occurredAt.getTime() - plan.at.getTime()) -
  Math.abs(b.occurredAt.getTime() - plan.at.getTime());

/** Every transaction a tick would link, closest date first. */
export function findMatches(
  plan: PaymentPlan,
  rows: readonly PaymentRow[],
): PaymentRow[] {
  return rows.filter((row) => isSamePayment(plan, row)).sort(byCloseness(plan));
}

/**
 * Every transaction worth offering for the line, exact ones first and then
 * the near ones, each closest date first. A tick links only the exact ones.
 */
export function findSuggestions(
  plan: PaymentPlan,
  rows: readonly PaymentRow[],
): (PaymentRow & { kind: "exact" | "near" })[] {
  const sorted = [...rows].sort(byCloseness(plan));
  const exact = sorted.flatMap((row) =>
    matchKind(plan, row) === "exact"
      ? [{ ...row, kind: "exact" as const }]
      : [],
  );
  const near = sorted.flatMap((row) =>
    matchKind(plan, row) === "near" ? [{ ...row, kind: "near" as const }] : [],
  );
  return [...exact, ...near];
}

/** A line ticked without waiting for its alert: the row the tick created. */
export type TickedLine = {
  itemId: string;
  transactionId: string;
  accountId: string | null;
  direction: "debit" | "credit";
  amount: number;
  currency: string;
  occurredAt: Date;
};

/** An alert as imported, to find the tick that already recorded it. */
export type ImportedPayment = {
  accountId: string;
  direction: "debit" | "credit";
  amount: number;
  currency: string;
  occurredAt: Date;
};

/** The ticked lines an imported debit could be the alert for. */
export function findTicksFor(
  alert: ImportedPayment,
  ticks: readonly TickedLine[],
): TickedLine[] {
  if (alert.direction !== "debit") return [];
  return ticks.filter(
    (tick) =>
      tick.direction === "debit" &&
      tick.accountId === alert.accountId &&
      tick.currency === alert.currency &&
      Math.abs(tick.amount - alert.amount) <= AUTO_TOLERANCE &&
      withinWindow(tick.occurredAt, alert.occurredAt),
  );
}

/** A credit on a card, which may be the other half of a bill payment. */
export type CardCredit = {
  id: string;
  accountId: string | null;
  direction: "debit" | "credit";
  type: string;
  amount: number;
  currency: string;
  occurredAt: Date;
  status: string;
  /** Imported from mail: a hand-typed credit is never swallowed. */
  fromMail: boolean;
  linked: boolean;
  /** The words to read for "payment received". */
  words: string;
};

/**
 * The credit on `cardId` that is the card's side of a bill payment of
 * `amount` at `at`, or null. When several fit, the closest in time.
 */
export function cardSideOf(
  payment: { cardIds: readonly string[]; amount: number; at: Date },
  credits: readonly CardCredit[],
  looksLikePayment: (words: string) => boolean,
): CardCredit | null {
  const fits = credits.filter(
    (c) =>
      !c.linked &&
      c.fromMail &&
      c.direction === "credit" &&
      c.type === "transaction" &&
      c.accountId !== null &&
      payment.cardIds.includes(c.accountId) &&
      c.currency === "INR" &&
      c.amount === payment.amount &&
      (c.status === "needs_review" || c.status === "confirmed") &&
      withinWindow(c.occurredAt, payment.at) &&
      looksLikePayment(c.words),
  );
  fits.sort(
    (a, b) =>
      Math.abs(a.occurredAt.getTime() - payment.at.getTime()) -
      Math.abs(b.occurredAt.getTime() - payment.at.getTime()),
  );
  return fits[0] ?? null;
}

/** Marks a row as the card half of a payment, so undoing it can reopen the row. */
export const PAIRED_PREFIX = "Paired with payment ";

/** Opens the note on a payment whose card credit is posted already. */
export const CARD_SIDE_CONFIRMED =
  "The card's side of this payment is already confirmed";

export function cardSideNote(status: string): string {
  return status === "confirmed"
    ? `${CARD_SIDE_CONFIRMED}. Check whether both sides count the same payment, and ignore the card's credit only if they do.`
    : `${CARD_SIDE_CONFIRMED}, so confirming this row too would count the payment twice.`;
}

export function pairedNote(paymentId: string, description: string): string {
  return `${PAIRED_PREFIX}${paymentId}: "${description}" is the same payment as one already recorded, counted once. Restore it if it is a separate one.`;
}

/**
 * Where a settlement line stands against the real payment:
 * `matched` is linked to the bank's own transaction; `waiting_for_alert` was
 * ticked and recorded by the app, and the bank's alert will merge into it;
 * `done_without_payment` was ticked with no transaction; `pending` is unpaid.
 */
export type LinkState =
  | "pending"
  | "matched"
  | "waiting_for_alert"
  | "done_without_payment";

export function linkState(item: {
  transactionId: string | null;
  matchedAt: Date | null;
  doneAt: Date | null;
}): LinkState {
  if (item.transactionId) {
    return item.matchedAt ? "matched" : "waiting_for_alert";
  }
  return item.doneAt ? "done_without_payment" : "pending";
}
