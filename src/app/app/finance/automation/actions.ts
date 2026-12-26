"use server";

import { and, eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import type { ActionResult } from "@/lib/actions";
import { AiUnavailableError } from "@/lib/ai/chat";
import { ACCESS_DENIED_ERROR } from "@/lib/app-access";
import { db } from "@/lib/db";
import {
  financeEmailImports,
  financeMailQueries,
  type MailSyncQueryLog,
} from "@/lib/db/schema/finance";
import { audit, authorize } from "@/lib/finance/action-context";
import { type AiMailQuery, aiBuildMailQuery } from "@/lib/finance/ai";
import { aiLimitReached } from "@/lib/finance/ai-limit";
import { ensureWatches } from "@/lib/finance/mail-automation";
import {
  IMPORT_RUN_MAX,
  importMail,
  importSelectedMail,
  type MailImportResult,
} from "@/lib/finance/mail-importer";
import {
  importStatesFor,
  type MailImportState,
  mailQueryNameTaken,
} from "@/lib/finance/mail-queries";
import {
  buildGmailQuery,
  parseMailGroup,
  ruleSenders,
  toAiShape,
} from "@/lib/finance/mail-query";
import { enqueueMailSync } from "@/lib/finance/mail-queue";
import {
  deleteMailbox,
  getMailbox,
  listMailboxes,
  MailboxNeedsReauthError,
  mailboxAccessToken,
} from "@/lib/finance/mailboxes";
import { financeDayKey } from "@/lib/finance/model";
import {
  GmailApiError,
  type GmailMessageDetail,
  type GmailMessageSummary,
  type GmailSearchPage,
  getGmailMessage,
  searchGmail,
} from "@/lib/google/gmail";
import { revokeGoogleToken } from "@/lib/google/oauth";
import { newFinanceMailQueryId } from "@/lib/ids";

const MAIL_PATH = "/app/finance/automation";
/** Gmail's own search box takes far less; this only bounds the request. */
const QUERY_MAX = 2000;
const PAGE_SIZE = 25;
/** A sentence or two describing the mail wanted. */
const PROMPT_MAX = 500;

/** Turns a Gmail or token failure into something the page can show. */
function mailError(error: unknown): { ok: false; error: string } {
  if (error instanceof MailboxNeedsReauthError) {
    revalidatePath(MAIL_PATH, "layout");
    return {
      ok: false,
      error: `Google no longer accepts the grant for ${error.email}. Reconnect it to keep reading mail.`,
    };
  }
  if (error instanceof GmailApiError) {
    console.error(
      "[finance] Gmail request failed",
      error.status,
      error.message,
    );
    return {
      ok: false,
      error:
        "Gmail didn't respond. Try again, or reconnect the account if it keeps failing.",
    };
  }
  console.error("[finance] mail request failed", error);
  return { ok: false, error: "Could not reach Gmail. Try again." };
}

export type MailSearchMessage = GmailMessageSummary & {
  importState: MailImportState | null;
};

export type MailSearchPage = Omit<GmailSearchPage, "messages"> & {
  messages: MailSearchMessage[];
};

export async function searchMail(input: {
  mailboxId: string;
  query: string;
  pageToken?: string | null;
}): Promise<ActionResult<MailSearchPage>> {
  const ctx = await authorize("finance.mail.search");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const query = String(input.query ?? "").trim();
  if (query.length > QUERY_MAX) {
    return {
      ok: false,
      error: "That rule has too many conditions. Remove some.",
    };
  }
  const mailbox = await getMailbox(ctx.ownerId, String(input.mailboxId));
  if (!mailbox) return { ok: false, error: "Pick a Gmail account first." };

  try {
    const token = await mailboxAccessToken(mailbox);
    const page = await searchGmail(token, {
      query,
      pageToken: input.pageToken ?? null,
      maxResults: PAGE_SIZE,
    });
    const states = await importStatesFor(ctx.ownerId, page.messages);
    return {
      ok: true,
      data: {
        ...page,
        messages: page.messages.map((m) => ({
          ...m,
          importState: states.get(m.id) ?? null,
        })),
      },
    };
  } catch (error) {
    return mailError(error);
  }
}

/**
 * Processes the search results the person ticked. Returns the run's counts
 * and the new import state of each ticked message, so the list updates in
 * place without searching again.
 */
export async function processSelectedMail(input: {
  mailboxId: string;
  messages: { id: string; messageIdHeader: string | null }[];
}): Promise<
  ActionResult<{
    result: MailImportResult;
    states: Record<string, MailImportState>;
  }>
> {
  const ctx = await authorize("finance.mail.import");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const messages = (input.messages ?? []).slice(0, IMPORT_RUN_MAX).map((m) => ({
    id: String(m.id),
    messageIdHeader: m.messageIdHeader ? String(m.messageIdHeader) : null,
  }));
  if (messages.length === 0) {
    return { ok: false, error: "Tick at least one email." };
  }
  const mailbox = await getMailbox(ctx.ownerId, String(input.mailboxId));
  if (!mailbox) return { ok: false, error: "Pick a Gmail account first." };

  try {
    const result = await importSelectedMail({
      ownerId: ctx.ownerId,
      mailbox,
      messageIds: messages.map((m) => m.id),
    });
    if (result.imported + result.skipped + result.failed > 0) {
      await audit(
        ctx.user.id,
        ctx.ownerId,
        "finance.mail.imported",
        "finance_mailbox",
        mailbox.id,
      );
      revalidatePath("/app/finance", "layout");
    }
    const states = await importStatesFor(ctx.ownerId, messages);
    return {
      ok: true,
      data: { result, states: Object.fromEntries(states) },
    };
  } catch (error) {
    return mailError(error);
  }
}

/** Failed emails one call may dismiss. */
const DISMISS_MAX = 50;

export type RetriedMail = {
  status: "imported" | "skipped" | "failed";
  /** Why it was skipped or failed again. */
  reason: string | null;
};

/** Reads one failed email again, say after adding the account it names. */
export async function retryFailedMail(
  importId: string,
): Promise<ActionResult<RetriedMail>> {
  const ctx = await authorize("finance.mail.import");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const mine = and(
    eq(financeEmailImports.userId, ctx.ownerId),
    eq(financeEmailImports.id, String(importId)),
  );
  const [email] = await db.select().from(financeEmailImports).where(mine);
  if (email?.status !== "failed") {
    return { ok: false, error: "That email is no longer waiting." };
  }
  const mailbox = email.mailboxId
    ? await getMailbox(ctx.ownerId, email.mailboxId)
    : null;
  if (!mailbox) {
    return {
      ok: false,
      error: "The Gmail account it came from was removed. Dismiss it instead.",
    };
  }

  try {
    const result = await importSelectedMail({
      ownerId: ctx.ownerId,
      mailbox,
      messageIds: [email.gmailMessageId],
    });
    if (result.error) return { ok: false, error: result.error };
    const [after] = await db
      .select({
        status: financeEmailImports.status,
        reason: financeEmailImports.error,
      })
      .from(financeEmailImports)
      .where(mine);
    if (!after) return { ok: false, error: "That email is no longer waiting." };
    await audit(
      ctx.user.id,
      ctx.ownerId,
      "finance.mail.retried",
      "finance_email_import",
      email.id,
      { status: after.status },
    );
    revalidatePath("/app/finance", "layout");
    return { ok: true, data: after };
  } catch (error) {
    if (error instanceof GmailApiError && error.status === 404) {
      return {
        ok: false,
        error: "That email is no longer in Gmail. Dismiss it instead.",
      };
    }
    return mailError(error);
  }
}

/**
 * Sets failed emails aside so they stop asking for attention, or brings them
 * back. The email and its reason are kept, and History is unchanged.
 */
export async function dismissFailedMail(input: {
  ids: string[];
  restore?: boolean;
}): Promise<ActionResult<{ changed: number }>> {
  const ctx = await authorize("finance.mail.dismiss");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const ids = [...new Set((input.ids ?? []).map(String))].slice(0, DISMISS_MAX);
  if (ids.length === 0) return { ok: false, error: "Pick an email first." };
  const restore = input.restore === true;
  const rows = await db
    .update(financeEmailImports)
    .set({ dismissedAt: restore ? null : new Date() })
    .where(
      and(
        eq(financeEmailImports.userId, ctx.ownerId),
        eq(financeEmailImports.status, "failed"),
        inArray(financeEmailImports.id, ids),
      ),
    )
    .returning({ id: financeEmailImports.id });
  if (rows.length === 0) {
    return { ok: false, error: "That email is no longer waiting." };
  }
  await Promise.all(
    rows.map((row) =>
      audit(
        ctx.user.id,
        ctx.ownerId,
        restore ? "finance.mail.restored" : "finance.mail.dismissed",
        "finance_email_import",
        row.id,
      ),
    ),
  );
  revalidatePath(MAIL_PATH, "layout");
  return { ok: true, data: { changed: rows.length } };
}

/** One email as the browser gets it: nothing that fetches an attachment. */
export type MailMessage = Omit<GmailMessageDetail, "attachments"> & {
  attachments: Pick<
    GmailMessageDetail["attachments"][number],
    "filename" | "mimeType" | "size"
  >[];
};

export async function readMail(input: {
  mailboxId: string;
  messageId: string;
}): Promise<ActionResult<MailMessage>> {
  const ctx = await authorize("finance.mail.read");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const mailbox = await getMailbox(ctx.ownerId, String(input.mailboxId));
  if (!mailbox) return { ok: false, error: "That Gmail account is gone." };

  try {
    const token = await mailboxAccessToken(mailbox);
    const message = await getGmailMessage(token, String(input.messageId));
    const attachments = message.attachments.map(
      ({ filename, mimeType, size }) => ({ filename, mimeType, size }),
    );
    return { ok: true, data: { ...message, attachments } };
  } catch (error) {
    return mailError(error);
  }
}

/**
 * Forgets the mailbox and revokes its grant at Google, so the token stops
 * working everywhere rather than only here.
 */
export async function removeMailbox(mailboxId: string): Promise<ActionResult> {
  const ctx = await authorize("finance.mailbox.remove");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const { deleted, refreshToken } = await deleteMailbox(
    ctx.ownerId,
    String(mailboxId),
  );
  if (!deleted)
    return { ok: false, error: "That Gmail account is already gone." };
  if (refreshToken) {
    await revokeGoogleToken(refreshToken).catch((error) =>
      console.error("[finance] mailbox revoke failed", error),
    );
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.mailbox.removed",
    "finance_mailbox",
    String(mailboxId),
  );
  revalidatePath(MAIL_PATH, "layout");
  return { ok: true };
}

/**
 * Plain language in, a condition tree out — for the builder to show, not to
 * run: the person sees the conditions and the Gmail query before searching.
 * `current` is the builder's tree, so "also exclude promotions" can refine
 * it. No mailbox content reaches the model.
 */
export async function suggestMailQuery(input: {
  prompt: string;
  current: unknown;
}): Promise<ActionResult<AiMailQuery>> {
  const ctx = await authorize("finance.mail.ai_query");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const prompt = String(input.prompt ?? "").trim();
  if (!prompt) return { ok: false, error: "Describe the mail to find." };
  if (prompt.length > PROMPT_MAX) {
    return { ok: false, error: "Keep the description under 500 characters." };
  }

  const limited = await aiLimitReached("action", ctx.user.id);
  if (limited) return { ok: false, error: limited };

  try {
    const result = await aiBuildMailQuery({
      request: prompt,
      current: parseMailGroup(input.current),
      today: financeDayKey(new Date()),
    });
    if (!result) {
      return {
        ok: false,
        error:
          "The AI model's answer had no usable conditions. Try rewording it.",
      };
    }
    return { ok: true, data: result };
  } catch (error) {
    if (error instanceof AiUnavailableError) {
      return { ok: false, error: error.message };
    }
    console.error("[finance] AI mail query failed", error);
    return { ok: false, error: "The AI model could not write the conditions." };
  }
}

const NAME_MAX = 60;

const NAME_A_SENDER_ERROR =
  "Add a From condition with the bank's address or domain (e.g. hdfcbank.net) first. Without one, anyone's email could change your balances.";

function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string } })?.cause;
  return (
    (error as { code?: string })?.code === "23505" || cause?.code === "23505"
  );
}

