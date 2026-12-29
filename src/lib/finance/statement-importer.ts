/**
 * Statement mail to compared lines: finds the PDFs a rule's mail carries,
 * reads each one, and writes what it says beside the books. Runs in the
 * worker. A line the books lack becomes a `needs_review` transaction, which
 * moves no balance until the owner confirms it.
 *
 * Nothing here logs a caught error or passes one on: it could quote a
 * statement line, an account number or a password.
 */

import { createHash } from "node:crypto";
import {
  and,
  asc,
  eq,
  exists,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lt,
  ne,
  not,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { AiUnavailableError } from "@/lib/ai/chat";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import { user } from "@/lib/db/schema/auth";
import {
  type FinanceAccountType,
  type FinanceMailbox,
  type FinanceStatement,
  type FinanceStatementSource,
  type FinanceStatementStatus,
  financeAccounts,
  financeMailboxes,
  financeStatementLines,
  financeStatementSources,
  financeStatements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { getGmailMessage, listGmailMessageIds } from "@/lib/google/gmail";
import { newFinanceStatementId, newFinanceStatementLineId } from "@/lib/ids";
import { aiLimitWait } from "./ai-limit";
import { billCards, billMembers } from "./cards";
import { addDays, fromWallClock } from "./cycle";
import {
  type DraftContext,
  draftRow,
  fileByMerchant,
  type ImportDraft,
  loadDraftContext,
} from "./import-draft";
import { senderNamed } from "./mail-query";
import { enqueueStatementRead } from "./mail-queue";
import { MailboxNeedsReauthError, mailboxAccessToken } from "./mailboxes";
import { financeDayKey } from "./model";
import {
  lockAccounts,
  pairCardCredits,
  poolMembersOf,
} from "./settlement-link";
import { PAIRED_PREFIX } from "./settlement-match";
import {
  type Claim,
  compare,
  type Holder,
  holdOn,
  openSides,
  sidesOf,
} from "./statement-claims";
import { extractStatement } from "./statement-extract";
import {
  filePassword,
  gmailProblem,
  pdfProblem,
  statementFile,
} from "./statement-file";
import { readHdfcCard } from "./statement-hdfc";
import { readIciciCard } from "./statement-icici";
import type { BookRow, LineMatch } from "./statement-match";
import { readPdf } from "./statement-pdf";
import {
  parseStatementRule,
  statementSearch,
  statementSenders,
} from "./statement-rule";
import {
  quietStatement,
  type StatementSection,
  statementSections,
} from "./statement-sections";
import { findStatementAccount, statementTable } from "./statement-text";
import type {
  Statement,
  StatementLine,
  StatementReading,
} from "./statement-types";

export { type Holder, holdOn };

/** Statements one check records; the rest wait for the next. */
const CHECK_MAX = 24;
/** How far down a search's results a check looks. */
const SCAN_MAX = 1000;
/** How far either side of the period a transaction can be a line of it. */
const BOOK_DAYS = 10;
/** The kinds of account a statement can be for. */
export const STATEMENT_ACCOUNTS: FinanceAccountType[] = [
  "savings",
  "current",
  "credit_card",
];
/** A bank's stars or Xs over part of a number: not a reference to record. */
const MASKED = /[*\u2022]|x{4,}|xx+\d|\dxx+/i;

// ---------------------------------------------------------------- checking

/** The Gmail search for a rule's statement mail; null if it isn't valid. */
function statementQuery(
  source: FinanceStatementSource,
  since: string | null,
): string | null {
  const rule = parseStatementRule(source.conditions);
  if (!rule.ok) return null;

  let window = "newer_than:5d";
  if (since !== null) {
    const day = since.length === 7 ? `${since}-01` : since;
    const start = fromWallClock(`${day}T00:00`);
    if (!start) throw new Error("That start date isn't a date.");
    // Seconds, not a date: Gmail reads a date in its own zone, not India's.
    window = `after:${start.getTime() / 1000}`;
  }
  return `${statementSearch(rule.group)} ${window}`;
}

/** What one check of a rule has done, across mailboxes. */
type Check = {
  source: FinanceStatementSource;
  query: string;
  /** How many more statements this run may record. */
  room: number;
  /** Rows taken over from a removed rule or mailbox. */
  adopted: string[];
  /** The class of the last failure, or null. */
  failure: string | null;
};

const failureClass = (error: unknown) =>
  error instanceof Error ? error.name : "unknown";

/** A row still to be checked: no copy of another, not skipped or deleted. */
const unfinished = and(
  notInArray(financeStatements.status, ["checked", "duplicate", "skipped"]),
  isNull(financeStatements.deletedAt),
);
/** A row whose rule or mailbox was removed: nothing can read it. */
const orphaned = or(
  isNull(financeStatements.mailboxId),
  isNull(financeStatements.sourceId),
);

/**
 * Takes over the mail found here that was recorded but can't be read any
 * more, and lets a copy of an unreadable statement be read in its place.
 */
async function adopt(
  check: Check,
  mailbox: FinanceMailbox,
  ids: string[],
): Promise<void> {
  const { source } = check;
  const mine = and(
    eq(financeStatements.userId, source.userId),
    inArray(financeStatements.gmailMessageId, ids),
  );
  const changes = {
    mailboxId: mailbox.id,
    sourceId: sql<string>`coalesce(${financeStatements.sourceId}, ${source.id})`,
    status: "reading" as const,
    error: null,
  };
  const taken = await db
    .update(financeStatements)
    .set(changes)
    .where(and(mine, unfinished, orphaned))
    .returning({ id: financeStatements.id });
  check.adopted.push(...taken.map((row) => row.id));

  const [stuck] = await db
    .select({ id: financeStatements.id })
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.userId, source.userId),
        unfinished,
        orphaned,
        isNotNull(financeStatements.fileHash),
      ),
    )
    .limit(1);
  if (!stuck) return;
  // Which file a duplicate holds is only known by reading it again.
  const copies = await db
    .update(financeStatements)
    .set(changes)
    .where(and(mine, eq(financeStatements.status, "duplicate")))
    .returning({ id: financeStatements.id });
  check.adopted.push(...copies.map((row) => row.id));
}

