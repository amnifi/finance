/** What the Statements and Secrets screens decide before they draw. */

import type { Route } from "next";
import { unstable_rethrow } from "next/navigation";
import type { ActionResult } from "@/lib/actions";
import type {
  FinanceAccountType,
  FinanceStatementStatus,
} from "@/lib/db/schema/finance";
import {
  type BalanceMove,
  type CoverView,
  coverOf,
} from "@/lib/finance/balance-cover";
import {
  type AiMailCondition,
  buildGmailQuery,
  parseMailGroup,
} from "@/lib/finance/mail-query";
import {
  amountInputValue,
  formatDayWithYear,
  formatMoney,
} from "@/lib/finance/model";
import { DEFAULT_SORT, sheetHref } from "@/lib/finance/sheet-query";
import type { FixChange, FixEntry } from "@/lib/finance/statement-fix";
import type {
  StatementLineView,
  StatementListItem,
  StatementProblem,
  StatementTransaction,
} from "@/lib/finance/statement-queries";
import type {
  StatementReading,
  StatementReadingLine,
} from "@/lib/finance/statement-types";

/** How far back the action lets "check older statements" go. */
const MONTHS_BACK = 24;

export const STATUS: Record<
  FinanceStatementStatus,
  { label: string; tone: "emerald" | "indigo" | "amber" | "rose" | "slate" }
> = {
  // Only says the PDF was read right; see `reconciliationState`.
  checked: { label: "PDF totals add up", tone: "emerald" },
  reading: { label: "Reading", tone: "indigo" },
  needs_password: { label: "Needs password", tone: "amber" },
  needs_account: { label: "Needs account", tone: "amber" },
  unreadable: { label: "Couldn’t read", tone: "rose" },
  not_balanced: { label: "Doesn’t add up", tone: "rose" },
  failed: { label: "Failed", tone: "rose" },
  duplicate: { label: "Duplicate", tone: "slate" },
  skipped: { label: "Skipped", tone: "slate" },
};

export type ListCount = {
  kind: "matched" | "added" | "unclear" | "books_only" | "before_tracking";
  text: string;
};

/** A checked statement's lines in the list; a count of zero says nothing. */
export function listCounts({
  counts,
  booksOnly,
}: Pick<StatementListItem, "counts" | "booksOnly">): ListCount[] {
  const { matched, added, unclear, beforeTracking } = counts;
  // Said only when it is all there is, so the row isn't left empty.
  const earlier = matched + added + unclear ? 0 : beforeTracking;
  const all: (ListCount & { n: number })[] = [
    {
      kind: "before_tracking",
      n: earlier,
      text: `${earlier} from before you added this account`,
    },
    { kind: "matched", n: matched, text: `${matched} matched` },
    { kind: "added", n: added, text: `${added} added` },
    {
      kind: "unclear",
      n: unclear,
      text: `${unclear} unclear ${unclear === 1 ? "match" : "matches"}`,
    },
    {
      kind: "books_only",
      n: booksOnly ?? 0,
      text: `${booksOnly} in your books, not on the statement`,
    },
  ];
  return all.filter((c) => c.n > 0).map(({ kind, text }) => ({ kind, text }));
}

/**
 * A statement page's sections. A line added or matched whose transaction was
 * deleted is the owner's to decide again, so it is asked with the unclear.
 */
export function groupLines<
  T extends Pick<StatementLineView, "outcome" | "transaction">,
>(lines: T[]) {
  const held = (outcome: "added" | "matched") =>
    lines.filter((l) => l.outcome === outcome && l.transaction);
  return {
    choose: lines.filter(
      (l) =>
        l.outcome === "unclear" ||
        ((l.outcome === "added" || l.outcome === "matched") && !l.transaction),
    ),
    added: held("added"),
    matched: held("matched"),
    beforeTracking: lines.filter((l) => l.outcome === "before_tracking"),
    dismissed: lines.filter((l) => l.outcome === "dismissed"),
  };
}

/** What the owner can do about a statement that wasn't checked. */
export function fixFor(
  status: FinanceStatementStatus,
  source: object | null,
  mailboxRemoved = false,
): "password" | "account" | "retry" | null {
  // The file is read from the mail, so without it nothing can be tried.
  if (!source || mailboxRemoved) return null;
  if (status === "needs_password") return "password";
  // Also when the rule sets one: the statement may name another.
  // A skipped one can still be read for an account.
  if (status === "needs_account" || status === "skipped") return "account";
  // `reading` too: one whose read never queued waits for this.
  return status === "reading" ||
    status === "unreadable" ||
    status === "not_balanced" ||
    status === "failed"
    ? "retry"
    : null;
}

