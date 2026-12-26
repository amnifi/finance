"use server";

import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
} from "drizzle-orm";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/actions";
import { AiUnavailableError } from "@/lib/ai/chat";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { db } from "@/lib/db";
import {
  type FinanceStatementLine,
  financeAccounts,
  financeSecrets,
  financeStatementLines,
  financeStatementSources,
  financeStatements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { audit, authorize, done } from "@/lib/finance/action-context";
import { aiLimitReached } from "@/lib/finance/ai-limit";
import { daysBetween } from "@/lib/finance/cycle";
import {
  enqueueStatementCheck,
  enqueueStatementRead,
} from "@/lib/finance/mail-queue";
import { financeDayKey } from "@/lib/finance/model";
import {
  createSecret,
  deleteSecret,
  updateSecret,
} from "@/lib/finance/secrets";
import { lockAccounts, poolMembersOf } from "@/lib/finance/settlement-link";
import { bothSides, sidesOf } from "@/lib/finance/statement-claims";
import type { FixAction } from "@/lib/finance/statement-fix";
import {
  applyFix,
  ENTRY_GONE,
  setKept,
} from "@/lib/finance/statement-fix-store";
import {
  addStatementLine,
  compareStatement,
  holdOn,
  isOpenLine,
  loadHolds,
  recheckStatement,
  releaseLines,
  STATEMENT_ACCOUNTS,
} from "@/lib/finance/statement-importer";
import { type AiPick, leftoversOf } from "@/lib/finance/statement-leftovers";
import { WINDOW_DAYS } from "@/lib/finance/statement-match";
import { getStatement } from "@/lib/finance/statement-queries";
import { aiPickLeftovers, SUGGEST_MAX } from "@/lib/finance/statement-suggest";
import { newFinanceStatementSourceId } from "@/lib/ids";
import { deleteTransaction } from "../actions";

/**
 * Everything a person can do to statement senders, statements and saved
 * passwords. A password goes in and never comes out: no result, audit entry
 * or log line here holds one. Database errors quote the row, so none is
 * passed on or logged.
 */

const NAME_MAX = 60;
const VALUE_MAX = 128;
const SUBJECT_MAX = 100;
const SENDER_MAX = 254;
/** How far back "check older statements" goes. */
const MONTHS_MAX = 24;
/** How many statements one request may name; "all" has no limit. */
const CHOICE_MAX = 5_000;

const BAD_REQUEST =
  "That request wasn't understood. Reload the page and try again.";
const SECRET_GONE = "That password is gone.";
const SOURCE_GONE = "That sender is gone.";
const STATEMENT_GONE = "That statement is gone.";
const LINE_GONE = "That statement line is gone.";
const IN_BOOKS = "This line is already in your books.";
const NOT_THIS_LINE = "That transaction can't be this line.";
const NAME_TAKEN =
  "You already have a saved password with that name. Choose another.";

type Refused = { ok: false; error: string };

const refuse = (error: string): Refused => ({ ok: false, error });

// These actions are public endpoints, so a request may hold anything.
const isObject = (input: unknown) =>
  typeof input === "object" && input !== null;

/** A string the database takes: Postgres refuses a NUL byte. */
const isText = (value: unknown): value is string =>
  typeof value === "string" && !value.includes("\u0000");

const isOptionalText = (value: unknown) =>
  value === undefined || value === null || isText(value);

function isUniqueViolation(error: unknown): boolean {
  const { code, cause } = (error ?? {}) as {
    code?: string;
    cause?: { code?: string };
  };
  return code === "23505" || cause?.code === "23505";
}

// ----------------------------------------------------------------- queueing

/** Whether every job was taken. Run together, so they share one time limit. */
async function queued(jobs: Promise<void>[]): Promise<boolean> {
  const results = await Promise.allSettled(jobs);
  const failed = results.some((result) => result.status === "rejected");
  if (failed) console.error("[finance] queueing statement work failed");
  return !failed;
}

/**
 * Queues statements already marked `reading`; false when the queue didn't take
 * them all. The change is saved by then. A later check of the sender picks up
 * its marked rows, but only while the sender is on; otherwise a row stays
 * `reading` until the owner retries it.
 */
const queueReads = (statementIds: string[]) =>
  queued(statementIds.map((id) => enqueueStatementRead(id)));

/** Marks the owner's statements waiting on `status`, to be read again. */
async function markWaiting(
  ownerId: string,
  sourceIds: string[],
  status: "needs_password" | "needs_account" = "needs_password",
): Promise<string[]> {
  if (sourceIds.length === 0) return [];
  const rows = await db
    .update(financeStatements)
    .set({ status: "reading", error: null })
    .where(
      and(
        eq(financeStatements.userId, ownerId),
        eq(financeStatements.status, status),
        isNull(financeStatements.deletedAt),
        inArray(financeStatements.sourceId, sourceIds),
      ),
    )
    .returning({ id: financeStatements.id });
  return rows.map((row) => row.id);
}

// ------------------------------------------------------------------ lookups

async function findSource(ownerId: string, id: string) {
  const [row] = await db
    .select()
    .from(financeStatementSources)
    .where(
      and(
        eq(financeStatementSources.userId, ownerId),
        eq(financeStatementSources.id, id),
      ),
    );
  return row;
}

/** One of the owner's statements, unless they deleted it. */
async function findStatement(ownerId: string, id: string) {
  const [row] = await db
    .select()
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.userId, ownerId),
        eq(financeStatements.id, id),
        isNull(financeStatements.deletedAt),
      ),
    );
  return row;
}