/** Records one mail's PDFs; false when they must wait for the next run. */
async function record(
  check: Check,
  mailbox: FinanceMailbox,
  token: string,
  messageId: string,
): Promise<boolean> {
  const { source } = check;
  const message = await getGmailMessage(token, messageId);
  const from = message.verifiedFrom;
  // Whatever else the rule matched, only the addresses it names are trusted.
  if (!from || !senderNamed(from, statementSenders(source.conditions))) {
    return true;
  }
  const pdfs = message.attachments.filter(
    (a) =>
      a.mimeType === "application/pdf" || /\.pdf$/i.test(a.filename.trim()),
  );
  if (pdfs.length === 0) return true;
  // Recorded whole or not at all, since a recorded mail isn't read again. The
  // first of a run is taken whatever its size, or it never would be.
  if (check.room < CHECK_MAX && pdfs.length > check.room) return false;
  const rows = await db
    .insert(financeStatements)
    .values(
      pdfs.map((pdf) => ({
        id: newFinanceStatementId(),
        userId: source.userId,
        sourceId: source.id,
        mailboxId: mailbox.id,
        gmailMessageId: message.id,
        partId: pdf.partId,
        fileName: pdf.filename.slice(0, 300),
        receivedAt: new Date(message.date),
        status: "reading" as const,
      })),
    )
    .onConflictDoNothing()
    .returning({ id: financeStatements.id });
  check.room -= rows.length;
  return true;
}

/** Records the unread statement PDFs of one mailbox. */
async function collect(check: Check, mailbox: FinanceMailbox): Promise<void> {
  const token = await mailboxAccessToken(mailbox);
  const ids: string[] = [];
  let pageToken: string | null = null;
  do {
    const page = await listGmailMessageIds(token, {
      query: check.query,
      pageToken,
    });
    ids.push(...page.ids);
    pageToken = page.nextPageToken;
  } while (pageToken && ids.length < SCAN_MAX);
  if (ids.length === 0) return;

  const recorded = await db
    .select({ id: financeStatements.gmailMessageId })
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.userId, check.source.userId),
        inArray(financeStatements.gmailMessageId, ids),
      ),
    );
  const read = new Set(recorded.map((r) => r.id));
  await adopt(check, mailbox, ids);

  // Gmail lists the newest first.
  for (const id of ids.reverse()) {
    if (check.room <= 0) break;
    if (read.has(id)) continue;
    try {
      if (!(await record(check, mailbox, token, id))) break;
    } catch (error) {
      // One mail that always fails mustn't hold back the newer ones.
      check.failure = failureClass(error);
    }
  }
}

/** Says on the rule how its check went, leaving `updatedAt` alone. */
async function checkFinished(
  source: FinanceStatementSource,
  problem: string | null,
): Promise<void> {
  await db
    .update(financeStatementSources)
    .set({
      lastCheckedAt: new Date(),
      lastError: problem,
      updatedAt: source.updatedAt,
    })
    .where(
      and(
        eq(financeStatementSources.id, source.id),
        eq(financeStatementSources.userId, source.userId),
      ),
    );
}

const RECONNECT =
  "A Gmail account couldn't be searched. Reconnect it under Mail, then check again.";
const CHECK_FAILED =
  "Some statement mail couldn't be checked. Check again later; if it keeps happening, reconnect the Gmail account.";

/**
 * Searches every connected mailbox for a rule's statements and queues each
 * new one. `since` is a start day (or month) in India; null looks at the last
 * few days.
 */
export async function checkSource(
  sourceId: string,
  since: string | null,
): Promise<void> {
  const [source] = await db
    .select()
    .from(financeStatementSources)
    .where(eq(financeStatementSources.id, sourceId))
    .limit(1);
  if (!source?.enabled) return;
  const query = statementQuery(source, since);
  if (!query) {
    return checkFinished(
      source,
      "This rule can't be searched for. Edit its conditions.",
    );
  }

  const mailboxes = await db
    .select()
    .from(financeMailboxes)
    .where(eq(financeMailboxes.userId, source.userId))
    .orderBy(asc(financeMailboxes.createdAt));
  const check: Check = {
    source,
    query,
    room: CHECK_MAX,
    adopted: [],
    failure: null,
  };
  let reconnect = !mailboxes.some((m) => m.status === "active");
  for (const mailbox of mailboxes) {
    if (mailbox.status !== "active") {
      if (mailbox.status === "needs_reauth") reconnect = true;
      continue;
    }
    try {
      await collect(check, mailbox);
    } catch (error) {
      // A mailbox to reconnect is marked already; retrying won't help it.
      if (error instanceof MailboxNeedsReauthError) reconnect = true;
      else check.failure = failureClass(error);
    }
  }

  // Every unread one, not only those just found: a crash or a lost job can
  // leave a row at `reading` with nothing to read it.
  const waiting = await db
    .select({ id: financeStatements.id })
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.userId, source.userId),
        // An adopted row's rule may not be the one being checked.
        or(
          eq(financeStatements.sourceId, source.id),
          inArray(financeStatements.id, check.adopted),
        ),
        eq(financeStatements.status, "reading"),
        isNull(financeStatements.deletedAt),
      ),
    );
  for (const { id } of waiting) await enqueueStatementRead(id);

  await checkFinished(
    source,
    check.failure ? CHECK_FAILED : reconnect ? RECONNECT : null,
  );
  if (check.failure) {
    console.error(
      `[statements] checking source ${source.id} failed (${check.failure})`,
    );
    throw new Error(`Checking statement source ${source.id} failed.`);
  }
}

// ----------------------------------------------------------------- reading

/** A row that may still be read: every status but these two, not deleted. */
const readable = (statement: FinanceStatement) =>
  and(
    eq(financeStatements.id, statement.id),
    eq(financeStatements.userId, statement.userId),
    isNull(financeStatements.deletedAt),
    notInArray(financeStatements.status, ["checked", "duplicate"]),
  );

async function settle(
  statement: FinanceStatement,
  status: FinanceStatementStatus,
  error: string | null,
  reading: StatementReading | null = null,
): Promise<void> {
  // The account is left alone: until a statement is checked, the one on it is
  // the owner's answer, and it outranks the rule's.
  await db
    .update(financeStatements)
    .set({ status, error, reading })
    .where(readable(statement));
}

