import { and, eq, gte, inArray, lte, ne, sql } from "drizzle-orm";
import { recordAudit } from "@/lib/audit";
import { db } from "@/lib/db";
import {
  type FinanceMailbox,
  type FinanceTransaction,
  financeMailboxes,
  financeMailQueries,
  financeStatementSources,
  financeTransactions,
  type MailSyncQueryLog,
} from "@/lib/db/schema/finance";
import {
  GmailApiError,
  gmailHistoryId,
  gmailMessagesAddedSince,
  watchGmail,
} from "@/lib/google/gmail";
import { BASE_CURRENCY } from "./currencies";
import { changeStatus } from "./ledger";
import { importMail } from "./mail-importer";
import { mailPushConfig } from "./mail-push";
import { parseMailGroup, ruleSenders, senderNamed } from "./mail-query";
import { enqueueStatementCheck } from "./mail-queue";
import { ACCESS_LOST_ERROR } from "./mail-rule-mode";
import {
  type MailSyncOutcome,
  type MailSyncTrigger,
  recordSyncRun,
} from "./mail-sync-log";
import { MailboxNeedsReauthError, mailboxAccessToken } from "./mailboxes";
import { loadScopeContext, sharingFor } from "./scope-store";
import { CARD_SIDE_CONFIRMED } from "./settlement-match";

/**
 * Imports new mail without anyone on the Mail page.
 *
 * A saved query with `autoImport` runs against every active mailbox of its
 * owner whenever that mailbox has new mail. Gmail itself decides whether an
 * email matches — the query runs as a Gmail search, exactly as it does on
 * the page — and the importer's "read once" keys make running it again over
 * mail it has already read a no-op. So a sync needs no record of which
 * emails it has seen beyond the ones the importer already keeps.
 *
 * Gmail push (see `mail-push.ts`) starts a sync within seconds; the worker's
 * poll starts one every 15 minutes regardless, which catches a notification
 * Pub/Sub dropped and is the only trigger when push is not configured.
 */

/**
 * How far back an automatic run searches. Wide enough to cover a day of
 * Pub/Sub or worker outage between polls, narrow enough that turning a
 * query on does not import a mailbox's whole history behind the owner's
 * back — the Import button on the page is how a backlog is brought in.
 */
const SEARCH_WINDOW = "newer_than:2d";
/** Further rounds for mail that lands while a sync is running. */
const ROUNDS_MAX = 3;
/** Import runs per query per round; each reads up to `IMPORT_RUN_MAX`. */
const RUNS_PER_QUERY_MAX = 3;
/** Renew a watch this long before Gmail lets it lapse. */
const RENEW_BEFORE_MS = 24 * 60 * 60_000;
/** Two rows this close on the same account and amount may be one payment. */
const TWIN_WINDOW_MS = 24 * 60 * 60_000;

type AutoQuery = {
  id: string;
  name: string;
  gmailQuery: string;
  autoConfirm: boolean;
  /** Whose verified mail may be confirmed unattended (`ruleSenders`). */
  senders: string[];
};

async function autoQueries(ownerId: string): Promise<AutoQuery[]> {
  const rows = await db
    .select({
      id: financeMailQueries.id,
      name: financeMailQueries.name,
      conditions: financeMailQueries.conditions,
      gmailQuery: financeMailQueries.gmailQuery,
      autoConfirm: financeMailQueries.autoConfirm,
    })
    .from(financeMailQueries)
    .where(
      and(
        eq(financeMailQueries.userId, ownerId),
        eq(financeMailQueries.autoImport, true),
      ),
    );
  // A row the builder can no longer load is not run unattended either.
  return rows.flatMap(({ conditions, ...query }) => {
    const group = parseMailGroup(conditions);
    return query.gmailQuery.trim() && group
      ? [{ ...query, senders: ruleSenders(group) }]
      : [];
  });
}

