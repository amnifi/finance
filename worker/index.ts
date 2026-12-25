import { Worker } from "bullmq";
import {
  ANALYTICS_QUEUE,
  type ForgetJob,
  sendForget,
} from "@/lib/analytics-forget";
import { closeDb } from "@/lib/db";
import { syncFinanceEmbeddings } from "@/lib/finance/embedding-store";
import {
  ensureWatches,
  mailboxesToSync,
  syncMailbox,
} from "@/lib/finance/mail-automation";
import {
  closeMailQueue,
  enqueueMailSync,
  MAIL_QUEUE,
  type MailSyncJob,
  STATEMENT_QUEUE,
  type StatementCheckJob,
  type StatementJob,
  type StatementJobName,
  type StatementReadJob,
} from "@/lib/finance/mail-queue";
import { pruneMailSyncRuns } from "@/lib/finance/mail-sync-log";
import { rematchTickedLines } from "@/lib/finance/settlement-rematch";
import { pruneRateLimitCounters } from "@/lib/rate-limit";
import { createRedis } from "@/lib/redis";
import { runGoogleConnectionValidation } from "./google";
import {
  AdvisoryLock,
  EMBED_LOCK_KEY,
  GOOGLE_VALIDATE_LOCK_KEY,
  MAIL_WATCH_LOCK_KEY,
  NOTIFY_LOCK_KEY,
  REMATCH_LOCK_KEY,
  RETENTION_LOCK_KEY,
} from "./lock";
import { runNotifyTick } from "./notify";
import {
  createMaintenanceQueue,
  EMBED_INTERVAL_MS,
  GOOGLE_VALIDATE_CRON,
  MAIL_POLL_INTERVAL_MS,
  MAIL_WATCH_INTERVAL_MS,
  MAINTENANCE_QUEUE,
  type MaintenanceJobName,
  NOTIFY_INTERVAL_MS,
  RETENTION_INTERVAL_MS,
  registerSchedulers,
  SETTLEMENT_REMATCH_INTERVAL_MS,
} from "./queue";
import { runStatementJob } from "./statement";

/**
 * Background worker.
 *
 * Runs as its own process and its own service, never inside the Next.js
 * container: an in-process timer dies on every redeploy and duplicates itself
 * once the web tier runs more than one replica.
 *
 * BullMQ job schedulers on Dragonfly provide the cadence. The Postgres advisory
 * locks stay: a scheduler fires on time whether or not the previous run has
 * finished, and two replicas must not do the same work twice.
 */

const retentionLock = new AdvisoryLock(RETENTION_LOCK_KEY);
const googleValidateLock = new AdvisoryLock(GOOGLE_VALIDATE_LOCK_KEY);
const notifyLock = new AdvisoryLock(NOTIFY_LOCK_KEY);
const embedLock = new AdvisoryLock(EMBED_LOCK_KEY);
const mailWatchLock = new AdvisoryLock(MAIL_WATCH_LOCK_KEY);
const rematchLock = new AdvisoryLock(REMATCH_LOCK_KEY);

let stopping = false;

/**
 * Each unit of work is gated by its own advisory lock, so two worker replicas
 * can both be running without either doing the same work twice.
 */
async function withLock(
  lock: AdvisoryLock,
  label: string,
  work: () => Promise<void>,
) {
  if (!(await lock.tryAcquire())) return;
  try {
    await work();
  } catch (error) {
    console.error(`[worker] ${label} failed`, error);
  } finally {
    await lock.release();
  }
}

async function retention() {
  await withLock(retentionLock, "retention", async () => {
    const rateLimitRows = await pruneRateLimitCounters();
    const mailRuns = await pruneMailSyncRuns();
    if (rateLimitRows || mailRuns) {
      console.log(
        `[retention] removed ${rateLimitRows} rate-limit windows, ${mailRuns} mail sync runs`,
      );
    }
  });
}

async function googleValidate() {
  await withLock(googleValidateLock, "google-validate", async () => {
    const stats = await runGoogleConnectionValidation();
    if (stats.validated || stats.needsReauth) {
      console.log(
        `[google] validated ${stats.validated}, ${stats.needsReauth} need reauth`,
      );
    }
  });
}

async function notify() {
  await withLock(notifyLock, "notify", async () => {
    const stats = await runNotifyTick();
    const total = stats.connectorNeedsReauth + stats.finance;
    if (total > 0 || stats.urgentEmails > 0 || stats.summaries > 0) {
      console.log(
        `[notify] queued ${total}, ${stats.urgentEmails} urgent email(s), ${stats.summaries} summary(ies) sent` +
          ` (needs reauth ${stats.connectorNeedsReauth}, finance ${stats.finance})`,
      );
    }
  });
}

async function embedFinance() {
  await withLock(embedLock, "embed", async () => {
    const stats = await syncFinanceEmbeddings();
    if (stats.embedded || stats.error) {
      console.log(
        `[embed] embedded ${stats.embedded}, ${stats.left} left` +
          (stats.error ? `, stopped: ${stats.error}` : ""),
      );
    }
  });
}

/**
 * Queues a sync of every mailbox with automatic queries. No lock: the mail
 * queue already keeps one sync per mailbox, however many polls ask.
 */
async function mailPoll() {
  await enqueueMailSync(await mailboxesToSync(), "poll");
}

async function mailWatch() {
  await withLock(mailWatchLock, "mail-watch", async () => {
    const stats = await ensureWatches();
    if (stats.watched || stats.stopped || stats.failed) {
      console.log(
        `[mail] watches started or renewed ${stats.watched}, stopped ${stats.stopped}, failed ${stats.failed}`,
      );
    }
  });
}