/** Why an account can't take statements, or null. */
async function accountProblem(
  ownerId: string,
  id: string,
): Promise<string | null> {
  const [account] = await db
    .select({ type: financeAccounts.type, currency: financeAccounts.currency })
    .from(financeAccounts)
    .where(
      and(eq(financeAccounts.userId, ownerId), eq(financeAccounts.id, id)),
    );
  if (!account) return "That account is gone.";
  const reads = STATEMENT_ACCOUNTS.includes(account.type);
  return reads && account.currency === "INR"
    ? null
    : "Choose a savings account, current account or credit card in rupees.";
}

async function secretProblem(
  ownerId: string,
  id: string,
): Promise<string | null> {
  const [secret] = await db
    .select({ id: financeSecrets.id })
    .from(financeSecrets)
    .where(and(eq(financeSecrets.userId, ownerId), eq(financeSecrets.id, id)));
  return secret ? null : SECRET_GONE;
}

// ------------------------------------------------------------------ secrets

/**
 * Saves a password under a name. With an `id` and no `value`, only the name
 * changes. A new value makes the statements waiting on it be read again;
 * `started` is false when that couldn't be queued.
 */
export async function saveSecret(input: {
  id?: string | null;
  name: string;
  value?: string;
}): Promise<ActionResult<{ id: string; started: boolean }>> {
  const ctx = await authorize("finance.secret.save");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  if (!isObject(input)) return refuse(BAD_REQUEST);
  if (!isOptionalText(input.id)) return refuse(SECRET_GONE);
  if (!isOptionalText(input.name)) return refuse(BAD_REQUEST);
  const id = input.id || null;
  const name = (input.name ?? "").replace(/\s+/g, " ").trim();
  if (!name) return refuse("Give the password a name.");
  if (name.length > NAME_MAX) {
    return refuse(`Keep the name under ${NAME_MAX} characters.`);
  }
  // Never trimmed: spaces may be part of a password.
  const { value } = input;
  if (value === undefined) {
    if (!id) return refuse("Enter the password.");
  } else if (!isText(value) || value.length === 0) {
    return refuse("Enter the password.");
  } else if (value.length > VALUE_MAX) {
    return refuse(`A password can be ${VALUE_MAX} characters at most.`);
  }

  let savedId: string;
  try {
    if (id) {
      if (!(await updateSecret(ctx.ownerId, id, { name, value }))) {
        return refuse(SECRET_GONE);
      }
      savedId = id;
    } else {
      savedId = (
        await createSecret(ctx.ownerId, { name, value: value as string })
      ).id;
    }
  } catch (error) {
    if (isUniqueViolation(error)) return refuse(NAME_TAKEN);
    console.error("[finance] saving a secret failed");
    return refuse("Couldn't save that password. Try again.");
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    id ? "finance.secret.updated" : "finance.secret.created",
    "finance_secret",
    savedId,
  );

  let started = true;
  if (id && value !== undefined) {
    const sources = await db
      .select({ id: financeStatementSources.id })
      .from(financeStatementSources)
      .where(
        and(
          eq(financeStatementSources.userId, ctx.ownerId),
          eq(financeStatementSources.secretId, id),
        ),
      );
    started = await queueReads(
      await markWaiting(
        ctx.ownerId,
        sources.map((source) => source.id),
      ),
    );
  }
  revalidatePath("/app/finance", "layout");
  return { ok: true, data: { id: savedId, started } };
}