/** Owners with at least one query set to import automatically. */
async function automatedOwners(): Promise<Set<string>> {
  const rows = await db
    .selectDistinct({ userId: financeMailQueries.userId })
    .from(financeMailQueries)
    .where(eq(financeMailQueries.autoImport, true));
  return new Set(rows.map((r) => r.userId));
}

/** Owners with a statement sender that is on. */
async function statementOwners(): Promise<string[]> {
  const rows = await db
    .selectDistinct({ userId: financeStatementSources.userId })
    .from(financeStatementSources)
    .where(eq(financeStatementSources.enabled, true));
  return rows.map((r) => r.userId);
}

/**
 * Asks for a check of each of the owner's statement senders. Never fails the
 * sync: alerts matter more, and the next one asks again.
 */
async function queueStatementChecks(mailbox: FinanceMailbox): Promise<void> {
  try {
    const sources = await db
      .select({ id: financeStatementSources.id })
      .from(financeStatementSources)
      .where(
        and(
          eq(financeStatementSources.userId, mailbox.userId),
          eq(financeStatementSources.enabled, true),
        ),
      );
    for (const source of sources) {
      await enqueueStatementCheck(source.id, null);
    }
  } catch {
    console.error(
      `[mail] queueing the statement check for ${mailbox.id} failed`,
    );
  }
}

/**
 * Why an imported row has to wait for review, or null when it may be
 * confirmed unattended. Strict on purpose: confirming moves a balance, and
 * the fields came from an AI model reading an email.
 *
 * `nearby` is every row that could be the same payment — same account and
 * amount, within a day — including `row` itself. `needsScope` is true when
 * the row is spending and neither its account nor the owner's preference says
 * Personal or Family ("Ask each time"): nobody is here to ask, so it waits in
 * review, where confirming asks.
 */
export function holdReason(
  row: Pick<
    FinanceTransaction,
    | "id"
    | "status"
    | "currency"
    | "accountId"
    | "direction"
    | "amount"
    | "occurredAt"
  >,
  nearby: readonly Pick<
    FinanceTransaction,
    "id" | "status" | "accountId" | "direction" | "amount" | "occurredAt"
  >[],
  needsScope = false,
): string | null {
  if (row.status !== "needs_review") return "not waiting for review";
  if (!row.accountId) return "no account";
  if (row.currency !== BASE_CURRENCY) return `in ${row.currency}`;
  if (needsScope) return "needs a Personal or Family choice";
  const twin = nearby.some(
    (other) =>
      other.id !== row.id &&
      other.status !== "ignored" &&
      other.accountId === row.accountId &&
      other.direction === row.direction &&
      other.amount === row.amount &&
      Math.abs(other.occurredAt.getTime() - row.occurredAt.getTime()) <=
        TWIN_WINDOW_MS,
  );
  return twin ? "may duplicate another transaction" : null;
}

/**
 * Confirms the rows `holdReason` passes, in one database transaction, the
 * way the bulk Confirm button does. The rest stay `needs_review`.
 */
