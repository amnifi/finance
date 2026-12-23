import { addDays, daysBetween, lastDayOfMonth, shiftMonth } from "./cycle";

// In `model.ts`, which usage and totals need them and this file can't be
// imported from: `cycle.ts` reads `model.ts`.
export { billCards, owedOnBills } from "./model";

/**
 * A credit card's statement and due dates. Cards print a statement on a fixed
 * day of the month and want paying a fixed number of days later, so both are
 * stored as days of the month; a day past a short month's end is its last.
 */

/** `day` of `month`, held to the month's last day. */
export function dayInMonth(month: string, day: number): string {
  const last = lastDayOfMonth(month);
  const clamped = Math.min(day, Number(last.slice(8, 10)));
  return `${month}-${String(clamped).padStart(2, "0")}`;
}

/** The first date on or after `today` that falls on `day` of a month. */
export function nextOnDay(today: string, day: number): string {
  const month = today.slice(0, 7);
  const thisMonth = dayInMonth(month, day);
  return thisMonth >= today ? thisMonth : dayInMonth(shiftMonth(month, 1), day);
}

/** The last date on or before `today` that falls on `day` of a month. */
export function previousOnDay(today: string, day: number): string {
  const month = today.slice(0, 7);
  const thisMonth = dayInMonth(month, day);
  return thisMonth <= today
    ? thisMonth
    : dayInMonth(shiftMonth(month, -1), day);
}

/**
 * Days from a statement to its due date when the card has no statement day
 * set. Indian cards give 15-25 days; 20 is the usual middle.
 */
const DEFAULT_GRACE_DAYS = 20;

/** The statement a due date pays. */
function statementFor(due: string, statementDay: number | null): string {
  return statementDay
    ? previousOnDay(addDays(due, -1), statementDay)
    : addDays(due, -DEFAULT_GRACE_DAYS);
}

export type CardBill = {
  /** The statement date: what was owed at the end of this day is the bill. */
  statementDay: string;
  /** When it has to be paid by. */
  dueDay: string;
  /** False when the statement day is a guess from the due day. */
  knownStatement: boolean;
};

/**
 * The bill a card is working through: the one from the latest statement
 * already printed. Its due date can be ahead or already past, so an unpaid
 * bill stays the one shown once it is overdue, until the next statement
 * replaces it (a new statement carries anything still unpaid).
 */
export function currentBill(
  card: { dueDay: number | null; statementDay: number | null },
  today: string,
): CardBill | null {
  if (!card.dueDay) return null;
  const next = nextOnDay(today, card.dueDay);
  const previous = previousOnDay(today, card.dueDay);
  const nextStatement = statementFor(next, card.statementDay);
  const [dueDay, statementDay] =
    nextStatement <= today
      ? [next, nextStatement]
      : [previous, statementFor(previous, card.statementDay)];
  return { statementDay, dueDay, knownStatement: card.statementDay !== null };
}

/** The cards a bill covers: the billing card first, then the rest. */
export function billMembers(
  bills: ReadonlyMap<string, string>,
  billCardId: string,
): string[] {
  return [
    billCardId,
    ...[...bills]
      .filter(([card, bill]) => bill === billCardId && card !== billCardId)
      .map(([card]) => card),
  ];
}

/**
 * The amount each card bill line starts a cycle with. A line with its own
 * amount keeps it. A blank line takes what its bill owes (every card on the
 * statement together) less what the bill's other lines already pay, and
 * only the first blank line to a bill does: a second would pay it twice.
 */
export function startingBillAmounts(
  lines: readonly {
    type: string;
    targetAccountId: string | null;
    amount: number | null;
  }[],
  cards: readonly { id: string; balance: number }[],
  bills: ReadonlyMap<string, string>,
): (number | null)[] {
  const billOf = (line: (typeof lines)[number]) =>
    line.type === "bill_settlement" && line.targetAccountId
      ? bills.get(line.targetAccountId)
      : undefined;
  const left = new Map<string, number>();
  for (const card of cards) {
    const bill = bills.get(card.id);
    if (bill) left.set(bill, (left.get(bill) ?? 0) + card.balance);
  }
  for (const line of lines) {
    const bill = billOf(line);
    if (bill && line.amount != null) {
      left.set(bill, (left.get(bill) ?? 0) - line.amount);
    }
  }
  const filled = new Set<string>();
  return lines.map((line) => {
    if (line.amount != null) return line.amount;
    const bill = billOf(line);
    if (!bill || filled.has(bill)) return null;
    filled.add(bill);
    const owed = left.get(bill) ?? 0;
    return owed > 0 ? owed : null;
  });
}

export type CardDue = CardBill & {
  /** Negative once overdue. */
  daysLeft: number;
  /** What the statement asked for. */
  billed: number;
  /** Paid towards it since the statement. */
  paidSince: number;
  /** Still to pay; 0 once paid in full. */
  remaining: number;
  paid: boolean;
  overdue: boolean;
  /** Marked paid by hand rather than covered by recorded payments. */
  markedPaid: boolean;
};

/** A bill as loaded: the cards it covers, the billing card first. */
export type CardBillDue = CardDue & { cardIds: readonly string[] };

/** What the plan pays towards a bill: its lines to any card it covers. */
export function plannedFor(
  plans: ReadonlyMap<string, number>,
  cardIds: readonly string[],
): number {
  return cardIds.reduce((sum, id) => sum + (plans.get(id) ?? 0), 0);
}