/**
 * What the secret form sends. An edit with an empty field leaves `value` out,
 * which keeps the saved one. Never trimmed: spaces may be part of it.
 */
export function secretInput(
  id: string | null,
  name: string,
  value: string,
): { id: string | null; name: string; value?: string } {
  return id && value === "" ? { id, name } : { id, name, value };
}

type RuleFields = {
  name: string;
  conditions: AiMailCondition;
  accountId: string;
  secretId: string;
};

type RuleBefore = {
  id: string;
  name: string;
  conditions: AiMailCondition;
  accountId: string | null;
  secretId: string | null;
};

/** What the conditions search for: how two trees are told apart. */
const searchOf = (conditions: AiMailCondition): string => {
  const group = parseMailGroup(conditions);
  return group ? buildGmailQuery(group) : "";
};

/** The fields a rule save passes: all of a new one, else only the changed. */
export function ruleChanges(before: RuleBefore | null, form: RuleFields) {
  const next = {
    name: form.name.replace(/\s+/g, " ").trim(),
    conditions: form.conditions,
    accountId: form.accountId || null,
    secretId: form.secretId || null,
  };
  if (!before) return next;
  const changed = Object.fromEntries(
    Object.entries(next).filter(([key, value]) =>
      key === "conditions"
        ? searchOf(next.conditions) !== searchOf(before.conditions)
        : value !== before[key as keyof typeof next],
    ),
  ) as Partial<typeof next>;
  return Object.keys(changed).length > 0 ? { id: before.id, ...changed } : null;
}

const monthFormat = new Intl.DateTimeFormat("en-IN", {
  timeZone: "UTC",
  month: "long",
  year: "numeric",
});

/** This month and the ones before it, newest first. `today` is a day in India. */
export function monthOptions(today: string) {
  const [year, month] = today.split("-").map(Number);
  return Array.from({ length: MONTHS_BACK + 1 }, (_, back) => {
    const date = new Date(Date.UTC(year, month - 1 - back, 1));
    return {
      value: date.toISOString().slice(0, 7),
      label: monthFormat.format(date),
    };
  });
}

export function periodText(
  start: string | null,
  end: string | null,
): string | null {
  if (!start || !end) return null;
  return start.slice(0, 7) === end.slice(0, 7)
    ? `${Number(start.slice(8))}–${formatDayWithYear(end)}`
    : `${formatDayWithYear(start)} – ${formatDayWithYear(end)}`;
}

/** The `?page=` of the statements list. */
export function pageNumber(param: string | string[] | undefined): number {
  const page = typeof param === "string" ? Number(param) : 1;
  return Number.isSafeInteger(page) && page > 0 ? page : 1;
}

/** The account a statement is for, or what the PDF or its file calls it. */
export function statementTitle(
  statement: Pick<
    StatementListItem,
    "accountName" | "accountLast4" | "fileName"
  > & { accountHint?: string | null },
): string {
  const { accountName, accountLast4, accountHint, fileName } = statement;
  if (!accountName) return accountHint ?? fileName;
  return accountLast4 ? `${accountName} ··${accountLast4}` : accountName;
}

export function reviewHref(accountId: string): Route {
  return `/app/finance/transactions?status=needs_review&account=${encodeURIComponent(accountId)}` as Route;
}

/** Where a statement's page lists the entries it lacks. */
export const BOOKS_ONLY_ID = "books-only";

/** The Transactions page narrowed to one entry: its day and its amount. */
export function entryHref({
  day,
  amount,
}: Pick<StatementTransaction, "day" | "amount">): Route {
  return sheetHref(
    "/app/finance/transactions",
    { from: day, until: day, amount: amountInputValue(amount) },
    DEFAULT_SORT,
  ) as Route;
}

export const DISCONNECTED =
  "The Gmail account this came from was disconnected. Connect it again, then check this rule’s older statements.";
const DISCONNECTED_OFF =
  "The Gmail account this came from was disconnected. Connect it again and turn this rule on, then check its older statements.";