async function confirmImported(
  ownerId: string,
  ids: string[],
): Promise<string[]> {
  if (ids.length === 0) return [];
  const t = financeTransactions;
  const confirmed = await db.transaction(async (tx) => {
    const rows = await tx
      .select()
      .from(t)
      .where(and(eq(t.userId, ownerId), inArray(t.id, ids)))
      .for("update");
    if (rows.length === 0) return [];
    const times = rows.map((r) => r.occurredAt.getTime());
    const accountIds = [
      ...new Set(rows.flatMap((r) => (r.accountId ? [r.accountId] : []))),
    ];
    const nearby =
      accountIds.length === 0
        ? []
        : await tx
            .select({
              id: t.id,
              status: t.status,
              accountId: t.accountId,
              direction: t.direction,
              amount: t.amount,
              occurredAt: t.occurredAt,
            })
            .from(t)
            .where(
              and(
                eq(t.userId, ownerId),
                inArray(t.accountId, accountIds),
                inArray(t.amount, [...new Set(rows.map((r) => r.amount))]),
                ne(t.status, "ignored"),
                gte(
                  t.occurredAt,
                  new Date(Math.min(...times) - TWIN_WINDOW_MS),
                ),
                lte(
                  t.occurredAt,
                  new Date(Math.max(...times) + TWIN_WINDOW_MS),
                ),
              ),
            );
    const scopeContext = await loadScopeContext(tx, ownerId, accountIds);
    const done: string[] = [];
    for (const row of rows) {
      const sharing = sharingFor(scopeContext, row);
      if (holdReason(row, nearby, !sharing.ok) || !sharing.ok) continue;
      // Its card was paid down already: confirming would do it again.
      if (row.notes?.includes(CARD_SIDE_CONFIRMED)) continue;
      await changeStatus(tx, ownerId, row, "confirmed", sharing.sharing);
      done.push(row.id);
    }
    return done;
  });

  for (const id of confirmed) {
    await recordAudit({
      actorType: "system",
      userId: ownerId,
      action: "finance.transaction.confirmed",
      targetType: "finance_transaction",
      targetId: id,
      metadata: { via: "mail_automation" },
    });
  }
  return confirmed;
}

export type MailSyncStats = {
  imported: number;
  confirmed: number;
  skipped: number;
  failed: number;
  /** What each query did, in the order they ran. */
  queries: MailSyncQueryLog[];
  /** Transactions the sync created. */
  transactionIds: string[];
  /** Why the sync stopped early, if it did. */
  error: string | null;
};

export function emptySyncStats(): MailSyncStats {
  return {
    imported: 0,
    confirmed: 0,
    skipped: 0,
    failed: 0,
    queries: [],
    transactionIds: [],
    error: null,
  };
}

async function saveCursor(mailboxId: string, historyId: string) {
  await db
    .update(financeMailboxes)
    .set({ historyId })
    .where(eq(financeMailboxes.id, mailboxId));
}

/**
 * One automatic sync of one mailbox. Checks Gmail's history first, so a
 * notification about a label change or a read receipt costs one call and no
 * search; then runs each automatic query over the last two days; then looks
 * again, for mail that arrived meanwhile.
 *
 * The cursor only advances once every query has read all its matches, so
 * mail a run left behind — the AI model stopped it, or there was more than
 * a sync reads — is picked up again by the next trigger.
 */
export async function syncMailbox(
  mailboxId: string,
  trigger: MailSyncTrigger = "poll",
): Promise<MailSyncStats> {
  const stats = emptySyncStats();
  const [mailbox] = await db
    .select()
    .from(financeMailboxes)
    .where(eq(financeMailboxes.id, mailboxId))
    .limit(1);
  if (mailbox?.status !== "active") return stats;
  await queueStatementChecks(mailbox);
  const queries = await autoQueries(mailbox.userId);
  if (queries.length === 0) return stats;

  const startedAt = new Date();
  /** Whether any query searched; a history check alone leaves no log row. */
  let searched = false;
  let outcome: MailSyncOutcome = "ok";
  try {
    const token = await mailboxAccessToken(mailbox);

    let cursor = mailbox.historyId;
    for (let round = 0; round < ROUNDS_MAX; round++) {
      let next: string | null = null;
      if (cursor) {
        try {
          const history = await gmailMessagesAddedSince(token, cursor);
          next = history.historyId;
          if (!history.added) {
            if (next !== cursor) await saveCursor(mailbox.id, next);
            break;
          }
        } catch (error) {
          // Older than the history Gmail keeps: search instead, and start a
          // fresh cursor.
          if (!(error instanceof GmailApiError && error.status === 404)) {
            throw error;
          }
        }
      }
      // Taken before searching, so mail landing during the search is still
      // after the cursor and is found next time.
      next ??= await gmailHistoryId(token);

      searched = true;
      const finished = await runQueries(mailbox, queries, stats);
      if (!finished) {
        outcome = "partial";
        break;
      }
      await saveCursor(mailbox.id, next);
      cursor = next;
    }
  } catch (error) {
    // Marked `needs_reauth` already; the owner is told to reconnect, and the
    // poll leaves the mailbox alone until they do.
    stats.error =
      error instanceof MailboxNeedsReauthError
        ? ACCESS_LOST_ERROR
        : error instanceof Error
          ? error.message
          : String(error);
    await logRun(mailbox, trigger, "failed", startedAt, stats);
    if (error instanceof MailboxNeedsReauthError) return stats;
    throw error;
  }

  await db
    .update(financeMailboxes)
    .set({ lastCheckedAt: new Date() })
    .where(eq(financeMailboxes.id, mailbox.id));
  if (searched) await logRun(mailbox, trigger, outcome, startedAt, stats);

  if (stats.imported + stats.skipped + stats.failed > 0) {
    await recordAudit({
      actorType: "system",
      userId: mailbox.userId,
      action: "finance.mail.imported",
      targetType: "finance_mailbox",
      targetId: mailbox.id,
      metadata: {
        automatic: true,
        imported: stats.imported,
        confirmed: stats.confirmed,
        skipped: stats.skipped,
        failed: stats.failed,
      },
    });
  }
  return stats;
}

