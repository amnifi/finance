import { Queue } from "bullmq";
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

export type MailSyncJob = {
  mailboxId: string;
  /** What asked for it, for the automation log. Absent on older jobs. */
  trigger?: MailSyncTrigger;
};

let queue: Queue<MailSyncJob, void, "sync"> | null = null;

function mailQueue() {
  queue ??= new Queue<MailSyncJob, void, "sync">(MAIL_QUEUE, {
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
  await mailQueue().addBulk(
    unique.map((mailboxId) => ({
      name: "sync" as const,
      data: { mailboxId, trigger },
      opts: { deduplication: { id: `mail-sync:${mailboxId}` } },
    })),
  );
}

export async function closeMailQueue(): Promise<void> {
  await queue?.close();
  queue = null;
}