export async function removeSecret(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.secret.delete");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  if (!isText(id)) return refuse(SECRET_GONE);
  const { deleted, usedBy } = await deleteSecret(ctx.ownerId, id);
  if (usedBy.length > 0) {
    return refuse(
      `Used by ${usedBy.join(", ")}. Choose another password there first.`,
    );
  }
  if (!deleted) return refuse(SECRET_GONE);
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.secret.deleted",
    "finance_secret",
    id,
  );
  return done();
}

// ------------------------------------------------------------------ senders

const LOCAL_PART = /^[a-z0-9._%+-]+$/;
const DOMAIN =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
/** Endings anyone can register under: naming one would trust them all. */
const SHARED_SUFFIXES = new Set([
  "ac.in",
  "bank.in",
  "co.in",
  "co.uk",
  "com.au",
  "edu.in",
  "fin.in",
  "firm.in",
  "gen.in",
  "gov.in",
  "ind.in",
  "mil.in",
  "net.in",
  "nic.in",
  "org.in",
  "res.in",
]);

/** An address or a domain as `senderNamed` compares it, or null. */
function parseSender(input: string): string | null {
  const sender = input.trim().toLowerCase();
  if (sender.length > SENDER_MAX) return null;
  const at = sender.indexOf("@");
  if (at >= 0 && !LOCAL_PART.test(sender.slice(0, at))) return null;
  const host = sender.slice(at + 1);
  if (!DOMAIN.test(host) || SHARED_SUFFIXES.has(host)) return null;
  return sender;
}

/**
 * Adds a sender, or with `id` changes only the fields passed; null clears
 * `subjectWords`, `accountId` or `secretId`. An enabled one is checked now.
 * `started` is false when a check or a read couldn't be queued.
 */
export async function saveStatementSource(input: {
  id?: string | null;
  sender?: string;
  subjectWords?: string | null;
  accountId?: string | null;
  secretId?: string | null;
  enabled?: boolean;
}): Promise<ActionResult<{ id: string; started: boolean }>> {
  const ctx = await authorize("finance.statement_source.save");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  if (!isObject(input)) return refuse(BAD_REQUEST);
  if (!isOptionalText(input.id)) return refuse(SOURCE_GONE);
  const { sender, subjectWords, accountId, secretId, enabled } = input;
  if (![sender, subjectWords, accountId, secretId].every(isOptionalText)) {
    return refuse(BAD_REQUEST);
  }
  // Anything else would read as "off" and stop the checks unasked.
  if (enabled !== undefined && typeof enabled !== "boolean") {
    return refuse(BAD_REQUEST);
  }
  const id = input.id || null;
  const current = id ? await findSource(ctx.ownerId, id) : undefined;
  if (id && !current) return refuse(SOURCE_GONE);

  const changes: Partial<typeof financeStatementSources.$inferInsert> = {};
  if (sender !== undefined || !id) {
    const parsed = parseSender(sender ?? "");
    if (!parsed) {
      return refuse(
        "Enter the bank's email address or domain, like alerts@example.com or example.com.",
      );
    }
    changes.sender = parsed;
  }
  if (subjectWords !== undefined) {
    const words = (subjectWords ?? "").replace(/\s+/g, " ").trim();
    if (words.length > SUBJECT_MAX) {
      return refuse(`Keep the subject words under ${SUBJECT_MAX} characters.`);
    }
    changes.subjectWords = words || null;
  }
  if (accountId !== undefined) {
    changes.accountId = accountId || null;
    const problem =
      changes.accountId &&
      (await accountProblem(ctx.ownerId, changes.accountId));
    if (problem) return refuse(problem);
  }
  if (secretId !== undefined) {
    changes.secretId = secretId || null;
    const problem =
      changes.secretId && (await secretProblem(ctx.ownerId, changes.secretId));
    if (problem) return refuse(problem);
  }
  if (enabled !== undefined) changes.enabled = enabled;

  const savedId = id ?? newFinanceStatementSourceId();
  if (!id) {
    await db.insert(financeStatementSources).values({
      ...changes,
      id: savedId,
      userId: ctx.ownerId,
      sender: changes.sender as string,
    });
  } else if (Object.keys(changes).length > 0) {
    await db
      .update(financeStatementSources)
      .set(changes)
      .where(
        and(
          eq(financeStatementSources.userId, ctx.ownerId),
          eq(financeStatementSources.id, id),
        ),
      );
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    id
      ? "finance.statement_source.updated"
      : "finance.statement_source.created",
    "finance_statement_source",
    savedId,
  );

  const waiting: string[] = [];
  if (current && changes.secretId && changes.secretId !== current.secretId) {
    waiting.push(...(await markWaiting(ctx.ownerId, [savedId])));
  }
  if (current && changes.accountId && changes.accountId !== current.accountId) {
    waiting.push(
      ...(await markWaiting(ctx.ownerId, [savedId], "needs_account")),
    );
  }
  const jobs = [queueReads(waiting)];
  if (changes.enabled ?? current?.enabled ?? true) {
    jobs.push(queued([enqueueStatementCheck(savedId, null)]));
  }
  const started = (await Promise.all(jobs)).every(Boolean);
  revalidatePath("/app/finance", "layout");
  return { ok: true, data: { id: savedId, started } };
}

