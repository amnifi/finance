/**
 * The rows of the AI's answer, each checked against the statement line it
 * cites, and what a statement is refused with.
 */

import { parseAmount } from "./model";
import {
  couldHoldMoney,
  type Direction,
  type Figure,
  firstDay,
  isDated,
  isSummary,
  type Kind,
  type Layout,
  markedAs,
  moneyOn,
  oneLine,
  rowFigures,
  rowLines,
  signed,
} from "./statement-figures";
import type { StatementLine } from "./statement-types";

export const UNREADABLE = "The AI model's answer could not be read.";
export const NO_AMOUNT = "An amount that was read is not printed on its line.";
export const MIXED_UP = "Money in and money out were mixed up on a line.";
export const NO_BALANCE_COLUMN =
  "This statement doesn't show a balance on every line, so it can't be checked.";
export const WRONG_BALANCE =
  "A balance that was read is not the one printed on the statement.";

/**
 * Why a statement was refused. `not_balanced`: every row was read, but the
 * printed totals or running balances don't follow from them.
 */
export type Failure = "unreadable" | "not_balanced";

/** A reason to give up on the statement. */
export class Refused extends Error {
  constructor(
    reason: string,
    readonly failure: Failure = "unreadable",
    /** The table line it is about, when it is about one. */
    readonly at?: number,
  ) {
    super(reason);
  }
}
export const refuse = (
  reason: string,
  failure?: Failure,
  at?: number,
): never => {
  throw new Refused(reason, failure, at);
};

/** A text field of the answer; null when absent. */
export function str(value: unknown, max: number): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const out = oneLine(String(value)).trim().slice(0, max);
  return out && out.toLowerCase() !== "null" ? out : null;
}

/** An amount of the answer without its sign; null for an empty column. */
export function answered(value: unknown): number | null {
  const raw = str(value, 30);
  if (raw === null || raw === "-" || raw === "--") return null;
  const minor = parseAmount(
    raw
      .replace(/^(?:rs\.?|inr)\s*/i, "")
      .replace(/\s*(?:\((?:cr|dr)\)|(?:cr|dr)\.?|-)$/i, ""),
  );
  return minor ?? refuse(UNREADABLE);
}

export type Row = Omit<StatementLine, "position"> & {
  at: number;
  figure: Figure;
};

/** A reference counts only when printed whole, and long enough to mean one. */
function readReference(value: unknown, text: string): string | null {
  const reference = str(value, 60);
  if (!reference || !/^[^\s[\]]{6,}$/.test(reference)) return null;
  if ((reference.match(/\d/g)?.length ?? 0) < 4) return null;
  const escaped = reference.replace(/[\\^$.*+?()[\]{}|]/g, "\\$&");
  return new RegExp(`(?<![0-9a-z])${escaped}(?![0-9a-z])`, "i").test(text)
    ? reference
    : null;
}

/** One row of the answer, checked against the line it cites. */
export function readRow(
  raw: unknown,
  layout: Layout,
  shown: ReadonlySet<number>,
  kind: Kind,
): Row {
  if (!raw || typeof raw !== "object") return refuse(UNREADABLE);
  const entry = raw as Record<string, unknown>;
  const at = Number(entry.line) - 1;
  if (!shown.has(at)) {
    return refuse("A transaction was read from a line that does not exist.");
  }
  const { table } = layout;
  if (!isDated(table[at]) || isSummary(table[at])) {
    return refuse("A line that is not a transaction was read as one.");
  }

  const debit = answered(entry.debit) ?? 0;
  const credit = answered(entry.credit) ?? 0;
  if (debit < 0 || credit < 0 || debit > 0 === credit > 0) {
    return refuse("A line was not clearly money in or money out.");
  }
  const direction = debit > 0 ? "debit" : "credit";

  const { amount: figure, balance } = rowFigures(layout, at, kind);
  if (!figure || figure.minor !== (debit || credit)) return refuse(NO_AMOUNT);
  const mark = markedAs(figure, kind);
  if (mark && mark !== direction) return refuse(MIXED_UP);

  let balanceAfter: number | null = null;
  if (kind === "bank") {
    if (!balance) return refuse(NO_BALANCE_COLUMN);
    const said = answered(entry.balance);
    if (said !== null && Math.abs(said) !== balance.minor) {
      return refuse(WRONG_BALANCE);
    }
    balanceAfter = signed(balance, kind);
  }

  const day = str(entry.date, 10);
  if (!day || firstDay(table[at]) !== day) {
    return refuse("A date that was read is not printed on its line.");
  }

  return {
    at,
    figure,
    day,
    description: str(entry.description, 140) ?? "Statement line",
    reference: readReference(entry.reference, rowLines(table, at).join("\n")),
    direction,
    amount: figure.minor,
    balanceAfter,
  };
}

/** Whether a dated line holds money, so it has to be a row. */
export const isMoneyRow = ({ table, whole, columns }: Layout, at: number) =>
  isDated(table[at]) &&
  !isSummary(table[at]) &&
  (couldHoldMoney(table[at]) ||
    rowLines(table, at).some((l) =>
      moneyOn(l, whole, columns[at]).some((f) => f.minor > 0),
    ));

/** What a line adds to the balance; to what is owed, for a card. */
export const movement = (
  line: { direction: Direction; amount: number },
  kind: Kind,
) =>
  (line.direction === "credit") === (kind === "bank")
    ? line.amount
    : -line.amount;

/**
 * The ways round, oldest row first, that the dates allow: they say which way a
 * statement runs, and within one day it may be either.
 */
export function dateOrders<T extends { day: string }>(lines: T[]): T[][] {
  const first = lines[0].day;
  const last = lines[lines.length - 1].day;
  return [
    ...(first <= last ? [lines] : []),
    ...(first >= last && lines.length > 1 ? [[...lines].reverse()] : []),
  ];
}