/**
 * Writes the sync to the automation log. Never fails the sync: the log is
 * for looking back, and a sync that imported mail must still move its
 * cursor and report.
 */
async function logRun(
  mailbox: FinanceMailbox,
  trigger: MailSyncTrigger,
  outcome: MailSyncOutcome,
  startedAt: Date,
  stats: MailSyncStats,
) {
  try {
    await recordSyncRun({
      userId: mailbox.userId,
      mailboxId: mailbox.id,
      mailboxEmail: mailbox.email,
      trigger,
      outcome,
      imported: stats.imported,
      confirmed: stats.confirmed,
      skipped: stats.skipped,
      failed: stats.failed,
      alreadyRead: stats.queries.reduce((n, q) => n + q.alreadyRead, 0),
      queries: stats.queries,
      transactionIds: stats.transactionIds,
      error: stats.error,
      startedAt,
    });
  } catch (error) {
    console.error(`[mail] logging the sync of ${mailbox.id} failed`, error);
  }
}

/**
 * False when matching mail is left unread: the AI model stopped a run, or a
 * query still had more after its last run. Either way the caller keeps the
 * history cursor where it was, so the next trigger searches again rather
 * than finding "nothing new" and leaving the rest behind for good.
 */
export async function runQueries(
  mailbox: FinanceMailbox,
  queries: AutoQuery[],
  stats: MailSyncStats,
): Promise<boolean> {
  let finished = true;
  for (const query of queries) {
    let log = stats.queries.find((q) => q.queryId === query.id);
    if (!log) {
      log = {
        queryId: query.id,
        name: query.name,
        imported: 0,
        confirmed: 0,
        skipped: 0,
        failed: 0,
        alreadyRead: 0,
      };
      stats.queries.push(log);
    }
    let more = true;
    for (let run = 0; run < RUNS_PER_QUERY_MAX && more; run++) {
      const result = await importMail({
        ownerId: mailbox.userId,
        mailbox,
        query: `(${query.gmailQuery}) ${SEARCH_WINDOW}`,
      });
      stats.imported += result.imported;
      stats.skipped += result.skipped;
      stats.failed += result.failed;
      stats.transactionIds.push(...result.transactionIds);
      log.imported += result.imported;
      log.skipped += result.skipped;
      log.failed += result.failed;
      // Every run sees the same already-read matches again; count them once.
      log.alreadyRead = Math.max(log.alreadyRead, result.alreadyRead);
      if (query.autoConfirm) {
        // Anyone can send an email that looks like a bank's. Only mail Gmail
        // verified, from a sender the rule names, skips review.
        const trusted = result.transactionIds.filter((id) => {
          const sender = result.verifiedSenders[id];
          return sender && senderNamed(sender, query.senders);
        });
        const confirmed = await confirmImported(mailbox.userId, trusted);
        stats.confirmed += confirmed.length;
        log.confirmed += confirmed.length;
      }
      if (result.error) {
        stats.error = result.error;
        return false;
      }
      more = result.more;
    }
    // A backlog in one query still lets the others run this time.
    if (more) finished = false;
  }
  return finished;
}