/** What the owner is told once the last attempt has failed. */
function failureReason(error: unknown): string {
  if (error instanceof AiUnavailableError) {
    return "The AI model wasn't available. Read this statement again later.";
  }
  return (
    gmailProblem(error) ??
    "Something went wrong while reading this statement. Try again."
  );
}

/** The owner's hourly AI limit is used up; the read waits `waitMs`. */
export class StatementLimitError extends Error {
  constructor(public readonly waitMs: number) {
    super("The hourly AI limit is used up.");
    this.name = "StatementLimitError";
  }
}

/**
 * Fetches, opens, reads and compares one statement. Trouble that says nothing
 * about the statement (Gmail, the AI model, the database) throws so the job
 * is tried again; on the last attempt the row says it failed.
 */
export async function readStatement(
  statementId: string,
  options: { lastAttempt?: boolean } = {},
): Promise<void> {
  const [statement] = await db
    .select()
    .from(financeStatements)
    .where(eq(financeStatements.id, statementId))
    .limit(1);
  if (!statement || statement.deletedAt) return;
  if (["checked", "duplicate", "skipped"].includes(statement.status)) return;
  try {
    await read(statement);
  } catch (error) {
    // A limit isn't a failure: the row waits, still to be read.
    const wait =
      error instanceof AiUnavailableError
        ? await aiLimitWait("statement", statement.userId).catch(() => 0)
        : 0;
    if (wait > 0) {
      await settle(statement, "reading", null).catch(() => {});
      throw new StatementLimitError(wait);
    }
    if (options.lastAttempt) {
      // A failure to say so must not replace the fixed message below.
      await settle(statement, "failed", failureReason(error)).catch(() => {});
    }
    const kind = error instanceof Error ? error.name : "unknown";
    throw new Error(`Reading statement ${statement.id} failed (${kind}).`);
  }
}

async function read(statement: FinanceStatement): Promise<void> {
  const ownerId = statement.userId;
  const file = await statementFile(statement);
  if (!file.ok) return settle(statement, ...file.problem);
  const { bytes, source, mailbox } = file;
  if (!(await claimFile(statement, bytes))) return;

  const pdf = await readPdf(bytes, await filePassword(source));
  if (!pdf.ok) return settle(statement, ...pdfProblem(pdf.reason, source));

  const sections = statementSections(pdf.lines);
  const section = sections[statement.section];
  if (!section) {
    return settle(
      statement,
      "unreadable",
      "This account's part of the PDF couldn't be found again.",
    );
  }
  const several = sections.length > 1;
  if (several && statement.section === 0)
    await addSections(statement, sections);

  const accounts = await db
    .select({
      id: financeAccounts.id,
      type: financeAccounts.type,
      name: financeAccounts.name,
      last4: financeAccounts.last4,
    })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.userId, ownerId),
        inArray(financeAccounts.type, STATEMENT_ACCOUNTS),
        // A statement's amounts are read as rupees.
        eq(financeAccounts.currency, "INR"),
      ),
    );
  // One the owner chose for this statement, the rule's account, or the one
  // the statement names. Looked up among the owner's own.
  const named = several
    ? onlyAccount(accounts, section.last4)
    : findStatementAccount(pdf.lines, accounts);
  // The rule's account says nothing of which part of the PDF is its own.
  const accountId =
    statement.accountId ?? (several ? named : (source.accountId ?? named));
  const account = accounts.find((a) => a.id === accountId);
  if (!account && several) {
    if (await skippedBefore(statement, section.label)) {
      return settle(statement, "skipped", null);
    }
    return settle(
      statement,
      "needs_account",
      `This PDF also has ${section.label}, which doesn't match one of your accounts. Add the account or choose it here, or skip it.`,
    );
  }
  if (!account) {
    return settle(
      statement,
      "needs_account",
      "Couldn't tell which account this statement is for. Choose the account for this rule.",
    );
  }
  // Two accounts at one bank mail from one address: the rule's choice must
  // not put one account's statement on the other. Cards on one bill are one.
  const other = accounts.find((a) => a.id === named);
  if (
    !statement.accountId &&
    other &&
    !(await poolMembersOf(db, ownerId, account.id)).includes(other.id)
  ) {
    const say = (a: typeof account) =>
      a.last4 ? `${a.name} ··${a.last4}` : a.name;
    return settle(
      statement,
      "needs_account",
      `This statement is for ${say(other)}, but its rule is set to ${say(account)}. Choose the account for this statement, or change it on the rule.`,
    );
  }

  const [owner] = await db
    .select({ name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, ownerId));
  const kind = account.type === "credit_card" ? "card" : "bank";
  const quiet =
    several && kind === "bank" ? quietStatement(section.lines) : null;
  if (quiet) return write(statement, account.id, quiet);
  const identity = { name: owner.name, emails: [owner.email, mailbox.email] };
  const card =
    kind === "card" &&
    (readIciciCard(section.lines, identity, section.others) ??
      readHdfcCard(section.lines, identity, section.others));
  if (card) {
    if (!card.ok)
      return settle(statement, card.kind, card.reason, card.reading);
    return write(statement, account.id, card.statement);
  }
  const table = statementTable(section.lines, identity, section.others);
  if (table.length === 0) {
    return settle(
      statement,
      "unreadable",
      "No table of transactions was found in this PDF.",
    );
  }
  const extracted = await extractStatement(ownerId, table, kind);
  if (!extracted.ok) {
    return settle(
      statement,
      extracted.kind,
      extracted.reason,
      extracted.reading,
    );
  }
  await write(statement, account.id, extracted.statement);
}

/** The one account whose number ends so; null when none or several do. */
function onlyAccount(
  accounts: { id: string; last4: string | null }[],
  last4: string | null,
): string | null {
  const [found, ...more] = accounts.filter(
    (a) => a.last4 !== null && a.last4 === last4,
  );
  return found && more.length === 0 ? found.id : null;
}

/**
 * Records the PDF's other accounts, each to be read as its own statement. Read
 * again, it adds none twice, but queues any still waiting to be read.
 */
