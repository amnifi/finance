import { and, desc, eq, gte, lt, max, sql, sum } from "drizzle-orm";
import { db } from "@/lib/db";
import {
  type FinanceMailSyncRun,
  financeMailboxes,
  financeMailSyncRuns,
} from "@/lib/db/schema/finance";
import { newFinanceMailSyncRunId } from "@/lib/ids";

/**
 * The automation log: one row per automatic sync that read mail or failed.
 * Written by `syncMailbox`, read by the Mail history page and the
 * `list_mail_sync_runs` tool.
 */

/** How long a run stays in the log. */
const RETENTION_DAYS = 30;
/** The most one read returns. */
export const SYNC_RUNS_MAX = 100;

export type MailSyncTrigger = "push" | "poll" | "setup" | "manual";
export type MailSyncOutcome = "ok" | "partial" | "failed";

export async function recordSyncRun(
  run: Omit<typeof financeMailSyncRuns.$inferInsert, "id" | "finishedAt">,
): Promise<void> {
  await db
    .insert(financeMailSyncRuns)
    .values({ ...run, id: newFinanceMailSyncRunId() });
}

/** The owner's latest runs, newest first, optionally for one mailbox. */
export async function listMailSyncRuns(
  ownerId: string,
  options: { mailboxId?: string; limit?: number } = {},
): Promise<FinanceMailSyncRun[]> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), SYNC_RUNS_MAX);
  return db
    .select()
    .from(financeMailSyncRuns)
    .where(
      and(
        eq(financeMailSyncRuns.userId, ownerId),
        options.mailboxId
          ? eq(financeMailSyncRuns.mailboxId, options.mailboxId)
          : undefined,
      ),
    )
    .orderBy(desc(financeMailSyncRuns.startedAt))
    .limit(limit);
}

export type MailAutomationStatus = {
  id: string;
  email: string;
  status: string;
  /** When an automatic sync last looked, found anything or not. */
  lastCheckedAt: Date | null;
  /** Until when Gmail pushes new mail; null means polling only. */
  watchExpiresAt: Date | null;
};

/** Each mailbox's heartbeat, for the head of the log. */
export async function mailAutomationStatus(
  ownerId: string,
): Promise<MailAutomationStatus[]> {
  return db
    .select({
      id: financeMailboxes.id,
      email: financeMailboxes.email,
      status: financeMailboxes.status,
      lastCheckedAt: financeMailboxes.lastCheckedAt,
      watchExpiresAt: financeMailboxes.watchExpiresAt,
    })
    .from(financeMailboxes)
    .where(eq(financeMailboxes.userId, ownerId))
    .orderBy(financeMailboxes.email);
}

export type MailSyncSummary = {
  /** Runs in the window, every outcome. */
  runs: number;
  imported: number;
  confirmed: number;
  failed: number;
  /** Runs in the window that stopped early or failed outright. */
  troubled: number;
  lastRunAt: Date | null;
};

/** Totals over the owner's runs of the last `days` days, for the Mail page. */
export async function mailSyncSummary(
  ownerId: string,
  days = RETENTION_DAYS,
): Promise<MailSyncSummary> {
  const since = new Date(Date.now() - days * 24 * 60 * 60_000);
  const [row] = await db
    .select({
      runs: sql<number>`count(*)::int`,
      imported: sum(financeMailSyncRuns.imported).mapWith(Number),
      confirmed: sum(financeMailSyncRuns.confirmed).mapWith(Number),
      failed: sum(financeMailSyncRuns.failed).mapWith(Number),
      troubled: sql<number>`count(*) filter (where ${financeMailSyncRuns.outcome} <> 'ok')::int`,
      lastRunAt: max(financeMailSyncRuns.startedAt),
    })
    .from(financeMailSyncRuns)
    .where(
      and(
        eq(financeMailSyncRuns.userId, ownerId),
        gte(financeMailSyncRuns.startedAt, since),
      ),
    );
  return {
    runs: row?.runs ?? 0,
    imported: row?.imported ?? 0,
    confirmed: row?.confirmed ?? 0,
    failed: row?.failed ?? 0,
    troubled: row?.troubled ?? 0,
    lastRunAt: row?.lastRunAt ?? null,
  };
}

/** Drops runs past retention. Returns how many went. */
export async function pruneMailSyncRuns(): Promise<number> {
  const cutoff = new Date(Date.now() - RETENTION_DAYS * 24 * 60 * 60_000);
  const deleted = await db
    .delete(financeMailSyncRuns)
    .where(lt(financeMailSyncRuns.startedAt, cutoff))
    .returning({ id: financeMailSyncRuns.id });
  return deleted.length;
}