export const REMOVED_SENDER =
  "The rule was removed. Add one like it, then check its older statements.";
const REMOVED_BOTH =
  "The rule and the Gmail account for this were removed. Connect the account and add the rule again, then check its older statements.";
const SKIPPED =
  "You skipped this account, so it isn’t compared with your books. To read it after all, choose its account.";
const THREW = "That didn’t work. Check your connection and try again.";

/** The one sentence a statement that wasn't checked shows. */
export function problemText(
  statement: Pick<StatementListItem, "status" | "error" | "sourceId"> & {
    mailboxRemoved?: boolean;
  },
  fix?: string,
  ruleOff = false,
): string {
  if (statement.status === "skipped") return SKIPPED;
  if (!statement.sourceId) {
    return statement.mailboxRemoved ? REMOVED_BOTH : REMOVED_SENDER;
  }
  if (statement.mailboxRemoved) {
    return ruleOff ? DISCONNECTED_OFF : DISCONNECTED;
  }
  return statement.error ?? fix ?? "No reason was recorded.";
}

/** Whether "Read again" still waits for a choice. */
export function retryBlocked(
  fix: "password" | "account" | "retry",
  chosen: {
    secretId: string;
    accountId: string;
    ruleSecretId: string | null;
  },
): boolean {
  if (fix === "account") return !chosen.accountId;
  if (fix === "retry") return false;
  // "new" is a secret still being typed.
  return chosen.secretId === "new" || !(chosen.secretId || chosen.ruleSecretId);
}

/**
 * Where focus goes once `gone` has left a list: the next of `before` still
 * there, else the first. Null when none is left.
 */
export function nextToFocus(
  before: string[],
  gone: string,
  now: string[],
): string | null {
  const after = before.slice(before.indexOf(gone) + 1);
  return after.find((id) => now.includes(id)) ?? now[0] ?? null;
}

/**
 * What a screen reader hears as rows finish being read. `seen` holds the rows
 * seen being read, so paging away from one says nothing. A null notice keeps
 * what was said; "" clears it, to be said again next time.
 */
export function readingNotice(
  seen: ReadonlySet<string>,
  rows: Pick<StatementListItem, "id" | "status" | "mailboxRemoved">[],
): { seen: Set<string>; notice: string | null } {
  const next = new Set(seen);
  let started = false;
  let finished = false;
  for (const row of rows) {
    if (isReading(row)) {
      started ||= !next.has(row.id);
      next.add(row.id);
    } else if (row.status !== "reading" && next.delete(row.id)) {
      finished = true;
    }
  }
  return {
    seen: next,
    notice: finished ? "Finished reading a statement." : started ? "" : null,
  };
}

export function emptySteps(hasGmail: boolean): string[] {
  return [
    ...(hasGmail ? [] : ["Connect Gmail."]),
    "Save a PDF password in Settings if the bank requires one.",
    "In Settings, open Statement rules and choose “New rule”.",
    "For previous months, choose “Import previous statements” on that rule.",
  ];
}

export function balanceLabels(
  type: FinanceAccountType | undefined,
): [string, string] {
  return type === "credit_card"
    ? ["Previous due", "Total due"]
    : ["Opening balance", "Closing balance"];
}

/** Runs a server action from a click; a thrown one reads like a refusal. */
export async function attempt<T = undefined>(
  action: () => Promise<ActionResult<T>>,
): Promise<ActionResult<T>> {
  try {
    return await action();
  } catch (error) {
    // A redirect (signed out) is Next's to carry out.
    unstable_rethrow(error);
    return { ok: false, error: THREW };
  }
}

/** The button beside a count in the list, only when it has something to do. */
export function countAction(
  kind: ListCount["kind"],
  { accountId, counts }: Pick<StatementListItem, "accountId" | "counts">,
): "review" | "choose" | "show" | null {
  if (kind === "unclear") return "choose";
  if (kind === "books_only") return "show";
  return kind === "added" && accountId && counts.addedToReview > 0
    ? "review"
    : null;
}

export function sidedAmount(
  amount: number,
  direction: StatementLineView["direction"],
  currency?: string,
): string {
  return `${formatMoney(amount, currency)} ${direction === "debit" ? "out" : "in"}`;
}

const signed = (amount: number, direction: FixEntry["direction"]) =>
  direction === "debit" ? -amount : amount;