/**
 * Where a card's current bill stands. `owedNow` is the card's outstanding
 * balance; `changeSince` is how much it has moved since the statement (new
 * purchases up, payments and refunds down), so the statement's balance is
 * what it was before that. Payments since the statement count against it,
 * so a part payment leaves the rest still due.
 */
export function cardDue(
  bill: CardBill,
  today: string,
  activity: { owedNow: number; changeSince: number; paidSince: number },
  /** The statement date the owner marked paid, if any. */
  markedPaid: string | null = null,
): CardDue {
  const billed = Math.max(0, activity.owedNow - activity.changeSince);
  const owing = Math.max(0, billed - activity.paidSince);
  // A mark covers only the statement it was made on; the next one is owed
  // as recorded.
  const marked = owing > 0 && markedPaid === bill.statementDay;
  const remaining = marked ? 0 : owing;
  const daysLeft = daysBetween(today, bill.dueDay);
  return {
    ...bill,
    daysLeft,
    billed,
    paidSince: activity.paidSince,
    remaining,
    paid: remaining === 0,
    overdue: remaining > 0 && daysLeft < 0,
    markedPaid: marked,
  };
}

/**
 * A card bill set against the real figure: what the settlement plans to pay
 * it, or once payments cover it, what they came to. The statement worked out
 * from transactions is only an estimate; this says how far the real figure
 * is from it.
 */
export type BillCheck = {
  /** Planned while unpaid with a plan; paid once recorded payments cover it. */
  source: "planned" | "paid" | null;
  /** The real figure, null when there is none (no plan, or marked paid). */
  actual: number | null;
  /** Over (+) or short (-) of what was owed; 0 when it matches or no figure. */
  gap: number;
  /** 0-100 of the statement paid, and planned on top of that. */
  paidShare: number;
  plannedShare: number;
};

export function billCheck(due: CardDue, planned: number): BillCheck {
  const share = (amount: number) =>
    due.billed === 0 ? 0 : Math.min(100, (amount / due.billed) * 100);
  const paidShare = due.paid ? 100 : share(due.paidSince);
  if (!due.paid && planned > 0) {
    return {
      source: "planned",
      actual: planned,
      gap: planned - due.remaining,
      paidShare,
      plannedShare: Math.min(100 - paidShare, share(planned)),
    };
  }
  // A mark records no figure, so there is nothing to set against.
  if (due.paid && !due.markedPaid && due.paidSince > 0) {
    return {
      source: "paid",
      actual: due.paidSince,
      gap: due.paidSince - due.billed,
      paidShare,
      plannedShare: 0,
    };
  }
  return { source: null, actual: null, gap: 0, paidShare, plannedShare: 0 };
}

/**
 * What a settlement's unpaid bills plan to pay each card, by card id. A paid
 * line is left out: its payment already counts against the bill.
 */
export function plannedCardPayments(
  lines: readonly {
    section: "bills" | "budget";
    type: string;
    targetAccountId: string | null;
    amount: number | null;
    paid: boolean;
  }[],
): Map<string, number> {
  const plans = new Map<string, number>();
  for (const line of lines) {
    if (line.section !== "bills" || line.paid) continue;
    if (line.type !== "bill_settlement" || !line.targetAccountId) continue;
    if (!line.amount || line.amount <= 0) continue;
    const card = line.targetAccountId;
    plans.set(card, (plans.get(card) ?? 0) + line.amount);
  }
  return plans;
}

/** Returns the message to show, or null when the days are valid. */
export function validateCardDays(
  statementDay: number | null,
  dueDay: number | null,
): string | null {
  for (const day of [statementDay, dueDay]) {
    if (day !== null && (!Number.isInteger(day) || day < 1 || day > 31)) {
      return "A day of the month is between 1 and 31.";
    }
  }
  return null;
}

/** A settlement's card bill line, as `billCycles` reads it. */
export type CardBillLine = {
  cycleId: string;
  targetAccountId: string;
  /** When it was paid or ticked done; null while it waits. */
  paidAt: Date | null;
};

/**
 * Which cycle's sheet each bill belongs to, by bill key: the one with a card
 * bill line to any card on it, paid after the statement printed or still
 * waiting to be paid. A bill paid from November's sheet is November's, even
 * once December is running. Where several sheets have one, the latest cycle
 * wins. A bill no sheet pays yet is left out, for the running cycle to show.
 *
 * `cycles` gives each cycle's start and end (null while it runs on); a
 * waiting line counts only on a cycle that ends after the statement, so a
 * stale line left on an old sheet doesn't claim a new bill.
 */
export function billCycles(
  bills: readonly { key: string; cardIds: readonly string[]; since: Date }[],
  lines: readonly CardBillLine[],
  cycles: ReadonlyMap<string, { start: Date; end: Date | null }>,
): Map<string, string> {
  const owners = new Map<string, string>();
  for (const bill of bills) {
    const cards = new Set(bill.cardIds);
    let owner: { id: string; start: number } | null = null;
    for (const line of lines) {
      if (!cards.has(line.targetAccountId)) continue;
      const cycle = cycles.get(line.cycleId);
      if (!cycle) continue;
      const counts = line.paidAt
        ? line.paidAt.getTime() >= bill.since.getTime()
        : !cycle.end || cycle.end.getTime() > bill.since.getTime();
      if (!counts) continue;
      const start = cycle.start.getTime();
      if (!owner || start > owner.start) owner = { id: line.cycleId, start };
    }
    if (owner) owners.set(bill.key, owner.id);
  }
  return owners;
}
