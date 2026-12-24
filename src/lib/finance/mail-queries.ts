import { and, asc, desc, eq, gte, inArray, isNull, or } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  financeEmailImports,
  financeMailQueries,
  financeTransactions,
} from "@/lib/db/schema/finance";
import { type AiMailCondition, parseMailGroup } from "./mail-query";

/** A saved search as the page uses it: conditions already re-validated. */
export type SavedMailQuery = {
  id: string;
  name: string;
  conditions: AiMailCondition;
  gmailQuery: string;
  autoImport: boolean;
  autoConfirm: boolean;
  updatedAt: Date;
};

/**
 * Every saved search of one account, by name. A row whose conditions no
 * longer parse — a field the builder has since dropped — is skipped rather
 * than handed to a builder that cannot show it.
 */
export async function listMailQueries(
  ownerId: string,
): Promise<SavedMailQuery[]> {
  const rows = await db
    .select({
      id: financeMailQueries.id,
      name: financeMailQueries.name,
      conditions: financeMailQueries.conditions,
      gmailQuery: financeMailQueries.gmailQuery,
      autoImport: financeMailQueries.autoImport,
      autoConfirm: financeMailQueries.autoConfirm,
      updatedAt: financeMailQueries.updatedAt,
    })
    .from(financeMailQueries)
    .where(eq(financeMailQueries.userId, ownerId))
    .orderBy(asc(financeMailQueries.name));
  return rows.filter((row) => parseMailGroup(row.conditions) !== null);
}

export async function mailQueryNameTaken(
  ownerId: string,
  name: string,
  exceptId: string | null,
): Promise<boolean> {
  const [row] = await db
    .select({ id: financeMailQueries.id })
    .from(financeMailQueries)
    .where(
      and(
        eq(financeMailQueries.userId, ownerId),
        eq(financeMailQueries.name, name),
      ),
    )
    .limit(1);
  return Boolean(row && row.id !== exceptId);
}

/**
 * The stored form of a `Message-ID`, used to look one up and to record it,
 * so every check and the unique index agree on what "the same email" is.
 */
export function headerKey(header: string | null): string | null {
  return header?.trim().slice(0, 500) || null;
}

/** What the importer made of one search result, if it has seen it. */
export type MailImportState = {
  importId: string;
  status: "imported" | "skipped" | "failed";
  error: string | null;
  transactionId: string | null;
  /**
   * Seen under another Gmail id — the same email in another connected
   * mailbox. It counts as read; processing it here again is refused.
   */
  elsewhere: boolean;
};

/**
 * The import state of each message in a page of search results, keyed by
 * Gmail id. Matched on the Gmail id first, then on the `Message-ID` header,
 * so an alert read through a second mailbox shows as read here too.
 */
export async function importStatesFor(
  ownerId: string,
  messages: readonly { id: string; messageIdHeader: string | null }[],
): Promise<Map<string, MailImportState>> {
  const states = new Map<string, MailImportState>();
  if (messages.length === 0) return states;
  const ids = messages.map((m) => m.id);
  const headers = messages.flatMap((m) => {
    const key = headerKey(m.messageIdHeader);
    return key ? [key] : [];
  });
  const rows = await db
    .select({
      importId: financeEmailImports.id,
      gmailMessageId: financeEmailImports.gmailMessageId,
      messageIdHeader: financeEmailImports.messageIdHeader,
      status: financeEmailImports.status,
      error: financeEmailImports.error,
      transactionId: financeTransactions.id,
    })
    .from(financeEmailImports)
    .leftJoin(
      financeTransactions,
      eq(financeTransactions.emailImportId, financeEmailImports.id),
    )
    .where(
      and(
        eq(financeEmailImports.userId, ownerId),
        headers.length > 0
          ? or(
              inArray(financeEmailImports.gmailMessageId, ids),
              inArray(financeEmailImports.messageIdHeader, headers),
            )
          : inArray(financeEmailImports.gmailMessageId, ids),
      ),
    );

  const byId = new Map(rows.map((r) => [r.gmailMessageId, r]));
  const byHeader = new Map(
    rows.flatMap((r) => (r.messageIdHeader ? [[r.messageIdHeader, r]] : [])),
  );
  for (const message of messages) {
    const own = byId.get(message.id);
    const key = headerKey(message.messageIdHeader);
    const other = key ? byHeader.get(key) : undefined;
    const row = own ?? other;
    if (!row) continue;
    states.set(message.id, {
      importId: row.importId,
      status: row.status,
      error: row.error,
      transactionId: row.transactionId,
      elsewhere: !own,
    });
  }
  return states;
}

/** How long a failed email asks for attention, counted from when it was read. */
export const FAILED_MAIL_DAYS = 30;

export type FailedMail = {
  id: string;
  from: string | null;
  subject: string | null;
  receivedAt: Date;
  /** Why no transaction came of it. */
  error: string | null;
  /** Null once its Gmail account is removed: it can't be read again. */
  mailboxId: string | null;
};

/** Emails still without a transaction and not dismissed, newest first. */
export async function listFailedMail(ownerId: string): Promise<FailedMail[]> {
  const since = new Date(Date.now() - FAILED_MAIL_DAYS * 24 * 60 * 60_000);
  return db
    .select({
      id: financeEmailImports.id,
      from: financeEmailImports.fromAddress,
      subject: financeEmailImports.subject,
      receivedAt: financeEmailImports.receivedAt,
      error: financeEmailImports.error,
      mailboxId: financeEmailImports.mailboxId,
    })
    .from(financeEmailImports)
    .where(
      and(
        eq(financeEmailImports.userId, ownerId),
        eq(financeEmailImports.status, "failed"),
        isNull(financeEmailImports.dismissedAt),
        gte(financeEmailImports.createdAt, since),
      ),
    )
    .orderBy(desc(financeEmailImports.receivedAt));
}