/** Stops reading a sender's mail. Its statements stay. */
export async function removeStatementSource(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.statement_source.delete");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  if (!isText(id)) return refuse(SOURCE_GONE);
  const deleted = await db
    .delete(financeStatementSources)
    .where(
      and(
        eq(financeStatementSources.userId, ctx.ownerId),
        eq(financeStatementSources.id, id),
      ),
    )
    .returning({ id: financeStatementSources.id });
  if (deleted.length === 0) return refuse(SOURCE_GONE);
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.statement_source.deleted",
    "finance_statement_source",
    id,
  );
  return done();
}

/** Looks for a sender's statements from the start of a month. */
export async function checkOlderStatements(input: {
  sourceId: string;
  sinceMonth: string;
}): Promise<ActionResult> {
  const ctx = await authorize("finance.statement_source.check");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  if (!isObject(input)) return refuse(BAD_REQUEST);
  const since = input.sinceMonth;
  if (!isText(since) || !/^\d{4}-(0[1-9]|1[0-2])$/.test(since)) {
    return refuse("Choose the month to start from.");
  }
  const months = (month: string) =>
    Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
  const back = months(financeDayKey(new Date())) - months(since);
  if (back < 0) return refuse("That month is in the future.");
  if (back > MONTHS_MAX) {
    return refuse(`Choose a month in the last ${MONTHS_MAX} months.`);
  }
  if (!isText(input.sourceId)) return refuse(SOURCE_GONE);
  const source = await findSource(ctx.ownerId, input.sourceId);
  if (!source) return refuse(SOURCE_GONE);
  if (!source.enabled) return refuse("Turn this sender on first.");

  try {
    await enqueueStatementCheck(source.id, since);
  } catch {
    console.error("[finance] queueing a statement check failed");
    return refuse("Couldn't start the check. Try again.");
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.statement_source.check_requested",
    "finance_statement_source",
    source.id,
  );
  return done();
}

// --------------------------------------------------------------- statements

/**
 * Reads a statement again. A chosen account is kept on the statement; a
 * chosen password on its sender, so later statements use it too.
 */
