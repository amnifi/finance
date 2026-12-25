/**
 * Statement mail to compared lines: finds the PDFs a sender's mail carries,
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
  gte,
  inArray,
  lt,
  ne,
  notInArray,
  or,
} from "drizzle-orm";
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
import {
  GmailApiError,
  getGmailAttachment,
  getGmailMessage,
  listGmailMessageIds,
} from "@/lib/google/gmail";
import { newFinanceStatementId, newFinanceStatementLineId } from "@/lib/ids";
import { addDays, fromWallClock } from "./cycle";
import {
  type DraftContext,
  draftRow,
  fileByMerchant,
  type ImportDraft,
  loadDraftContext,
} from "./import-draft";
import { ruleToGmail, senderNamed } from "./mail-query";
import { enqueueStatementRead } from "./mail-queue";
import { MailboxNeedsReauthError, mailboxAccessToken } from "./mailboxes";
import { financeDayKey } from "./model";
import { openSecret } from "./secrets";
import { poolMembersOf } from "./settlement-link";
import { extractStatement, verifyStatement } from "./statement-extract";
import {
  type BookRow,
  type LineMatch,
  matchStatement,
} from "./statement-match";
import { type PdfRead, readPdf } from "./statement-pdf";
import { findStatementAccount, statementTable } from "./statement-text";
import type { Statement, StatementLine } from "./statement-types";

/** Statements one check records; the rest wait for the next. */
const CHECK_MAX = 24;
/** How far down a search's results a check looks. */
const SCAN_MAX = 1000;
/** `readPdf`'s own limit, checked here first so the file is never fetched. */
const PDF_MAX_BYTES = 10 * 1024 * 1024;
/** How far either side of the period a transaction can be a line of it. */
const BOOK_DAYS = 10;
const STATEMENT_ACCOUNTS: FinanceAccountType[] = [
  "savings",
  "current",
  "credit_card",
];
/** A bank's stars or Xs over part of a number: not a reference to record. */
const MASKED = /[*\u2022]|x{4,}|xx+\d|\dxx+/i;

const TOO_LARGE =
  "This PDF is larger than 10 MB or 100 pages, so it wasn't read.";

const PDF_PROBLEMS: Record<
  Extract<PdfRead, { ok: false }>["reason"],
  [FinanceStatementStatus, string]
> = {
  password_needed: [
    "needs_password",
    "This PDF needs a password. Choose a saved password for this sender.",
  ],
  password_wrong: [
    "needs_password",
    "The saved password didn't open this PDF. Update it, then read the statement again.",
  ],
  too_large: ["unreadable", TOO_LARGE],
  no_text: [
    "unreadable",
    "This PDF has no text to read. Scanned statements aren't supported.",
  ],
  unreadable: ["unreadable", "This PDF couldn't be opened. It may be damaged."],
};

// ---------------------------------------------------------------- checking

/**
 * The Gmail search for a sender's statement mail. What the owner typed goes
 * through `ruleToGmail`, so it stays a value and never becomes an operator.
 */
function statementQuery(
  source: FinanceStatementSource,
  since: string | null,
): string | null {
  const term = (field: "from" | "subject", value: string) =>
    ruleToGmail({ type: "rule", id: "", field, negate: false, value });
  const from = term("from", senderOf(source));
  if (!from) return null;

  let window = "newer_than:5d";
  if (since !== null) {
    const day = since.length === 7 ? `${since}-01` : since;
    const start = fromWallClock(`${day}T00:00`);
    if (!start) throw new Error("That start date isn't a date.");
    // Seconds, not a date: Gmail reads a date in its own zone, not India's.
    window = `after:${start.getTime() / 1000}`;
  }
  return [
    from,
    "has:attachment filename:pdf",
    ...(source.subjectWords ?? "")
      .split(/\s+/)
      .flatMap((word) => term("subject", word) ?? []),
    window,
  ].join(" ");
}

