/**
 * What the pages and tools read about statement senders and statements. No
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
  ne,
  sql,
} from "drizzle-orm";
import { db } from "@/lib/db";
import {
  type FinanceStatementLine,
  type FinanceStatementStatus,
  financeAccounts,
  financeSecrets,
  financeStatementLines,
  financeStatementSources,
  financeStatements,
} from "@/lib/db/schema/finance";
import { financeDayKey } from "./model";

/** Statements one list call returns at most. */
const LIST_MAX = 100;
/** Statements the Mail overview names at most. */
const PROBLEMS_MAX = 50;

export type StatementSourceView = {
  id: string;
  sender: string;
  subjectWords: string | null;
  /** Null: the account is found from each statement. */
  accountId: string | null;
  accountName: string | null;
  accountLast4: string | null;
  secretId: string | null;
  secretName: string | null;
  enabled: boolean;
};

export async function listStatementSources(
  ownerId: string,
): Promise<StatementSourceView[]> {
  const s = financeStatementSources;
  return db
    .select({
      id: s.id,
      sender: s.sender,
      subjectWords: s.subjectWords,
      accountId: s.accountId,
      accountName: financeAccounts.name,
      accountLast4: financeAccounts.last4,
      secretId: s.secretId,
      secretName: financeSecrets.name,
      enabled: s.enabled,
    })
    .from(s)
    .leftJoin(financeAccounts, eq(financeAccounts.id, s.accountId))
    .leftJoin(financeSecrets, eq(financeSecrets.id, s.secretId))
    .where(eq(s.userId, ownerId))
    .orderBy(asc(s.sender), asc(s.createdAt));
}

/** How many of a statement's lines came out each way. */
export type StatementCounts = Record<
  "matched" | "added" | "unclear" | "beforeTracking" | "dismissed",
  number
>;

export type StatementListItem = {
  id: string;
  /** Null once the sender was removed. */
  sourceId: string | null;
  sender: string | null;
  status: FinanceStatementStatus;
  error: string | null;
  fileName: string;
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
};

const outcomes = (outcome: FinanceStatementLine["outcome"]) =>
  sql<number>`count(*) filter (where ${financeStatementLines.outcome} = ${outcome})`.mapWith(
    Number,
  );

/** Newest first. `total` counts every statement the pages of this list hold. */
export async function listStatements(
  ownerId: string,
  { limit, offset }: { limit: number; offset: number },
): Promise<{ statements: StatementListItem[]; total: number }> {
  const s = financeStatements;
  // A duplicate is the same file as a statement already listed.
  const shown = and(eq(s.userId, ownerId), ne(s.status, "duplicate"));
  const [rows, [{ total }]] = await Promise.all([
    db
      .select({
        id: s.id,
        sourceId: s.sourceId,
        sender: financeStatementSources.sender,
        status: s.status,
        error: s.error,
        fileName: s.fileName,
        receivedAt: s.receivedAt,
        accountId: s.accountId,
        accountName: financeAccounts.name,
        accountLast4: financeAccounts.last4,
        periodStart: s.periodStart,
        periodEnd: s.periodEnd,
        closing: s.closing,
        matched: outcomes("matched"),
        added: outcomes("added"),
        unclear: outcomes("unclear"),
        beforeTracking: outcomes("before_tracking"),
        dismissed: outcomes("dismissed"),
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
      .where(shown)
      .groupBy(s.id, financeStatementSources.id, financeAccounts.id)
      .orderBy(desc(s.receivedAt), desc(s.id))
      .limit(Math.min(Math.max(Math.trunc(limit) || 0, 1), LIST_MAX))
      .offset(Math.max(Math.trunc(offset) || 0, 0)),
    db.select({ total: count() }).from(s).where(shown),
  ]);
  return {
    total,
    statements: rows.map(
      ({
        receivedAt,
        matched,
        added,
        unclear,
        beforeTracking,
        dismissed,
        ...row
      }) => ({
        ...row,
        receivedDay: financeDayKey(receivedAt),
        counts: { matched, added, unclear, beforeTracking, dismissed },
      }),
    ),
  };
}

/** What to do about each status that waits on the owner. */
const FIXES = {
  needs_password: "Choose or update the saved password for this sender.",
  needs_account: "Choose which account this statement is for.",
  unreadable: "Try reading it again, or check this statement by hand.",
  not_balanced:
    "Nothing was changed. Try reading it again, or check this statement by hand.",
  failed: "Read it again.",
} satisfies Partial<Record<FinanceStatementStatus, string>>;

export type StatementProblem = {
  id: string;
  sourceId: string;
  sender: string;
  status: keyof typeof FIXES;
  /** What went wrong. */
  error: string | null;
  /** What the owner should do. */
  fix: string;
  fileName: string;
  receivedDay: string;
  accountName: string | null;
  accountLast4: string | null;
};

/**
 * Statements waiting on the owner, newest first. One whose sender or mailbox
 * was removed can't be read again, so it isn't asked about here.
 */
export async function statementProblems(
  ownerId: string,
): Promise<StatementProblem[]> {
  const s = financeStatements;
  const rows = await db
    .select({
      id: s.id,
      sourceId: financeStatementSources.id,
      sender: financeStatementSources.sender,
      status: s.status,
      error: s.error,
      fileName: s.fileName,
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
