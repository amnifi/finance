/**
 * A statement's PDF, fetched from its email and opened with its sender's
 * saved password. Reading a statement and showing its pages both start here,
 * so both make the same checks of who sent it. The file stays in memory.
 */

import { and, eq } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  type FinanceMailbox,
  type FinanceStatement,
  type FinanceStatementSource,
  type FinanceStatementStatus,
  financeMailboxes,
  financeStatementSources,
} from "@/lib/db/schema/finance";
import {
  GmailApiError,
  getGmailAttachment,
  getGmailMessage,
} from "@/lib/google/gmail";
import { senderNamed } from "./mail-query";
import { MailboxNeedsReauthError, mailboxAccessToken } from "./mailboxes";
import { openSecret } from "./secrets";
import { MAX_BYTES, type PdfRead } from "./statement-pdf";

const TOO_LARGE =
  "This PDF is larger than 10 MB or 100 pages, so it wasn't read.";

type PdfRefusal = Extract<PdfRead, { ok: false }>["reason"];
export type FileProblem = [status: FinanceStatementStatus, reason: string];

const PDF_PROBLEMS: Record<PdfRefusal, FileProblem> = {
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

/** Why a PDF didn't open, in words. */
export const pdfProblem = (
  reason: PdfRefusal,
  source: Pick<FinanceStatementSource, "secretId">,
): FileProblem =>
  // A password is chosen, but it no longer decrypts.
  reason === "password_needed" && source.secretId
    ? [
        "needs_password",
        "The saved password can't be opened any more. Under Secrets, enter it again.",
      ]
    : PDF_PROBLEMS[reason];

export const senderOf = (source: FinanceStatementSource): string =>
  source.sender.trim().toLowerCase().replace(/^\*?@/, "");

/** What Gmail's trouble means to the owner; null when it means nothing. */
export function gmailProblem(error: unknown): string | null {
  if (error instanceof MailboxNeedsReauthError) {
    return "Reconnect the Gmail account this came from, then read it again.";
  }
  if (error instanceof GmailApiError && error.status === 404) {
    return "This email is no longer in the Gmail account.";
  }
  return null;
}

/** Who sent it and where to, or why the file can't be had. Gmail may throw. */
export async function statementFile(statement: FinanceStatement): Promise<
  | {
      ok: true;
      bytes: Uint8Array;
      source: FinanceStatementSource;
      mailbox: FinanceMailbox;
    }
  | { ok: false; problem: FileProblem }
> {
  const ownerId = statement.userId;
  const refuse = (status: FinanceStatementStatus, reason: string) => ({
    ok: false as const,
    problem: [status, reason] as FileProblem,
  });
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
    return refuse(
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
    return refuse(
      "failed",
      "The Gmail account this statement came from was removed.",
    );
  }

  const token = await mailboxAccessToken(mailbox);
  const message = await getGmailMessage(token, statement.gmailMessageId);
  const from = message.verifiedFrom;
  if (!from || !senderNamed(from, [senderOf(source)])) {
    return refuse(
      "failed",
      "Gmail couldn't verify that this email came from the sender, so it wasn't read.",
    );
  }
  // By part: Gmail's attachment ids change from one fetch to the next.
  const attachment = message.attachments.find(
    (a) => a.partId === statement.partId,
  );
  if (!attachment) return refuse("unreadable", "The PDF is not on this email.");
  // Checked here too, so the file is never fetched.
  if (attachment.size > MAX_BYTES) return refuse("unreadable", TOO_LARGE);
  const bytes = await getGmailAttachment(
    token,
    message.id,
    attachment.attachmentId,
  );
  return { ok: true, bytes, source, mailbox };
}

/** The sender's saved password; null when it has none that opens. */
export const filePassword = (source: FinanceStatementSource) =>
  source.secretId ? openSecret(source.userId, source.secretId) : null;
