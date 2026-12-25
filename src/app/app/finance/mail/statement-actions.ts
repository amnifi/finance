"use server";

import { and, eq, inArray, notInArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/actions";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { db } from "@/lib/db";
import {
  financeAccounts,
  financeSecrets,
  financeStatementSources,
  financeStatements,
} from "@/lib/db/schema/finance";
import { audit, authorize, done } from "@/lib/finance/action-context";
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
import { recheckStatement } from "@/lib/finance/statement-importer";
import { newFinanceStatementSourceId } from "@/lib/ids";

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

const SECRET_GONE = "That password is gone.";
const SOURCE_GONE = "That sender is gone.";
const STATEMENT_GONE = "That statement is gone.";
const NAME_TAKEN =
  "You already have a saved password with that name. Choose another.";

type Refused = { ok: false; error: string };

const refuse = (error: string): Refused => ({ ok: false, error });

function isUniqueViolation(error: unknown): boolean {
  const { code, cause } = (error ?? {}) as {
    code?: string;
    cause?: { code?: string };
  };
  return code === "23505" || cause?.code === "23505";
}

// ----------------------------------------------------------------- queueing

/**
 * Queues statements already marked `reading`. The change is saved by now, and
 * the sender's next check queues every row still marked, so a queue that is
 * down only delays them.
 */
async function queueReads(statementIds: string[]): Promise<void> {
  try {
    for (const id of statementIds) await enqueueStatementRead(id);
  } catch {
    console.error("[finance] queueing statements failed");
  }
}

/** Marks the owner's statements waiting for a password, to be read again. */
async function markWaiting(
  ownerId: string,
  sourceIds: string[],
): Promise<string[]> {
  if (sourceIds.length === 0) return [];
  const rows = await db
    .update(financeStatements)
    .set({ status: "reading", error: null })
    .where(
      and(
        eq(financeStatements.userId, ownerId),
        eq(financeStatements.status, "needs_password"),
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

async function findStatement(ownerId: string, id: string) {
  const [row] = await db
    .select()
    .from(financeStatements)
    .where(
      and(eq(financeStatements.userId, ownerId), eq(financeStatements.id, id)),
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
  const reads = ["savings", "current", "credit_card"].includes(account.type);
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
 * changes. A new value makes the statements waiting on it be read again.
 */
export async function saveSecret(input: {
  id?: string | null;
  name: string;
  value?: string;
}): Promise<ActionResult<{ id: string }>> {
  const ctx = await authorize("finance.secret.save");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  const id = input.id ? String(input.id) : null;
  const name = String(input.name ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!name) return refuse("Give the password a name.");
  if (name.length > NAME_MAX) {
    return refuse(`Keep the name under ${NAME_MAX} characters.`);
  }
  // Never trimmed: spaces may be part of a password.
  const { value } = input;
  if (value === undefined) {
    if (!id) return refuse("Enter the password.");
  } else if (typeof value !== "string" || value.length === 0) {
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
    await queueReads(
      await markWaiting(
        ctx.ownerId,
        sources.map((source) => source.id),
      ),
    );
  }
  revalidatePath("/app/finance", "layout");
  return { ok: true, data: { id: savedId } };
}

export async function removeSecret(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.secret.delete");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  const { deleted, usedBy } = await deleteSecret(ctx.ownerId, String(id));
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
    String(id),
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
  "fin.in",
  "gov.in",
  "net.in",
  "org.in",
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
 */
export async function saveStatementSource(input: {
  id?: string | null;
  sender?: string;
  subjectWords?: string | null;
  accountId?: string | null;
  secretId?: string | null;
  enabled?: boolean;
}): Promise<ActionResult<{ id: string }>> {
  const ctx = await authorize("finance.statement_source.save");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  const id = input.id ? String(input.id) : null;
  const current = id ? await findSource(ctx.ownerId, id) : undefined;
  if (id && !current) return refuse(SOURCE_GONE);

  const changes: Partial<typeof financeStatementSources.$inferInsert> = {};
  if (input.sender !== undefined || !id) {
    const sender = parseSender(String(input.sender ?? ""));
    if (!sender) {
      return refuse(
        "Enter the bank's email address or domain, like alerts@example.com or example.com.",
      );
    }
    changes.sender = sender;
  }
  if (input.subjectWords !== undefined) {
    const words = String(input.subjectWords ?? "")
      .replace(/\s+/g, " ")
      .trim();
    if (words.length > SUBJECT_MAX) {
      return refuse(`Keep the subject words under ${SUBJECT_MAX} characters.`);
    }
    changes.subjectWords = words || null;
  }
  if (input.accountId !== undefined) {
    changes.accountId = input.accountId ? String(input.accountId) : null;
    const problem =
      changes.accountId &&
      (await accountProblem(ctx.ownerId, changes.accountId));
    if (problem) return refuse(problem);
  }
  if (input.secretId !== undefined) {
    changes.secretId = input.secretId ? String(input.secretId) : null;
    const problem =
      changes.secretId && (await secretProblem(ctx.ownerId, changes.secretId));
    if (problem) return refuse(problem);
  }
  if (input.enabled !== undefined) changes.enabled = input.enabled === true;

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

  if (current && changes.secretId && changes.secretId !== current.secretId) {
    await queueReads(await markWaiting(ctx.ownerId, [savedId]));
  }
  if (changes.enabled ?? current?.enabled ?? true) {
    try {
      await enqueueStatementCheck(savedId, null);
    } catch {
      // Saved all the same; the next mail sync checks it.
      console.error("[finance] queueing a statement check failed");
    }
  }
  revalidatePath("/app/finance", "layout");
  return { ok: true, data: { id: savedId } };
}

/** Stops reading a sender's mail. Its statements stay. */
export async function removeStatementSource(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.statement_source.delete");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  const deleted = await db
    .delete(financeStatementSources)
    .where(
      and(
        eq(financeStatementSources.userId, ctx.ownerId),
        eq(financeStatementSources.id, String(id)),
      ),
    )
    .returning({ id: financeStatementSources.id });
  if (deleted.length === 0) return refuse(SOURCE_GONE);
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.statement_source.deleted",
    "finance_statement_source",
    String(id),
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
  const since = String(input.sinceMonth ?? "");
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(since)) {
    return refuse("Choose the month to start from.");
  }
  const months = (month: string) =>
    Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7));
  const back = months(financeDayKey(new Date())) - months(since);
  if (back < 0) return refuse("That month is in the future.");
  if (back > MONTHS_MAX) {
    return refuse(`Choose a month in the last ${MONTHS_MAX} months.`);
  }
  const source = await findSource(ctx.ownerId, String(input.sourceId));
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
  const statement = await findStatement(ctx.ownerId, String(input.id));
  if (!statement) return refuse(STATEMENT_GONE);
  const alreadyRead = "That statement has already been read.";
  if (statement.status === "checked" || statement.status === "duplicate") {
    return refuse(alreadyRead);
  }
  const source = statement.sourceId
    ? await findSource(ctx.ownerId, statement.sourceId)
    : undefined;
  if (!source) {
    return refuse(
      "The sender this statement was read for was removed, so it can't be read again.",
    );
  }
  const accountId = input.accountId ? String(input.accountId) : undefined;
  if (accountId) {
    const problem = await accountProblem(ctx.ownerId, accountId);
    if (problem) return refuse(problem);
    // The sender's account wins when it is read, so another would be ignored.
    if (source.accountId && source.accountId !== accountId) {
      return refuse(
        "This sender is set to another account. Change the account on the sender first.",
      );
    }
  }
  const secretId = input.secretId ? String(input.secretId) : undefined;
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
  await queueReads([statement.id, ...others]);
  return done();
}

/** Compares a checked statement's open lines with today's books. */
export async function recheckStatementAction(
  id: string,
): Promise<ActionResult> {
  const ctx = await authorize("finance.statement.recheck");
  if (!ctx) return refuse(ACCESS_DENIED_ERROR);
  const statement = await findStatement(ctx.ownerId, String(id));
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
