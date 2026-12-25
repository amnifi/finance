import { type JobsOptions, Queue } from "bullmq";
import { createRedis } from "@/lib/redis";
import type { MailSyncTrigger } from "./mail-sync-log";

/**
 * Work on connected mailboxes: automatic mail syncs, one job per mailbox,
 * and statement checks. Its own queue rather than a maintenance job: a job
 * carries what it is for, runs for as long as the AI model takes, and must
 * not hold up the sweeper behind it.
 *
 * Braced for Dragonfly's `--lock_on_hashtags`, as `MAINTENANCE_QUEUE` is.
 */
export const MAIL_QUEUE = "{finance-mail}";

export type MailSyncJob = {
  mailboxId: string;
  /** What asked for it, for the automation log. Absent on older jobs. */
  trigger?: MailSyncTrigger;
};

/** Search one statement source's mail; `since` null means the last days. */
export type StatementCheckJob = { sourceId: string; since: string | null };

export type StatementReadJob = { statementId: string };

export type MailJob = MailSyncJob | StatementCheckJob | StatementReadJob;

export type MailJobName = "sync" | "statement-check" | "statement-read";

let queue: Queue<MailJob, void, MailJobName> | null = null;

function mailQueue() {
  queue ??= new Queue<MailJob, void, MailJobName>(MAIL_QUEUE, {
    connection: createRedis("bullmq"),
    defaultJobOptions: {
      removeOnComplete: 100,
      removeOnFail: 100,
      attempts: 3,
      backoff: { type: "exponential", delay: 30_000 },
    },
  });
  return queue;
}

/**
 * How long a producer waits for Redis. The connection is BullMQ's, which holds
 * a command until Redis returns, so without this a request would hang for the
 * whole of an outage.
 */
export const ENQUEUE = { timeoutMs: 5_000 };

/**
 * Fails when Redis hasn't taken the job in time. The add stays buffered and
 * may still go through once Redis is back; deduplication makes that harmless.
 */
async function inTime(adding: Promise<unknown>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  try {
    await Promise.race([
      adding,
      new Promise((_resolve, reject) => {
        timer = setTimeout(
          () => reject(new Error("The job queue didn't answer.")),
          ENQUEUE.timeoutMs,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Asks for a sync of each mailbox. A mailbox with one already waiting or
 * running gets no second job: Gmail pushes a burst of notifications for a
 * burst of mail, and one run reads all of it. Mail landing during a run is
 * caught by the run itself, which checks the history again before it ends.
 */
export async function enqueueMailSync(
  mailboxIds: string[],
  trigger: MailSyncTrigger,
): Promise<void> {
  const unique = [...new Set(mailboxIds)];
  if (unique.length === 0) return;
  await inTime(
    mailQueue().addBulk(
      unique.map((mailboxId) => ({
        name: "sync" as const,
        data: { mailboxId, trigger },
        opts: { deduplication: { id: `mail-sync:${mailboxId}` } },
      })),
    ),
  );
}

/**
 * A statement job is one per id while it waits. BullMQ drops the key when the
 * job finishes, so it can be asked for again; `keepLastIfActive` keeps one
 * asked for while it runs, which may follow a replaced password. A priority
 * puts every alert sync ahead of the waiting statement jobs.
 */
const statementOptions = (id: string): JobsOptions => ({
  priority: 1,
  deduplication: { id, keepLastIfActive: true },
});

export async function enqueueStatementCheck(
  sourceId: string,
  since: string | null,
): Promise<void> {
  await inTime(
    mailQueue().add(
      "statement-check",
      { sourceId, since },
      statementOptions(`statement-check:${sourceId}:${since ?? "recent"}`),
    ),
  );
}

export async function enqueueStatementRead(statementId: string): Promise<void> {
  await inTime(
    mailQueue().add(
      "statement-read",
      { statementId },
      statementOptions(`statement-read:${statementId}`),
    ),
  );
}

export async function closeMailQueue(): Promise<void> {
  await queue?.close();
  queue = null;
}