/**
 * Saves the builder's conditions under a name — a new search, or, with `id`,
 * an update of one already saved. The tree is re-validated here rather than
 * trusted: what is stored is exactly what the builder can load back.
 */
export async function saveMailQuery(input: {
  id?: string | null;
  name: string;
  conditions: unknown;
}): Promise<ActionResult<{ id: string }>> {
  const ctx = await authorize("finance.mail_query.save");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const name = String(input.name ?? "")
    .replace(/\s+/g, " ")
    .trim();
  if (!name) return { ok: false, error: "Give the rule a name." };
  if (name.length > NAME_MAX) {
    return { ok: false, error: `Keep the name under ${NAME_MAX} characters.` };
  }
  const group = parseMailGroup(input.conditions);
  if (!group) {
    return { ok: false, error: "Add at least one filled-in condition first." };
  }
  const gmailQuery = buildGmailQuery(group);
  const id = input.id ? String(input.id) : null;
  if (await mailQueryNameTaken(ctx.ownerId, name, id)) {
    return { ok: false, error: `A rule called "${name}" already exists.` };
  }

  const values = { name, conditions: toAiShape(group), gmailQuery };
  let savedId: string;
  try {
    if (id) {
      const hasSender = ruleSenders(group).length > 0;
      const [row] = await db
        .update(financeMailQueries)
        .set(values)
        .where(
          and(
            eq(financeMailQueries.userId, ctx.ownerId),
            eq(financeMailQueries.id, id),
            hasSender ? undefined : eq(financeMailQueries.autoConfirm, false),
          ),
        )
        .returning({ id: financeMailQueries.id });
      if (!row)
        return {
          ok: false,
          error: hasSender ? "That rule is gone." : NAME_A_SENDER_ERROR,
        };
      savedId = row.id;
    } else {
      savedId = newFinanceMailQueryId();
      await db
        .insert(financeMailQueries)
        .values({ id: savedId, userId: ctx.ownerId, ...values });
    }
  } catch (error) {
    // Two saves racing past the name check; the unique key settles it.
    if (isUniqueViolation(error)) {
      return { ok: false, error: `A rule called "${name}" already exists.` };
    }
    throw error;
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    id ? "finance.mail_query.updated" : "finance.mail_query.created",
    "finance_mail_query",
    savedId,
  );
  revalidatePath(MAIL_PATH, "layout");
  return { ok: true, data: { id: savedId } };
}