/** What correcting an entry changes. */
export function changeText(entry: FixEntry, change: FixChange): string {
  const parts = [
    change.amount !== undefined &&
      `the amount from ${formatMoney(entry.amount)} to ${formatMoney(change.amount)}`,
    change.direction &&
      `it to money ${change.direction === "debit" ? "out" : "in"}, clearing its category`,
    change.day &&
      `the date from ${formatDayWithYear(entry.day)} to ${formatDayWithYear(change.day)}`,
  ].filter(Boolean);
  return `Changes ${parts.join(", and ")}.`;
}

type Moved = Pick<
  StatementTransaction,
  "amount" | "direction" | "day" | "recordedAt"
>;

/** What confirming an added line does to its account's balance. */
export const confirmMove = (tx: Moved): BalanceMove => ({
  delta: signed(tx.amount, tx.direction),
  day: tx.day,
  recordedAt: null,
  waiting: true,
});

export const deleteMove = (tx: Moved): BalanceMove => ({
  delta: -signed(tx.amount, tx.direction),
  day: tx.day,
  recordedAt: tx.recordedAt,
});

export const correctMove = (tx: Moved, change: FixChange): BalanceMove => ({
  delta:
    signed(change.amount ?? tx.amount, change.direction ?? tx.direction) -
    signed(tx.amount, tx.direction),
  day: change.day ?? tx.day,
  recordedAt: tx.recordedAt,
});

type Period = Pick<StatementListItem, "periodStart" | "periodEnd">;

const balanceAt = (view: CoverView, { periodStart, periodEnd }: Period) =>
  view.statements.find((s) => s.start === periodStart && s.end === periodEnd);

/** The books beside the bank on the statement's last day; null for a card. */
export function booksText(
  view: CoverView | null,
  period: Period,
): { label: string; books: string; note: string; agrees: boolean } | null {
  const at = view && balanceAt(view, period);
  if (!at) return null;
  const off = at.books - at.bank;
  return {
    label: `Your books, ${formatDayWithYear(at.end)}`,
    books: formatMoney(at.books),
    note:
      off === 0
        ? "Same as the bank"
        : `${formatMoney(Math.abs(off))} ${off > 0 ? "more" : "less"} than the bank`,
    agrees: off === 0,
  };
}

/** The balance before and after a fix, in words; null for a card. */
export function effectText(
  view: CoverView | null,
  period: Period,
  move: BalanceMove,
): string | null {
  const at = view && balanceAt(view, period);
  if (!at) return null;
  if (move.delta === 0) return "Your balance stays the same.";
  const booksGo = (by: number) =>
    `On ${formatDayWithYear(at.end)} your books go from ${formatMoney(at.books)} to ${formatMoney(at.books + by)}. ${
      at.books + by === at.bank
        ? "That is what the bank says."
        : `The bank says ${formatMoney(at.bank)}.`
    }`;
  const cover = coverOf(view, move);
  if (!cover) return booksGo(move.delta);
  const { check, amount } = cover;
  const left = check.amount - amount;
  const side = (value: number) => (value < 0 ? "missing" : "found");
  const change =
    left === 0
      ? "is removed"
      : `goes from ${formatMoney(Math.abs(check.amount))} ${side(check.amount)} to ${formatMoney(Math.abs(left))} ${side(left)}`;
  const whose = `the balance check of ${formatDayWithYear(check.day)} already counts`;
  const whole = amount === move.delta;
  // A check dated after the statement leaves the statement's own days moved.
  const later = check.day > at.end;
  const said = whole
    ? `Your balance ${later ? "today " : ""}stays the same: ${whose} this, so it ${change}.`
    : `Your balance moves by ${formatMoney(Math.abs(move.delta - amount))}: ${whose} ${formatMoney(Math.abs(amount))} of this, so it ${change}.`;
  return whole && !later
    ? said
    : `${said} ${booksGo(later ? move.delta : move.delta - amount)}`;
}

/** What a refused statement read, or only what is wrong with it. */
export function readingShown(
  { balances, lines }: StatementReading,
  onlyProblems: boolean,
) {
  const wrong = {
    balances: balances.filter((b) => b.problem !== null),
    lines: lines.filter((l) => l.problem !== null),
  };
  return {
    ...(onlyProblems ? wrong : { balances, lines }),
    problems: wrong.balances.length + wrong.lines.length,
  };
}