export async function retryStatement(input: {
  id: string;
  accountId?: string | null;
  secretId?: string | null;
}): Promise<ActionResult> {
  const ctx = await authorize("finance.statement.retry");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  if (!isObject(input)) return refuse(BAD_REQUEST);
  if (!isText(input.id)) return refuse(STATEMENT_GONE);
  if (![input.accountId, input.secretId].every(isOptionalText)) {
    return refuse(BAD_REQUEST);
  }
  const statement = await findStatement(ctx.ownerId, input.id);
  if (!statement) return refuse(STATEMENT_GONE);
  const alreadyRead = "That statement has already been read.";
  if (statement.status === "checked" || statement.status === "duplicate") {
    return refuse(alreadyRead);
  }
  const source = statement.sourceId
    ? await findSource(ctx.ownerId, statement.sourceId)
    : undefined;
  // A check of the mail takes over a row whose sender or mailbox was removed.
  if (!source) {
    return refuse(
      statement.mailboxId
        ? "The sender this statement was read for was removed. Add the sender again, then check its older statements."
        : "The sender and the Gmail account for this statement were removed. Connect the account and add the sender again, then check its older statements.",
    );
  }
  if (!statement.mailboxId) {
    return refuse(
      "The Gmail account this statement came from was disconnected. Connect it again, then check this sender's older statements.",
    );
  }
  const accountId = input.accountId || undefined;
  if (accountId) {
    const problem = await accountProblem(ctx.ownerId, accountId);
    if (problem) return refuse(problem);
  }
  const secretId = input.secretId || undefined;
  if (secretId) {
    const problem = await secretProblem(ctx.ownerId, secretId);
    if (problem) return refuse(problem);
  }

  const newSecret = secretId !== undefined && secretId !== source.secretId;
  const marked = await db.transaction(async (tx) => {
    const rows = await tx
      .update(financeStatements)
      .set({ status: "reading", error: null, accountId })
      .where(
        and(
          eq(financeStatements.userId, ctx.ownerId),
          eq(financeStatements.id, statement.id),
          isNull(financeStatements.deletedAt),
          notInArray(financeStatements.status, ["checked", "duplicate"]),
        ),
      )
      .returning({ id: financeStatements.id });
    if (rows.length > 0 && newSecret) {
      await tx
        .update(financeStatementSources)
        .set({ secretId })
        .where(
          and(
            eq(financeStatementSources.userId, ctx.ownerId),
            eq(financeStatementSources.id, source.id),
          ),
        );
    }
    return rows.length > 0;
  });
  if (!marked) return refuse(alreadyRead);
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.statement.retried",
    "finance_statement",
    statement.id,
    { accountId, secretId },
  );
  const others = newSecret ? await markWaiting(ctx.ownerId, [source.id]) : [];
  const [started] = await Promise.all([
    queued([enqueueStatementRead(statement.id)]),
    queueReads(others),
  ]);
  if (started) return done();
  // Nothing will read it, so it goes back to what it said, unless a job has
  // had it since. A chosen account or password stays saved.
  await db
    .update(financeStatements)
    .set({ status: statement.status, error: statement.error })
    .where(
      and(
        eq(financeStatements.userId, ctx.ownerId),
        eq(financeStatements.id, statement.id),
        eq(financeStatements.status, "reading"),
        isNull(financeStatements.error),
      ),
    );
  revalidatePath("/app/finance", "layout");
  return refuse("Couldn't start reading it. Try again in a minute.");
}

/**
 * Leaves out one account of a PDF that holds several, here and in every other
 * statement of the sender still asking about it. Later ones follow it.
 */
export async function skipStatement(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.statement.skip");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  if (!isText(id)) return refuse(STATEMENT_GONE);
  const statement = await findStatement(ctx.ownerId, id);
  if (!statement) return refuse(STATEMENT_GONE);
  const { accountHint, sourceId } = statement;
  if (statement.status !== "needs_account" || !accountHint) {
    return refuse(
      "Only an account that isn't yours in the app yet, from a PDF with several accounts, can be skipped.",
    );
  }
  const alike = sourceId
    ? and(
        eq(financeStatements.sourceId, sourceId),
        eq(financeStatements.accountHint, accountHint),
      )
    : eq(financeStatements.id, statement.id);
  const skipped = await db
    .update(financeStatements)
    .set({ status: "skipped", error: null })
    .where(
      and(
        eq(financeStatements.userId, ctx.ownerId),
        eq(financeStatements.status, "needs_account"),
        alike,
      ),
    )
    .returning({ id: financeStatements.id });
  for (const row of skipped) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.statement.skipped",
      "finance_statement",
      row.id,
    );
  }
  return done();
}

/** Statements to delete or put back: these, or every one there is. */
type StatementChoice = { ids: string[] } | { all: true };

/** The choice as a filter on the owner's rows, or null if it isn't one. */
function chosenStatements(ownerId: string, input: StatementChoice) {
  if (!isObject(input)) return null;
  const { ids, all } = input as { ids?: unknown; all?: unknown };
  const mine = and(
    eq(financeStatements.userId, ownerId),
    ne(financeStatements.status, "duplicate"),
  );
  if (all === true && ids === undefined) return mine;
  if (all !== undefined && all !== false) return null;
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > CHOICE_MAX) {
    return null;
  }
  return ids.every(isText)
    ? and(mine, inArray(financeStatements.id, ids))
    : null;
}

/**
 * Takes statements off every screen. Their rows and lines stay, hidden, so the
 * same mail isn't read again; no transaction or balance changes. One being
 * read is left, and counted in `stillReading`.
 */