async function settlementRematch() {
  await withLock(rematchLock, "settlement-rematch", async () => {
    const linked = await rematchTickedLines();
    if (linked.length > 0) {
      console.log(
        `[settlement] linked ${linked.length} ticked line(s) to an imported bank alert`,
      );
    }
  });
}

const handlers: Record<MaintenanceJobName, () => Promise<void>> = {
  retention,
  googleValidate,
  notify,
  embed: embedFinance,
  mailPoll,
  mailWatch,
  settlementRematch,
};

const queue = createMaintenanceQueue();

const worker = new Worker<Record<string, never>, void, MaintenanceJobName>(
  MAINTENANCE_QUEUE,
  async (job) => {
    const handler = handlers[job.name];
    if (!handler) throw new Error(`unknown maintenance job: ${job.name}`);
    await handler();
  },
  {
    connection: createRedis("bullmq"),
    // Maintenance jobs share the database; running them in parallel buys
    // nothing and the locks would serialise them anyway.
    concurrency: 1,
  },
);

/**
 * Automatic mail syncs, one mailbox per job. Two at a time: each spends most
 * of its time waiting on Gmail and the AI model, not on the database.
 */
const mailWorker = new Worker<MailSyncJob, void, "sync">(
  MAIL_QUEUE,
  async (job) => {
    const stats = await syncMailbox(
      job.data.mailboxId,
      job.data.trigger ?? "poll",
    );
    if (stats.imported || stats.skipped || stats.failed || stats.error) {
      console.log(
        `[mail] ${job.data.mailboxId}: imported ${stats.imported}, confirmed ${stats.confirmed},` +
          ` skipped ${stats.skipped}, failed ${stats.failed}` +
          (stats.error ? `, stopped: ${stats.error}` : ""),
      );
    }
  },
  { connection: createRedis("bullmq"), concurrency: 2 },
);

mailWorker.on("failed", (job, error) => {
  console.error(
    `[mail] sync ${job?.data.mailboxId ?? "unknown"} failed`,
    error,
  );
});
mailWorker.on("error", (error) => {
  console.error("[mail] queue error", error);
});

/** Statement checks and reads, one at a time, apart from the mail syncs. */
const statementWorker = new Worker<StatementJob, void, StatementJobName>(
  STATEMENT_QUEUE,
  runStatementJob,
  { connection: createRedis("bullmq"), concurrency: 1 },
);

statementWorker.on("failed", (job) => {
  // A statement job's error could quote the statement, so only ids are said.
  const data = job?.data as Partial<StatementCheckJob & StatementReadJob>;
  console.error(
    `[statements] ${job?.name ?? "job"} ${data?.statementId ?? data?.sourceId ?? "unknown"} failed`,
  );
});
statementWorker.on("error", (error) => {
  console.error("[statements] queue error", error);
});

/** Deletes a person's analytics after their account. */
const analyticsWorker = new Worker<ForgetJob>(
  ANALYTICS_QUEUE,
  (job) => sendForget(job.data.userId),
  { connection: createRedis("bullmq") },
);
analyticsWorker.on("failed", (job, error) => {
  console.error(`[analytics] deletion ${job?.id} failed: ${error.message}`);
});
analyticsWorker.on("error", (error) => {
  console.error("[analytics] queue error", error);
});

worker.on("failed", (job, error) => {
  console.error(`[worker] ${job?.name ?? "unknown"} failed`, error);
});
worker.on("error", (error) => {
  console.error("[worker] queue error", error);
});

async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  console.log(`[worker] ${signal} received, shutting down`);
  await worker.close();
  await mailWorker.close();
  await statementWorker.close();
  await analyticsWorker.close();
  await queue.close();
  await closeMailQueue();
  await retentionLock.close();
  await googleValidateLock.close();
  await notifyLock.close();
  await embedLock.close();
  await mailWatchLock.close();
  await rematchLock.close();
  await closeDb();
  process.exit(0);
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));

async function main() {
  await registerSchedulers(queue);
  console.log(
    `[worker] started; BullMQ on ${MAINTENANCE_QUEUE},` +
      ` retention every ${RETENTION_INTERVAL_MS / 60_000}m,` +
      ` google validation on ${GOOGLE_VALIDATE_CRON},` +
      ` notify tick every ${NOTIFY_INTERVAL_MS / 1000}s,` +
      ` finance embeddings every ${EMBED_INTERVAL_MS / 60_000}m,` +
      ` mail poll every ${MAIL_POLL_INTERVAL_MS / 60_000}m,` +
      ` mail watches every ${MAIL_WATCH_INTERVAL_MS / 60_000}m,` +
      ` settlement re-match every ${SETTLEMENT_REMATCH_INTERVAL_MS / 60_000}m`,
  );
}

main().catch(async (error) => {
  console.error("[worker] fatal", error);
  await worker.close(true).catch(() => {});
  await mailWorker.close(true).catch(() => {});
  await statementWorker.close(true).catch(() => {});
  await analyticsWorker.close(true).catch(() => {});
  await queue.close().catch(() => {});
  await closeMailQueue().catch(() => {});
  await retentionLock.close().catch(() => {});
  await googleValidateLock.close().catch(() => {});
  await notifyLock.close().catch(() => {});
  await embedLock.close().catch(() => {});
  await mailWatchLock.close().catch(() => {});
  await rematchLock.close().catch(() => {});
  process.exit(1);
});