/** A read line's amount; either half may be missing from a bad one. */
export function readAmount({
  amount,
  direction,
}: Pick<StatementReadingLine, "amount" | "direction">): string {
  if (amount === null) return "No amount";
  return direction ? sidedAmount(amount, direction) : formatMoney(amount);
}

/** The balance printed on a read line, and what it should be if not that. */
export function runningText({
  balanceAfter,
  expected,
}: Pick<StatementReadingLine, "balanceAfter" | "expected">): string | null {
  if (balanceAfter === null) return null;
  const printed = `Balance ${formatMoney(balanceAfter)}`;
  return expected === null || expected === balanceAfter
    ? printed
    : `${printed}, expected ${formatMoney(expected)}`;
}

/** Being read now: one whose Gmail account was removed never will be. */
export function isReading({
  status,
  mailboxRemoved,
  sourceId,
}: Pick<StatementListItem, "status" | "mailboxRemoved"> & {
  sourceId?: string | null;
}): boolean {
  return status === "reading" && !mailboxRemoved && sourceId !== null;
}

/** Whether it can be deleted: not while something may still be reading it. */
export function canDelete(
  statement: Pick<StatementListItem, "status" | "mailboxRemoved" | "sourceId">,
): boolean {
  return !isReading(statement) || !statement.sourceId;
}

export const statementsText = (n: number) =>
  n === 1 ? "1 statement" : `${n} statements`;

/** What the toast says once statements are deleted. */
export function deletedNotice(deleted: number, stillReading: number) {
  return {
    title:
      deleted === 1 ? "Statement deleted" : `${deleted} statements deleted`,
    ...(stillReading > 0 && {
      description: `${statementsText(stillReading)} still being read ${stillReading === 1 ? "was" : "were"} left.`,
    }),
  };
}

/** One statement in words, to tell it from another of its account. */
export const statementNamed = (
  statement: Parameters<typeof statementTitle>[0] &
    Pick<StatementListItem, "periodStart" | "periodEnd" | "receivedDay">,
) =>
  `${statementTitle(statement)}, ${periodText(statement.periodStart, statement.periodEnd) ?? `received ${formatDayWithYear(statement.receivedDay)}`}`;

/** The words under a statement's name on Mail's Overview. */
export function overviewDetail(
  problem: Pick<StatementProblem, "status" | "error" | "fix" | "ruleName"> & {
    sourceId: string;
  },
): string {
  let text = problemText(problem, problem.fix);
  if (problem.status === "not_balanced" && !/nothing was changed/i.test(text)) {
    text = `${text} Nothing was changed.`;
  }
  return `${text} From ${problem.ruleName}.`;
}

/** Where focus was when a choice on a line was made. */
export type LineAction = {
  line: string;
  /** The section the line was in, and its lines then. */
  from: "choose" | "dismissed";
  order: string[];
};

/**
 * Where focus belongs once the choice is saved: the line if it stayed, else
 * the next of its section. After the last choice, the section's heading;
 * after the last dismissed line, the statement's title.
 */
export function focusAfter(
  { line, from, order }: LineAction,
  lines: { choose: string[]; dismissed: string[] },
): { to: "line"; id: string } | { to: "choices" | "title" } {
  const now = lines[from];
  if (now.includes(line)) return { to: "line", id: line };
  const next = nextToFocus(order, line, now);
  if (next) return { to: "line", id: next };
  return { to: from === "choose" ? "choices" : "title" };
}

/** Whether focus was dropped, rather than moved somewhere by the person. */
export function focusLost(): boolean {
  const active = document.activeElement;
  return !active || active === document.body;
}

/** `when` is formatted on the server, in the finance zone. */
export function lastCheckedText(when: string | null): string {
  return when ? `Last checked ${when}` : "Not checked yet";
}

/** For a change that was saved while its check or read couldn't be queued. */
export function startNotice(
  kind: "rule" | "secret",
  started: boolean,
  ruleOn = true,
): string | null {
  if (started) return null;
  return kind === "rule" && ruleOn
    ? "Saved, but the check couldn’t start. Run “Import previous statements” in a few minutes."
    : "Saved, but the check couldn’t start. Use “Try again” on the statement.";
}

/**
 * Whether the statement page shows why, and what to do. While reading there is
 * only a button to offer, and only once it has been a while.
 */