export async function deleteMailQuery(id: string): Promise<ActionResult> {
  const ctx = await authorize("finance.mail_query.delete");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const deleted = await db
    .delete(financeMailQueries)
    .where(
      and(
        eq(financeMailQueries.userId, ctx.ownerId),
        eq(financeMailQueries.id, String(id)),
      ),
    )
    .returning({ id: financeMailQueries.id });
  if (deleted.length === 0) {
    return { ok: false, error: "That rule is already gone." };
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.mail_query.deleted",
    "finance_mail_query",
    String(id),
  );
  revalidatePath(MAIL_PATH, "layout");
  return { ok: true };
}

/**
 * Turns a saved query's automation on or off. `autoImport` runs it against
 * every connected mailbox as new mail arrives; `autoConfirm` also confirms
 * what it imports when the row passes the unattended checks, and needs
 * `autoImport`. Turning it on starts the Gmail watch and a first sync now,
 * rather than at the worker's next tick.
 */
export async function setMailQueryAutomation(input: {
  id: string;
  autoImport: boolean;
  autoConfirm: boolean;
}): Promise<ActionResult> {
  const ctx = await authorize("finance.mail_query.automate");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const autoImport = input.autoImport === true;
  const autoConfirm = autoImport && input.autoConfirm === true;
  const id = String(input.id ?? "");
  let checkedQuery: string | undefined;
  if (autoConfirm) {
    const [saved] = await db
      .select({
        conditions: financeMailQueries.conditions,
        gmailQuery: financeMailQueries.gmailQuery,
      })
      .from(financeMailQueries)
      .where(
        and(
          eq(financeMailQueries.userId, ctx.ownerId),
          eq(financeMailQueries.id, id),
        ),
      );
    if (!saved) return { ok: false, error: "That rule is gone." };
    checkedQuery = saved.gmailQuery;
    const group = parseMailGroup(saved.conditions);
    if (!group || ruleSenders(group).length === 0) {
      return { ok: false, error: NAME_A_SENDER_ERROR };
    }
  }
  const [row] = await db
    .update(financeMailQueries)
    .set({ autoImport, autoConfirm })
    .where(
      and(
        checkedQuery === undefined
          ? undefined
          : eq(financeMailQueries.gmailQuery, checkedQuery),
        eq(financeMailQueries.userId, ctx.ownerId),
        eq(financeMailQueries.id, id),
      ),
    )
    .returning({ id: financeMailQueries.id });
  if (!row)
    return {
      ok: false,
      error: "That rule changed or was removed. Refresh and try again.",
    };
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.mail_query.automation_changed",
    "finance_mail_query",
    id,
  );

  // The setting is saved either way; the worker's hourly watch check and
  // 15-minute poll finish the job if Gmail or the queue is down right now.
  try {
    await ensureWatches(ctx.ownerId);
    if (autoImport) {
      const mailboxes = await listMailboxes(ctx.ownerId);
      await enqueueMailSync(
        mailboxes.filter((m) => m.status === "active").map((m) => m.id),
        "setup",
      );
    }
  } catch (error) {
    console.error("[finance] starting mail automation failed", error);
  }
  revalidatePath(MAIL_PATH, "layout");
  return { ok: true };
}