export async function deleteStatements(
  input: StatementChoice,
): Promise<ActionResult<{ ids: string[]; stillReading: number }>> {
  const ctx = await authorize("finance.statement.delete");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  const chosen = chosenStatements(ctx.ownerId, input);
  if (!chosen) return refuse(BAD_REQUEST);
  const shown = and(chosen, isNull(financeStatements.deletedAt));
  const deleted = await db
    .update(financeStatements)
    .set({ deletedAt: new Date() })
    .where(
      and(
        shown,
        // Nothing reads one whose mailbox or sender was removed.
        or(
          ne(financeStatements.status, "reading"),
          isNull(financeStatements.mailboxId),
          isNull(financeStatements.sourceId),
        ),
      ),
    )
    .returning({ id: financeStatements.id });
  const left = await db
    .select({ id: financeStatements.id })
    .from(financeStatements)
    .where(and(shown, eq(financeStatements.status, "reading")));
  if (deleted.length === 0) {
    return refuse(
      left.length > 0
        ? "Still being read. Delete it once that finishes."
        : STATEMENT_GONE,
    );
  }
  const ids = deleted.map((row) => row.id);
  for (const id of ids) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.statement.deleted",
      "finance_statement",
      id,
    );
  }
  revalidatePath("/app/finance", "layout");
  return { ok: true, data: { ids, stillReading: left.length } };
}

/** Puts deleted statements back in the list, as they were. */
export async function restoreStatements(
  input: StatementChoice,
): Promise<ActionResult<{ ids: string[] }>> {
  const ctx = await authorize("finance.statement.restore");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  const chosen = chosenStatements(ctx.ownerId, input);
  if (!chosen) return refuse(BAD_REQUEST);
  const restored = await db
    .update(financeStatements)
    .set({ deletedAt: null })
    .where(and(chosen, isNotNull(financeStatements.deletedAt)))
    .returning({ id: financeStatements.id });
  if (restored.length === 0) return refuse("No deleted statement to restore.");
  const ids = restored.map((row) => row.id);
  for (const id of ids) {
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.statement.restored",
      "finance_statement",
      id,
    );
  }
  revalidatePath("/app/finance", "layout");
  return { ok: true, data: { ids } };
}

/** Compares a checked statement's open lines with today's books. */
export async function recheckStatementAction(
  id: string,
): Promise<ActionResult> {
  const ctx = await authorize("finance.statement.recheck");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  if (!isText(id)) return refuse(STATEMENT_GONE);
  const statement = await findStatement(ctx.ownerId, id);
  if (!statement) return refuse(STATEMENT_GONE);
  if (statement.status !== "checked") {
    return refuse("Only a checked statement can be compared again.");
  }
  try {
    await recheckStatement(ctx.ownerId, statement.id);
  } catch {
    console.error("[finance] rechecking a statement failed", statement.id);
    return refuse("Couldn't compare this statement again. Try again.");
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.statement.rechecked",
    "finance_statement",
    statement.id,
  );
  return done();
}

// -------------------------------------------------------------------- lines