async function addSections(
  statement: FinanceStatement,
  sections: StatementSection[],
): Promise<void> {
  const { userId, gmailMessageId, partId } = statement;
  await db
    .update(financeStatements)
    .set({ accountHint: sections[0].label })
    .where(readable(statement));
  await db
    .insert(financeStatements)
    .values(
      sections.slice(1).map(({ label }, i) => ({
        id: newFinanceStatementId(),
        userId,
        sourceId: statement.sourceId,
        mailboxId: statement.mailboxId,
        gmailMessageId,
        partId,
        section: i + 1,
        accountHint: label,
        fileName: statement.fileName,
        receivedAt: statement.receivedAt,
        status: "reading" as const,
      })),
    )
    .onConflictDoNothing();
  const waiting = await db
    .select({ id: financeStatements.id })
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.userId, userId),
        eq(financeStatements.gmailMessageId, gmailMessageId),
        eq(financeStatements.partId, partId),
        ne(financeStatements.section, 0),
        eq(financeStatements.status, "reading"),
        isNull(financeStatements.deletedAt),
      ),
    );
  for (const { id } of waiting) await enqueueStatementRead(id);
}

/** Whether the owner skipped this account in another PDF of the rule. */
async function skippedBefore(
  statement: FinanceStatement,
  label: string | null,
): Promise<boolean> {
  if (!label || !statement.sourceId) return false;
  const [found] = await db
    .select({ id: financeStatements.id })
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.userId, statement.userId),
        eq(financeStatements.sourceId, statement.sourceId),
        eq(financeStatements.accountHint, label),
        eq(financeStatements.status, "skipped"),
        ne(financeStatements.id, statement.id),
      ),
    )
    .limit(1);
  return found !== undefined;
}

/**
 * Takes the file for this row, or marks the row a duplicate of the one that
 * has it. The unique index decides between two jobs racing.
 */
async function claimFile(
  statement: FinanceStatement,
  bytes: Uint8Array,
): Promise<boolean> {
  const hash = createHash("sha256").update(bytes).digest("hex");
  const duplicate = async () => {
    await db
      .update(financeStatements)
      .set({
        status: "duplicate",
        fileHash: null,
        error: null,
        reading: null,
      })
      .where(readable(statement));
    return false;
  };
  const [other] = await db
    .select({
      id: financeStatements.id,
      status: financeStatements.status,
      mailboxId: financeStatements.mailboxId,
      sourceId: financeStatements.sourceId,
      deletedAt: financeStatements.deletedAt,
    })
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.userId, statement.userId),
        eq(financeStatements.fileHash, hash),
        eq(financeStatements.section, statement.section),
        ne(financeStatements.id, statement.id),
      ),
    )
    .limit(1);
  if (other) {
    // A copy of one the owner deleted mustn't bring it back.
    const stuck =
      !other.deletedAt &&
      other.status !== "checked" &&
      !(other.mailboxId && other.sourceId);
    if (!stuck) return duplicate();
    // The kept copy can't be read any more, so this one takes its place.
    await db
      .update(financeStatements)
      .set({
        status: "duplicate",
        fileHash: null,
        error: null,
        reading: null,
      })
      .where(
        and(
          eq(financeStatements.id, other.id),
          eq(financeStatements.userId, statement.userId),
          ne(financeStatements.status, "checked"),
        ),
      );
  }
  try {
    await db
      .update(financeStatements)
      .set({ fileHash: hash })
      .where(readable(statement));
  } catch (error) {
    const { code, cause } = error as {
      code?: string;
      cause?: { code?: string };
    };
    if ((cause?.code ?? code) !== "23505") throw error;
    return duplicate();
  }
  return true;
}

// ----------------------------------------------------------------- writing

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];
type Reader = Tx | typeof db;

/** What the lines of one statement are compared with and written under. */
type Target = {
  ownerId: string;
  statementId: string;
  accountId: string;
  /** The account, or every card on the same statement as it. */
  accountIds: string[];
  trackedSince: string;
  period: { start: string; end: string };
  context: DraftContext;
};

/** The day's noon in India: a statement prints no time. */
const atNoon = (day: string) => fromWallClock(`${day}T12:00`) as Date;

async function targetFor(
  statement: FinanceStatement,
  accountId: string,
  period: Target["period"],
): Promise<Target> {
  const ownerId = statement.userId;
  const [account] = await db
    .select({ createdAt: financeAccounts.createdAt })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.userId, ownerId),
        eq(financeAccounts.id, accountId),
      ),
    );
  if (!account) throw new Error("The statement's account is gone.");
  return {
    ownerId,
    statementId: statement.id,
    accountId,
    accountIds: await poolMembersOf(db, ownerId, accountId),
    trackedSince: financeDayKey(account.createdAt),
    period,
    context: await loadDraftContext(ownerId),
  };
}

/**
 * A bank alert the importer set aside because a statement's row is that
 * payment. It stands for that row only: matched to another statement's line,
 * it would hide a second, equal payment. A row the owner ignored is not one.
 */
function pairedAlert(): SQL {
  const t = financeTransactions;
  const row = alias(financeTransactions, "statement_row");
  return sql`(${t.status} = 'ignored' and ${t.emailImportId} is not null and ${exists(
    db
      .select({ one: sql`1` })
      .from(row)
      .where(
        and(
          eq(row.userId, t.userId),
          eq(row.source, "statement"),
          like(t.notes, sql`${PAIRED_PREFIX} || ${row.id} || ':%'`),
        ),
      ),
  )})`;
}

/** The owner's transactions that could be a line, ignored ones included. */
async function loadBooks(
  reader: Reader,
  target: Pick<Target, "ownerId" | "accountIds" | "period">,
): Promise<BookRow[]> {
  const t = financeTransactions;
  const from = addDays(target.period.start, -BOOK_DAYS);
  const after = addDays(target.period.end, BOOK_DAYS + 1);
  const rows = await reader
    .select()
    .from(t)
    .where(
      and(
        eq(t.userId, target.ownerId),
        or(
          inArray(t.accountId, target.accountIds),
          inArray(t.settledAccountId, target.accountIds),
        ),
        gte(t.occurredAt, fromWallClock(`${from}T00:00`) as Date),
        lt(t.occurredAt, fromWallClock(`${after}T00:00`) as Date),
        not(pairedAlert()),
      ),
    );
  return rows.map((row) => ({
    id: row.id,
    accountId: row.accountId,
    settledAccountId: row.settledAccountId,
    direction: row.direction,
    amount: row.amount,
    currency: row.currency,
    originalCurrency: row.originalCurrency,
    day: financeDayKey(row.occurredAt),
    reference: row.reference,
    status: row.status,
    balanceCheck: row.balanceCheck,
    mergedInto: row.mergedInto,
  }));
}