function senderOf(source: FinanceStatementSource): string {
  return source.sender.trim().toLowerCase().replace(/^\*?@/, "");
}

/** Records the unread statement PDFs of one mailbox, at most `room`. */
async function collect(
  source: FinanceStatementSource,
  mailbox: FinanceMailbox,
  query: string,
  room: number,
): Promise<number> {
  const token = await mailboxAccessToken(mailbox);
  const ids: string[] = [];
  let pageToken: string | null = null;
  do {
    const page = await listGmailMessageIds(token, { query, pageToken });
    ids.push(...page.ids);
    pageToken = page.nextPageToken;
  } while (pageToken && ids.length < SCAN_MAX);
  if (ids.length === 0) return 0;

  const recorded = await db
    .select({ id: financeStatements.gmailMessageId })
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.userId, source.userId),
        inArray(financeStatements.gmailMessageId, ids),
      ),
    );
  const read = new Set(recorded.map((r) => r.id));

  let added = 0;
  // Gmail lists the newest first.
  for (const id of ids.reverse()) {
    if (added >= room) break;
    if (read.has(id)) continue;
    const message = await getGmailMessage(token, id);
    const from = message.verifiedFrom;
    if (!from || !senderNamed(from, [senderOf(source)])) continue;
    const pdfs = message.attachments.filter(
      (a) =>
        a.mimeType === "application/pdf" || /\.pdf$/i.test(a.filename.trim()),
    );
    if (pdfs.length === 0) continue;
    // A mail is recorded whole or not at all: a recorded one isn't read again.
    if (added > 0 && added + pdfs.length > room) break;
    const rows = await db
      .insert(financeStatements)
      .values(
        pdfs.slice(0, room).map((pdf) => ({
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
    added += rows.length;
  }
  return added;
}

/**
 * Searches every connected mailbox for a sender's statements and queues each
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
  if (!query) return;

  const mailboxes = await db
    .select()
    .from(financeMailboxes)
    .where(
      and(
        eq(financeMailboxes.userId, source.userId),
        eq(financeMailboxes.status, "active"),
      ),
    )
    .orderBy(asc(financeMailboxes.createdAt));
  let room = CHECK_MAX;
  let failed = false;
  for (const mailbox of mailboxes) {
    if (room <= 0) break;
    try {
      room -= await collect(source, mailbox, query, room);
    } catch (error) {
      // A mailbox to reconnect is marked already; retrying won't help it.
      if (!(error instanceof MailboxNeedsReauthError)) failed = true;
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
        eq(financeStatements.sourceId, source.id),
        eq(financeStatements.status, "reading"),
      ),
    );
  for (const { id } of waiting) await enqueueStatementRead(id);

  if (failed) {
    throw new Error(`Checking statement source ${source.id} failed.`);
  }
}

// ----------------------------------------------------------------- reading

/** A row that may still be read: every status but these two. */
const readable = (statement: FinanceStatement) =>
  and(
    eq(financeStatements.id, statement.id),
    eq(financeStatements.userId, statement.userId),
    notInArray(financeStatements.status, ["checked", "duplicate"]),
  );

async function settle(
  statement: FinanceStatement,
  status: FinanceStatementStatus,
  error: string | null,
  accountId?: string,
): Promise<void> {
  await db
    .update(financeStatements)
    .set({ status, error, accountId })
    .where(readable(statement));
}

/** What the owner is told once the last attempt has failed. */
function failureReason(error: unknown): string {
  if (error instanceof AiUnavailableError) {
    return "The AI model wasn't available. Read this statement again later.";
  }
  if (error instanceof MailboxNeedsReauthError) {
    return "Reconnect the Gmail account this came from, then read it again.";
  }
  if (error instanceof GmailApiError && error.status === 404) {
    return "This email is no longer in the Gmail account.";
  }
  return "Something went wrong while reading this statement. Try again.";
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
  if (!statement) return;
  if (statement.status === "checked" || statement.status === "duplicate")
    return;
  try {
    await read(statement);
  } catch (error) {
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
  const [source] = statement.sourceId
    ? await db
        .select()
        .from(financeStatementSources)
        .where(
          and(
            eq(financeStatementSources.id, statement.sourceId),
            eq(financeStatementSources.userId, ownerId),
          ),
        )
    : [];
  if (!source) {
    return settle(
      statement,
      "failed",
      "The sender this statement was read for was removed.",
    );
  }
  const [mailbox] = statement.mailboxId
    ? await db
        .select()
        .from(financeMailboxes)
        .where(
          and(
            eq(financeMailboxes.id, statement.mailboxId),
            eq(financeMailboxes.userId, ownerId),
          ),
        )
    : [];
  if (!mailbox) {
    return settle(
      statement,
      "failed",
      "The Gmail account this statement came from was removed.",
    );
  }

  const token = await mailboxAccessToken(mailbox);
  const message = await getGmailMessage(token, statement.gmailMessageId);
  const from = message.verifiedFrom;
  if (!from || !senderNamed(from, [senderOf(source)])) {
    return settle(
      statement,
      "failed",
      "Gmail couldn't verify that this email came from the sender, so it wasn't read.",
    );
  }
  // By part: Gmail's attachment ids change from one fetch to the next.
  const attachment = message.attachments.find(
    (a) => a.partId === statement.partId,
  );
  if (!attachment) {
    return settle(statement, "unreadable", "The PDF is not on this email.");
  }
  if (attachment.size > PDF_MAX_BYTES) {
    return settle(statement, "unreadable", TOO_LARGE);
  }
  const bytes = await getGmailAttachment(
    token,
    message.id,
    attachment.attachmentId,
  );
  if (!(await claimFile(statement, bytes))) return;

  const password = source.secretId
    ? await openSecret(ownerId, source.secretId)
    : null;
  const pdf = await readPdf(bytes, password);
  if (!pdf.ok) return settle(statement, ...PDF_PROBLEMS[pdf.reason]);

  const accounts = await db
    .select({
      id: financeAccounts.id,
      type: financeAccounts.type,
      last4: financeAccounts.last4,
    })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.userId, ownerId),
        inArray(financeAccounts.type, STATEMENT_ACCOUNTS),
      ),
    );
  // The sender's account, one the owner chose for this statement, or the one
  // the statement names. Looked up among the owner's own.
  const accountId =
    source.accountId ??
    statement.accountId ??
    findStatementAccount(pdf.lines, accounts);
  const account = accounts.find((a) => a.id === accountId);
  if (!account) {
    return settle(
      statement,
      "needs_account",
      "Couldn't tell which account this statement is for. Choose the account for this sender.",
    );
  }

  const [owner] = await db
    .select({ name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, ownerId));
  const table = statementTable(pdf.lines, {
    name: owner.name,
    emails: [owner.email, mailbox.email],
  });
  if (table.length === 0) {
    return settle(
      statement,
      "unreadable",
      "No table of transactions was found in this PDF.",
    );
  }
  const kind = account.type === "credit_card" ? "card" : "bank";
  const extracted = await extractStatement(ownerId, table, kind);
  if (!extracted.ok) {
    return settle(statement, "unreadable", extracted.reason, account.id);
  }
  const unbalanced = verifyStatement(extracted.statement, kind);
  if (unbalanced) {
    return settle(statement, "not_balanced", unbalanced, account.id);
  }
  await write(statement, account.id, extracted.statement);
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
      .set({ status: "duplicate", fileHash: null, error: null })
      .where(readable(statement));
    return false;
  };
  const [other] = await db
    .select({ id: financeStatements.id })
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.userId, statement.userId),
        eq(financeStatements.fileHash, hash),
        ne(financeStatements.id, statement.id),
      ),
    )
    .limit(1);
  if (other) return duplicate();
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
  ownerId: string,
  accountId: string,
  period: Target["period"],
): Promise<Target> {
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
    accountId,
    accountIds: await poolMembersOf(db, ownerId, accountId),
    trackedSince: financeDayKey(account.createdAt),
    period,
    context: await loadDraftContext(ownerId),
  };
}

