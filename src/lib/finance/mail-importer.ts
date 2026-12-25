import {
  and,
  eq,
  gte,
  inArray,
  isNotNull,
  isNull,
  like,
  lte,
  ne,
  notExists,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { AiUnavailableError } from "@/lib/ai/chat";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import {
  type FinanceMailbox,
  financeEmailImports,
  financeStatements,
  financeTransactions,
} from "@/lib/db/schema/finance";
import {
  type GmailMessageDetail,
  getGmailMessage,
  listGmailMessageIds,
} from "@/lib/google/gmail";
import { newFinanceEmailImportId } from "@/lib/ids";
import { AI_MAIL_BATCH, type AiMailInput, aiExtractTransactions } from "./ai";
import { aiLimitReached } from "./ai-limit";
import type { AlertClass } from "./card-payments";
import { daysBetween } from "./cycle";
import {
  type DraftRow,
  draftRow,
  fileByMerchant,
  loadDraftContext,
} from "./import-draft";
import { emailText, matchAccount, readExtraction } from "./mail-import";
import { headerKey, importStatesFor } from "./mail-queries";
import { mailboxAccessToken } from "./mailboxes";
import { financeDayKey } from "./model";
import {
  lockAccounts,
  mergeAlertIntoTick,
  pairCardCredits,
  poolMembersOf,
} from "./settlement-link";
import { MATCH_WINDOW_MS, PAIRED_PREFIX, pairedNote } from "./settlement-match";
import { WINDOW_DAYS } from "./statement-match";

/** Emails one run reads; a long backlog is worked through over several runs. */
export const IMPORT_RUN_MAX = 30;
/** How far down the result list a run looks for emails it has not read. */
const SCAN_MAX = 400;
const FETCH_CONCURRENCY = 5;

export type MailImportResult = {
  scanned: number;
  imported: number;
  skipped: number;
  failed: number;
  /** Matches already read before — through any query or mailbox — and left alone. */
  alreadyRead: number;
  /** More unread matches are waiting for another run. */
  more: boolean;
  /** The transactions this run created, all `needs_review`. */
  transactionIds: string[];
  /** By transaction id: the sender, for mail Gmail verified. */
  verifiedSenders: Record<string, string>;
  /** Set when the AI model stopped the run part way. */
  error: string | null;
};

export type Outcome =
  | { status: "skipped" | "failed"; reason: string; parser: string | null }
  | {
      status: "imported";
      parser: string;
      row: DraftRow;
      /** What the wording says it is: a card bill payment, or its receipt. */
      card: AlertClass;
    };

type Mode = "new" | "retry";

type Recorded = {
  status: "imported" | "skipped" | "failed" | "alreadyRead";
  /** An alert folded into a payment already ticked on a settlement sheet. */
  merged?: boolean;
};

function emptyResult(scanned = 0, more = false): MailImportResult {
  return {
    scanned,
    imported: 0,
    skipped: 0,
    failed: 0,
    alreadyRead: 0,
    more,
    transactionIds: [],
    verifiedSenders: {},
    error: null,
  };
}

/**
 * Reads emails matching `query` into transactions waiting for review.
 *
 * An email is read once. Every email read leaves one `finance_email_imports`
 * row — imported, skipped or failed — keyed by its Gmail id and also by its
 * `Message-ID` header, so a later run never reads it again: not through
 * another query, and not when the same email sits in a second mailbox. Only
 * ticking it in the search results (`importSelectedMail`) reads one again.
 *
 * Transactions land as `needs_review`, which never moves a balance until the
 * person confirms them.
 */
export async function importMail(input: {
  ownerId: string;
  mailbox: FinanceMailbox;
  query: string;
}): Promise<MailImportResult> {
  const { ownerId, mailbox, query } = input;
  const token = await mailboxAccessToken(mailbox);

  const fresh: string[] = [];
  let scanned = 0;
  let alreadyRead = 0;
  let pageToken: string | null = null;
  let more = false;
  do {
    const page = await listGmailMessageIds(token, { query, pageToken });
    scanned += page.ids.length;
    pageToken = page.nextPageToken;
    const read = await readGmailIds(ownerId, page.ids);
    for (const id of page.ids) {
      if (read.has(id)) alreadyRead++;
      else if (fresh.length < IMPORT_RUN_MAX) fresh.push(id);
      else more = true;
    }
  } while (pageToken && !more && scanned < SCAN_MAX);
  more ||= Boolean(pageToken) && fresh.length >= IMPORT_RUN_MAX;

  const result = emptyResult(scanned, more);
  result.alreadyRead = alreadyRead;
  if (fresh.length === 0) return result;

  // The same email in another connected mailbox has another Gmail id; its
  // Message-ID header is what gives it away.
  const fetched = await fetchAll(token, fresh);
  const seen = await readHeaders(
    ownerId,
    fetched.flatMap((m) => {
      const key = headerKey(m.messageIdHeader);
      return key ? [key] : [];
    }),
  );
  const messages = fetched.filter((m) => {
    const key = headerKey(m.messageIdHeader);
    if (key && seen.has(key)) {
      result.alreadyRead++;
      return false;
    }
    return true;
  });

  await processMessages(ownerId, mailbox.id, messages, "new", result);
  return result;
}

/**
 * Processes the emails the person ticked in a search, and only those. Never
 * seen before: imported. Failed or skipped before: read again — ticking it
 * is the explicit ask. Already turned into a transaction, or read through
 * another mailbox: left alone, as everywhere else.
 */
export async function importSelectedMail(input: {
  ownerId: string;
  mailbox: FinanceMailbox;
  messageIds: string[];
}): Promise<MailImportResult> {
  const { ownerId, mailbox } = input;
  const ids = [...new Set(input.messageIds)].slice(0, IMPORT_RUN_MAX);
  const result = emptyResult(ids.length);
  if (ids.length === 0) return result;

  const token = await mailboxAccessToken(mailbox);
  const fetched = await fetchAll(token, ids);
  const states = await importStatesFor(ownerId, fetched);
  const fresh: GmailMessageDetail[] = [];
  const again: GmailMessageDetail[] = [];
  for (const message of fetched) {
    const state = states.get(message.id);
    if (!state) fresh.push(message);
    else if (state.transactionId || state.elsewhere) result.alreadyRead++;
    else again.push(message);
  }

  await processMessages(ownerId, mailbox.id, fresh, "new", result);
  if (!result.error) {
    await processMessages(ownerId, mailbox.id, again, "retry", result);
  }
  return result;
}

async function processMessages(
  ownerId: string,
  mailboxId: string,
  messages: GmailMessageDetail[],
  mode: Mode,
  result: MailImportResult,
): Promise<void> {
  if (messages.length === 0) return;
  const context = await loadDraftContext(ownerId);
  const { accounts, instruments } = context;

  for (let start = 0; start < messages.length; start += AI_MAIL_BATCH) {
    const batch = messages.slice(start, start + AI_MAIL_BATCH);
    const texts = new Map(batch.map((m) => [m.id, emailText(m)]));
    const limited = await aiLimitReached("mailBatch", ownerId);
    if (limited) {
      result.error = limited;
      result.more = true;
      return;
    }
    let answers: Map<string, unknown>;
    try {
      answers = await aiExtractTransactions(
        batch.map(
          (m): AiMailInput => ({
            id: m.id,
            from: m.from,
            subject: m.subject,
            received: receivedLabel(new Date(m.date)),
            text: texts.get(m.id) ?? "",
          }),
        ),
      );
    } catch (error) {
      // Nothing is recorded for the unread rest, so they are still new to
      // the next run rather than failed.
      if (error instanceof AiUnavailableError) {
        result.error = error.message;
        result.more = true;
        return;
      }
      throw error;
    }

    const outcomes = batch.map((message): Outcome => {
      const extraction = readExtraction(answers.get(message.id), {
        text: texts.get(message.id) ?? "",
        subject: message.subject,
        receivedAt: new Date(message.date),
      });
      if (!extraction.ok) {
        return {
          status: extraction.status,
          reason: extraction.reason,
          parser: "ai",
        };
      }
      const value = extraction.value;
      const match = matchAccount(
        value,
        accounts,
        instruments,
        `${message.from} ${message.subject}`,
      );
      if (!match.ok) {
        return { status: "failed", reason: match.reason, parser: "ai" };
      }
      return {
        status: "imported",
        parser: "ai",
        ...draftRow({
          ownerId,
          context,
          source: "gmail",
          match,
          figures: value,
          text: texts.get(message.id) ?? "",
        }),
      };
    });

    // File each new row the way its merchant was filed before.
    await fileByMerchant(
      ownerId,
      outcomes.flatMap((o) => (o.status === "imported" ? [o] : [])),
      context,
    );

    for (const [index, message] of batch.entries()) {
      const status = await record(
        ownerId,
        mailboxId,
        message,
        outcomes[index],
        mode,
      );
      result[status.status]++;
      const outcome = outcomes[index];
      // A merged alert became the already-confirmed payment's row, so there
      // is nothing waiting for review to confirm.
      if (
        status.status === "imported" &&
        outcome.status === "imported" &&
        !status.merged
      ) {
        const id = String(outcome.row.id);
        result.transactionIds.push(id);
        if (message.verifiedFrom) {
          result.verifiedSenders[id] = message.verifiedFrom;
        }
      }
    }
  }
}

/** Gmail ids this account has read before, whatever came of them. */
async function readGmailIds(
  ownerId: string,
  ids: string[],
): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await db
    .select({ id: financeEmailImports.gmailMessageId })
    .from(financeEmailImports)
    .where(
      and(
        eq(financeEmailImports.userId, ownerId),
        inArray(financeEmailImports.gmailMessageId, ids),
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/** `Message-ID` headers this account has read before, in any mailbox. */
async function readHeaders(
  ownerId: string,
  headers: string[],
): Promise<Set<string>> {
  if (headers.length === 0) return new Set();
  const rows = await db
    .select({ header: financeEmailImports.messageIdHeader })
    .from(financeEmailImports)
    .where(
      and(
        eq(financeEmailImports.userId, ownerId),
        inArray(financeEmailImports.messageIdHeader, headers),
      ),
    );
  return new Set(rows.flatMap((r) => (r.header ? [r.header] : [])));
}

async function fetchAll(
  token: string,
  ids: string[],
): Promise<GmailMessageDetail[]> {
  const out: GmailMessageDetail[] = [];
  for (let start = 0; start < ids.length; start += FETCH_CONCURRENCY) {
    const chunk = ids.slice(start, start + FETCH_CONCURRENCY);
    out.push(
      ...(await Promise.all(chunk.map((id) => getGmailMessage(token, id)))),
    );
  }
  return out;
}

function receivedLabel(date: Date): string {
  const time = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
  return `${financeDayKey(date)}T${time}`;
}

/**
 * Writes one email's outcome, and its transaction when there is one, in a
 * single database transaction.
 *
 * The "read once" rule is enforced here, not only by the checks before: a
 * new run inserts the import row with ON CONFLICT DO NOTHING, so of two runs
 * racing over the same email only the first records anything. A retry
 * updates the row instead, but never while a transaction still hangs off it.
 *
 * A reference already recorded on the same account — the bank's alert and
 * the UPI app's receipt for one payment — turns the import into a skip
 * rather than a duplicate. An email for either leg of a bill payment or
 * transfer already recorded, such as a settlement's paid card bill, is kept
 * but ignored, so it counts nowhere until someone reopens it.
 */

export async function record(
  ownerId: string,
  mailboxId: string,
  message: GmailMessageDetail,
  outcome: Outcome,
  mode: Mode,
): Promise<Recorded> {
  try {
    return await recordOnce(ownerId, mailboxId, message, outcome, mode);
  } catch (error) {
    // The Message-ID is unique per owner. A retry whose UPDATE collides with
    // a row another mailbox recorded meanwhile is the same email, read.
    if (isUniqueViolation(error)) return { status: "alreadyRead" };
    // Something in this email can't be stored. Thrown, it would stop the run
    // before the rest and be met again by every later one.
    if (outcome.status === "imported" && isDataException(error)) {
      console.error(`[mail] recording ${message.id} failed`, error);
      return recordOnce(ownerId, mailboxId, message, UNREADABLE, mode);
    }
    throw error;
  }
}

const UNREADABLE: Outcome = {
  status: "failed",
  reason: "This email holds something that can't be recorded.",
  parser: "ai",
};

function errorCode(error: unknown): string | undefined {
  const { code, cause } = error as { code?: string; cause?: { code?: string } };
  return cause?.code ?? code;
}

/** Postgres class 22: the value itself is at fault, not the connection. */
function isDataException(error: unknown): boolean {
  return errorCode(error)?.startsWith("22") ?? false;
}

function isUniqueViolation(error: unknown): boolean {
  const cause = (error as { cause?: { code?: string } })?.cause;
  return (
    (error as { code?: string })?.code === "23505" || cause?.code === "23505"
  );
}

async function recordOnce(
  ownerId: string,
  mailboxId: string,
  message: GmailMessageDetail,
  outcome: Outcome,
  mode: Mode,
): Promise<Recorded> {
  return db.transaction(async (tx) => {
    const fields = {
      mailboxId,
      gmailThreadId: message.threadId,
      messageIdHeader: headerKey(message.messageIdHeader),
      fromAddress: message.from.slice(0, 300),
      subject: message.subject.slice(0, 300),
      receivedAt: new Date(message.date),
      parser: outcome.parser,
      status: outcome.status,
      error: outcome.status === "imported" ? null : outcome.reason,
      dismissedAt: null,
    };

    let importId: string;
    if (mode === "new") {
      const [created] = await tx
        .insert(financeEmailImports)
        .values({
          id: newFinanceEmailImportId(),
          userId: ownerId,
          // `connection_id` is for site-wide connections; a Finance mailbox
          // is recorded in `mailbox_id` instead.
          connectionId: null,
          gmailMessageId: message.id,
          ...fields,
        })
        // No target: either unique key — this mailbox's Gmail id, or the
        // Message-ID from any mailbox — means another run recorded it first.
        .onConflictDoNothing()
        .returning({ id: financeEmailImports.id });
      if (!created) return { status: "alreadyRead" };
      importId = created.id;
    } else {
      const [existing] = await tx
        .select({
          id: financeEmailImports.id,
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
            eq(financeEmailImports.gmailMessageId, message.id),
          ),
        )
        .for("update", { of: financeEmailImports })
        .limit(1);
      if (!existing || existing.transactionId) return { status: "alreadyRead" };
      importId = existing.id;
      await tx
        .update(financeEmailImports)
        .set(fields)
        .where(eq(financeEmailImports.id, importId));
    }

    if (outcome.status !== "imported") return { status: outcome.status };

    const { card, row: imported } = outcome;

    // A payment already ticked on a settlement sheet, with no alert yet: this
    // alert is that payment, so it merges into the ticked row rather than
    // becoming a second one. The payment's amount moves the balances once.
    if (imported.accountId) {
      const merged = await mergeAlertIntoTick(
        tx,
        ownerId,
        {
          accountId: imported.accountId,
          direction: imported.direction,
          amount: imported.amount,
          currency: imported.currency ?? "INR",
          occurredAt: imported.occurredAt,
          description: imported.description,
          counterparty: imported.counterparty ?? null,
          reference: imported.reference ?? null,
          balanceAfter: imported.balanceAfter ?? null,
          instrumentId: imported.instrumentId ?? null,
        },
        importId,
      );
      if (merged) {
        await recordAudit({
          actorType: "system",
          actorId: null,
          userId: ownerId,
          action: "finance.settlement.item.alert_merged",
          targetType: "finance_settlement_item",
          targetId: merged.itemId,
          metadata: { transactionId: merged.transactionId, importId },
        });
        return { status: "imported", merged: true };
      }
    }

    // Kept, but ignored: the match is by amount and day, so a purchase that
    // happens to equal a payment must stay one click from being counted.
    const leg =
      (await statementAdded(tx, ownerId, imported)) ??
      (await recordedLeg(tx, ownerId, imported));
    const row = leg
      ? {
          ...imported,
          status: "ignored" as const,
          notes: pairedNote(leg.id, leg.description),
        }
      : imported;

    // `needs_review` never posts to a balance, so a plain insert is the
    // whole of it — confirming the row later is what moves money.
    const inserted = await tx
      .insert(financeTransactions)
      .values({ ...row, emailImportId: importId })
      .onConflictDoNothing()
      .returning({ id: financeTransactions.id });
    if (inserted.length > 0 && leg) {
      await tx
        .update(financeEmailImports)
        .set({
          status: "skipped",
          error: "Already recorded: kept as ignored beside the payment.",
        })
        .where(eq(financeEmailImports.id, importId));
      return { status: "skipped" };
    }
    if (inserted.length > 0) {
      // The bank's debit to a card, arriving after the card's own "payment
      // received" mail: that credit is this payment's other half.
      if (
        card.kind === "card-bill" &&
        card.cardId &&
        imported.direction === "debit"
      ) {
        await pairCardCredits(tx, ownerId, {
          id: String(imported.id),
          cardId: card.cardId,
          amount: imported.amount,
          at: imported.occurredAt,
        });
      }
      return { status: "imported" };
    }

    await tx
      .update(financeEmailImports)
      .set({
        status: "skipped",
        error: "Already recorded: same reference on the same account.",
      })
      .where(eq(financeEmailImports.id, importId));
    return { status: "skipped" };
  });
}

type Tx = Parameters<Parameters<typeof db.transaction>[0]>[0];

/** A payment's alerts arrive within hours; a day apart is another payment. */
const LEG_WINDOW_MS = 24 * 60 * 60_000;

/**
 * The payment a checked statement already added that `row` is the alert of. A
 * statement lists every payment of its period, so an alert inside it whose
 * side and amount a statement's row has, days apart at most, is that row,
 * unless another alert is paired with it. Locks the accounts, so a statement
 * being written is seen whole and two alerts never take one row.
 */
async function statementAdded(
  tx: Tx,
  ownerId: string,
  row: Extract<Outcome, { status: "imported" }>["row"],
): Promise<{ id: string; description: string } | null> {
  if (!row.accountId || (row.currency ?? "INR") !== "INR") return null;
  // A card's statement may be any card's on the same bill.
  const members = await poolMembersOf(tx, ownerId, row.accountId);
  await lockAccounts(tx, ownerId, members);

  const day = financeDayKey(row.occurredAt);
  const s = financeStatements;
  const [covered] = await tx
    .select({ id: s.id })
    .from(s)
    .where(
      and(
        eq(s.userId, ownerId),
        eq(s.status, "checked"),
        inArray(s.accountId, members),
        lte(s.periodStart, day),
        gte(s.periodEnd, day),
      ),
    )
    .limit(1);
  if (!covered) return null;

  const t = financeTransactions;
  if (row.reference) {
    // Recorded under this very reference: the insert skips it.
    const [same] = await tx
      .select({ id: t.id })
      .from(t)
      .where(
        and(
          eq(t.userId, ownerId),
          eq(t.accountId, row.accountId),
          eq(t.direction, row.direction),
          eq(t.reference, row.reference),
        ),
      )
      .limit(1);
    if (same) return null;
  }

  const paired = alias(financeTransactions, "paired");
  const slack = (WINDOW_DAYS + 1) * 24 * 60 * 60_000;
  const found = await tx
    .select({ id: t.id, description: t.description, occurredAt: t.occurredAt })
    .from(t)
    .where(
      and(
        eq(t.userId, ownerId),
        inArray(t.accountId, members),
        eq(t.direction, row.direction),
        eq(t.amount, row.amount),
        eq(t.currency, "INR"),
        eq(t.source, "statement"),
        // One the owner ignored is not a payment in the books.
        inArray(t.status, ["needs_review", "confirmed"]),
        isNull(t.mergedInto),
        gte(t.occurredAt, new Date(row.occurredAt.getTime() - slack)),
        lte(t.occurredAt, new Date(row.occurredAt.getTime() + slack)),
        notExists(
          tx
            .select({ one: sql`1` })
            .from(paired)
            .where(
              and(
                eq(paired.userId, ownerId),
                inArray(paired.accountId, members),
                eq(paired.direction, row.direction),
                eq(paired.status, "ignored"),
                isNotNull(paired.emailImportId),
                like(paired.notes, sql`${PAIRED_PREFIX} || ${t.id} || ':%'`),
              ),
            ),
        ),
      ),
    );
  const apart = (at: Date) => Math.abs(daysBetween(day, financeDayKey(at)));
  const time = (at: Date) => Math.abs(at.getTime() - row.occurredAt.getTime());
  const [nearest] = found
    .filter((f) => apart(f.occurredAt) <= WINDOW_DAYS)
    .sort(
      (a, b) =>
        apart(a.occurredAt) - apart(b.occurredAt) ||
        time(a.occurredAt) - time(b.occurredAt) ||
        a.id.localeCompare(b.id),
    );
  return nearest ?? null;
}

/**
 * The bill payment or transfer already recorded that `row` is one leg of:
 * the money leaving its account, or arriving on the card or account it paid.
 * A settlement's "paid" tick records the payment, then the bank's debit
 * alert and the card's "payment received" email both describe it again.
 * Two different bank references are two movements of money.
 */
export async function recordedLeg(
  tx: Tx,
  ownerId: string,
  row: Extract<Outcome, { status: "imported" }>["row"],
): Promise<{ id: string; description: string; occurredAt: Date } | null> {
  if (!row.accountId) return null;
  const t = financeTransactions;
  const at = row.occurredAt.getTime();
  const window = row.direction === "debit" ? LEG_WINDOW_MS : MATCH_WINDOW_MS;
  // A payment to any card on the credit's statement is its other half.
  const members =
    row.direction === "credit"
      ? await poolMembersOf(tx, ownerId, row.accountId)
      : [];
  const [match] = await tx
    .select({ id: t.id, description: t.description, occurredAt: t.occurredAt })
    .from(t)
    .where(
      and(
        eq(t.userId, ownerId),
        ne(t.type, "transaction"),
        ne(t.status, "ignored"),
        eq(t.amount, row.amount),
        eq(t.currency, row.currency ?? "INR"),
        // The card's side of a payment can land days after the payment.
        gte(t.occurredAt, new Date(at - window)),
        lte(t.occurredAt, new Date(at + window)),
        // A debit read from another email is another payment: one email per
        // payment, so equal transfers days apart both stay.
        row.direction === "debit"
          ? and(eq(t.accountId, row.accountId), isNull(t.emailImportId))
          : inArray(t.settledAccountId, members),
        row.reference
          ? or(isNull(t.reference), eq(t.reference, row.reference))
          : undefined,
      ),
    )
    .limit(1);
  return match ?? null;
}