/** Active mailboxes with something to sync, for the worker's poll. */
export async function mailboxesToSync(): Promise<string[]> {
  const owners = new Set([
    ...(await automatedOwners()),
    ...(await statementOwners()),
  ]);
  if (owners.size === 0) return [];
  const rows = await db
    .select({ id: financeMailboxes.id })
    .from(financeMailboxes)
    .where(
      and(
        eq(financeMailboxes.status, "active"),
        inArray(financeMailboxes.userId, [...owners]),
      ),
    );
  return rows.map((r) => r.id);
}

/** Active mailboxes a push notification for `email` is about. */
export async function mailboxesForAddress(email: string): Promise<string[]> {
  const rows = await db
    .select({ id: financeMailboxes.id })
    .from(financeMailboxes)
    .where(
      and(
        eq(financeMailboxes.status, "active"),
        sql`lower(${financeMailboxes.email}) = ${email}`,
      ),
    );
  return rows.map((r) => r.id);
}

export type WatchStats = { watched: number; stopped: number; failed: number };

/**
 * Holds a Gmail watch on exactly the mailboxes that have automatic queries:
 * starts or renews one due within a day, and forgets one whose owner turned
 * the last of them off. Without `GMAIL_PUSH_TOPIC` nothing is watched.
 * `ownerId` limits it to one account, for the toggle on the Mail page.
 */
export async function ensureWatches(ownerId?: string): Promise<WatchStats> {
  const stats: WatchStats = { watched: 0, stopped: 0, failed: 0 };
  const config = mailPushConfig();
  const owners = await automatedOwners();
  const mailboxes = await db
    .select()
    .from(financeMailboxes)
    .where(ownerId ? eq(financeMailboxes.userId, ownerId) : undefined);
  const now = Date.now();

  for (const mailbox of mailboxes) {
    const wanted =
      config !== null &&
      mailbox.status === "active" &&
      owners.has(mailbox.userId);
    try {
      if (wanted) {
        const due =
          !mailbox.watchExpiresAt ||
          mailbox.watchExpiresAt.getTime() - now < RENEW_BEFORE_MS;
        if (!due) continue;
        const token = await mailboxAccessToken(mailbox);
        const watch = await watchGmail(token, config.topic);
        await db
          .update(financeMailboxes)
          .set({
            watchExpiresAt: watch.expiration,
            // An existing cursor is kept: mail since it is still unread.
            historyId: mailbox.historyId ?? watch.historyId,
          })
          .where(eq(financeMailboxes.id, mailbox.id));
        stats.watched++;
      } else if (mailbox.watchExpiresAt) {
        // Left to lapse rather than stopped: Gmail keeps one watch per
        // mailbox per Cloud project, so another install sharing the OAuth
        // client (dev beside prod) may still be relying on it. Until it
        // lapses, a push for this mailbox finds no automatic query and
        // ends there.
        await db
          .update(financeMailboxes)
          .set({ watchExpiresAt: null })
          .where(eq(financeMailboxes.id, mailbox.id));
        stats.stopped++;
      }
    } catch (error) {
      stats.failed++;
      if (!(error instanceof MailboxNeedsReauthError)) {
        console.error(`[mail] watch for ${mailbox.id} failed`, error);
      }
    }
  }
  return stats;
}