/** The owner's transactions that could be a line, ignored ones included. */
async function loadBooks(reader: Reader, target: Target): Promise<BookRow[]> {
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

function compare(
  target: Target,
  lines: StatementLine[],
  rows: BookRow[],
): Map<number, LineMatch> {
  const result = matchStatement({
    lines,
    rows,
    accountIds: target.accountIds,
    trackedSince: target.trackedSince,
    period: target.period,
  });
  return new Map(result.lines.map((line) => [line.position, line]));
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
): Promise<Map<number, string>> {
  const found = compare(target, lines, rows);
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
 * Adds the line as a transaction waiting for review. Where the account already
 * holds its reference, the line is that row, or unclear when it can't be.
 */
async function addLine(
  tx: Tx,
  target: Target,
  line: StatementLine,
  categories: Map<number, string>,
  taken: Set<string>,
): Promise<Written> {
  const draft = draftFor(target, line);
  if (draft.card.kind === "ordinary") {
    draft.row.categoryId = categories.get(line.position) ?? null;
  }
  const t = financeTransactions;
  const [added] = await tx
    .insert(t)
    .values(draft.row)
    .onConflictDoNothing()
    .returning({ id: t.id });
  if (added) {
    taken.add(added.id);
    return { outcome: "added", transactionId: added.id };
  }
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
  const same =
    existing !== undefined &&
    !taken.has(existing.id) &&
    !existing.balanceCheck &&
    existing.currency === "INR" &&
    existing.amount === line.amount;
  if (!same) return { outcome: "unclear", transactionId: null };
  taken.add(existing.id);
  return { outcome: "matched", transactionId: existing.id };
}

/**
 * Stores what each line turned out to be, adding the missing ones. `held` are
 * the transactions other lines of this statement already have.
 */
async function resolveLines(
  tx: Tx,
  target: Target,
  lines: StatementLine[],
  rows: BookRow[],
  categories: Map<number, string>,
  held: Iterable<string>,
): Promise<Map<number, Written>> {
  const found = compare(target, lines, rows);
  const taken = new Set(held);
  for (const { transactionId } of found.values()) {
    if (transactionId) taken.add(transactionId);
  }

  const written = new Map<number, Written>();
  for (const line of lines) {
    const match = found.get(line.position) as LineMatch;
    if (match.outcome !== "missing") {
      written.set(line.position, {
        outcome: match.outcome,
        transactionId: match.transactionId,
      });
      continue;
    }
    written.set(
      line.position,
      await addLine(tx, target, line, categories, taken),
    );
  }
  return written;
}

/**
 * Locks the statement, then its accounts, so two statements of one account
 * can't both add a payment. Returns the status found under the lock.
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
      ),
    )
    .for("update");
  await tx
    .select({ id: financeAccounts.id })
    .from(financeAccounts)
    .where(
      and(
        eq(financeAccounts.userId, statement.userId),
        inArray(financeAccounts.id, accountIds),
      ),
    )
    .orderBy(asc(financeAccounts.id))
    // Not `update`: that would also stall an alert importing its row.
    .for("no key update");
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
  const target = await targetFor(statement.userId, accountId, {
    start: content.periodStart,
    end: content.periodEnd,
  });
  const categories = await categoriesFor(
    target,
    content.lines,
    await loadBooks(db, target),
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
        accountId,
        periodStart: content.periodStart,
        periodEnd: content.periodEnd,
        opening: content.opening,
        closing: content.closing,
        checkedAt: new Date(),
      })
      .where(eq(financeStatements.id, statement.id));
    return written;
  });
  if (written) await auditChecked(statement, written);
}

// -------------------------------------------------------------- rechecking

type StoredLine = typeof financeStatementLines.$inferSelect;

/**
 * Lines a recheck leaves alone: added (even if the owner deleted the row, or
 * it would come back), dismissed, and matched while the row still exists,
 * which covers the matches the owner chose.
 */
const stays = (line: StoredLine) =>
  line.outcome === "added" ||
  line.outcome === "dismissed" ||
  (line.outcome === "matched" && line.transactionId !== null);

/**
 * The books less what the kept lines hold. A transfer between two pooled
 * cards is a line on each side, so only the held side goes.
 */
function withoutHeld(
  target: Target,
  rows: BookRow[],
  kept: StoredLine[],
): BookRow[] {
  const accounts = new Set(target.accountIds);
  return rows.flatMap((row) => {
    const sides = new Set(
      kept.flatMap((l) => (l.transactionId === row.id ? [l.direction] : [])),
    );
    if (sides.size === 0) return [row];
    const bothSides =
      row.accountId !== null &&
      accounts.has(row.accountId) &&
      row.settledAccountId !== null &&
      accounts.has(row.settledAccountId);
    if (!bothSides || sides.size > 1) return [];
    return sides.has("debit")
      ? [{ ...row, accountId: null }]
      : [{ ...row, settledAccountId: null }];
  });
}

/** The owner's statement and what to compare it with; null unless checked. */
async function checkedStatement(ownerId: string, statementId: string) {
  const [statement] = await db
    .select()
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.id, statementId),
        eq(financeStatements.userId, ownerId),
      ),
    );
  if (statement?.status !== "checked") return null;
  const { accountId, periodStart, periodEnd } = statement;
  if (!accountId || !periodStart || !periodEnd) return null;
  const target = await targetFor(ownerId, accountId, {
    start: periodStart,
    end: periodEnd,
  });
  return { statement, target };
}