/**
 * What statements of these accounts other than `statementId` already hold.
 * `accountIds` is the statement's account, or every card sharing its bill.
 */
export async function loadHolds(
  reader: Reader,
  target: { ownerId: string; statementId: string; accountIds: string[] },
): Promise<Holder[]> {
  const holds = await reader
    .select({
      lineId: financeStatementLines.id,
      accountId: financeStatements.accountId,
      transactionId: financeStatementLines.transactionId,
      direction: financeStatementLines.direction,
      day: financeStatementLines.day,
    })
    .from(financeStatementLines)
    .innerJoin(
      financeStatements,
      eq(financeStatements.id, financeStatementLines.statementId),
    )
    .where(
      and(
        eq(financeStatements.userId, target.ownerId),
        ne(financeStatements.id, target.statementId),
        inArray(financeStatements.accountId, target.accountIds),
        isNotNull(financeStatementLines.transactionId),
      ),
    );
  return holds as Holder[];
}

/**
 * Takes their row from lines that held another card's. They read as unclear,
 * so the next recheck looks for them again.
 */
export async function releaseLines(
  tx: Tx,
  ownerId: string,
  lineIds: string[],
): Promise<void> {
  if (lineIds.length === 0) return;
  await tx
    .update(financeStatementLines)
    .set({ outcome: "unclear", transactionId: null })
    .where(
      and(
        eq(financeStatementLines.userId, ownerId),
        inArray(financeStatementLines.id, lineIds),
      ),
    );
}

/**
 * Whether a line is still the owner's to decide on: not yet in the books, or
 * its transaction has since been deleted.
 */
export function isOpenLine(line: {
  outcome: StoredLine["outcome"];
  transactionId: string | null;
}): boolean {
  return (
    (line.outcome !== "added" && line.outcome !== "matched") ||
    line.transactionId === null
  );
}

function draftFor(target: Target, line: StatementLine): ImportDraft {
  return draftRow({
    ownerId: target.ownerId,
    context: target.context,
    source: "statement",
    match: { accountId: target.accountId, instrumentId: null },
    figures: {
      amount: line.amount,
      currency: "INR",
      direction: line.direction,
      occurredAt: atNoon(line.day),
      description: line.description,
      counterparty: null,
      reference:
        line.reference && !MASKED.test(line.reference) ? line.reference : null,
      balanceAfter: line.balanceAfter,
    },
    // This line's wording only: it is searched for card digits.
    text: line.description,
  });
}

/**
 * Categories for the lines that look missing now. Worked out before the
 * write, since it may call the AI and no transaction is held open for that.
 */
async function categoriesFor(
  target: Target,
  lines: StatementLine[],
  rows: BookRow[],
  claims: Claim[],
): Promise<Map<number, string>> {
  const holds = await loadHolds(db, target);
  const found = compare(target, lines, rows, holds, claims).lines;
  const drafts = lines
    .filter((line) => found.get(line.position)?.outcome === "missing")
    .map((line) => ({ position: line.position, ...draftFor(target, line) }));
  await fileByMerchant(target.ownerId, drafts, target.context);
  return new Map(
    drafts.flatMap((d) =>
      d.row.categoryId ? [[d.position, d.row.categoryId] as const] : [],
    ),
  );
}

type Written = {
  outcome: "matched" | "added" | "unclear" | "before_tracking";
  transactionId: string | null;
};

/**
 * A card bill payment's other half may be in the books already, from the
 * card's mail or statement: ignored while it waits for review, and noted on
 * the new row when it is confirmed, so it isn't counted twice.
 */
async function pairBill(
  tx: Tx,
  ownerId: string,
  id: string,
  draft: ImportDraft,
): Promise<void> {
  const { card, row } = draft;
  if (card.kind !== "card-bill" || !card.cardId) return;
  await pairCardCredits(
    tx,
    ownerId,
    { id, cardId: card.cardId, amount: row.amount, at: row.occurredAt },
    { reviewOnly: true },
  );
}

/**
 * Adds the line as a transaction waiting for review. Where the account already
 * holds its reference, the line is that row, or unclear when it can't be.
 */
async function addLine(
  tx: Tx,
  target: Target,
  line: StatementLine,
  categories: Map<number, string>,
  claims: Claim[],
  holds: Holder[],
): Promise<Written> {
  const draft = draftFor(target, line);
  if (draft.card.kind === "ordinary") {
    draft.row.categoryId = categories.get(line.position) ?? null;
  }
  const t = financeTransactions;
  const insert = async (row: ImportDraft["row"]): Promise<Written | null> => {
    const [added] = await tx
      .insert(t)
      .values(row)
      .onConflictDoNothing()
      .returning({ id: t.id });
    if (!added) return null;
    await pairBill(tx, target.ownerId, added.id, draft);
    return { outcome: "added", transactionId: added.id };
  };
  const added = await insert(draft.row);
  if (added) return added;
  const [existing] = await tx
    .select()
    .from(t)
    .where(
      and(
        eq(t.userId, target.ownerId),
        eq(t.accountId, target.accountId),
        eq(t.direction, line.direction),
        eq(t.reference, draft.row.reference as string),
      ),
    );
  // The reference is on an alert set aside for another statement's row: the
  // line is a payment of its own, added without it.
  if (existing) {
    const [aside] = await tx
      .select({ id: t.id })
      .from(t)
      .where(and(eq(t.id, existing.id), pairedAlert()));
    if (aside) {
      const unreferenced = await insert({ ...draft.row, reference: null });
      if (unreferenced) return unreferenced;
    }
  }
  const side = {
    holds,
    statementAccountId: target.accountId,
    accountIds: target.accountIds,
  };
  const same =
    existing !== undefined &&
    openSides({ ...side, row: existing, day: line.day, claims }).some(
      (open) => open.side === line.direction,
    ) &&
    !existing.balanceCheck &&
    existing.currency === "INR" &&
    existing.amount === line.amount;
  if (!same) return { outcome: "unclear", transactionId: null };
  const { release } = holdOn({
    ...side,
    holds: holds.filter((h) => h.transactionId === existing.id),
    row: existing,
    line,
  });
  await releaseLines(tx, target.ownerId, release);
  return { outcome: "matched", transactionId: existing.id };
}

