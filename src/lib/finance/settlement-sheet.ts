import { linkState } from "./settlement-match";

/**
 * How the settlement screen reads a sheet: which step each line belongs to,
 * which of the five states it is in, and the figures on the hero. Pure, so
 * the page and the tests share one set of rules.
 */

export type LineKind = "card" | "fixed" | "send";

/** The line's own facts the screen needs; a settlement item satisfies it. */
export type SheetItem = {
  section: "bills" | "budget";
  type: "transaction" | "bill_settlement" | "transfer";
  sendLater: boolean;
  amount: number | null;
  countInTotal: boolean;
  transactionId: string | null;
  matchedAt: Date | null;
  doneAt: Date | null;
  sentAt: Date | null;
};

/** Which step of the salary-day flow a line sits in. */
export function lineKind(
  item: Pick<SheetItem, "type" | "sendLater">,
): LineKind {
  if (item.sendLater) return "send";
  return item.type === "bill_settlement" ? "card" : "fixed";
}

export type LineState =
  | "planned"
  | "suggested"
  | "matched"
  | "waiting"
  /** Paid, and the bank never sent an alert to match. */
  | "noalert"
  | "done";

/** How long a ticked line waits for its bank alert before it stops saying so. */
export const ALERT_WAIT_DAYS = 3;

/** The five states of a payable line. A suggestion only shows on an unpaid one. */
export function lineState(
  item: Pick<SheetItem, "transactionId" | "matchedAt" | "doneAt">,
  hasSuggestion: boolean,
  /** When it was paid and the time now; without them a line only waits. */
  wait?: { paidAt: Date | null; now: Date },
): LineState {
  switch (linkState(item)) {
    case "matched":
      return "matched";
    case "waiting_for_alert":
      return wait?.paidAt &&
        wait.now.getTime() - wait.paidAt.getTime() >
          ALERT_WAIT_DAYS * 86_400_000
        ? "noalert"
        : "waiting";
    case "done_without_payment":
      return "done";
    default:
      return hasSuggestion ? "suggested" : "planned";
  }
}

/**
 * A card bill with nothing owed (a blank or zero amount): shown grey, not
 * tickable, and left out of Pay remaining, its count and its total.
 */
export const nothingDue = (item: Pick<SheetItem, "type" | "amount">): boolean =>
  item.type === "bill_settlement" && (item.amount ?? 0) <= 0;

export const isSettled = (
  item: Pick<SheetItem, "transactionId" | "doneAt">,
): boolean => Boolean(item.transactionId || item.doneAt);

export type HeroFigures = {
  /** Paid card bills and fixed bills, paise. */
  settled: number;
  /** Family money set aside (paid send-later lines), paise. */
  setAside: number;
  /** Card bills and fixed bills still to pay. */
  leftToSettle: number;
  leftCount: number;
  /** Send-later lines not yet set aside. */
  toSetAside: number;
  /** Set aside but not yet sent. */
  toSend: number;
  toSendCount: number;
  /** Everything the sheet commits to: settled, left, set aside and to set aside. */
  total: number;
  settledCount: number;
  settleCount: number;
};

/** The hero's numbers from the sheet's payable lines. Budget lines don't count. */
export function heroFigures(items: readonly SheetItem[]): HeroFigures {
  const f: HeroFigures = {
    settled: 0,
    setAside: 0,
    leftToSettle: 0,
    leftCount: 0,
    toSetAside: 0,
    toSend: 0,
    toSendCount: 0,
    total: 0,
    settledCount: 0,
    settleCount: 0,
  };
  for (const item of items) {
    if (item.section === "budget" || !item.countInTotal) continue;
    const amount = item.amount ?? 0;
    const settled = isSettled(item);
    f.total += amount;
    if (item.sendLater) {
      if (!settled) f.toSetAside += amount;
      else {
        f.setAside += amount;
        if (!item.sentAt) {
          f.toSend += amount;
          f.toSendCount += 1;
        }
      }
      continue;
    }
    // A card with nothing owed is neither to settle nor settled.
    if (!settled && nothingDue(item)) continue;
    f.settleCount += 1;
    if (settled) {
      f.settled += amount;
      f.settledCount += 1;
    } else {
      f.leftToSettle += amount;
      f.leftCount += 1;
    }
  }
  return f;
}

/** "Nov → Dec Settlement": the month being settled, then the one it opens. */
export function cycleTitle(settling: string, opening: string): string {
  return `${shortMonth(settling)} → ${shortMonth(opening)} Settlement`;
}

const short = new Intl.DateTimeFormat("en-IN", {
  month: "short",
  timeZone: "UTC",
});

/** "Nov" from `2026-11`. */
export function shortMonth(month: string): string {
  return short.format(new Date(`${month}-15T12:00:00Z`));
}

/**
 * "Nov bill · Settled in Dec": the bill month is the month of the card's
 * statement, the settling month is the month the payment was made (or, while
 * unpaid, the month the sheet opens). A paid line reads "Paid Dec".
 */
export function billLabel(
  statementDay: string,
  paidAt: Date | null,
  opens: string,
  wallMonth: (d: Date) => string,
): string {
  const bill = shortMonth(statementDay.slice(0, 7));
  return paidAt
    ? `${bill} bill · Paid ${shortMonth(wallMonth(paidAt))}`
    : `${bill} bill · Settled in ${shortMonth(opens)}`;
}

/** What a payment differs from the plan by, as the screen words it. */
export function varianceNote(
  billed: number | null,
  paid: number,
  format: (minor: number) => string,
): string | null {
  if (billed == null || billed === paid) return null;
  const gap = paid - billed;
  return `Billed ${format(billed)} · ${gap > 0 ? `+${format(gap)} over` : `${format(-gap)} short`}`;
}

/**
 * The bills a sheet's card lines already pay, each named by the card the bill
 * is paid to (`billCards`'s head). A line to any card on a shared limit pays
 * that one statement, so it covers the bill, not just the card it names.
 */
export function coveredBills(
  lines: readonly { type: string; targetAccountId: string | null }[],
  pool: ReadonlyMap<string, string>,
): Set<string> {
  return new Set(
    lines.flatMap((l) =>
      l.type === "bill_settlement" && l.targetAccountId
        ? [pool.get(l.targetAccountId) ?? l.targetAccountId]
        : [],
    ),
  );
}

/**
 * Where a transfer may go: any account but a credit card (a card is paid as a
 * bill), loans included so an EMI can pay one down.
 */
export function transferTargets<T extends { type: string }>(
  accounts: readonly T[],
): T[] {
  return accounts.filter((a) => a.type !== "credit_card");
}

/** The unit an amount field is labelled with: ₹ for rupees, else the code. */
export const amountUnit = (currency: string): string =>
  currency === "INR" ? "₹" : currency;