export type MailActivityRun = {
  id: string;
  mailboxEmail: string;
  trigger: string;
  outcome: string;
  imported: number;
  confirmed: number;
  skipped: number;
  failed: number;
  alreadyRead: number;
  queries: MailSyncQueryLog[];
  error: string | null;
  startedAt: string;
  finishedAt: string;
};

/**
 * Reads the emails matching `query` into transactions waiting for review —
 * up to a run's worth at a time; `more` says another run has work left.
 */
export async function importMailTransactions(input: {
  mailboxId: string;
  query: string;
}): Promise<ActionResult<MailImportResult>> {
  const ctx = await authorize("finance.mail.import");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const query = String(input.query ?? "").trim();
  if (!query) {
    return {
      ok: false,
      error: "Add a condition first, so only the emails you want are imported.",
    };
  }
  if (query.length > QUERY_MAX) {
    return {
      ok: false,
      error: "That rule has too many conditions. Remove some.",
    };
  }
  const mailbox = await getMailbox(ctx.ownerId, String(input.mailboxId));
  if (!mailbox) return { ok: false, error: "Pick a Gmail account first." };

  try {
    const result = await importMail({ ownerId: ctx.ownerId, mailbox, query });
    if (result.imported + result.skipped + result.failed > 0) {
      await audit(
        ctx.user.id,
        ctx.ownerId,
        "finance.mail.imported",
        "finance_mailbox",
        mailbox.id,
      );
      revalidatePath("/app/finance", "layout");
    }
    return { ok: true, data: result };
  } catch (error) {
    return mailError(error);
  }
}

/** Queue the ordinary worker, with the same automatic posting safeguards. */
export async function checkMailNow(): Promise<ActionResult> {
  const ctx = await authorize("finance.mail.check");
  if (!ctx) return { ok: false, error: ACCESS_DENIED_ERROR };
  const ids = (await listMailboxes(ctx.ownerId))
    .filter((m) => m.status === "active")
    .map((m) => m.id);
  if (!ids.length)
    return { ok: false, error: "Connect Gmail before checking for new mail." };
  try {
    await enqueueMailSync(ids, "manual");
  } catch {
    return {
      ok: false,
      error: "The queue didn’t respond. Check activity before trying again.",
    };
  }
  await audit(
    ctx.user.id,
    ctx.ownerId,
    "finance.mail.check_requested",
    "finance_mailbox",
    ids[0],
    { mailboxes: ids.length },
  );
  return { ok: true };
}