/**
 * Stores what each line turned out to be, adding the missing ones. `held` are
 * the sides other lines of this statement already have. No side goes to two
 * lines, whatever the comparison says.
 */
async function resolveLines(
  tx: Tx,
  target: Target,
  lines: StatementLine[],
  rows: BookRow[],
  categories: Map<number, string>,
  held: Claim[],
): Promise<Map<number, Written>> {
  const holds = await loadHolds(tx, target);
  const found = compare(target, lines, rows, holds, held).lines;
  const claims = [...held];
  for (const { position, direction } of lines) {
    const transactionId = found.get(position)?.transactionId;
    if (transactionId) claims.push({ transactionId, direction });
  }
  const side = ({ transactionId, direction }: Claim) =>
    `${transactionId}:${direction}`;
  const given = new Set(held.map(side));

  const written = new Map<number, Written>();
  for (const line of lines) {
    const match = found.get(line.position) as LineMatch;
    if (match.outcome !== "missing") {
      const { transactionId } = match;
      if (transactionId) {
        const key = side({ transactionId, direction: line.direction });
        if (given.has(key)) {
          written.set(line.position, {
            outcome: "unclear",
            transactionId: null,
          });
          continue;
        }
        given.add(key);
      }
      const row = rows.find((r) => r.id === match.transactionId);
      if (row) {
        await releaseLines(
          tx,
          target.ownerId,
          holdOn({
            row,
            holds: holds.filter((h) => h.transactionId === row.id),
            line,
            statementAccountId: target.accountId,
            accountIds: target.accountIds,
          }).release,
        );
      }
      written.set(line.position, {
        outcome: match.outcome,
        transactionId: match.transactionId,
      });
      continue;
    }
    const result = await addLine(tx, target, line, categories, claims, holds);
    const { transactionId } = result;
    if (transactionId) {
      claims.push({ transactionId, direction: line.direction });
    }
    written.set(line.position, result);
  }
  return written;
}

/**
 * Locks the statement, then its accounts, so two statements of one account
 * can't both add a payment. Returns the status found under the lock, or null
 * when the statement is gone or deleted.
 */
async function lock(
  tx: Tx,
  statement: FinanceStatement,
  accountIds: string[],
): Promise<FinanceStatementStatus | null> {
  const [row] = await tx
    .select({ status: financeStatements.status })
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.id, statement.id),
        eq(financeStatements.userId, statement.userId),
        isNull(financeStatements.deletedAt),
      ),
    )
    .for("update");
  await lockAccounts(tx, statement.userId, accountIds);
  return row?.status ?? null;
}

async function auditChecked(
  statement: FinanceStatement,
  written: Map<number, Written>,
): Promise<void> {
  const count = (outcome: Written["outcome"]) =>
    [...written.values()].filter((w) => w.outcome === outcome).length;
  await recordAudit({
    actorType: "system",
    userId: statement.userId,
    action: "finance.statement.checked",
    targetType: "finance_statement",
    targetId: statement.id,
    metadata: {
      matched: count("matched"),
      added: count("added"),
      unclear: count("unclear"),
      beforeTracking: count("before_tracking"),
    },
  });
}

/** The first comparison of a statement: its lines and their transactions. */
async function write(
  statement: FinanceStatement,
  accountId: string,
  content: Statement,
): Promise<void> {
  const target = await targetFor(statement, accountId, {
    start: content.periodStart,
    end: content.periodEnd,
  });
  const categories = await categoriesFor(
    target,
    content.lines,
    await loadBooks(db, target),
    [],
  );

  const written = await db.transaction(async (tx) => {
    const status = await lock(tx, statement, target.accountIds);
    if (!status || status === "checked" || status === "duplicate") return null;
    // Loaded under the lock, so an alert imported meanwhile is seen.
    const written = await resolveLines(
      tx,
      target,
      content.lines,
      await loadBooks(tx, target),
      categories,
      [],
    );
    if (content.lines.length > 0) {
      await tx.insert(financeStatementLines).values(
        content.lines.map((line) => ({
          ...line,
          ...(written.get(line.position) as Written),
          id: newFinanceStatementLineId(),
          statementId: statement.id,
          userId: statement.userId,
        })),
      );
    }
    await tx
      .update(financeStatements)
      .set({
        status: "checked",
        error: null,
        reading: null,
        accountId,
        periodStart: content.periodStart,
        periodEnd: content.periodEnd,
        opening: content.opening,
        closing: content.closing,
        checkedAt: new Date(),
      })
      .where(
        and(
          eq(financeStatements.id, statement.id),
          eq(financeStatements.userId, statement.userId),
        ),
      );
    return written;
  });
  if (written) await auditChecked(statement, written);
}

// -------------------------------------------------------------- rechecking

type StoredLine = typeof financeStatementLines.$inferSelect;

// Held links survive a recheck, including explicit owner choices. Validate
// against the current ledger even if the entry moved outside loadBooks.
const tLinked = financeTransactions;
export const linkedFields = {
  id: tLinked.id,
  accountId: tLinked.accountId,
  settledAccountId: tLinked.settledAccountId,
  amount: tLinked.amount,
  currency: tLinked.currency,
  direction: tLinked.direction,
  status: tLinked.status,
};
export const linkedJoin = and(
  eq(tLinked.id, financeStatementLines.transactionId),
  eq(tLinked.userId, financeStatementLines.userId),
);