/**
 * A statement's lines as they stand: those to compare again, what the others
 * hold, and the books left for the open ones.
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
  const kept = lines.filter(stays);
  const books = await loadBooks(reader, target);
  return {
    lines,
    open: lines.filter((line) => !stays(line)),
    held: kept.flatMap((l) => (l.transactionId ? [l.transactionId] : [])),
    books,
    rows: withoutHeld(target, books, kept),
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
  const categories = await categoriesFor(target, before.open, before.rows);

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
        .where(eq(financeStatementLines.id, line.id));
    }
    await tx
      .update(financeStatements)
      .set({ checkedAt: new Date() })
      .where(eq(financeStatements.id, statementId));
    return written;
  });
  if (written) await auditChecked(statement, written);
}

// ------------------------------------------------------------- for the owner

export type StatementComparison = {
  lines: { id: string; candidates: string[] }[];
  booksOnly: string[];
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
  const result = matchStatement({
    lines: open,
    rows,
    accountIds: target.accountIds,
    trackedSince: target.trackedSince,
    period: target.period,
  });
  const today = new Map(result.lines.map((l) => [l.position, l]));
  const accounted = new Set(held);
  return {
    lines: lines.flatMap((line) => {
      const match = today.get(line.position);
      return line.outcome === "unclear" && match?.outcome === "unclear"
        ? [{ id: line.id, candidates: match.candidates }]
        : [];
    }),
    booksOnly: result.booksOnly
      .map((row) => row.id)
      .filter((id) => !accounted.has(id)),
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

const canAdd = (line: StoredLine) =>
  line.outcome !== "added" && line.outcome !== "matched";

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
  if (!canAdd(asked)) return ALREADY;
  const found = await checkedStatement(ownerId, asked.statementId);
  if (!found) return NOT_FOUND;
  const { statement, target } = found;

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
    if (!canAdd(line)) return ALREADY;
    const taken = new Set(
      lines.flatMap((l) =>
        l.id !== lineId && l.transactionId ? [l.transactionId] : [],
      ),
    );
    const written = await addLine(tx, target, line, categories, taken);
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
      .where(eq(financeStatementLines.id, lineId));
    return { ok: true, transactionId: written.transactionId };
  });
}