async function findLine(ownerId: string, id: string) {
  const [row] = await db
    .select()
    .from(financeStatementLines)
    .where(
      and(
        eq(financeStatementLines.userId, ownerId),
        eq(financeStatementLines.id, id),
      ),
    );
  return row;
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** Locks the statement and reads the line again under it. */
async function lockLine(tx: Tx, line: FinanceStatementLine) {
  const [statement] = await tx
    .select()
    .from(financeStatements)
    .where(
      and(
        eq(financeStatements.userId, line.userId),
        eq(financeStatements.id, line.statementId),
      ),
    )
    .for("update");
  const [current] = await tx
    .select()
    .from(financeStatementLines)
    .where(
      and(
        eq(financeStatementLines.userId, line.userId),
        eq(financeStatementLines.id, line.id),
      ),
    );
  return { statement, line: current };
}

async function dismissLine(line: FinanceStatementLine): Promise<string | null> {
  return db.transaction(async (tx) => {
    const current = (await lockLine(tx, line)).line;
    if (!current) return LINE_GONE;
    if (!isOpenLine(current)) return IN_BOOKS;
    await tx
      .update(financeStatementLines)
      .set({ outcome: "dismissed", transactionId: null })
      .where(eq(financeStatementLines.id, current.id));
    return null;
  });
}

/**
 * Says which recorded transaction a line is. An unclear line takes one of the
 * candidates it has today; any other takes a row of the statement's account
 * with the same side and amount, days apart at most. The row is not changed.
 */
async function matchLine(
  line: FinanceStatementLine,
  transactionId: string,
): Promise<{ problem: string } | { released: string[] }> {
  if (!isOpenLine(line)) return { problem: IN_BOOKS };
  const ownerId = line.userId;
  let candidates: string[] | null = null;
  if (line.outcome === "unclear") {
    const compared = await compareStatement(ownerId, line.statementId);
    candidates =
      compared?.lines.find((l) => l.id === line.id)?.candidates ?? [];
    if (!candidates.includes(transactionId)) return { problem: NOT_THIS_LINE };
  }

  return db.transaction(async (tx) => {
    const { statement, line: current } = await lockLine(tx, line);
    if (!current || !statement?.accountId) return { problem: LINE_GONE };
    if (!isOpenLine(current)) return { problem: IN_BOOKS };
    // Changed meanwhile, so the check above no longer fits it.
    if (current.outcome !== line.outcome) return { problem: NOT_THIS_LINE };
    // On the transaction: a second connection here can't be had once every
    // one is held by a choice waiting for this statement's lock.
    const accounts = await poolMembersOf(tx, ownerId, statement.accountId);
    // Another statement of the account locks the same rows, in the importer's
    // order, so one transaction can't be given to two lines.
    await lockAccounts(tx, ownerId, accounts);

    const [row] = await tx
      .select()
      .from(financeTransactions)
      .where(
        and(
          eq(financeTransactions.userId, ownerId),
          eq(financeTransactions.id, transactionId),
        ),
      );
    if (!row || row.balanceCheck || row.mergedInto)
      return { problem: NOT_THIS_LINE };
    // A transfer between two pooled cards is a line on each side.
    const two = bothSides(accounts, row);
    if (!candidates) {
      const fits =
        sidesOf(accounts, row).includes(current.direction) &&
        row.currency === "INR" &&
        row.amount === current.amount &&
        Math.abs(daysBetween(current.day, financeDayKey(row.occurredAt))) <=
          WINDOW_DAYS;
      if (!fits) return { problem: NOT_THIS_LINE };
    }

    // This statement's own lines each hold a row outright.
    const [mine] = await tx
      .select({ id: financeStatementLines.id })
      .from(financeStatementLines)
      .where(
        and(
          eq(financeStatementLines.userId, ownerId),
          eq(financeStatementLines.statementId, current.statementId),
          eq(financeStatementLines.transactionId, row.id),
          ne(financeStatementLines.id, current.id),
          two
            ? eq(financeStatementLines.direction, current.direction)
            : undefined,
        ),
      )
      .limit(1);
    // Other statements' lines, by the rule the comparison uses.
    const holds = await loadHolds(tx, {
      ownerId,
      statementId: current.statementId,
      accountIds: accounts,
    });
    const elsewhere = holdOn({
      row,
      holds: holds.filter((h) => h.transactionId === row.id),
      line: current,
      statementAccountId: statement.accountId,
      accountIds: accounts,
    });
    if (mine || elsewhere.taken) {
      return {
        problem: "Another statement line already has that transaction.",
      };
    }

    await tx
      .update(financeStatementLines)
      .set({ outcome: "matched", transactionId: row.id })
      .where(eq(financeStatementLines.id, current.id));
    // Lines of another card's statement give up a row on this one.
    await releaseLines(tx, ownerId, elsewhere.release);
    return { released: elsewhere.release };
  });
}

/** The owner's decision on a line the comparison left to them. */
export async function resolveStatementLine(
  input:
    | { lineId: string; transactionId: string }
    | { lineId: string; action: "add" | "dismiss" },
): Promise<ActionResult> {
  const ctx = await authorize("finance.statement_line.resolve");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  if (!isObject(input)) return refuse(BAD_REQUEST);
  if (!isText(input.lineId)) return refuse(LINE_GONE);
  const line = await findLine(ctx.ownerId, input.lineId);
  if (!line) return refuse(LINE_GONE);
  if (!(await findStatement(ctx.ownerId, line.statementId))) {
    return refuse(STATEMENT_GONE);
  }

  const action = "action" in input ? (input.action ?? null) : null;
  let transactionId: string | undefined;
  if ("transactionId" in input && input.transactionId !== undefined) {
    // One choice at a time, so no unchecked text reaches the audit log.
    if (action !== null) return refuse(BAD_REQUEST);
    if (!isText(input.transactionId)) return refuse(NOT_THIS_LINE);
    transactionId = input.transactionId;
  }
  let problem: string | null = null;
  let released: string[] = [];
  try {
    if (action === "add") {
      const added = await addStatementLine(ctx.ownerId, line.id);
      if (added.ok) transactionId = added.transactionId;
      else problem = added.reason;
    } else if (action === "dismiss") problem = await dismissLine(line);
    else if (action === null && transactionId) {
      const matched = await matchLine(line, transactionId);
      if ("problem" in matched) problem = matched.problem;
      else released = matched.released;
    } else problem = "Choose what to do with this line.";
  } catch {
    console.error("[finance] resolving a statement line failed", line.id);
    return refuse("Couldn't save that choice. Try again.");
  }
  if (problem) return refuse(problem);
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.statement_line.resolved",
    "finance_statement_line",
    line.id,
    {
      choice: action ?? "match",
      statementId: line.statementId,
      transactionId,
      ...(released.length > 0 && { releasedLineIds: released }),
    },
  );
  return done();
}