export function linkIssue(
  line: StoredLine,
  tx: Pick<
    typeof financeTransactions.$inferSelect,
    keyof typeof linkedFields
  > | null,
  accounts: string[],
) {
  if (!tx || (line.outcome !== "matched" && line.outcome !== "added")) return;
  const sides = sidesOf(accounts, tx);
  if (!sides.length) return "The entry is on a different account.";
  if (!sides.includes(line.direction)) return "The payment direction differs.";
  if (tx.currency !== "INR" || tx.amount !== line.amount)
    return "The amount or currency differs.";
  if (tx.status === "awaiting_approval")
    return "The entry is awaiting approval.";
  if (line.outcome === "matched" && tx.status === "needs_review")
    return "The matched entry still needs review.";
}

/**
 * Lines a recheck leaves alone: added (even if the owner deleted the row, or
 * it would come back), dismissed, and matched while the row still exists,
 * which covers the matches the owner chose.
 */
const stays = (line: StoredLine) =>
  line.outcome === "added" ||
  line.outcome === "dismissed" ||
  (line.outcome === "matched" && line.transactionId !== null);

/** The owner's statement and what to compare it with; null unless checked. */
async function checkedStatement(ownerId: string, statementId: string) {
  const [statement] = await db
    .select()
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.id, statementId),
        eq(financeStatements.userId, ownerId),
        isNull(financeStatements.deletedAt),
      ),
    );
  if (statement?.status !== "checked") return null;
  const { accountId, periodStart, periodEnd } = statement;
  if (!accountId || !periodStart || !periodEnd) return null;
  const target = await targetFor(statement, accountId, {
    start: periodStart,
    end: periodEnd,
  });
  return { statement, target };
}

/**
 * A statement's lines as they stand: those to compare again, the sides the
 * others have, and the books, whole.
 */
async function openLines(
  reader: Reader,
  target: Target,
  statement: FinanceStatement,
) {
  const lines = await reader
    .select()
    .from(financeStatementLines)
    .where(
      and(
        eq(financeStatementLines.statementId, statement.id),
        eq(financeStatementLines.userId, statement.userId),
      ),
    )
    .orderBy(asc(financeStatementLines.position));
  const held: Claim[] = lines
    .filter(stays)
    .flatMap(({ transactionId, direction }) =>
      transactionId ? [{ transactionId, direction }] : [],
    );
  return {
    lines,
    open: lines.filter((line) => !stays(line)),
    held,
    rows: await loadBooks(reader, target),
  };
}

/** Compares a checked statement's open lines with today's books. */
export async function recheckStatement(
  ownerId: string,
  statementId: string,
): Promise<void> {
  const found = await checkedStatement(ownerId, statementId);
  if (!found) return;
  const { statement, target } = found;

  const before = await openLines(db, target, statement);
  const categories = await categoriesFor(
    target,
    before.open,
    before.rows,
    before.held,
  );

  const written = await db.transaction(async (tx) => {
    const status = await lock(tx, statement, target.accountIds);
    if (status !== "checked") return null;
    const { open, held, rows } = await openLines(tx, target, statement);
    const written = await resolveLines(
      tx,
      target,
      open,
      rows,
      categories,
      held,
    );
    for (const line of open) {
      await tx
        .update(financeStatementLines)
        .set(written.get(line.position) as Written)
        .where(
          and(
            eq(financeStatementLines.id, line.id),
            eq(financeStatementLines.userId, ownerId),
          ),
        );
    }
    await tx
      .update(financeStatements)
      .set({ checkedAt: new Date() })
      .where(
        and(
          eq(financeStatements.id, statementId),
          eq(financeStatements.userId, ownerId),
        ),
      );
    return written;
  });
  if (written) await auditChecked(statement, written);
}

// ------------------------------------------------------------- for the owner

/**
 * Rank the full inbox without loading draft/AI context, original PDF data or
 * making a set of database calls per statement. Reuse the same comparison
 * and account pools as the detail page. Each pool reads its history once.
 */
export async function booksOnlyCounts(
  ownerId: string,
  statements: Pick<
    FinanceStatement,
    | "id"
    | "accountId"
    | "status"
    | "periodStart"
    | "periodEnd"
    | "keptTransactionIds"
  >[],
) {
  const counts = new Map<
    string,
    { booksOnly: number; linkedToReview: number; overlap: number }
  >();
  const checked = statements.filter(
    (s) =>
      s.status === "checked" && s.accountId && s.periodStart && s.periodEnd,
  );
  if (!checked.length) return counts;
  const a = financeAccounts;
  const accounts = await db
    .select({
      id: a.id,
      type: a.type,
      createdAt: a.createdAt,
      limitGroupId: a.limitGroupId,
      dueDay: a.dueDay,
    })
    .from(a)
    .where(eq(a.userId, ownerId));
  const bills = billCards(accounts);
  const pool = (id: string) => bills.get(id) ?? id;
  const groups = new Map<string, typeof checked>();
  for (const s of checked) {
    if (!s.accountId) continue;
    const key = pool(s.accountId);
    const group = groups.get(key) ?? [];
    group.push(s);
    groups.set(key, group);
  }
  for (const [key, group] of groups) {
    const accountIds = billMembers(bills, key);
    const start = group.map((s) => s.periodStart as string).sort()[0];
    const end = group
      .map((s) => s.periodEnd as string)
      .sort()
      .at(-1) as string;
    const [books, lines] = await Promise.all([
      loadBooks(db, { ownerId, accountIds, period: { start, end } }),
      db
        .select({
          line: financeStatementLines,
          linked: linkedFields,
          accountId: financeStatements.accountId,
        })
        .from(financeStatementLines)
        .leftJoin(financeTransactions, linkedJoin)
        .innerJoin(
          financeStatements,
          eq(financeStatements.id, financeStatementLines.statementId),
        )
        .where(
          and(
            eq(financeStatements.userId, ownerId),
            eq(financeStatementLines.userId, ownerId),
            inArray(financeStatements.accountId, accountIds),
          ),
        )
        .orderBy(asc(financeStatementLines.position)),
    ]);
    const byStatement = new Map<string, StoredLine[]>();
    const byTransaction = new Map<string, Holder[]>();
    const reviews = new Map<
      string,
      { linkedToReview: number; overlap: number }
    >();
    for (const { line, accountId, linked } of lines) {
      if (linkIssue(line, linked, accountIds)) {
        const review = reviews.get(line.statementId) ?? {
          linkedToReview: 0,
          overlap: 0,
        };
        review.linkedToReview++;
        if (line.outcome === "added" && linked?.status === "needs_review")
          review.overlap++;
        reviews.set(line.statementId, review);
      }
      const list = byStatement.get(line.statementId) ?? [];
      list.push(line);
      byStatement.set(line.statementId, list);
      if (line.transactionId) {
        const holders = byTransaction.get(line.transactionId) ?? [];
        holders.push({
          lineId: line.id,
          transactionId: line.transactionId,
          direction: line.direction,
          day: line.day,
          accountId,
        });
        byTransaction.set(line.transactionId, holders);
      }
    }
    for (const s of group) {
      const account = accounts.find((a) => a.id === s.accountId);
      if (!account || !s.periodStart || !s.periodEnd) continue;
      const period = { start: s.periodStart, end: s.periodEnd };
      const from = addDays(period.start, -BOOK_DAYS),
        until = addDays(period.end, BOOK_DAYS);
      const rows = books.filter((row) => row.day >= from && row.day <= until);
      const own = byStatement.get(s.id) ?? [];
      const ownIds = new Set(own.map((l) => l.id));
      const holds = rows
        .flatMap((row) => byTransaction.get(row.id) ?? [])
        .filter((h) => !ownIds.has(h.lineId));
      const held = own
        .filter(stays)
        .flatMap((l) =>
          l.transactionId
            ? [{ transactionId: l.transactionId, direction: l.direction }]
            : [],
        );
      const { booksOnly } = compare(
        {
          accountId: account.id,
          accountIds,
          trackedSince: financeDayKey(account.createdAt),
          period,
        },
        own.filter((l) => !stays(l)),
        rows,
        holds,
        held,
      );
      const settled = new Set([
        ...s.keptTransactionIds,
        ...held.map((h) => h.transactionId),
      ]);
      counts.set(s.id, {
        booksOnly: booksOnly.filter((row) => !settled.has(row.id)).length,
        ...(reviews.get(s.id) ?? { linkedToReview: 0, overlap: 0 }),
      });
    }
  }
  return counts;
}

