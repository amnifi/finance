/**
 * What the pages and tools read about statement rules and statements. No
 * read here returns a password, or anything about one but its name. Amounts
 * are minor units.
 */

import {
  and,
  asc,
  count,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  type SQL,
  sql,
} from "drizzle-orm";
import { db } from "@/lib/db";
import {
  type FinanceStatementLine,
  type FinanceStatementStatus,
  type FinanceTransaction,
  financeAccounts,
  financeSecrets,
  financeStatementLines,
  financeStatementSources,
  financeStatements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { loadCoverView } from "./balance-check";
import type { CoverView } from "./balance-cover";
import type { AiMailCondition } from "./mail-query";
import { financeDayKey } from "./model";
import { poolMembersOf } from "./settlement-link";
import { asFixLine, type FixSuggestion, suggestFixes } from "./statement-fix";
import { compareStatement } from "./statement-importer";
import { mayBeNext } from "./statement-match";
import type { StatementReading } from "./statement-types";

/** Statements one list call returns at most: each checked one is compared. */
const LIST_MAX = 10;
/** Statements the Mail overview names at most. */
const PROBLEMS_MAX = 50;

export type StatementSourceView = {
  id: string;
  name: string;
  /** Which mail it takes (`parseStatementRule`). */
  conditions: AiMailCondition;
  /** Null: the account is found from each statement. */
  accountId: string | null;
  accountName: string | null;
  accountLast4: string | null;
  secretId: string | null;
  secretName: string | null;
  enabled: boolean;
  /** When a check of this rule's mail last finished. */
  lastCheckedAt: Date | null;
  /** What that check couldn't do, in words for the owner. */
  lastError: string | null;
};

export async function listStatementSources(
  ownerId: string,
): Promise<StatementSourceView[]> {
  const s = financeStatementSources;
  return db
    .select({
      id: s.id,
      name: s.name,
      conditions: s.conditions,
      accountId: s.accountId,
      accountName: financeAccounts.name,
      accountLast4: financeAccounts.last4,
      secretId: s.secretId,
      secretName: financeSecrets.name,
      enabled: s.enabled,
      lastCheckedAt: s.lastCheckedAt,
      lastError: s.lastError,
    })
    .from(s)
    .leftJoin(financeAccounts, eq(financeAccounts.id, s.accountId))
    .leftJoin(financeSecrets, eq(financeSecrets.id, s.secretId))
    .where(eq(s.userId, ownerId))
    .orderBy(asc(s.name), asc(s.createdAt));
}

/** How many of a statement's lines came out each way. */
export type StatementCounts = Record<
  | "matched"
  | "added"
  | "unclear"
  | "beforeTracking"
  | "dismissed"
  /** Added lines whose transaction still waits for review. */
  | "addedToReview",
  number
>;

export type StatementListItem = {
  id: string;
  /** Null once the rule was removed. */
  sourceId: string | null;
  ruleName: string | null;
  status: FinanceStatementStatus;
  error: string | null;
  fileName: string;
  /** How a PDF of several accounts names this one; null for a PDF of one. */
  accountHint: string | null;
  /** The day the mail arrived, `YYYY-MM-DD` in India. */
  receivedDay: string;
  accountId: string | null;
  accountName: string | null;
  accountLast4: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  /** A bank's closing balance or a card's total due, in minor units. */
  closing: number | null;
  counts: StatementCounts;
  /** Not read yet and its Gmail account was removed, so it never will be. */
  mailboxRemoved: boolean;
  /** Rows the books have and the statement doesn't; null unless checked. */
  booksOnly: number | null;
};

const outcomes = (outcome: FinanceStatementLine["outcome"]) =>
  sql<number>`count(*) filter (where ${financeStatementLines.outcome} = ${outcome})`.mapWith(
    Number,
  );

/**
 * A line added or matched whose transaction was deleted is in no books, so it
 * counts with the unclear ones. `held` also says which of the two it was.
 */
const held = (outcome: "added" | "matched") =>
  sql<number>`count(${financeTransactions.id}) filter (where ${financeStatementLines.outcome} = ${outcome})`.mapWith(
    Number,
  );
const toChoose =
  sql<number>`count(*) filter (where ${financeStatementLines.outcome} = 'unclear' or (${financeStatementLines.outcome} in ('added', 'matched') and ${financeTransactions.id} is null))`.mapWith(
    Number,
  );

/** Statements as a list shows them, newest first, counted in one query. */
function statementRows(where: SQL | undefined, limit: number, offset: number) {
  const s = financeStatements;
  return db
    .select({
      id: s.id,
      sourceId: s.sourceId,
      mailboxId: s.mailboxId,
      ruleName: financeStatementSources.name,
      status: s.status,
      error: s.error,
      fileName: s.fileName,
      accountHint: s.accountHint,
      receivedAt: s.receivedAt,
      accountId: s.accountId,
      accountName: financeAccounts.name,
      accountLast4: financeAccounts.last4,
      periodStart: s.periodStart,
      periodEnd: s.periodEnd,
      opening: s.opening,
      closing: s.closing,
      matched: held("matched"),
      added: held("added"),
      unclear: toChoose,
      beforeTracking: outcomes("before_tracking"),
      dismissed: outcomes("dismissed"),
      addedToReview:
        sql<number>`count(*) filter (where ${financeStatementLines.outcome} = 'added' and ${financeTransactions.status} = 'needs_review')`.mapWith(
          Number,
        ),
    })
    .from(s)
    .leftJoin(
      financeStatementSources,
      eq(financeStatementSources.id, s.sourceId),
    )
    .leftJoin(financeAccounts, eq(financeAccounts.id, s.accountId))
    .leftJoin(
      financeStatementLines,
      eq(financeStatementLines.statementId, s.id),
    )
    .leftJoin(
      financeTransactions,
      eq(financeTransactions.id, financeStatementLines.transactionId),
    )
    .where(where)
    .groupBy(s.id, financeStatementSources.id, financeAccounts.id)
    .orderBy(desc(s.receivedAt), desc(s.id))
    .limit(limit)
    .offset(offset);
}

function listItem({
  receivedAt,
  opening,
  matched,
  added,
  unclear,
  beforeTracking,
  dismissed,
  addedToReview,
  mailboxId,
  ...row
}: Awaited<ReturnType<typeof statementRows>>[number]) {
  return {
    ...row,
    receivedDay: financeDayKey(receivedAt),
    mailboxRemoved: row.status !== "checked" && mailboxId === null,
    counts: {
      matched,
      added,
      unclear,
      beforeTracking,
      dismissed,
      addedToReview,
    },
  };
}

/**
 * A duplicate is the same file as a statement already shown. One the owner
 * deleted shows only in the list of those.
 */
const shownTo = (ownerId: string, deleted = false) =>
  and(
    eq(financeStatements.userId, ownerId),
    ne(financeStatements.status, "duplicate"),
    deleted
      ? isNotNull(financeStatements.deletedAt)
      : isNull(financeStatements.deletedAt),
  );

/**
 * Newest first. `total` counts every statement the pages of this list hold.
 * `deleted` lists the ones the owner deleted instead.
 */
export async function listStatements(
  ownerId: string,
  {
    limit,
    offset,
    deleted = false,
  }: { limit: number; offset: number; deleted?: boolean },
): Promise<{ statements: StatementListItem[]; total: number }> {
  const [rows, [{ total }]] = await Promise.all([
    statementRows(
      shownTo(ownerId, deleted),
      Math.min(Math.max(Math.trunc(limit) || 0, 1), LIST_MAX),
      Math.max(Math.trunc(offset) || 0, 0),
    ),
    db
      .select({ total: count() })
      .from(financeStatements)
      .where(shownTo(ownerId, deleted)),
  ]);
  const statements = await Promise.all(
    rows.map(async (row) => {
      const compared =
        row.status === "checked"
          ? await compareStatement(ownerId, row.id)
          : null;
      return {
        ...listItem(row),
        booksOnly: compared?.booksOnly.length ?? null,
      };
    }),
  );
  return { total, statements };
}

/** A transaction as a statement shows it. */
export type StatementTransaction = {
  id: string;
  /** `YYYY-MM-DD` in India. */
  day: string;
  description: string;
  /** Minor units of `currency`. */
  amount: number;
  currency: string;
  /** Money out of or into the statement's account. */
  direction: FinanceTransaction["direction"];
  type: FinanceTransaction["type"];
  /** When it was put in the books, as an ISO time. */
  recordedAt: string;
  /** The account it was paid from or received into. */
  accountName: string | null;
  status: FinanceTransaction["status"];
};

export type StatementLineView = {
  id: string;
  day: string;
  description: string;
  reference: string | null;
  direction: FinanceStatementLine["direction"];
  amount: number;
  balanceAfter: number | null;
  outcome: FinanceStatementLine["outcome"];
  /** The transaction it was matched or added as. */
  transaction: StatementTransaction | null;
  /** What an unclear line could be today. */
  candidates: StatementTransaction[];
};

/** An entry the statement lacks, with the fix that plainly explains it. */
export type BooksOnlyEntry = StatementTransaction & {
  mayBeNext: boolean;
  suggestion: FixSuggestion | null;
};

export type StatementDetail = Omit<StatementListItem, "booksOnly"> & {
  opening: number | null;
  balanceCheckInPeriod: boolean;
  /** In printed order; empty unless the statement is checked. */
  lines: StatementLineView[];
  /** `mayBeNext`: in the period's last days, so it may be on the next one. */
  booksOnly: BooksOnlyEntry[];
  /** Entries the statement lacks that the owner chose to keep. */
  kept: StatementTransaction[];
  /**
   * Its account's books beside the bank, and the balance checks in them; null
   * for a card, or unless the statement is checked.
   */
  balance: CoverView | null;
  /** What a refused statement read, unproven; null for any other. */
  reading: StatementReading | null;
};

/**
 * The transactions by id, each as the statement's accounts see it. A transfer
 * between two cards of one bill is on both sides: `line` then says which, and
 * with no line it is the paying side.
 */
async function shortTransactions(
  ownerId: string,
  accounts: string[],
  ids: string[],
) {
  type Line = FinanceTransaction["direction"];
  type Find = (id: string, line?: Line) => StatementTransaction | null;
  if (ids.length === 0) return (() => null) as Find;
  const t = financeTransactions;
  const rows = await db
    .select({
      id: t.id,
      occurredAt: t.occurredAt,
      createdAt: t.createdAt,
      description: t.description,
      amount: t.amount,
      currency: t.currency,
      direction: t.direction,
      type: t.type,
      accountId: t.accountId,
      settledAccountId: t.settledAccountId,
      accountName: financeAccounts.name,
      status: t.status,
    })
    .from(t)
    .leftJoin(financeAccounts, eq(financeAccounts.id, t.accountId))
    .where(and(eq(t.userId, ownerId), inArray(t.id, ids)));
  const found = new Map(rows.map((row) => [row.id, row]));
  const on = (id: string | null) => id !== null && accounts.includes(id);
  const find: Find = (id, line) => {
    const row = found.get(id);
    if (!row) return null;
    const {
      occurredAt,
      createdAt,
      accountId,
      settledAccountId,
      direction,
      ...rest
    } = row;
    const received = on(settledAccountId);
    return {
      ...rest,
      day: financeDayKey(occurredAt),
      recordedAt: createdAt.toISOString(),
      direction: !received
        ? direction
        : on(accountId)
          ? (line ?? direction)
          : "credit",
    };
  };
  return find;
}

/** Null when the owner has no such statement, deleted it, or it is a duplicate. */
export async function getStatement(
  ownerId: string,
  id: string,
): Promise<StatementDetail | null> {
  const [row] = await statementRows(
    and(shownTo(ownerId), eq(financeStatements.id, id)),
    1,
    0,
  );
  if (!row) return null;
  const statement = { ...listItem(row), opening: row.opening };
  const compared =
    row.status === "checked" ? await compareStatement(ownerId, id) : null;
  if (!compared) {
    // Only of a refusal: while it is read again, the last one says nothing.
    const [kept] = await db
      .select({ reading: financeStatements.reading })
      .from(financeStatements)
      .where(
        and(
          shownTo(ownerId),
          eq(financeStatements.id, id),
          inArray(financeStatements.status, ["unreadable", "not_balanced"]),
        ),
      );
    return {
      ...statement,
      balanceCheckInPeriod: false,
      lines: [],
      booksOnly: [],
      kept: [],
      balance: null,
      reading: kept?.reading ?? null,
    };
  }

  const stored = await db
    .select()
    .from(financeStatementLines)
    .where(
      and(
        eq(financeStatementLines.userId, ownerId),
        eq(financeStatementLines.statementId, id),
      ),
    )
    .orderBy(asc(financeStatementLines.position));
  const candidates = new Map(compared.lines.map((l) => [l.id, l.candidates]));
  const accounts = row.accountId
    ? await poolMembersOf(db, ownerId, row.accountId)
    : [];
  const find = await shortTransactions(ownerId, accounts, [
    ...new Set([
      ...stored.flatMap((l) => l.transactionId ?? []),
      ...compared.lines.flatMap((l) => l.candidates),
      ...compared.booksOnly,
      ...compared.kept,
    ]),
  ]);
  const these = (ids: string[], line?: FinanceStatementLine["direction"]) =>
    ids.flatMap((tx) => find(tx, line) ?? []);

  const lines: StatementLineView[] = stored.map((line) => ({
    id: line.id,
    day: line.day,
    description: line.description,
    reference: line.reference,
    direction: line.direction,
    amount: line.amount,
    balanceAfter: line.balanceAfter,
    outcome: line.outcome,
    transaction: line.transactionId
      ? find(line.transactionId, line.direction)
      : null,
    candidates: these(candidates.get(line.id) ?? [], line.direction),
  }));
  const booksOnly = these(compared.booksOnly);
  const suggestions = suggestFixes(booksOnly, lines.map(asFixLine));

  return {
    ...statement,
    balanceCheckInPeriod: compared.balanceCheckInPeriod,
    lines,
    booksOnly: booksOnly.map((tx) => ({
      ...tx,
      // A compared statement has a period.
      mayBeNext: mayBeNext(tx.day, row.periodEnd as string),
      suggestion: suggestions.get(tx.id) ?? null,
    })),
    kept: these(compared.kept),
    balance: row.accountId
      ? await loadCoverView(db, ownerId, row.accountId)
      : null,
    reading: null,
  };
}

/** What to do about each status that waits on the owner. */
const FIXES = {
  needs_password: "Choose or update the saved password for this rule.",
  needs_account: "Choose which account this statement is for.",
  unreadable: "Try reading it again, or check this statement by hand.",
  not_balanced:
    "Nothing was changed. Try reading it again, or check this statement by hand.",
  failed: "Read it again.",
} satisfies Partial<Record<FinanceStatementStatus, string>>;

export type StatementProblem = {
  id: string;
  sourceId: string;
  ruleName: string;
  status: keyof typeof FIXES;
  /** What went wrong. */
  error: string | null;
  /** What the owner should do. */
  fix: string;
  fileName: string;
  accountHint: string | null;
  receivedDay: string;
  accountName: string | null;
  accountLast4: string | null;
};

/**
 * Statements waiting on the owner, newest first. One whose rule or mailbox
 * was removed has no fix here: only a later check of its mail can take it over.
 */
export async function statementProblems(
  ownerId: string,
): Promise<StatementProblem[]> {
  const s = financeStatements;
  const rows = await db
    .select({
      id: s.id,
      sourceId: financeStatementSources.id,
      ruleName: financeStatementSources.name,
      status: s.status,
      error: s.error,
      fileName: s.fileName,
      accountHint: s.accountHint,
      receivedAt: s.receivedAt,
      accountName: financeAccounts.name,
      accountLast4: financeAccounts.last4,
    })
    .from(s)
    .innerJoin(
      financeStatementSources,
      eq(financeStatementSources.id, s.sourceId),
    )
    .leftJoin(financeAccounts, eq(financeAccounts.id, s.accountId))
    .where(
      and(
        eq(s.userId, ownerId),
        isNull(s.deletedAt),
        isNotNull(s.mailboxId),
        inArray(s.status, Object.keys(FIXES) as (keyof typeof FIXES)[]),
      ),
    )
    .orderBy(desc(s.receivedAt), desc(s.id))
    .limit(PROBLEMS_MAX);
  return rows.map(({ receivedAt, ...row }) => {
    const status = row.status as keyof typeof FIXES;
    return {
      ...row,
      status,
      fix: FIXES[status],
      receivedDay: financeDayKey(receivedAt),
    };
  });
}
