import { type JobsOptions, Queue } from "bullmq";
import { createRedis } from "@/lib/redis";
import type { MailSyncTrigger } from "./mail-sync-log";

/**
 * Automatic mail syncs, one job per mailbox. Its own queue rather than a
 * maintenance job: a sync carries the mailbox it is for, runs for as long
 * as the AI model takes, and must not hold up the sweeper behind it.
 *
 * Braced for Dragonfly's `--lock_on_hashtags`, as `MAINTENANCE_QUEUE` is.
 */
export const MAIL_QUEUE = "{finance-mail}";

/**
 * Statement checks and reads. Apart from the mail queue, so a long statement
 * never holds an alert sync back.
 */
export const STATEMENT_QUEUE = "{finance-statements}";

export type MailSyncJob = {
  mailboxId: string;
  /** What asked for it, for the automation log. Absent on older jobs. */
  trigger?: MailSyncTrigger;
};

/** Search one statement source's mail; `since` null means the last days. */
export type StatementCheckJob = { sourceId: string; since: string | null };

export type StatementReadJob = { statementId: string };

export type StatementJob = StatementCheckJob | StatementReadJob;

export type StatementJobName = "statement-check" | "statement-read";

const JOB_OPTIONS: JobsOptions = {
  removeOnComplete: 100,
  removeOnFail: 100,
  attempts: 3,
  backoff: { type: "exponential", delay: 30_000 },
};

let queue: Queue<MailSyncJob, void, "sync"> | null = null;
let statements: Queue<StatementJob, void, StatementJobName> | null = null;

function mailQueue() {
  queue ??= new Queue<MailSyncJob, void, "sync">(MAIL_QUEUE, {
    connection: createRedis("bullmq"),
    defaultJobOptions: JOB_OPTIONS,
  });
  return queue;
}

function statementQueue() {
  statements ??= new Queue<StatementJob, void, StatementJobName>(
    STATEMENT_QUEUE,
    { connection: createRedis("bullmq"), defaultJobOptions: JOB_OPTIONS },
  );
  return statements;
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
 * asked for while it runs, which may follow a replaced password.
 */
const statementOptions = (id: string): JobsOptions => ({
  deduplication: { id, keepLastIfActive: true },
});

export async function enqueueStatementCheck(
  sourceId: string,
  since: string | null,
): Promise<void> {
  await inTime(
    statementQueue().add(
      "statement-check",
      { sourceId, since },
      statementOptions(`statement-check:${sourceId}:${since ?? "recent"}`),
    ),
  );
}

export async function enqueueStatementRead(statementId: string): Promise<void> {
  await inTime(
    statementQueue().add(
      "statement-read",
      { statementId },
      statementOptions(`statement-read:${statementId}`),
    ),
  );
}

export async function closeMailQueue(): Promise<void> {
  await queue?.close();
  queue = null;
  await statements?.close();
  statements = null;
}