export function problemShown(
  statement: Pick<StatementListItem, "status" | "mailboxRemoved">,
  fix: ReturnType<typeof fixFor>,
  slow: boolean,
): boolean {
  if (statement.status === "checked") return false;
  return isReading(statement) ? fix !== null && slow : true;
}

/** Whether to look for results after a rule was saved: only if checked. */
export function watchAfterSave(enabled: boolean, started: boolean): boolean {
  return enabled && started;
}

/**
 * Where a statement stands against the books. A PDF whose totals add up
 * (`checked`) is reconciled only once nothing is left to decide on it.
 */
export type ReconciliationState =
  | "unresolved"
  | "blocked"
  | "processing"
  | "reconciled"
  | "skipped";

/** Most urgent first: the order statements are listed in. */
export const RECONCILIATION_ORDER: ReconciliationState[] = [
  "unresolved",
  "blocked",
  "processing",
  "reconciled",
  "skipped",
];

export const RECONCILIATION: Record<
  ReconciliationState,
  {
    label: string;
    heading: string;
    tone: "emerald" | "indigo" | "amber" | "rose" | "slate";
  }
> = {
  unresolved: {
    label: "Unresolved",
    heading: "Needs your decision",
    tone: "amber",
  },
  blocked: { label: "Blocked", heading: "Blocked", tone: "rose" },
  processing: { label: "Processing", heading: "Processing", tone: "indigo" },
  reconciled: { label: "Reconciled", heading: "Reconciled", tone: "emerald" },
  skipped: { label: "Skipped", heading: "Skipped by you", tone: "slate" },
};

type Standing = Pick<
  StatementListItem,
  "status" | "mailboxRemoved" | "counts" | "booksOnly" | "lost"
> & { sourceId?: string | null };

/**
 * What is left on a checked statement. Each entry counts once: a line to
 * decide has no entry, one to confirm has one, and an entry only in Finance
 * has no line.
 */
export function openItems({ counts, booksOnly }: Standing) {
  const toDecide = counts.unclear;
  const toConfirm = counts.addedToReview;
  const onlyInFinance = booksOnly ?? 0;
  return {
    toDecide,
    toConfirm,
    onlyInFinance,
    total: toDecide + toConfirm + onlyInFinance + (counts.linkedToReview ?? 0),
  };
}

export function reconciliationState(statement: Standing): ReconciliationState {
  if (statement.status === "skipped") return "skipped";
  if (isReading(statement)) return "processing";
  // A checked one that can't be compared (no account) proves nothing.
  if (statement.status !== "checked" || statement.booksOnly === null) {
    return "blocked";
  }
  return openItems(statement).total > 0 ? "unresolved" : "reconciled";
}

export function openText(statement: Standing): string {
  const { toDecide, toConfirm, onlyInFinance } = openItems(statement);
  const lost = statement.lost ?? 0;
  return [
    toDecide > 0 &&
      `${toDecide} ${toDecide === 1 ? "line" : "lines"} to decide${lost > 0 ? ` (${lost} with a deleted entry)` : ""}`,
    toConfirm > 0 &&
      `${toConfirm} ${toConfirm === 1 ? "addition" : "additions"} to confirm`,
    statement.counts.linkedToReview &&
      `${statement.counts.linkedToReview} linked for review`,
    onlyInFinance > 0 && `${onlyInFinance} only in Finance`,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** How an entry differs from the bank line it is set beside. */
export function compareText(
  line: Pick<StatementLineView, "amount" | "direction" | "day">,
  entry: Pick<StatementTransaction, "amount" | "direction" | "day"> & {
    currency?: string;
  },
): string {
  const gap = entry.amount - line.amount;
  const days = Math.round(
    (Date.parse(entry.day) - Date.parse(line.day)) / 86_400_000,
  );
  const amount =
    entry.currency && entry.currency !== "INR"
      ? `Entry is in ${entry.currency}`
      : gap === 0
        ? "Same amount"
        : `${formatMoney(Math.abs(gap))} ${gap > 0 ? "more" : "less"} in Finance`;
  const date =
    days === 0
      ? "same date"
      : `dated ${Math.abs(days)} ${Math.abs(days) === 1 ? "day" : "days"} ${days > 0 ? "later" : "earlier"}`;
  return [
    amount,
    entry.direction !== line.direction && "opposite direction",
    date,
  ]
    .filter(Boolean)
    .join(" · ");
}