const FIXES: readonly string[] = ["link", "split", "correct"];

/**
 * Puts right an entry the statement lacks: ties it to bank lines, splits it
 * into them, corrects it to one, deletes it, or keeps it as it is (`unkeep`
 * takes that back). A balance check that already counted what this moves gives
 * up the same amount.
 */
export async function fixStatementEntry(
  input:
    | {
        statementId: string;
        transactionId: string;
        action: FixAction;
        lineIds: string[];
      }
    | {
        statementId: string;
        transactionId: string;
        action: "keep" | "unkeep" | "delete";
      },
): Promise<ActionResult> {
  const ctx = await authorize("finance.statement_entry.fix");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  if (!isObject(input)) return refuse(BAD_REQUEST);
  const { statementId, transactionId, action } = input;
  if (!isText(statementId)) return refuse(STATEMENT_GONE);
  if (!isText(transactionId)) return refuse(BAD_REQUEST);
  if (action === "delete") {
    const statement = await findStatement(ctx.ownerId, statementId);
    if (statement?.status !== "checked") return refuse(STATEMENT_GONE);
    const compared = await compareStatement(ctx.ownerId, statementId);
    if (
      !compared?.booksOnly.includes(transactionId) &&
      !compared?.kept.includes(transactionId)
    ) {
      return refuse(ENTRY_GONE);
    }
    return deleteTransaction(transactionId, statementId);
  }
  let details: Record<string, unknown> = {};
  try {
    if (action === "keep" || action === "unkeep") {
      const problem = await setKept(
        ctx.ownerId,
        statementId,
        transactionId,
        action === "keep",
      );
      if (problem) return refuse(problem);
    } else if (FIXES.includes(action)) {
      const lineIds = "lineIds" in input ? input.lineIds : null;
      if (!Array.isArray(lineIds) || !lineIds.every(isText)) {
        return refuse(BAD_REQUEST);
      }
      const fixed = await applyFix(ctx.ownerId, {
        statementId,
        transactionId,
        action: action as FixAction,
        lineIds,
      });
      if (!fixed.ok) return refuse(fixed.error);
      const { change, removed, confirmed } = fixed;
      // Which parts changed, not the figures: the log holds no amounts.
      details = {
        lineIds,
        changed: Object.keys(change),
        removed,
        confirmed,
      };
    } else return refuse("Choose what to do with this entry.");
  } catch {
    console.error("[finance] fixing a statement entry failed", statementId);
    return refuse("Couldn't save that change. Try again.");
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.statement_entry.fixed",
    "finance_transaction",
    transactionId,
    { choice: action, statementId, ...details },
  );
  return done();
}

/**
 * Asks the AI about what the rules left open on a statement. Nothing is
 * changed: each pick is one of the fixes the figures allow, for the owner to
 * use or not. `asked` counts what was open.
 */
export async function suggestStatementFixes(
  statementId: string,
): Promise<ActionResult<{ asked: number; picks: AiPick[] }>> {
  const ctx = await authorize("finance.statement.suggest");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  if (!isText(statementId)) return refuse(STATEMENT_GONE);
  const statement = await getStatement(ctx.ownerId, statementId);
  if (!statement) return refuse(STATEMENT_GONE);
  const leftovers = leftoversOf(statement).slice(0, SUGGEST_MAX);
  if (leftovers.length === 0) {
    return { ok: true, data: { asked: 0, picks: [] } };
  }
  const limited = await aiLimitReached("action", ctx.user.id);
  if (limited) return refuse(limited);
  try {
    const picks = await aiPickLeftovers(leftovers, {
      name: ctx.user.name,
      emails: [ctx.user.email],
    });
    return { ok: true, data: { asked: leftovers.length, picks } };
  } catch (error) {
    if (error instanceof AiUnavailableError) return refuse(error.message);
    console.error("[finance] suggesting statement fixes failed", statementId);
    return refuse("Couldn't get suggestions. Try again.");
  }
}