export type StatementComparison = {
  lines: { id: string; candidates: string[] }[];
  booksOnly: string[];
  /** Rows no line accounts for that the owner chose to keep. */
  kept: string[];
  balanceCheckInPeriod: boolean;
};

/**
 * A checked statement against today's books, as a recheck would see it, with
 * nothing written: what each unclear line could be, and the rows in the period
 * that no line accounts for.
 */
export async function compareStatement(
  ownerId: string,
  statementId: string,
): Promise<StatementComparison | null> {
  const found = await checkedStatement(ownerId, statementId);
  if (!found) return null;
  const { statement, target } = found;
  const { lines, open, held, rows } = await openLines(db, target, statement);
  const holds = await loadHolds(db, target);
  const result = compare(target, open, rows, holds, held);
  const today = result.lines;
  const accounted = new Set(held.map((h) => h.transactionId));
  const unmatched = result.booksOnly
    .map((row) => row.id)
    .filter((id) => !accounted.has(id));
  const isKept = (id: string) => statement.keptTransactionIds.includes(id);
  return {
    lines: lines.flatMap((line) => {
      const match = today.get(line.position);
      if (line.outcome !== "unclear" || !match) return [];
      // One that would match cleanly today offers that row.
      const candidates = match.transactionId
        ? [match.transactionId]
        : match.candidates;
      return candidates.length ? [{ id: line.id, candidates }] : [];
    }),
    booksOnly: unmatched.filter((id) => !isKept(id)),
    kept: unmatched.filter(isKept),
    balanceCheckInPeriod: result.balanceCheckInPeriod,
  };
}

export type AddedLine =
  | { ok: true; transactionId: string }
  | { ok: false; reason: string };

const NOT_FOUND: AddedLine = {
  ok: false,
  reason: "That statement line wasn't found.",
};

const ALREADY: AddedLine = {
  ok: false,
  reason: "This line is already in your books.",
};

/**
 * The owner says a line the comparison left alone is a new transaction. It is
 * written as a missing line is, waiting for review.
 */
export async function addStatementLine(
  ownerId: string,
  lineId: string,
): Promise<AddedLine> {
  const [asked] = await db
    .select()
    .from(financeStatementLines)
    .where(
      and(
        eq(financeStatementLines.id, lineId),
        eq(financeStatementLines.userId, ownerId),
      ),
    );
  if (!asked) return NOT_FOUND;
  if (!isOpenLine(asked)) return ALREADY;
  const found = await checkedStatement(ownerId, asked.statementId);
  if (!found) return NOT_FOUND;
  const { statement, target } = found;
  // The opening balance counts it already. Matching it to a row is still fine.
  if (asked.day < target.trackedSince) {
    return {
      ok: false,
      reason:
        "This line is from before you added this account, so its opening balance already includes it.",
    };
  }

  const draft = { position: asked.position, ...draftFor(target, asked) };
  await fileByMerchant(ownerId, [draft], target.context);
  const categories = new Map(
    draft.row.categoryId ? [[asked.position, draft.row.categoryId]] : [],
  );

  return db.transaction(async (tx): Promise<AddedLine> => {
    const status = await lock(tx, statement, target.accountIds);
    if (status !== "checked") return NOT_FOUND;
    // Read again under the lock: asked twice, it adds one row.
    const { lines } = await openLines(tx, target, statement);
    const line = lines.find((l) => l.id === lineId);
    if (!line) return NOT_FOUND;
    if (!isOpenLine(line)) return ALREADY;
    const claims = lines.flatMap((l) =>
      l.id !== lineId && l.transactionId
        ? [{ transactionId: l.transactionId, direction: l.direction }]
        : [],
    );
    const holds = await loadHolds(tx, target);
    const written = await addLine(tx, target, line, categories, claims, holds);
    if (!written.transactionId) {
      return {
        ok: false,
        reason:
          "A transaction with this line's reference is already recorded and doesn't agree with it.",
      };
    }
    await tx
      .update(financeStatementLines)
      .set(written)
      .where(
        and(
          eq(financeStatementLines.id, lineId),
          eq(financeStatementLines.userId, ownerId),
        ),
      );
    return { ok: true, transactionId: written.transactionId };
  });
}
